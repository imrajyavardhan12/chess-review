import { openDB, type DBSchema } from 'idb'
import {
  ANALYSIS_VERSION,
  MIN_REBUILD_VERSION,
  rebuildReview,
  refreshPuzzleForReview,
  reviewKey,
  settingsFor,
  type AnalyseResult,
  type OpeningBook,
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
  /** Resolves an older review id (from before an in-place rules upgrade) to its current id, or returns `id`. */
  resolveId(id: string): Promise<string>
  /**
   * Upgrades stale reviews in place when `loadBook` is provided and `schemaVersion >= MIN_REBUILD_VERSION`,
   * re-keying `reviews`, `meta`, `requests`, matching puzzle `gameId`s (and labels/tactics), and
   * recording old -> new id aliases with zero engine runs. Reviews that cannot be rebuilt (pre-v4,
   * future versions, or corrupt) are pruned.
   */
  pruneStale(
    loadBook?: () => Promise<OpeningBook>,
    defaultEngineId?: string,
    onProgress?: (done: number, total: number) => void,
  ): Promise<{ rebuilt: number; pruned: number }>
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
  const aliases = new Map<string, string>()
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
      for (const [from, to] of aliases) {
        if (from === id || to === id) aliases.delete(from)
      }
    },
    summaries: async (ids) =>
      new Map(ids.flatMap((id) => (meta.has(id) ? [[id, meta.get(id)!.summary] as const] : []))),
    allMeta: async () => [...meta.values()],
    allReviews: async () => [...reviews.values()],
    getRequest: async (id) => requests.get(id),
    allRequests: async () => [...requests.values()],
    putRequest: async (r) => void requests.set(r.id, r),
    deleteRequest: async (id) => void requests.delete(id),
    resolveId: async (id) => aliases.get(id) ?? id,
    pruneStale: async (loadBook, defaultEngineId, onProgress) => {
      const toPrune: string[] = []
      const toRebuild: StoredReview[] = []
      for (const [id, r] of reviews) {
        const v = r.review.schemaVersion
        if (v === ANALYSIS_VERSION) continue
        if (loadBook && v >= MIN_REBUILD_VERSION && v < ANALYSIS_VERSION) toRebuild.push(r)
        else toPrune.push(id)
      }
      const requestsToRekey: Array<{ oldId: string; next: StoredRequest }> = []
      for (const r of requests.values()) {
        const eng = r.engine ?? defaultEngineId
        if (!eng) continue
        const nextId = await reviewKey(r.pgn, settingsFor(r.preset, eng))
        if (nextId !== r.id) requestsToRekey.push({ oldId: r.id, next: { ...r, id: nextId } })
      }
      if (toPrune.length === 0 && toRebuild.length === 0 && requestsToRekey.length === 0) {
        return { rebuilt: 0, pruned: 0 }
      }
      const idMap = new Map<string, string>()
      const rebuiltByNewId = new Map<string, Review>()
      const rebuiltEntries: Array<{ oldId: string; next: StoredReview }> = []
      if (toRebuild.length > 0) {
        const book = await loadBook!()
        onProgress?.(0, toRebuild.length)
        for (const [i, r] of toRebuild.entries()) {
          try {
            const up = await rebuildReview(r.pgn, r.review, book)
            const next: StoredReview = {
              id: up.id,
              pgn: up.pgn,
              review: up.review,
              summary: summarize(up.review),
              createdAt: r.createdAt,
            }
            rebuiltEntries.push({ oldId: r.id, next })
            rebuiltByNewId.set(next.id, next.review)
            if (r.id !== next.id) idMap.set(r.id, next.id)
          } catch {
            toPrune.push(r.id)
          }
          onProgress?.(i + 1, toRebuild.length)
        }
      }
      for (const id of toPrune) {
        reviews.delete(id)
        meta.delete(id)
        for (const [from, to] of aliases) {
          if (from === id || to === id) aliases.delete(from)
        }
      }
      for (const { oldId, next } of rebuiltEntries) {
        if (oldId !== next.id) {
          reviews.delete(oldId)
          meta.delete(oldId)
        }
        reviews.set(next.id, next)
        meta.set(next.id, metaOf(next))
      }
      for (const { oldId, next } of requestsToRekey) {
        requests.delete(oldId)
        if (!reviews.has(next.id)) requests.set(next.id, next)
        idMap.set(oldId, next.id)
      }
      if (idMap.size > 0) {
        for (const [from, to] of aliases) {
          const chained = idMap.get(to)
          if (chained) aliases.set(from, chained)
        }
        for (const [oldId, newId] of idMap) aliases.set(oldId, newId)
        const matchingPuzzles = [...puzzles.values()].filter((p) => idMap.has(p.gameId))
        const explain = matchingPuzzles.some((p) => p.puzzle !== null)
          ? (await import('./puzzles')).explainReviewMove
          : undefined
        for (const p of matchingPuzzles) {
          const nextGameId = idMap.get(p.gameId)!
          puzzles.set(p.id, refreshPuzzleForReview(p, nextGameId, rebuiltByNewId.get(nextGameId), explain))
        }
      }
      return { rebuilt: rebuiltEntries.length, pruned: toPrune.length }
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
      aliases.clear()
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
  aliases: { key: string; value: { from: string; to: string } }
}

/** IndexedDB-backed store. */
export async function indexedDbStore(
  name = 'chessreview',
  maxEvals = MAX_CACHED_EVALS,
): Promise<ReviewStore> {
  const pending: Promise<void>[] = []
  const db = await openDB<Schema>(name, 4, {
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
        pending.push(
          (async () => {
            for (let c = await revStore.openCursor(); c; c = await c.continue()) {
              try {
                const row = c.value as Partial<StoredReview> | undefined
                if (!row || typeof row.id !== 'string' || !row.review || !row.summary) continue
                await metaStore.put(metaOf(row as StoredReview))
              } catch {
                /* skip malformed legacy record so the rest still backfill */
              }
            }
          })(),
        )
      }
      if (oldVersion < 4) {
        d.createObjectStore('aliases', { keyPath: 'from' })
      }
    },
  })
  await Promise.all(pending)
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
      const tx = db.transaction(['reviews', 'meta', 'aliases'], 'readwrite')
      void tx.objectStore('reviews').delete(id)
      void tx.objectStore('meta').delete(id)
      const aliasStore = tx.objectStore('aliases')
      for (let c = await aliasStore.openCursor(); c; c = await c.continue()) {
        if (c.value.from === id || c.value.to === id) void c.delete()
      }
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
    resolveId: async (id) => (await db.get('aliases', id))?.to ?? id,
    pruneStale: async (loadBook, defaultEngineId, onProgress) => {
      const toPrune: string[] = []
      const toRebuild: StoredReview[] = []
      const currentReviewIds = new Set<string>()
      {
        const tx = db.transaction('reviews', 'readonly')
        for (let c = await tx.store.openCursor(); c; c = await c.continue()) {
          const v = c.value.review.schemaVersion
          if (v === ANALYSIS_VERSION) {
            currentReviewIds.add(c.value.id)
            continue
          }
          if (loadBook && v >= MIN_REBUILD_VERSION && v < ANALYSIS_VERSION) toRebuild.push(c.value)
          else toPrune.push(c.value.id)
        }
        await tx.done
      }
      const existingRequests = await db.getAll('requests')
      const requestsToRekey: Array<{ oldId: string; next: StoredRequest }> = []
      for (const r of existingRequests) {
        const eng = r.engine ?? defaultEngineId
        if (!eng) continue
        const nextId = await reviewKey(r.pgn, settingsFor(r.preset, eng))
        if (nextId !== r.id) requestsToRekey.push({ oldId: r.id, next: { ...r, id: nextId } })
      }
      if (toPrune.length === 0 && toRebuild.length === 0 && requestsToRekey.length === 0) {
        return { rebuilt: 0, pruned: 0 }
      }

      const rebuiltEntries: Array<{ oldId: string; next: StoredReview }> = []
      const rebuiltByNewId = new Map<string, Review>()
      const idMap = new Map<string, string>()
      if (toRebuild.length > 0) {
        const book = await loadBook!()
        onProgress?.(0, toRebuild.length)
        let sliceStart = Date.now()
        for (const [i, r] of toRebuild.entries()) {
          try {
            const up = await rebuildReview(r.pgn, r.review, book)
            const next: StoredReview = {
              id: up.id,
              pgn: up.pgn,
              review: up.review,
              summary: summarize(up.review),
              createdAt: r.createdAt,
            }
            rebuiltEntries.push({ oldId: r.id, next })
            rebuiltByNewId.set(next.id, next.review)
            currentReviewIds.add(next.id)
            if (r.id !== next.id) idMap.set(r.id, next.id)
          } catch {
            toPrune.push(r.id)
          }
          onProgress?.(i + 1, toRebuild.length)
          // Yield periodically during large upgrades so the browser stays responsive.
          if (Date.now() - sliceStart >= 16) {
            await new Promise<void>((resolve) => setTimeout(resolve, 0))
            sliceStart = Date.now()
          }
        }
      }

      // Load the lazy tactics explainer only if stored puzzles actually belong to a rebuilt review.
      const existingPuzzles = idMap.size > 0 ? await db.getAll('puzzles') : []
      const explain = existingPuzzles.some((p) => p.puzzle !== null && idMap.has(p.gameId))
        ? (await import('./puzzles')).explainReviewMove
        : undefined

      const tx = db.transaction(['reviews', 'meta', 'requests', 'puzzles', 'aliases'], 'readwrite')
      const revs = tx.objectStore('reviews')
      const metas = tx.objectStore('meta')
      const reqs = tx.objectStore('requests')
      const aliasStore = tx.objectStore('aliases')
      const prunedSet = new Set(toPrune)
      for (const id of toPrune) {
        void revs.delete(id)
        void metas.delete(id)
      }
      for (const { oldId, next } of rebuiltEntries) {
        if (oldId !== next.id) {
          void revs.delete(oldId)
          void metas.delete(oldId)
        }
        void revs.put(next)
        void metas.put(metaOf(next))
      }
      for (const { oldId, next } of requestsToRekey) {
        void reqs.delete(oldId)
        if (!currentReviewIds.has(next.id)) void reqs.put(next)
        idMap.set(oldId, next.id)
      }
      if (idMap.size > 0 || prunedSet.size > 0) {
        for (let c = await aliasStore.openCursor(); c; c = await c.continue()) {
          if (prunedSet.has(c.value.from) || prunedSet.has(c.value.to)) {
            void c.delete()
          } else {
            const chained = idMap.get(c.value.to)
            if (chained) void c.update({ from: c.value.from, to: chained })
          }
        }
        for (const [oldId, newId] of idMap) void aliasStore.put({ from: oldId, to: newId })
      }
      if (idMap.size > 0) {
        const puz = tx.objectStore('puzzles')
        for (let c = await puz.openCursor(); c; c = await c.continue()) {
          const nextGameId = idMap.get(c.value.gameId)
          if (nextGameId) {
            void c.update(
              refreshPuzzleForReview(c.value, nextGameId, rebuiltByNewId.get(nextGameId), explain),
            )
          }
        }
      }
      await tx.done
      return { rebuilt: rebuiltEntries.length, pruned: toPrune.length }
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
      const tx = db.transaction(['reviews', 'meta', 'requests', 'puzzles', 'evals', 'aliases'], 'readwrite')
      for (const s of ['reviews', 'meta', 'requests', 'puzzles', 'evals', 'aliases'] as const) {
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
export async function openStore(
  loadBook?: () => Promise<OpeningBook>,
  opts?: {
    dbName?: string
    defaultEngineId?: string
    onProgress?: (done: number, total: number) => void
  },
): Promise<ReviewStore> {
  let store: ReviewStore
  try {
    store = await indexedDbStore(opts?.dbName)
  } catch (e) {
    console.warn('IndexedDB unavailable, reviews will not persist after this tab closes.', e)
    return memoryStore()
  }
  try {
    await store.pruneStale(loadBook, opts?.defaultEngineId, opts?.onProgress)
  } catch (e) {
    console.warn('Could not upgrade stored reviews; keeping existing reviews until next reload.', e)
  }
  return store
}
