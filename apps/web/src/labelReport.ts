import { ANALYSIS_VERSION, type Label, type Review } from '@chessreview/core'
import { version as APP_VERSION } from '../package.json'

export const LABEL_REPORT_BASE = 'https://github.com/imrajyavardhan12/chess-review/issues/new'
export const LABEL_REPORT_TEMPLATE = 'label_report.yml'

export interface LabelReportFields {
  label: Label
  san: string
  bestSan: string
  fenBefore: string
  appVersion?: string
  analysisVersion?: number
}

/**
 * Builds a prefilled GitHub issue-form URL for reporting a move label.
 * Privacy invariant: includes ONLY label, SAN, best SAN, FEN before the move, and app/analysis
 * versions — never PGN, player names, headers, ratings, dates, site URLs, review ids, or clocks.
 */
export function buildLabelReportUrl({
  label,
  san,
  bestSan,
  fenBefore,
  appVersion = APP_VERSION,
  analysisVersion = ANALYSIS_VERSION,
}: LabelReportFields): string {
  const params = new URLSearchParams()
  params.set('template', LABEL_REPORT_TEMPLATE)
  params.set('label', label)
  params.set('move', san)
  if (bestSan) params.set('best', bestSan)
  params.set('fen', fenBefore)
  params.set('versions', `app ${appVersion}, analysis v${analysisVersion}`)
  return `${LABEL_REPORT_BASE}?${params.toString()}`
}

/** Builds a label-report URL for the move at 1-based `ply` in a `Review`, or null if out of range. */
export function labelReportUrl(review: Review, ply: number): string | null {
  if (ply < 1 || ply > review.moves.length) return null
  const move = review.moves[ply - 1]
  const fenBefore = review.fens[ply - 1]
  if (!move || !fenBefore) return null
  return buildLabelReportUrl({
    label: move.label,
    san: move.san,
    bestSan: move.bestSan,
    fenBefore,
    analysisVersion: review.schemaVersion,
  })
}
