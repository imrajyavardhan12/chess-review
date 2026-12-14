import type { OpeningBook } from './book'
import { ReviewFileError, validateReviewEntry } from './exchange'
import { refreshPuzzleForReview } from './rebuild'
import { ANALYSIS_VERSION, MIN_REBUILD_VERSION } from './rules'
import type { Explanation } from './tactics'
import { BOX_DAYS, type PuzzlePerspective, type PuzzleRecord } from './train'
import { LABELS, PHASES, type Label, type Phase, type Review } from './types'

export interface BackupReviewEntry {
  id: string
  pgn: string
  review: Review
  createdAt: number
}

/** Portable device backup carrying both stored reviews and Train spaced-repetition progress. */
export interface DeviceBackup {
  format: 'chessreview-backup'
  version: 1
  exportedAt: string
  reviews: BackupReviewEntry[]
  puzzles: PuzzleRecord[]
}

export interface ImportedBackup {
  reviews: BackupReviewEntry[]
  puzzles: PuzzleRecord[]
  /** Old -> new id mappings for rebuilt reviews, so bookmarks to old ids keep working after restore. */
  aliases: Record<string, string>
  /** Reviews rebuilt in place from an older v4+ analysis version under current rules. */
  rebuiltReviews: number
  /** Reviews skipped because they came from an older analysis version that could not be rebuilt. */
  skippedReviews: number
}

export function exportBackup(
  reviews: readonly BackupReviewEntry[],
  puzzles: readonly PuzzleRecord[],
  exportedAt: string,
): string {
  const file: DeviceBackup = {
    format: 'chessreview-backup',
    version: 1,
    exportedAt,
    reviews: [...reviews],
    puzzles: [...puzzles],
  }
  return JSON.stringify(file)
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)
const isStr = (v: unknown): v is string => typeof v === 'string'

function validatePuzzleRecord(raw: unknown, index: number): PuzzleRecord {
  const fail = (why: string): never => {
    throw new ReviewFileError(`That backup file can’t be used: puzzle ${index + 1} ${why}.`)
  }
  if (!isObj(raw)) return fail('is malformed')
  for (const k of ['id', 'player', 'gameId', 'opponent'] as const) {
    if (!isStr(raw[k])) return fail(`is missing ${k}`)
  }
  if (raw.date !== null && !isStr(raw.date)) return fail('has an invalid date')
  if (raw.tactic !== null && !isStr(raw.tactic)) return fail('has an invalid tactic')
  if (
    raw.perspective !== undefined &&
    raw.perspective !== null &&
    raw.perspective !== 'allowed' &&
    raw.perspective !== 'missed'
  ) {
    return fail('has an invalid tactic side')
  }
  const cw = raw.checkedWith
  if (!isObj(cw) || !isInt(cw.depth) || cw.depth <= 0 || !isInt(cw.nodes) || cw.nodes <= 0) {
    return fail('has invalid check settings')
  }
  const pr = raw.progress
  if (
    !isObj(pr) ||
    !isInt(pr.box) ||
    pr.box < 0 ||
    pr.box >= BOX_DAYS.length ||
    !isNum(pr.due) ||
    pr.due < 0 ||
    !isInt(pr.attempts) ||
    pr.attempts < 0 ||
    !isInt(pr.solved) ||
    pr.solved < 0 ||
    pr.solved > pr.attempts ||
    (pr.lastAt !== null && !isNum(pr.lastAt))
  ) {
    return fail('has malformed progress')
  }
  if (raw.puzzle !== null) {
    const p = raw.puzzle
    if (!isObj(p)) return fail('has a malformed position')
    if (!isInt(p.moveIndex) || p.moveIndex < 0) return fail('has an invalid move index')
    for (const k of ['fen', 'solution', 'solutionSan', 'playedUci', 'playedSan'] as const) {
      if (!isStr(p[k])) return fail(`is missing ${k}`)
    }
    if (p.color !== 'w' && p.color !== 'b') return fail('has an invalid color')
    if (!Array.isArray(p.line) || !p.line.every(isStr)) return fail('has an invalid solution line')
    if (!LABELS.includes(p.label as Label)) return fail('has an unknown label')
    if (!PHASES.includes(p.phase as Phase)) return fail('has an unknown phase')
    for (const k of ['loss', 'winBefore', 'bestWin', 'gap'] as const) {
      if (!isNum(p[k])) return fail(`has an invalid ${k}`)
    }
  }
  return raw as unknown as PuzzleRecord
}

/**
 * Validates an untrusted full-device backup file. When `loadBook` is provided, v4+ reviews from
 * older analysis versions are rebuilt in place under current rules (and matching puzzle `gameId`s
 * are remapped). Older-version entries that cannot be rebuilt (pre-v4 or failing validation/rebuild)
 * are skipped and counted so the rest of the backup still restores cleanly. Current-version entries
 * stay strict, and opening-book download failures still reject the restore.
 */
export async function importBackup(
  text: string,
  loadBook?: () => Promise<OpeningBook>,
  loadExplain?: () => Promise<(review: Review, moveIndex: number) => Explanation | null>,
): Promise<ImportedBackup> {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new ReviewFileError('That file is not a chessreview backup (it is not JSON).')
  }
  const fail = (why: string): never => {
    throw new ReviewFileError(`That backup file can’t be used: ${why}.`)
  }
  if (!isObj(raw) || raw.format !== 'chessreview-backup') return fail('it is not a chessreview backup')
  if (raw.version !== 1) return fail('it comes from a newer version of chessreview')
  if (!Array.isArray(raw.reviews) || !Array.isArray(raw.puzzles)) return fail('it is incomplete')

  let cachedBook: Promise<OpeningBook> | undefined
  const getBook = loadBook ? () => (cachedBook ??= loadBook()) : undefined

  const reviews: BackupReviewEntry[] = []
  const idMap = new Map<string, string>()
  const rebuiltByNewId = new Map<string, Review>()
  let rebuiltReviews = 0
  let skippedReviews = 0
  for (const [i, entry] of raw.reviews.entries()) {
    if (!isObj(entry)) return fail(`review ${i + 1} is malformed`)
    const ver = isObj(entry.review) ? entry.review.schemaVersion : undefined
    const isOlder = isInt(ver) && ver >= 1 && ver < ANALYSIS_VERSION
    const canRebuild = isOlder && !!getBook && ver >= MIN_REBUILD_VERSION
    if (isOlder && !canRebuild) {
      skippedReviews++
      continue
    }
    if (!isNum(entry.createdAt) || entry.createdAt < 0) {
      if (isOlder) {
        skippedReviews++
        continue
      }
      return fail(`review ${i + 1} has an invalid timestamp`)
    }
    let checked
    try {
      checked = await validateReviewEntry(
        entry.id,
        entry.pgn,
        entry.review,
        `Review ${i + 1} in backup`,
        getBook,
      )
    } catch (e) {
      if (isOlder && e instanceof ReviewFileError) {
        skippedReviews++
        continue
      }
      throw e
    }
    if (checked.rebuilt) {
      rebuiltReviews++
      rebuiltByNewId.set(checked.id, checked.review)
      if (isStr(entry.id) && entry.id !== checked.id) idMap.set(entry.id, checked.id)
    }
    reviews.push({ id: checked.id, pgn: checked.pgn, review: checked.review, createdAt: entry.createdAt })
  }

  const validatedPuzzles = raw.puzzles.map((p, i) => validatePuzzleRecord(p, i))
  const explain =
    loadExplain && validatedPuzzles.some((p) => p.puzzle !== null && idMap.has(p.gameId))
      ? await loadExplain()
      : undefined
  const puzzles = validatedPuzzles.map((valid) => {
    const nextGameId = idMap.get(valid.gameId)
    return nextGameId
      ? refreshPuzzleForReview(valid, nextGameId, rebuiltByNewId.get(nextGameId), explain)
      : valid
  })
  return { reviews, puzzles, aliases: Object.fromEntries(idMap), rebuiltReviews, skippedReviews }
}

const isResolvedSide = (p: PuzzleRecord['perspective']): p is PuzzlePerspective =>
  p === 'allowed' || p === 'missed'

/**
 * Merges a restored puzzle record with an existing local one so restoring a backup never wipes
 * newer practice progress. Keeps whichever has more attempts (or newer `lastAt` on tie).
 */
export function mergePuzzle(local: PuzzleRecord | undefined, incoming: PuzzleRecord): PuzzleRecord {
  if (!local) return incoming
  if (local.puzzle === null && incoming.puzzle !== null) return incoming
  if (local.puzzle !== null && incoming.puzzle === null) return local

  const takeIncoming =
    incoming.progress.attempts > local.progress.attempts ||
    (incoming.progress.attempts === local.progress.attempts &&
      (incoming.progress.lastAt ?? 0) > (local.progress.lastAt ?? 0))

  const winner = takeIncoming ? incoming : local
  const other = takeIncoming ? local : incoming
  if (winner.perspective === undefined && isResolvedSide(other.perspective)) {
    return { ...winner, perspective: other.perspective }
  }
  return winner
}
