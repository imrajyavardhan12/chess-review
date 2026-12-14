import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import {
  ANALYSIS_VERSION,
  createBook,
  explainReviewMove,
  puzzleTactic,
  rebuildReview,
  reviewKey,
  type BookData,
  type PuzzleRecord,
  type Review,
} from '@chessreview/core'
import { describe, expect, it, vi } from 'vitest'
import type * as PuzzlesMod from '../src/services/puzzles'

const bookData = JSON.parse(
  readFileSync(new URL('../../../packages/core/src/data/openings.json', import.meta.url), 'utf8'),
) as BookData
const book = createBook(bookData)

const sample = JSON.parse(
  readFileSync(new URL('../../../packages/core/test/v5-sample.json', import.meta.url), 'utf8'),
) as { id: string; pgn: string; review: Review }

describe('pruneStale when the tactics explainer chunk fails to download', () => {
  it('commits the batch, clears puzzle perspective so backfill repairs it, and retries in the next batch', async () => {
    const v6Sample = await rebuildReview(sample.pgn, sample.review, book)
    const explainedIndex = v6Sample.review.moves.findIndex(
      (_, i) => explainReviewMove(v6Sample.review, i) !== null,
    )
    expect(explainedIndex).toBeGreaterThanOrEqual(0)
    const expectedTactic = puzzleTactic(explainReviewMove(v6Sample.review, explainedIndex))
    expect(expectedTactic.tactic).not.toBeNull()
    expect(expectedTactic.perspective).not.toBeNull()

    const actualPuzzles = await vi.importActual<typeof PuzzlesMod>('../src/services/puzzles')
    // Precompute 11 distinct v5 games sorted by oldId so IDB cursor order and Map order put item 0 in batch 1 and item 10 in batch 2.
    const items: Array<{ oldId: string; newId: string; pgn: string; event: string }> = []
    for (let i = 0; i < 11; i++) {
      const event = `Chunk ${i}`
      const pgn = `[Event "${event}"]\n${sample.pgn}`
      items.push({
        oldId: await reviewKey(pgn, sample.review.settings, 5),
        newId: await reviewKey(pgn, sample.review.settings),
        pgn,
        event,
      })
    }
    items.sort((a, b) => a.oldId.localeCompare(b.oldId))

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      for (const kind of ['memory', 'idb'] as const) {
        let attempts = 0
        vi.resetModules()
        vi.doMock('../src/services/puzzles', () => {
          attempts++
          if (attempts === 1) {
            throw new TypeError('Failed to fetch dynamically imported module: puzzles.js')
          }
          return actualPuzzles
        })
        const { indexedDbStore, memoryStore, summarize } = await import('../src/services/storage')
        const store =
          kind === 'memory' ? memoryStore() : await indexedDbStore(`puzzles-chunk-fail-${Math.random()}`)

        for (const [i, item] of items.entries()) {
          await store.putReview({
            id: item.oldId,
            pgn: item.pgn,
            review: { ...sample.review, headers: { ...sample.review.headers, Event: item.event } },
            summary: summarize(sample.review),
            createdAt: 100 + i,
          })
        }

        const makePuzzle = (id: string, gameId: string): PuzzleRecord => ({
          id,
          player: sample.review.white.toLowerCase(),
          gameId,
          opponent: sample.review.black,
          date: '2026-10-01',
          tactic: expectedTactic.tactic!,
          perspective: expectedTactic.perspective === 'allowed' ? 'missed' : 'allowed',
          checkedWith: { depth: 12, nodes: 10000 },
          progress: { box: 1, due: 100, attempts: 2, solved: 1, lastAt: 50 },
          puzzle: {
            moveIndex: explainedIndex,
            fen: sample.review.fens[explainedIndex]!,
            color: sample.review.moves[explainedIndex]!.color,
            solution: sample.review.moves[explainedIndex]!.bestUci,
            solutionSan: sample.review.moves[explainedIndex]!.bestSan,
            playedUci: sample.review.moves[explainedIndex]!.uci,
            playedSan: sample.review.moves[explainedIndex]!.san,
            line: sample.review.lines[explainedIndex]!,
            label: 'Miss',
            loss: sample.review.moves[explainedIndex]!.loss,
            winBefore: sample.review.moves[explainedIndex]!.winBefore,
            bestWin: sample.review.moves[explainedIndex]!.winBefore,
            gap: 20,
            phase: sample.review.moves[explainedIndex]!.phase,
          },
        })

        await store.putPuzzles([
          makePuzzle('p-batch1', items[0]!.oldId),
          makePuzzle('p-batch2', items[10]!.oldId),
        ])

        const res = await store.pruneStale(async () => book, 'stockfish-19-lite-single')
        expect(res).toEqual({ rebuilt: 11, pruned: 0 })
        expect((await store.getReview(items[0]!.newId))?.review.schemaVersion).toBe(ANALYSIS_VERSION)
        expect(await store.resolveId(items[0]!.oldId)).toBe(items[0]!.newId)

        // Batch 1 failed to load the chunk; batch 2 retried and succeeded.
        expect(attempts).toBe(2)

        const allAfterUpgrade = await store.allPuzzles()
        const p1 = allAfterUpgrade.find((p) => p.id === 'p-batch1')!
        const p2 = allAfterUpgrade.find((p) => p.id === 'p-batch2')!

        // Batch 1 puzzle: label updated, perspective cleared to undefined so PuzzleService backfill repairs it.
        expect(p1.gameId).toBe(items[0]!.newId)
        expect(p1.puzzle?.label).toBe(v6Sample.review.moves[explainedIndex]!.label)
        expect(p1.tactic).toBe(expectedTactic.tactic)
        expect(p1.perspective).toBeUndefined()

        // Batch 2 puzzle: retry succeeded, so perspective is refreshed directly during upgrade.
        expect(p2.gameId).toBe(items[10]!.newId)
        expect(p2.perspective).toBe(expectedTactic.perspective)

        // Running PuzzleService.list() repairs p-batch1's perspective via needsSide backfill.
        const puzzleService = new actualPuzzles.PuzzleService({
          store,
          engine: async () => {
            throw new Error('engine should not run')
          },
        })
        const listed = await puzzleService.list(sample.review.white)
        const repaired = listed.find((p) => p.id === 'p-batch1')!
        expect(repaired.perspective).toBe(expectedTactic.perspective)
      }
      expect(warn).toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })
})
