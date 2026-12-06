import { ShareLinkError, loadBook } from '@chessreview/core'
import { useState } from 'react'
import { AppHeader } from './AppHeader'
import { useAsync } from './hooks'
import { ReviewView } from './Review'
import { getReviewService } from './services'

/**
 * Opens a review encoded directly in the `#/share/<token>` URL fragment.
 * Reconstructs the review from its PGN and engine records with zero Stockfish runs and zero server.
 */
export function SharePage({ token, initialPly = 0 }: { token: string; initialPly?: number }) {
  const [savedIds, setSavedIds] = useState<ReadonlySet<string>>(new Set())

  const decoded = useAsync(`share|${token}`, async () => {
    const { decodeShareToken } = await import('./services/share')
    const result = await decodeShareToken(token, loadBook)
    const existing = await (await getReviewService()).stored(result.id)
    return { ...result, alreadySaved: existing !== undefined }
  })

  if (decoded.value && !decoded.loading && !decoded.error) {
    const { id, pgn, review, alreadySaved } = decoded.value
    const saved = alreadySaved || savedIds.has(id)
    return (
      <ReviewView
        key={`share|${id}|${initialPly}`}
        id={id}
        review={review}
        me={null}
        initialPly={initialPly}
        shared={{
          pgn,
          saved,
          onSave: async (atPly) => {
            await (await getReviewService()).importReview(id, pgn, review)
            setSavedIds((s) => new Set(s).add(id))
            location.hash = `#/review/${id}${atPly > 0 ? `?ply=${atPly}` : ''}`
          },
        }}
      />
    )
  }

  return (
    <>
      <AppHeader active="games" />
      <main className="page narrow">
        {decoded.error ? (
          <>
            <p className="error" role="alert">
              {decoded.error instanceof ShareLinkError
                ? decoded.error.message
                : 'This share link could not be opened.'}
            </p>
            <a href="#/">Back to your games</a>
          </>
        ) : (
          <p className="muted" role="status">
            Opening shared review…
          </p>
        )}
      </main>
    </>
  )
}
