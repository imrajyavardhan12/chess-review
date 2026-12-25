import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import {
  ANALYSIS_VERSION,
  InvalidPgnError,
  createBook,
  emptyBook,
  exportBackup,
  freshProgress,
  importBackup,
  importJson,
  legalUci,
  parseGame,
  reviewKey,
  settingsFor,
  type BookData,
  type AnalyseRequest,
  type PuzzleRecord,
  type Review,
} from '@chessreview/core'
import { EngineError, type PoolEngine } from '@chessreview/engine'
import { EngineHost } from '../src/services/engine-host'
import { EngineNotInstalled } from '../src/services/full-engine'
import { ReviewService, type JobState } from '../src/services/reviews'
import { indexedDbStore, memoryStore, openStore, type ReviewStore } from '../src/services/storage'

const PGN = '[White "Ann"]\n[Black "Bob"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 1-0'

/** Deterministic fake: "best" is the first legal move, score zero. `gate` lets a test hold searches open. */
function setup(
  opts: { gate?: Promise<void>; fail?: string; engineFailure?: boolean; now?: () => number } = {},
) {
  const calls: AnalyseRequest[] = []
  const create = async (): Promise<PoolEngine> => ({
    async analyse(req) {
      calls.push(req)
      await opts.gate
      if (opts.fail) throw opts.engineFailure ? new EngineError(opts.fail) : new Error(opts.fail)
      const best = legalUci(req.fen)[0] ?? null
      return {
        eval: { cp: 0, mate: null },
        best,
        pv: best ? [best] : [],
        depth: req.depth,
        nodes: req.nodes,
      }
    },
    dispose() {},
  })
  const store = memoryStore()
  const host = new EngineHost(create, 2, 60_000)
  const make = (s: ReviewStore = store) =>
    new ReviewService({
      store: s,
      engine: async () => host,
      loadBook: async () => emptyBook,
      engineId: 'fake',
      now: opts.now ?? (() => 1),
    })
  return { calls, store, service: make(), make }
}

const finish = (service: ReviewService, id: string) =>
  new Promise<JobState>((resolve) => {
    const off = service.subscribe(id, (s) => {
      if (s.status !== 'running') {
        off()
        resolve(s)
      }
    })
  })

describe('ReviewService', () => {
  it('reviews a game, stores it, and clears the request', async () => {
    const { service, store, calls } = setup()
    const id = await service.start(PGN, 'quick')
    const state = await finish(service, id)
    expect(state.status).toBe('done')
    if (state.status !== 'done') return
    expect(state.review.moves).toHaveLength(4)
    expect(state.review.settings).toMatchObject({ engine: 'fake', depth: 14 })
    expect((await store.getReview(id))?.review.white).toBe('Ann')
    expect(await store.getRequest(id)).toBeUndefined()
    expect(calls.length).toBeGreaterThan(0)
  })

  it('gives the same id for the same game and preset, and a different one for another preset', async () => {
    const { service } = setup()
    expect(await service.idFor(PGN, 'quick')).toBe(await service.idFor(PGN, 'quick'))
    expect(await service.idFor(PGN, 'quick')).not.toBe(await service.idFor(PGN, 'deep'))
    expect(await service.idFor(PGN, 'quick')).toMatch(/^[0-9a-f]{16}$/)
  })

  it('does no engine work for a game it has already reviewed', async () => {
    const { service, calls } = setup()
    const id = await service.start(PGN, 'quick')
    await finish(service, id)
    const before = calls.length
    expect(await service.start(PGN, 'quick')).toBe(id)
    expect((await service.open(id)).status).toBe('done')
    expect(calls.length).toBe(before)
  })

  it('reports progress up to the total before finishing', async () => {
    const { service } = setup()
    const id = await service.start(PGN, 'quick')
    const seen: JobState[] = []
    const off = service.subscribe(id, (s) => seen.push(s))
    await finish(service, id)
    off()
    const progress = seen.filter((s): s is Extract<JobState, { status: 'running' }> => s.status === 'running')
    const last = progress.at(-1)
    expect(last).toBeDefined()
    expect(last!.done).toBeLessThanOrEqual(last!.total)
    expect(seen.at(-1)?.status).toBe('done')
  })

  it('estimates the time left once it has seen enough steps, reaching zero at the end', async () => {
    let t = 0
    const { service } = setup({ now: () => (t += 400) })
    const id = await service.start(PGN, 'quick')
    const seen: JobState[] = []
    const off = service.subscribe(id, (s) => seen.push(s))
    await finish(service, id)
    off()
    const etas = seen.flatMap((s) => (s.status === 'running' ? [s.etaMs] : []))
    expect(etas[0]).toBeNull() // no guess before there is a rate
    expect(etas.some((e) => e !== null && e > 0)).toBe(true)
    expect(etas.at(-1)).toBe(0)
  })

  it('rejects a PGN it cannot read and leaves nothing behind', async () => {
    const { service, store } = setup()
    await expect(service.start('1. e4 e5 2. Rxd8 *', 'quick')).rejects.toBeInstanceOf(InvalidPgnError)
    expect(await store.getRequest(await service.idFor('1. e4 e5 2. Rxd8 *', 'quick'))).toBeUndefined()
  })

  it('says "missing" for a review it has never heard of', async () => {
    const { service } = setup()
    expect(await service.open('deadbeefdeadbeef')).toEqual({ status: 'missing' })
  })

  it('resumes a review after a reload, from the stored request alone', async () => {
    const gate = new Promise<void>(() => undefined) // first session never finishes: the tab is closed
    const first = setup({ gate })
    const id = await first.service.start(PGN, 'quick')
    expect(await first.store.getRequest(id)).toBeDefined()

    const second = setup()
    await second.store.putRequest((await first.store.getRequest(id))!)
    const state = await finish(second.service, id)
    expect(state.status).toBe('done')
    expect(await second.store.getRequest(id)).toBeUndefined()
  })

  it('cancels a running review and forgets it', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { service, store } = setup({ gate })
    const id = await service.start(PGN, 'quick')
    const outcome = finish(service, id)
    service.cancel(id)
    release()
    expect(await outcome).toEqual({ status: 'missing' })
    expect(await store.getRequest(id)).toBeUndefined()
    expect(await store.getReview(id)).toBeUndefined()
  })

  it('surfaces engine failures but keeps the request so a reload can retry', async () => {
    const { service, store } = setup({ fail: 'worker died' })
    const id = await service.start(PGN, 'quick')
    const state = await finish(service, id)
    expect(state).toMatchObject({ status: 'error', message: expect.stringContaining('worker died') })
    expect(await store.getRequest(id)).toBeDefined()
  })

  it('explains an engine that cannot start in terms the user can act on', async () => {
    const { service } = setup({
      fail: 'Timed out: the engine did not answer the UCI handshake.',
      engineFailure: true,
    })
    const id = await service.start(PGN, 'quick')
    const state = await finish(service, id)
    expect(state).toMatchObject({
      status: 'error',
      message: expect.stringMatching(/engine couldn’t run in this browser.*WebAssembly/),
    })
  })

  it('runs reviews one at a time, in order', async () => {
    const { service } = setup()
    const other = '1. d4 d5 2. c4 e6 *'
    // Started one after the other: concurrent starts have no defined order (each awaits an async hash).
    const a = await service.start(PGN, 'quick')
    const b = await service.start(other, 'quick')
    const order: string[] = []
    await Promise.all([
      finish(service, a).then(() => order.push('a')),
      finish(service, b).then(() => order.push('b')),
    ])
    expect(order).toEqual(['a', 'b'])
  })

  it('stops notifying a listener after it unsubscribes', async () => {
    const { service } = setup()
    const id = await service.start(PGN, 'quick')
    let count = 0
    const off = service.subscribe(id, () => count++)
    await new Promise((r) => setTimeout(r, 0))
    off()
    const at = count
    await finish(service, id)
    expect(count).toBe(at)
  })

  it('never notifies a listener that unsubscribes before open resolves', async () => {
    const { service } = setup()
    const id = await service.start(PGN, 'quick')
    await finish(service, id)
    let called = 0
    const off = service.subscribe(id, () => called++)
    off() // synchronous unsubscribe before open() microtask settles
    await new Promise((r) => setTimeout(r, 10))
    expect(called).toBe(0)
  })

  it('evicts old completed reviews from memory once the cache bound is exceeded', async () => {
    const { store, make } = setup()
    let reads = 0
    const tracked: ReviewStore = {
      ...store,
      getReview: async (id) => {
        reads++
        return store.getReview(id)
      },
    }
    const service = make(tracked)
    const ids: string[] = []
    for (let i = 1; i <= 20; i++) {
      const pgn = `[White "P${i}"]\n[Black "Q"]\n[Result "*"]\n\n1. e4 e5 *`
      const id = await service.start(pgn, 'quick')
      await finish(service, id)
      ids.push(id)
    }
    reads = 0
    // The earliest completed review should have been evicted from RAM and re-read from storage.
    expect((await service.open(ids[0]!)).status).toBe('done')
    expect(reads).toBe(1)
  })

  it('keeps a recently closed review hot instead of evicting it by original queue order', async () => {
    const { store, make } = setup()
    let reads = 0
    const tracked: ReviewStore = {
      ...store,
      getReview: async (id) => {
        reads++
        return store.getReview(id)
      },
    }
    const service = make(tracked)
    const firstId = await service.start('[White "First"]\n[Black "Q"]\n[Result "*"]\n\n1. e4 e5 *', 'quick')
    // Keep a subscriber attached to the first review while 17 other reviews finish.
    const keepOpen = service.subscribe(firstId, () => undefined)
    await finish(service, firstId)
    const others: string[] = []
    for (let i = 1; i <= 17; i++) {
      const id = await service.start(`[White "P${i}"]\n[Black "Q"]\n[Result "*"]\n\n1. e4 e5 *`, 'quick')
      await finish(service, id)
      others.push(id)
    }
    // Closing the first review now makes it the most recently used; an older untouched review should evict instead.
    keepOpen()
    reads = 0
    expect((await service.open(firstId)).status).toBe('done')
    expect(reads).toBe(0)
    expect((await service.open(others[0]!)).status).toBe('done')
    expect(reads).toBe(1)
  })

  it('coalesces concurrent open calls for the same stored request without launching twice', async () => {
    const gate = new Promise<void>(() => undefined)
    const first = setup({ gate })
    const id = await first.service.start(PGN, 'quick')
    const req = (await first.store.getRequest(id))!

    let writes = 0
    const second = setup()
    await second.store.putRequest(req)
    const tracked: ReviewStore = {
      ...second.store,
      putReview: async (r) => {
        writes++
        return second.store.putReview(r)
      },
    }
    const service = second.make(tracked)
    // Two concurrent opens before the async IndexedDB read settles must launch only one engine run.
    const [a, b] = await Promise.all([service.open(id), service.open(id)])
    expect(a.status).toBe('running')
    expect(b.status).toBe('running')
    await finish(service, id)
    // Allow any duplicate queued run to flush if one was erroneously scheduled.
    await new Promise((r) => setTimeout(r, 20))
    expect(writes).toBe(1)
  })

  it('keys a review by its engine, and resumes a request with the engine it asked for', async () => {
    const gate = new Promise<void>(() => undefined)
    const first = setup({ gate })
    expect(await first.service.idFor(PGN, 'quick', 'full')).not.toBe(await first.service.idFor(PGN, 'quick'))
    const id = await first.service.start(PGN, 'quick', 'full')
    expect(await first.store.getRequest(id)).toMatchObject({ engine: 'full' })

    const second = setup()
    await second.store.putRequest((await first.store.getRequest(id))!)
    const state = await finish(second.service, id)
    expect(state.status === 'done' && state.review.settings.engine).toBe('full')
  })

  it('reports an engine that is not available on this device in words the user can act on', async () => {
    const { store } = setup()
    const service = new ReviewService({
      store,
      engine: async () => {
        throw new EngineNotInstalled()
      },
      loadBook: async () => emptyBook,
      engineId: 'fake',
    })
    const state = await finish(service, await service.start(PGN, 'quick'))
    expect(state).toMatchObject({ status: 'error', message: expect.stringContaining('isn’t downloaded') })
  })

  it('queues a batch in order, reports it while it runs, and notifies on every change', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r)) // holds the engine so the queue can be seen
    const { service } = setup({ gate })
    const other = '1. d4 d5 2. c4 e6 *'
    let changes = 0
    service.onChange(() => changes++)
    const ids = await service.startMany([PGN, other], 'quick')
    expect(service.active().map((a) => a.id)).toEqual(ids)
    release()
    const states = await Promise.all(ids.map((id) => finish(service, id)))
    expect(states.map((s) => s.status)).toEqual(['done', 'done'])
    expect(service.active()).toEqual([])
    expect(service.completed).toBe(2)
    expect(changes).toBeGreaterThan(2)
  })

  it('cancels a whole batch', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { service, store } = setup({ gate })
    const ids = await service.startMany([PGN, '1. d4 d5 *'], 'quick')
    const outcomes = Promise.all(ids.map((id) => finish(service, id)))
    service.cancelAll()
    release()
    expect((await outcomes).map((s) => s.status)).toEqual(['missing', 'missing'])
    expect(await store.allRequests()).toEqual([])
  })

  it('resumes every unfinished request from an earlier session, oldest first', async () => {
    const gate = new Promise<void>(() => undefined) // the first session never finishes
    const first = setup({ gate })
    const ids = await first.service.startMany([PGN, '1. d4 d5 *'], 'quick')
    const second = setup()
    for (const r of await first.store.allRequests()) await second.store.putRequest(r)
    await second.service.resumePending()
    expect(
      second.service
        .active()
        .map((a) => a.id)
        .sort(),
    ).toEqual([...ids].sort())
    const states = await Promise.all(ids.map((id) => finish(second.service, id)))
    expect(states.map((s) => s.status)).toEqual(['done', 'done'])
  })

  it('parses fixtures the same way the service does', () => {
    expect(parseGame(PGN).moves).toHaveLength(4)
  })

  it('reuses cached evaluations for shared opening positions across reviews', async () => {
    const { service, calls } = setup()
    const a = await service.start(PGN, 'quick')
    await finish(service, a)
    const afterFirst = calls.length

    // Second game shares the first 3 plies (start, after 1.e4, after 1...e5) and diverges at move 2.
    const b = await service.start(
      '[White "Ann"]\n[Black "Cal"]\n[Result "*"]\n\n1. e4 e5 2. Bc4 Nc6 *',
      'quick',
    )
    await finish(service, b)
    const afterSecond = calls.length
    // Only the 2 new positions (plus 1 runner-up search for 2...Nc6) run; all 3 shared opening plies hit cache.
    expect(afterSecond - afterFirst).toBe(3)

    // A third game with the same moves (different headers -> different review id) hits cache on every search including searchMoves.
    const c = await service.start(
      '[White "Ann"]\n[Black "Dan"]\n[Result "*"]\n\n1. e4 e5 2. Bc4 Nc6 *',
      'quick',
    )
    await finish(service, c)
    expect(calls.length).toBe(afterSecond)
  })

  it('deletes a stored review from storage and metadata', async () => {
    const { service, store } = setup()
    const id = await service.start(PGN, 'quick')
    await finish(service, id)
    expect((await store.allMeta()).map((m) => m.id)).toEqual([id])

    await service.deleteReview(id)
    expect(await store.getReview(id)).toBeUndefined()
    expect(await store.allMeta()).toEqual([])
    expect(await service.open(id)).toEqual({ status: 'missing' })
  })

  it('exports and restores a device backup while merging puzzle progress', async () => {
    const first = setup()
    const id = await first.service.start(PGN, 'quick')
    await finish(first.service, id)
    const puzzleA: PuzzleRecord = {
      id: 'ann|pos-a',
      player: 'ann',
      gameId: id,
      opponent: 'Bob',
      date: '2026-10-01',
      tactic: 'fork',
      perspective: 'missed',
      checkedWith: { depth: 18, nodes: 3_000_000 },
      puzzle: null,
      progress: { ...freshProgress(), box: 2, attempts: 3, solved: 2, lastAt: 500 },
    }
    await first.store.putPuzzles([puzzleA])
    const backupText = await first.service.exportDeviceBackup()

    // Another device already has a newer local attempt on puzzleA; restore must keep the newer progress.
    const second = setup()
    const newerLocal: PuzzleRecord = {
      ...puzzleA,
      progress: { ...freshProgress(), box: 3, attempts: 5, solved: 4, lastAt: 900 },
    }
    await second.store.putPuzzles([newerLocal])
    const res = await second.service.restoreDeviceBackup(backupText)
    expect(res).toEqual({ reviews: 1, puzzles: 1, rebuiltReviews: 0, skippedReviews: 0 })
    expect((await second.store.getReview(id))?.review.white).toBe('Ann')
    expect((await second.store.allPuzzles())[0]?.progress.attempts).toBe(5)
  })

  it('notifies watchers once when importing a single review', async () => {
    const first = setup()
    const id = await first.service.start(PGN, 'quick')
    const done = await finish(first.service, id)
    if (done.status !== 'done') throw new Error('expected done')

    const second = setup()
    let notifications = 0
    second.service.onChange(() => notifications++)
    await second.service.importReview(id, PGN, done.review)
    expect(notifications).toBe(1)
    expect(second.service.revision).toBe(1)
  })

  it('coalesces overlapping start calls on an async store so cancel stops everything', async () => {
    const delay = () => new Promise<void>((r) => setTimeout(r, 15))
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { store, make } = setup({ gate })
    const slow: ReviewStore = {
      ...store,
      getReview: async (id) => {
        await delay()
        return store.getReview(id)
      },
      putRequest: async (r) => {
        await delay()
        return store.putRequest(r)
      },
      getRequest: async (id) => {
        await delay()
        return store.getRequest(id)
      },
    }
    const service = make(slow)

    const [id1, id2] = await Promise.all([service.start(PGN, 'quick'), service.start(PGN, 'quick')])
    expect(id1).toBe(id2)
    const done = finish(service, id1)
    service.cancel(id1)
    release()
    expect(await done).toEqual({ status: 'missing' })
    // Give any orphaned duplicate job time to finish and write to storage if one was launched.
    await new Promise((r) => setTimeout(r, 50))
    expect(await store.getReview(id1)).toBeUndefined()
    expect(await store.getRequest(id1)).toBeUndefined()
    expect(service.active()).toEqual([])
  })

  it('shares one job when resumePending or open races start on an async store', async () => {
    const delay = () => new Promise<void>((r) => setTimeout(r, 15))
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { store, make } = setup({ gate })
    const id = await make().idFor(PGN, 'quick')
    await store.putRequest({ id, pgn: PGN, preset: 'quick', engine: 'fake', createdAt: 1 })
    const slow: ReviewStore = {
      ...store,
      getReview: async (k) => {
        await delay()
        return store.getReview(k)
      },
      getRequest: async (k) => {
        await delay()
        return store.getRequest(k)
      },
      allRequests: async () => {
        await delay()
        return store.allRequests()
      },
      putRequest: async (r) => {
        await delay()
        return store.putRequest(r)
      },
    }
    const service = make(slow)

    const [startedId, opened] = await Promise.all([
      service.start(PGN, 'quick'),
      service.open(id),
      service.resumePending(),
    ])
    expect(startedId).toBe(id)
    expect(opened.status).toBe('running')
    const done = finish(service, id)
    service.cancel(id)
    release()
    expect(await done).toEqual({ status: 'missing' })
    await new Promise((r) => setTimeout(r, 50))
    expect(await store.getReview(id)).toBeUndefined()
    expect(await store.getRequest(id)).toBeUndefined()
    expect(service.active()).toEqual([])
  })

  it('notifies subscribers of a running job when deleteReview or clearAll removes it', async () => {
    for (const action of ['deleteReview', 'clearAll'] as const) {
      let release!: () => void
      const gate = new Promise<void>((r) => (release = r))
      const { service } = setup({ gate })
      const id = await service.start(PGN, 'quick')
      const settled = finish(service, id)
      await new Promise((r) => setTimeout(r, 10))
      if (action === 'deleteReview') await service.deleteReview(id)
      else await service.clearAll()
      release()
      const outcome = await Promise.race([
        settled,
        new Promise<'hung'>((r) => setTimeout(() => r('hung'), 50)),
      ])
      expect(outcome).toEqual({ status: 'missing' })
    }
  })

  it('does not save or launch a pending start after clearAll or deleteReview on a delayed store', async () => {
    const delay = () => new Promise<void>((r) => setTimeout(r, 15))
    for (const action of ['clearAll', 'deleteReview'] as const) {
      const { store, make } = setup()
      const id = await make().idFor(PGN, 'quick')
      const slow: ReviewStore = {
        ...store,
        getReview: async (k) => {
          await delay()
          return store.getReview(k)
        },
        putRequest: async (r) => {
          await delay()
          return store.putRequest(r)
        },
        deleteReview: async (k) => {
          await delay()
          return store.deleteReview(k)
        },
        deleteRequest: async (k) => {
          await delay()
          return store.deleteRequest(k)
        },
        clearAll: async () => {
          await delay()
          return store.clearAll()
        },
      }
      const service = make(slow)
      const starting = service.start(PGN, 'quick')
      await new Promise((r) => setTimeout(r, 5))
      if (action === 'clearAll') await service.clearAll()
      else await service.deleteReview(id)
      await starting
      await new Promise((r) => setTimeout(r, 60))
      expect(await store.getReview(id)).toBeUndefined()
      expect(await store.getRequest(id)).toBeUndefined()
      expect(service.active()).toEqual([])
    }
  })

  it('aborts a running job and keeps the imported review when importReview arrives mid-analysis', async () => {
    const seed = setup()
    const seedId = await seed.service.start(PGN, 'quick')
    const seedState = await finish(seed.service, seedId)
    expect(seedState.status).toBe('done')
    if (seedState.status !== 'done') return

    // Case 1: importReview arrives while the engine is mid-search.
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { service, store } = setup({ gate })
    const id = await service.start(PGN, 'quick')
    await new Promise((r) => setTimeout(r, 10))
    await service.importReview(id, PGN, seedState.review)
    release()
    await new Promise((r) => setTimeout(r, 50))
    expect((await service.open(id)).status).toBe('done')
    expect(await store.getReview(id)).toBeDefined()
    expect(await store.getRequest(id)).toBeUndefined()
    expect(service.active()).toEqual([])

    // Case 2: importReview arrives while the old job is awaiting putReview (must not delete the imported review).
    let releasePut!: () => void
    const putGate = new Promise<void>((r) => (releasePut = r))
    let putEntered!: () => void
    const onPutEntered = new Promise<void>((r) => (putEntered = r))
    const { store: store2, make: make2 } = setup()
    let firstPut = true
    const gatedStore: ReviewStore = {
      ...store2,
      putReview: async (r) => {
        if (firstPut) {
          firstPut = false
          putEntered()
          await putGate
        }
        return store2.putReview(r)
      },
    }
    const service2 = make2(gatedStore)
    const id2 = await service2.start(PGN, 'quick')
    await onPutEntered
    await service2.importReview(id2, PGN, seedState.review)
    releasePut()
    await new Promise((r) => setTimeout(r, 50))
    expect((await service2.open(id2)).status).toBe('done')
    expect(await store2.getReview(id2)).toBeDefined()
    expect(await store2.getRequest(id2)).toBeUndefined()
    expect(service2.active()).toEqual([])
  })

  it('does not relaunch or serve deleted data when clearAll or deleteReview races resumePending or open', async () => {
    // Case 1: clearAll() while resumePending() -> open(id) is reading getRequest (reads old request first, then waits).
    {
      const { store, make } = setup()
      const id = await make().idFor(PGN, 'quick')
      await store.putRequest({ id, pgn: PGN, preset: 'quick', engine: 'fake', createdAt: 1 })
      let reqEntered!: () => void
      const onReqEntered = new Promise<void>((r) => (reqEntered = r))
      let releaseReq!: () => void
      const reqGate = new Promise<void>((r) => (releaseReq = r))
      const slow: ReviewStore = {
        ...store,
        getRequest: async (k) => {
          const val = await store.getRequest(k)
          reqEntered()
          await reqGate
          return val
        },
      }
      const service = make(slow)
      const resuming = service.resumePending()
      await onReqEntered
      await service.clearAll()
      releaseReq()
      await resuming
      await new Promise((r) => setTimeout(r, 50))
      expect(service.active()).toEqual([])
      expect(await store.allReviews()).toEqual([])
      expect(await store.allRequests()).toEqual([])
    }

    // Case 2: deleteReview(id) while open(id) is reading getReview (reads old review first, then waits).
    {
      const seed = setup()
      const id = await seed.service.start(PGN, 'quick')
      const seedState = await finish(seed.service, id)
      expect(seedState.status).toBe('done')
      if (seedState.status !== 'done') return

      const { store, make } = setup()
      await make().importReview(id, PGN, seedState.review)
      let revEntered!: () => void
      const onRevEntered = new Promise<void>((r) => (revEntered = r))
      let releaseRev!: () => void
      const revGate = new Promise<void>((r) => (releaseRev = r))
      const slow: ReviewStore = {
        ...store,
        getReview: async (k) => {
          const val = await store.getReview(k)
          revEntered()
          await revGate
          return val
        },
      }
      const service = make(slow)
      const opening = service.open(id)
      await onRevEntered
      await service.deleteReview(id)
      releaseRev()
      expect(await opening).toEqual({ status: 'missing' })
      expect(await service.open(id)).toEqual({ status: 'missing' })
    }
  })

  it('opens a rebuilt review by its old v5 link id and reports missing after deletion', async () => {
    const sample = JSON.parse(
      readFileSync(new URL('../../../packages/core/test/v5-sample.json', import.meta.url), 'utf8'),
    ) as { id: string; pgn: string; review: Review }
    const book = createBook(
      JSON.parse(
        readFileSync(new URL('../../../packages/core/src/data/openings.json', import.meta.url), 'utf8'),
      ) as BookData,
    )
    const { store, make } = setup()
    await store.putReview({
      id: sample.id,
      pgn: sample.pgn,
      review: sample.review,
      summary: { accuracy: sample.review.accuracy, spark: sample.review.winSeries },
      createdAt: 42,
    })
    await store.pruneStale(async () => book)
    const service = make(store)

    const opened = await service.open(sample.id)
    expect(opened.status).toBe('done')
    if (opened.status === 'done') {
      expect(opened.review.schemaVersion).toBe(ANALYSIS_VERSION)
      expect(opened.review.moves[4]!.label).toBe('Blunder')
    }
    const v6Id = await reviewKey(sample.pgn, sample.review.settings)
    expect((await service.stored(sample.id))?.id).toBe(v6Id)

    await service.deleteReview(v6Id)
    expect(await service.open(sample.id)).toEqual({ status: 'missing' })
  })

  it('records old-to-new aliases when restoring a v5 backup or importing a single v5 review file', async () => {
    const sample = JSON.parse(
      readFileSync(new URL('../../../packages/core/test/v5-sample.json', import.meta.url), 'utf8'),
    ) as { id: string; pgn: string; reviewJson: string; review: Review }
    const book = createBook(
      JSON.parse(
        readFileSync(new URL('../../../packages/core/src/data/openings.json', import.meta.url), 'utf8'),
      ) as BookData,
    )
    const v6Id = await reviewKey(sample.pgn, sample.review.settings)
    const backupText = exportBackup(
      [{ id: sample.id, pgn: sample.pgn, review: sample.review, createdAt: 100 }],
      [],
      '2026-12-01T00:00:00.000Z',
    )

    for (const makeStore of [
      () => Promise.resolve(memoryStore()),
      () => indexedDbStore(`alias-restore-${Math.random()}`),
    ]) {
      // Path A: restoring a v5 device backup.
      const storeA = await makeStore()
      const serviceA = new ReviewService({
        store: storeA,
        engine: async () => {
          throw new Error('engine should not run')
        },
        loadBook: async () => book,
        engineId: sample.review.settings.engine,
      })
      const restored = await serviceA.restoreDeviceBackup(backupText)
      expect(restored.rebuiltReviews).toBe(1)
      const openedFromBackup = await serviceA.open(sample.id)
      expect(openedFromBackup.status).toBe('done')
      expect((await serviceA.stored(sample.id))?.id).toBe(v6Id)
      await serviceA.deleteReview(v6Id)
      expect(await serviceA.open(sample.id)).toEqual({ status: 'missing' })

      // Path B: importing a single v5 review file.
      const storeB = await makeStore()
      const serviceB = new ReviewService({
        store: storeB,
        engine: async () => {
          throw new Error('engine should not run')
        },
        loadBook: async () => book,
        engineId: sample.review.settings.engine,
      })
      const imported = await importJson(sample.reviewJson, async () => book)
      await serviceB.importReview(imported.id, imported.pgn, imported.review, imported.previousId)
      const openedFromFile = await serviceB.open(sample.id)
      expect(openedFromFile.status).toBe('done')
      expect((await serviceB.stored(sample.id))?.id).toBe(v6Id)
      await serviceB.deleteReview(v6Id)
      expect(await serviceB.open(sample.id)).toEqual({ status: 'missing' })
    }
  })

  it('resumes a v5 pending request under its v6 id even when opening book load fails on startup', async () => {
    const reqPgn = PGN
    const oldReqId = await reviewKey(reqPgn, settingsFor('quick', 'fake'), 5)
    const newReqId = await reviewKey(reqPgn, settingsFor('quick', 'fake'))
    const dbName = `resume-book-fail-${Math.random()}`

    const seed = await indexedDbStore(dbName)
    await seed.putRequest({
      id: oldReqId,
      pgn: reqPgn,
      preset: 'quick',
      engine: 'fake',
      createdAt: 10,
    })

    // Seed a v5 review alongside the request so openStore attempts to load the book (and fails).
    const sample = JSON.parse(
      readFileSync(new URL('../../../packages/core/test/v5-sample.json', import.meta.url), 'utf8'),
    ) as { id: string; pgn: string; review: Review }
    await seed.putReview({
      id: sample.id,
      pgn: sample.pgn,
      review: sample.review,
      summary: { accuracy: sample.review.accuracy, spark: sample.review.winSeries },
      createdAt: 5,
    })

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const store = await openStore(
        async () => {
          throw new TypeError('Failed to fetch')
        },
        { dbName, defaultEngineId: 'fake' },
      )
      const { make } = setup()
      const service = make(store)
      await service.resumePending()
      const done = await finish(service, newReqId)
      expect(done.status).toBe('done')

      // Saved under the v6 id (not the v5 id), findable by game list and valid in a backup.
      expect((await store.getReview(newReqId))?.review.schemaVersion).toBe(ANALYSIS_VERSION)
      expect(await store.getReview(oldReqId)).toBeUndefined()
      const backup = await service.exportDeviceBackup()
      const parsed = await importBackup(backup)
      expect(parsed.reviews.some((r) => r.id === newReqId)).toBe(true)
    } finally {
      warn.mockRestore()
    }
  })

  it('ignores engine teardown errors and preserves pending requests when suspended on page unload', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { store, make } = setup({ gate, fail: 'engine disposed', engineFailure: true })
    const service = make(store)
    const errLog = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const id = await service.start(PGN, 'quick')
      service.suspend()
      release()
      await new Promise((r) => setTimeout(r, 20))
      expect(errLog).not.toHaveBeenCalled()
      // Pending request stays saved so the reloaded page resumes it.
      expect(await store.getRequest(id)).toBeDefined()
    } finally {
      errLog.mockRestore()
    }
  })

  it('does not start queued jobs or spawn fresh workers after suspend on page unload', async () => {
    const PGN2 = '[White "Cal"]\n[Black "Dan"]\n[Result "0-1"]\n\n1. d4 d5 2. c4 e6 0-1'
    let firstStarted!: () => void
    const onFirstStarted = new Promise<void>((r) => (firstStarted = r))
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((r) => (releaseFirst = r))

    let createdWorkers = 0
    const host = new EngineHost(async () => {
      createdWorkers++
      return {
        async analyse(req) {
          firstStarted()
          await firstGate
          if (createdWorkers === 1) throw new EngineError('engine disposed')
          const best = legalUci(req.fen)[0] ?? null
          return {
            eval: { cp: 0, mate: null },
            best,
            pv: best ? [best] : [],
            depth: req.depth,
            nodes: req.nodes,
          }
        },
        dispose() {
          releaseFirst()
        },
      }
    }, 1)

    let engineFactoryCalls = 0
    let hostUseCalls = 0
    const origUse = host.use.bind(host)
    host.use = (work) => {
      hostUseCalls++
      return origUse(work)
    }

    const store = memoryStore()
    const service = new ReviewService({
      store,
      engine: async () => {
        engineFactoryCalls++
        return host
      },
      loadBook: async () => emptyBook,
      engineId: 'fake',
    })

    const errLog = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const id1 = await service.start(PGN, 'quick')
      const id2 = await service.start(PGN2, 'quick')
      await onFirstStarted

      // Simulate a real unload (pagehide persisted: false): suspend service and shut down engines.
      service.suspend()
      host.shutdown()
      await new Promise((r) => setTimeout(r, 40))

      // The second queued game must not request an engine, call host.use, or spawn a fresh worker.
      expect(engineFactoryCalls).toBe(1)
      expect(hostUseCalls).toBe(1)
      expect(createdWorkers).toBe(1)
      // Both pending requests stay in storage so the next load resumes them.
      expect(await store.getRequest(id1)).toBeDefined()
      expect(await store.getRequest(id2)).toBeDefined()
      expect(errLog).not.toHaveBeenCalled()
    } finally {
      errLog.mockRestore()
      host.shutdown()
    }
  })

  it('aborts without calling host.use when suspend fires while awaiting loadBook', async () => {
    let bookStarted!: () => void
    const onBookStarted = new Promise<void>((r) => (bookStarted = r))
    let releaseBook!: () => void
    const bookGate = new Promise<void>((r) => (releaseBook = r))

    let hostUseCalls = 0
    const host = new EngineHost(async () => {
      throw new Error('should not create worker')
    }, 1)
    const origUse = host.use.bind(host)
    host.use = (work) => {
      hostUseCalls++
      return origUse(work)
    }

    const store = memoryStore()
    const service = new ReviewService({
      store,
      engine: async () => host,
      loadBook: async () => {
        bookStarted()
        await bookGate
        return emptyBook
      },
      engineId: 'fake',
    })

    const errLog = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const id = await service.start(PGN, 'quick')
      await onBookStarted
      service.suspend()
      host.shutdown()
      releaseBook()
      await new Promise((r) => setTimeout(r, 30))

      expect(hostUseCalls).toBe(0)
      expect(await store.getRequest(id)).toBeDefined()
      expect(errLog).not.toHaveBeenCalled()
    } finally {
      errLog.mockRestore()
      host.shutdown()
    }
  })

  it('never parks queued requests that did not start running across 3 boots', async () => {
    const store = memoryStore()
    const pgns = [
      PGN,
      '[White "C"]\n[Black "D"]\n[Result "1-0"]\n\n1. d4 d5 2. c4 e6 1-0',
      '[White "E"]\n[Black "F"]\n[Result "1-0"]\n\n1. c4 e5 2. Nc3 Nf6 1-0',
    ]
    const ids: string[] = []
    for (let i = 0; i < pgns.length; i++) {
      const id = await reviewKey(pgns[i]!, settingsFor('quick', 'fake'))
      ids.push(id)
      await store.putRequest({ id, pgn: pgns[i]!, preset: 'quick', engine: 'fake', createdAt: 100 + i })
    }

    // Three boots where the tab unloads while loadBook is pending, so none of the 3 queued runs ever start.
    for (let boot = 1; boot <= 3; boot++) {
      const host = new EngineHost(async () => {
        throw new Error('should not start worker')
      }, 1)
      const service = new ReviewService({
        store,
        engine: async () => host,
        loadBook: () => new Promise(() => undefined),
        engineId: 'fake',
      })
      await service.resumePending()
      expect(service.parked()).toEqual([])
      for (const id of ids) expect((await service.open(id)).status).toBe('running')
      service.suspend()
      host.shutdown()
    }

    // On boot 4, all 3 queued requests are still unparked and run to completion.
    const { make } = setup()
    const finalService = make(store)
    await finalService.resumePending()
    expect(finalService.parked()).toEqual([])
    for (const id of ids) expect((await finish(finalService, id)).status).toBe('done')
  })

  it('parks a request after 2 boots where its run starts and dies before any progress, and leaves queued requests unparked', async () => {
    const store = memoryStore()
    const pgn2 = '[White "C"]\n[Black "D"]\n[Result "1-0"]\n\n1. d4 d5 2. c4 e6 1-0'
    const id1 = await reviewKey(PGN, settingsFor('quick', 'fake'))
    const id2 = await reviewKey(pgn2, settingsFor('quick', 'fake'))
    await store.putRequest({ id: id1, pgn: PGN, preset: 'quick', engine: 'fake', createdAt: 100 })
    await store.putRequest({ id: id2, pgn: pgn2, preset: 'quick', engine: 'fake', createdAt: 101 })

    const runStalledBoot = async () => {
      let engineStarted = 0
      let started!: () => void
      const onStart = new Promise<void>((r) => (started = r))
      const host = new EngineHost(
        async () => ({
          analyse: () => {
            engineStarted++
            started()
            return new Promise(() => undefined)
          },
          dispose() {},
        }),
        1,
      )
      const service = new ReviewService({
        store,
        engine: async () => host,
        loadBook: async () => emptyBook,
        engineId: 'fake',
      })
      await service.resumePending()
      await Promise.race([onStart, new Promise((r) => setTimeout(r, 40))])
      const state1 = await service.open(id1)
      const state2 = await service.open(id2)
      const parked = service.parked()
      // Simulate an OOM/Jetsam tab kill: the dead process never runs suspend() or catch.
      return { engineStarted, state1, state2, parked }
    }

    // Boot 1: id1 starts running and dies with no progress; id2 waits behind it in queue.
    const r1 = await runStalledBoot()
    expect(r1.engineStarted).toBeGreaterThan(0)
    expect(r1.state1.status).toBe('running')
    expect(r1.state2.status).toBe('running')
    expect(r1.parked).toEqual([])

    // Boot 2: id1 starts a second time and dies with no progress; id2 still never ran.
    const r2 = await runStalledBoot()
    expect(r2.engineStarted).toBeGreaterThan(0)
    expect(r2.state1.status).toBe('running')
    expect(r2.parked).toEqual([])

    // Boot 3: id1 is parked (never starts engine), while id2 (which never ran) is NOT parked and now runs.
    const r3 = await runStalledBoot()
    expect(r3.state1).toEqual({ status: 'parked' })
    expect(r3.parked.map((p) => p.id)).toEqual([id1])
    expect(r3.state2.status).toBe('running')
    expect(r3.engineStarted).toBeGreaterThan(0)
  })

  it('keeps resuming a pending request across reloads whenever it makes progress on each boot', async () => {
    const store = memoryStore()
    const id = await reviewKey(PGN, settingsFor('quick', 'fake'))
    await store.putRequest({ id, pgn: PGN, preset: 'quick', engine: 'fake', createdAt: 100 })

    for (let boot = 1; boot <= 4; boot++) {
      let servedThisBoot = 0
      let stalled!: () => void
      const onStall = new Promise<void>((r) => (stalled = r))
      const host = new EngineHost(
        async () => ({
          analyse: async (req) => {
            if (servedThisBoot >= 1) {
              stalled()
              return new Promise(() => undefined)
            }
            servedThisBoot++
            const best = legalUci(req.fen)[0] ?? null
            return {
              eval: { cp: 0, mate: null },
              best,
              pv: best ? [best] : [],
              depth: req.depth,
              nodes: req.nodes,
            }
          },
          dispose() {},
        }),
        1,
      )
      const service = new ReviewService({
        store,
        engine: async () => host,
        loadBook: async () => emptyBook,
        engineId: 'fake',
      })
      await service.resumePending()
      await Promise.race([onStall, new Promise((r) => setTimeout(r, 40))])
      expect((await service.open(id)).status).toBe('running')
      expect(service.parked()).toEqual([])
      // Crash without suspend(): a real search already completed, so starts was cleared to 0.
      expect((await store.getRequest(id))?.starts).toBe(0)
    }

    const { make } = setup()
    const finalService = make(store)
    await finalService.resumePending()
    const done = await finish(finalService, id)
    expect(done.status).toBe('done')
  })

  it('shows EngineNotInstalled and EngineError on every boot instead of parking the request', async () => {
    const errLog = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      for (const err of [new EngineNotInstalled(), new EngineError('worker crashed')]) {
        const store = memoryStore()
        const id = await reviewKey(PGN, settingsFor('quick', 'fake'))
        await store.putRequest({ id, pgn: PGN, preset: 'quick', engine: 'fake', createdAt: 100 })

        for (let boot = 1; boot <= 3; boot++) {
          const host = new EngineHost(
            async () => ({
              analyse: async () => {
                throw err
              },
              dispose() {},
            }),
            1,
          )
          const service = new ReviewService({
            store,
            engine: async () => {
              if (err instanceof EngineNotInstalled) throw err
              return host
            },
            loadBook: async () => emptyBook,
            engineId: 'fake',
          })
          await service.resumePending()
          const state = await finish(service, id)
          expect(state.status).toBe('error')
          expect(service.parked()).toEqual([])
          host.shutdown()
        }
      }
    } finally {
      errLog.mockRestore()
    }
  })

  it('keeps a parked review removed when Remove races Resume on an async store', async () => {
    const base = memoryStore()
    let releaseGet!: () => void
    const getGate = new Promise<void>((r) => (releaseGet = r))
    let holdNextGet = false
    const delayed: ReviewStore = {
      ...base,
      async getRequest(id) {
        const r = await base.getRequest(id)
        if (holdNextGet) {
          holdNextGet = false
          await getGate
        }
        return r
      },
    }

    const { make, calls } = setup()
    const id = await reviewKey(PGN, settingsFor('quick', 'fake'))
    await base.putRequest({
      id,
      pgn: PGN,
      preset: 'quick',
      engine: 'fake',
      createdAt: 100,
      starts: 2,
    })

    const service = make(delayed)
    await service.resumePending()
    expect(service.parked().map((p) => p.id)).toEqual([id])

    // Start Resume (stalled inside getRequest), then immediately Remove it.
    holdNextGet = true
    const resuming = service.resume(id)
    await service.deleteReview(id)
    releaseGet()
    await resuming
    await new Promise((r) => setTimeout(r, 30))

    expect(await base.getRequest(id)).toBeUndefined()
    expect(await base.getReview(id)).toBeUndefined()
    expect(service.parked()).toEqual([])
    expect((await service.open(id)).status).toBe('missing')
    expect(calls).toHaveLength(0)
  })

  it('performs zero getEval calls during boot resumePending()', async () => {
    const store = memoryStore()
    const getEvalSpy = vi.spyOn(store, 'getEval')
    const id1 = await reviewKey(PGN, settingsFor('quick', 'fake'))
    const pgn2 = '[White "C"]\n[Black "D"]\n[Result "1-0"]\n\n1. d4 d5 2. c4 e6 1-0'
    const id2 = await reviewKey(pgn2, settingsFor('quick', 'fake'))
    await store.putRequest({ id: id1, pgn: PGN, preset: 'quick', engine: 'fake', createdAt: 100, starts: 2 })
    await store.putRequest({ id: id2, pgn: pgn2, preset: 'quick', engine: 'fake', createdAt: 101 })

    const host = new EngineHost(
      async () => ({
        analyse: () => new Promise(() => undefined),
        dispose() {},
      }),
      1,
    )
    const service = new ReviewService({
      store,
      engine: async () => host,
      loadBook: () => new Promise(() => undefined),
      engineId: 'fake',
    })

    await service.resumePending()
    expect(getEvalSpy).not.toHaveBeenCalled()
    expect(service.parked().map((p) => p.id)).toEqual([id1])
    service.suspend()
    host.shutdown()
  })

  it('lets the user explicitly resume or remove a parked review', async () => {
    const { store, make } = setup()
    const id1 = await reviewKey(PGN, settingsFor('quick', 'fake'))
    const pgn2 = '[White "C"]\n[Black "D"]\n[Result "1-0"]\n\n1. d4 d5 2. c4 e6 1-0'
    const id2 = await reviewKey(pgn2, settingsFor('quick', 'fake'))
    await store.putRequest({
      id: id1,
      pgn: PGN,
      preset: 'quick',
      engine: 'fake',
      createdAt: 100,
      starts: 2,
    })
    await store.putRequest({
      id: id2,
      pgn: pgn2,
      preset: 'quick',
      engine: 'fake',
      createdAt: 101,
      starts: 2,
    })

    const service = make(store)
    await service.resumePending()
    expect(service.parked().map((p) => p.id)).toEqual([id1, id2])

    // Explicit Resume clears starts and finishes the review.
    await service.resume(id1)
    const done = await finish(service, id1)
    expect(done.status).toBe('done')
    expect(await store.getRequest(id1)).toBeUndefined()

    // Explicit Remove drops the parked request.
    await service.deleteReview(id2)
    expect(await store.getRequest(id2)).toBeUndefined()
    expect(service.parked()).toEqual([])
    expect((await service.open(id2)).status).toBe('missing')
  })

  it('does not start the engine when open() races resumePending() on a parked request', async () => {
    const store = memoryStore()
    const id = await reviewKey(PGN, settingsFor('quick', 'fake'))
    await store.putRequest({
      id,
      pgn: PGN,
      preset: 'quick',
      engine: 'fake',
      createdAt: 100,
      starts: 2,
    })

    let engineStarted = 0
    const host = new EngineHost(
      async () => ({
        analyse: async () => {
          engineStarted++
          throw new Error('should not run')
        },
        dispose() {},
      }),
      1,
    )
    const service = new ReviewService({
      store,
      engine: async () => host,
      loadBook: async () => emptyBook,
      engineId: 'fake',
    })

    const [, state] = await Promise.all([service.resumePending(), service.open(id)])
    expect(state).toEqual({ status: 'parked' })
    expect(engineStarted).toBe(0)
    host.shutdown()
  })

  it('parks a game ending in mate when the worker never completes a search across 2 crashes', async () => {
    const matePgn = '[White "A"]\n[Black "B"]\n[Result "0-1"]\n\n1. f3 e5 2. g4 Qh4# 0-1'
    const store = memoryStore()
    const id = await reviewKey(matePgn, settingsFor('quick', 'fake'))
    await store.putRequest({ id, pgn: matePgn, preset: 'quick', engine: 'fake', createdAt: 100 })

    const crashBoot = async () => {
      let engineStarted = 0
      let started!: () => void
      const onStart = new Promise<void>((r) => (started = r))
      const host = new EngineHost(
        async () => ({
          analyse: () => {
            engineStarted++
            started()
            return new Promise(() => undefined)
          },
          dispose() {},
        }),
        1,
      )
      const service = new ReviewService({
        store,
        engine: async () => host,
        loadBook: async () => emptyBook,
        engineId: 'fake',
      })
      await service.resumePending()
      await Promise.race([onStart, new Promise((r) => setTimeout(r, 40))])
      return { engineStarted, state: await service.open(id), parked: service.parked() }
    }

    // Even though the final checkmate position is scored terminally without the engine, it is not real search progress.
    expect((await crashBoot()).state.status).toBe('running')
    expect((await crashBoot()).state.status).toBe('running')
    const third = await crashBoot()
    expect(third.engineStarted).toBe(0)
    expect(third.state).toEqual({ status: 'parked' })
    expect(third.parked.map((p) => p.id)).toEqual([id])
  })

  it('parks a review when all-but-one positions are cached and the uncached search crashes twice', async () => {
    const store = memoryStore()
    const settings = settingsFor('quick', 'fake')
    const id = await reviewKey(PGN, settings)
    await store.putRequest({ id, pgn: PGN, preset: 'quick', engine: 'fake', createdAt: 100 })

    // Pre-populate eval cache for every position except the last one.
    const fens = parseGame(PGN).fens
    const uncachedFen = fens[fens.length - 1]!
    for (const fen of fens.slice(0, -1)) {
      const best = legalUci(fen)[0] ?? null
      await store.putEval(`fake|${settings.hashMb}|${settings.depth}|${settings.nodes}|${fen}|`, {
        eval: { cp: 0, mate: null },
        best,
        pv: best ? [best] : [],
        depth: settings.depth,
        nodes: settings.nodes,
      })
    }

    const crashOnUncached = async () => {
      let engineStarted = 0
      let started!: () => void
      const onStart = new Promise<void>((r) => (started = r))
      const host = new EngineHost(
        async () => ({
          analyse: (req) => {
            expect(req.fen).toBe(uncachedFen)
            engineStarted++
            started()
            return new Promise(() => undefined)
          },
          dispose() {},
        }),
        1,
      )
      const service = new ReviewService({
        store,
        engine: async () => host,
        loadBook: async () => emptyBook,
        engineId: 'fake',
      })
      await service.resumePending()
      await Promise.race([onStart, new Promise((r) => setTimeout(r, 40))])
      return { engineStarted, state: await service.open(id), parked: service.parked() }
    }

    // Cache hits tick onProgress, but must not clear starts before a real search finishes.
    expect((await crashOnUncached()).state.status).toBe('running')
    expect((await crashOnUncached()).state.status).toBe('running')
    const third = await crashOnUncached()
    expect(third.engineStarted).toBe(0)
    expect(third.state).toEqual({ status: 'parked' })
    expect(third.parked.map((p) => p.id)).toEqual([id])
  })

  it('does not park a healthy review after two normal pagehide suspends before the first search finishes', async () => {
    const store = memoryStore()
    const id = await reviewKey(PGN, settingsFor('quick', 'fake'))
    await store.putRequest({ id, pgn: PGN, preset: 'quick', engine: 'fake', createdAt: 100 })

    for (let reload = 1; reload <= 2; reload++) {
      let started!: () => void
      const onStart = new Promise<void>((r) => (started = r))
      const host = new EngineHost(
        async () => ({
          analyse: () => {
            started()
            return new Promise(() => undefined)
          },
          dispose() {},
        }),
        1,
      )
      const service = new ReviewService({
        store,
        engine: async () => host,
        loadBook: async () => emptyBook,
        engineId: 'fake',
      })
      await service.resumePending()
      await Promise.race([onStart, new Promise((r) => setTimeout(r, 40))])
      service.suspend()
      host.shutdown()
      // Let best-effort restore write flush before next reload.
      await new Promise((r) => setTimeout(r, 20))
    }

    // Third load must still resume and finish, not park.
    const { make } = setup()
    const finalService = make(store)
    await finalService.resumePending()
    expect(finalService.parked()).toEqual([])
    expect((await finish(finalService, id)).status).toBe('done')
  })
})
