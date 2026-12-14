import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { openDB } from 'idb'
import {
  ANALYSIS_VERSION,
  MIN_REBUILD_VERSION,
  buildReview,
  createBook,
  freshProgress,
  parseGame,
  reviewKey,
  type PuzzleRecord,
  type Review,
} from '@chessreview/core'
import {
  indexedDbStore,
  memoryStore,
  summarize,
  type ReviewStore,
  type StoredReview,
} from '../src/services/storage'

const review = (winSeries: number[], over: Partial<Review> = {}): Review =>
  ({
    schemaVersion: ANALYSIS_VERSION,
    winSeries,
    accuracy: { white: 90, black: 80 },
    ...over,
  }) as unknown as Review
const stored = (id: string, r = review([50, 55, 60])): StoredReview => ({
  id,
  pgn: '1. e4 *',
  review: r,
  summary: summarize(r),
  createdAt: 1,
})

const puzzle = (id: string, attempts = 0): PuzzleRecord => ({
  id,
  player: 'me',
  gameId: 'g',
  opponent: 'you',
  date: null,
  tactic: null,
  checkedWith: { depth: 18, nodes: 1 },
  puzzle: null,
  progress: { ...freshProgress(), attempts },
})

describe('summarize', () => {
  it('keeps short series whole', () => {
    expect(summarize(review([50, 52, 51])).spark).toEqual([50, 52, 51])
  })
  it('downsamples long series to about 40 points and always keeps the last', () => {
    const ws = Array.from({ length: 157 }, (_, i) => i)
    const { spark } = summarize(review(ws))
    expect(spark.length).toBeLessThanOrEqual(41)
    expect(spark[0]).toBe(0)
    expect(spark.at(-1)).toBe(156)
  })
  it('carries the accuracy through', () => {
    expect(summarize(review([50, 50])).accuracy).toEqual({ white: 90, black: 80 })
  })
})

describe.each([
  ['memory', async (maxEvals?: number) => memoryStore(maxEvals)],
  ['indexedDB', async (maxEvals?: number) => indexedDbStore(`test-${Math.random()}`, maxEvals)],
])('%s store', (_, make) => {
  let store: ReviewStore
  beforeEach(async () => {
    store = await make()
  })

  it('round-trips reviews and finds them by id', async () => {
    expect(await store.getReview('a')).toBeUndefined()
    await store.putReview(stored('a'))
    expect((await store.getReview('a'))?.pgn).toBe('1. e4 *')
  })

  it('maintains lightweight metadata alongside reviews and removes both on delete', async () => {
    await store.putReview(stored('a', review([50, 60], { white: 'Ann', black: 'Bob', result: '1-0' })))
    expect(await store.allMeta()).toEqual([
      {
        id: 'a',
        white: 'Ann',
        black: 'Bob',
        result: '1-0',
        createdAt: 1,
        summary: { accuracy: { white: 90, black: 80 }, spark: [50, 60] },
      },
    ])
    await store.deleteReview('a')
    expect(await store.getReview('a')).toBeUndefined()
    expect(await store.allMeta()).toEqual([])
    expect((await store.summaries(['a'])).size).toBe(0)
  })

  it('returns summaries only for reviews that exist', async () => {
    await store.putReview(stored('a'))
    const s = await store.summaries(['a', 'missing'])
    expect([...s.keys()]).toEqual(['a'])
    expect(s.get('a')?.accuracy.white).toBe(90)
  })

  it('lists every stored review', async () => {
    expect(await store.allReviews()).toEqual([])
    await store.putReview(stored('a'))
    await store.putReview(stored('b'))
    expect((await store.allReviews()).map((r) => r.id).sort()).toEqual(['a', 'b'])
  })

  it('stores and deletes requests', async () => {
    await store.putRequest({ id: 'r', pgn: '1. e4 *', preset: 'standard', createdAt: 1 })
    expect((await store.getRequest('r'))?.preset).toBe('standard')
    await store.deleteRequest('r')
    expect(await store.getRequest('r')).toBeUndefined()
  })

  it('prunes reviews from older analysis versions when no loader is passed, and keeps current ones', async () => {
    await store.putReview(stored('old', review([50], { schemaVersion: ANALYSIS_VERSION - 1 })))
    await store.putReview(stored('new'))
    const res = await store.pruneStale()
    expect(res).toEqual({ rebuilt: 0, pruned: 1 })
    expect(await store.getReview('old')).toBeUndefined()
    expect(await store.getReview('new')).toBeDefined()
    expect((await store.allMeta()).map((m) => m.id)).toEqual(['new'])
  })

  it('rebuilds v4+ stored reviews in place, re-keys meta and puzzles, and prunes pre-v4 reviews', async () => {
    const emptyBook = createBook({ version: 1, positions: [], named: {} })
    const pgn = '[White "Ann"]\n[Black "Bob"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 1-0'
    const game = parseGame(pgn)
    const settings = { depth: 14, nodes: 400_000, hashMb: 16, engine: 'test' }
    const built = buildReview(
      game,
      game.fens.map(() => ({ cp: 20, mate: null, best: null, secondCp: null, pv: [] })),
      emptyBook,
      settings,
    )
    const oldId = await reviewKey(pgn, settings, MIN_REBUILD_VERSION)
    const newId = await reviewKey(pgn, settings)
    const oldStored: StoredReview = {
      id: oldId,
      pgn,
      review: { ...built, schemaVersion: MIN_REBUILD_VERSION },
      summary: summarize(built),
      createdAt: 42,
    }
    await store.putReview(oldStored)
    await store.putReview(stored('pre-v4', review([50], { schemaVersion: MIN_REBUILD_VERSION - 1 })))
    await store.putPuzzles([{ ...puzzle('p1'), gameId: oldId }])

    let bookLoads = 0
    const res = await store.pruneStale(async () => {
      bookLoads++
      return emptyBook
    })
    expect(res).toEqual({ rebuilt: 1, pruned: 1 })
    expect(bookLoads).toBe(1)
    expect(await store.getReview(oldId)).toBeUndefined()
    expect(await store.getReview('pre-v4')).toBeUndefined()
    const upgraded = await store.getReview(newId)
    expect(upgraded?.review.schemaVersion).toBe(ANALYSIS_VERSION)
    expect(upgraded?.createdAt).toBe(42)
    expect((await store.allMeta()).map((m) => m.id)).toEqual([newId])
    expect((await store.allPuzzles())[0]?.gameId).toBe(newId)

    // Second pass with all reviews current does not even load the opening book.
    expect(
      await store.pruneStale(async () => {
        bookLoads++
        return emptyBook
      }),
    ).toEqual({ rebuilt: 0, pruned: 0 })
    expect(bookLoads).toBe(1)
  })

  it('stores puzzles, replaces one written again, and keeps them when old reviews are pruned', async () => {
    expect(await store.allPuzzles()).toEqual([])
    await store.putPuzzles([puzzle('a'), puzzle('b')])
    await store.putPuzzles([puzzle('a', 3)])
    await store.putReview(stored('old', review([50], { schemaVersion: ANALYSIS_VERSION - 1 })))
    await store.pruneStale()
    const all = await store.allPuzzles()
    expect(all.map((p) => [p.id, p.progress.attempts]).sort()).toEqual([
      ['a', 3],
      ['b', 0],
    ])
  })

  it('caches position evaluations, keeps recently hit entries hot past the cap, and reports stats', async () => {
    const capped = await make(5)
    const sample = { eval: { cp: 25, mate: null }, best: 'e2e4', pv: ['e2e4'], depth: 16, nodes: 100 }
    for (let i = 1; i <= 5; i++) {
      await capped.putEval(`k${i}`, { ...sample, eval: { cp: i, mate: null } }, i * 100)
    }
    // Touching k1 refreshes its timestamp so k2 (oldest untouched) is evicted instead of k1.
    expect((await capped.getEval('k1', 100_000))?.eval.cp).toBe(1)
    await capped.putEval('k6', { ...sample, eval: { cp: 6, mate: null } }, 100_100)
    expect((await capped.getEval('k1'))?.eval.cp).toBe(1)
    expect(await capped.getEval('k2')).toBeUndefined()
    expect((await capped.getEval('k6'))?.eval.cp).toBe(6)
    expect(await capped.stats()).toEqual({ reviews: 0, puzzles: 0, evals: 5 })
    await capped.clearEvals()
    expect(await capped.stats()).toEqual({ reviews: 0, puzzles: 0, evals: 0 })
  })

  it('writes multiple reviews and metadata together in putReviews', async () => {
    await store.putReviews([
      stored('r1', review([50, 55], { white: 'Ann', black: 'Bob', result: '1-0' })),
      stored('r2', review([50, 45], { white: 'Cal', black: 'Dan', result: '0-1' })),
    ])
    expect((await store.allMeta()).map((m) => m.id).sort()).toEqual(['r1', 'r2'])
    expect((await store.getReview('r2'))?.review.black).toBe('Dan')
  })

  it('clears all stores at once', async () => {
    await store.putReview(stored('a'))
    await store.putRequest({ id: 'r', pgn: '1. e4 *', preset: 'standard', createdAt: 1 })
    await store.putPuzzles([puzzle('p')])
    await store.putEval('e', {
      eval: { cp: 0, mate: null },
      best: 'e2e4',
      pv: ['e2e4'],
      depth: 14,
      nodes: 10,
    })
    expect(await store.stats()).toEqual({ reviews: 1, puzzles: 1, evals: 1 })
    await store.clearAll()
    expect(await store.stats()).toEqual({ reviews: 0, puzzles: 0, evals: 0 })
    expect(await store.allMeta()).toEqual([])
    expect(await store.allRequests()).toEqual([])
  })
})

describe('upgrading from earlier storage versions', () => {
  it('upgrades from version 1, backfills metadata, and adds puzzles and evals', async () => {
    const name = `upgrade-v1-${Math.random()}`
    const old = await openDB(name, 1, {
      upgrade(d) {
        d.createObjectStore('reviews', { keyPath: 'id' })
        d.createObjectStore('requests', { keyPath: 'id' })
      },
    })
    await old.put(
      'reviews',
      stored('kept', review([50, 60], { white: 'Morphy', black: 'Duke', result: '1-0' })),
    )
    old.close()
    const store = await indexedDbStore(name)
    expect((await store.getReview('kept'))?.id).toBe('kept')
    expect((await store.allMeta()).map((m) => [m.id, m.white, m.black])).toEqual([['kept', 'Morphy', 'Duke']])
    await store.putPuzzles([puzzle('p')])
    expect(await store.allPuzzles()).toHaveLength(1)
  })

  it('upgrades from version 2, keeping reviews and puzzles and backfilling metadata', async () => {
    const name = `upgrade-v2-${Math.random()}`
    const old = await openDB(name, 2, {
      upgrade(d) {
        d.createObjectStore('reviews', { keyPath: 'id' })
        d.createObjectStore('requests', { keyPath: 'id' })
        d.createObjectStore('puzzles', { keyPath: 'id' })
      },
    })
    await old.put(
      'reviews',
      stored('r1', review([50, 55], { white: 'Ann', black: 'Bob', result: '1/2-1/2' })),
    )
    await old.put('puzzles', puzzle('p1', 2))
    old.close()
    const store = await indexedDbStore(name)
    expect((await store.allMeta()).map((m) => [m.id, m.white, m.result])).toEqual([['r1', 'Ann', '1/2-1/2']])
    expect((await store.summaries(['r1'])).get('r1')?.accuracy.white).toBe(90)
    expect((await store.allPuzzles()).map((p) => [p.id, p.progress.attempts])).toEqual([['p1', 2]])
  })

  it('skips a malformed v2 review record during v3 metadata backfill without hiding the rest', async () => {
    const name = `upgrade-v2-bad-${Math.random()}`
    const old = await openDB(name, 2, {
      upgrade(d) {
        d.createObjectStore('reviews', { keyPath: 'id' })
        d.createObjectStore('requests', { keyPath: 'id' })
        d.createObjectStore('puzzles', { keyPath: 'id' })
      },
    })
    await old.put('reviews', stored('r1', review([50, 55], { white: 'Ann', black: 'Bob', result: '1-0' })))
    await old.put('reviews', { id: 'r2', pgn: '1. e4 *', review: null, summary: null, createdAt: 2 })
    await old.put('reviews', stored('r3', review([50, 45], { white: 'Cal', black: 'Dan', result: '0-1' })))
    old.close()
    const store = await indexedDbStore(name)
    expect((await store.allMeta()).map((m) => m.id).sort()).toEqual(['r1', 'r3'])
  })
})
