import type { PuzzlePerspective } from '@chessreview/core'
import { Suspense, lazy, useEffect, useState } from 'react'
import { Home } from './Home'
import { applyUpdate, useUpdateReady } from './offline'
import { ReviewPage } from './Review'

// Insights is a page of its own, loaded only when opened.
const InsightsPage = lazy(() => import('./Insights').then((m) => ({ default: m.InsightsPage })))
const TrainPage = lazy(() => import('./Train').then((m) => ({ default: m.TrainPage })))

// Routes live in the hash so a reload keeps you on the same review:
//   #/                                    game list
//   #/review/<id>[?u=<name>&ply=<n>]      one review (u = whose games, ply = move to open on)
//   #/insights                            statistics across every stored review
//   #/train[?tactic=<kind>&p=<side>&u=<name>]  puzzles made from your own mistakes (tactic = practise only that one)
function parse(hash: string) {
  const m = hash.match(/^#\/review\/([a-f0-9]+)(?:\?(.*))?$/)
  if (!m || !m[1]) return null
  const q = new URLSearchParams(m[2] ?? '')
  const rawPly = q.get('ply')
  const parsedPly = rawPly !== null && /^\d+$/.test(rawPly) ? Number(rawPly) : 0
  return { id: m[1], me: q.get('u') || null, ply: Number.isSafeInteger(parsedPly) ? parsedPly : 0 }
}

/** What a `#/train?tactic=<kind>&p=<side>&u=<name>` link asks for: one tactic (null for all puzzles), which side of it, and whose. */
function trainFocus(hash: string): {
  tactic: string | null
  perspective: PuzzlePerspective | null
  player: string | null
} {
  const q = new URLSearchParams(hash.split('?')[1] ?? '')
  const side = q.get('p')
  return {
    tactic: q.get('tactic') || null,
    perspective: q.get('tactic') && (side === 'allowed' || side === 'missed') ? side : null,
    player: q.get('u') || null,
  }
}

export function App() {
  const [hash, setHash] = useState(location.hash)
  useEffect(() => {
    const on = () => setHash(location.hash)
    addEventListener('hashchange', on)
    return () => removeEventListener('hashchange', on)
  }, [])

  const updateReady = useUpdateReady()
  const route = parse(hash)
  return (
    <>
      {updateReady && (
        <p className="update" role="status">
          A new version of chessreview is ready.{' '}
          <button className="ghost" onClick={applyUpdate}>
            Reload
          </button>
        </p>
      )}
      {hash === '#/insights' ? (
        <Suspense fallback={null}>
          <InsightsPage />
        </Suspense>
      ) : hash === '#/train' || hash.startsWith('#/train?') ? (
        <Suspense fallback={null}>
          <TrainPage {...trainFocus(hash)} />
        </Suspense>
      ) : route ? (
        <ReviewPage id={route.id} me={route.me} initialPly={route.ply} />
      ) : (
        <Home />
      )}
    </>
  )
}

export function openReview(id: string, me: string | null) {
  location.hash = `#/review/${id}${me ? `?u=${encodeURIComponent(me)}` : ''}`
}
