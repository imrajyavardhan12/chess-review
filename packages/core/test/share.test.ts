import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  ANALYSIS_VERSION,
  MIN_REBUILD_VERSION,
  ShareLinkError,
  buildReview,
  packSharePayload,
  parseGame,
  rebuildReview,
  reviewKey,
  unpackSharePayload,
  type EngineRecord,
  type ReviewSettings,
} from '../src'
import { readFixture, realBook } from './helpers'

interface Fixture {
  pgn: string
  settings: { depth: number; nodes: number; hash_mb: number }
  infos: Array<{ cp: number; mate: number | null; best: string | null; second_cp: number | null }>
}

const book = realBook()

function buildFromFixture(name: string, withPv = false) {
  const fx = readFixture<Fixture>(name)
  const settings: ReviewSettings = {
    depth: fx.settings.depth,
    nodes: fx.settings.nodes,
    hashMb: fx.settings.hash_mb,
    engine: 'stockfish-19-lite-single',
  }
  const game = parseGame(fx.pgn)
  const records: EngineRecord[] = fx.infos.map((i) => ({
    cp: i.cp,
    mate: i.mate,
    best: i.best,
    secondCp: i.second_cp,
    pv: withPv && i.best ? [i.best] : [],
  }))
  return { pgn: fx.pgn, review: buildReview(game, records, book, settings) }
}

describe('share payload pack and unpack', () => {
  it.each([
    'opera-game-1858.json',
    'kasparov-topalov-1999.json',
    'synthetic-en-passant-castling.json',
    'synthetic-underpromotion.json',
    'synthetic-stalemate.json',
  ])('reconstructs %s with identical id, labels, accuracy, counts and gaps', async (fixture) => {
    const { pgn, review } = buildFromFixture(fixture, true)
    const packed = packSharePayload(pgn, review)
    const wire = JSON.parse(JSON.stringify(packed)) as unknown
    const restored = await unpackSharePayload(wire, book)

    expect(restored.id).toBe(await reviewKey(pgn, review.settings))
    expect(restored.pgn).toBe(pgn.trim())
    expect(restored.review.white).toBe(review.white)
    expect(restored.review.black).toBe(review.black)
    expect(restored.review.opening).toBe(review.opening)
    expect(restored.review.eco).toBe(review.eco)
    expect(restored.review.counts).toEqual(review.counts)
    expect(restored.review.accuracy).toEqual(review.accuracy)
    expect(restored.review.phases).toEqual(review.phases)
    expect(restored.review.acpl).toEqual(review.acpl)
    expect(restored.review.ratingEstimate).toEqual(review.ratingEstimate)
    expect(restored.review.lines).toEqual(review.lines)
    expect(restored.review.moves.map((m) => m.label)).toEqual(review.moves.map((m) => m.label))
    expect(restored.review.moves.map((m) => m.bestUci)).toEqual(review.moves.map((m) => m.bestUci))
    restored.review.moves.forEach((m, i) => {
      const orig = review.moves[i]!
      if (orig.gap === null) expect(m.gap).toBeNull()
      else expect(m.gap).toBeCloseTo(orig.gap, 6)
    })
  })

  it('preserves best moves even when engine PV lines are empty', async () => {
    const { pgn, review } = buildFromFixture('opera-game-1858.json', false)
    const restored = await unpackSharePayload(JSON.parse(JSON.stringify(packSharePayload(pgn, review))), book)
    expect(restored.review.moves.map((m) => m.bestUci)).toEqual(review.moves.map((m) => m.bestUci))
    expect(restored.review.moves.map((m) => m.label)).toEqual(review.moves.map((m) => m.label))
  })

  it('preserves clocks carried in the PGN', async () => {
    const pgn = '[White "Ann"]\n[Black "Bob"]\n[Result "*"]\n\n1. e4 {[%clk 0:03:00]} e5 {[%clk 0:02:55]} *'
    const g = parseGame(pgn)
    const review = buildReview(
      g,
      g.fens.map(() => ({ cp: 15, mate: null, best: null, secondCp: null, pv: [] })),
      book,
      { depth: 14, nodes: 400_000, hashMb: 16, engine: 'stockfish-19-lite-single' },
    )
    const restored = await unpackSharePayload(packSharePayload(pgn, review), book)
    expect(restored.review.moves.map((m) => m.clockMs)).toEqual([180_000, 175_000])
  })

  it('rebuilds older v4+ share payloads and stored reviews in place under current rules', async () => {
    const { pgn, review } = buildFromFixture('opera-game-1858.json', true)
    const oldPayload = { ...packSharePayload(pgn, review), av: MIN_REBUILD_VERSION }
    const unpacked = await unpackSharePayload(oldPayload, book)
    expect(unpacked.review.schemaVersion).toBe(ANALYSIS_VERSION)
    expect(unpacked.id).toBe(await reviewKey(pgn, review.settings))
    expect(unpacked.review.moves.map((m) => m.label)).toEqual(review.moves.map((m) => m.label))

    const oldReview = { ...review, schemaVersion: MIN_REBUILD_VERSION }
    const rebuilt = await rebuildReview(pgn, oldReview, book)
    expect(rebuilt.id).toBe(await reviewKey(pgn, review.settings))
    expect(rebuilt.review.schemaVersion).toBe(ANALYSIS_VERSION)
    expect(rebuilt.review.accuracy).toEqual(review.accuracy)
    expect(rebuilt.review.moves.map((m) => m.label)).toEqual(review.moves.map((m) => m.label))
  })

  it('rebuilds v4, v5, and v6 share payloads for kasparov-topalov-1999 to v7 with zero engine calls', async () => {
    const { pgn, review } = buildFromFixture('kasparov-topalov-1999.json', true)
    const v7Id = await reviewKey(pgn, review.settings)
    for (const oldVersion of [4, 5, 6] as const) {
      const oldPayload = { ...packSharePayload(pgn, review), av: oldVersion }
      const unpacked = await unpackSharePayload(oldPayload, book)
      expect(unpacked.id).toBe(v7Id)
      expect(unpacked.review.schemaVersion).toBe(ANALYSIS_VERSION)
      expect(unpacked.review.moves.map((m) => m.label)).toEqual(review.moves.map((m) => m.label))
      expect(unpacked.review.counts).toEqual(review.counts)
    }
  })

  it('rebuilds a real v5 share payload under v6 Miss rules with zero engine calls', async () => {
    const sample = JSON.parse(readFileSync(new URL('./v5-sample.json', import.meta.url), 'utf8')) as {
      id: string
      pgn: string
      sharePayload: { av: number }
      review: { settings: ReviewSettings }
    }
    expect(sample.sharePayload.av).toBe(5)
    const unpacked = await unpackSharePayload(sample.sharePayload, book)
    expect(unpacked.id).toBe(await reviewKey(sample.pgn, sample.review.settings))
    expect(unpacked.id).not.toBe(sample.id)
    expect(unpacked.review.schemaVersion).toBe(ANALYSIS_VERSION)
    expect(unpacked.review.moves[4]!.label).toBe('Blunder')
    expect(unpacked.review.moves[15]!.label).toBe('Mistake')
    expect(unpacked.review.moves[16]!.label).toBe('Mistake')
  })

  it('rejects malformed, wrong-version, or tampered payloads with ShareLinkError', async () => {
    const { pgn, review } = buildFromFixture('opera-game-1858.json', true)
    const base = packSharePayload(pgn, review)
    const tamper = (fn: (p: Record<string, unknown>) => void) => {
      const copy = JSON.parse(JSON.stringify(base)) as Record<string, unknown>
      fn(copy)
      return unpackSharePayload(copy, book)
    }

    await expect(unpackSharePayload(null, book)).rejects.toBeInstanceOf(ShareLinkError)
    await expect(tamper((p) => (p.v = 2))).rejects.toThrow(/newer version/)
    await expect(tamper((p) => (p.av = MIN_REBUILD_VERSION - 1))).rejects.toThrow(/older analysis rules/)
    await expect(tamper((p) => (p.av = ANALYSIS_VERSION + 1))).rejects.toThrow(/newer version/)
    await expect(tamper((p) => (p.p = 'not a pgn'))).rejects.toThrow(/PGN/)
    await expect(tamper((p) => (p.s = [0, 100, 16, 'x']))).rejects.toThrow(/settings/)
    await expect(tamper((p) => (p.e = []))).rejects.toThrow(/do not match/)
    await expect(tamper((p) => ((p.e as unknown[][])[0] = [0, null, 'not-uci']))).rejects.toThrow(
      /invalid engine line/,
    )
    await expect(tamper((p) => (p.g = { 999: 25 }))).rejects.toThrow(/runner-up/)
    await expect(tamper((p) => (p.g = { 0: 500 }))).rejects.toThrow(/runner-up/)
    // Syntactically valid UCI that is illegal in the position must fail with ShareLinkError, not raw chess.js Error.
    await expect(tamper((p) => ((p.e as unknown[][])[0] = [0, null, 'a1h8']))).rejects.toThrow(
      /do not match its PGN/,
    )
  })
})
