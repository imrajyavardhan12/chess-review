# chessreview

Chess game review that runs entirely in your browser: move labels (brilliant, great, book, best … blunder,
miss), accuracy, a win-chance graph, accuracy by phase and a plain-language summary. Stockfish runs in Web
Workers on your own CPU, so there is no server, no account, and your games never leave your device.

Import games from a chess.com or Lichess username, or paste any PGN. "Review all new games" queues every
unreviewed game in the list; the queue keeps going if you leave the page and picks up again after a
reload. From the Report tab you can copy a **share link** (the whole review compressed into the URL
fragment, opening instantly on another device with no server and no engine run), download an annotated
PGN (labels as NAGs, `[%eval]` and `[%clk]` comments), or download a review file to open elsewhere.

<p>
  <img src="docs/screenshots/home.png" alt="The home page: a headline, a sample win-chance trace with three blunders flagged, and a username box" width="800">
</p>
<p>
  <img src="docs/screenshots/review.png" alt="A review: the board at a mistake with the tactic explained, clocks on each player, the move list and each player's accuracy" width="800">
</p>
<p>
  <img src="docs/screenshots/games.png" alt="The game list, grouped by day, with result, accuracy and a small trace for each reviewed game" width="390">
  <img src="docs/screenshots/insights.png" alt="Insights: accuracy, record and errors per 100 moves, accuracy over time, errors by phase and openings" width="390">
</p>
<p>
  <img src="docs/screenshots/review-dark.png" alt="The same review in the dark theme" width="390">
  <img src="docs/screenshots/review-mobile.png" alt="The review on a phone" width="150">
  <img src="docs/screenshots/settings.png" alt="The settings panel: theme, analysis depth and board colours" width="190">
</p>

Regenerate these with `pnpm build && pnpm screenshots`; they are real output of the app, not mock-ups.

## Develop

    pnpm install
    pnpm dev             # http://localhost:5173
    pnpm check           # types, lint, formatting, unit + integration tests
    pnpm e2e             # builds, then runs the browser tests against the production build
    pnpm budget          # after a build: checks the download stays within its size budget
    pnpm screenshots     # after a build: regenerates the pictures in docs/screenshots

Requires Node 22+ and pnpm 10 (`corepack enable` picks up the version pinned in `package.json`).
`pnpm install` fetches the Stockfish WASM build (the `stockfish` package's postinstall, the only
dependency build script allowed in `pnpm-workspace.yaml`); `predev` and `prebuild` copy it into
`apps/web/public/engine`. The first time you run the browser tests, install Chromium with
`pnpm --filter @chessreview/web exec playwright install --with-deps chromium`.

## How it is organised

| Path               | What                                                                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core`    | Pure review logic: rules, accuracy, phases, opening book. Runs anywhere.                                                                |
| `packages/engine`  | UCI client, Web Worker and Node transports, parallel engine pool.                                                                       |
| `apps/web`         | React app, services layer (chess.com, storage, review queue), e2e tests.                                                                |
| `reference/python` | Original implementation, kept as the test oracle for `core`.                                                                            |
| `docs/`            | [Architecture](docs/ARCHITECTURE.md), [decision records](docs/adr/README.md), [deployment](docs/DEPLOY.md), [roadmap](docs/ROADMAP.md). |

## How moves are labelled

Win chance comes from the engine evaluation (the Lichess formula). A move is labelled by how much win chance
it gave up:

| Label                          | Rule                                                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| Brilliant                      | the best move, gives up 2+ pawns by exchange, beats runner-up by 4%+, contested (25–75%), not a recapture                      |
| Great                          | the best move, runner-up 20%+ worse, contested (25–75%), not a recapture, obvious capture (2+ pawns), or 1–2 move check escape |
| Book                           | the position is on a known opening line                                                                                        |
| Best / Excellent / Good        | engine's choice / gave up up to 2% / up to 5%                                                                                  |
| Inaccuracy / Mistake / Blunder | gave up up to 10% / 20% / more                                                                                                 |
| Miss                           | a mistake or blunder right after the opponent made one (10%+), staying at least even and not hanging material                  |

For mistakes, blunders, misses, great and brilliant moves the review also says _why_, when the
engine's own lines show it: a piece left hanging, a fork, pin, skewer, discovered attack, trapped
piece or overloaded defender, a missed or allowed mate, a recapture, or the material a line wins. The
squares involved are ringed on the board and the best line is shown in full. When no tactic can be
confirmed from the engine's lines, the review says only what the move cost. For what the numbers mean and how far to trust them, see
[Reading a review](docs/reading-a-review.md).

Click any move of the best line to step through it, or move a piece on the board to explore your
own ideas: the engine evaluates each position live. Exploring never changes the stored review.

**Insights** (linked from the home page) sums up every game reviewed on your device for one player:
accuracy over time, errors per 100 moves by phase, the tactics behind your mistakes, and your results
by opening and time control. It is computed in your browser from your stored reviews.

**Train** turns your own mistakes into puzzles. After a game is reviewed, each mistake that cost 20 or more
points of win chance is searched again, deeper; it becomes a puzzle only if one move was clearly the best
and nothing else came close. You find the move by dragging a piece or typing it (`Nxd5`). Puzzles you
answer come back later, after a day, three days, a week, until you solve them. Everything stays in your
browser by default; use **Settings → Manage data** to export a full **backup** (all stored reviews and
Train progress) and restore it in another browser or on another device.

Sites that host the full Stockfish network can offer an **accurate engine** as a one-time 99 MB
download (Settings → Engine), which matches desktop Stockfish exactly; see `docs/DEPLOY.md`.

When the PGN carries clock times (chess.com and Lichess exports do), each move shows how long it took,
and the Report tab graphs both clocks and counts the errors made in time trouble (under a tenth of the
starting time, at most two minutes) against the rest.

These are heuristics, not chess.com's proprietary rules, so labels differ from theirs. The rating shown in the
Report tab is a rough estimate from average centipawn loss, not a calibrated rating.

## Browser support

**Safari / iOS 16.4+**, **Chrome or Edge 111+**, and **Firefox 121+** with WebAssembly, Web Workers, and
`crypto.subtle` (HTTPS or `localhost`) enabled. Core reviews also work back to Safari 16.0 / Firefox 102
without share links or minor hover/picker styling; on iPhone and iPad, Lockdown Mode disables WebAssembly
unless this site is excluded (saved reviews, Insights, Train browsing and shared links still work without
the engine).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the checks to run, where code goes, and the procedure for
changing a review rule. Changes are listed in [CHANGELOG.md](CHANGELOG.md); to report a vulnerability,
see [SECURITY.md](SECURITY.md).

## Licence

GPL-3.0-or-later (see `LICENSE`). The bundled engine is Stockfish.js by Nathan Rugg and Chess.com, LLC, built from
Stockfish by the Stockfish developers, also GPL-3.0. Opening data: [lichess-org/chess-openings](https://github.com/lichess-org/chess-openings), CC0.
