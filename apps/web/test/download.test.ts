import { readFileSync } from 'node:fs'
import { createBook, importJson, reviewKey, type BookData, type Review } from '@chessreview/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReviewService } from '../src/services/reviews'
import { memoryStore, summarize } from '../src/services/storage'

let mockedService: ReviewService

vi.mock('../src/services', () => ({
  getReviewService: async () => mockedService,
}))

vi.mock('../src/prefs', () => ({
  usePrefs: () => ({}),
}))

import { downloadReview } from '../src/hooks'

const bookData = JSON.parse(
  readFileSync(new URL('../../../packages/core/src/data/openings.json', import.meta.url), 'utf8'),
) as BookData
const book = createBook(bookData)

const sample = JSON.parse(
  readFileSync(new URL('../../../packages/core/test/v5-sample.json', import.meta.url), 'utf8'),
) as { id: string; pgn: string; review: Review }

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('downloadReview', () => {
  it('exports a review downloaded from an old alias link with the stored review id so it can be re-imported', async () => {
    const store = memoryStore()
    await store.putReview({
      id: sample.id,
      pgn: sample.pgn,
      review: sample.review,
      summary: summarize(sample.review),
      createdAt: 42,
    })
    await store.pruneStale(async () => book)
    const v6Id = await reviewKey(sample.pgn, sample.review.settings)

    mockedService = new ReviewService({
      store,
      engine: async () => {
        throw new Error('engine should not run')
      },
      loadBook: async () => book,
      engineId: sample.review.settings.engine,
    })

    let downloadedBlob: Blob | undefined
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      downloadedBlob = b as Blob
      return 'blob:test'
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    vi.stubGlobal('document', {
      createElement: () => ({ href: '', download: '', click: vi.fn() }),
    })

    // User opens the old v5 bookmark and clicks "Review file" on the Report tab.
    await downloadReview(sample.id, 'json')
    expect(downloadedBlob).toBeDefined()
    const text = await downloadedBlob!.text()
    const imported = await importJson(text)
    expect(imported.id).toBe(v6Id)
  })
})
