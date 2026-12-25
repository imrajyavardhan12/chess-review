import {
  AnalysisAborted,
  InvalidPgnError,
  buildReview,
  evaluatePositions,
  exportBackup,
  importBackup,
  mergePuzzle,
  parseGame,
  reviewKey,
  settingsFor,
  type OpeningBook,
  type PresetName,
  type Review,
} from '@chessreview/core'
import { EngineError } from '@chessreview/engine'
import { cachedEngine } from './eval-cache'
import { EngineNotInstalled } from './full-engine'
import type { EngineHost } from './engine-host'
import { remainingMs } from './eta'
import { summarize, type ReviewStore, type StoredRequest } from './storage'

export type JobState =
  /** `etaMs` is the estimated time left, or null until there is enough progress to estimate it. */
  | { status: 'running'; done: number; total: number; etaMs: number | null }
  | { status: 'done'; review: Review }
  | { status: 'parked' }
  | { status: 'error'; message: string }
  /** Nothing stored and nothing to resume: e.g. a link opened on another device. */
  | { status: 'missing' }

/** Park a pending request after this many boot resumes with no new positions evaluated. */
export const MAX_STALLED_RESUMES = 2

interface Job {
  state: JobState
  listeners: Set<(s: JobState) => void>
  controller: AbortController
  restoreStarts?: () => void
}

export interface ReviewServiceDeps {
  store: ReviewStore
  /** The engine pool for an engine build. May refuse, e.g. for an engine that is not downloaded. */
  engine: (engineId: string) => Promise<EngineHost>
  loadBook: () => Promise<OpeningBook>
  /** The engine build used unless another is asked for; part of every review's id. */
  engineId: string
  now?: () => number
}

/** Maximum number of completed, unobserved reviews kept hot in memory. */
const MAX_CACHED_REVIEWS = 16

/**
 * Starts, tracks and persists reviews. One analysis runs at a time (the engine pool already uses
 * every core); others wait their turn. Requests are written to storage first, so a reload during
 * a review resumes it instead of losing it.
 */
export class ReviewService {
  private jobs = new Map<string, Job>()
  private starting = new Map<string, Promise<string>>()
  private opening = new Map<string, Promise<JobState>>()
  private mutationSeq = 0
  private clearedAt = 0
  private deletedAt = new Map<string, number>()
  private savedAt = new Map<string, number>()
  private queue: Promise<unknown> = Promise.resolve()
  private watchers = new Set<() => void>()
  private unloading = false
  /** How many reviews have finished in this session; lets lists know when to refresh. */
  completed = 0
  /** Monotonic counter bumped whenever stored reviews or puzzles change (finish, import, delete, restore, clear). */
  revision = 0

  constructor(private deps: ReviewServiceDeps) {}

  /** The id a game would have under the given preset and engine. Stable across sessions and devices. */
  idFor(pgn: string, preset: PresetName, engineId = this.deps.engineId): Promise<string> {
    return reviewKey(pgn, settingsFor(preset, engineId))
  }

  private wasInvalidated(id: string, since: number): boolean {
    return this.clearedAt > since || (this.deletedAt.get(id) ?? 0) > since
  }

  private hasNewerSave(id: string, since: number): boolean {
    const latestDelete = Math.max(since, this.clearedAt, this.deletedAt.get(id) ?? 0)
    return (this.savedAt.get(id) ?? 0) > latestDelete
  }

  /** Starts a review (or finds the finished one) and returns its id. */
  async start(pgn: string, preset: PresetName, engineId = this.deps.engineId): Promise<string> {
    const startedAt = ++this.mutationSeq
    const id = await this.idFor(pgn, preset, engineId)
    if (this.wasInvalidated(id, startedAt)) return id
    if (this.jobs.get(id)?.state.status === 'running') return id
    const pending = this.starting.get(id)
    if (pending) return pending
    const task = this.startFresh(id, pgn, preset, engineId, startedAt).finally(() => {
      if (this.starting.get(id) === task) this.starting.delete(id)
    })
    this.starting.set(id, task)
    return task
  }

  private async startFresh(
    id: string,
    pgn: string,
    preset: PresetName,
    engineId: string,
    startedAt: number,
  ): Promise<string> {
    if (
      this.wasInvalidated(id, startedAt) ||
      this.hasNewerSave(id, startedAt) ||
      this.jobs.get(id)?.state.status === 'running'
    )
      return id
    if (await this.deps.store.getReview(id)) return id
    if (
      this.wasInvalidated(id, startedAt) ||
      this.hasNewerSave(id, startedAt) ||
      this.jobs.get(id)?.state.status === 'running'
    )
      return id
    parseGame(pgn) // reject bad input before queueing anything
    await this.deps.store.putRequest({
      id,
      pgn,
      preset,
      engine: engineId,
      createdAt: (this.deps.now ?? Date.now)(),
    })
    if (this.wasInvalidated(id, startedAt) || this.hasNewerSave(id, startedAt)) {
      await this.deps.store.deleteRequest(id)
      return id
    }
    if (this.jobs.get(id)?.state.status === 'running') return id
    this.launch(id, pgn, preset, engineId)
    return id
  }

  /**
   * Starts reviews for several games, queued in the order given (each start is awaited, so the
   * queue order is the list's order). Returns their ids.
   */
  async startMany(
    pgns: readonly string[],
    preset: PresetName,
    engineId = this.deps.engineId,
  ): Promise<string[]> {
    const ids: string[] = []
    for (const pgn of pgns) ids.push(await this.start(pgn, preset, engineId))
    return ids
  }

  /** The stored review with its PGN, for exporting. */
  async stored(id: string) {
    const direct = await this.deps.store.getReview(id)
    if (direct) return direct
    const target = await this.deps.store.resolveId(id)
    return target !== id ? this.deps.store.getReview(target) : undefined
  }

  /** Keeps a review read from a file, checked by `importJson`, as if it had been made here. */
  async importReview(id: string, pgn: string, review: Review, previousId?: string): Promise<void> {
    const seq = ++this.mutationSeq
    this.savedAt.set(id, seq)
    this.starting.delete(id)
    this.opening.delete(id)
    const prev = this.jobs.get(id)
    if (prev?.state.status === 'running') prev.controller.abort()
    const aliases = previousId && previousId !== id ? { [previousId]: id } : undefined
    await this.deps.store.putReview(
      {
        id,
        pgn,
        review,
        summary: summarize(review),
        createdAt: (this.deps.now ?? Date.now)(),
      },
      aliases,
    )
    await this.deps.store.deleteRequest(id)
    if (previousId && previousId !== id) await this.deps.store.deleteRequest(previousId)
    if (this.wasInvalidated(id, seq)) {
      await this.deps.store.deleteReview(id)
      return
    }
    this.revision++
    const current = this.jobs.get(id)
    const next = this.track(id, { status: 'done', review })
    if (current && current.listeners.size > 0) {
      for (const l of [...current.listeners]) {
        next.listeners.add(l)
        l(next.state)
      }
      current.listeners.clear()
    }
    this.evictDone()
  }

  /** Reviews that are running or waiting their turn, in queue order. */
  active(): Array<{ id: string; state: Extract<JobState, { status: 'running' }> }> {
    return [...this.jobs].flatMap(([id, job]) =>
      job.state.status === 'running' ? [{ id, state: job.state }] : [],
    )
  }

  /** Reviews parked after repeated boot resumes without progress. */
  parked(): Array<{ id: string }> {
    return [...this.jobs].flatMap(([id, job]) => (job.state.status === 'parked' ? [{ id }] : []))
  }

  /** Called whenever any review's state changes. Returns an unsubscribe function. */
  onChange(listener: () => void): () => void {
    this.watchers.add(listener)
    return () => this.watchers.delete(listener)
  }

  /** Marks the tab as unloading so worker teardown errors are ignored and pending requests stay saved. */
  suspend(): void {
    this.unloading = true
    for (const job of this.jobs.values()) job.restoreStarts?.()
  }

  /** Cancels every running and waiting review. */
  cancelAll(): void {
    for (const { id } of this.active()) this.cancel(id)
  }

  /** Picks up requests left unfinished in an earlier session (a closed tab, a reload), oldest first. */
  async resumePending(): Promise<void> {
    const resumedAt = ++this.mutationSeq
    const pending = (await this.deps.store.allRequests()).sort((a, b) => a.createdAt - b.createdAt)
    if (this.clearedAt > resumedAt) return
    for (const r of pending) {
      if (this.wasInvalidated(r.id, resumedAt)) continue
      if ((r.starts ?? 0) >= MAX_STALLED_RESUMES) {
        if (!this.jobs.has(r.id)) this.track(r.id, { status: 'parked' })
        continue
      }
      await this.open(r.id)
    }
  }

  /** Explicitly resumes a parked review, resetting its stalled-start counter. */
  async resume(id: string): Promise<void> {
    const seq = ++this.mutationSeq
    const target = await this.deps.store.resolveId(id)
    if (this.wasInvalidated(id, seq) || this.wasInvalidated(target, seq)) return
    const request = await this.deps.store.getRequest(target)
    if (!request || this.wasInvalidated(id, seq) || this.wasInvalidated(target, seq)) return
    await this.deps.store.putRequest({ ...request, starts: 0 })
    if (this.wasInvalidated(id, seq) || this.wasInvalidated(target, seq)) {
      await this.deps.store.deleteRequest(target)
      return
    }
    this.launch(target, request.pgn, request.preset, request.engine ?? this.deps.engineId)
  }

  /** Accuracy and trace for already-reviewed games, keyed by id. Used by the game list. */
  summaries(ids: readonly string[]) {
    return this.deps.store.summaries(ids)
  }

  /** Lightweight metadata for every stored review (no FENs, PGNs or engine lines). */
  allMeta() {
    return this.deps.store.allMeta()
  }

  /** Every review stored on this device. */
  allReviews() {
    return this.deps.store.allReviews()
  }

  private forgetJob(id: string): void {
    const job = this.jobs.get(id)
    if (!job) return
    if (job.state.status === 'running') job.controller.abort()
    if (job.state.status !== 'missing') {
      job.state = { status: 'missing' }
      for (const l of [...job.listeners]) l(job.state)
      job.listeners.clear()
    }
    this.jobs.delete(id)
  }

  /** Removes one stored review (and cancels it if running). */
  async deleteReview(id: string): Promise<void> {
    this.deletedAt.set(id, ++this.mutationSeq)
    this.starting.delete(id)
    this.opening.delete(id)
    this.forgetJob(id)
    const target = await this.deps.store.resolveId(id)
    if (target !== id) {
      this.deletedAt.set(target, ++this.mutationSeq)
      this.starting.delete(target)
      this.opening.delete(target)
      this.forgetJob(target)
    }
    const ids = target !== id ? [id, target] : [id]
    for (const k of ids) {
      await this.deps.store.deleteRequest(k)
      await this.deps.store.deleteReview(k)
    }
    this.revision++
    for (const w of [...this.watchers]) w()
  }

  /** Counts of reviews, puzzles and cached positions kept on this device. */
  stats() {
    return this.deps.store.stats()
  }

  /** Drops cached single-position engine evaluations without touching reviews or puzzles. */
  clearEvals() {
    return this.deps.store.clearEvals()
  }

  /** Cancels active jobs and removes all locally stored reviews, puzzles, requests and cached evaluations. */
  async clearAll(): Promise<void> {
    this.clearedAt = ++this.mutationSeq
    this.deletedAt.clear()
    this.savedAt.clear()
    this.starting.clear()
    this.opening.clear()
    for (const id of [...this.jobs.keys()]) this.forgetJob(id)
    await this.deps.store.clearAll()
    this.revision++
    for (const w of [...this.watchers]) w()
  }

  /** Exports every stored review and Train puzzle on this device as a portable JSON backup. */
  async exportDeviceBackup(): Promise<string> {
    const [reviews, puzzles] = await Promise.all([this.deps.store.allReviews(), this.deps.store.allPuzzles()])
    const now = (this.deps.now ?? Date.now)()
    return exportBackup(
      reviews.map((r) => ({ id: r.id, pgn: r.pgn, review: r.review, createdAt: r.createdAt })),
      puzzles,
      new Date(now).toISOString(),
    )
  }

  /** Validates and merges a backup file into local storage without losing newer puzzle progress. */
  async restoreDeviceBackup(
    text: string,
  ): Promise<{ reviews: number; puzzles: number; rebuiltReviews: number; skippedReviews: number }> {
    const imported = await importBackup(text, this.deps.loadBook, () =>
      import('./puzzles').then((m) => m.explainReviewMove),
    )
    if (imported.reviews.length > 0) {
      await this.deps.store.putReviews(
        imported.reviews.map((r) => ({
          id: r.id,
          pgn: r.pgn,
          review: r.review,
          summary: summarize(r.review),
          createdAt: r.createdAt,
        })),
        imported.aliases,
      )
      for (const r of imported.reviews) {
        if (this.jobs.get(r.id)?.state.status !== 'running') this.jobs.delete(r.id)
      }
    }
    if (imported.puzzles.length > 0) {
      const localById = new Map((await this.deps.store.allPuzzles()).map((p) => [p.id, p]))
      const merged: typeof imported.puzzles = []
      for (const incoming of imported.puzzles) {
        const next = mergePuzzle(localById.get(incoming.id), incoming)
        localById.set(incoming.id, next)
        merged.push(next)
      }
      await this.deps.store.putPuzzles(merged)
    }
    this.revision++
    for (const w of [...this.watchers]) w()
    return {
      reviews: imported.reviews.length,
      puzzles: imported.puzzles.length,
      rebuiltReviews: imported.rebuiltReviews,
      skippedReviews: imported.skippedReviews,
    }
  }

  /** Makes sure the review for `id` is running, finished or known to be missing, and returns its state. */
  open(id: string): Promise<JobState> {
    const live = this.jobs.get(id)
    if (live) {
      if (live.state.status === 'done') this.touch(id, live)
      return Promise.resolve(live.state)
    }
    const inflight = this.opening.get(id)
    if (inflight) return inflight
    const pending = this.openFromStore(id).finally(() => {
      if (this.opening.get(id) === pending) this.opening.delete(id)
    })
    this.opening.set(id, pending)
    return pending
  }

  private async openFromStore(id: string): Promise<JobState> {
    const openedAt = ++this.mutationSeq
    const target = await this.deps.store.resolveId(id)
    if (target !== id) {
      if (this.wasInvalidated(id, openedAt) || this.wasInvalidated(target, openedAt))
        return { status: 'missing' }
      return this.open(target)
    }
    const starting = this.starting.get(id)
    if (starting) {
      await starting.catch(() => undefined)
      const afterStart = this.jobs.get(id)
      if (afterStart) return afterStart.state
      if (this.wasInvalidated(id, openedAt)) return { status: 'missing' }
    }
    const stored = await this.deps.store.getReview(id)
    const afterReview = this.jobs.get(id)
    if (afterReview) return afterReview.state
    if (this.wasInvalidated(id, openedAt)) return { status: 'missing' }
    if (stored) {
      const state = this.track(id, { status: 'done', review: stored.review }).state
      this.evictDone()
      return state
    }
    const request = await this.deps.store.getRequest(id)
    const afterRequest = this.jobs.get(id)
    if (afterRequest) return afterRequest.state
    if (this.wasInvalidated(id, openedAt)) return { status: 'missing' }
    if (request) {
      if ((request.starts ?? 0) >= MAX_STALLED_RESUMES) return this.track(id, { status: 'parked' }).state
      // Requests from before engines were selectable used the default build.
      this.launch(id, request.pgn, request.preset, request.engine ?? this.deps.engineId)
      return this.jobs.get(id)!.state
    }
    return { status: 'missing' }
  }

  /** Current state, then every change. Returns an unsubscribe function. */
  subscribe(id: string, listener: (s: JobState) => void): () => void {
    let active = true
    let resolvedId = id
    void (async () => {
      const target = await this.deps.store.resolveId(id)
      resolvedId = target
      const state = await this.open(target)
      if (!active) return
      const job = this.jobs.get(target)
      if (job) {
        job.listeners.add(listener)
        listener(job.state)
      } else {
        listener(state)
      }
    })()
    return () => {
      active = false
      const job = this.jobs.get(resolvedId)
      job?.listeners.delete(listener)
      if (job && job.state.status === 'done' && job.listeners.size === 0) {
        this.touch(resolvedId, job)
        this.evictDone()
      }
    }
  }

  cancel(id: string): void {
    const job = this.jobs.get(id)
    if (job?.state.status === 'running') {
      job.controller.abort()
      return
    }
    void this.deps.store.resolveId(id).then((target) => {
      if (target !== id) this.cancel(target)
    })
  }

  private track(id: string, state: JobState): Job {
    const job: Job = { state, listeners: new Set(), controller: new AbortController() }
    this.jobs.set(id, job)
    for (const w of [...this.watchers]) w()
    return job
  }

  private set(id: string, state: JobState): void {
    const job = this.jobs.get(id)
    if (!job) return
    job.state = state
    if (state.status === 'done') {
      this.completed++
      this.revision++
      this.touch(id, job)
    }
    for (const l of [...job.listeners]) l(state)
    for (const w of [...this.watchers]) w()
    if (state.status === 'done' && job.listeners.size === 0) this.evictDone()
  }

  /** Moves `id` to the most-recent position in `jobs` for LRU eviction. */
  private touch(id: string, job: Job): void {
    this.jobs.delete(id)
    this.jobs.set(id, job)
  }

  private evictDone(): void {
    let cached = 0
    for (const job of this.jobs.values()) {
      if (job.state.status === 'done' && job.listeners.size === 0) cached++
    }
    if (cached <= MAX_CACHED_REVIEWS) return
    for (const [id, job] of this.jobs) {
      if (cached <= MAX_CACHED_REVIEWS) break
      if (job.state.status === 'done' && job.listeners.size === 0) {
        this.jobs.delete(id)
        cached--
      }
    }
  }

  private launch(id: string, pgn: string, preset: PresetName, engineId: string): void {
    const existing = this.jobs.get(id)
    if (existing?.state.status === 'running') return
    const launchedAt = ++this.mutationSeq
    const job = this.track(id, { status: 'running', done: 0, total: 0, etaMs: null })
    if (existing && existing.listeners.size > 0) {
      for (const l of [...existing.listeners]) {
        job.listeners.add(l)
        l(job.state)
      }
      existing.listeners.clear()
    }
    const now = this.deps.now ?? Date.now
    let firstStepAt: number | null = null
    let activeReq: StoredRequest | undefined
    let startsWrite: Promise<void> = Promise.resolve()
    let clearedStarts = false
    const setStarts = (next: number) => {
      if (!activeReq || this.wasInvalidated(id, launchedAt) || this.jobs.get(id) !== job) return
      const updated: StoredRequest = { ...activeReq, starts: next }
      activeReq = updated
      startsWrite = startsWrite
        .then(() => {
          if (this.wasInvalidated(id, launchedAt) || this.jobs.get(id) !== job) return
          return this.deps.store.putRequest(updated)
        })
        .catch(() => undefined)
    }
    const run = async () => {
      if (this.unloading || job.controller.signal.aborted || this.jobs.get(id) !== job)
        throw new AnalysisAborted()
      const settings = settingsFor(preset, engineId)
      const game = parseGame(pgn)
      const book = await this.deps.loadBook()
      const host = await this.deps.engine(engineId)
      if (this.unloading || job.controller.signal.aborted || this.jobs.get(id) !== job)
        throw new AnalysisAborted()
      activeReq = await this.deps.store.getRequest(id)
      if (this.unloading || job.controller.signal.aborted || this.jobs.get(id) !== job)
        throw new AnalysisAborted()
      if (activeReq) {
        const preRunStarts = activeReq.starts ?? 0
        const snapshot = activeReq
        setStarts(preRunStarts + 1)
        job.restoreStarts = () => {
          job.restoreStarts = undefined
          if (clearedStarts || this.wasInvalidated(id, launchedAt)) return
          const restored: StoredRequest = { ...snapshot, starts: preRunStarts }
          startsWrite = startsWrite
            .then(() => {
              if (clearedStarts || this.wasInvalidated(id, launchedAt)) return
              return this.deps.store.putRequest(restored)
            })
            .catch(() => undefined)
        }
        await startsWrite
      }
      if (this.unloading || job.controller.signal.aborted || this.jobs.get(id) !== job)
        throw new AnalysisAborted()
      const onSearched = () => {
        if (clearedStarts || job.controller.signal.aborted || this.jobs.get(id) !== job) return
        clearedStarts = true
        job.restoreStarts = undefined
        setStarts(0)
      }
      const records = await host.use((engine) =>
        evaluatePositions(
          game,
          cachedEngine(engine, this.deps.store, engineId, settings.hashMb, onSearched),
          settings,
          {
            signal: job.controller.signal,
            onProgress: (done, total) => {
              if (job.controller.signal.aborted || this.jobs.get(id) !== job) return
              if (done === 1) firstStepAt = now()
              this.set(id, {
                status: 'running',
                done,
                total,
                etaMs: remainingMs(firstStepAt, now(), done, total),
              })
            },
          },
        ),
      )
      // An engine may finish a search that was already running when the user cancelled or the page unloaded.
      if (this.unloading || job.controller.signal.aborted || this.jobs.get(id) !== job)
        throw new AnalysisAborted()
      job.restoreStarts = undefined
      const review = buildReview(game, records, book, settings)
      await startsWrite
      await this.deps.store.putReview({
        id,
        pgn,
        review,
        summary: summarize(review),
        createdAt: (this.deps.now ?? Date.now)(),
      })
      if (job.controller.signal.aborted || this.jobs.get(id) !== job) {
        if (!this.hasNewerSave(id, launchedAt)) await this.deps.store.deleteReview(id)
        throw new AnalysisAborted()
      }
      await this.deps.store.deleteRequest(id)
      this.set(id, { status: 'done', review })
    }
    this.queue = this.queue.then(run).catch(async (e: unknown) => {
      if (this.unloading) return
      job.restoreStarts = undefined
      if (e instanceof AnalysisAborted) {
        await startsWrite
        if (this.jobs.get(id) === job) {
          await this.deps.store.deleteRequest(id)
          this.set(id, { status: 'missing' }) // tell listeners before forgetting the job
          this.jobs.delete(id)
          for (const w of [...this.watchers]) w()
        }
        return
      }
      console.error('review failed', e)
      // A game that can never be analysed must not be retried on every reload.
      if (this.jobs.get(id) === job) {
        if (e instanceof InvalidPgnError) {
          await startsWrite
          await this.deps.store.deleteRequest(id)
        } else {
          setStarts(0)
          await startsWrite
        }
        this.set(id, { status: 'error', message: friendly(e) })
      }
    })
  }
}

function friendly(e: unknown): string {
  if (e instanceof InvalidPgnError) return `That PGN couldn’t be read: ${e.message}`
  if (e instanceof EngineNotInstalled) return e.message
  if (e instanceof EngineError) {
    return `The chess engine couldn’t run in this browser (${e.message.replace(/\.$/, '')}). Try a current Chrome, Firefox or Safari, and check that no extension is blocking WebAssembly or web workers.`
  }
  if (e instanceof Error) return `The analysis failed: ${e.message}`
  return 'The analysis failed.'
}
