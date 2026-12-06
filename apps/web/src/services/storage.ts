import { openDB, type DBSchema } from 'idb'
import {
  ANALYSIS_VERSION,
  type AnalyseResult,
  type PresetName,
  type PuzzleRecord,
  type Review,
  type Sides,
} from '@chessreview/core'

export interface Summary {
  accuracy: Sides<number>
  /** White's win chance, downsampled to about 40 points, for the little trace in the game list. */
  spark: number[]
}

/** Lightweight index row kept alongside each stored review so lists and player pickers avoid full blobs. */
export interface ReviewMeta {
  id: string
  white: string
  black: string
  result: string
  createdAt: number
  summary: Summary
}

export interface StoredReview {
  id: string
  pgn: string
  review: Review
  summary: Summary
  createdAt: number
}

/** A review the user asked for. Kept until it finishes, so a reload mid-analysis can resume. */
export interface StoredRequest {
  id: string
  pgn: string
  preset: PresetName
  /** Engine build the review was asked for; absent on requests from before it was selectable. */
  engine?: string
  createdAt: number
}

/** One deterministic engine evaluation cached by exact position + settings. */
export interface CachedEval {
  key: string
  result: AnalyseResult
  at: number
}

export interface StorageStats {
  reviews: number
  puzzles: number
  evals: number
}

/** Upper bound on cached single-position evaluations kept in storage (~240 KB max). */
export const MAX_CACHED_EVALS = 2000

/** Refresh a cached eval's recency timestamp only once it is at least this old (avoids write churn). */
const EVAL_TOUCH_MS = 60_000

export interface ReviewStore {
  getReview(id: string): Promise<StoredReview | undefined>
  putReview(r: StoredReview): Promise<void>
  putReviews(rs: readonly StoredReview[]): Promise<void>
  deleteReview(id: string): Promise<void>
  summaries(ids: readonly string[]): Promise<Map<string, Summary>>
  /** Lightweight metadata for every stored review (no FENs, PGNs or engine lines). */
  allMeta(): Promise<ReviewMeta[]>
  /** Every stored review, for full backup export or migration. */
  allReviews(): Promise<StoredReview[]>
  getRequest(id: string): Promise<StoredRequest | undefined>
  /** Requests still waiting to finish, e.g. a batch interrupted by closing the tab. */
  allRequests(): Promise<StoredRequest[]>
  putRequest(r: StoredRequest): Promise<void>
  deleteRequest(id: string): Promise<void>
  /** Removes reviews written by an older version of the analysis rules. */
  pruneStale(): Promise<void>
  /** Puzzles made from the player's mistakes. Each holds its own copy of the position, so it outlives its review. */
  allPuzzles(): Promise<PuzzleRecord[]>
  putPuzzles(records: readonly PuzzleRecord[]): Promise<void>
  /** Cached deterministic position evaluation by key. Refreshes recency when stale. */
  getEval(key: string, now?: number): Promise<AnalyseResult | undefined>
  putEval(key: string, result: AnalyseResult, at?: number): Promise<void>
  clearEvals(): Promise<void>
  clearAll(): Promise<void>
  stats(): Promise<StorageStats>
}

export function summarize(review: Review): Summary {
  const ws = review.winSeries
  const step = Math.max(1, Math.ceil(ws.length / 40))
  const spark = ws.filter((_, i) => i % step === 0)
  if ((ws.length - 1) % step !== 0) spark.push(ws[ws.length - 1]!)
  return { accuracy: review.accuracy, spark }
}

export function metaOf(r: StoredReview): ReviewMeta {
  return {
    id: r.id,
    white: r.review.white ?? '?',
    black: r.review.black ?? '?',
    result: r.review.result ?? '*',
    createdAt: r.createdAt,
    summary: r.summary,
  }
}

export function memoryStore(maxEvals = MAX_CACHED_EVALS): ReviewStore {
  const reviews = new Map<string, StoredReview>()
  const meta = new Map<string, ReviewMeta>()
  const requests = new Map<string, StoredRequest>()
  const puzzles = new Map<string, PuzzleRecord>()
  const evals = new Map<string, CachedEval>()
  return {
    getReview: async (id) => reviews.get(id),
    putReview: async (r) => {
      reviews.set(r.id, r)
      meta.set(r.id, metaOf(r))
    },
    putReviews: async (rs) => {
      for (const r of rs) {
        reviews.set(r.id, r)
        meta.set(r.id, metaOf(r))
      }
    },
    deleteReview: async (id) => {
      reviews.delete(id)
      meta.delete(id)
    },
    summaries: async (ids) =>
      new Map(ids.flatMap((id) => (meta.has(id) ? [[id, meta.get(id)!.summary] as const] : []))),
    allMeta: async () => [...meta.values()],
    allReviews: async () => [...reviews.values()],
    getRequest: async (id) => requests.get(id),
    allRequests: async () => [...requests.values()],
    putRequest: async (r) => void requests.set(r.id, r),
    deleteRequest: async (id) => void requests.delete(id),
    pruneStale: async () => {
      for (const [id, r] of reviews) {
        if (r.review.schemaVersion !== ANALYSIS_VERSION) {
          reviews.delete(id)
          meta.delete(id)
        }
      }
    },
    allPuzzles: async () => [...puzzles.values()],
    putPuzzles: async (rs) => void rs.forEach((r) => puzzles.set(r.id, r)),
    getEval: async (key, now = Date.now()) => {
      const hit = evals.get(key)
      if (!hit) return undefined
      if (now - hit.at >= EVAL_TOUCH_MS) evals.set(key, { ...hit, at: now })
      return hit.result
    },
    putEval: async (key, result, at = Date.now()) => {
      evals.set(key, { key, result, at })
      if (evals.size > maxEvals) {
        const drop = Math.max(1, Math.ceil(maxEvals * 0.2))
        const oldest = [...evals.values()].sort((a, b) => a.at - b.at).slice(0, drop)
        for (const e of oldest) evals.delete(e.key)
      }
    },
    clearEvals: async () => void evals.clear(),
    clearAll: async () => {
      reviews.clear()
      meta.clear()
      requests.clear()
      puzzles.clear()
      evals.clear()
    },
    stats: async () => ({ reviews: reviews.size, puzzles: puzzles.size, evals: evals.size }),
  }
}

interface Schema extends DBSchema {
  reviews: { key: string; value: StoredReview }
  meta: { key: string; value: ReviewMeta }
  requests: { key: string; value: StoredRequest }
  puzzles: { key: string; value: PuzzleRecord }
  evals: { key: string; value: CachedEval; indexes: { 'by-at': number } }
}

/** IndexedDB-backed store. */
export async function indexedDbStore(
  name = 'chessreview',
  maxEvals = MAX_CACHED_EVALS,
): Promise<ReviewStore> {
  const db = await openDB<Schema>(name, 3, {
    upgrade(d, oldVersion, _newVersion, tx) {
      if (oldVersion < 1) {
        d.createObjectStore('reviews', { keyPath: 'id' })
        d.createObjectStore('requests', { keyPath: 'id' })
      }
      if (oldVersion < 2) d.createObjectStore('puzzles', { keyPath: 'id' })
      if (oldVersion < 3) {
        const metaStore = d.createObjectStore('meta', { keyPath: 'id' })
        const evalStore = d.createObjectStore('evals', { keyPath: 'key' })
        evalStore.createIndex('by-at', 'at')
        // Backfill lightweight metadata from any reviews already stored under schema v1/v2.
        const revStore = tx.objectStore('reviews')
        void (async () => {
          for (let c = await revStore.openCursor(); c; c = await c.continue()) {
            void metaStore.put(metaOf(c.value))
          }
        })()
      }
    },
  })
  return {
    getReview: (id) => db.get('reviews', id),
    putReview: async (r) => {
      const tx = db.transaction(['reviews', 'meta'], 'readwrite')
      void tx.objectStore('reviews').put(r)
      void tx.objectStore('meta').put(metaOf(r))
      await tx.done
    },
    putReviews: async (rs) => {
      if (rs.length === 0) return
      const tx = db.transaction(['reviews', 'meta'], 'readwrite')
      const revs = tx.objectStore('reviews')
      const metas = tx.objectStore('meta')
      for (const r of rs) {
        void revs.put(r)
        void metas.put(metaOf(r))
      }
      await tx.done
    },
    deleteReview: async (id) => {
      const tx = db.transaction(['reviews', 'meta'], 'readwrite')
      void tx.objectStore('reviews').delete(id)
      void tx.objectStore('meta').delete(id)
      await tx.done
    },
    summaries: async (ids) => {
      const out = new Map<string, Summary>()
      const tx = db.transaction('meta')
      for (const id of ids) {
        const m = await tx.store.get(id)
        if (m) out.set(id, m.summary)
      }
      return out
    },
    allMeta: () => db.getAll('meta'),
    allReviews: () => db.getAll('reviews'),
    getRequest: (id) => db.get('requests', id),
    allRequests: () => db.getAll('requests'),
    putRequest: async (r) => void (await db.put('requests', r)),
    deleteRequest: (id) => db.delete('requests', id),
    pruneStale: async () => {
      const tx = db.transaction(['reviews', 'meta'], 'readwrite')
      const revs = tx.objectStore('reviews')
      const metas = tx.objectStore('meta')
      for (let c = await revs.openCursor(); c; c = await c.continue()) {
        if (c.value.review.schemaVersion !== ANALYSIS_VERSION) {
          await c.delete()
          await metas.delete(c.value.id)
        }
      }
      await tx.done
    },
    allPuzzles: () => db.getAll('puzzles'),
    putPuzzles: async (rs) => {
      const tx = db.transaction('puzzles', 'readwrite')
      for (const r of rs) void tx.store.put(r)
      await tx.done
    },
    getEval: async (key, now = Date.now()) => {
      const hit = await db.get('evals', key)
      if (!hit) return undefined
      if (now - hit.at >= EVAL_TOUCH_MS) await db.put('evals', { ...hit, at: now })
      return hit.result
    },
    putEval: async (key, result, at = Date.now()) => {
      const tx = db.transaction('evals', 'readwrite')
      await tx.store.put({ key, result, at })
      const count = await tx.store.count()
      if (count > maxEvals) {
        const drop = Math.max(1, Math.ceil(maxEvals * 0.2))
        let removed = 0
        for (
          let c = await tx.store.index('by-at').openCursor();
          c && removed < drop;
          c = await c.continue()
        ) {
          await c.delete()
          removed++
        }
      }
      await tx.done
    },
    clearEvals: () => db.clear('evals'),
    clearAll: async () => {
      const tx = db.transaction(['reviews', 'meta', 'requests', 'puzzles', 'evals'], 'readwrite')
      for (const s of ['reviews', 'meta', 'requests', 'puzzles', 'evals'] as const) {
        void tx.objectStore(s).clear()
      }
      await tx.done
    },
    stats: async () => {
      const tx = db.transaction(['reviews', 'puzzles', 'evals'])
      const [reviews, puzzles, evals] = await Promise.all([
        tx.objectStore('reviews').count(),
        tx.objectStore('puzzles').count(),
        tx.objectStore('evals').count(),
      ])
      return { reviews, puzzles, evals }
    },
  }
}

/** IndexedDB where available (it is not in some private windows); otherwise memory, so the app still works. */
export async function openStore(): Promise<ReviewStore> {
  try {
    const store = await indexedDbStore()
    await store.pruneStale()
    return store
  } catch (e) {
    console.warn('IndexedDB unavailable, reviews will not persist after this tab closes.', e)
    return memoryStore()
  }
}
