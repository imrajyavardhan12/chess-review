import { describe, expect, it } from 'vitest'
import {
  ANALYSIS_VERSION,
  buildReview,
  classifyByLoss,
  createBook,
  emptyBook,
  openingFromHeaders,
  parseGame,
  rebuildReview,
  reviewKey,
  type EngineRecord,
  type Review,
  type ReviewSettings,
} from '../src'
import { readFixture, realBook } from './helpers'

const settings: ReviewSettings = { depth: 1, nodes: 1, hashMb: 1, engine: 'test' }
const rec = (cp: number, best: string | null, secondCp: number | null = null): EngineRecord => ({
  cp,
  mate: null,
  best,
  secondCp,
  pv: best ? [best] : [],
})

describe('classifyByLoss', () => {
  it.each([
    [0, true, 'Best'],
    [1.5, false, 'Excellent'],
    [2, false, 'Excellent'],
    [4, false, 'Good'],
    [9, false, 'Inaccuracy'],
    [15, false, 'Mistake'],
    [25, false, 'Blunder'],
  ] as const)('loss %s best=%s -> %s', (loss, isBest, label) => {
    expect(classifyByLoss(loss, isBest)).toBe(label)
  })
})

describe('buildReview rules', () => {
  const game = parseGame('1. e4 e5 2. Nf3 *')

  it('labels a move that matches the engine as Best with 100% accuracy', () => {
    const r = buildReview(
      game,
      [rec(0, 'e2e4'), rec(0, 'e7e5'), rec(0, 'g1f3'), rec(0, null)],
      emptyBook,
      settings,
    )
    expect(r.moves.map((m) => [m.label, m.accuracy])).toEqual([
      ['Best', 100],
      ['Best', 100],
      ['Best', 100],
    ])
  })

  it('measures loss from the mover’s side, including for Black', () => {
    // White plays a non-best move that drops its eval, then Black does the same.
    const r = buildReview(
      game,
      [rec(0, 'd2d4'), rec(-300, 'c7c5'), rec(0, 'g1f3'), rec(0, null)],
      emptyBook,
      settings,
    )
    expect(r.moves[0]!.label).toBe('Blunder')
    expect(r.moves[0]!.loss).toBeGreaterThan(20)
    // Black went from -300 (Black ahead) back to 0: Black gave up win chance too.
    expect(r.moves[1]!.winBefore).toBeGreaterThan(70)
    expect(r.moves[1]!.loss).toBeGreaterThan(20)
  })

  it('calls a mistake right after the opponent’s mistake a Miss only if still at least even', () => {
    // Black after White's blunder (0 -> -300): staying better (-140) or exact 50% (0) is a Miss.
    const stillAhead = buildReview(
      game,
      [rec(0, 'd2d4'), rec(-300, 'c7c5'), rec(-140, 'g1f3'), rec(0, null)],
      emptyBook,
      settings,
    )
    expect(stillAhead.moves[0]!.label).toBe('Blunder')
    expect(stillAhead.moves[1]!.label).toBe('Miss')

    const exactEvenBlack = buildReview(
      game,
      [rec(0, 'd2d4'), rec(-300, 'c7c5'), rec(0, 'g1f3'), rec(0, null)],
      emptyBook,
      settings,
    )
    expect(exactEvenBlack.moves[1]!.winAfter).toBe(50)
    expect(exactEvenBlack.moves[1]!.label).toBe('Miss')

    // Dropping below 50% keeps Mistake or Blunder instead of becoming a Miss.
    const mistakeBlack = buildReview(
      game,
      [rec(0, 'd2d4'), rec(-150, 'c7c5'), rec(50, 'g1f3'), rec(0, null)],
      emptyBook,
      settings,
    )
    expect(mistakeBlack.moves[1]!.winAfter).toBeLessThan(50)
    expect(mistakeBlack.moves[1]!.label).toBe('Mistake')

    const blunderBlack = buildReview(
      game,
      [rec(0, 'd2d4'), rec(-200, 'c7c5'), rec(100, 'g1f3'), rec(0, null)],
      emptyBook,
      settings,
    )
    expect(blunderBlack.moves[1]!.winAfter).toBeLessThan(50)
    expect(blunderBlack.moves[1]!.label).toBe('Blunder')

    // Same rules for White (move 3 after Black blunders on move 2).
    const exactEvenWhite = buildReview(
      game,
      [rec(0, 'e2e4'), rec(0, 'c7c5'), rec(300, 'd2d4'), rec(0, null)],
      emptyBook,
      settings,
    )
    expect(exactEvenWhite.moves[2]!.winAfter).toBe(50)
    expect(exactEvenWhite.moves[2]!.label).toBe('Miss')

    const mistakeWhite = buildReview(
      game,
      [rec(0, 'e2e4'), rec(0, 'c7c5'), rec(150, 'd2d4'), rec(-50, null)],
      emptyBook,
      settings,
    )
    expect(mistakeWhite.moves[2]!.winAfter).toBeLessThan(50)
    expect(mistakeWhite.moves[2]!.label).toBe('Mistake')

    const blunderWhite = buildReview(
      game,
      [rec(0, 'e2e4'), rec(0, 'c7c5'), rec(200, 'd2d4'), rec(-100, null)],
      emptyBook,
      settings,
    )
    expect(blunderWhite.moves[2]!.winAfter).toBeLessThan(50)
    expect(blunderWhite.moves[2]!.label).toBe('Blunder')
  })

  it('does not call it a Miss if the opponent had not erred', () => {
    const r = buildReview(
      game,
      [rec(0, 'e2e4'), rec(0, 'c7c5'), rec(-300, 'g1f3'), rec(0, null)],
      emptyBook,
      settings,
    )
    expect(r.moves[1]!.label).not.toBe('Miss')
  })

  it('does not call taking back a piece Great, however forced', () => {
    // 4... Qxd5 takes back on d5; 4... Qd6 is a quiet move. The engine says both are the only move.
    const lastLabel = (pgn: string) => {
      const g = parseGame(pgn)
      const records = g.moves.map((m) => rec(0, m.uci))
      records.push(rec(0, null))
      records[records.length - 2] = rec(0, g.moves.at(-1)!.uci, 300) // Black to move: +300 is bad for Black
      return buildReview(g, records, emptyBook, settings).moves.at(-1)!.label
    }
    expect(lastLabel('1. e4 d5 2. exd5 Nf6 3. Nc3 Nxd5 4. Nxd5 Qxd5 *')).toBe('Best')
    expect(lastLabel('1. e4 d5 2. exd5 Nf6 3. Nc3 Nxd5 4. Nxd5 Qd6 *')).toBe('Great')
  })

  it('gives Great only for an only-move in a contested position', () => {
    const contested = buildReview(
      game,
      [rec(0, 'e2e4', -300), rec(0, 'e7e5'), rec(0, 'g1f3'), rec(0, null)],
      emptyBook,
      settings,
    )
    expect(contested.moves[0]!.label).toBe('Great')
    expect(contested.moves[0]!.gap).toBeGreaterThan(20)

    const decided = buildReview(
      game,
      [rec(600, 'e2e4', 100), rec(0, 'e7e5'), rec(0, 'g1f3'), rec(0, null)],
      emptyBook,
      settings,
    )
    expect(decided.moves[0]!.label).toBe('Best') // already winning: not great

    const narrow = buildReview(
      game,
      [rec(0, 'e2e4', -20), rec(0, 'e7e5'), rec(0, 'g1f3'), rec(0, null)],
      emptyBook,
      settings,
    )
    expect(narrow.moves[0]!.label).toBe('Best') // runner-up is nearly as good
  })

  it('gives Brilliant only for a top-choice non-recapture sacrifice in 25–75% beating the runner-up by 4%+', () => {
    const sac = parseGame('[SetUp "1"]\n[FEN "4k3/8/3p4/8/8/8/5B2/4K3 w - - 0 1"]\n\n1. Bc5 *')
    // Best move, SEE -3, 50% -> 50%, runner-up -110cp (~40%, gap ~10%) -> Brilliant.
    expect(buildReview(sac, [rec(0, 'f2c5', -110), rec(0, null)], emptyBook, settings).moves[0]!.label).toBe(
      'Brilliant',
    )
    // Not engine #1 even with 0 loss -> Excellent, not Brilliant.
    expect(buildReview(sac, [rec(0, 'f2e3', -110), rec(0, null)], emptyBook, settings).moves[0]!.label).toBe(
      'Excellent',
    )
    // Runner-up gap < 4% (50% vs 48.2%) -> Best.
    expect(buildReview(sac, [rec(0, 'f2c5', -20), rec(0, null)], emptyBook, settings).moves[0]!.label).toBe(
      'Best',
    )
    // Missing runner-up gap -> Best.
    expect(buildReview(sac, [rec(0, 'f2c5', null), rec(0, null)], emptyBook, settings).moves[0]!.label).toBe(
      'Best',
    )
    // Already above 75% (350cp -> ~78.4%) -> Best, not Brilliant.
    expect(buildReview(sac, [rec(350, 'f2c5', 0), rec(350, null)], emptyBook, settings).moves[0]!.label).toBe(
      'Best',
    )
    // Recapture with SEE <= -2 -> Best, not Brilliant.
    const recap = parseGame('[SetUp "1"]\n[FEN "4k3/8/5np1/7P/8/8/8/4K2R b - - 0 1"]\n\n1... Nxh5 2. Rxh5 *')
    expect(
      buildReview(recap, [rec(0, 'f6h5'), rec(0, 'h1h5', -150), rec(0, null)], emptyBook, settings).moves[1]!
        .label,
    ).toBe('Best')
    // A safe developing move is never a sacrifice (becomes Great when gap >= 20%, never Brilliant).
    const quiet = parseGame('1. Nf3 *')
    expect(
      buildReview(quiet, [rec(0, 'g1f3', -300), rec(0, null)], emptyBook, settings).moves[0]!.label,
    ).toBe('Great')
  })

  it('excludes obvious captures (SEE >= 2) and 2-legal-move check escapes from Great', () => {
    const cap3 = parseGame('[SetUp "1"]\n[FEN "4k3/8/8/3n4/4P3/8/8/4K3 w - - 0 1"]\n\n1. exd5 *')
    expect(buildReview(cap3, [rec(0, 'e4d5', -400), rec(0, null)], emptyBook, settings).moves[0]!.label).toBe(
      'Best',
    )

    const cap2 = parseGame('[SetUp "1"]\n[FEN "4k3/8/2p5/3n4/4P3/8/8/4K3 w - - 0 1"]\n\n1. exd5 *')
    expect(buildReview(cap2, [rec(0, 'e4d5', -400), rec(0, null)], emptyBook, settings).moves[0]!.label).toBe(
      'Best',
    )

    const cap1 = parseGame('[SetUp "1"]\n[FEN "4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1"]\n\n1. exd5 *')
    expect(buildReview(cap1, [rec(0, 'e4d5', -400), rec(0, null)], emptyBook, settings).moves[0]!.label).toBe(
      'Great',
    )

    // 2 legal moves in check (Kg1, Rh3) -> Best.
    const chk2 = parseGame('[SetUp "1"]\n[FEN "4k2r/8/8/8/8/5R2/6P1/7K w - - 0 1"]\n\n1. Kg1 *')
    expect(buildReview(chk2, [rec(0, 'h1g1', -400), rec(0, null)], emptyBook, settings).moves[0]!.label).toBe(
      'Best',
    )

    // 3 legal moves in check (Kg1, Kg2, Rh3) -> Great.
    const chk3 = parseGame('[SetUp "1"]\n[FEN "4k2r/8/8/8/8/5R2/8/7K w - - 0 1"]\n\n1. Kg1 *')
    expect(buildReview(chk3, [rec(0, 'h1g1', -400), rec(0, null)], emptyBook, settings).moves[0]!.label).toBe(
      'Great',
    )
  })

  it('keeps Miss as Blunder or Mistake when the played move hangs material (SEE <= -2)', () => {
    const hang = parseGame('[SetUp "1"]\n[FEN "4k3/8/3p4/8/8/8/5B2/4K3 b - - 0 1"]\n\n1... Kd7 2. Bc5 *')
    expect(
      buildReview(hang, [rec(0, null), rec(400, null), rec(50, null)], emptyBook, settings).moves[1]!.label,
    ).toBe('Blunder')

    const safe = parseGame('[SetUp "1"]\n[FEN "4k3/8/3p4/8/8/8/5B2/4K3 b - - 0 1"]\n\n1... Kd7 2. Bd4 *')
    expect(
      buildReview(safe, [rec(0, null), rec(400, null), rec(50, null)], emptyBook, settings).moves[1]!.label,
    ).toBe('Miss')
  })

  it('rebuilds v4, v5, and v6 reviews to v7 with zero engine calls, deep-equal to a fresh v7 review', async () => {
    const book = realBook()
    for (const fixtureName of ['kasparov-topalov-1999.json', 'chesscom-bullet.json']) {
      const fx = readFixture<{
        pgn: string
        settings: { depth: number; nodes: number; hash_mb: number }
        infos: Array<{ cp: number; mate: number | null; best: string | null; second_cp: number | null }>
      }>(fixtureName)
      const fxSettings: ReviewSettings = {
        depth: fx.settings.depth,
        nodes: fx.settings.nodes,
        hashMb: fx.settings.hash_mb,
        engine: 'stockfish-19-lite-single',
      }
      const records: EngineRecord[] = fx.infos.map((i) => ({
        cp: i.cp,
        mate: i.mate,
        best: i.best,
        secondCp: i.second_cp,
        pv: i.best ? [i.best] : [],
      }))
      const fresh = buildReview(parseGame(fx.pgn), records, book, fxSettings)
      const freshId = await reviewKey(fx.pgn, fxSettings)
      expect(fresh.schemaVersion).toBe(ANALYSIS_VERSION)

      for (const oldVersion of [4, 5, 6] as const) {
        // Simulate a stored v4/v5/v6 review whose stored move labels came from older rules (e.g. old Brilliant/Great/Miss).
        const stale: Review = {
          ...fresh,
          schemaVersion: oldVersion,
          moves: fresh.moves.map((m) =>
            m.ply === 71 || m.ply === 73
              ? { ...m, label: 'Brilliant' }
              : m.ply === 52 || m.ply === 54 || m.ply === 61
                ? { ...m, label: 'Great' }
                : m,
          ),
        }
        const rebuilt = await rebuildReview(fx.pgn, stale, book)
        expect(rebuilt.id).toBe(freshId)
        expect(rebuilt.review.schemaVersion).toBe(ANALYSIS_VERSION)
        // Strip sub-1e-10 gap round-trip float noise from cpFromWinPercent(wBefore - gap) while proving exact field equality.
        const norm = (r: Review) => ({
          ...r,
          moves: r.moves.map((m) => ({ ...m, gap: m.gap === null ? null : Number(m.gap.toFixed(9)) })),
        })
        expect(norm(rebuilt.review)).toEqual(norm(fresh))
      }
    }
  })

  it('marks Book moves, gives them full accuracy, and finds the opening name', () => {
    const afterE4 = game.moves[0]!.fenAfter.split(' ').slice(0, 4).join(' ')
    const book = createBook({
      version: 1,
      positions: [afterE4],
      named: { [afterE4]: ['B00', "King's Pawn"] },
    })
    const r = buildReview(
      game,
      [rec(0, 'd2d4'), rec(0, 'e7e5'), rec(0, 'g1f3'), rec(0, null)],
      book,
      settings,
    )
    expect(r.moves[0]!.label).toBe('Book')
    expect(r.moves[0]!.accuracy).toBe(100)
    expect(r.opening).toBe("King's Pawn")
    expect(r.eco).toBe('B00')
  })

  it('does not call a real mistake Book', () => {
    const afterE4 = game.moves[0]!.fenAfter.split(' ').slice(0, 4).join(' ')
    const book = createBook({ version: 1, positions: [afterE4], named: {} })
    const r = buildReview(
      game,
      [rec(0, 'd2d4'), rec(-400, 'e7e5'), rec(0, 'g1f3'), rec(0, null)],
      book,
      settings,
    )
    expect(r.moves[0]!.label).not.toBe('Book')
  })

  it('uses only phases that never go backwards', () => {
    const r = buildReview(
      game,
      [rec(0, 'e2e4'), rec(0, 'e7e5'), rec(0, 'g1f3'), rec(0, null)],
      emptyBook,
      settings,
    )
    expect(r.moves.every((m) => m.phase === 'opening')).toBe(true)
    expect(r.phases.white.middlegame).toBeNull()
  })

  it('refuses mismatched record counts instead of producing nonsense', () => {
    expect(() => buildReview(game, [rec(0, 'e2e4')], emptyBook, settings)).toThrow(/expected 4/)
  })

  it('carries clock data through', () => {
    const g = parseGame('1. e4 {[%clk 0:03:00]} e5 {[%clk 0:02:50]} *')
    const r = buildReview(g, [rec(0, 'e2e4'), rec(0, 'e7e5'), rec(0, null)], emptyBook, settings)
    expect(r.moves.map((m) => m.clockMs)).toEqual([180_000, 170_000])
  })

  it('keeps the engine line of every position, parallel to the positions', () => {
    const g = parseGame('1. e4 e5 *')
    const r = buildReview(
      g,
      [{ ...rec(30, 'e2e4'), pv: ['e2e4', 'e7e5', 'g1f3'] }, rec(30, 'c7c5'), rec(30, null)],
      emptyBook,
      settings,
    )
    expect(r.lines).toEqual([['e2e4', 'e7e5', 'g1f3'], ['c7c5'], []])
  })
})

describe('openingFromHeaders', () => {
  it('prefers an Opening header', () => {
    expect(openingFromHeaders({ Opening: 'Sicilian Defense' })).toBe('Sicilian Defense')
  })
  it('reads a chess.com slug and drops the move list that runs on after it', () => {
    expect(openingFromHeaders({ ECOUrl: 'https://www.chess.com/openings/Modern-Defense-with-1.e4-g6' })).toBe(
      'Modern Defense',
    )
    expect(openingFromHeaders({ ECOUrl: 'https://www.chess.com/openings/Italian-Game-Giuoco-Piano' })).toBe(
      'Italian Game Giuoco Piano',
    )
  })
  it('is empty when there is nothing to read', () => {
    expect(openingFromHeaders({})).toBe('')
  })
})
