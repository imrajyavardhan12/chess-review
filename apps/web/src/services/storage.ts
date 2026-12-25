import { openDB, type DBSchema, type IDBPObjectStore, type StoreNames } from 'idb'
import {
  ANALYSIS_VERSION,
  MIN_REBUILD_VERSION,
  PRESETS,
  rebuildReview,
  refreshPuzzleForReview,
  reviewKey,
  settingsFor,
  type AnalyseResult,
  type Explanation,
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
  /** Consecutive boot resumes with no recorded evaluation progress since the previous attempt. */
  resumeAttempts?: number
  /** Count of game positions cached when the previous boot-resume attempt started. */
  lastProgress?: number
  /** Set once parked after repeated boot resumes without progress; waits for explicit Resume/Remove. */
  parked?: boolean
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
/** Number of stale reviews rebuilt and committed per atomic transaction so closing a tab mid-upgrade keeps progress. */
const REBUILD_BATCH_SIZE = 10

interface PlannedRequest {
  oldId: string
  next: StoredRequest
}

interface RebuiltEntry {
  oldId: string
  next: StoredReview
}

interface MigrationScan {
  toPrune: string[]
  toRebuild: StoredReview[]
  currentReviewIds: Set<string>
  requests: StoredRequest[]
}

interface MigrationBackend {
  scan(canRebuild: boolean): Promise<MigrationScan>
  hasMatchingPuzzles(oldIds: ReadonlySet<string>): Promise<boolean>
  commitRequests(
    requestsToRekey: readonly PlannedRequest[],
    currentReviewIds: ReadonlySet<string>,
  ): Promise<void>
  commitPrune(toPrune: readonly string[]): Promise<void>
  commitRebuildBatch(
    entries: readonly RebuiltEntry[],
    explain: ((review: Review, moveIndex: number) => Explanation | null) | undefined,
  ): Promise<number>
}

function classifyReview(r: StoredReview, canRebuild: boolean): 'current' | 'rebuild' | 'prune' {
  const v = r.review.schemaVersion
  if (v === ANALYSIS_VERSION) return 'current'
  return canRebuild && v >= MIN_REBUILD_VERSION && v < ANALYSIS_VERSION ? 'rebuild' : 'prune'
}

function normalizeAliases(raw?: Readonly<Record<string, string>>): Map<string, string> {
  const out = new Map<string, string>()
  if (!raw) return out
  for (const [from, to] of Object.entries(raw)) {
    if (from && to && from !== to) out.set(from, to)
  }
  return out
}

function recordAliasesMemory(aliases: Map<string, string>, incoming: ReadonlyMap<string, string>): void {
  if (incoming.size === 0) return
  for (const [from, to] of aliases) {
    const chained = incoming.get(to)
    if (chained) aliases.set(from, chained)
  }
  for (const [oldId, newId] of incoming) aliases.set(oldId, newId)
}

async function planRequestRekeys(
  requests: readonly StoredRequest[],
  defaultEngineId?: string,
): Promise<PlannedRequest[]> {
  const out: PlannedRequest[] = []
  for (const r of requests) {
    try {
      if (
        !r ||
        typeof r.id !== 'string' ||
        typeof r.pgn !== 'string' ||
        !r.pgn.trim() ||
        !(r.preset in PRESETS)
      ) {
        console.warn('Skipping unreadable stored request during upgrade.', r?.id)
        continue
      }
      const eng = r.engine ?? defaultEngineId
      if (!eng) continue
      const nextId = await reviewKey(r.pgn, settingsFor(r.preset, eng))
      if (nextId !== r.id) out.push({ oldId: r.id, next: { ...r, id: nextId } })
    } catch (e) {
      console.warn('Skipping unreadable stored request during upgrade.', r?.id, e)
    }
  }
  return out
}

async function runMigration(
  backend: MigrationBackend,
  loadBook: (() => Promise<OpeningBook>) | undefined,
  defaultEngineId: string | undefined,
  onProgress: ((done: number, total: number) => void) | undefined,
  yieldBetweenBatches: boolean,
): Promise<{ rebuilt: number; pruned: number }> {
  const { toPrune, toRebuild, currentReviewIds, requests } = await backend.scan(Boolean(loadBook))
  const requestsToRekey = await planRequestRekeys(requests, defaultEngineId)
  // Re-key pending requests before loading the opening book so resumed jobs save under current ids even if the book fetch fails.
  if (requestsToRekey.length > 0) {
    await backend.commitRequests(requestsToRekey, currentReviewIds)
  }
  if (toPrune.length === 0 && toRebuild.length === 0) {
    return { rebuilt: 0, pruned: 0 }
  }

  // Load the opening book before pruning or rebuilding reviews so a failed fetch leaves stored reviews untouched.
  const book = toRebuild.length > 0 ? await loadBook!() : undefined

  if (toPrune.length > 0) {
    await backend.commitPrune(toPrune)
  }

  let rebuilt = 0
  if (toRebuild.length > 0 && book) {
    onProgress?.(0, toRebuild.length)
    let explain: ((review: Review, moveIndex: number) => Explanation | null) | undefined
    let processed = 0
    let sliceStart = Date.now()
    for (let start = 0; start < toRebuild.length; start += REBUILD_BATCH_SIZE) {
      const slice = toRebuild.slice(start, start + REBUILD_BATCH_SIZE)
      const batchEntries: RebuiltEntry[] = []
      for (const r of slice) {
        try {
          const up = await rebuildReview(r.pgn, r.review, book)
          batchEntries.push({
            oldId: r.id,
            next: {
              id: up.id,
              pgn: up.pgn,
              review: up.review,
              summary: summarize(up.review),
              createdAt: r.createdAt,
            },
          })
        } catch (e) {
          // Keep the existing review, link, and puzzles intact rather than deleting user data on a rebuild error.
          console.warn('Could not rebuild stored review; keeping existing copy.', r.id, e)
        }
        processed++
        onProgress?.(processed, toRebuild.length)
        if (yieldBetweenBatches && Date.now() - sliceStart >= 16) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0))
          sliceStart = Date.now()
        }
      }
      if (batchEntries.length > 0) {
        const batchOldIds = new Set(batchEntries.filter((e) => e.oldId !== e.next.id).map((e) => e.oldId))
        if (!explain && batchOldIds.size > 0 && (await backend.hasMatchingPuzzles(batchOldIds))) {
          try {
            explain = (await import('./puzzles')).explainReviewMove
          } catch (e) {
            console.warn(
              'Could not load tactic explainer during upgrade; keeping reviews without refreshed tactics.',
              e,
            )
          }
        }
        rebuilt += await backend.commitRebuildBatch(batchEntries, explain)
      }
      if (yieldBetweenBatches && start + REBUILD_BATCH_SIZE < toRebuild.length) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
        sliceStart = Date.now()
      }
    }
  }
  return { rebuilt, pruned: toPrune.length }
}

export interface ReviewStore {
  getReview(id: string): Promise<StoredReview | undefined>
  putReview(r: StoredReview, aliases?: Readonly<Record<string, string>>): Promise<void>
  putReviews(rs: readonly StoredReview[], aliases?: Readonly<Record<string, string>>): Promise<void>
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
   * recording old -> new id aliases with zero engine runs. Pre-v4 reviews (which lack engine lines)
   * and future versions are pruned; an individual v4+ review that cannot be rebuilt is logged and kept readable.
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
    putReview: async (r, rawAliases) => {
      reviews.set(r.id, r)
      meta.set(r.id, metaOf(r))
      recordAliasesMemory(aliases, normalizeAliases(rawAliases))
    },
    putReviews: async (rs, rawAliases) => {
      for (const r of rs) {
        reviews.set(r.id, r)
        meta.set(r.id, metaOf(r))
      }
      recordAliasesMemory(aliases, normalizeAliases(rawAliases))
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
    pruneStale: (loadBook, defaultEngineId, onProgress) =>
      runMigration(
        {
          scan: async (canRebuild) => {
            const toPrune: string[] = []
            const toRebuild: StoredReview[] = []
            const currentReviewIds = new Set<string>()
            for (const r of reviews.values()) {
              const bucket = classifyReview(r, canRebuild)
              if (bucket === 'current') currentReviewIds.add(r.id)
              else if (bucket === 'rebuild') toRebuild.push(r)
              else toPrune.push(r.id)
            }
            return { toPrune, toRebuild, currentReviewIds, requests: [...requests.values()] }
          },
          hasMatchingPuzzles: async (oldIds) =>
            [...puzzles.values()].some((p) => p.puzzle !== null && oldIds.has(p.gameId)),
          commitRequests: async (requestsToRekey, currentReviewIds) => {
            const reqMap = new Map<string, string>()
            for (const { oldId, next } of requestsToRekey) {
              if (!requests.has(oldId)) continue
              requests.delete(oldId)
              const existing = reviews.get(oldId)
              if (existing && existing.review.schemaVersion >= MIN_REBUILD_VERSION) continue
              if (!currentReviewIds.has(next.id) && !reviews.has(next.id)) requests.set(next.id, next)
              reqMap.set(oldId, next.id)
            }
            recordAliasesMemory(aliases, reqMap)
          },
          commitPrune: async (toPrune) => {
            for (const id of toPrune) {
              reviews.delete(id)
              meta.delete(id)
              for (const [from, to] of aliases) {
                if (from === id || to === id) aliases.delete(from)
              }
            }
          },
          commitRebuildBatch: async (entries, explain) => {
            const committedMap = new Map<string, string>()
            const rebuiltByNewId = new Map<string, Review>()
            let committed = 0
            for (const { oldId, next } of entries) {
              if (!reviews.has(oldId)) continue
              if (oldId !== next.id) {
                reviews.delete(oldId)
                meta.delete(oldId)
                committedMap.set(oldId, next.id)
              }
              reviews.set(next.id, next)
              meta.set(next.id, metaOf(next))
              rebuiltByNewId.set(next.id, next.review)
              committed++
            }
            if (committedMap.size > 0) {
              recordAliasesMemory(aliases, committedMap)
              for (const [pid, p] of puzzles) {
                const nextGameId = committedMap.get(p.gameId)
                if (nextGameId) {
                  puzzles.set(
                    pid,
                    refreshPuzzleForReview(p, nextGameId, rebuiltByNewId.get(nextGameId), explain),
                  )
                }
              }
            }
            return committed
          },
        },
        loadBook,
        defaultEngineId,
        onProgress,
        false,
      ),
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

async function writeAliasesIdb<T extends StoreNames<Schema>>(
  aliasStore: IDBPObjectStore<Schema, T[], 'aliases', 'readwrite'>,
  incoming: ReadonlyMap<string, string>,
): Promise<void> {
  if (incoming.size === 0) return
  for (let c = await aliasStore.openCursor(); c; c = await c.continue()) {
    const chained = incoming.get(c.value.to)
    if (chained) void c.update({ from: c.value.from, to: chained })
  }
  for (const [oldId, newId] of incoming) void aliasStore.put({ from: oldId, to: newId })
}

export interface DbLifecycleHooks {
  /** Fired when another open tab holds an older schema version and blocks this tab's upgrade. */
  onBlocked?: () => void
  /** Fired when a newer tab asks to upgrade the schema and this tab closes its connection to let it proceed. */
  onBlocking?: () => void
}

/** IndexedDB-backed store. */
export async function indexedDbStore(
  name = 'chessreview',
  maxEvals = MAX_CACHED_EVALS,
  hooks?: DbLifecycleHooks,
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
    blocked() {
      hooks?.onBlocked?.()
    },
    blocking(_currentVersion, _blockedVersion, event) {
      // Close immediately so a newer tab upgrading the schema never hangs, and let the UI ask for a reload.
      ;(event.target as IDBDatabase | null)?.close()
      hooks?.onBlocking?.()
    },
  })
  await Promise.all(pending)
  return {
    getReview: (id) => db.get('reviews', id),
    putReview: async (r, rawAliases) => {
      const incoming = normalizeAliases(rawAliases)
      if (incoming.size > 0) {
        const tx = db.transaction(['reviews', 'meta', 'aliases'], 'readwrite')
        void tx.objectStore('reviews').put(r)
        void tx.objectStore('meta').put(metaOf(r))
        await writeAliasesIdb(tx.objectStore('aliases'), incoming)
        await tx.done
      } else {
        const tx = db.transaction(['reviews', 'meta'], 'readwrite')
        void tx.objectStore('reviews').put(r)
        void tx.objectStore('meta').put(metaOf(r))
        await tx.done
      }
    },
    putReviews: async (rs, rawAliases) => {
      const incoming = normalizeAliases(rawAliases)
      if (rs.length === 0 && incoming.size === 0) return
      if (incoming.size > 0) {
        const tx = db.transaction(['reviews', 'meta', 'aliases'], 'readwrite')
        const revs = tx.objectStore('reviews')
        const metas = tx.objectStore('meta')
        for (const r of rs) {
          void revs.put(r)
          void metas.put(metaOf(r))
        }
        await writeAliasesIdb(tx.objectStore('aliases'), incoming)
        await tx.done
      } else {
        const tx = db.transaction(['reviews', 'meta'], 'readwrite')
        const revs = tx.objectStore('reviews')
        const metas = tx.objectStore('meta')
        for (const r of rs) {
          void revs.put(r)
          void metas.put(metaOf(r))
        }
        await tx.done
      }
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
    pruneStale: (loadBook, defaultEngineId, onProgress) =>
      runMigration(
        {
          scan: async (canRebuild) => {
            const toPrune: string[] = []
            const toRebuild: StoredReview[] = []
            const currentReviewIds = new Set<string>()
            const tx = db.transaction(['reviews', 'requests'], 'readonly')
            // Stream via cursor so current-version review blobs are not all held in memory on startup.
            for (let c = await tx.objectStore('reviews').openCursor(); c; c = await c.continue()) {
              const r = c.value
              const bucket = classifyReview(r, canRebuild)
              if (bucket === 'current') currentReviewIds.add(r.id)
              else if (bucket === 'rebuild') toRebuild.push(r)
              else toPrune.push(r.id)
            }
            const requests = await tx.objectStore('requests').getAll()
            await tx.done
            return { toPrune, toRebuild, currentReviewIds, requests }
          },
          hasMatchingPuzzles: async (oldIds) =>
            (await db.getAll('puzzles')).some((p) => p.puzzle !== null && oldIds.has(p.gameId)),
          commitRequests: async (requestsToRekey, currentReviewIds) => {
            const tx = db.transaction(['reviews', 'requests', 'aliases'], 'readwrite')
            const revs = tx.objectStore('reviews')
            const reqs = tx.objectStore('requests')
            const reqMap = new Map<string, string>()
            for (const { oldId, next } of requestsToRekey) {
              if (!(await reqs.get(oldId))) continue
              void reqs.delete(oldId)
              const existing = await revs.get(oldId)
              if (existing && existing.review.schemaVersion >= MIN_REBUILD_VERSION) continue
              if (!currentReviewIds.has(next.id) && !(await revs.get(next.id))) void reqs.put(next)
              reqMap.set(oldId, next.id)
            }
            if (reqMap.size > 0) await writeAliasesIdb(tx.objectStore('aliases'), reqMap)
            await tx.done
          },
          commitPrune: async (toPrune) => {
            const tx = db.transaction(['reviews', 'meta', 'aliases'], 'readwrite')
            const revs = tx.objectStore('reviews')
            const metas = tx.objectStore('meta')
            const aliasStore = tx.objectStore('aliases')
            const prunedSet = new Set(toPrune)
            for (const id of toPrune) {
              void revs.delete(id)
              void metas.delete(id)
            }
            for (let c = await aliasStore.openCursor(); c; c = await c.continue()) {
              if (prunedSet.has(c.value.from) || prunedSet.has(c.value.to)) void c.delete()
            }
            await tx.done
          },
          commitRebuildBatch: async (entries, explain) => {
            const tx = db.transaction(['reviews', 'meta', 'puzzles', 'aliases'], 'readwrite')
            const revs = tx.objectStore('reviews')
            const metas = tx.objectStore('meta')
            const committedMap = new Map<string, string>()
            const rebuiltByNewId = new Map<string, Review>()
            let committed = 0
            for (const { oldId, next } of entries) {
              // Skip if the old row was deleted or already upgraded by another tab while we were rebuilding.
              if (!(await revs.get(oldId))) continue
              if (oldId !== next.id) {
                void revs.delete(oldId)
                void metas.delete(oldId)
                committedMap.set(oldId, next.id)
              }
              void revs.put(next)
              void metas.put(metaOf(next))
              rebuiltByNewId.set(next.id, next.review)
              committed++
            }
            if (committedMap.size > 0) {
              await writeAliasesIdb(tx.objectStore('aliases'), committedMap)
              const puz = tx.objectStore('puzzles')
              for (let c = await puz.openCursor(); c; c = await c.continue()) {
                const nextGameId = committedMap.get(c.value.gameId)
                if (nextGameId) {
                  void c.update(
                    refreshPuzzleForReview(c.value, nextGameId, rebuiltByNewId.get(nextGameId), explain),
                  )
                }
              }
            }
            await tx.done
            return committed
          },
        },
        loadBook,
        defaultEngineId,
        onProgress,
        true,
      ),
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
    onBlocked?: () => void
    onUnblocked?: () => void
    onBlocking?: () => void
  },
): Promise<ReviewStore> {
  let store: ReviewStore
  try {
    store = await indexedDbStore(opts?.dbName, MAX_CACHED_EVALS, {
      onBlocked: opts?.onBlocked,
      onBlocking: opts?.onBlocking,
    })
  } catch (e) {
    opts?.onUnblocked?.()
    console.warn('IndexedDB unavailable, reviews will not persist after this tab closes.', e)
    return memoryStore()
  }
  opts?.onUnblocked?.()
  try {
    await store.pruneStale(loadBook, opts?.defaultEngineId, opts?.onProgress)
  } catch (e) {
    console.warn('Could not upgrade stored reviews; keeping existing reviews until next reload.', e)
  }
  return store
}
