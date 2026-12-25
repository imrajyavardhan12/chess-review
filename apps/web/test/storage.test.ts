import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { openDB } from 'idb'
import {
  ANALYSIS_VERSION,
  MIN_REBUILD_VERSION,
  buildReview,
  createBook,
  freshProgress,
  parseGame,
  reviewKey,
  settingsFor,
  type BookData,
  type PuzzleRecord,
  type Review,
} from '@chessreview/core'
import {
  indexedDbStore,
  memoryStore,
  metaOf,
  openStore,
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

  it('keeps real IndexedDB reviews intact when opening-book load fails during openStore, and upgrades on next start', async () => {
    const sample = JSON.parse(
      readFileSync(new URL('../../../packages/core/test/v5-sample.json', import.meta.url), 'utf8'),
    ) as { id: string; pgn: string; review: Review }
    const bookData = JSON.parse(
      readFileSync(new URL('../../../packages/core/src/data/openings.json', import.meta.url), 'utf8'),
    ) as BookData
    const book = createBook(bookData)

    const name = `openstore-book-fail-${Math.random()}`
    const old = await openDB(name, 3, {
      upgrade(d) {
        d.createObjectStore('reviews', { keyPath: 'id' })
        d.createObjectStore('meta', { keyPath: 'id' })
        d.createObjectStore('requests', { keyPath: 'id' })
        d.createObjectStore('puzzles', { keyPath: 'id' })
        d.createObjectStore('evals', { keyPath: 'key' }).createIndex('by-at', 'at')
      },
    })
    const v5Stored: StoredReview = {
      id: sample.id,
      pgn: sample.pgn,
      review: sample.review,
      summary: summarize(sample.review),
      createdAt: 100,
    }
    await old.put('reviews', v5Stored)
    await old.put('meta', metaOf(v5Stored))
    await old.put('requests', {
      id: 'req-v5',
      pgn: '1. e4 e5 *',
      preset: 'quick',
      engine: 'stockfish-19-lite-single',
      createdAt: 101,
    })
    await old.put('puzzles', { ...puzzle('p1', 2), gameId: sample.id })
    old.close()

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const store1 = await openStore(
        async () => {
          throw new TypeError('Failed to fetch')
        },
        { dbName: name, defaultEngineId: 'stockfish-19-lite-single' },
      )
      // Must NOT fall back to an empty memoryStore, and must NOT delete anything.
      expect((await store1.getReview(sample.id))?.review.schemaVersion).toBe(5)
      expect((await store1.allMeta()).map((m) => m.id)).toEqual([sample.id])
      expect(await store1.allRequests()).toHaveLength(1)
      expect(await store1.allPuzzles()).toHaveLength(1)

      // On the next start when the book loads, the real v5 review upgrades cleanly in place.
      const store2 = await openStore(async () => book, {
        dbName: name,
        defaultEngineId: 'stockfish-19-lite-single',
      })
      const v6Id = await reviewKey(sample.pgn, sample.review.settings)
      const upgraded = await store2.getReview(v6Id)
      expect(upgraded?.review.schemaVersion).toBe(ANALYSIS_VERSION)
      expect(upgraded?.review.moves[4]!.label).toBe('Blunder')
      expect(upgraded?.review.moves[15]!.label).toBe('Mistake')
      expect(upgraded?.review.moves[16]!.label).toBe('Mistake')
      expect(await store2.getReview(sample.id)).toBeUndefined()
    } finally {
      warn.mockRestore()
    }
  })

  it('re-keys unfinished requests during upgrade and records aliases for rebuilt reviews', async () => {
    const sample = JSON.parse(
      readFileSync(new URL('../../../packages/core/test/v5-sample.json', import.meta.url), 'utf8'),
    ) as { id: string; pgn: string; review: Review }
    const bookData = JSON.parse(
      readFileSync(new URL('../../../packages/core/src/data/openings.json', import.meta.url), 'utf8'),
    ) as BookData
    const book = createBook(bookData)

    const pendingPgn = '[White "Ann"]\n[Black "Bob"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 1-0'
    const v5ReqId = await reviewKey(pendingPgn, settingsFor('quick', 'stockfish-19-lite-single'), 5)
    const v6ReqId = await reviewKey(pendingPgn, settingsFor('quick', 'stockfish-19-lite-single'))
    const legacyPgn = '1. d4 d5 *'
    const v5LegacyReqId = await reviewKey(legacyPgn, settingsFor('standard', 'stockfish-19-lite-single'), 5)
    const v6LegacyReqId = await reviewKey(legacyPgn, settingsFor('standard', 'stockfish-19-lite-single'))

    const name = `upgrade-v3-to-v4-${Math.random()}`
    const old = await openDB(name, 3, {
      upgrade(d) {
        d.createObjectStore('reviews', { keyPath: 'id' })
        d.createObjectStore('meta', { keyPath: 'id' })
        d.createObjectStore('requests', { keyPath: 'id' })
        d.createObjectStore('puzzles', { keyPath: 'id' })
        d.createObjectStore('evals', { keyPath: 'key' }).createIndex('by-at', 'at')
      },
    })
    const v5Stored: StoredReview = {
      id: sample.id,
      pgn: sample.pgn,
      review: sample.review,
      summary: summarize(sample.review),
      createdAt: 42,
    }
    await old.put('reviews', v5Stored)
    await old.put('meta', metaOf(v5Stored))
    await old.put('requests', {
      id: v5ReqId,
      pgn: pendingPgn,
      preset: 'quick',
      engine: 'stockfish-19-lite-single',
      createdAt: 10,
    })
    await old.put('requests', {
      id: v5LegacyReqId,
      pgn: legacyPgn,
      preset: 'standard',
      createdAt: 11,
    })
    await old.put('puzzles', {
      ...puzzle('p-miss', 3),
      gameId: sample.id,
      puzzle: {
        moveIndex: 4,
        fen: sample.review.fens[4]!,
        color: 'w',
        solution: sample.review.moves[4]!.bestUci,
        solutionSan: sample.review.moves[4]!.bestSan,
        line: [sample.review.moves[4]!.bestUci],
        playedUci: sample.review.moves[4]!.uci,
        playedSan: sample.review.moves[4]!.san,
        label: 'Miss',
        loss: sample.review.moves[4]!.loss,
        winBefore: sample.review.moves[4]!.winBefore,
        phase: 'opening',
        bestWin: 86,
        gap: 30,
      },
    })
    old.close()

    const store = await openStore(async () => book, {
      dbName: name,
      defaultEngineId: 'stockfish-19-lite-single',
    })
    const v6Id = await reviewKey(sample.pgn, sample.review.settings)

    // Unfinished requests are re-keyed to their v6 ids.
    expect(await store.getRequest(v5ReqId)).toBeUndefined()
    expect((await store.getRequest(v6ReqId))?.pgn).toBe(pendingPgn)
    expect(await store.getRequest(v5LegacyReqId)).toBeUndefined()
    expect((await store.getRequest(v6LegacyReqId))?.pgn).toBe(legacyPgn)

    // Old review id resolves via alias to the rebuilt v6 id; Train puzzle gets remapped and refreshed.
    expect(await store.resolveId(sample.id)).toBe(v6Id)
    const puz = (await store.allPuzzles())[0]!
    expect(puz.gameId).toBe(v6Id)
    expect(puz.puzzle?.label).toBe('Blunder')
    expect(puz.progress.attempts).toBe(3)

    // Deleting the review also drops the alias so old links report missing.
    await store.deleteReview(v6Id)
    expect(await store.resolveId(sample.id)).toBe(sample.id)
    expect(await store.getReview(v6Id)).toBeUndefined()
  })

  it('commits upgrade work in batches, resumes part-way, and skips reviews deleted mid-upgrade', async () => {
    const sample = JSON.parse(
      readFileSync(new URL('../../../packages/core/test/v5-sample.json', import.meta.url), 'utf8'),
    ) as { id: string; pgn: string; review: Review }
    const bookData = JSON.parse(
      readFileSync(new URL('../../../packages/core/src/data/openings.json', import.meta.url), 'utf8'),
    ) as BookData
    const book = createBook(bookData)

    const name = `upgrade-batched-${Math.random()}`
    const seededIds: string[] = []
    const expectedV6Ids: string[] = []
    {
      const s = await indexedDbStore(name)
      // Create 15 distinct real v5 reviews (distinct Round headers -> distinct v5 & v6 ids) with linked puzzles.
      for (let i = 0; i < 15; i++) {
        const pgn = `[Round "${i}"]\n${sample.pgn}`
        const v5Id = await reviewKey(pgn, sample.review.settings, 5)
        const v6Id = await reviewKey(pgn, sample.review.settings)
        const v5Rev: Review = {
          ...sample.review,
          headers: { ...sample.review.headers, Round: String(i) },
        }
        seededIds.push(v5Id)
        expectedV6Ids.push(v6Id)
        await s.putReview({
          id: v5Id,
          pgn,
          review: v5Rev,
          summary: summarize(v5Rev),
          createdAt: 100 + i,
        })
        await s.putPuzzles([{ ...puzzle(`p-${i}`, i), gameId: v5Id }])
      }
    }

    // Abort mid-upgrade after the first batch commits, simulating a tab closed part-way.
    const s1 = await indexedDbStore(name)
    let firstPassProgress = 0
    await expect(
      s1.pruneStale(
        async () => book,
        'stockfish-19-lite-single',
        (done) => {
          firstPassProgress = done
          if (done === 11) throw new Error('simulated tab close')
        },
      ),
    ).rejects.toThrow(/simulated tab close/)
    expect(firstPassProgress).toBe(11)

    // At least the first batch (10 reviews) must already be committed as v6 in storage!
    const midReviews = await s1.allReviews()
    const midV6 = midReviews.filter((r) => r.review.schemaVersion === ANALYSIS_VERSION)
    const midV5 = midReviews.filter((r) => r.review.schemaVersion === 5)
    expect(midV6.length).toBeGreaterThanOrEqual(10)
    expect(midV5.length).toBe(15 - midV6.length)

    // Delete one remaining v5 review while the second pass is in progress to ensure it is not resurrected.
    const doomedV5Id = midV5[0]!.id
    const doomedIdx = seededIds.indexOf(doomedV5Id)
    const doomedV6Id = expectedV6Ids[doomedIdx]!
    const s2 = await indexedDbStore(name)
    let deleted = false
    const res2 = await s2.pruneStale(
      async () => book,
      'stockfish-19-lite-single',
      (done) => {
        if (done === 1 && !deleted) {
          deleted = true
          void s2.deleteReview(doomedV5Id)
        }
      },
    )
    // Only the remaining (non-deleted) reviews are rebuilt on the second start.
    expect(res2.rebuilt).toBe(midV5.length - 1)
    expect(await s2.getReview(doomedV5Id)).toBeUndefined()
    expect(await s2.getReview(doomedV6Id)).toBeUndefined()
    expect(await s2.resolveId(doomedV5Id)).toBe(doomedV5Id)

    // Both halves (first batch and second batch) work via old links and puzzles.
    for (let i = 0; i < 15; i++) {
      if (i === doomedIdx) continue
      expect(await s2.resolveId(seededIds[i]!)).toBe(expectedV6Ids[i])
      expect((await s2.getReview(expectedV6Ids[i]!))?.review.schemaVersion).toBe(ANALYSIS_VERSION)
      const p = (await s2.allPuzzles()).find((x) => x.id === `p-${i}`)
      expect(p?.gameId).toBe(expectedV6Ids[i])
      expect(p?.progress.attempts).toBe(i)
    }
  })

  it('keeps an unrebuildable v5 review readable instead of pruning it, while still pruning pre-v4 reviews', async () => {
    const sample = JSON.parse(
      readFileSync(new URL('../../../packages/core/test/v5-sample.json', import.meta.url), 'utf8'),
    ) as { id: string; pgn: string; review: Review }
    const bookData = JSON.parse(
      readFileSync(new URL('../../../packages/core/src/data/openings.json', import.meta.url), 'utf8'),
    ) as BookData
    const book = createBook(bookData)

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      for (const store of [memoryStore(), await indexedDbStore(`unrebuildable-${Math.random()}`)]) {
        // Corrupt PGN makes rebuildReview throw, but schemaVersion is 5 (not pre-v4).
        const broken: StoredReview = {
          id: 'broken-v5',
          pgn: 'not a valid pgn at all %%%%',
          review: sample.review,
          summary: summarize(sample.review),
          createdAt: 10,
        }
        const good: StoredReview = {
          id: sample.id,
          pgn: sample.pgn,
          review: sample.review,
          summary: summarize(sample.review),
          createdAt: 11,
        }
        await store.putReview(broken)
        await store.putReview(good)
        await store.putReview(stored('pre-v4', review([50], { schemaVersion: MIN_REBUILD_VERSION - 1 })))
        await store.putPuzzles([{ ...puzzle('p-broken', 1), gameId: 'broken-v5' }])

        const res = await store.pruneStale(async () => book, 'stockfish-19-lite-single')
        expect(res).toEqual({ rebuilt: 1, pruned: 1 })
        // Pre-v4 review is pruned.
        expect(await store.getReview('pre-v4')).toBeUndefined()
        // Good v5 review is rebuilt to v6.
        const v6Id = await reviewKey(sample.pgn, sample.review.settings)
        expect((await store.getReview(v6Id))?.review.schemaVersion).toBe(ANALYSIS_VERSION)
        // Unrebuildable v5 review stays readable with its puzzle untouched.
        expect((await store.getReview('broken-v5'))?.review.schemaVersion).toBe(5)
        expect((await store.allMeta()).some((m) => m.id === 'broken-v5')).toBe(true)
        expect((await store.allPuzzles())[0]?.gameId).toBe('broken-v5')
      }
      expect(warn).toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('skips an unreadable stored request instead of stopping the upgrade', async () => {
    const sample = JSON.parse(
      readFileSync(new URL('../../../packages/core/test/v5-sample.json', import.meta.url), 'utf8'),
    ) as { id: string; pgn: string; review: Review }
    const bookData = JSON.parse(
      readFileSync(new URL('../../../packages/core/src/data/openings.json', import.meta.url), 'utf8'),
    ) as BookData
    const book = createBook(bookData)

    const goodReqPgn = '1. e4 e5 2. Nf3 *'
    const oldGoodReqId = await reviewKey(goodReqPgn, settingsFor('quick', 'stockfish-19-lite-single'), 5)
    const newGoodReqId = await reviewKey(goodReqPgn, settingsFor('quick', 'stockfish-19-lite-single'))

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      for (const store of [memoryStore(), await indexedDbStore(`bad-req-${Math.random()}`)]) {
        await store.putReview({
          id: sample.id,
          pgn: sample.pgn,
          review: sample.review,
          summary: summarize(sample.review),
          createdAt: 1,
        })
        // Malformed request without a pgn string (would make reviewKey throw if not handled per-request).
        await store.putRequest({
          id: 'bad-req',
          pgn: undefined as unknown as string,
          preset: 'quick',
          engine: 'stockfish-19-lite-single',
          createdAt: 2,
        })
        await store.putRequest({
          id: oldGoodReqId,
          pgn: goodReqPgn,
          preset: 'quick',
          engine: 'stockfish-19-lite-single',
          createdAt: 3,
        })

        const res = await store.pruneStale(async () => book, 'stockfish-19-lite-single')
        expect(res).toEqual({ rebuilt: 1, pruned: 0 })
        const v6Id = await reviewKey(sample.pgn, sample.review.settings)
        expect((await store.getReview(v6Id))?.review.schemaVersion).toBe(ANALYSIS_VERSION)
        expect((await store.getRequest(newGoodReqId))?.pgn).toBe(goodReqPgn)
        expect(await store.getRequest(oldGoodReqId)).toBeUndefined()
      }
      expect(warn).toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('re-keys pending requests even when the opening book fails to load, while leaving stored reviews untouched', async () => {
    const sample = JSON.parse(
      readFileSync(new URL('../../../packages/core/test/v5-sample.json', import.meta.url), 'utf8'),
    ) as { id: string; pgn: string; review: Review }
    const reqPgn = '1. e4 e5 2. Nf3 Nc6 *'
    const oldReqId = await reviewKey(reqPgn, settingsFor('quick', 'stockfish-19-lite-single'), 5)
    const newReqId = await reviewKey(reqPgn, settingsFor('quick', 'stockfish-19-lite-single'))

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const dbName = `req-book-fail-${Math.random()}`
      const seed = await indexedDbStore(dbName)
      await seed.putReview({
        id: sample.id,
        pgn: sample.pgn,
        review: sample.review,
        summary: summarize(sample.review),
        createdAt: 1,
      })
      await seed.putReview(stored('pre-v4', review([50], { schemaVersion: MIN_REBUILD_VERSION - 1 })))
      await seed.putRequest({
        id: oldReqId,
        pgn: reqPgn,
        preset: 'quick',
        engine: 'stockfish-19-lite-single',
        createdAt: 2,
      })

      const store = await openStore(
        async () => {
          throw new TypeError('Failed to fetch')
        },
        { dbName, defaultEngineId: 'stockfish-19-lite-single' },
      )

      // Pending request must already be re-keyed to v6 so resumePending saves under the v6 id.
      expect(await store.getRequest(oldReqId)).toBeUndefined()
      expect((await store.getRequest(newReqId))?.pgn).toBe(reqPgn)
      expect(await store.resolveId(oldReqId)).toBe(newReqId)
      // Stored reviews (both v5 and pre-v4) must remain completely untouched when the book failed.
      expect((await store.getReview(sample.id))?.review.schemaVersion).toBe(5)
      expect((await store.getReview('pre-v4'))?.review.schemaVersion).toBe(MIN_REBUILD_VERSION - 1)
    } finally {
      warn.mockRestore()
    }
  })

  it('drops a leftover v5 request whose rebuildable review is already stored without writing a new request or alias', async () => {
    const sample = JSON.parse(
      readFileSync(new URL('../../../packages/core/test/v5-sample.json', import.meta.url), 'utf8'),
    ) as { id: string; pgn: string; review: Review }
    const bookData = JSON.parse(
      readFileSync(new URL('../../../packages/core/src/data/openings.json', import.meta.url), 'utf8'),
    ) as BookData
    const book = createBook(bookData)
    const v6Id = await reviewKey(sample.pgn, sample.review.settings)

    for (const store of [memoryStore(), await indexedDbStore(`leftover-req-${Math.random()}`)]) {
      // Finished v5 review AND a leftover v5 request with the exact same id.
      await store.putReview({
        id: sample.id,
        pgn: sample.pgn,
        review: sample.review,
        summary: summarize(sample.review),
        createdAt: 1,
      })
      await store.putRequest({
        id: sample.id,
        pgn: sample.pgn,
        preset: 'standard',
        engine: sample.review.settings.engine,
        createdAt: 1,
      })

      // Opening book fails on startup: leftover request must be deleted, no v6 request created,
      // and no alias X -> Y written (so opening X in this session still finds the stored v5 review).
      await expect(
        store.pruneStale(async () => {
          throw new TypeError('Failed to fetch')
        }, sample.review.settings.engine),
      ).rejects.toThrow(TypeError)

      expect(await store.getRequest(sample.id)).toBeUndefined()
      expect(await store.getRequest(v6Id)).toBeUndefined()
      expect(await store.resolveId(sample.id)).toBe(sample.id)
      expect((await store.getReview(sample.id))?.review.schemaVersion).toBe(5)

      // Next start when the book loads: rebuild upgrades X -> Y and writes the alias.
      const res = await store.pruneStale(async () => book, sample.review.settings.engine)
      expect(res).toEqual({ rebuilt: 1, pruned: 0 })
      expect(await store.resolveId(sample.id)).toBe(v6Id)
      expect((await store.getReview(v6Id))?.review.schemaVersion).toBe(ANALYSIS_VERSION)
    }
  })

  it('upgrades stored v4, v5, and v6 reviews to v7 in place with zero engine calls and collapses v5 -> v6 -> v7 aliases', async () => {
    const sample = JSON.parse(
      readFileSync(new URL('../../../packages/core/test/v5-sample.json', import.meta.url), 'utf8'),
    ) as { id: string; pgn: string; review: Review }
    const bookData = JSON.parse(
      readFileSync(new URL('../../../packages/core/src/data/openings.json', import.meta.url), 'utf8'),
    ) as BookData
    const book = createBook(bookData)

    const v4Pgn = `[Round "4"]\n${sample.pgn}`
    const v5Pgn = sample.pgn
    const v6Pgn = `[Round "6"]\n${sample.pgn}`
    const v4Id = await reviewKey(v4Pgn, sample.review.settings, 4)
    const v5Id = sample.id
    const v6AliasFromV5 = await reviewKey(v5Pgn, sample.review.settings, 6)
    const v6Id = await reviewKey(v6Pgn, sample.review.settings, 6)

    const expectedV4ToV7 = await reviewKey(v4Pgn, sample.review.settings)
    const expectedV5ToV7 = await reviewKey(v5Pgn, sample.review.settings)
    const expectedV6ToV7 = await reviewKey(v6Pgn, sample.review.settings)

    const store = await indexedDbStore(`v4-v5-v6-to-v7-${Math.random()}`)
    const v4Rev: Review = {
      ...sample.review,
      schemaVersion: 4,
      headers: { ...sample.review.headers, Round: '4' },
    }
    const v6RevForV5: Review = { ...sample.review, schemaVersion: 6 }
    const v6Rev: Review = {
      ...sample.review,
      schemaVersion: 6,
      headers: { ...sample.review.headers, Round: '6' },
    }

    // Seed a v4 review, a v6 review that already had a v5 -> v6 alias, and a fresh v6 review.
    await store.putReview({ id: v4Id, pgn: v4Pgn, review: v4Rev, summary: summarize(v4Rev), createdAt: 1 })
    await store.putReview(
      {
        id: v6AliasFromV5,
        pgn: v5Pgn,
        review: v6RevForV5,
        summary: summarize(v6RevForV5),
        createdAt: 2,
      },
      { [v5Id]: v6AliasFromV5 },
    )
    await store.putReview({ id: v6Id, pgn: v6Pgn, review: v6Rev, summary: summarize(v6Rev), createdAt: 3 })

    const res = await store.pruneStale(async () => book, sample.review.settings.engine)
    expect(res).toEqual({ rebuilt: 3, pruned: 0 })

    // All three resolve cleanly to their v7 ids, including the two-hop v5 -> v6 -> v7 alias.
    expect(await store.resolveId(v4Id)).toBe(expectedV4ToV7)
    expect(await store.resolveId(v5Id)).toBe(expectedV5ToV7)
    expect(await store.resolveId(v6AliasFromV5)).toBe(expectedV5ToV7)
    expect(await store.resolveId(v6Id)).toBe(expectedV6ToV7)

    for (const id of [expectedV4ToV7, expectedV5ToV7, expectedV6ToV7]) {
      expect((await store.getReview(id))?.review.schemaVersion).toBe(ANALYSIS_VERSION)
    }
  })
})
