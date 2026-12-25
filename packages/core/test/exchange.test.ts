import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  ANALYSIS_VERSION,
  MIN_REBUILD_VERSION,
  ReviewFileError,
  buildReview,
  exportJson,
  exportPgn,
  importJson,
  parseGame,
  reviewKey,
  type EngineRecord,
  type ReviewSettings,
} from '../src'
import { readFixture, realBook } from './helpers'

interface Fixture {
  pgn: string
  settings: { depth: number; nodes: number; hash_mb: number }
  infos: Array<{ cp: number; mate: number | null; best: string | null; second_cp: number | null }>
}

/** A real review: the Opera game from the golden fixtures. */
function opera() {
  const fx = readFixture<Fixture>('opera-game-1858.json')
  const settings: ReviewSettings = { depth: 16, nodes: 200_000, hashMb: 16, engine: 'fixture' }
  const records: EngineRecord[] = fx.infos.map((i) => ({
    cp: i.cp,
    mate: i.mate,
    best: i.best,
    secondCp: i.second_cp,
    pv: [],
  }))
  return { pgn: fx.pgn, review: buildReview(parseGame(fx.pgn), records, realBook(), settings) }
}

describe('annotated PGN', () => {
  const { review } = opera()
  const pgn = exportPgn(review)

  it('is a PGN of the same game that any reader can parse', () => {
    const back = parseGame(pgn)
    expect(back.moves.map((m) => m.san)).toEqual(review.moves.map((m) => m.san))
    expect(back.headers).toMatchObject({ White: 'Morphy, Paul', Result: '1-0', Annotator: 'chessreview' })
  })

  it('marks labels with their NAGs and comments errors with their cost and the better move', () => {
    const mistake = review.moves.find((m) => m.label === 'Mistake' || m.label === 'Blunder')!
    const flat = pgn.replace(/\s+/g, ' ')
    expect(flat).toMatch(
      new RegExp(
        `${mistake.san.replace('+', '\\+')} \\$[24] \\{ \\[%eval [^\\]]+\\] ${mistake.label}: gave up`,
      ),
    )
    expect(flat).toContain(`Best was ${mistake.bestSan}.`)
    expect(flat).toContain('17. Rd8# 1-0') // no score once the game is over
    expect(flat).toContain('[%eval #1]') // a forced mate is written as mate, not as +100
  })

  it('keeps every line within 80 characters', () => {
    expect(Math.max(...pgn.split('\n').map((l) => l.length))).toBeLessThanOrEqual(80)
  })

  it('carries clocks through', () => {
    const g = parseGame('1. e4 {[%clk 0:03:00]} e5 {[%clk 0:02:58]} *')
    const r = buildReview(
      g,
      g.fens.map(() => ({ cp: 0, mate: null, best: null, secondCp: null, pv: [] })),
      realBook(),
      { depth: 1, nodes: 1, hashMb: 1, engine: 'x' },
    )
    expect(exportPgn(r)).toContain('[%clk 0:02:58]')
    expect(parseGame(exportPgn(r)).moves.map((m) => m.clockMs)).toEqual([180_000, 178_000])
  })
})

describe('JSON export and import', () => {
  it('round-trips a review exactly', async () => {
    const { pgn, review } = opera()
    const id = await reviewKey(pgn, review.settings)
    const back = await importJson(exportJson(id, pgn, review))
    expect(back).toEqual({ id, pgn, review })
  })

  it('rebuilds a v4+ exported review in place when loadBook is supplied, and still rejects tampered ids', async () => {
    const book = realBook()
    const { pgn, review } = opera()
    const oldId = await reviewKey(pgn, review.settings, MIN_REBUILD_VERSION)
    const currentId = await reviewKey(pgn, review.settings)
    const oldReview = { ...review, schemaVersion: MIN_REBUILD_VERSION }
    const text = exportJson(oldId, pgn, oldReview)

    const upgraded = await importJson(text, async () => book)
    expect(upgraded.id).toBe(currentId)
    expect(upgraded.review.schemaVersion).toBe(ANALYSIS_VERSION)
    expect(upgraded.review.moves.map((m) => m.label)).toEqual(review.moves.map((m) => m.label))

    // Tampered id must still fail even on rebuildable versions.
    await expect(
      importJson(exportJson('deadbeefdeadbeef', pgn, oldReview), async () => book),
    ).rejects.toThrow(/id does not match/)
    // Pre-v4 exports still fail cleanly.
    const preV4Id = await reviewKey(pgn, review.settings, MIN_REBUILD_VERSION - 1)
    await expect(
      importJson(
        exportJson(preV4Id, pgn, { ...review, schemaVersion: MIN_REBUILD_VERSION - 1 }),
        async () => book,
      ),
    ).rejects.toThrow(/older analysis rules/)
    // A tampered v4+ export with an illegal bestUci must fail with ReviewFileError, not a raw chess.js error.
    const badMoves = oldReview.moves.map((m, i) => (i === 0 ? { ...m, bestUci: 'a1h8' } : m))
    await expect(
      importJson(exportJson(oldId, pgn, { ...oldReview, moves: badMoves }), async () => book),
    ).rejects.toBeInstanceOf(ReviewFileError)
    // A network failure loading the opening book must not be blamed on the file.
    await expect(
      importJson(text, async () => {
        throw new TypeError('Failed to fetch')
      }),
    ).rejects.toThrow(TypeError)
  })

  it('rebuilds a real v5 exported review file in place under v6 Miss rules', async () => {
    const sample = JSON.parse(readFileSync(new URL('./v5-sample.json', import.meta.url), 'utf8')) as {
      id: string
      pgn: string
      reviewJson: string
      review: {
        schemaVersion: number
        settings: { depth: number; nodes: number; hashMb: number; engine: string }
      }
    }
    expect(sample.review.schemaVersion).toBe(5)
    const upgraded = await importJson(sample.reviewJson, async () => realBook())
    expect(upgraded.id).toBe(await reviewKey(sample.pgn, sample.review.settings))
    expect(upgraded.id).not.toBe(sample.id)
    expect(upgraded.previousId).toBe(sample.id)
    expect(upgraded.review.schemaVersion).toBe(ANALYSIS_VERSION)
    // Plies 5, 16, 17 were Miss in v5 with winAfter < 50; under v6+ they become Blunder, Mistake, Mistake.
    expect(upgraded.review.moves[4]!.label).toBe('Blunder')
    expect(upgraded.review.moves[15]!.label).toBe('Mistake')
    expect(upgraded.review.moves[16]!.label).toBe('Mistake')
  })

  it('rebuilds v4, v5, and v6 exported review files in place to v7, matching fresh v7 labels', async () => {
    const book = realBook()
    const fx = readFixture<Fixture>('kasparov-topalov-1999.json')
    const settings: ReviewSettings = { depth: 16, nodes: 200_000, hashMb: 16, engine: 'fixture' }
    const records: EngineRecord[] = fx.infos.map((i) => ({
      cp: i.cp,
      mate: i.mate,
      best: i.best,
      secondCp: i.second_cp,
      pv: i.best ? [i.best] : [],
    }))
    const fresh = buildReview(parseGame(fx.pgn), records, book, settings)
    const v7Id = await reviewKey(fx.pgn, settings)

    for (const oldVersion of [4, 5, 6] as const) {
      const oldId = await reviewKey(fx.pgn, settings, oldVersion)
      const oldReview = {
        ...fresh,
        schemaVersion: oldVersion,
        moves: fresh.moves.map((m) =>
          m.ply === 71 || m.ply === 73
            ? { ...m, label: 'Brilliant' as const }
            : m.ply === 52 || m.ply === 54 || m.ply === 61
              ? { ...m, label: 'Great' as const }
              : m,
        ),
      }
      const upgraded = await importJson(exportJson(oldId, fx.pgn, oldReview), async () => book)
      expect(upgraded.id).toBe(v7Id)
      expect(upgraded.previousId).toBe(oldId)
      expect(upgraded.review.schemaVersion).toBe(ANALYSIS_VERSION)
      expect(upgraded.review.moves.map((m) => m.label)).toEqual(fresh.moves.map((m) => m.label))
      expect(upgraded.review.moves[46]!.label).toBe('Brilliant') // 24. Rxd4!! kept
      expect(upgraded.review.moves[70]!.label).toBe('Best') // 36. Bf1 demoted
      expect(upgraded.review.moves[51]!.label).toBe('Best') // 26... Kxa5 demoted
    }
  })

  it('refuses files that are not reviews, or not this version, with a reason', async () => {
    const { pgn, review } = opera()
    const id = await reviewKey(pgn, review.settings)
    const variant = (patch: (f: Record<string, unknown>) => void) => {
      const f = JSON.parse(exportJson(id, pgn, review)) as Record<string, unknown>
      patch(f)
      return JSON.stringify(f)
    }
    await expect(importJson('not json')).rejects.toThrow(/not JSON/)
    await expect(importJson('{"format":"other"}')).rejects.toThrow(/not a chessreview review/)
    await expect(
      importJson(
        variant((f) => ((f.review as Record<string, unknown>).schemaVersion = ANALYSIS_VERSION - 1)),
      ),
    ).rejects.toThrow(/older analysis rules/)
    await expect(importJson(variant((f) => (f.version = 2)))).rejects.toThrow(/newer version/)
  })

  it('refuses a review that does not describe its own PGN, or carries the wrong id', async () => {
    const { pgn, review } = opera()
    const id = await reviewKey(pgn, review.settings)
    const tamper = async (
      patch: (f: {
        id: string
        review: Record<string, unknown> & { moves: Array<Record<string, unknown>> }
      }) => void,
    ) => {
      const f = JSON.parse(exportJson(id, pgn, review))
      patch(f)
      return importJson(JSON.stringify(f))
    }
    await expect(tamper((f) => (f.review.moves[3]!.san = 'Qh5'))).rejects.toThrow(/move 4 does not match/)
    await expect(tamper((f) => (f.review.moves[3]!.label = 'Superb'))).rejects.toThrow(/unknown label/)
    await expect(tamper((f) => (f.review.moves[3]!.loss = 'lots'))).rejects.toThrow(/malformed/)
    await expect(tamper((f) => (f.review.fens = []))).rejects.toThrow(/positions do not match/)
    await expect(tamper((f) => (f.id = 'deadbeefdeadbeef'))).rejects.toThrow(/id does not match/)
    await expect(tamper((f) => (f.review.white = 42))).rejects.toBeInstanceOf(ReviewFileError)
    await expect(tamper((f) => delete f.review.lines)).rejects.toThrow(/lines are malformed/)
    await expect(tamper((f) => (f.review.lines = []))).rejects.toThrow(/lines are malformed/)
    await expect(tamper((f) => ((f.review.lines as unknown[])[0] = [123]))).rejects.toThrow(
      /lines are malformed/,
    )
    await expect(tamper((f) => (f.review.counts = {}))).rejects.toThrow(/totals are malformed/)
    await expect(
      tamper((f) => ((f.review.counts as { white: Record<string, unknown> }).white.Best = -1)),
    ).rejects.toThrow(/totals are malformed/)
    await expect(
      tamper((f) => ((f.review.counts as { white: Record<string, unknown> }).white.Best = 1.5)),
    ).rejects.toThrow(/totals are malformed/)
    await expect(tamper((f) => (f.review.phases = { white: null, black: {} }))).rejects.toThrow(
      /totals are malformed/,
    )
    await expect(tamper((f) => (f.review.moves[0]!.clockMs = '1:00'))).rejects.toThrow(/malformed/)
    await expect(tamper((f) => (f.review.moves[0]!.clockMs = -5))).rejects.toThrow(/malformed/)
  })
})
