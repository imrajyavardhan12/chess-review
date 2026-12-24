# Game corpus

`lichess-40.pgn`: 40 rated games (bullet to classical, rated 1546 to 3101) from the
[Lichess open database](https://database.lichess.org/), which is released under CC0. They were taken
deterministically (every 97th eligible game) from the games behind the first 50,000 puzzles of the
Lichess puzzle database, so they contain real mistakes. Player names are replaced by "White" and
"Black"; the `Site` header links each game.

Used by `scripts/review-games.ts` to measure the review rules and the tactic explanations on real
games. It is not shipped with the app.

`lichess-audit-200.pgn`: 200 more rated games (rated 1506 to 2776; 2 bullet, 67 blitz, 127 rapid, 4
classical) from the same source, taken the same deterministic way (every 250th eligible game, starting
at the 14th, skipping the 40 above), with at least 15 moves each. Used with `lichess-40.pgn` by the
label audit (`docs/label-audit.md`).

`audit-2-manifest.json`: reproducible manifest for the 1,000-game round-2 label-audit corpus
(`docs/label-audit-2.md`), stratified across five rating bands (`<1200`, `1200–1599`, `1600–1999`,
`2000–2399`, `2400+`) and four time controls (`bullet`, `blitz`, `rapid`, `classical/daily`) from the
first 48 MiB of `lichess_db_standard_rated_2025-01.pgn.zst` (CC0), plus a 100-game stratified
stability subset. The PGNs are kept out of git in `cache/` and rebuilt with `pnpm build-audit-corpus --verify`.
