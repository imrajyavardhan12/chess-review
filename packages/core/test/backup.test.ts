import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  ANALYSIS_VERSION,
  MIN_REBUILD_VERSION,
  ReviewFileError,
  buildReview,
  exportBackup,
  freshProgress,
  importBackup,
  mergePuzzle,
  parseGame,
  reviewKey,
  type BackupReviewEntry,
  type EngineRecord,
  type PuzzleRecord,
  type ReviewSettings,
} from '../src'
import { readFixture, realBook } from './helpers'

interface Fixture {
  pgn: string
  infos: Array<{ cp: number; mate: number | null; best: string | null; second_cp: number | null }>
}

async function sampleReview() {
  const fx = readFixture<Fixture>('opera-game-1858.json')
  const settings: ReviewSettings = { depth: 16, nodes: 200_000, hashMb: 16, engine: 'fixture' }
  const records: EngineRecord[] = fx.infos.map((i) => ({
    cp: i.cp,
    mate: i.mate,
    best: i.best,
    secondCp: i.second_cp,
    pv: [],
  }))
  const review = buildReview(parseGame(fx.pgn), records, realBook(), settings)
  const id = await reviewKey(fx.pgn, settings)
  return { id, pgn: fx.pgn, review, createdAt: 1_700_000_000_000 }
}

function samplePuzzle(over: Partial<PuzzleRecord> = {}): PuzzleRecord {
  return {
    id: 'morphy|fen',
    player: 'morphy',
    gameId: 'g1',
    opponent: 'Duke',
    date: '2026-10-01',
    tactic: 'fork',
    perspective: 'missed',
    checkedWith: { depth: 18, nodes: 3_000_000 },
    puzzle: {
      moveIndex: 4,
      fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      color: 'w',
      solution: 'e2e4',
      solutionSan: 'e4',
      line: ['e2e4'],
      playedUci: 'a2a3',
      playedSan: 'a3',
      label: 'Blunder',
      loss: 25,
      winBefore: 55,
      phase: 'opening',
      bestWin: 55,
      gap: 22,
    },
    progress: {
      ...freshProgress(),
      box: 2,
      attempts: 3,
      solved: 2,
      due: 1_700_000_500_000,
      lastAt: 1_700_000_000_000,
    },
    ...over,
  }
}

describe('device backup export and import', () => {
  it('round-trips reviews and puzzles exactly without loading the opening book', async () => {
    const rev = await sampleReview()
    const puz = samplePuzzle()
    const text = exportBackup([rev], [puz], '2026-12-06T00:00:00.000Z')
    let bookLoads = 0
    const restored = await importBackup(text, async () => {
      bookLoads++
      return realBook()
    })
    expect(restored).toEqual({
      reviews: [rev],
      puzzles: [puz],
      aliases: {},
      rebuiltReviews: 0,
      skippedReviews: 0,
    })
    expect(bookLoads).toBe(0)
  })

  it('rebuilds v4+ older reviews in place, remaps puzzle gameIds, and skips pre-v4 reviews', async () => {
    const rev = await sampleReview()
    const oldId = await reviewKey(rev.pgn, rev.review.settings, MIN_REBUILD_VERSION)
    const oldV4: BackupReviewEntry = {
      ...rev,
      id: oldId,
      review: { ...rev.review, schemaVersion: MIN_REBUILD_VERSION },
    }
    const preV4: BackupReviewEntry = {
      ...rev,
      id: await reviewKey(rev.pgn, rev.review.settings, MIN_REBUILD_VERSION - 1),
      review: { ...rev.review, schemaVersion: MIN_REBUILD_VERSION - 1 },
    }
    const puz = samplePuzzle({ gameId: oldId })
    const text = exportBackup([oldV4, preV4], [puz], '2026-12-06T00:00:00.000Z')
    const restored = await importBackup(text, async () => realBook())
    expect(restored.rebuiltReviews).toBe(1)
    expect(restored.skippedReviews).toBe(1)
    expect(restored.reviews).toHaveLength(1)
    expect(restored.reviews[0]!.id).toBe(rev.id)
    expect(restored.reviews[0]!.review.schemaVersion).toBe(ANALYSIS_VERSION)
    expect(restored.puzzles[0]!.gameId).toBe(rev.id)
  })

  it('rebuilds a real v5 backup in place, remaps puzzle gameIds, and refreshes stale Miss puzzle labels', async () => {
    const sample = JSON.parse(readFileSync(new URL('./v5-sample.json', import.meta.url), 'utf8')) as {
      id: string
      pgn: string
      review: BackupReviewEntry['review']
    }
    expect(sample.review.schemaVersion).toBe(5)
    expect(sample.review.moves[4]!.label).toBe('Miss')
    const puz = samplePuzzle({
      gameId: sample.id,
      puzzle: { ...samplePuzzle().puzzle!, moveIndex: 4, label: 'Miss' },
    })
    const text = exportBackup(
      [{ id: sample.id, pgn: sample.pgn, review: sample.review, createdAt: 1_700_000_000_000 }],
      [puz],
      '2026-12-01T00:00:00.000Z',
    )
    const restored = await importBackup(text, async () => realBook())
    const expectedId = await reviewKey(sample.pgn, sample.review.settings)
    expect(restored.rebuiltReviews).toBe(1)
    expect(restored.reviews[0]!.id).toBe(expectedId)
    expect(restored.reviews[0]!.review.schemaVersion).toBe(ANALYSIS_VERSION)
    expect(restored.reviews[0]!.review.moves[4]!.label).toBe('Blunder')
    expect(restored.puzzles[0]!.gameId).toBe(expectedId)
    expect(restored.puzzles[0]!.puzzle?.label).toBe('Blunder')
    expect(restored.puzzles[0]!.progress).toEqual(puz.progress)
    expect(restored.aliases).toEqual({ [sample.id]: expectedId })
  })

  it('rebuilds v4, v5, and v6 backups in place to v7 with aliases and fresh-equal labels', async () => {
    const book = realBook()
    const base = await sampleReview()
    const v7Id = await reviewKey(base.pgn, base.review.settings)

    for (const oldVersion of [4, 5, 6] as const) {
      const oldId = await reviewKey(base.pgn, base.review.settings, oldVersion)
      const oldEntry: BackupReviewEntry = {
        ...base,
        id: oldId,
        review: { ...base.review, schemaVersion: oldVersion },
      }
      const puz = samplePuzzle({ gameId: oldId })
      const text = exportBackup([oldEntry], [puz], '2026-12-24T00:00:00.000Z')
      const restored = await importBackup(text, async () => book)
      expect(restored.rebuiltReviews).toBe(1)
      expect(restored.skippedReviews).toBe(0)
      expect(restored.reviews[0]!.id).toBe(v7Id)
      expect(restored.reviews[0]!.review.schemaVersion).toBe(ANALYSIS_VERSION)
      expect(restored.reviews[0]!.review.moves.map((m) => m.label)).toEqual(
        base.review.moves.map((m) => m.label),
      )
      expect(restored.puzzles[0]!.gameId).toBe(v7Id)
      expect(restored.aliases).toEqual({ [oldId]: v7Id })
    }
  })

  it('skips and counts unrebuildable older reviews in a backup, keeps current-version strict, and fails on book fetch error', async () => {
    const sample = JSON.parse(readFileSync(new URL('./v5-sample.json', import.meta.url), 'utf8')) as {
      id: string
      pgn: string
      review: BackupReviewEntry['review']
    }
    const goodV5: BackupReviewEntry = {
      id: sample.id,
      pgn: sample.pgn,
      review: sample.review,
      createdAt: 100,
    }
    const brokenPgnV5: BackupReviewEntry = {
      id: 'broken-v5-pgn',
      pgn: 'not a valid pgn %%%',
      review: sample.review,
      createdAt: 101,
    }
    const illegalBestUciV5: BackupReviewEntry = {
      id: sample.id,
      pgn: sample.pgn,
      review: {
        ...sample.review,
        moves: sample.review.moves.map((m, i) => (i === 0 ? { ...m, bestUci: 'a1h8' } : m)),
      },
      createdAt: 102,
    }
    const text = exportBackup([goodV5, brokenPgnV5, illegalBestUciV5], [], '2026-12-06T00:00:00.000Z')
    const restored = await importBackup(text, async () => realBook())
    const expectedId = await reviewKey(sample.pgn, sample.review.settings)
    expect(restored.rebuiltReviews).toBe(1)
    expect(restored.skippedReviews).toBe(2)
    expect(restored.reviews).toHaveLength(1)
    expect(restored.reviews[0]!.id).toBe(expectedId)

    // Current-version corrupt review must still fail loudly.
    const current = await sampleReview()
    const badCurrent = exportBackup(
      [{ ...current, pgn: 'not a valid pgn %%%' }],
      [],
      '2026-12-06T00:00:00.000Z',
    )
    await expect(importBackup(badCurrent, async () => realBook())).rejects.toBeInstanceOf(ReviewFileError)

    // A failed opening-book download must still fail the restore (not skip the v5 entry).
    await expect(
      importBackup(exportBackup([goodV5], [], '2026-12-06T00:00:00.000Z'), async () => {
        throw new TypeError('Failed to fetch')
      }),
    ).rejects.toThrow(TypeError)
  })

  it('skips reviews from older analysis versions when no opening book is supplied', async () => {
    const rev = await sampleReview()
    const old = { ...rev, review: { ...rev.review, schemaVersion: ANALYSIS_VERSION - 1 } }
    const puz = samplePuzzle()
    const text = exportBackup([old, rev], [puz], '2026-12-06T00:00:00.000Z')
    const restored = await importBackup(text)
    expect(restored.reviews).toEqual([rev])
    expect(restored.puzzles).toEqual([puz])
    expect(restored.rebuiltReviews).toBe(0)
    expect(restored.skippedReviews).toBe(1)
  })

  it('rejects non-backup files, newer versions, and tampered puzzles or reviews', async () => {
    const rev = await sampleReview()
    const puz = samplePuzzle()
    const base = exportBackup([rev], [puz], '2026-12-06T00:00:00.000Z')
    const tamper = (fn: (b: Record<string, unknown>) => void) => {
      const parsed = JSON.parse(base) as Record<string, unknown>
      fn(parsed)
      return importBackup(JSON.stringify(parsed))
    }

    await expect(importBackup('not json')).rejects.toThrow(/not JSON/)
    await expect(importBackup('{"format":"chessreview-review"}')).rejects.toThrow(/not a chessreview backup/)
    await expect(tamper((b) => (b.version = 2))).rejects.toThrow(/newer version/)
    await expect(
      tamper((b) => ((b.puzzles as Array<Record<string, unknown>>)[0]!.progress = { box: 99 })),
    ).rejects.toThrow(/malformed progress/)
    await expect(
      tamper((b) => ((b.puzzles as Array<Record<string, unknown>>)[0]!.perspective = 'played')),
    ).rejects.toThrow(/invalid tactic side/)
    await expect(
      tamper((b) => ((b.reviews as Array<Record<string, unknown>>)[0]!.id = 'deadbeefdeadbeef')),
    ).rejects.toBeInstanceOf(ReviewFileError)
    // Corrupt (missing) or future schemaVersion must fail loudly, never be silently skipped as "older".
    await expect(
      tamper(
        (b) => delete (b.reviews as Array<{ review: Record<string, unknown> }>)[0]!.review.schemaVersion,
      ),
    ).rejects.toBeInstanceOf(ReviewFileError)
    await expect(
      tamper(
        (b) =>
          ((b.reviews as Array<{ review: Record<string, unknown> }>)[0]!.review.schemaVersion =
            ANALYSIS_VERSION + 1),
      ),
    ).rejects.toBeInstanceOf(ReviewFileError)
  })
})

describe('mergePuzzle', () => {
  it('takes incoming when there is no local puzzle', () => {
    const inc = samplePuzzle()
    expect(mergePuzzle(undefined, inc)).toBe(inc)
  })

  it('prefers the side with more practice attempts, breaking ties by newer lastAt', () => {
    const local = samplePuzzle({
      progress: { box: 1, due: 100, attempts: 2, solved: 1, lastAt: 500 },
    })
    const moreAttempts = samplePuzzle({
      progress: { box: 2, due: 200, attempts: 4, solved: 3, lastAt: 400 },
    })
    expect(mergePuzzle(local, moreAttempts)).toBe(moreAttempts)

    const newerTie = samplePuzzle({
      progress: { box: 1, due: 200, attempts: 2, solved: 2, lastAt: 900 },
    })
    expect(mergePuzzle(local, newerTie)).toBe(newerTie)
    expect(mergePuzzle(newerTie, local)).toBe(newerTie)
  })

  it('keeps a verified puzzle over a rejected null-puzzle record and preserves resolved perspective', () => {
    const rejected = samplePuzzle({ puzzle: null })
    const verified = samplePuzzle({ perspective: undefined })
    expect(mergePuzzle(rejected, verified)).toBe(verified)
    expect(mergePuzzle(verified, rejected)).toBe(verified)

    const withSide = samplePuzzle({
      perspective: 'allowed',
      progress: { box: 0, due: 0, attempts: 1, solved: 0, lastAt: 100 },
    })
    const morePracticeNoSide = samplePuzzle({
      perspective: undefined,
      progress: { box: 2, due: 500, attempts: 5, solved: 4, lastAt: 900 },
    })
    expect(mergePuzzle(morePracticeNoSide, withSide)).toEqual({
      ...morePracticeNoSide,
      perspective: 'allowed',
    })
  })
})
