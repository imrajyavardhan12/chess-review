import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { ANALYSIS_VERSION, type Review } from '@chessreview/core'
import { describe, expect, it } from 'vitest'
import { version as APP_VERSION } from '../package.json'
import {
  LABEL_REPORT_BASE,
  LABEL_REPORT_TEMPLATE,
  buildLabelReportUrl,
  labelReportUrl,
} from '../src/labelReport'

const sample = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../packages/core/test/v5-sample.json', import.meta.url)), 'utf8'),
) as { pgn: string; review: Review }

describe('label report URL builder', () => {
  it('encodes template and every field id using GitHub issue-form query parameters', () => {
    const fen = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2'
    const href = buildLabelReportUrl({
      label: 'Brilliant',
      san: 'Nf3',
      bestSan: 'Nf3',
      fenBefore: fen,
      appVersion: '0.6.0',
      analysisVersion: 7,
    })

    expect(href.startsWith(`${LABEL_REPORT_BASE}?`)).toBe(true)
    const parsed = new URL(href)
    expect([...parsed.searchParams.keys()]).toEqual(['template', 'label', 'move', 'best', 'fen', 'versions'])
    expect(parsed.searchParams.get('template')).toBe(LABEL_REPORT_TEMPLATE)
    expect(parsed.searchParams.get('label')).toBe('Brilliant')
    expect(parsed.searchParams.get('move')).toBe('Nf3')
    expect(parsed.searchParams.get('best')).toBe('Nf3')
    expect(parsed.searchParams.get('fen')).toBe(fen)
    expect(parsed.searchParams.get('versions')).toBe('app 0.6.0, analysis v7')
  })

  it('defaults appVersion to package.json version and analysisVersion to ANALYSIS_VERSION', () => {
    const href = buildLabelReportUrl({
      label: 'Great',
      san: 'Rxd4',
      bestSan: 'Rxd4',
      fenBefore: '8/8/8/8/8/8/8/8 w - - 0 1',
    })
    const parsed = new URL(href)
    expect(parsed.searchParams.get('versions')).toBe(`app ${APP_VERSION}, analysis v${ANALYSIS_VERSION}`)
  })

  it('omits the optional best param when bestSan is empty', () => {
    const href = buildLabelReportUrl({
      label: 'Book',
      san: 'e4',
      bestSan: '',
      fenBefore: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    })
    const parsed = new URL(href)
    expect(parsed.searchParams.has('best')).toBe(false)
  })

  it('returns null for ply 0 or out-of-range plies', () => {
    expect(labelReportUrl(sample.review, 0)).toBeNull()
    expect(labelReportUrl(sample.review, -1)).toBeNull()
    expect(labelReportUrl(sample.review, sample.review.moves.length + 1)).toBeNull()
  })

  it('privacy: carries ONLY label, SAN, best SAN, FEN before the move, and versions (never player/game metadata)', () => {
    const review: Review = {
      ...sample.review,
      white: 'DistinctiveWhitePlayerXYZ',
      black: 'SecretBlackOpponentQRS',
      opening: 'PrivateOpeningName999',
      eco: 'Z99',
      headers: {
        Event: 'ConfidentialClubMatch777',
        Site: 'https://private.example.org/secret-game-88888',
        Date: '2026.12.25',
        Round: '13',
        White: 'DistinctiveWhitePlayerXYZ',
        Black: 'SecretBlackOpponentQRS',
        WhiteElo: '2417',
        BlackElo: '2389',
        TimeControl: '600+5',
        Link: 'https://chess.com/game/live/9876543210',
        ReviewId: 'rev-secret-id-abcdef',
      },
      moves: sample.review.moves.map((m, i) => (i === 4 ? { ...m, clockMs: 432100 } : m)),
    }

    const ply = 5
    const href = labelReportUrl(review, ply)
    expect(href).not.toBeNull()

    const parsed = new URL(href!)
    const allowedKeys = new Set(['template', 'label', 'move', 'best', 'fen', 'versions'])
    for (const key of parsed.searchParams.keys()) {
      expect(allowedKeys.has(key)).toBe(true)
    }

    const move = review.moves[ply - 1]!
    expect(move.bestSan).toBeTruthy()
    expect(parsed.searchParams.get('label')).toBe(move.label)
    expect(parsed.searchParams.get('move')).toBe(move.san)
    expect(parsed.searchParams.get('best')).toBe(move.bestSan)
    expect(parsed.searchParams.get('fen')).toBe(review.fens[ply - 1])
    expect(parsed.searchParams.get('versions')).toBe(`app ${APP_VERSION}, analysis v${review.schemaVersion}`)

    const both = `${href!}\n${decodeURIComponent(href!)}`
    const forbidden = [
      'DistinctiveWhitePlayerXYZ',
      'SecretBlackOpponentQRS',
      'PrivateOpeningName999',
      'Z99',
      'ConfidentialClubMatch777',
      'private.example.org',
      'secret-game-88888',
      '2026.12.25',
      '2417',
      '2389',
      '600+5',
      '9876543210',
      'rev-secret-id-abcdef',
      '432100',
      '1.e4',
      'Morphy',
    ]
    for (const secret of forbidden) {
      expect(both).not.toContain(secret)
    }
  })
})
