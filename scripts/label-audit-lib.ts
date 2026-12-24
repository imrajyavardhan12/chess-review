// Pure measurement, stability comparison, suspect-pattern detection, and seeded sampling helpers
// for `scripts/label-audit.ts`. Zero I/O so every metric is unit-testable and fast in `pnpm check`.
import { Chess } from 'chess.js'
import {
  LABELS,
  PIECE_VALUE,
  explainReviewMove,
  legalUci,
  moveName,
  see,
  type Color,
  type Label,
  type MoveReview,
  type Review,
} from '../packages/core/src/index.ts'
import {
  AUDIT_RATING_BANDS,
  AUDIT_TIME_CONTROLS,
  extractGameId,
  mulberry32,
  ratingBandOf,
  timeControlBucketOf,
  type RatingBand,
  type TimeControlBucket,
} from './audit-corpus-lib.ts'

export interface ReviewEntry {
  pgn?: string
  review: Review
}

export interface MoveRef {
  r: Review
  m: MoveReview
  index: number
  band: RatingBand | null
  timeControl: TimeControlBucket | null
}

export interface RateStat {
  count: number
  denominator: number
  rate: number
}

export function pct(n: number, d: number): string {
  return d === 0 ? '–' : `${((100 * n) / d).toFixed(1)}%`
}

export function mean(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length
}

export function pearson(xs: readonly number[], ys: readonly number[]): number {
  if (xs.length < 2) return 0
  const mx = mean(xs)
  const my = mean(ys)
  let sxy = 0
  let sxx = 0
  let syy = 0
  for (let i = 0; i < xs.length; i++) {
    const dx = xs[i]! - mx
    const dy = ys[i]! - my
    sxy += dx * dy
    sxx += dx * dx
    syy += dy * dy
  }
  const denom = Math.sqrt(sxx * syy)
  return denom === 0 ? 0 : sxy / denom
}

export function eloOf(r: Review, color: Color): number {
  return Number(r.headers[color === 'w' ? 'WhiteElo' : 'BlackElo'])
}

export function fenBefore(r: Review, m: MoveReview): string {
  return r.fens[m.ply - 1]!
}

export function isRecaptureMove(r: Review, m: MoveReview): boolean {
  const prev = r.moves[m.ply - 2]
  return !!prev && prev.san.includes('x') && m.san.includes('x') && prev.uci.slice(2, 4) === m.uci.slice(2, 4)
}

/** Converts a UCI PV starting at `fen` into human-readable SAN moves (stopping if any move fails). */
export function pvToSan(fen: string, pv: readonly string[], maxPlies = 6): string[] {
  const board = new Chess(fen)
  const out: string[] = []
  for (const uci of pv.slice(0, maxPlies)) {
    try {
      const moved = board.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] })
      if (!moved) break
      out.push(moved.san)
    } catch {
      break
    }
  }
  return out
}

/** Non-king material balance from `color`'s perspective, in pawns. */
export function materialBalance(fen: string, color: Color): number {
  const board = new Chess(fen)
  let score = 0
  for (const row of board.board()) {
    for (const sq of row) {
      if (!sq || sq.type === 'k') continue
      const v = PIECE_VALUE[sq.type] ?? 0
      score += sq.color === color ? v : -v
    }
  }
  return score
}

/**
 * Computes material delta (mover POV, pawns) after playing `m.uci` and following up to `replyPlies`
 * of the engine's reply PV (`r.lines[m.ply]`), plus whether the opponent immediately captures on the
 * destination square on ply 1 of that reply PV.
 */
export function pvMaterialCheck(
  r: Review,
  m: MoveReview,
  replyPlies = 4,
): { opponentCapturesDest: boolean; materialDeltaAfterPv: number; replyPvSan: string[] } {
  const beforeFen = fenBefore(r, m)
  const afterFen = r.fens[m.ply]!
  const beforeMat = materialBalance(beforeFen, m.color)
  const replyPv = r.lines[m.ply] ?? []
  const dest = m.uci.slice(2, 4)

  const board = new Chess(afterFen)
  let opponentCapturesDest = false
  const replyPvSan: string[] = []

  for (let i = 0; i < Math.min(replyPlies, replyPv.length); i++) {
    const uci = replyPv[i]!
    try {
      const mv = board.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] })
      if (!mv) break
      if (i === 0 && mv.to === dest && mv.captured) opponentCapturesDest = true
      replyPvSan.push(mv.san)
    } catch {
      break
    }
  }

  const afterMat = materialBalance(board.fen(), m.color)
  return {
    opponentCapturesDest,
    materialDeltaAfterPv: afterMat - beforeMat,
    replyPvSan,
  }
}

export function flattenMoves(reviews: readonly Review[]): MoveRef[] {
  const out: MoveRef[] = []
  for (const r of reviews) {
    const tc = timeControlBucketOf(r.headers.TimeControl, r.headers.Event)?.bucket ?? null
    for (let i = 0; i < r.moves.length; i++) {
      const m = r.moves[i]!
      out.push({
        r,
        m,
        index: i,
        band: ratingBandOf(eloOf(r, m.color)),
        timeControl: tc,
      })
    }
  }
  return out
}

export type GreatKind =
  | 'only legal move'
  | 'recapture'
  | 'check escape'
  | 'mate in 1'
  | 'promotion'
  | 'winning capture'
  | 'other capture'
  | 'quiet / tactical'

/** Categorises a Great move structurally from the position before it. */
export function classifyGreatStructure(r: Review, m: MoveReview): GreatKind {
  const fen = fenBefore(r, m)
  if (legalUci(fen).length === 1) return 'only legal move'
  if (isRecaptureMove(r, m)) return 'recapture'
  if (new Chess(fen).inCheck()) return 'check escape'
  if (m.san.endsWith('#')) return 'mate in 1'
  if (m.uci.length === 5) return 'promotion'
  if (m.san.includes('x')) {
    return see(fen, m.uci) >= 2 ? 'winning capture' : 'other capture'
  }
  return 'quiet / tactical'
}

export interface SuspectSummary {
  totalMoves: number
  counts: Record<Label, number>
  greatAlreadyWon90: RateStat
  greatNearTop70: RateStat
  greatOnlyLegal: RateStat
  greatRecapture: RateStat
  greatCheckEscape: RateStat
  greatSingleNonLosing: RateStat
  greatMateInOne: RateStat
  greatPromotion: RateStat
  greatWinningCapture: RateStat
  greatKinds: Record<GreatKind, number>
  brilliantAlreadyWon90: RateStat
  brilliantAlreadyWinning80: RateStat
  brilliantRecapture: RateStat
  brilliantCapture: RateStat
  brilliantNonBest: RateStat
  brilliantDeadDraw: RateStat
  brilliantNoPvCapture: RateStat
  brilliantNoMaterialDropInPv: RateStat
  missTinyOpponentError: RateStat
  missBorderlineOpponentError: RateStat
  missGaveBackMore: RateStat
  missAlreadyWinning85: RateStat
  blunderAlreadyLost10: RateStat
  blunderAlreadyLost20: RateStat
  blunderClearlyLosing30: RateStat
  errorAlreadyLost10: RateStat
  slowMate: RateStat
  winningPenalty90: RateStat
}

const rateStat = (count: number, denominator: number): RateStat => ({
  count,
  denominator,
  rate: denominator === 0 ? 0 : count / denominator,
})

/** Evaluates all known-suspect label patterns over a corpus of reviews with explicit denominators. */
export function auditSuspectPatterns(reviews: readonly Review[]): SuspectSummary {
  const all = flattenMoves(reviews)
  const counts = Object.fromEntries(LABELS.map((l) => [l, 0])) as Record<Label, number>
  for (const { m } of all) counts[m.label]++

  const greats = all.filter(({ m }) => m.label === 'Great')
  const brilliants = all.filter(({ m }) => m.label === 'Brilliant')
  const misses = all.filter(({ m }) => m.label === 'Miss')
  const blunders = all.filter(({ m }) => m.label === 'Blunder')

  const greatKinds: Record<GreatKind, number> = {
    'only legal move': 0,
    recapture: 0,
    'check escape': 0,
    'mate in 1': 0,
    promotion: 0,
    'winning capture': 0,
    'other capture': 0,
    'quiet / tactical': 0,
  }
  let greatAlreadyWon90 = 0
  let greatNearTop70 = 0
  let greatSingleNonLosing = 0
  for (const { r, m } of greats) {
    greatKinds[classifyGreatStructure(r, m)]++
    if (m.winBefore > 90) greatAlreadyWon90++
    if (m.winBefore >= 70 && m.winBefore <= 75) greatNearTop70++
    if (m.gap !== null && m.winBefore - m.gap < 25) greatSingleNonLosing++
  }

  let brilliantAlreadyWon90 = 0
  let brilliantAlreadyWinning80 = 0
  let brilliantRecapture = 0
  let brilliantCapture = 0
  let brilliantNonBest = 0
  let brilliantDeadDraw = 0
  let brilliantNoPvCapture = 0
  let brilliantNoMaterialDropInPv = 0
  for (const { r, m } of brilliants) {
    if (m.winBefore > 90) brilliantAlreadyWon90++
    if (m.winBefore >= 80 && m.winBefore < 90) brilliantAlreadyWinning80++
    if (isRecaptureMove(r, m)) brilliantRecapture++
    if (m.san.includes('x')) brilliantCapture++
    if (m.loss > 0) brilliantNonBest++
    if (m.winBefore >= 45 && m.winBefore <= 55 && m.winAfter >= 45 && m.winAfter <= 55) brilliantDeadDraw++
    const pv = pvMaterialCheck(r, m)
    if (!pv.opponentCapturesDest) brilliantNoPvCapture++
    if (pv.materialDeltaAfterPv >= 0) brilliantNoMaterialDropInPv++
  }

  let missTinyOpponentError = 0
  let missBorderlineOpponentError = 0
  let missGaveBackMore = 0
  let missAlreadyWinning85 = 0
  for (const { r, m } of misses) {
    const prevLoss = r.moves[m.ply - 2]?.loss ?? 0
    if (prevLoss < 10) missTinyOpponentError++
    if (prevLoss >= 10 && prevLoss < 15) missBorderlineOpponentError++
    if (m.loss > prevLoss) missGaveBackMore++
    if (m.winBefore >= 85) missAlreadyWinning85++
  }

  const blunderAlreadyLost10 = blunders.filter(({ m }) => m.winBefore < 10).length
  const blunderAlreadyLost20 = blunders.filter(({ m }) => m.winBefore < 20).length
  const blunderClearlyLosing30 = blunders.filter(({ m }) => m.winBefore >= 20 && m.winBefore < 30).length

  const alreadyLost10Pool = all.filter(({ m }) => m.winBefore < 10)
  const errorAlreadyLost10 = alreadyLost10Pool.filter(({ m }) =>
    ['Inaccuracy', 'Mistake', 'Blunder', 'Miss'].includes(m.label),
  ).length

  const slowMatePool = all.filter(({ m }) => m.winBefore > 99 && m.winAfter > 97)
  const slowMate = slowMatePool.filter(({ m }) =>
    ['Inaccuracy', 'Mistake', 'Blunder', 'Miss'].includes(m.label),
  ).length

  const winningPool90 = all.filter(({ m }) => m.winBefore > 90 && m.winAfter > 85)
  const winningPenalty90 = winningPool90.filter(({ m }) =>
    ['Inaccuracy', 'Mistake', 'Blunder', 'Miss'].includes(m.label),
  ).length

  return {
    totalMoves: all.length,
    counts,
    greatAlreadyWon90: rateStat(greatAlreadyWon90, greats.length),
    greatNearTop70: rateStat(greatNearTop70, greats.length),
    greatOnlyLegal: rateStat(greatKinds['only legal move'], greats.length),
    greatRecapture: rateStat(greatKinds.recapture, greats.length),
    greatCheckEscape: rateStat(greatKinds['check escape'], greats.length),
    greatSingleNonLosing: rateStat(greatSingleNonLosing, greats.length),
    greatMateInOne: rateStat(greatKinds['mate in 1'], greats.length),
    greatPromotion: rateStat(greatKinds.promotion, greats.length),
    greatWinningCapture: rateStat(greatKinds['winning capture'], greats.length),
    greatKinds,
    brilliantAlreadyWon90: rateStat(brilliantAlreadyWon90, brilliants.length),
    brilliantAlreadyWinning80: rateStat(brilliantAlreadyWinning80, brilliants.length),
    brilliantRecapture: rateStat(brilliantRecapture, brilliants.length),
    brilliantCapture: rateStat(brilliantCapture, brilliants.length),
    brilliantNonBest: rateStat(brilliantNonBest, brilliants.length),
    brilliantDeadDraw: rateStat(brilliantDeadDraw, brilliants.length),
    brilliantNoPvCapture: rateStat(brilliantNoPvCapture, brilliants.length),
    brilliantNoMaterialDropInPv: rateStat(brilliantNoMaterialDropInPv, brilliants.length),
    missTinyOpponentError: rateStat(missTinyOpponentError, misses.length),
    missBorderlineOpponentError: rateStat(missBorderlineOpponentError, misses.length),
    missGaveBackMore: rateStat(missGaveBackMore, misses.length),
    missAlreadyWinning85: rateStat(missAlreadyWinning85, misses.length),
    blunderAlreadyLost10: rateStat(blunderAlreadyLost10, blunders.length),
    blunderAlreadyLost20: rateStat(blunderAlreadyLost20, blunders.length),
    blunderClearlyLosing30: rateStat(blunderClearlyLosing30, blunders.length),
    errorAlreadyLost10: rateStat(errorAlreadyLost10, alreadyLost10Pool.length),
    slowMate: rateStat(slowMate, slowMatePool.length),
    winningPenalty90: rateStat(winningPenalty90, winningPool90.length),
  }
}

export interface StabilityReport {
  matchedGames: number
  totalMoves: number
  agreedMoves: number
  agreementRate: number
  matrix: Record<Label, Record<Label, number>>
  perLabel: Record<
    Label,
    {
      total: number
      kept: number
      flipped: number
      keepRate: number
      topFlip: { label: Label; count: number } | null
    }
  >
  byBand: Record<RatingBand, RateStat>
  byTimeControl: Record<TimeControlBucket, RateStat>
}

function reviewMatchKey(entry: ReviewEntry): string {
  const id = extractGameId(entry.review.headers.Site)
  if (id) return `site:${id}`
  if (entry.review.headers.Site) return `site:${entry.review.headers.Site}`
  if (entry.pgn) return `pgn:${entry.pgn.trim()}`
  return `moves:${entry.review.moves.map((m) => m.uci).join(',')}`
}

/** Compares base reviews against deeper or stronger reference reviews ply-by-ply. */
export function compareReviews(
  baseEntries: readonly ReviewEntry[],
  refEntries: readonly ReviewEntry[],
): StabilityReport {
  const refByKey = new Map<string, Review>()
  for (const e of refEntries) refByKey.set(reviewMatchKey(e), e.review)

  const matrix = Object.fromEntries(
    LABELS.map((l) => [l, Object.fromEntries(LABELS.map((c) => [c, 0]))]),
  ) as Record<Label, Record<Label, number>>

  const bandAgreed = Object.fromEntries(AUDIT_RATING_BANDS.map((b) => [b, 0])) as Record<RatingBand, number>
  const bandTotal = Object.fromEntries(AUDIT_RATING_BANDS.map((b) => [b, 0])) as Record<RatingBand, number>
  const tcAgreed = Object.fromEntries(AUDIT_TIME_CONTROLS.map((t) => [t, 0])) as Record<
    TimeControlBucket,
    number
  >
  const tcTotal = Object.fromEntries(AUDIT_TIME_CONTROLS.map((t) => [t, 0])) as Record<
    TimeControlBucket,
    number
  >

  let matchedGames = 0
  let totalMoves = 0
  let agreedMoves = 0

  for (const baseEntry of baseEntries) {
    const ref = refByKey.get(reviewMatchKey(baseEntry))
    if (!ref) continue
    const base = baseEntry.review
    if (base.moves.length !== ref.moves.length) continue
    matchedGames++
    const tc = timeControlBucketOf(base.headers.TimeControl, base.headers.Event)?.bucket ?? null

    for (let i = 0; i < base.moves.length; i++) {
      const bm = base.moves[i]!
      const rm = ref.moves[i]!
      matrix[bm.label][rm.label]++
      totalMoves++
      const same = bm.label === rm.label
      if (same) agreedMoves++
      const band = ratingBandOf(eloOf(base, bm.color))
      if (band) {
        bandTotal[band]++
        if (same) bandAgreed[band]++
      }
      if (tc) {
        tcTotal[tc]++
        if (same) tcAgreed[tc]++
      }
    }
  }

  const perLabel = {} as StabilityReport['perLabel']
  for (const l of LABELS) {
    const row = matrix[l]
    const total = LABELS.reduce((s, c) => s + row[c], 0)
    const kept = row[l]
    const flipped = total - kept
    let topFlip: { label: Label; count: number } | null = null
    for (const c of LABELS) {
      if (c === l) continue
      if (row[c] > 0 && (!topFlip || row[c] > topFlip.count)) topFlip = { label: c, count: row[c] }
    }
    perLabel[l] = { total, kept, flipped, keepRate: total === 0 ? 0 : kept / total, topFlip }
  }

  const byBand = Object.fromEntries(
    AUDIT_RATING_BANDS.map((b) => [b, rateStat(bandAgreed[b], bandTotal[b])]),
  ) as Record<RatingBand, RateStat>
  const byTimeControl = Object.fromEntries(
    AUDIT_TIME_CONTROLS.map((t) => [t, rateStat(tcAgreed[t], tcTotal[t])]),
  ) as Record<TimeControlBucket, RateStat>

  return {
    matchedGames,
    totalMoves,
    agreedMoves,
    agreementRate: totalMoves === 0 ? 0 : agreedMoves / totalMoves,
    matrix,
    perLabel,
    byBand,
    byTimeControl,
  }
}

export interface AuditSampleItem {
  gameId: string
  site: string
  ply: number
  move: string
  label: Label
  band: RatingBand | null
  timeControl: TimeControlBucket | null
  fen: string
  san: string
  uci: string
  bestSan: string
  bestUci: string
  winBefore: number
  winAfter: number
  loss: number
  gap: number | null
  seeVal: number
  prevSan: string | null
  prevLoss: number | null
  prevLabel: Label | null
  isRecapture: boolean
  isCapture: boolean
  inCheck: boolean
  legalCount: number
  greatKind: GreatKind | null
  opponentCapturesDestInPv: boolean
  materialDeltaAfterPv: number
  bestPvSan: string[]
  playedReplyPvSan: string[]
  explanation: string | null
}

/**
 * Deterministically samples up to `count` moves of `label`, balanced across the 5 rating bands
 * (redistributing shortfall round-robin when a band has fewer moves than its share).
 */
export function sampleMovesForAudit(
  reviews: readonly Review[],
  label: Label,
  count: number,
  seed: number,
): AuditSampleItem[] {
  const rand = mulberry32(seed)
  const candidates = flattenMoves(reviews).filter(({ m }) => m.label === label)
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[candidates[i], candidates[j]] = [candidates[j]!, candidates[i]!]
  }

  const perBand = Math.floor(count / AUDIT_RATING_BANDS.length)
  const pools = new Map<string, MoveRef[]>()
  const keys: string[] = [...AUDIT_RATING_BANDS, 'other']
  for (const k of keys) pools.set(k, [])
  for (const c of candidates) {
    pools.get(c.band ?? 'other')!.push(c)
  }

  const quotas = new Map<string, number>()
  for (const b of AUDIT_RATING_BANDS) quotas.set(b, Math.min(perBand, pools.get(b)!.length))
  quotas.set('other', 0)

  let total = [...quotas.values()].reduce((a, b) => a + b, 0)
  let progressed = true
  while (total < count && progressed) {
    progressed = false
    for (const k of keys) {
      if (total >= count) break
      const q = quotas.get(k)!
      if (q < pools.get(k)!.length) {
        quotas.set(k, q + 1)
        total++
        progressed = true
      }
    }
  }

  const picked: MoveRef[] = []
  for (const k of keys) picked.push(...pools.get(k)!.slice(0, quotas.get(k)!))

  return picked.map(({ r, m, index, band, timeControl }) => {
    const fen = fenBefore(r, m)
    const prev = r.moves[index - 1]
    const pv = pvMaterialCheck(r, m)
    const exp = explainReviewMove(r, index)
    return {
      gameId: extractGameId(r.headers.Site) ?? `game-${index}`,
      site: r.headers.Site ?? '',
      ply: m.ply,
      move: moveName(m),
      label: m.label,
      band,
      timeControl,
      fen,
      san: m.san,
      uci: m.uci,
      bestSan: m.bestSan,
      bestUci: m.bestUci,
      winBefore: Number(m.winBefore.toFixed(1)),
      winAfter: Number(m.winAfter.toFixed(1)),
      loss: Number(m.loss.toFixed(1)),
      gap: m.gap === null ? null : Number(m.gap.toFixed(1)),
      seeVal: see(fen, m.uci),
      prevSan: prev?.san ?? null,
      prevLoss: prev ? Number(prev.loss.toFixed(1)) : null,
      prevLabel: prev?.label ?? null,
      isRecapture: isRecaptureMove(r, m),
      isCapture: m.san.includes('x'),
      inCheck: new Chess(fen).inCheck(),
      legalCount: legalUci(fen).length,
      greatKind: m.label === 'Great' ? classifyGreatStructure(r, m) : null,
      opponentCapturesDestInPv: pv.opponentCapturesDest,
      materialDeltaAfterPv: pv.materialDeltaAfterPv,
      bestPvSan: pvToSan(fen, r.lines[index] ?? [], 6),
      playedReplyPvSan: pv.replyPvSan,
      explanation: exp?.text ?? null,
    }
  })
}
