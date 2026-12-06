import { describe, expect, it } from 'vitest'
import { AnalysisAborted, type AnalyseRequest, type AnalyseResult, type Engine } from '@chessreview/core'
import { cachedEngine, evalCacheKey } from '../src/services/eval-cache'
import { memoryStore } from '../src/services/storage'

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'

const fakeEngine = () => {
  const calls: AnalyseRequest[] = []
  const engine: Engine = {
    async analyse(req, signal): Promise<AnalyseResult> {
      if (signal?.aborted) throw new AnalysisAborted()
      calls.push(req)
      return {
        eval: { cp: calls.length * 10, mate: null },
        best: 'e2e4',
        pv: ['e2e4', 'e7e5'],
        depth: req.depth,
        nodes: req.nodes,
      }
    },
  }
  return { calls, engine }
}

describe('cachedEngine', () => {
  it('returns the cached result for identical position and settings without re-running the engine', async () => {
    const store = memoryStore()
    const { calls, engine } = fakeEngine()
    const cached = cachedEngine(engine, store, 'stockfish-19-lite-single', 16)
    const req: AnalyseRequest = { fen: START, depth: 16, nodes: 1_500_000 }

    const first = await cached.analyse(req)
    const second = await cached.analyse(req)
    expect(second).toEqual(first)
    expect(calls).toHaveLength(1)
  })

  it('separates keys by engine id, hash, depth, nodes, and searchMoves', async () => {
    const store = memoryStore()
    const { calls, engine } = fakeEngine()
    const lite = cachedEngine(engine, store, 'stockfish-19-lite-single', 16)
    const full = cachedEngine(engine, store, 'stockfish-19-single', 16)

    const base: AnalyseRequest = { fen: START, depth: 16, nodes: 1_500_000 }
    await lite.analyse(base)
    await full.analyse(base)
    await lite.analyse({ ...base, nodes: 400_000 })
    await lite.analyse({ ...base, searchMoves: ['d2d4', 'g1f3'] })
    expect(calls).toHaveLength(4)
    expect(evalCacheKey('a', 16, base)).not.toBe(evalCacheKey('b', 16, base))
  })

  it('respects AbortSignal before hitting cache or engine', async () => {
    const store = memoryStore()
    const { calls, engine } = fakeEngine()
    const cached = cachedEngine(engine, store, 'lite', 16)
    const ctl = new AbortController()
    ctl.abort()
    await expect(cached.analyse({ fen: START, depth: 14, nodes: 100 }, ctl.signal)).rejects.toBeInstanceOf(
      AnalysisAborted,
    )
    expect(calls).toHaveLength(0)
  })

  it('falls through cleanly if cache storage fails', async () => {
    const broken = {
      getEval: async () => {
        throw new Error('quota')
      },
      putEval: async () => {
        throw new Error('quota')
      },
    }
    const { calls, engine } = fakeEngine()
    const cached = cachedEngine(engine, broken, 'lite', 16)
    const r = await cached.analyse({ fen: START, depth: 14, nodes: 100 })
    expect(r.best).toBe('e2e4')
    expect(calls).toHaveLength(1)
  })
})
