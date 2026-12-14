import type { OpeningBook } from './book'
import { parseGame, type ParsedGame } from './pgn'
import { buildReview } from './review'
import { MATE_CP, PV_PLIES } from './rules'
import { reviewKey } from './settings'
import type { Explanation } from './tactics'
import { puzzleTactic, type PuzzleRecord } from './train'
import type { EngineRecord, Review } from './types'
import { winPercent } from './winchance'

const WIN_K = 0.00368208

/** Inverse of `winPercent(cp)` so a stored `gap` reconstructs the exact runner-up score. */
export function cpFromWinPercent(w: number): number {
  if (w <= 1e-9) return -MATE_CP
  if (w >= 100 - 1e-9) return MATE_CP
  return Math.log(w / (100 - w)) / WIN_K
}

/** Reconstructs `EngineRecord[]` from an existing v4+ `Review` so `buildReview` can re-classify it without Stockfish. */
export function recordsFromReview(game: ParsedGame, review: Review): EngineRecord[] {
  if (
    review.evals.length !== game.fens.length ||
    review.lines.length !== game.fens.length ||
    review.moves.length !== game.moves.length
  ) {
    throw new Error('review data does not match its PGN')
  }
  return review.evals.map((ev, i) => {
    const pv = (review.lines[i] ?? []).slice(0, PV_PLIES)
    const mv = review.moves[i]
    const best = mv ? mv.bestUci || null : (pv[0] ?? null)
    let secondCp: number | null = null
    if (mv && mv.gap !== null) {
      const wWhite = winPercent(ev.cp)
      const wBefore = mv.color === 'w' ? wWhite : 100 - wWhite
      const moverSecondCp = cpFromWinPercent(wBefore - mv.gap)
      secondCp = mv.color === 'w' ? moverSecondCp : -moverSecondCp
    }
    return { cp: ev.cp, mate: ev.mate, best, secondCp, pv }
  })
}

/**
 * Rebuilds a v4+ `Review` under the current `ANALYSIS_VERSION` rules directly from its stored
 * evaluations, principal variations, and runner-up gaps — zero engine calls.
 */
export async function rebuildReview(
  pgn: string,
  review: Review,
  book: OpeningBook,
): Promise<{ id: string; pgn: string; review: Review }> {
  const game = parseGame(pgn)
  const records = recordsFromReview(game, review)
  const rebuilt = buildReview(game, records, book, review.settings)
  const id = await reviewKey(pgn, review.settings)
  return { id, pgn, review: rebuilt }
}

/**
 * Updates a stored Train puzzle when its parent review is rebuilt under newer classification rules:
 * remaps `gameId`, refreshes the move's label and tactic/perspective from the rebuilt review, and
 * preserves all spaced-repetition `progress`.
 */
export function refreshPuzzleForReview(
  record: PuzzleRecord,
  nextGameId: string,
  review: Review | undefined,
  explain?: (review: Review, moveIndex: number) => Explanation | null,
): PuzzleRecord {
  if (!review || !record.puzzle) return { ...record, gameId: nextGameId }
  const mv = review.moves[record.puzzle.moveIndex]
  if (!mv) return { ...record, gameId: nextGameId }
  const nextPuzzle = { ...record.puzzle, label: mv.label }
  if (!explain) {
    return record.tactic !== null
      ? { ...record, gameId: nextGameId, perspective: undefined, puzzle: nextPuzzle }
      : { ...record, gameId: nextGameId, puzzle: nextPuzzle }
  }
  const { tactic, perspective } = puzzleTactic(explain(review, record.puzzle.moveIndex))
  return { ...record, gameId: nextGameId, tactic, perspective, puzzle: nextPuzzle }
}
