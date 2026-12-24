import { describe, expect, it } from 'vitest'
import {
  ANALYSIS_VERSION,
  buildReview,
  emptyBook,
  parseGame,
  settingsFor,
  type EngineRecord,
  type Label,
  type Review,
} from '../../packages/core/src/index.ts'
import {
  auditSuspectPatterns,
  classifyGreatStructure,
  compareReviews,
  sampleMovesForAudit,
} from '../label-audit-lib.ts'

function makeReview(opts: {
  site: string
  pgn: string
  whiteElo: number
  blackElo: number
  tc: string
  records: EngineRecord[]
}): Review {
  const fullPgn = [
    `[Event "Rated Blitz game"]`,
    `[Site "${opts.site}"]`,
    `[White "White"]`,
    `[Black "Black"]`,
    `[Result "1-0"]`,
    `[WhiteElo "${opts.whiteElo}"]`,
    `[BlackElo "${opts.blackElo}"]`,
    `[TimeControl "${opts.tc}"]`,
    '',
    opts.pgn,
  ].join('\n')
  const game = parseGame(fullPgn)
  return buildReview(game, opts.records, emptyBook, settingsFor('standard', 'stockfish-19-lite-single'))
}

function rec(
  cp: number,
  best: string | null,
  secondCp: number | null = null,
  pv: string[] = best ? [best] : [],
): EngineRecord {
  return { cp, mate: null, best, secondCp, pv }
}

describe('label-audit-lib', () => {
  it('computes exact agreement matrix and per-label flip rates between two review runs', () => {
    const pgn = '1. e4 e5 2. Nf3 Nc6 1-0'
    const base = makeReview({
      site: 'https://lichess.org/aaaa1111',
      pgn,
      whiteElo: 1500,
      blackElo: 1500,
      tc: '180+0',
      records: [
        rec(20, 'e2e4', -400), // Great (gap > 20, winBefore ~52%)
        rec(20, 'e7e5'), // Best
        rec(20, 'g1f3'), // Best
        rec(20, 'b8c6'), // Best
        rec(20, null),
      ],
    })
    const deeper = makeReview({
      site: 'https://lichess.org/aaaa1111',
      pgn,
      whiteElo: 1500,
      blackElo: 1500,
      tc: '180+0',
      records: [
        rec(20, 'e2e4', 10), // Flips Great -> Best at deeper search
        rec(20, 'e7e5'), // Best
        rec(20, 'd2d4'), // Flips Best -> Inaccuracy/Mistake/Excellent depending on next cp
        rec(-250, 'b8c6'), // Makes ply 3 a Blunder (white went from +20 to -250)
        rec(-250, null),
      ],
    })
    expect(base.schemaVersion).toBe(ANALYSIS_VERSION)
    const report = compareReviews([{ review: base }], [{ review: deeper }])
    expect(report.matchedGames).toBe(1)
    expect(report.totalMoves).toBe(4)
    expect(report.agreedMoves).toBe(2)
    expect(report.matrix.Great.Best).toBe(1)
    expect(report.matrix.Best.Blunder).toBe(1)
    expect(report.perLabel.Great).toMatchObject({
      total: 1,
      kept: 0,
      flipped: 1,
      topFlip: { label: 'Best', count: 1 },
    })
    expect(report.byBand['1200–1599']).toEqual({ count: 2, denominator: 4, rate: 0.5 })
    expect(report.byTimeControl.blitz).toEqual({ count: 2, denominator: 4, rate: 0.5 })
  })

  it('detects suspect patterns and categorises Great moves accurately', () => {
    // 1. e4 e5 2. Qh5 g6 3. Qxe5+ Be7 (check escape!) 4. Qxh8 1-0
    const pgn = '1. e4 e5 2. Qh5 g6 3. Qxe5+ Be7 4. Qxh8 1-0'
    const review = makeReview({
      site: 'https://lichess.org/bbbb2222',
      pgn,
      whiteElo: 1100,
      blackElo: 1100,
      tc: '600+0',
      records: [
        rec(20, 'e2e4'),
        rec(20, 'e7e5'),
        rec(20, 'd1h5'),
        rec(-40, 'g8f6'), // g6 loses big -> Blunder (prevLoss > 20)
        rec(400, 'h5e5'), // Qxe5+ Best
        rec(50, 'f8e7', 600), // Black is in check; Be7 is Great (check escape, runner-up < 25%)
        rec(50, 'e5h8'),
        rec(50, null),
      ],
    })
    const greatMove = review.moves.find((m) => m.label === 'Great')
    expect(greatMove).toBeDefined()
    expect(classifyGreatStructure(review, greatMove!)).toBe('check escape')

    const summary = auditSuspectPatterns([review])
    expect(summary.greatCheckEscape).toEqual({ count: 1, denominator: 1, rate: 1 })
    expect(summary.greatSingleNonLosing).toEqual({ count: 1, denominator: 1, rate: 1 })
    expect(summary.greatAlreadyWon90).toEqual({ count: 0, denominator: 1, rate: 0 })
    expect(summary.blunderAlreadyLost10.count).toBe(0)
  })

  it('samples moves deterministically across rating bands', () => {
    const pgn = '1. e4 e5 2. Nf3 Nc6 1-0'
    const makeBandReview = (id: string, elo: number) =>
      makeReview({
        site: `https://lichess.org/${id}`,
        pgn,
        whiteElo: elo,
        blackElo: elo,
        tc: '180+0',
        records: [
          rec(20, 'e2e4', -400, ['e2e4', 'e7e5']),
          rec(20, 'e7e5', 400, ['e7e5', 'g1f3']),
          rec(20, 'g1f3'),
          rec(20, 'b8c6'),
          rec(20, null),
        ],
      })
    const reviews = [
      makeBandReview('id000001', 1000),
      makeBandReview('id000002', 1400),
      makeBandReview('id000003', 1800),
      makeBandReview('id000004', 2200),
      makeBandReview('id000005', 2500),
    ]
    const s1 = sampleMovesForAudit(reviews, 'Great' as Label, 5, 12345)
    const s2 = sampleMovesForAudit(reviews, 'Great' as Label, 5, 12345)
    expect(s1).toEqual(s2)
    expect(s1).toHaveLength(5)
    expect(new Set(s1.map((x) => x.band)).size).toBe(5)
    expect(s1[0]!.bestPvSan.length).toBeGreaterThan(0)
  })
})
