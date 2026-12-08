# ADR 0011: Serverless share links in the URL fragment

Status: accepted

## Context

Reviews live in IndexedDB on the device that ran Stockfish. Sharing one with a friend or coach
required downloading a `.chessreview.json` file and sending it as an attachment. Adding a server to
host shared links would violate the core constraint (no backend, no accounts, nothing uploaded).

## Decision

- **Encode only what `buildReview` needs, not the full `Review` JSON.** A stored `Review` is ~35 KB
  because it repeats every FEN, move summary and accuracy rollup. `packSharePayload` in
  `packages/core/src/share.ts` keeps only `{ v: 1, av: ANALYSIS_VERSION, p: pgn, s: [depth, nodes,
hashMb, engine], e: [[cp, mate, pv, best?]], g?: { moveIndex: gap } }`. On the recipient's device,
  `unpackSharePayload` validates every field strictly, inverts `gap` through the logistic win-chance
  function to recover `secondCp`, runs `buildReview(parseGame(pgn), records, book, settings)`, and
  computes the exact same `reviewKey(pgn, settings)` id—with zero Stockfish runs.
- **Compress with browser-native `deflate-raw` in the URL fragment.** `apps/web/src/services/share.ts`
  pipes the UTF-8 JSON through `CompressionStream('deflate-raw')` and encodes it as base64url in
  `#/share/<token>[?ply=<n>]`. Because fragments are never sent in HTTP requests, nothing touches a
  server or proxy log. Measured on the 200-game Lichess corpus: a 37-ply game is ~840 chars, a 77-ply
  game is ~1.4 KB, and a 144-ply game is ~2.35 KB.
- **Hard caps against hostile links.** Tokens longer than 16,384 characters are refused up front;
  decompression streams through a bounded reader that cancels immediately above 512 KB to block
  deflate zip-bombs.
- **Lazy-loaded codec on both ends.** Both `SharePage` and `Copy share link` dynamically import
  `services/share.ts` (compression and payload codec) on demand, keeping the codec out of the entry bundle.
- **Explicit save.** Opening a shared link does not write to IndexedDB automatically; the recipient
  views it immediately and can click "Save to this device" to store it under its canonical review id.

## Alternatives considered

- **Compressing the full `.chessreview.json`:** ~4–5× larger URLs (~6–10 KB for a normal game),
  breaking messaging apps and exceeding safe URL limits on long games.
- **Encoding only the PGN and re-analysing on open:** Short links, but forces every recipient to
  burn 30–60 s of CPU waiting for Stockfish before seeing the game.
- **A third-party paste/shortener API:** Violates the zero-backend, zero-third-party-API rule and
  the strict CSP.

## Consequences

- Links are completely self-contained and work offline once the app shell is cached.
- Links from `ANALYSIS_VERSION >= 4` (which carry `evals`, `lines`, and `gap`s) are rebuilt in place under
  the current rules via `buildReview`; only pre-v4 or future-version links are refused.
- Extremely long games (>16 KB compressed, roughly 400+ moves) fall back cleanly to downloading the
  Review file.

## Evidence

- Core unit tests (`packages/core/test/share.test.ts`): exact round-trip identity (id, labels,
  accuracy, counts, phases, rating estimates, lines, gaps) across all golden fixtures including
  Opera Game, Kasparov–Topalov, promotions, en passant, castling, stalemate, empty PVs and clocks.
- Web service tests (`apps/web/test/share.test.ts`): real `CompressionStream`/`DecompressionStream`
  round-trip, truncated/corrupt token rejection, and a 600 KB deflate zip-bomb stopped in <5 ms.
- End-to-end (`apps/web/e2e/share.spec.ts`): copy link at a specific move (`?ply=10`), open in a
  fresh browser context with zero `/engine/` requests, WCAG 2.1 AA axe checks in light and dark
  themes, 390 px phone layout check, and "Save to this device" persistence across reload.
