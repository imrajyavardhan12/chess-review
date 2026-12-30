import type { PuzzlePerspective } from '@chessreview/core'
import { Component, Suspense, lazy, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { AppHeader } from './AppHeader'
import { Home } from './Home'
import { applyUpdate, useUpdateReady } from './offline'
import { getStoreBanner, onStoreBanner } from './services'

// Every secondary route is loaded only when opened so the landing page stays small.
const ReviewPage = lazy(() => import('./Review').then((m) => ({ default: m.ReviewPage })))
const SharePage = lazy(() => import('./Share').then((m) => ({ default: m.SharePage })))
const SamplePage = lazy(async () => {
  const [{ SharePage }, { SAMPLE_TOKEN }] = await Promise.all([import('./Share'), import('./sample-review')])
  return {
    default: function SampleReview({ initialPly = 0 }: { initialPly?: number }) {
      return <SharePage token={SAMPLE_TOKEN} initialPly={initialPly} />
    },
  }
})
const InsightsPage = lazy(() => import('./Insights').then((m) => ({ default: m.InsightsPage })))
const TrainPage = lazy(() => import('./Train').then((m) => ({ default: m.TrainPage })))

/** True when an error came from a failed dynamic import / chunk load rather than a render bug. */
function isChunkLoadError(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
  return /ChunkLoadError|dynamically imported module|Importing a module script failed|Failed to fetch/i.test(
    msg,
  )
}

/** Catches failed lazy route loads or unexpected render errors instead of showing a blank page. */
class RouteErrorBoundary extends Component<{ children: ReactNode }, { error: 'chunk' | 'render' | null }> {
  override state: { error: 'chunk' | 'render' | null } = { error: null }

  static getDerivedStateFromError(err: unknown) {
    return { error: isChunkLoadError(err) ? 'chunk' : 'render' }
  }

  override render() {
    if (!this.state.error) return this.props.children
    return (
      <>
        <AppHeader />
        <main className="page narrow">
          <p className="error" role="alert">
            {this.state.error === 'chunk'
              ? 'Could not load this page. A new version may have been deployed, or the connection dropped while loading it.'
              : 'Something went wrong displaying this page. Reload to try again.'}
          </p>
          <p>
            <button type="button" className="primary" onClick={() => location.reload()}>
              Reload
            </button>{' '}
            <a className="ghost" href="#/">
              Back to your games
            </a>
          </p>
        </main>
      </>
    )
  }
}

/** Minimal shell shown while a lazy route chunk is downloaded on a cold open. */
function RouteLoading() {
  return (
    <>
      <AppHeader />
      <main className="page narrow">
        <p className="muted" role="status">
          Loading…
        </p>
      </main>
    </>
  )
}

function parsePly(raw: string | null): number {
  const n = raw !== null && /^\d+$/.test(raw) ? Number(raw) : 0
  return Number.isSafeInteger(n) ? n : 0
}

// Routes live in the hash so a reload keeps you on the same review:
//   #/                                    game list
//   #/review/<id>[?u=<name>&ply=<n>]      one review (u = whose games, ply = move to open on)
//   #/share/<token>[?ply=<n>]             shared review carried in the URL fragment
//   #/sample[?ply=<n>]                    bundled sample review (Kasparov vs Topalov, 1999)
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

function parseSample(hash: string) {
  const m = hash.match(/^#\/sample(?:\?(.*))?$/)
  if (!m) return null
  const q = new URLSearchParams(m[1] ?? '')
  return { ply: parsePly(q.get('ply')) }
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
  const storeBanner = useSyncExternalStore(onStoreBanner, getStoreBanner)
  useEffect(() => {
    const on = () => setHash(location.hash)
    addEventListener('hashchange', on)
    return () => removeEventListener('hashchange', on)
  }, [])

  const updateReady = useUpdateReady()
  const route = parse(hash)
  const share = parseShare(hash)
  const sample = parseSample(hash)
  return (
    <>
      {storeBanner?.kind === 'blocked' && (
        <p className="update" role="status">
          Close other chessreview tabs to finish updating.
        </p>
      )}
      {storeBanner?.kind === 'upgrading' && (
        <p className="update" role="status">
          Updating saved reviews ({storeBanner.done} of {storeBanner.total})…
        </p>
      )}
      {storeBanner?.kind === 'outdated' && (
        <p className="update" role="status">
          chessreview was updated in another tab.{' '}
          <button className="ghost" onClick={() => location.reload()}>
            Reload
          </button>
        </p>
      )}
      {updateReady && (
        <p className="update" role="status">
          A new version of chessreview is ready.{' '}
          <button className="ghost" onClick={applyUpdate}>
            Reload
          </button>
        </p>
      )}
      <RouteErrorBoundary key={hash}>
        <Suspense fallback={<RouteLoading />}>
          {hash === '#/insights' ? (
            <InsightsPage />
          ) : hash === '#/train' || hash.startsWith('#/train?') ? (
            <TrainPage {...trainFocus(hash)} />
          ) : share ? (
            <SharePage token={share.token} initialPly={share.ply} />
          ) : sample ? (
            <SamplePage initialPly={sample.ply} />
          ) : route ? (
            <ReviewPage id={route.id} me={route.me} initialPly={route.ply} />
          ) : (
            <Home />
          )}
        </Suspense>
      </RouteErrorBoundary>
    </>
  )
}

export function openReview(id: string, me: string | null) {
  location.hash = `#/review/${id}${me ? `?u=${encodeURIComponent(me)}` : ''}`
}
