import { AnalysisAborted, explainReviewMove, gameFacts, type GameFacts } from '@chessreview/core'
import type { ReviewMeta, StoredReview } from './services'

// Facts per review and player, kept for the session: explaining every error is the slow part.
const cache = new Map<string, GameFacts | null>()

/** Clears the session cache (e.g. after deleting a review or clearing device data). */
export function clearFactsCache(): void {
  cache.clear()
}

/**
 * The player's side of every stored game they played, with their errors tagged by the tactic behind
 * them. Reads only the player's matching reviews one at a time so full review blobs don't pile up in
 * memory; yields to the page every 20 ms and reports progress.
 */
export async function factsFor(
  metas: readonly ReviewMeta[],
  player: string,
  loadReview: (id: string) => Promise<StoredReview | undefined>,
  onProgress: (done: number, total: number) => void = () => undefined,
  signal?: AbortSignal,
): Promise<GameFacts[]> {
  const mine = player.trim().toLowerCase()
  const matching = metas.filter(
    (m) => m.white.trim().toLowerCase() === mine || m.black.trim().toLowerCase() === mine,
  )
  const out: GameFacts[] = []
  let slice = performance.now()
  for (const [i, m] of matching.entries()) {
    if (signal?.aborted) throw new AnalysisAborted()
    const key = `${m.id}|${mine}`
    if (!cache.has(key)) {
      const s = await loadReview(m.id)
      if (signal?.aborted) throw new AnalysisAborted()
      if (s) {
        cache.set(
          key,
          gameFacts(s.id, s.review, player, s.createdAt, (moveIdx) => {
            const e = explainReviewMove(s.review, moveIdx)
            return e && e.perspective !== 'played' ? { kind: e.kind, perspective: e.perspective } : null
          }),
        )
      }
    }
    const facts = cache.get(key)
    if (facts) out.push(facts)
    if (performance.now() - slice > 20) {
      onProgress(i + 1, matching.length)
      await new Promise((r) => setTimeout(r, 0))
      slice = performance.now()
    }
  }
  return out
}

/** Words for a tactic tag, as a row label: what happened to the player. */
export function tacticName(kind: string, perspective: 'allowed' | 'missed' | 'played'): string {
  const allowed: Record<string, string> = {
    hanging: 'Left a piece hanging',
    fork: 'Allowed a fork',
    pin: 'Allowed a pin',
    skewer: 'Allowed a skewer',
    discoveredAttack: 'Allowed a discovered attack',
    trappedPiece: 'Let a piece get trapped',
    overloadedDefender: 'Left a defender overloaded',
    deflection: 'Allowed a deflection',
    decoy: 'Walked into a decoy',
    interference: 'Allowed interference',
    zwischenzug: 'Allowed an in-between move',
    opposition: 'Gave up the opposition',
    squareOfPawn: 'Stepped out of the pawn’s square',
    mate: 'Allowed a forced mate',
    backRankMate: 'Allowed a back-rank mate',
    material: 'Lost material',
  }
  const missed: Record<string, string> = {
    hanging: 'Missed a free piece',
    fork: 'Missed a fork',
    pin: 'Missed a pin',
    skewer: 'Missed a skewer',
    discoveredAttack: 'Missed a discovered attack',
    trappedPiece: 'Missed trapping a piece',
    overloadedDefender: 'Missed an overloaded defender',
    deflection: 'Missed a deflection',
    decoy: 'Missed a decoy',
    interference: 'Missed interference',
    zwischenzug: 'Missed an in-between move',
    opposition: 'Missed the opposition',
    squareOfPawn: 'Missed the square of the pawn',
    mate: 'Missed a forced mate',
    backRankMate: 'Missed a back-rank mate',
    material: 'Missed winning material',
    recapture: 'Missed a recapture',
  }
  const table = perspective === 'missed' ? missed : allowed
  return Object.hasOwn(table, kind)
    ? table[kind]!
    : `${perspective === 'missed' ? 'Missed' : 'Allowed'}: ${kind}`
}

/** A tactic on its own, as a heading for the puzzles that practise it. */
export function tacticTopic(kind: string): string {
  const topics: Record<string, string> = {
    hanging: 'Hanging pieces',
    fork: 'Forks',
    pin: 'Pins',
    skewer: 'Skewers',
    discoveredAttack: 'Discovered attacks',
    trappedPiece: 'Trapped pieces',
    overloadedDefender: 'Overloaded defenders',
    deflection: 'Deflections',
    decoy: 'Decoys',
    interference: 'Interference',
    zwischenzug: 'In-between moves',
    opposition: 'King opposition',
    squareOfPawn: 'Rule of the square',
    mate: 'Forced mates',
    backRankMate: 'Back-rank mates',
    material: 'Lost material',
    recapture: 'Recaptures',
  }
  if (Object.hasOwn(topics, kind)) return topics[kind]!
  // A kind with no entry yet still reads as words, not an identifier.
  const words = kind
    .replace(/([A-Z])/g, ' $1')
    .toLowerCase()
    .trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}
