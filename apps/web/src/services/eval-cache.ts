import { AnalysisAborted, type AnalyseRequest, type AnalyseResult, type Engine } from '@chessreview/core'
import type { ReviewStore } from './storage'

export type EvalCacheStore = Pick<ReviewStore, 'getEval' | 'putEval'>

/**
 * Exact deterministic cache key for a Stockfish search. Because UciEngine sends `ucinewgame` before
 * every search and runs single-threaded with a fixed hash, identical inputs always yield bit-identical
 * output; keeping the full FEN and exact `searchMoves` order preserves that guarantee.
 */
export function evalCacheKey(engineId: string, hashMb: number, req: AnalyseRequest): string {
  return [engineId, hashMb, req.depth, req.nodes, req.fen, req.searchMoves?.join(',') ?? ''].join('|')
}

/**
 * Wraps an `Engine` with a persistent cache of deterministic single-position evaluations.
 * Storage failures never break analysis: reads fall through and failed writes are ignored.
 * `onSearched` runs only when a real `inner.analyse` search finishes on a cache miss.
 */
export function cachedEngine(
  inner: Engine,
  store: EvalCacheStore,
  engineId: string,
  hashMb: number,
  onSearched?: () => void,
): Engine {
  return {
    async analyse(req: AnalyseRequest, signal?: AbortSignal): Promise<AnalyseResult> {
      if (signal?.aborted) throw new AnalysisAborted()
      const key = evalCacheKey(engineId, hashMb, req)
      const hit = await store.getEval(key).catch(() => undefined)
      if (signal?.aborted) throw new AnalysisAborted()
      if (hit) return hit
      const result = await inner.analyse(req, signal)
      if (!signal?.aborted) onSearched?.()
      void store.putEval(key, result).catch(() => undefined)
      return result
    },
  }
}
