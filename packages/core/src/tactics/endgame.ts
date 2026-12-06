import { Chess } from 'chess.js'
import type { Color, Eval } from '../types'
import { Board, other } from './board'
import { replay } from './line'

const fileOf = (sq: string) => sq.charCodeAt(0) - 97
const rankOf = (sq: string) => Number(sq[1]) - 1
const sqAt = (f: number, r: number) => String.fromCharCode(97 + f) + String(r + 1)

/** True when every piece on the board is a king or a pawn, and at least one pawn remains. */
export function isKingPawnEndgame(b: Board): boolean {
  let pawns = 0
  for (const p of b.cells) {
    if (!p) continue
    if (p.type === 'p') pawns++
    else if (p.type !== 'k') return false
  }
  return pawns > 0
}

/**
 * True when `pawnSq` holds a pawn of `color` with no enemy pawns ahead on its file or adjacent
 * files, and no piece of either side blocking its path to the promotion square.
 */
export function isUnblockedPassedPawn(b: Board, pawnSq: string, color: Color): boolean {
  const p = b.at(pawnSq)
  if (!p || p.type !== 'p' || p.color !== color) return false
  const pf = fileOf(pawnSq)
  const pr = rankOf(pawnSq)
  const dir = color === 'w' ? 1 : -1
  const opp = other(color)
  for (let r = pr + dir; r >= 0 && r <= 7; r += dir) {
    if (b.at(sqAt(pf, r))) return false
    for (const df of [-1, 1]) {
      const f = pf + df
      if (f < 0 || f > 7) continue
      const enemy = b.at(sqAt(f, r))
      if (enemy && enemy.color === opp && enemy.type === 'p') return false
    }
  }
  return true
}

/**
 * Exact Rule of the Square: true iff the defending king can catch `pawnSq` before (or on) its
 * promotion square, accounting for who is to move and the pawn's optional two-step from its
 * starting rank.
 */
export function inPawnSquare(b: Board, pawnSq: string, pawnColor: Color): boolean {
  const def = other(pawnColor)
  const defKing = b.king(def)
  if (!defKing) return false
  const pf = fileOf(pawnSq)
  const pr = rankOf(pawnSq)
  const promoRank = pawnColor === 'w' ? 7 : 0
  const startRank = pawnColor === 'w' ? 1 : 6
  const stepsToQueen = pr === startRank ? 5 : Math.abs(promoRank - pr)
  const dist = Math.max(Math.abs(fileOf(defKing) - pf), Math.abs(promoRank - rankOf(defKing)))
  return dist <= stepsToQueen + (b.turn === def ? 1 : 0)
}

/**
 * Direct or distant king opposition: the two kings stand on the same file or rank with an odd
 * number of empty squares (1, 3, or 5) between them. The side NOT to move holds the opposition.
 */
export function oppositionIn(b: Board): { direct: boolean; holder: Color } | null {
  const wk = b.king('w')
  const bk = b.king('b')
  if (!wk || !bk) return null
  const wf = fileOf(wk)
  const wr = rankOf(wk)
  const bf = fileOf(bk)
  const br = rankOf(bk)
  const df = Math.abs(wf - bf)
  const dr = Math.abs(wr - br)
  const sameFile = df === 0 && (dr === 2 || dr === 4 || dr === 6)
  const sameRank = dr === 0 && (df === 2 || df === 4 || df === 6)
  if (!sameFile && !sameRank) return null
  const sf = Math.sign(bf - wf)
  const sr = Math.sign(br - wr)
  for (let f = wf + sf, r = wr + sr; f !== bf || r !== br; f += sf, r += sr) {
    if (b.at(sqAt(f, r))) return null
  }
  return { direct: df === 2 || dr === 2, holder: other(b.turn) }
}

/** Position after playing one UCI move, or null if illegal/missing. */
function applyOne(
  fen: string,
  uci: string | undefined,
): { after: string; san: string; piece: string } | null {
  if (!uci || uci.length < 4) return null
  try {
    const m = new Chess(fen).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] })
    return { after: m.after, san: m.san, piece: m.piece }
  } catch {
    return null
  }
}

/** Evaluation from `color`'s perspective in centipawns (mates clamped to ±10000). */
function cpFor(e: Eval, color: Color): number {
  const raw = e.mate !== null && e.mate !== 0 ? (e.mate > 0 ? 10_000 : -10_000) : e.cp
  return color === 'w' ? raw : -raw
}

/** True when `line` actually advances a pawn of `color` on `file`. */
function linePushesPawn(fen: string, line: readonly string[], color: Color, file: string): boolean {
  return replay(fen, line).some((s) => s.color === color && s.piece === 'p' && s.from[0] === file)
}

export interface EndgameFinding {
  kind: 'squareOfPawn' | 'opposition'
  perspective: 'allowed' | 'missed' | 'played'
  text: string
  fen: string
  line: string[]
  at: number
  squares: string[]
}

export interface EndgameInput {
  fenBefore: string
  fenAfter: string
  played: string
  mover: Color
  good: boolean
  preferMissed: boolean
  before: Eval & { line: readonly string[] }
  after: Eval & { line: readonly string[] }
}

/**
 * Recognises classic king-and-pawn endgame technique (the rule of the square and king opposition)
 * when both exact board geometry and the engine's evaluation / line confirm it.
 */
export function findEndgameTechnique(input: EndgameInput): EndgameFinding | null {
  const { fenBefore, fenAfter, played, mover, good, preferMissed, before, after } = input
  const bBefore = new Board(fenBefore)
  if (!isKingPawnEndgame(bBefore)) return null
  const opp = other(mover)
  const bAfter = new Board(fenAfter)
  const playedLine = [played, ...after.line]

  if (good) {
    const playedMove = applyOne(fenBefore, played)
    if (!playedMove) return null
    // Pushed a passed pawn across the boundary of the opponent's square?
    if (playedMove.piece === 'p' && cpFor(after, mover) >= 200) {
      const fromSq = played.slice(0, 2)
      const toSq = played.slice(2, 4)
      const beforeOppTurn = new Board(
        fenBefore
          .split(' ')
          .map((part, idx) => (idx === 1 ? opp : part))
          .join(' '),
      )
      if (
        isUnblockedPassedPawn(bAfter, toSq, mover) &&
        !inPawnSquare(bAfter, toSq, mover) &&
        inPawnSquare(beforeOppTurn, fromSq, mover)
      ) {
        const oppKing = bAfter.king(opp)
        return {
          kind: 'squareOfPawn',
          perspective: 'played',
          text: `Outside the square of the pawn: ${playedMove.san} leaves the king unable to catch the pawn on ${toSq}.`,
          fen: fenBefore,
          line: playedLine,
          at: 0,
          squares: oppKing ? [toSq, oppKing] : [toSq],
        }
      }
    }
    // King took the opposition?
    const op = playedMove.piece === 'k' ? oppositionIn(bAfter) : null
    if (op && op.holder === mover) {
      const myKing = bAfter.king(mover)
      const oppKing = bAfter.king(opp)
      return {
        kind: 'opposition',
        perspective: 'played',
        text: `Takes ${op.direct ? 'the opposition' : 'the distant opposition'} with ${playedMove.san}.`,
        fen: fenBefore,
        line: playedLine,
        at: 0,
        squares: [myKing ?? '', oppKing ?? ''].filter(Boolean),
      }
    }
    return null
  }

  const bestMove = applyOne(fenBefore, before.line[0])
  const bBest = bestMove ? new Board(bestMove.after) : null
  const evalDrop = cpFor(before, mover) - cpFor(after, mover)
  if (evalDrop < 150) return null

  const checkAllowedSquare = (): EndgameFinding | null => {
    if (!bBest || cpFor(after, opp) < 200) return null
    for (const sq of bAfter.pieces(opp, 'p')) {
      if (!isUnblockedPassedPawn(bAfter, sq, opp) || inPawnSquare(bAfter, sq, opp)) continue
      const bestCaught = !bBest.at(sq) || bBest.at(sq)?.color !== opp || inPawnSquare(bBest, sq, opp)
      if (!bestCaught) continue
      if (!linePushesPawn(fenAfter, after.line, opp, sq[0]!)) continue
      const replySan = applyOne(fenAfter, after.line[0])?.san ?? ''
      const myKing = bAfter.king(mover)
      return {
        kind: 'squareOfPawn',
        perspective: 'allowed',
        text: `Leaves the king outside the square of the pawn on ${sq}: after ${replySan}, it cannot be caught.`,
        fen: fenAfter,
        line: [...after.line],
        at: 0,
        squares: myKing ? [sq, myKing] : [sq],
      }
    }
    return null
  }

  const checkMissedSquare = (): EndgameFinding | null => {
    if (!bestMove || !bBest || cpFor(before, mover) < 200) return null
    for (const sq of bBest.pieces(mover, 'p')) {
      if (!isUnblockedPassedPawn(bBest, sq, mover) || inPawnSquare(bBest, sq, mover)) continue
      const afterPawn = bAfter.pieces(mover, 'p').find((p) => p[0] === sq[0])
      const afterCatchable = !afterPawn || inPawnSquare(bAfter, afterPawn, mover)
      if (!afterCatchable) continue
      if (!linePushesPawn(fenBefore, before.line, mover, sq[0]!)) continue
      const oppKing = bBest.king(opp)
      return {
        kind: 'squareOfPawn',
        perspective: 'missed',
        text: `Missed the square of the pawn: ${bestMove.san} leaves the king unable to catch the pawn on ${sq}.`,
        fen: fenBefore,
        line: [...before.line],
        at: 0,
        squares: oppKing ? [sq, oppKing] : [sq],
      }
    }
    return null
  }

  const checkMissedOpposition = (): EndgameFinding | null => {
    if (!bestMove || !bBest || bestMove.piece !== 'k') return null
    const bestOp = oppositionIn(bBest)
    const afterOp = oppositionIn(bAfter)
    if (!bestOp || bestOp.holder !== mover || (afterOp && afterOp.holder === mover)) return null
    const myKing = bBest.king(mover)
    const oppKing = bBest.king(opp)
    return {
      kind: 'opposition',
      perspective: 'missed',
      text: `Missed ${bestOp.direct ? 'the opposition' : 'the distant opposition'}: ${bestMove.san} keeps the kings opposed.`,
      fen: fenBefore,
      line: [...before.line],
      at: 0,
      squares: [myKing ?? '', oppKing ?? ''].filter(Boolean),
    }
  }

  const checkAllowedOpposition = (): EndgameFinding | null => {
    const reply = applyOne(fenAfter, after.line[0])
    if (!reply || reply.piece !== 'k') return null
    const bReply = new Board(reply.after)
    const replyOp = oppositionIn(bReply)
    if (!replyOp || replyOp.holder !== opp) return null
    // Make sure the best move wouldn't just hand over opposition the same way.
    if (bBest) {
      const bestReply = applyOne(bestMove!.after, before.line[1])
      const bestReplyOp = bestReply ? oppositionIn(new Board(bestReply.after)) : null
      if (bestReplyOp && bestReplyOp.holder === opp) return null
    }
    const oppKing = bReply.king(opp)
    const myKing = bReply.king(mover)
    return {
      kind: 'opposition',
      perspective: 'allowed',
      text: `Gives up ${replyOp.direct ? 'the opposition' : 'the distant opposition'}: ${reply.san} takes it instead.`,
      fen: fenAfter,
      line: [...after.line],
      at: 0,
      squares: [oppKing ?? '', myKing ?? ''].filter(Boolean),
    }
  }

  return preferMissed
    ? (checkMissedSquare() ?? checkAllowedSquare() ?? checkMissedOpposition() ?? checkAllowedOpposition())
    : (checkAllowedSquare() ?? checkMissedSquare() ?? checkAllowedOpposition() ?? checkMissedOpposition())
}
