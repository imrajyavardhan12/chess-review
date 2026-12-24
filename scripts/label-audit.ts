// Audits the move labels over a set of reviews (the output of review-games.ts): label frequencies
// by rating band and time control, accuracy against strength, stability against a deeper/stronger
// review run (`--compare`), suspect-pattern rates, and seeded sampling (`--sample`).
//
//   node --experimental-transform-types --no-warnings --import ./scripts/ts-hooks.mjs \
//     scripts/label-audit.ts reviews.ndjson [more.ndjson ...] \
//     [--compare deeper.ndjson] [--examples Great|Brilliant|Miss|SlowMate] \
//     [--sample 50 --seed 20261224 --sample-out cache/samples.json]
import { readFileSync, writeFileSync } from 'node:fs'
import { LABELS, moveName, type Label, type Review } from '../packages/core/src/index.ts'
import { AUDIT_RATING_BANDS, AUDIT_TIME_CONTROLS } from './audit-corpus-lib.ts'
import {
  auditSuspectPatterns,
  classifyGreatStructure,
  compareReviews,
  eloOf,
  fenBefore,
  flattenMoves,
  mean,
  pct,
  pearson,
  sampleMovesForAudit,
  type ReviewEntry,
} from './label-audit-lib.ts'

const args = process.argv.slice(2)
const optVal = (flag: string): string | null => {
  const i = args.indexOf(flag)
  return i >= 0 ? (args[i + 1] ?? null) : null
}
const exampleKind = optVal('--examples')
const comparePath = optVal('--compare')
const sampleCount = optVal('--sample') ? Number(optVal('--sample')) : 0
const sampleSeed = Number(optVal('--seed') ?? '20261224')
const sampleOut = optVal('--sample-out')

const flagArgs = new Set<number>()
for (const flag of ['--examples', '--compare', '--sample', '--seed', '--sample-out']) {
  const i = args.indexOf(flag)
  if (i >= 0) {
    flagArgs.add(i)
    flagArgs.add(i + 1)
  }
}
const files = args.filter((a, i) => !a.startsWith('--') && !flagArgs.has(i))
if (files.length === 0) {
  throw new Error(
    'usage: label-audit.ts reviews.ndjson [...] [--compare deeper.ndjson] [--examples Great] [--sample 50]',
  )
}

function readEntries(path: string): ReviewEntry[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as ReviewEntry)
}

const entries: ReviewEntry[] = files.flatMap(readEntries)
const reviews: Review[] = entries.map((e) => e.review)
const all = flattenMoves(reviews)
const count = (pred: (x: (typeof all)[number]) => boolean) => all.filter(pred).length

console.log(`# Label audit\n`)
console.log(
  `${reviews.length} games, ${all.length} moves, settings ${JSON.stringify(reviews[0]?.settings)}.\n`,
)

// ---------- label frequencies by rating band ----------
console.log(`## How often each label is given (per 100 moves, by rating band)\n`)
console.log(`| Label | All | ${AUDIT_RATING_BANDS.join(' | ')} |`)
console.log(`| --- | ---: | ${AUDIT_RATING_BANDS.map(() => '---:').join(' | ')} |`)
const inBand = AUDIT_RATING_BANDS.map((b) => all.filter((x) => x.band === b))
for (const label of LABELS) {
  const cells = inBand.map((xs) => pct(xs.filter((x) => x.m.label === label).length, xs.length))
  console.log(
    `| ${label} | ${pct(
      count(({ m }) => m.label === label),
      all.length,
    )} | ${cells.join(' | ')} |`,
  )
}
console.log(`| _moves_ | ${all.length} | ${inBand.map((xs) => xs.length).join(' | ')} |\n`)

// ---------- label frequencies by time control ----------
console.log(`## How often each label is given (per 100 moves, by time control)\n`)
console.log(`| Label | All | ${AUDIT_TIME_CONTROLS.join(' | ')} |`)
console.log(`| --- | ---: | ${AUDIT_TIME_CONTROLS.map(() => '---:').join(' | ')} |`)
const inTc = AUDIT_TIME_CONTROLS.map((tc) => all.filter((x) => x.timeControl === tc))
for (const label of LABELS) {
  const cells = inTc.map((xs) => pct(xs.filter((x) => x.m.label === label).length, xs.length))
  console.log(
    `| ${label} | ${pct(
      count(({ m }) => m.label === label),
      all.length,
    )} | ${cells.join(' | ')} |`,
  )
}
console.log(`| _moves_ | ${all.length} | ${inTc.map((xs) => xs.length).join(' | ')} |\n`)

// ---------- accuracy against strength ----------
const players = reviews
  .flatMap((r) =>
    (['w', 'b'] as const).map((c) => ({
      elo: eloOf(r, c),
      band: all.find((x) => x.r === r && x.m.color === c)?.band ?? null,
      tc: all.find((x) => x.r === r)?.timeControl ?? null,
      acc: r.accuracy[c === 'w' ? 'white' : 'black'],
      won: r.result === (c === 'w' ? '1-0' : '0-1'),
      lost: r.result === (c === 'w' ? '0-1' : '1-0'),
    })),
  )
  .filter((p) => Number.isFinite(p.elo) && p.acc !== null)

console.log(`## Does accuracy track strength and results?\n`)
console.log(`| Rating | Player-games | Mean accuracy |`)
console.log(`| --- | ---: | ---: |`)
for (const band of AUDIT_RATING_BANDS) {
  const ps = players.filter((p) => p.band === band)
  console.log(`| ${band} | ${ps.length} | ${ps.length ? mean(ps.map((p) => p.acc)).toFixed(1) : '–'} |`)
}
console.log(
  `\nCorrelation of accuracy with rating: r = ${pearson(
    players.map((p) => p.elo),
    players.map((p) => p.acc),
  ).toFixed(2)} (${players.length} player-games).`,
)
console.log(
  `Mean accuracy of the winner ${mean(players.filter((p) => p.won).map((p) => p.acc)).toFixed(1)}, of the loser ${mean(players.filter((p) => p.lost).map((p) => p.acc)).toFixed(1)}.`,
)
const decisive = reviews.filter((r) => r.result === '1-0' || r.result === '0-1')
const higherWon = decisive.filter((r) => {
  const w = r.accuracy.white ?? 0
  const b = r.accuracy.black ?? 0
  return r.result === '1-0' ? w > b : b > w
}).length
console.log(
  `In ${pct(higherWon, decisive.length)} of ${decisive.length} decisive games the more accurate player won.\n`,
)

// ---------- suspect patterns ----------
const s = auditSuspectPatterns(reviews)
const fmt = (stat: { count: number; denominator: number }) =>
  `${stat.count} / ${stat.denominator} (${pct(stat.count, stat.denominator)})`

console.log(`## Great moves (${s.counts.Great})\n`)
console.log(`| Kind | Count | Share |`)
console.log(`| --- | ---: | ---: |`)
for (const [k, n] of Object.entries(s.greatKinds).sort((a, b) => b[1] - a[1])) {
  console.log(`| ${k} | ${n} | ${pct(n, s.counts.Great)} |`)
}
console.log()

console.log(`## Known-suspect pattern checks\n`)
console.log(`| Pattern | Count / Denominator (Rate) |`)
console.log(`| --- | ---: |`)
console.log(`| Great in already-won position (winBefore > 90%) | ${fmt(s.greatAlreadyWon90)} |`)
console.log(`| Great near top of range (70% <= winBefore <= 75%) | ${fmt(s.greatNearTop70)} |`)
console.log(`| Great with single legal move | ${fmt(s.greatOnlyLegal)} |`)
console.log(`| Great that is a recapture | ${fmt(s.greatRecapture)} |`)
console.log(`| Great that is a check escape | ${fmt(s.greatCheckEscape)} |`)
console.log(`| Great where every other move is losing (runner-up < 25%) | ${fmt(s.greatSingleNonLosing)} |`)
console.log(`| Great that is mate in 1 | ${fmt(s.greatMateInOne)} |`)
console.log(`| Brilliant in already-won position (winBefore > 90%) | ${fmt(s.brilliantAlreadyWon90)} |`)
console.log(
  `| Brilliant in already-winning position (80% <= winBefore < 90%) | ${fmt(s.brilliantAlreadyWinning80)} |`,
)
console.log(`| Brilliant that is a recapture | ${fmt(s.brilliantRecapture)} |`)
console.log(`| Brilliant that is a capture / trade | ${fmt(s.brilliantCapture)} |`)
console.log(`| Brilliant not engine #1 (0 < loss <= 2%) | ${fmt(s.brilliantNonBest)} |`)
console.log(`| Brilliant in dead-level position (45–55% before & after) | ${fmt(s.brilliantDeadDraw)} |`)
console.log(
  `| Brilliant where opponent does NOT capture dest in engine PV | ${fmt(s.brilliantNoPvCapture)} |`,
)
console.log(
  `| Brilliant with no net material drop after 4 plies of PV | ${fmt(s.brilliantNoMaterialDropInPv)} |`,
)
console.log(`| Miss with opponent error < 10% | ${fmt(s.missTinyOpponentError)} |`)
console.log(
  `| Miss with borderline opponent error (10% <= prevLoss < 15%) | ${fmt(s.missBorderlineOpponentError)} |`,
)
console.log(`| Miss where player gave back more than opponent gave | ${fmt(s.missGaveBackMore)} |`)
console.log(`| Miss from already-winning position (winBefore >= 85%) | ${fmt(s.missAlreadyWinning85)} |`)
console.log(`| Blunder in already-lost position (winBefore < 10%) | ${fmt(s.blunderAlreadyLost10)} |`)
console.log(`| Blunder in already-lost position (winBefore < 20%) | ${fmt(s.blunderAlreadyLost20)} |`)
console.log(
  `| Blunder in clearly-losing position (20% <= winBefore < 30%) | ${fmt(s.blunderClearlyLosing30)} |`,
)
console.log(
  `| Inaccuracy/Mistake in already-lost position (winBefore < 10%) | ${fmt(s.errorAlreadyLost10)} |`,
)
console.log(`| Slow-mate penalty (winBefore > 99%, winAfter > 97%) | ${fmt(s.slowMate)} |`)
console.log(`| Winning-position penalty (winBefore > 90%, winAfter > 85%) | ${fmt(s.winningPenalty90)} |`)
console.log()

// ---------- stability comparison ----------
if (comparePath) {
  const refEntries = readEntries(comparePath)
  const stab = compareReviews(entries, refEntries)
  console.log(`## Stability vs ${comparePath}\n`)
  console.log(
    `Matched ${stab.matchedGames} games, ${stab.totalMoves} moves; reference settings ${JSON.stringify(refEntries[0]?.review.settings)}.`,
  )
  console.log(
    `Exact label agreement: ${stab.agreedMoves} / ${stab.totalMoves} (${pct(stab.agreedMoves, stab.totalMoves)}).\n`,
  )
  console.log(`| Base label | Count | Kept | Flipped | Keep rate | Most common flip |`)
  console.log(`| --- | ---: | ---: | ---: | ---: | --- |`)
  for (const l of LABELS) {
    const row = stab.perLabel[l]
    const top = row.topFlip ? `${row.topFlip.label} (${row.topFlip.count})` : '–'
    console.log(
      `| ${l} | ${row.total} | ${row.kept} | ${row.flipped} | ${pct(row.kept, row.total)} | ${top} |`,
    )
  }
  console.log(`\n### Label agreement matrix (rows = base, cols = reference)\n`)
  console.log(`| Base \\ Ref | ${LABELS.join(' | ')} |`)
  console.log(`| --- | ${LABELS.map(() => '---:').join(' | ')} |`)
  for (const r of LABELS) {
    console.log(`| ${r} | ${LABELS.map((c) => stab.matrix[r][c]).join(' | ')} |`)
  }
  console.log()
}

// ---------- seeded samples ----------
if (sampleCount > 0) {
  const payload = {
    seed: sampleSeed,
    countPerLabel: sampleCount,
    Brilliant: sampleMovesForAudit(reviews, 'Brilliant', sampleCount, sampleSeed + 1),
    Great: sampleMovesForAudit(reviews, 'Great', sampleCount, sampleSeed + 2),
    Miss: sampleMovesForAudit(reviews, 'Miss', sampleCount, sampleSeed + 3),
  }
  if (sampleOut) {
    writeFileSync(sampleOut, JSON.stringify(payload, null, 2) + '\n')
    console.log(
      `Wrote seeded samples (Brilliant=${payload.Brilliant.length}, Great=${payload.Great.length}, Miss=${payload.Miss.length}) to ${sampleOut}.\n`,
    )
  } else {
    console.log(JSON.stringify(payload, null, 2))
  }
}

// ---------- examples ----------
if (exampleKind) {
  const slowSet = new Set(
    all.filter(
      ({ m }) =>
        m.winBefore > 99 && m.winAfter > 97 && ['Inaccuracy', 'Mistake', 'Blunder', 'Miss'].includes(m.label),
    ),
  )
  const pick: Record<string, (x: (typeof all)[number]) => boolean> = {
    Great: ({ m }) => m.label === 'Great',
    Brilliant: ({ m }) => m.label === 'Brilliant',
    Miss: ({ m }) => m.label === 'Miss',
    SlowMate: (x) => slowSet.has(x),
  }
  console.log(`## Examples: ${exampleKind}\n`)
  for (const { r, m } of all.filter(pick[exampleKind] ?? (() => false))) {
    const extra =
      exampleKind === 'Great' ? ` (${classifyGreatStructure(r, m)}, gap ${m.gap?.toFixed(0)})` : ''
    console.log(
      `- ${r.headers.Site ?? ''} ${moveName(m)} ${m.label as Label}${extra}: win ${m.winBefore.toFixed(0)}% → ${m.winAfter.toFixed(0)}%, best ${m.bestSan} — \`${fenBefore(r, m)}\``,
    )
  }
}
