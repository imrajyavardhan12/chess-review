import { describe, expect, it } from 'vitest'
import {
  AUDIT_RATING_BANDS,
  AUDIT_TIME_CONTROLS,
  StratifiedSelector,
  extractGameId,
  ratingBandOf,
  sanitizePgn,
  selectStratifiedSubset,
  timeControlBucketOf,
  type RawPgnRecord,
} from '../audit-corpus-lib.ts'

function makeRecord(opts: {
  id: string
  whiteElo: number
  blackElo: number
  tc: string
  event?: string
  result?: string
  moves?: number
}): RawPgnRecord {
  const n = opts.moves ?? 16
  const moveParts: string[] = []
  for (let i = 1; i <= n; i++) moveParts.push(`${i}. e4 { [%eval 0.1] [%clk 0:05:00] } e5 { [%clk 0:05:00] }`)
  return {
    headers: {
      Event: opts.event ?? 'Rated Blitz game',
      Site: `https://lichess.org/${opts.id}`,
      Date: '2025.01.01',
      White: 'alice',
      Black: 'bob',
      Result: opts.result ?? '1-0',
      WhiteElo: String(opts.whiteElo),
      BlackElo: String(opts.blackElo),
      TimeControl: opts.tc,
    },
    moveText: `${moveParts.join(' ')} ${opts.result ?? '1-0'}`,
  }
}

describe('audit-corpus-lib', () => {
  it('maps ratings into the five bands', () => {
    expect(ratingBandOf(800)).toBe('<1200')
    expect(ratingBandOf(1199)).toBe('<1200')
    expect(ratingBandOf(1200)).toBe('1200–1599')
    expect(ratingBandOf(1599)).toBe('1200–1599')
    expect(ratingBandOf(1600)).toBe('1600–1999')
    expect(ratingBandOf(2000)).toBe('2000–2399')
    expect(ratingBandOf(2400)).toBe('2400+')
    expect(ratingBandOf(Number.NaN)).toBeNull()
  })

  it('maps time controls and correspondence events to the four buckets', () => {
    expect(timeControlBucketOf('60+0')?.bucket).toBe('bullet')
    expect(timeControlBucketOf('180+2')?.bucket).toBe('blitz')
    expect(timeControlBucketOf('600+0')?.bucket).toBe('rapid')
    expect(timeControlBucketOf('1800+0')?.bucket).toBe('classical/daily')
    expect(timeControlBucketOf('-', 'Rated Correspondence game')).toEqual({
      bucket: 'classical/daily',
      timeClass: 'daily',
    })
    expect(timeControlBucketOf('-', 'Rated Blitz game')).toBeNull()
  })

  it('extracts 8-char Lichess ids and sanitises player names and server evals while keeping clocks', () => {
    expect(extractGameId('https://lichess.org/AbCd1234')).toBe('AbCd1234')
    expect(extractGameId('https://chess.com/game/123')).toBeNull()
    const pgn = sanitizePgn(
      {
        Event: 'Rated Blitz game',
        Site: 'https://lichess.org/AbCd1234',
        White: 'secret_user',
        Black: 'other_user',
        Result: '1-0',
      },
      '1. e4 { [%eval 0.23] [%clk 0:03:00] } e5?! { [%eval 0.45] } 1-0',
    )
    expect(pgn).toContain('[White "White"]')
    expect(pgn).toContain('[Black "Black"]')
    expect(pgn).not.toContain('secret_user')
    expect(pgn).not.toContain('[%eval')
    expect(pgn).toContain('[%clk 0:03:00]')
    expect(pgn).not.toContain('?!')
  })

  it('redistributes rare-cell shortfalls within each rating band deterministically', () => {
    const sel1 = new StratifiedSelector({ seed: 42, capacity: 20, minMoves: 15 })
    const sel2 = new StratifiedSelector({ seed: 42, capacity: 20, minMoves: 15 })
    const elos = [1000, 1400, 1800, 2200, 2500]
    const tcs = ['60+0', '180+0', '600+0', '1800+0']

    let seq = 0
    for (const elo of elos) {
      for (const tc of tcs) {
        // Make 2400+ classical rare (only 1 game instead of 2) so shortfall must redistribute within 2400+.
        const n = elo === 2500 && tc === '1800+0' ? 1 : 6
        for (let i = 0; i < n; i++) {
          const id = `g${String(++seq).padStart(7, '0')}`
          const rec = makeRecord({ id, whiteElo: elo, blackElo: elo + 20, tc })
          sel1.consider(rec)
          sel2.consider(rec)
        }
      }
    }
    // Cross-band games, unrated games, and short games must be ignored.
    expect(sel1.consider(makeRecord({ id: 'skip0001', whiteElo: 1100, blackElo: 1300, tc: '180+0' }))).toBe(
      false,
    )
    expect(
      sel1.consider(makeRecord({ id: 'skip0002', whiteElo: 1500, blackElo: 1500, tc: '180+0', moves: 10 })),
    ).toBe(false)
    expect(
      sel1.consider(
        makeRecord({
          id: 'skip0003',
          whiteElo: 1500,
          blackElo: 1500,
          tc: '180+0',
          event: 'Casual Blitz game',
        }),
      ),
    ).toBe(false)

    const out1 = sel1.finalize(8)
    const out2 = sel2.finalize(8)
    expect(out1.map((g) => g.id)).toEqual(out2.map((g) => g.id))
    expect(out1).toHaveLength(40)
    for (const band of AUDIT_RATING_BANDS) {
      expect(out1.filter((g) => g.band === band)).toHaveLength(8)
    }
    // 2400+ kept the 1 classical game and made up the 1 shortfall from another time control in 2400+.
    expect(out1.filter((g) => g.band === '2400+' && g.timeControl === 'classical/daily')).toHaveLength(1)

    const sub = selectStratifiedSubset(out1, 4, 99)
    expect(sub).toHaveLength(20)
    for (const band of AUDIT_RATING_BANDS) {
      expect(sub.filter((g) => g.band === band)).toHaveLength(4)
    }
    expect(AUDIT_TIME_CONTROLS).toHaveLength(4)
  })
})
