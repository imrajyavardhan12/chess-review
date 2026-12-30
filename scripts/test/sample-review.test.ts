import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createBook, type BookData } from '../../packages/core/src/index.ts'
import { decodeShareToken } from '../../apps/web/src/services/share.ts'
import { SAMPLE_TOKEN } from '../../apps/web/src/sample-review.ts'
import { SAMPLE_REVIEW_PATH, SAMPLE_TRACE_PATH, generateSampleOutputs } from '../make-sample-review.ts'

describe('generated sample review files', () => {
  it('match fresh output from kasparov-topalov-1999.json and decode to identical expected labels', async () => {
    const generated = await generateSampleOutputs()
    const checkedInTrace = readFileSync(SAMPLE_TRACE_PATH, 'utf8')
    const checkedInReview = readFileSync(SAMPLE_REVIEW_PATH, 'utf8')

    expect(checkedInTrace).toBe(generated.sampleTs)
    expect(checkedInReview).toBe(generated.sampleReviewTs)

    const bookData = JSON.parse(
      readFileSync(new URL('../../packages/core/src/data/openings.json', import.meta.url), 'utf8'),
    ) as BookData
    const book = createBook(bookData)

    const decoded = await decodeShareToken(SAMPLE_TOKEN, async () => book)
    expect(decoded.review.moves.map((m) => m.label)).toEqual(generated.expectedLabels)
    expect(
      decoded.review.moves.filter((m) => m.label === 'Brilliant').map((m) => `${m.number}. ${m.san}`),
    ).toEqual(['24. Rxd4', '25. Re7+', '30. Rxb7'])
  })
})
