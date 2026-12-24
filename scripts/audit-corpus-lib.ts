// Pure selection, stratification, and PGN-sanitisation helpers for building the round-2 label-audit
// corpus deterministically from a CC0 Lichess monthly standard database.
import { timeClass, type TimeClass } from '../packages/core/src/insights.ts'

export const AUDIT_RATING_BANDS = ['<1200', '1200–1599', '1600–1999', '2000–2399', '2400+'] as const
export type RatingBand = (typeof AUDIT_RATING_BANDS)[number]

export const AUDIT_TIME_CONTROLS = ['bullet', 'blitz', 'rapid', 'classical/daily'] as const
export type TimeControlBucket = (typeof AUDIT_TIME_CONTROLS)[number]

export interface RawPgnRecord {
  headers: Record<string, string>
  moveText: string
}

export interface SelectedGame {
  id: string
  site: string
  band: RatingBand
  timeControl: TimeControlBucket
  timeClass: TimeClass
  whiteElo: number
  blackElo: number
  result: string
  pgn: string
}

/** Maps a numeric Elo rating to one of the five audit bands. */
export function ratingBandOf(elo: number): RatingBand | null {
  if (!Number.isFinite(elo) || elo <= 0) return null
  if (elo < 1200) return '<1200'
  if (elo < 1600) return '1200–1599'
  if (elo < 2000) return '1600–1999'
  if (elo < 2400) return '2000–2399'
  return '2400+'
}

/**
 * Maps a game's `TimeControl` and `Event` headers to one of the four audit time-control buckets,
 * reusing `packages/core`'s `timeClass` rule and treating Lichess Correspondence games as daily.
 */
export function timeControlBucketOf(
  tc: string | undefined,
  event?: string,
): { bucket: TimeControlBucket; timeClass: TimeClass } | null {
  if (event && /\bcorrespondence\b/i.test(event)) {
    return { bucket: 'classical/daily', timeClass: 'daily' }
  }
  const cls = timeClass(tc)
  if (cls === 'bullet' || cls === 'blitz' || cls === 'rapid') return { bucket: cls, timeClass: cls }
  if (cls === 'classical' || cls === 'daily') return { bucket: 'classical/daily', timeClass: cls }
  return null
}

/** Extracts the 8-character Lichess game id from a `Site` header like `https://lichess.org/abcd1234`. */
export function extractGameId(site: string | undefined): string | null {
  if (!site) return null
  const m = /lichess\.org\/([A-Za-z0-9]{8})\b/.exec(site)
  return m ? m[1]! : null
}

/** Fast deterministic 32-bit PRNG (Mulberry32) for reproducible reservoir sampling. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const KEPT_HEADERS = [
  'Event',
  'Site',
  'Date',
  'UTCDate',
  'White',
  'Black',
  'Result',
  'WhiteElo',
  'BlackElo',
  'ECO',
  'Opening',
  'TimeControl',
  'Termination',
] as const

/**
 * Strips Lichess server `[%eval ...]` annotations (keeping `[%clk ...]`), removes NAGs and empty
 * comments, and anonymises player names to `"White"` and `"Black"`, matching `data/corpus/README.md`.
 */
export function sanitizePgn(headers: Record<string, string>, moveText: string): string {
  const outHeaders: string[] = []
  for (const key of KEPT_HEADERS) {
    let val = headers[key]
    if (key === 'White') val = 'White'
    else if (key === 'Black') val = 'Black'
    if (val !== undefined && val !== '') outHeaders.push(`[${key} "${val}"]`)
  }
  const cleanedMoves = moveText
    .replace(/\[%eval\s+[^\]]*\]/g, '')
    .replace(/\{\s*\}/g, '')
    .replace(/[?!]+(?=\s|$)/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return `${outHeaders.join('\n')}\n\n${cleanedMoves}`
}

/** Cheap pre-filter for move count before full chess.js parsing (checks fullmove number `>= minMoves`). */
export function hasAtLeastFullMoves(moveText: string, minMoves: number): boolean {
  return moveText.includes(` ${minMoves}. `)
}

/**
 * Reservoir-samples up to `capacity` eligible games per `(ratingBand, timeControl)` cell, then
 * allocates `perBand` games per rating band: up to `perBand / 4` per time control, redistributing
 * any shortfall in rare cells (such as `2400+ classical/daily`) evenly across surplus time controls
 * in the same rating band so every rating band reaches `perBand` games.
 */
export class StratifiedSelector {
  private readonly reservoirs = new Map<string, SelectedGame[]>()
  private readonly seenPerCell = new Map<string, number>()
  private readonly rand: () => number
  private readonly capacity: number
  private readonly minMoves: number

  constructor(options: { seed: number; capacity?: number; minMoves?: number }) {
    this.rand = mulberry32(options.seed)
    this.capacity = options.capacity ?? 200
    this.minMoves = options.minMoves ?? 15
  }

  /** Considers one raw PGN record from a Lichess monthly archive. Returns true if eligible. */
  consider(rec: RawPgnRecord): boolean {
    const ev = rec.headers.Event ?? ''
    if (!ev.startsWith('Rated ')) return false
    const result = rec.headers.Result ?? ''
    if (result !== '1-0' && result !== '0-1' && result !== '1/2-1/2') return false
    const id = extractGameId(rec.headers.Site)
    if (!id) return false
    const whiteElo = Number(rec.headers.WhiteElo)
    const blackElo = Number(rec.headers.BlackElo)
    const whiteBand = ratingBandOf(whiteElo)
    const blackBand = ratingBandOf(blackElo)
    if (!whiteBand || whiteBand !== blackBand) return false
    const tc = timeControlBucketOf(rec.headers.TimeControl, ev)
    if (!tc) return false
    if (!hasAtLeastFullMoves(rec.moveText, this.minMoves)) return false

    const key = `${whiteBand}|${tc.bucket}`
    const seen = (this.seenPerCell.get(key) ?? 0) + 1
    this.seenPerCell.set(key, seen)
    const bucket = this.reservoirs.get(key) ?? []
    if (!this.reservoirs.has(key)) this.reservoirs.set(key, bucket)

    const makeItem = (): SelectedGame => ({
      id,
      site: rec.headers.Site!,
      band: whiteBand,
      timeControl: tc.bucket,
      timeClass: tc.timeClass,
      whiteElo,
      blackElo,
      result,
      pgn: sanitizePgn(rec.headers, rec.moveText),
    })

    if (bucket.length < this.capacity) {
      bucket.push(makeItem())
    } else {
      const idx = Math.floor(this.rand() * seen)
      if (idx < this.capacity) bucket[idx] = makeItem()
    }
    return true
  }

  /** Number of eligible games observed in each `(band|timeControl)` cell. */
  observedCounts(): Record<string, number> {
    const out: Record<string, number> = {}
    for (const band of AUDIT_RATING_BANDS) {
      for (const tc of AUDIT_TIME_CONTROLS) {
        const key = `${band}|${tc}`
        out[key] = this.seenPerCell.get(key) ?? 0
      }
    }
    return out
  }

  /**
   * Finalises the balanced selection across rating bands and time controls, filtering through an
   * optional `isValid` check (e.g. `parseGame`) before accepting a candidate.
   */
  finalize(perBand: number, isValid: (g: SelectedGame) => boolean = () => true): SelectedGame[] {
    const targetPerCell = Math.floor(perBand / AUDIT_TIME_CONTROLS.length)
    const selected: SelectedGame[] = []

    for (const band of AUDIT_RATING_BANDS) {
      const pools = new Map<TimeControlBucket, SelectedGame[]>()
      const quotas = new Map<TimeControlBucket, number>()
      for (const tc of AUDIT_TIME_CONTROLS) {
        const valid = (this.reservoirs.get(`${band}|${tc}`) ?? [])
          .filter(isValid)
          .sort((a, b) => a.id.localeCompare(b.id))
        pools.set(tc, valid)
        quotas.set(tc, Math.min(targetPerCell, valid.length))
      }

      // Redistribute any shortfall within this rating band round-robin across time controls with surplus.
      let total = [...quotas.values()].reduce((a, b) => a + b, 0)
      let progressed = true
      while (total < perBand && progressed) {
        progressed = false
        for (const tc of AUDIT_TIME_CONTROLS) {
          if (total >= perBand) break
          const q = quotas.get(tc)!
          if (q < pools.get(tc)!.length) {
            quotas.set(tc, q + 1)
            total++
            progressed = true
          }
        }
      }

      for (const tc of AUDIT_TIME_CONTROLS) {
        selected.push(...pools.get(tc)!.slice(0, quotas.get(tc)!))
      }
    }

    return selected
  }
}

/**
 * Picks a deterministic stratified subset (e.g. 100 games = 20 per rating band, balanced across
 * time controls) from the finalized corpus, using the same round-robin shortfall redistribution.
 */
export function selectStratifiedSubset(
  games: readonly SelectedGame[],
  perBand: number,
  seed: number,
): SelectedGame[] {
  const rand = mulberry32(seed)
  const shuffled = [...games]
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!]
  }

  const targetPerCell = Math.floor(perBand / AUDIT_TIME_CONTROLS.length)
  const chosen: SelectedGame[] = []
  for (const band of AUDIT_RATING_BANDS) {
    const byTc = new Map<TimeControlBucket, SelectedGame[]>()
    const quotas = new Map<TimeControlBucket, number>()
    for (const tc of AUDIT_TIME_CONTROLS) {
      const pool = shuffled.filter((g) => g.band === band && g.timeControl === tc)
      byTc.set(tc, pool)
      quotas.set(tc, Math.min(targetPerCell, pool.length))
    }
    let total = [...quotas.values()].reduce((a, b) => a + b, 0)
    let progressed = true
    while (total < perBand && progressed) {
      progressed = false
      for (const tc of AUDIT_TIME_CONTROLS) {
        if (total >= perBand) break
        const q = quotas.get(tc)!
        if (q < byTc.get(tc)!.length) {
          quotas.set(tc, q + 1)
          total++
          progressed = true
        }
      }
    }
    for (const tc of AUDIT_TIME_CONTROLS) {
      chosen.push(
        ...byTc
          .get(tc)!
          .slice(0, quotas.get(tc)!)
          .sort((a, b) => a.id.localeCompare(b.id)),
      )
    }
  }
  return chosen
}
