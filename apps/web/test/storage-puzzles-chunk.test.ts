import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import {
  ANALYSIS_VERSION,
  createBook,
  reviewKey,
  type BookData,
  type PuzzleRecord,
  type Review,
} from '@chessreview/core'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../src/services/puzzles', () => {
  throw new TypeError('Failed to fetch dynamically imported module: puzzles.js')
})

import { indexedDbStore, memoryStore, summarize } from '../src/services/storage'

const bookData = JSON.parse(
  readFileSync(new URL('../../../packages/core/src/data/openings.json', import.meta.url), 'utf8'),
) as BookData
const book = createBook(bookData)

const sample = JSON.parse(
  readFileSync(new URL('../../../packages/core/test/v5-sample.json', import.meta.url), 'utf8'),
) as { id: string; pgn: string; review: Review }

describe('pruneStale when the tactics explainer chunk fails to download', () => {
  it('logs the failure and still commits the upgraded review batch and puzzle gameId/label updates', async () => {
    const v6Id = await reviewKey(sample.pgn, sample.review.settings)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      for (const store of [memoryStore(), await indexedDbStore(`puzzles-chunk-fail-${Math.random()}`)]) {
        await store.putReview({
          id: sample.id,
          pgn: sample.pgn,
          review: sample.review,
          summary: summarize(sample.review),
          createdAt: 42,
        })
        const puz: PuzzleRecord = {
          id: 'p-miss',
          player: 'white',
          gameId: sample.id,
          opponent: 'Black',
          date: '2026-10-01',
          tactic: 'hanging piece',
          perspective: 'missed',
          checkedWith: { depth: 12, nodes: 10000 },
          progress: { box: 1, due: 100, attempts: 2, solved: 1, lastAt: 50 },
          puzzle: {
            moveIndex: 4,
            fen: sample.review.fens[4]!,
            color: 'w',
            solution: sample.review.moves[4]!.bestUci,
            solutionSan: sample.review.moves[4]!.bestSan,
            playedUci: sample.review.moves[4]!.uci,
            playedSan: sample.review.moves[4]!.san,
            line: sample.review.lines[4]!,
            label: 'Miss',
            loss: sample.review.moves[4]!.loss,
            winBefore: sample.review.moves[4]!.winBefore,
            bestWin: sample.review.moves[4]!.winBefore,
            gap: 20,
            phase: sample.review.moves[4]!.phase,
          },
        }
        await store.putPuzzles([puz])

        const res = await store.pruneStale(async () => book, 'stockfish-19-lite-single')
        expect(res).toEqual({ rebuilt: 1, pruned: 0 })
        expect((await store.getReview(v6Id))?.review.schemaVersion).toBe(ANALYSIS_VERSION)
        expect(await store.resolveId(sample.id)).toBe(v6Id)
        const updatedPuz = (await store.allPuzzles())[0]!
        expect(updatedPuz.gameId).toBe(v6Id)
        expect(updatedPuz.puzzle?.label).toBe('Blunder')
        // Without the tactics chunk, existing tactic metadata stays intact instead of being lost.
        expect(updatedPuz.tactic).toBe('hanging piece')
      }
      expect(warn).toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })
})
