# Changelog

Notable changes, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/);
versions are the root `package.json` version. A change to the review rules also bumps
`ANALYSIS_VERSION`, which re-analyses stored games; such entries say so.

## Unreleased

### Added

- An instant sample review at `#/sample` (Kasparov vs Topalov, 1999) delivered through the existing
  zero-engine share-token path so first-time visitors can explore a complete review immediately — offline
  and in iOS Lockdown Mode — without waiting for Stockfish or writing to IndexedDB until saved. The home
  page trace now shows the same game with Kasparov's three Brilliant sacrifices flagged and opens
  `#/sample` from both the trace and an **Open this sample review** link.

## 0.6.1 - 2026-12-27

No re-analysis: stored reviews keep their labels.

### Fixed

- The app now works when the browser blocks WebAssembly, as iOS Lockdown Mode does. Previously it failed
  as soon as a review started. Now it loads normally, shows a notice on Home with the steps to exclude the
  site from Lockdown Mode, and explains in place why a new review, live evaluation, Train check or engine
  download can't run. Saved reviews, Insights, Train browsing and shared links keep working. Checked on a
  real iPhone with Lockdown Mode on; with the site excluded, a Standard review finished in 8:43.
- Documented the browser support floor (Safari / iOS 16.4+, Chrome or Edge 111+, Firefox 121+) in the
  README and `docs/ARCHITECTURE.md`.

### Added

- A quiet **Label looks wrong?** link under each move's explanation. It opens a prefilled GitHub issue
  with only the label, the move, the engine's best move, the position (FEN) and the app and analysis
  versions: never the PGN, player names, ratings, links or clocks.

## 0.6.0 - 2026-12-25

Upgrading: stored reviews, unfinished requests, backups, review files and share links from 0.5.0 (analysis
versions 4–6) are re-labelled once in place under the v7 Brilliant, Great and Miss rules on first load, with
no engine re-analysis.

### Changed

- Tightened the **Brilliant**, **Great**, and **Miss** rules (`ANALYSIS_VERSION` 6 → 7,
  [ADR 0013](docs/adr/0013-label-rules-v7.md), validated in [docs/label-rules-v7.md](docs/label-rules-v7.md)):
  - **Brilliant** now requires the engine's top move (`is_best`), excludes recaptures, applies in contested
    positions (`25–75%` win chance, matching Great), and requires beating the runner-up by at least `4%`
    of win chance (`123 → 31` across the 1,000-game corpus).
  - **Great** now excludes obvious captures of hanging pieces (`see >= 2`) and check escapes with 2 or fewer
    legal moves (`912 → 694` across the corpus).
  - **Miss** now excludes moves that hang 2 or more pawns on their own destination square (`see <= -2`),
    leaving them as Mistake or Blunder (`878 → 862` across the corpus).
  - Stored v4, v5, and v6 reviews, unfinished requests, Train puzzle labels, backups, `.chessreview.json`
    files, and `#/share/` links rebuild in place to v7 with zero Stockfish runs and preserve `#/review/<id>`
    link aliases (IndexedDB stays at v4).

## 0.5.0 - 2026-12-24

Upgrading: stored reviews, unfinished requests, backups, review files and share links from 0.4.0 are
re-labelled in place under the new Miss rule on first load, with no engine re-analysis. Open tabs on the
old version must be closed or reloaded for the database upgrade to finish.

### Fixed

- Fixed the win-chance graph height and axis labels (`↑ White ahead` at the top, `↓ Black ahead` at the
  bottom on both the home sample and review graphs), kept at least three move rows and the board controls
  visible alongside long desktop explanations, fixed games without clocks rendering `NaN min` / `0 min`,
  stopped Train's daily counter from counting a missed puzzle twice, deduplicated overlapping review starts
  so Cancel stops everything cleanly, and made review keyboard shortcuts ignore open dialogs and work with
  Caps Lock on (#32).
- Fixed engine teardown and review lifecycle races (cancelling, deleting, clearing, or importing while a
  review is starting, opening, or running; resetting worker crash retries after recovery; rejecting
  in-flight searches immediately on dispose), cleared stale live-evaluation scores after an engine error,
  classified classical multi-move controls like `40/7200` as Classical while keeping `1/86400` Daily, sorted
  undated Insights games by review time, revalidated precached service worker files with `cache: 'no-cache'`,
  deduplicated accurate-engine blob URL creation, surfaced `ReviewFileError` on malformed v4+ imports without
  blaming book download errors on the file, and awaited IndexedDB v3 metadata backfill while skipping corrupt
  legacy records (#33).
- Shut down Stockfish workers cleanly on `pagehide` so reloading mid-analysis does not log spurious worker
  teardown errors in Safari/WebKit while keeping pending requests ready to resume.
- Tightened `zwischenzug` detection (requiring a distinct, already-poised recapturer and excluding mating
  blows) after benchmarking all 12 tactical detectors on 50,000 CC0 Lichess puzzles, lifting `zwischenzug`
  tag agreement from 11.1% to 48.2% and recall from 2.1% to 16.6% ([ADR 0001](docs/adr/0001-tactic-explanations.md)).

### Changed

- Tightened the **Miss** rule (`ANALYSIS_VERSION` 5 → 6, [ADR 0012](docs/adr/0012-miss-rule.md)): a Mistake or
  Blunder after an opponent's error now becomes a Miss only if the player is still at least even afterwards
  (`winAfter >= 50`); otherwise it keeps its Mistake or Blunder label. Stored v5 reviews, unfinished requests,
  Train puzzle labels/tactics, backups, review files, and share links upgrade in place with zero Stockfish runs,
  and IndexedDB schema v3 → v4 keeps old `#/review/<id>` link aliases (cleared on deletion) with a live
  startup progress banner when upgrading many reviews.
- Rebuild v4+ reviews in place under current `ANALYSIS_VERSION` rules (with zero Stockfish runs) across
  IndexedDB startup migration, full device backup restore, single-review `.chessreview.json` import, and
  share links — re-keying `reviews`, `meta`, and linked Train puzzle `gameId`s instead of discarding
  older-version reviews. Only pre-v4 reviews (which lacked engine lines) are skipped or pruned.
- Run the Playwright e2e suite across Chromium, Firefox, and WebKit in CI with `retries: 0`, and set root
  `engines.node` to `>=22` to match the README, CONTRIBUTING, and CI.

## 0.4.0 - 2026-12-07

### Added

- Deterministic tactic & endgame explanations for six new motifs — **deflection**, **decoy**,
  **interference**, **in-between move (zwischenzug)**, **king opposition** (direct and distant), and
  **the rule of the square** — computed at read time from stored engine lines (no `ANALYSIS_VERSION` bump)
  with full Insights and Train topic labels.
- Opening repertoire view & interactive Insights filters: filter Insights by colour (`As White` / `As Black`),
  time control, and date range (`All time` / `Last 30 days` / `Last 90 days`), and inspect your opening
  repertoire split by colour with average book-exit move, out-of-book win chance, and direct move deep-links
  (`#/review/<id>?u=<player>&ply=<n>`) into each opening's costliest mistake.
- Serverless share links (`#/share/<token>[?ply=<n>]`): copy a link from any review's Report tab to share
  the complete review (including move labels, tactic lines, clocks, and optional move deep-link) compressed
  in the URL fragment with `deflate-raw` (~1.4 KB for a typical 40-move game). Opens instantaneously on any
  device with zero Stockfish runs and zero server, with a one-click "Save to this device" action
  ([ADR 0011](docs/adr/0011-share-links.md)).
- Deterministic single-position evaluation cache in IndexedDB (`evals` store, capped at 2,000 entries) so
  repeated opening positions across batch reviews and Train puzzle verification reuse bit-identical Stockfish
  results without re-searching.
- Full device backup & restore (`Settings → Data → Manage data`): export and restore all reviews and Train
  spaced-repetition progress as a single `.json` file (merging puzzle attempts without losing newer practice
  and skipping older-version reviews while preserving puzzles), clear the position cache, or wipe device data.
- Remove a single stored review from its Report tab (`Remove from this device`).

### Changed

- Lazy-loaded the Review and Share routes alongside Insights and Train (plus `sideEffects: false` on
  `@chessreview/core`, lazy `PuzzleService`, and a route error boundary for failed chunk loads), cutting
  the initial entry script from 144.6 KB to 104.7 KB gzip (-28%) and tightening the entry bundle budget
  from 145 KB to 120 KB gzip.
- IndexedDB schema v2 → v3 adds a lightweight `meta` store backfilled automatically on upgrade. The game list,
  Train player picker, Insights, and puzzle sync now read lightweight metadata and load one review at a time
  instead of deserializing every full review blob into memory.

## 0.3.0 - 2026-12-06

### Added

- Deep-linking directly to a move in a review (`#/review/<id>?ply=<n>`), used by Train's "Open the game"
  link so it lands straight on the mistake.
- Practise a tactic from Insights: each tactic in "What your errors had in common" links to Train, which then
  asks only the puzzles of that tactic, on the side you were on (allowed or missed), for that player, and says
  when there are none. Puzzles made earlier get their side from their game's review the next time Train opens;
  one whose game is no longer stored stays out of the side-specific focus until it is reviewed again.
- Train shows how far today's set is ("3 of 8 today"): puzzles answered since midnight against what is still
  to ask, up to a soft goal of 10. The design is recorded in [ADR 0010](docs/adr/0010-train-puzzles.md).
- Tactic explanations: each mistake, miss, great and brilliant move says why, from the engine's own
  line (forks, pins, skewers, discovered attacks, hanging and trapped pieces, overloaded defenders,
  back-rank mates). Reviews store the engine's principal variation, so `ANALYSIS_VERSION` 3 → 4
  re-analyses stored games.
- Step through the engine's best line, and explore any position with a live engine.
- An optional full-strength Stockfish 19 engine, downloaded on request (99 MB, verified by size and
  SHA-256) where a deployment hosts it.
- Train: puzzles made from your own mistakes. A mistake that cost 20 or more points of win chance becomes a
  puzzle when a deeper search confirms that one move was clearly the best and no other move came close. You
  answer on the board or by typing the move, and answered puzzles come back on a schedule (a day, three
  days, a week and so on) until they stick. Puzzles and progress stay in this browser, with their own copy
  of the position, so they outlive the game they came from.
- Insights across every game reviewed on the device: accuracy over time, by colour, opening and
  time control, and the tactics most often missed.
- Clock analysis: time spent per move, time trouble, and the mistakes made in it.
- Lichess import, reviewing a whole month at once, and exporting reviews as annotated PGN or JSON
  (and importing the JSON back).
- Offline use after the first visit, an accessible board and graph for screen readers, full keyboard
  operation, fewer engine workers on low-memory devices, and an estimate of the time left.
- Contributor docs, issue and pull request templates, a bundle-size budget in CI.
- A label audit over 240 real games (`pnpm label-audit`, `docs/label-audit.md`).

### Changed

- A new look, "Scorebook" ([ADR 0009](docs/adr/0009-scorebook-redesign.md)): hairline rules instead of cards,
  monospace numbers, heavier headlines, a full-width trace on the home page and under every review, and a
  near-black green dark theme. The game list gets filters (all, reviewed, not reviewed, wins, losses) and a
  yellow "Review all" action, Train shows where in your game each puzzle came from, and the settings panel
  has a header and a close button. A new board colour, Sage, is the default; Slate, Green and Brown remain.
- The stylesheet budget moves from 8 to 9 KB gzipped (the redesign is 8.2 KB).
- A redesigned interface ([ADR 0008](docs/adr/0008-visual-design-system.md)): a home page led by a real
  win-chance trace, a shared header, one settings panel (theme, analysis depth, engine, board colours) in place
  of three selects, a game list grouped by day with result pills and accuracy bars, a review panel where the
  explanation comes first and the move you are on is highlighted in yellow, clocks on the player tags, an
  insights dashboard with headline figures and stacked error bars, and a dark theme defined once with
  `light-dark()`.
- The move list scrolls itself instead of scrolling the whole page.
- `pnpm screenshots` regenerates the README pictures from the real app.
- A recapture is no longer labelled Great (it is Best): half of all Great moves were simply taking
  back a piece. `ANALYSIS_VERSION` 4 → 5 re-analyses stored games. See `docs/label-audit.md`.
- npm → pnpm workspaces.
- CI runs on `ubuntu-24.04` with current major versions of its actions.

### Fixed

- Completing batch reviews or changing analysis settings no longer re-fetches chess.com or Lichess over the
  network; local review summaries refresh from IndexedDB only.
- Hardened `importJson` validation for untrusted review files (`lines`, `counts`, `phases`, and per-move
  fields).
- Fixed an async unsubscribe race in `ReviewService.subscribe` and bounded in-memory completed review
  caching to 16 entries (LRU).
- Bound the Review keyboard shortcut listener once per mount via `useEffectEvent` instead of re-binding on
  every render.
- A name clash between `Insights.tsx` and `insights.ts` that broke the build on macOS and Windows; CI now
  fails on any two files that differ only by case.
- Pressing Load games again now fetches the latest games (it used to do nothing for the same user, and the
  browser could serve a minute-old list).

## 0.2.0 - 2026-10-05

### Added

- The whole review runs in the browser: Stockfish 19 (lite, WASM) in a pool of Web Workers, the
  analysis ported from Python to TypeScript and checked against Python-generated golden fixtures.
- Brilliant, Great, Book and Miss labels; a report tab with accuracy by phase and a rating estimate.
- Dark mode, board themes, a one-screen review layout, a richer game list.
- Reviews stored in IndexedDB and resumed after a reload.
- A strict Content-Security-Policy, end-to-end tests under it, CI, and the GPL-3.0-or-later licence.

## 0.1.0

- A command-line and local web review of chess.com games, analysed by a native Stockfish (Python).
