import { GLYPH } from '@chessreview/core'
import { SAMPLE } from './sample'

const W = 640
const H = 240
const PAD = 14

/**
 * The home page's picture of what the product does: one real game's win-chance trace with its
 * brilliant moves called out. It is real analysis output (see scripts/make-sample-review.ts), not an
 * illustration, and opens the full bundled review at `#/sample`.
 */
export function SampleTrace() {
  const { series, marks } = SAMPLE
  const last = series.length - 1
  const y = (v: number) => PAD + (1 - v / 100) * (H - 2 * PAD)
  const line = series
    .map((v, i) => `${i ? 'L' : 'M'}${((i / last) * W).toFixed(1)},${y(v).toFixed(1)}`)
    .join('')

  return (
    <figure className="sample">
      <figcaption>
        <span>Sample · {SAMPLE.title}</span>
        <span>Win chance after every move</span>
      </figcaption>
      <a
        className="sample-plot"
        href="#/sample"
        aria-label={`Open this sample review: ${SAMPLE.title}. White's win chance across ${last} moves, with ${marks.length} brilliant moves marked.`}
      >
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
          <path d={`${line}L${W},${H}L0,${H}Z`} className="sample-fill" />
          <line x1="0" x2={W} y1={y(50)} y2={y(50)} className="sample-mid" />
          <path d={line} className="sample-line" />
        </svg>
        <span className="sample-axis top">
          <span aria-hidden="true">↑ </span>White ahead
        </span>
        <span className="sample-axis bottom">
          <span aria-hidden="true">↓ </span>Black ahead
        </span>
        {marks.map((m, i) => {
          const at = m.ply / last
          const crowded = i > 0 && m.ply - marks[i - 1]!.ply < 8
          const closeRight = !crowded && marks.slice(i + 1).some((n) => n.ply - m.ply < 16)
          const closeLeft = !crowded && i > 0 && m.ply - marks[i - 1]!.ply < 16
          const align = at > 0.7 || closeRight ? ' flag-left' : closeLeft ? ' flag-right' : ''
          return (
            <span
              key={m.ply}
              className={`flag${align}${crowded ? ' flag-high' : ''}`}
              style={{ left: `${at * 100}%`, top: `${(y(series[m.ply] ?? 50) / H) * 100}%` }}
            >
              <i className="flag-dot" />
              <span className="flag-text">
                {m.text} <b>{GLYPH[m.label]}</b>
              </span>
            </span>
          )
        })}
      </a>
      <div className="sample-foot">
        <p className="sample-caption">
          Win chance after every move. The yellow flags are Kasparov’s {marks.length} brilliant sacrifices.
        </p>
        <a className="sample-open" href="#/sample">
          Open this sample review
        </a>
      </div>
    </figure>
  )
}
