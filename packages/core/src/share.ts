import type { OpeningBook } from './book'
import { parseGame } from './pgn'
import { buildReview } from './review'
import { ANALYSIS_VERSION, MATE_CP, PV_PLIES } from './rules'
import { reviewKey } from './settings'
import type { EngineRecord, Review, ReviewSettings } from './types'
import { winPercent } from './winchance'

/**
 * Compact wire format for sharing a review in a URL fragment with no server.
 * Instead of serialising the full `Review` (~35 KB), we keep only the PGN, settings, compact engine
 * tuples and runner-up gaps, then reconstruct the exact `Review` through `buildReview`.
 */

export type ShareEvalTuple =
  | [cp: number, mate: number | null, pv: string]
  | [cp: number, mate: number | null, pv: string, best: string | null]

export interface SharePayload {
  /** Share payload format version. */
  v: 1
  /** `ANALYSIS_VERSION` that produced this review. */
  av: number
  /** Original PGN (preserved verbatim so `reviewKey(pgn, settings)` matches the sender's id). */
  p: string
  /** `[depth, nodes, hashMb, engine]`. */
  s: [number, number, number, string]
  /** Compact engine records, parallel to `game.fens`. */
  e: ShareEvalTuple[]
  /** Runner-up win-chance gaps keyed by 0-based move index (only present on contested best moves). */
  g?: Record<string, number>
}

export class ShareLinkError extends Error {
  override name = 'ShareLinkError'
}

const WIN_K = 0.00368208
const UCI = /^[a-h][1-8][a-h][1-8][qrbn]?$/

/** Inverse of `winPercent(cp)` so a stored `gap` reconstructs the exact runner-up score. */
function cpFromWinPercent(w: number): number {
  if (w <= 1e-9) return -MATE_CP
  if (w >= 100 - 1e-9) return MATE_CP
  return Math.log(w / (100 - w)) / WIN_K
}

/** Extracts the minimal payload needed to reconstruct `review` deterministically on another device. */
export function packSharePayload(pgn: string, review: Review): SharePayload {
  const e: ShareEvalTuple[] = review.evals.map((ev, i) => {
    const pv = review.lines[i] ?? []
    const pvStr = pv.slice(0, PV_PLIES).join(' ')
    const mv = review.moves[i]
    if (!mv) return [ev.cp, ev.mate, pvStr]
    const firstPv = pv[0] ?? ''
    return mv.bestUci !== firstPv ? [ev.cp, ev.mate, pvStr, mv.bestUci || null] : [ev.cp, ev.mate, pvStr]
  })

  const gaps: Record<string, number> = {}
  let hasGaps = false
  review.moves.forEach((m, i) => {
    if (m.gap !== null) {
      gaps[String(i)] = m.gap
      hasGaps = true
    }
  })

  const { depth, nodes, hashMb, engine } = review.settings
  const out: SharePayload = {
    v: 1,
    av: review.schemaVersion,
    p: pgn.trim(),
    s: [depth, nodes, hashMb, engine],
    e,
  }
  if (hasGaps) out.g = gaps
  return out
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)
const isStr = (v: unknown): v is string => typeof v === 'string'

/**
 * Validates an untrusted decoded share payload and reconstructs the full `Review` and its canonical
 * `id` using `buildReview`. Never runs the engine.
 */
export async function unpackSharePayload(
  raw: unknown,
  book: OpeningBook,
): Promise<{ id: string; pgn: string; review: Review }> {
  const fail = (why: string): never => {
    throw new ShareLinkError(`This share link can’t be opened: ${why}.`)
  }
  if (!isObj(raw)) return fail('the link data is malformed')
  if (raw.v !== 1) return fail('it comes from a newer version of chessreview')
  if (!isInt(raw.av)) return fail('its analysis version is missing')
  if (raw.av !== ANALYSIS_VERSION) {
    return fail(
      raw.av < ANALYSIS_VERSION
        ? `it was made with older analysis rules (version ${raw.av})`
        : `it comes from a newer version of chessreview (rules version ${raw.av})`,
    )
  }
  if (!isStr(raw.p) || !raw.p.trim()) return fail('its PGN is missing')
  let game
  try {
    game = parseGame(raw.p)
  } catch {
    return fail('its PGN can’t be read')
  }

  const s = raw.s
  if (
    !Array.isArray(s) ||
    s.length !== 4 ||
    !isInt(s[0]) ||
    s[0] <= 0 ||
    !isInt(s[1]) ||
    s[1] <= 0 ||
    !isInt(s[2]) ||
    s[2] <= 0 ||
    !isStr(s[3]) ||
    !s[3]
  ) {
    return fail('its analysis settings are malformed')
  }
  const settings: ReviewSettings = { depth: s[0], nodes: s[1], hashMb: s[2], engine: s[3] }

  const rawEvals = raw.e
  if (!Array.isArray(rawEvals) || rawEvals.length !== game.fens.length) {
    return fail('its evaluations do not match its PGN')
  }

  const gaps = new Map<number, number>()
  if (raw.g !== undefined) {
    if (!isObj(raw.g)) return fail('its runner-up scores are malformed')
    for (const [k, v] of Object.entries(raw.g)) {
      if (!/^\d+$/.test(k) || !isNum(v) || v < -100 || v > 100) {
        return fail('its runner-up scores are malformed')
      }
      const idx = Number(k)
      if (idx >= game.moves.length) return fail('its runner-up scores do not match its PGN')
      gaps.set(idx, v)
    }
  }

  const records: EngineRecord[] = rawEvals.map((entry, i) => {
    if (!Array.isArray(entry) || (entry.length !== 3 && entry.length !== 4)) {
      return fail(`evaluation ${i + 1} is malformed`)
    }
    const [cp, mate, pvStr, explicitBest] = entry as unknown[]
    if (!isNum(cp) || (mate !== null && !isInt(mate)) || !isStr(pvStr)) {
      return fail(`evaluation ${i + 1} is malformed`)
    }
    const pv = pvStr ? pvStr.split(' ') : []
    if (pv.length > PV_PLIES || !pv.every((m) => UCI.test(m))) {
      return fail(`evaluation ${i + 1} has an invalid engine line`)
    }
    let best: string | null
    if (entry.length === 4) {
      if (explicitBest !== null && (!isStr(explicitBest) || !UCI.test(explicitBest))) {
        return fail(`evaluation ${i + 1} has an invalid best move`)
      }
      best = explicitBest
    } else {
      best = pv[0] ?? null
    }

    let secondCp: number | null = null
    const gap = gaps.get(i)
    const mv = game.moves[i]
    if (gap !== undefined && mv) {
      const wWhite = winPercent(cp)
      const wBefore = mv.color === 'w' ? wWhite : 100 - wWhite
      const moverSecondCp = cpFromWinPercent(wBefore - gap)
      secondCp = mv.color === 'w' ? moverSecondCp : -moverSecondCp
    }
    return { cp, mate, best, secondCp, pv }
  })

  let review: Review
  try {
    review = buildReview(game, records, book, settings)
  } catch {
    return fail('its engine moves do not match its PGN')
  }
  const pgn = raw.p.trim()
  const id = await reviewKey(pgn, settings)
  return { id, pgn, review }
}
