import { HASH_MB, loadBook } from '@chessreview/core'
import { LiveAnalysis } from './analysis'
import { ENGINE_ID, createEngineHost, fullEngine } from './engine'
import type { EngineHost } from './engine-host'
import { cachedEngine } from './eval-cache'
import { EngineNotInstalled, FULL_ENGINE_ID } from './full-engine'
import type { PuzzleService } from './puzzles'
import { ReviewService } from './reviews'
import { openStore, type ReviewStore } from './storage'

let store: Promise<ReviewStore> | undefined
let service: Promise<ReviewService> | undefined
let puzzles: Promise<PuzzleService> | undefined
let live: LiveAnalysis | undefined
const hosts = new Map<string, EngineHost>()

let suspended = false

if (typeof addEventListener === 'function') {
  addEventListener('pagehide', (e) => {
    // A persisted pagehide enters bfcache with its workers intact; only a real unload should tear down engines.
    if (e.persisted) return
    suspended = true
    void service?.then((s) => s.suspend())
    for (const h of hosts.values()) h.shutdown()
  })
  addEventListener('pageshow', () => {
    // Self-heal if a browser ever keeps the page alive after a non-persisted pagehide.
    if (!suspended) return
    suspended = false
    void service?.then((s) => {
      s.resume()
      void s.resumePending()
    })
  })
}

export type StoreBanner =
  { kind: 'blocked' } | { kind: 'upgrading'; done: number; total: number } | { kind: 'outdated' }

let storeBanner: StoreBanner | null = null
const bannerListeners = new Set<() => void>()

function setStoreBanner(next: StoreBanner | null): void {
  storeBanner = next
  for (const l of [...bannerListeners]) l()
}

/** Subscribes to database upgrade / multi-tab status banners (for `useSyncExternalStore`). */
export function onStoreBanner(listener: () => void): () => void {
  bannerListeners.add(listener)
  return () => bannerListeners.delete(listener)
}

export function getStoreBanner(): StoreBanner | null {
  return storeBanner
}

function getStore(): Promise<ReviewStore> {
  return (store ??= openStore(loadBook, {
    defaultEngineId: ENGINE_ID,
    onBlocked: () => {
      if (storeBanner?.kind !== 'outdated') setStoreBanner({ kind: 'blocked' })
    },
    onUnblocked: () => {
      if (storeBanner?.kind === 'blocked') setStoreBanner(null)
    },
    onProgress: (done, total) => {
      if (storeBanner?.kind !== 'outdated') setStoreBanner({ kind: 'upgrading', done, total })
    },
    onBlocking: () => setStoreBanner({ kind: 'outdated' }),
  }).finally(() => {
    if (storeBanner?.kind !== 'outdated') setStoreBanner(null)
  }))
}

/** One pool per engine build, made on first use: reviews and live analysis share it. */
function hostFor(id: string): EngineHost {
  let host = hosts.get(id)
  if (!host) hosts.set(id, (host = createEngineHost(id)))
  return host
}

/** The pool for a review's engine. The full engine must be downloaded first. */
async function engineHost(id: string): Promise<EngineHost> {
  if (id === FULL_ENGINE_ID && !(await fullEngine?.installed())) throw new EngineNotInstalled()
  return hostFor(id)
}

/** The app-wide review service, created on first use. */
export function getReviewService(): Promise<ReviewService> {
  service ??= getStore().then((store) => {
    const s = new ReviewService({ store, engine: engineHost, loadBook, engineId: ENGINE_ID })
    // Reviews left unfinished last time (a batch, a closed tab) carry on in the background.
    void s.resumePending()
    return s
  })
  return service
}

/** The app-wide puzzle service. It shares the review store and the shipped engine (with deterministic eval caching). */
export function getPuzzleService(): Promise<PuzzleService> {
  return (puzzles ??= Promise.all([getStore(), import('./puzzles')]).then(
    ([s, { PuzzleService }]) =>
      new PuzzleService({
        store: s,
        engine: (work) => hostFor(ENGINE_ID).use((e) => work(cachedEngine(e, s, ENGINE_ID, HASH_MB))),
      }),
  ))
}

/** Live evaluation for positions the user explores, on the shipped engine. */
export function getLiveAnalysis(): LiveAnalysis {
  return (live ??= new LiveAnalysis(hostFor(ENGINE_ID)))
}

export type { JobState } from './reviews'
export type { LiveEval } from './analysis'
export { ChessComError, fetchMonth, listMonths, type RemoteGame } from './chesscom'
export { engineIdFor, fullEngine } from './engine'
export { EngineDownloadError, type Progress } from './full-engine'
export { LichessError, fetchLichessGames } from './lichess'
export type { ReviewMeta, StorageStats, StoredReview, Summary } from './storage'
export type { PuzzleService, SyncProgress } from './puzzles'
