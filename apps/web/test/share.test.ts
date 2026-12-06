import { describe, expect, it } from 'vitest'
import {
  ShareLinkError,
  buildReview,
  emptyBook,
  parseGame,
  reviewKey,
  type EngineRecord,
  type ReviewSettings,
} from '@chessreview/core'
import {
  MAX_SHARE_TOKEN_CHARS,
  decodeShareToken,
  deflateRaw,
  encodeShareToken,
  shareUrlFor,
  toBase64Url,
} from '../src/services/share'

const LEGAL = `[White "Legal"]
[Black "Saint Brie"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. Bc4 Bg4 4. Nc3 g6 5. Nxe5 Bxd1 6. Bxf7+ Ke7 7. Nd5# 1-0`

function sampleReview() {
  const game = parseGame(LEGAL)
  const settings: ReviewSettings = {
    depth: 16,
    nodes: 1_500_000,
    hashMb: 16,
    engine: 'stockfish-19-lite-single',
  }
  const records: EngineRecord[] = game.fens.map((_, i) => ({
    cp: i === game.fens.length - 1 ? 10_000 : i * 30,
    mate: i === game.fens.length - 1 ? 0 : null,
    best: game.moves[i]?.uci ?? null,
    secondCp: i === 4 ? -200 : null,
    pv: game.moves.slice(i, i + 6).map((m) => m.uci),
  }))
  return { pgn: LEGAL, review: buildReview(game, records, emptyBook, settings) }
}

describe('share link service', () => {
  it('compresses and restores a review into a compact URL fragment with zero data loss', async () => {
    const { pgn, review } = sampleReview()
    const url = await shareUrlFor(pgn, review, 'https://chessreview.example/#/review/abc?u=Legal', 10)
    expect(url).toMatch(/^https:\/\/chessreview\.example\/#\/share\/[A-Za-z0-9_-]+\?ply=10$/)

    const token = url.split('#/share/')[1]!.split('?')[0]!
    expect(token.length).toBeLessThan(1000)

    const decoded = await decodeShareToken(token, async () => emptyBook)
    expect(decoded.id).toBe(await reviewKey(pgn, review.settings))
    expect(decoded.review.moves.map((m) => m.label)).toEqual(review.moves.map((m) => m.label))
    expect(decoded.review.accuracy).toEqual(review.accuracy)
    expect(decoded.review.lines).toEqual(review.lines)
  })

  it('rejects truncated, invalid-base64, oversized, or non-JSON tokens with ShareLinkError', async () => {
    const { pgn, review } = sampleReview()
    const token = await encodeShareToken(pgn, review)

    await expect(decodeShareToken('', async () => emptyBook)).rejects.toBeInstanceOf(ShareLinkError)
    await expect(decodeShareToken('not!valid!token', async () => emptyBook)).rejects.toBeInstanceOf(
      ShareLinkError,
    )
    await expect(
      decodeShareToken(token.slice(0, Math.floor(token.length / 2)), async () => emptyBook),
    ).rejects.toBeInstanceOf(ShareLinkError)
    await expect(
      decodeShareToken('A'.repeat(MAX_SHARE_TOKEN_CHARS + 1), async () => emptyBook),
    ).rejects.toThrow(/too long/)

    const nonJson = toBase64Url(await deflateRaw(new Uint8Array(new TextEncoder().encode('not json').buffer)))
    await expect(decodeShareToken(nonJson, async () => emptyBook)).rejects.toThrow(/corrupted/)
  })

  it('stops decompressing a deflate bomb once it crosses the byte cap', async () => {
    // 600 KB of repeated zeroes compresses to ~600 bytes (a classic zip-bomb shape).
    const bomb = new Uint8Array(new ArrayBuffer(600 * 1024))
    const compressed = await deflateRaw(bomb)
    expect(compressed.byteLength).toBeLessThan(2000)
    const token = toBase64Url(compressed)
    await expect(decodeShareToken(token, async () => emptyBook, 64 * 1024)).rejects.toThrow(/too large/)
  })
})
