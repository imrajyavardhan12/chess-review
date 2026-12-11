import { describe, expect, it } from 'vitest'
import {
  explainMove,
  findMotif,
  inPawnSquare,
  oppositionIn,
  outcome,
  replay,
  type Motif,
  type MoveFacts,
} from '../src'
import { isBackRankMate } from '../src/tactics/explain'
import { trapped } from '../src/tactics/motifs'
import { Board, staticExchange } from '../src/tactics/board'

/**
 * Positions from the Lichess puzzle database (CC0), each checked by hand. A puzzle's first move is
 * the mistake; the rest is the line that punishes it, which is what the detectors read.
 */
function motifIn(fen: string, moves: string): Motif | null {
  const [mistake, ...line] = moves.split(' ')
  const start = replay(fen, [mistake!])[0]!
  return findMotif(start.after, replay(start.after, line), start.after.split(' ')[1] === 'b' ? 'b' : 'w')
}

describe('tactic detectors on known puzzles', () => {
  it.each([
    // Qb5+ hits the king on e2 and the loose rook on e8 (Lichess 00Lyc).
    [
      'fork',
      '4R3/1p4k1/1q1N1bpp/3B4/5p1P/p4P2/3RK1P1/8 w - - 4 42',
      'd6e4 b6b5 d2d3 b5e8',
      ['b5', 'e2', 'e8'],
    ],
    // Nf4+ hits the king on d5 and the bishop on e2 (00K0G).
    ['fork', '8/8/8/2Pk4/pK4p1/3N4/5P2/3b4 b - - 7 59', 'd1e2 d3f4 d5c6 f4e2', ['f4', 'd5', 'e2']],
    // Bb5 pins the queen to the king; the queen takes the bishop and is taken (00ZeT).
    ['pin', '1Q1k4/4r3/2q4p/2p1pp1P/2Bb4/1P6/P6K/4R3 b - - 4 43', 'd8d7 c4b5 c6b5 b8b5', ['c6', 'b5', 'd7']],
    // Bh6 pins the queen on e3 to the king on c1 (00WnZ).
    [
      'pin',
      'r1b1kb1r/pp2q3/2n3p1/2p1P2p/5Q2/1P2pN2/PBP3PP/2KR1B1R w kq - 0 16',
      'f4e3 f8h6 e3h6 h8h6',
      ['e3', 'h6', 'c1'],
    ],
    // Bb4 pins the queen on d6 to the king; that is a pin, not a trapped queen (02jBf).
    [
      'pin',
      'r1b4r/1p1pkppp/pq1Np3/3Bn3/8/P4P2/1P1B2PP/R2QK2R b KQ - 0 17',
      'b6d6 d2b4 d6b4 a3b4',
      ['d6', 'b4', 'e7'],
    ],
    // Rh7+ and the rook on a7 behind the king falls (00KOz).
    ['skewer', '8/r4k2/7R/5PK1/1n6/8/8/8 b - - 3 56', 'b4d5 h6h7 f7f8 h7a7', ['f7', 'h7', 'a7']],
    // Rf7+ and the queen on f4 behind the king falls (001xl).
    ['skewer', '8/4R1k1/p5pp/3B4/5q2/8/5P1P/6K1 b - - 5 40', 'g7f6 e7f7 f6e5 f7f4', ['f6', 'f7', 'f4']],
    // d4+ uncovers the bishop on e4 against the rook on a8 (00Gt0).
    [
      'discoveredAttack',
      'R7/4k3/5p2/3p2p1/4b2p/2K1P2P/5PP1/8 w - - 2 47',
      'f2f3 d5d4 c3d4 e4a8',
      ['a8', 'e4', 'd4'],
    ],
    // Bxh2+ uncovers the queen on d8 against the queen on d4 (00DTg).
    [
      'discoveredAttack',
      'r2qk2r/1pp2ppp/p1pb1n2/4P3/3Q4/2N2b2/PPP2PPP/R1B2RK1 w kq - 0 10',
      'e5f6 d6h2 g1h2 d8d4',
      ['d4', 'd8', 'h2'],
    ],
    // Rxd1+ takes a bishop nothing defends (00HEx).
    ['hanging', 'b7/5pk1/R3pn1p/8/3NP3/5P2/6PP/2rB2K1 w - - 1 31', 'a6a8 c1d1 g1f2 d1d4', ['d1', 'c1']],
    // Ne4 attacks the rook on f2, which has nowhere safe to go (000tp).
    ['trappedPiece', '4r3/5pk1/1p3np1/3p3p/2qQ4/P4N1P/1P3RP1/7K w - - 6 34', 'd4b6 f6e4 h1g1 e4f2', ['f2']],
    // Rb1 traps the queen on b2 (00DdW).
    [
      'trappedPiece',
      '5rk1/4bppp/4b3/1p1pPpPP/2pP4/2P5/rqNQKP2/2RRN3 b - - 5 23',
      'e7a3 c1b1 b2b3 b1b3',
      ['b2'],
    ],
    // Rxd7 Qxd7 pulls the queen off the rook on a8 (0068B).
    [
      'overloadedDefender',
      'r1q3k1/4bppp/pp2pn2/4B3/8/2N2Q2/PPPR1PPP/6K1 b - - 0 18',
      'f6d7 d2d7 c8d7 f3a8',
      ['c8', 'd7', 'a8'],
    ],
    // Rxd3 Rxd3 pulls the rook off a1 (00rAM).
    [
      'overloadedDefender',
      '3rr1k1/1p3pq1/p1n1b2p/2b3p1/Q7/P2BPNB1/1P3PPP/R2R2K1 w - - 0 20',
      'b2b4 d8d3 d1d3 g7a1',
      ['d1', 'd3', 'a1'],
    ],
  ] as const)('%s: %s', (kind, fen, moves, squares) => {
    const m = motifIn(fen, moves)
    expect(m?.kind).toBe(kind)
    const named = JSON.stringify(m)
    for (const sq of squares) expect(named).toContain(`"${sq}"`)
  })

  it('does not call it a pin when the pinner simply takes what it attacks (00Y1c)', () => {
    expect(motifIn('5rk1/Q4p2/5p1p/2q5/8/8/P1r2PPP/3RR1K1 w - - 4 23', 'a7d7 c5f2 g1h1 f2g2')?.kind).not.toBe(
      'pin',
    )
  })

  it('never calls a pawn trapped (Lichess 01u1v: Rxb2 wins a pawn on c3, which had no escape)', () => {
    const fen = '1qr3k1/1r3ppp/p2p4/b2P4/4PNPP/2P5/PP1Q4/K2R3R b - - 0 23'
    const steps = replay(fen, 'b7b2 d2b2 a5c3 b2c3 c8c3'.split(' '))
    expect(steps.map((_, k) => trapped(steps, k))).toEqual(steps.map(() => null))
  })

  it('does not call a check that only wins a pawn a discovered attack (00h8Z)', () => {
    expect(
      motifIn('5k2/p1R4R/1p4p1/3r3q/3P4/2P2rQp/PP5K/8 b - - 4 36', 'f3g3 c7c8 d5d8 c8d8')?.kind,
    ).not.toBe('discoveredAttack')
  })

  it('does not call a double attack on defended pieces a fork when nothing is won', () => {
    // Qd3 attacks both knights, but pawns guard them and the line wins nothing.
    const fen = '4k3/8/2p1p3/3n1n2/8/8/8/3QK3 w - - 0 1'
    expect(findMotif(fen, replay(fen, ['d1d3', 'e8d7']), 'w')).toBeNull()
  })

  it('finds nothing in a quiet line', () => {
    const fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
    expect(findMotif(fen, replay(fen, ['e2e4', 'e7e5', 'g1f3', 'b8c6']), 'w')).toBeNull()
  })
})

describe('line helpers', () => {
  it('stops a line at the first illegal move instead of throwing', () => {
    const fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
    expect(replay(fen, ['e2e4', 'e2e4', 'e7e5']).map((s) => s.san)).toEqual(['e4'])
    expect(replay('not a fen', ['e2e4'])).toEqual([])
  })

  it('settles material at the end of a line, crediting a capture still on the board', () => {
    // Bxc6 dxc6 is an even trade; stopping after Bxc6 still counts Black's recapture.
    const fen = 'r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4'
    expect(outcome(fen, ['b5c6', 'd7c6', 'e1g1'], 'w')).toBe(0)
    // ...and stopping after dxc6 credits White with the loose e5 pawn it can now take.
    expect(outcome(fen, ['b5c6', 'd7c6'], 'w')).toBe(1)
    expect(outcome(fen, ['b5c6'], 'w')).toBe(0)
    expect(outcome(fen, ['b5c6'], 'b')).toBe(0)
  })

  it('counts promotions as material', () => {
    expect(outcome('8/P6k/8/8/8/8/8/K7 w - - 0 1', ['a7a8q'], 'w')).toBe(8)
  })

  it('evaluates exchanges by geometry, seeing through pieces that have moved', () => {
    // Rxd5 Rxd5 Qxd5: the queen behind the rook joins in, so the defended pawn is won...
    expect(staticExchange('3rk3/8/8/3p4/8/8/3R4/3QK3 w - - 0 1', 'd2', 'd5')).toBe(1)
    // ...and without the queen the rook is lost for it.
    expect(staticExchange('3rk3/8/8/3p4/8/8/3R4/4K3 w - - 0 1', 'd2', 'd5')).toBe(-4)
    // A knight taking a pawn defended by a pawn loses two pawns' worth.
    expect(staticExchange('4k3/8/4p3/3p4/8/4N3/8/4K3 w - - 0 1', 'e3', 'd5')).toBe(-2)
    // En passant takes the pawn beside the capturing pawn, not one on the target square.
    expect(staticExchange('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1', 'e5', 'd6')).toBe(1)
    // The king only recaptures when nothing can take it back.
    expect(staticExchange('4k3/3r4/8/8/8/8/3R4/3QK3 w - - 0 1', 'd2', 'd7')).toBe(5)
  })

  it('reads attacks and lines off a board', () => {
    const b = new Board('4k3/8/8/8/8/8/8/R3K2R w - - 0 1')
    expect(b.attackers('e1', 'w')).toEqual(['a1', 'h1'])
    expect(b.ray('a1', [1, 0]).map((x) => x.square)).toEqual(['e1', 'h1'])
    expect(b.material('w')).toBe(10)
  })

  it('recognises a back-rank mate, and not a mate elsewhere', () => {
    expect(isBackRankMate(replay('6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1', ['a1a8']))).toBe(true)
    // Fool's mate: mate, but not on the back rank by a rook or queen along it.
    expect(
      isBackRankMate(replay('rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2', ['d8h4'])),
    ).toBe(false)
  })
})

const facts = (f: Partial<MoveFacts> & Pick<MoveFacts, 'fenBefore' | 'played' | 'label'>): MoveFacts => ({
  before: { cp: 0, mate: null, line: [] },
  after: { cp: 0, mate: null, line: [] },
  ...f,
})

describe('explainMove', () => {
  it('names a fork the move allowed, with the squares to show', () => {
    const e = explainMove(
      facts({
        fenBefore: '4R3/1p4k1/1q1N1bpp/3B4/5p1P/p4P2/3RK1P1/8 w - - 4 42',
        played: 'd6e4',
        label: 'Blunder',
        before: { cp: 250, mate: null, line: ['e8e6'] },
        after: { cp: -400, mate: null, line: ['b6b5', 'd2d3', 'b5e8'] },
      }),
    )
    expect(e).toMatchObject({
      kind: 'fork',
      perspective: 'allowed',
      text: 'Allows a fork: Qb5+ attacks the king and the rook on e8.',
      fen: '4R3/1p4k1/1q3bpp/3B4/4Np1P/p4P2/3RK1P1/8 b - - 5 42',
      line: ['b6b5', 'd2d3', 'b5e8'],
      at: 0,
    })
    expect(e!.squares).toEqual(['b5', 'e2', 'e8'])
  })

  it('names a missed back-rank mate', () => {
    const e = explainMove(
      facts({
        fenBefore: '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1',
        played: 'h2h3',
        label: 'Blunder',
        before: { cp: 9999, mate: 1, line: ['a1a8'] },
        after: { cp: 0, mate: null, line: ['g8f8'] },
      }),
    )
    expect(e).toMatchObject({
      kind: 'backRankMate',
      perspective: 'missed',
      text: 'Missed a back-rank mate in 1, starting with Ra8#.',
    })
  })

  it('names a mate the move allowed (Lichess 00w1s)', () => {
    const e = explainMove(
      facts({
        fenBefore: 'rn2Q1k1/pb1q1p1p/1p1p2pB/3P3n/8/2bB1N1P/PP3PP1/4R1K1 b - - 1 18',
        played: 'd7e8',
        label: 'Blunder',
        before: { cp: -300, mate: null, line: ['g8e8'] },
        after: { cp: 9999, mate: 1, line: ['e1e8'] },
      }),
    )
    expect(e).toMatchObject({
      kind: 'backRankMate',
      perspective: 'allowed',
      text: 'Allows a back-rank mate in 1, starting with Rxe8#.',
    })
  })

  it('names the tactic in a great move', () => {
    const e = explainMove(
      facts({
        fenBefore: '8/8/8/2Pk4/pK4p1/3N4/4bP2/8 w - - 8 60',
        played: 'd3f4',
        label: 'Great',
        after: { cp: 700, mate: null, line: ['d5c6', 'f4e2'] },
      }),
    )
    expect(e).toMatchObject({
      kind: 'fork',
      perspective: 'played',
      text: 'A fork: Nf4+ attacks the king and the bishop on e2.',
    })
  })

  it('for a Miss, names the chance that went unused first', () => {
    const e = explainMove(
      facts({
        fenBefore: 'R7/5pk1/4pn1p/8/3NP3/5P2/6PP/2rB2K1 b - - 0 31',
        played: 'f6e8',
        label: 'Miss',
        before: { cp: -500, mate: null, line: ['c1d1', 'g1f2', 'd1d4'] },
        after: { cp: 0, mate: null, line: ['d4e6'] },
      }),
    )
    // Rxd1+ takes a loose bishop, but the fork it makes with the knight on d4 is the bigger story.
    expect(e).toMatchObject({
      kind: 'fork',
      perspective: 'missed',
      text: 'Missed a fork: Rxd1+ attacks the king and the knight on d4.',
    })
  })

  it('names a piece left hanging', () => {
    const e = explainMove(
      facts({
        fenBefore: '4k3/8/8/4n3/8/8/8/3QK3 b - - 0 1',
        played: 'e5g4',
        label: 'Blunder',
        before: { cp: 400, mate: null, line: ['e8f7'] },
        after: { cp: 1200, mate: null, line: ['d1g4', 'e8f7'] },
      }),
    )
    expect(e).toMatchObject({
      kind: 'hanging',
      perspective: 'allowed',
      text: 'Leaves the undefended knight on g4: Qxg4 wins it.',
    })
    expect(e!.squares).toEqual(['g4', 'd1'])
  })

  it('calls taking back an equal piece a recapture, not a win', () => {
    const e = explainMove(
      facts({
        fenBefore: 'r1bqkbnr/1ppp1ppp/p1B5/4p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 0 4',
        played: 'd7c6',
        label: 'Great',
        previous: { uci: 'b5c6', captured: 'n' },
        after: { cp: 0, mate: null, line: ['e1g1', 'f7f6'] },
      }),
    )
    expect(e).toMatchObject({
      kind: 'recapture',
      perspective: 'played',
      text: 'Takes back the bishop on c6.',
    })
  })

  it('falls back to the material the line wins, quoting only moves that capture', () => {
    // Blackburne Shilling trap: 5.Nxf7?? Qxg2 and the rook on h1 goes too.
    const e = explainMove(
      facts({
        fenBefore: 'r1b1kbnr/pppp1ppp/8/4N1q1/2BnP3/8/PPPP1PPP/RNBQK2R w KQkq - 1 5',
        played: 'e5f7',
        label: 'Blunder',
        before: { cp: -63, mate: null, line: 'c4f7 e8d8 e1g1 g5e5 d2d3 e5f6 f7c4 b7b5'.split(' ') },
        after: { cp: -550, mate: null, line: 'g5g2 d2d3 g2h1 e1d2 h1d1 d2d1 b7b5 c4d5'.split(' ') },
      }),
    )
    expect(e).toMatchObject({
      kind: 'material',
      perspective: 'allowed',
      text: 'Loses material: after Qxg2 d3 Qxh1+ Kd2 Qxd1+ Kxd1, Black has won about a rook.',
    })
  })

  it('does not call an even trade a hanging piece', () => {
    const e = explainMove(
      facts({
        fenBefore: 'r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4',
        played: 'b5c6',
        label: 'Mistake',
        before: { cp: 40, mate: null, line: ['b5a4'] },
        after: { cp: -60, mate: null, line: ['d7c6', 'e1g1'] },
      }),
    )
    expect(e).toBeNull()
  })

  it('says nothing for labels it does not explain, or when the lines show no tactic', () => {
    const base = {
      fenBefore: '4R3/1p4k1/1q1N1bpp/3B4/5p1P/p4P2/3RK1P1/8 w - - 4 42',
      played: 'd6e4',
      before: { cp: 250, mate: null, line: ['e8e6'] },
      after: { cp: -400, mate: null, line: ['b6b5', 'd2d3', 'b5e8'] },
    }
    expect(explainMove(facts({ ...base, label: 'Inaccuracy' }))).toBeNull()
    expect(explainMove(facts({ ...base, label: 'Book' }))).toBeNull()
    expect(
      explainMove(facts({ ...base, label: 'Mistake', after: { cp: -100, mate: null, line: ['g7g8'] } })),
    ).toBeNull()
    expect(explainMove(facts({ ...base, played: 'a1a2', label: 'Mistake' }))).toBeNull() // not a legal move
  })
})

describe('extended tactical motifs: deflection, decoy, interference, zwischenzug', () => {
  it('detects deflection without capture when a defender is driven off a guarded piece', () => {
    // Bc5 attacks Qe7 (which defends Rd8 diagonally); after Qe6, Rxd8 wins the rook.
    const fen = '3r2k1/4qpp1/7p/8/1P6/4B3/5PPP/3R2K1 w - - 0 1'
    const steps = replay(fen, ['e3c5', 'e7e6', 'd1d8'])
    const m = findMotif(fen, steps, 'w')
    expect(m).toMatchObject({
      kind: 'deflection',
      at: 0,
      payoff: 2,
      defender: { type: 'q', square: 'e7' },
      pulledTo: 'e6',
      target: { type: 'r', square: 'd8' },
    })

    const e = explainMove(
      facts({
        fenBefore: fen,
        played: 'e3c5',
        label: 'Great',
        before: { cp: 500, mate: null, line: ['e3c5', 'e7e6', 'd1d8'] },
        after: { cp: 500, mate: null, line: ['e7e6', 'd1d8'] },
      }),
    )
    expect(e).toMatchObject({
      kind: 'deflection',
      perspective: 'played',
      text: 'A deflection: Bc5 Qe6 draws the queen on e7 away from the rook on d8, and Rxd8+ wins it.',
    })
  })

  it('does not claim deflection when the capture already won before the defender moved', () => {
    // Rd8 is completely undefended already; Bc5 Qc7 Rxd8 is not a deflection.
    const fen = '3r2k1/5pp1/2q4p/8/1P6/4B3/5PPP/3R2K1 w - - 0 1'
    const steps = replay(fen, ['e3c5', 'c6c7', 'd1d8'])
    expect(findMotif(fen, steps, 'w', { hanging: false })?.kind).not.toBe('deflection')
  })

  it('detects a decoy sacrifice that lures the king onto a fork square', () => {
    // Bxh7+ Kxh7 lures the king to h7 for Ng5+ forking Kh7 and Qe6.
    const fen = '6k1/5p1p/4q3/8/8/3B1N2/5PPP/6K1 w - - 0 1'
    const steps = replay(fen, ['d3h7', 'g8h7', 'f3g5', 'h7g7', 'g5e6'])
    const m = findMotif(fen, steps, 'w')
    expect(m).toMatchObject({
      kind: 'decoy',
      at: 0,
      payoff: 4,
      lured: { type: 'k', square: 'g8' },
      luredTo: 'h7',
      followUp: 'fork',
    })

    const e = explainMove(
      facts({
        fenBefore: fen,
        played: 'g1f1',
        label: 'Miss',
        before: { cp: 600, mate: null, line: ['d3h7', 'g8h7', 'f3g5', 'h7g7', 'g5e6'] },
        after: { cp: -500, mate: null, line: ['e6a2'] },
      }),
    )
    expect(e).toMatchObject({
      kind: 'decoy',
      perspective: 'missed',
      text: 'Missed a decoy: Bxh7+ Kxh7 lures the king to h7, setting up a fork with Ng5+.',
    })
  })

  it('detects interference when a move blocks a sliding defender from its target', () => {
    // Rd8 defends Rd5 along the d-file; Nd6 blocks the d-file so Rxd5 wins the rook.
    const fen = '3r2k1/5ppp/8/3r1N2/8/8/5PPP/3R2K1 w - - 0 1'
    const steps = replay(fen, ['f5d6', 'g7g6', 'd1d5'])
    const m = findMotif(fen, steps, 'w')
    expect(m).toMatchObject({
      kind: 'interference',
      at: 0,
      payoff: 2,
      interferer: { type: 'n', square: 'd6' },
      defender: { type: 'r', square: 'd8' },
      target: { type: 'r', square: 'd5' },
    })

    const e = explainMove(
      facts({
        fenBefore: fen,
        played: 'g1f1',
        label: 'Miss',
        before: { cp: 500, mate: null, line: ['f5d6', 'g7g6', 'd1d5'] },
        after: { cp: 0, mate: null, line: ['d5d1'] },
      }),
    )
    expect(e).toMatchObject({
      kind: 'interference',
      perspective: 'missed',
      text: 'Missed interference: Nd6 cuts the rook on d8 off from the rook on d5, and Rxd5 wins it.',
    })
  })

  it('detects a zwischenzug (in-between check before recapturing) and ignores pointless checks', () => {
    // Black just took on c3 (...Bxc3); instead of immediate dxc3, Rxe7+ Kf8 dxc3 wins an extra bishop (Re7 defended by Nf5).
    const fen = 'r3k2r/ppp1bppp/8/5N2/2B5/2b5/PP1P1PPP/R1B1R1K1 w KQkq - 0 1'
    const steps = replay(fen, ['e1e7', 'e8f8', 'd2c3'])
    const prev = { uci: 'b4c3', captured: 'n' as const }
    const m = findMotif(fen, steps, 'w', { hanging: false, previous: prev })
    expect(m).toMatchObject({
      kind: 'zwischenzug',
      at: 0,
      payoff: 2,
      intermezzo: { type: 'r', square: 'e7' },
      recaptureSquare: 'c3',
    })

    const e = explainMove(
      facts({
        fenBefore: fen,
        played: 'd2c3',
        label: 'Miss',
        previous: prev,
        before: { cp: 500, mate: null, line: ['e1e7', 'e8f8', 'd2c3'] },
        after: { cp: 100, mate: null, line: ['e8g8'] },
      }),
    )
    expect(e).toMatchObject({
      kind: 'zwischenzug',
      perspective: 'missed',
      text: 'Missed an in-between move: Rxe7+ comes before recapturing with dxc3.',
    })

    // Pointless check that wins no extra material (Bb5+ c6 dxc3): not a winning zwischenzug.
    const plain = replay(fen, ['c4b5', 'c7c6', 'd2c3'])
    expect(findMotif(fen, plain, 'w', { hanging: false, previous: prev })).toBeNull()
  })

  it('matches real CC0 Lichess puzzles for deflection, decoy, interference, and zwischenzug, and rejects false intermezzos', () => {
    const check = (fen: string, moves: string) => {
      const [mistake, ...line] = moves.split(' ')
      const start = replay(fen, [mistake!])[0]!
      return findMotif(
        start.after,
        replay(start.after, line),
        start.after.split(' ')[1] === 'b' ? 'b' : 'w',
        {
          previous: { uci: start.uci, captured: start.captured },
        },
      )
    }

    // Lichess 009XT: Nxg6 Bxh2+ Kh1 hxg6 (intermezzo check winning a pawn before recapturing on g6).
    expect(
      check('rn1qk2r/pp3ppp/3bp1b1/3p4/3Pn2N/3BB3/PPP2PPP/RN1Q1RK1 w kq - 4 10', 'h4g6 d6h2 g1h1 h7g6')?.kind,
    ).toBe('zwischenzug')
    // Lichess 00Htd: Qxd5 Bxc3+ bxc3 Qxd5 (intermezzo removing the defender of d5 before recapturing).
    expect(
      check('rnbqk2r/1p3ppp/p4b2/2Pp4/8/2N2N2/PP2PPPP/R2QKB1R w KQkq - 0 9', 'd1d5 f6c3 b2c3 d8d5')?.kind,
    ).toBe('zwischenzug')
    // Lichess 04Qx2: Be8 cuts Rf8 off from Rc8 so Rxc8 wins the rook.
    expect(
      findMotif(
        '2r2rk1/3pq2p/pb2p1B1/1p2P3/6Q1/P5P1/1n3PP1/2R2RK1 w - - 1 23',
        replay('2r2rk1/3pq2p/pb2p1B1/1p2P3/6Q1/P5P1/1n3PP1/2R2RK1 w - - 1 23', [
          'g6e8',
          'e7g7',
          'g4g7',
          'g8g7',
          'c1c8',
        ]),
        'w',
      )?.kind,
    ).toBe('interference')
    // Lichess 0Fru3: Nxf5 Qxf5 Bg4 Qg6 Bxd7 (decoy into skewer).
    expect(
      findMotif(
        'r4rk1/pppn2b1/3p1q2/3PpppB/8/2P3NP/PP3PP1/R2Q1RK1 w - - 2 18',
        replay('r4rk1/pppn2b1/3p1q2/3PpppB/8/2P3NP/PP3PP1/R2Q1RK1 w - - 2 18', [
          'g3f5',
          'f6f5',
          'h5g4',
          'f5g6',
          'g4d7',
        ]),
        'w',
      )?.kind,
    ).toBe('decoy')
    // Lichess 05874: Nb3 Qa3 Qxc3 (deflecting Qa5 from Nc3).
    expect(
      findMotif(
        '2r1r1k1/pp3ppp/5b2/qP1pp3/2P5/P1nP2P1/2QN1P1P/1R2NRK1 w - - 1 21',
        replay('2r1r1k1/pp3ppp/5b2/qP1pp3/2P5/P1nP2P1/2QN1P1P/1R2NRK1 w - - 1 21', ['d2b3', 'a5a3', 'c2c3']),
        'w',
      )?.kind,
    ).toBe('deflection')

    // Regression: a fork by the same moving piece (s3.from === s1.to, Lichess 0634Z) or a mate (07Hm3) is NOT a zwischenzug.
    expect(
      findMotif(
        '5bR1/2k2p2/2N3p1/3pQP2/1rpP4/r2qP3/P7/K6R b - - 4 41',
        replay('5bR1/2k2p2/2N3p1/3pQP2/1rpP4/r2qP3/P7/K6R b - - 4 41', [
          'f8d6',
          'c6b4',
          'd3c3',
          'a1b1',
          'c3b4',
        ]),
        'b',
      )?.kind,
    ).not.toBe('zwischenzug')
    expect(
      findMotif(
        '4Q3/p5rp/3ppp1k/4pq2/5n2/2P2P1P/PP4PK/R5R1 b - - 10 33',
        replay('4Q3/p5rp/3ppp1k/4pq2/5n2/2P2P1P/PP4PK/R5R1 b - - 10 33', [
          'g7g2',
          'g1g2',
          'f5h3',
          'h2g1',
          'h3g2',
        ]),
        'b',
      )?.kind,
    ).not.toBe('zwischenzug')
  })
})

describe('endgame technique: rule of the square and opposition', () => {
  it('computes the exact rule of the square for both sides to move and starting-rank pawns', () => {
    // White pawn on a4, Black king on f4: outside with White to move, inside with Black to move.
    expect(inPawnSquare(new Board('8/8/8/8/P4k2/8/8/7K w - - 0 1'), 'a4', 'w')).toBe(false)
    expect(inPawnSquare(new Board('8/8/8/8/P4k2/8/8/7K b - - 0 1'), 'a4', 'w')).toBe(true)
    // Pawn on starting rank a2 (5 moves to a8): Black king on g2 catches with Black to move, not White.
    expect(inPawnSquare(new Board('8/8/8/8/8/8/P5k1/7K b - - 0 1'), 'a2', 'w')).toBe(true)
    expect(inPawnSquare(new Board('8/8/8/8/8/8/P5k1/7K w - - 0 1'), 'a2', 'w')).toBe(false)
  })

  it('explains stepping outside or missing the square of the pawn', () => {
    // Missed: 1.a5 leaves Black's king on f4 outside the square; 1.Kg2 lets Ke5 catch it.
    const missed = explainMove(
      facts({
        fenBefore: '8/8/8/8/P4k2/8/8/7K w - - 0 1',
        played: 'h1g2',
        label: 'Blunder',
        before: { cp: 700, mate: null, line: ['a4a5', 'f4e5', 'a5a6', 'e5d6', 'a6a7'] },
        after: { cp: 0, mate: null, line: ['f4e5', 'a4a5', 'e5d6', 'a5a6', 'd6c7'] },
      }),
    )
    expect(missed).toMatchObject({
      kind: 'squareOfPawn',
      perspective: 'missed',
      text: 'Missed the square of the pawn: a5 leaves the king unable to catch the pawn on a5.',
      squares: ['a5', 'f4'],
    })

    // Allowed: White's king on e4 steps to f4, leaving the square of Black's pawn on a5.
    const allowed = explainMove(
      facts({
        fenBefore: '7k/8/8/p7/4K3/8/8/8 w - - 0 1',
        played: 'e4f4',
        label: 'Blunder',
        before: { cp: 0, mate: null, line: ['e4d4', 'a5a4', 'd4c4'] },
        after: { cp: -700, mate: null, line: ['a5a4', 'f4e4', 'a4a3', 'e4d3', 'a3a2'] },
      }),
    )
    expect(allowed).toMatchObject({
      kind: 'squareOfPawn',
      perspective: 'allowed',
      text: 'Leaves the king outside the square of the pawn on a5: after a4, it cannot be caught.',
      squares: ['a5', 'f4'],
    })

    // Great move pushing a passed pawn across the square boundary.
    const played = explainMove(
      facts({
        fenBefore: '8/8/8/8/P4k2/8/8/7K w - - 0 1',
        played: 'a4a5',
        label: 'Great',
        before: { cp: 700, mate: null, line: ['a4a5', 'f4e5', 'a5a6'] },
        after: { cp: 700, mate: null, line: ['f4e5', 'a5a6', 'e5d6'] },
      }),
    )
    expect(played).toMatchObject({
      kind: 'squareOfPawn',
      perspective: 'played',
      squares: ['a5', 'f4'],
    })
  })

  it('detects direct and distant opposition and ignores blocked lines', () => {
    expect(oppositionIn(new Board('4k3/8/4K3/4P3/8/8/8/8 b - - 0 1'))).toEqual({
      direct: true,
      holder: 'w',
    })
    expect(oppositionIn(new Board('4k3/8/8/8/4K3/4P3/8/8 b - - 0 1'))).toEqual({
      direct: false,
      holder: 'w',
    })
    // Pawn stands directly between the kings -> not unobstructed opposition.
    expect(oppositionIn(new Board('4k3/4P3/4K3/8/8/8/8/8 b - - 0 1'))).toBeNull()
  })

  it('explains missing, giving up, and taking the opposition in king-and-pawn endgames', () => {
    // Classic K+P vs K: Black must play Ke7 to take direct opposition (draw); Kd7 lets White outflank with Kf6.
    const missed = explainMove(
      facts({
        fenBefore: '4k3/8/8/4K3/4P3/8/8/8 b - - 0 1',
        played: 'e8d7',
        label: 'Blunder',
        before: { cp: 0, mate: null, line: ['e8e7', 'e5d5', 'e7d7'] },
        after: { cp: 600, mate: null, line: ['e5f6', 'd7e8', 'e4e5'] },
      }),
    )
    expect(missed).toMatchObject({
      kind: 'opposition',
      perspective: 'missed',
      text: 'Missed the opposition: Ke7 keeps the kings opposed.',
      squares: ['e7', 'e5'],
    })

    // Giving up opposition: Black plays Kd7?, allowing White to take direct opposition with Kd5.
    const allowed = explainMove(
      facts({
        fenBefore: '4k3/8/8/4K3/3P4/8/8/8 b - - 0 1',
        played: 'e8d7',
        label: 'Blunder',
        before: { cp: 0, mate: null, line: ['e8e7', 'e5d5', 'e7d7'] },
        after: { cp: 500, mate: null, line: ['e5d5', 'd7e7', 'd5c6'] },
      }),
    )
    expect(allowed).toMatchObject({
      kind: 'opposition',
      perspective: 'allowed',
      text: 'Gives up the opposition: Kd5 takes it instead.',
      squares: ['d5', 'd7'],
    })

    // Great move taking the opposition.
    const played = explainMove(
      facts({
        fenBefore: '4k3/8/8/4K3/4P3/8/8/8 b - - 0 1',
        played: 'e8e7',
        label: 'Great',
        before: { cp: 0, mate: null, line: ['e8e7', 'e5d5', 'e7d7'] },
        after: { cp: 0, mate: null, line: ['e5d5', 'e7d7'] },
      }),
    )
    expect(played).toMatchObject({
      kind: 'opposition',
      perspective: 'played',
      text: 'Takes the opposition with Ke7.',
      squares: ['e7', 'e5'],
    })
  })
})
