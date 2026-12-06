import type { PuzzlePerspective } from '@chessreview/core'
import { Suspense, lazy, useEffect, useState } from 'react'
import { Home } from './Home'
import { applyUpdate, useUpdateReady } from './offline'

// Every secondary route is loaded only when opened so the landing page stays small.
const ReviewPage = lazy(() => import('./Review').then((m) => ({ default: m.ReviewPage })))
const SharePage = lazy(() => import('./Share').then((m) => ({ default: m.SharePage })))
const InsightsPage = lazy(() => import('./Insights').then((m) => ({ default: m.InsightsPage })))
const TrainPage = lazy(() => import('./Train').then((m) => ({ default: m.TrainPage })))

function parsePly(raw: string | null): number {
  const n = raw !== null && /^\d+$/.test(raw) ? Number(raw) : 0
  return Number.isSafeInteger(n) ? n : 0
}

// Routes live in the hash so a reload keeps you on the same review:
//   #/                                    game list
//   #/review/<id>[?u=<name>&ply=<n>]      one review (u = whose games, ply = move to open on)
//   #/share/<token>[?ply=<n>]             shared review carried in the URL fragment
//   #/insights                            statistics across every stored review
//   #/train[?tactic=<kind>&p=<side>&u=<name>]  puzzles made from your own mistakes (tactic = practise only that one)
function parse(hash: string) {
  const m = hash.match(/^#\/review\/([a-f0-9]+)(?:\?(.*))?$/)
  if (!m || !m[1]) return null
  const q = new URLSearchParams(m[2] ?? '')
  return { id: m[1], me: q.get('u') || null, ply: parsePly(q.get('ply')) }
}

function parseShare(hash: string) {
  const m = hash.match(/^#\/share\/([^?]+)(?:\?(.*))?$/)
  if (!m || !m[1]) return null
  const q = new URLSearchParams(m[2] ?? '')
  return { token: m[1], ply: parsePly(q.get('ply')) }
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
  const share = parseShare(hash)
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
      ) : share ? (
        <Suspense fallback={null}>
          <SharePage token={share.token} initialPly={share.ply} />
        </Suspense>
      ) : route ? (
        <Suspense fallback={null}>
          <ReviewPage id={route.id} me={route.me} initialPly={route.ply} />
        </Suspense>
      ) : (
        <Home />
      )}
    </>
  )
}

export function openReview(id: string, me: string | null) {
  location.hash = `#/review/${id}${me ? `?u=${encodeURIComponent(me)}` : ''}`
}
