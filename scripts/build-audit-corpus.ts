// Builds or verifies the 1,000-game round-2 label-audit corpus from a fixed prefix of an openly
// licensed (CC0) Lichess monthly standard database. Keeps PGNs in gitignored `cache/` and writes a
// reproducible manifest (source URL, prefix hash, seed, strata counts, game ids, PGN hash) to
// `data/corpus/audit-2-manifest.json`.
//
//   node --experimental-transform-types --no-warnings --import ./scripts/ts-hooks.mjs \
//     scripts/build-audit-corpus.ts [--verify] [--input cache/lichess-2025-01-48mib.pgn.zst]
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { createInterface } from 'node:readline'
import { parseGame } from '../packages/core/src/index.ts'
import {
  AUDIT_RATING_BANDS,
  AUDIT_TIME_CONTROLS,
  StratifiedSelector,
  selectStratifiedSubset,
  type RatingBand,
  type RawPgnRecord,
  type TimeControlBucket,
} from './audit-corpus-lib.ts'

export const DEFAULT_SOURCE_URL =
  'https://database.lichess.org/standard/lichess_db_standard_rated_2025-01.pgn.zst'
export const DEFAULT_PREFIX_BYTES = 48 * 1024 * 1024 // 48 MiB (~156k games)
export const DEFAULT_SEED = 20261224
export const DEFAULT_SUBSET_SEED = 20261225
export const DEFAULT_PER_BAND = 200
export const DEFAULT_SUBSET_PER_BAND = 20
export const DEFAULT_MIN_MOVES = 15

export interface AuditManifest {
  version: 1
  license: 'CC0-1.0'
  sourceUrl: string
  prefixBytes: number
  prefixSha256: string
  seed: number
  subsetSeed: number
  minMoves: number
  perBand: number
  subsetPerBand: number
  selectionRule: string
  scannedGames: number
  eligibleGames: number
  totalGames: number
  pgnSha256: string
  stabilityPgnSha256: string
  observedCounts: Record<string, number>
  strataCounts: Record<string, number>
  games: Array<{
    id: string
    site: string
    band: RatingBand
    timeControl: TimeControlBucket
    timeClass: string
    whiteElo: number
    blackElo: number
    plies: number
    result: string
  }>
  stabilitySubsetIds: string[]
}

const args = process.argv.slice(2)
const opt = (name: string, fallback: string) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1]! : fallback
}
const verify = args.includes('--verify')
const sourceUrl = opt('url', DEFAULT_SOURCE_URL)
const prefixBytes = Number(opt('prefix-bytes', String(DEFAULT_PREFIX_BYTES)))
const seed = Number(opt('seed', String(DEFAULT_SEED)))
const subsetSeed = Number(opt('subset-seed', String(DEFAULT_SUBSET_SEED)))
const perBand = Number(opt('per-band', String(DEFAULT_PER_BAND)))
const subsetPerBand = Number(opt('subset-per-band', String(DEFAULT_SUBSET_PER_BAND)))
const cacheArchive = opt('input', 'cache/lichess-2025-01-48mib.pgn.zst')
const outPgn = opt('out', 'cache/audit-2.pgn')
const outStabilityPgn = opt('stability-out', 'cache/audit-2-stability-100.pgn')
const manifestPath = opt('manifest', 'data/corpus/audit-2-manifest.json')
const parallelChunks = Number(opt('chunks', '4'))

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** Downloads bytes `[0, totalBytes - 1]` using bounded parallel HTTP Range requests via curl. */
async function downloadPrefix(url: string, totalBytes: number, outPath: string, concurrency: number) {
  mkdirSync(dirname(outPath), { recursive: true })
  const chunkSize = 2 * 1024 * 1024 // 2 MiB chunks
  const ranges: Array<{ idx: number; start: number; end: number }> = []
  for (let start = 0, idx = 0; start < totalBytes; start += chunkSize, idx++) {
    ranges.push({ idx, start, end: Math.min(totalBytes - 1, start + chunkSize - 1) })
  }
  console.log(
    `Downloading ${(totalBytes / (1024 * 1024)).toFixed(1)} MiB prefix from ${url} (${ranges.length} × 2 MiB chunks, concurrency ${concurrency})...`,
  )
  const started = Date.now()
  const buffers: Buffer[] = new Array(ranges.length)
  let next = 0

  async function fetchChunk(range: { idx: number; start: number; end: number }): Promise<Buffer> {
    const tmp = `${outPath}.part${range.idx}`
    const expected = range.end - range.start + 1
    if (existsSync(tmp)) {
      const existing = readFileSync(tmp)
      if (existing.length === expected) return existing
    }
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        'curl',
        [
          '-fsSL',
          '-4',
          '--retry',
          '4',
          '--retry-delay',
          '2',
          '-r',
          `${range.start}-${range.end}`,
          '-o',
          tmp,
          url,
        ],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      )
      let stderr = ''
      child.stderr.on('data', (d: Buffer) => {
        stderr += d.toString()
      })
      child.on('close', (code) =>
        code === 0
          ? resolve()
          : reject(new Error(`curl chunk ${range.idx} exited ${code}: ${stderr.trim()}`)),
      )
    })
    const buf = readFileSync(tmp)
    if (buf.length !== expected) {
      throw new Error(`chunk ${range.idx} short read: expected ${expected}, got ${buf.length}`)
    }
    return buf
  }

  let doneCount = 0
  async function worker() {
    while (next < ranges.length) {
      const r = ranges[next++]!
      buffers[r.idx] = await fetchChunk(r)
      doneCount++
      console.log(`  chunk ${doneCount}/${ranges.length} ready`)
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, ranges.length) }, worker))
  writeFileSync(outPath, Buffer.concat(buffers))
  for (const r of ranges) rmSync(`${outPath}.part${r.idx}`, { force: true })
  console.log(`Saved ${outPath} in ${((Date.now() - started) / 1000).toFixed(1)} s`)
}

/** Streams complete PGN records from a (possibly prefix-truncated) `.pgn.zst` archive via `zstd -dc`. */
async function scanArchive(
  zstPath: string,
  onGame: (rec: RawPgnRecord) => void,
): Promise<{ scannedGames: number }> {
  const child = spawn('zstd', ['-dc', zstPath], { stdio: ['ignore', 'pipe', 'ignore'] })
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })

  // Hold back one complete record so a truncated final game at the prefix boundary is never emitted.
  let pending: RawPgnRecord | null = null
  let headers: Record<string, string> = {}
  let scannedGames = 0

  for await (const line of rl) {
    if (line.startsWith('[')) {
      const m = /^\[(\w+)\s+"(.*)"\]$/.exec(line)
      if (m) headers[m[1]!] = m[2]!
    } else if (line.length > 0 && !line.startsWith('[')) {
      if (pending) {
        scannedGames++
        onGame(pending)
      }
      pending = { headers, moveText: line }
      headers = {}
    }
  }
  await new Promise<void>((resolve) => child.on('close', () => resolve()))
  return { scannedGames }
}

if (!existsSync(cacheArchive)) {
  await downloadPrefix(sourceUrl, prefixBytes, cacheArchive, parallelChunks)
}
const prefixSha256 = sha256File(cacheArchive)

const selector = new StratifiedSelector({ seed, capacity: perBand, minMoves: DEFAULT_MIN_MOVES })
let eligibleGames = 0
const { scannedGames } = await scanArchive(cacheArchive, (rec) => {
  if (selector.consider(rec)) eligibleGames++
})

const pliesById = new Map<string, number>()
const selected = selector.finalize(perBand, (g) => {
  try {
    const parsed = parseGame(g.pgn)
    if (parsed.moves.length < DEFAULT_MIN_MOVES * 2) return false
    pliesById.set(g.id, parsed.moves.length)
    return true
  } catch {
    return false
  }
})

const stabilitySubset = selectStratifiedSubset(selected, subsetPerBand, subsetSeed)
const pgnContent = selected.map((g) => g.pgn).join('\n\n') + '\n'
const stabilityContent = stabilitySubset.map((g) => g.pgn).join('\n\n') + '\n'
const pgnSha256 = sha256Text(pgnContent)
const stabilityPgnSha256 = sha256Text(stabilityContent)

const strataCounts: Record<string, number> = {}
for (const band of AUDIT_RATING_BANDS) {
  for (const tc of AUDIT_TIME_CONTROLS) {
    strataCounts[`${band}|${tc}`] = selected.filter((g) => g.band === band && g.timeControl === tc).length
  }
}

if (verify) {
  const expected = JSON.parse(readFileSync(manifestPath, 'utf8')) as AuditManifest
  if (expected.prefixSha256 !== prefixSha256) {
    throw new Error(`prefix SHA-256 mismatch: expected ${expected.prefixSha256}, got ${prefixSha256}`)
  }
  if (expected.pgnSha256 !== pgnSha256) {
    throw new Error(`PGN SHA-256 mismatch: expected ${expected.pgnSha256}, got ${pgnSha256}`)
  }
  if (expected.stabilityPgnSha256 !== stabilityPgnSha256) {
    throw new Error(
      `stability PGN SHA-256 mismatch: expected ${expected.stabilityPgnSha256}, got ${stabilityPgnSha256}`,
    )
  }
  mkdirSync(dirname(outPgn), { recursive: true })
  writeFileSync(outPgn, pgnContent)
  writeFileSync(outStabilityPgn, stabilityContent)
  console.log(
    `Verified ${selected.length} games (${pgnSha256.slice(0, 12)}…) and ${stabilitySubset.length}-game subset.`,
  )
  process.exit(0)
}

mkdirSync(dirname(outPgn), { recursive: true })
writeFileSync(outPgn, pgnContent)
writeFileSync(outStabilityPgn, stabilityContent)

const manifest: AuditManifest = {
  version: 1,
  license: 'CC0-1.0',
  sourceUrl,
  prefixBytes,
  prefixSha256,
  seed,
  subsetSeed,
  minMoves: DEFAULT_MIN_MOVES,
  perBand,
  subsetPerBand,
  selectionRule:
    'Decompress the first 48 MiB of the CC0 Lichess monthly archive (dropping the final trailing record), filter to Rated standard games with a decisive or drawn result (1-0, 0-1, 1/2-1/2), at least 15 full moves (>= 30 plies), and both players in the same rating band (<1200, 1200–1599, 1600–1999, 2000–2399, 2400+). Reservoir-sample up to 200 games per (rating band, time control) cell using Mulberry32(seed), validate with parseGame, then take 50 per time control per band and redistribute any rare-cell shortfall round-robin across surplus time controls in the same rating band so every rating band has 200 games.',
  scannedGames,
  eligibleGames,
  totalGames: selected.length,
  pgnSha256,
  stabilityPgnSha256,
  observedCounts: selector.observedCounts(),
  strataCounts,
  games: selected.map((g) => ({
    id: g.id,
    site: g.site,
    band: g.band,
    timeControl: g.timeControl,
    timeClass: g.timeClass,
    whiteElo: g.whiteElo,
    blackElo: g.blackElo,
    plies: pliesById.get(g.id) ?? 0,
    result: g.result,
  })),
  stabilitySubsetIds: stabilitySubset.map((g) => g.id),
}

mkdirSync(dirname(manifestPath), { recursive: true })
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')

console.log(
  `Built ${selected.length} games (${outPgn}, sha256 ${pgnSha256.slice(0, 12)}…) and ${stabilitySubset.length}-game stability subset (${outStabilityPgn}) from ${scannedGames} scanned / ${eligibleGames} eligible games.`,
)
console.log('Strata counts:', JSON.stringify(strataCounts, null, 2))
