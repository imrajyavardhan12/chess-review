# Label audit, round 2

Measured audit of move labels across **1,000 real Lichess games (75,275 moves)** spanning five rating bands (`<1200` to `2400+`) and four time controls (`bullet`, `blitz`, `rapid`, `classical/daily`), plus a **100-game (7,832-move) stability study** comparing the default preset/engine against both the `deep` preset and the 99 MB full NNUE engine, and a **150-position seeded precision audit** (50 Brilliant, 50 Great, 50 Miss).

This document is measurement and proposals only: no review rule, threshold, `ANALYSIS_VERSION`, or golden fixture was changed.

## Method & reproducible corpus

- **Source:** [Lichess open standard rated database](https://database.lichess.org/) (CC0-1.0), exact file `https://database.lichess.org/standard/lichess_db_standard_rated_2025-01.pgn.zst`, fixed byte prefix `0..50,331,647` (48 MiB, SHA-256 `4ff622c7d280…` recorded in manifest).
- **Manifest:** [`data/corpus/audit-2-manifest.json`](../data/corpus/audit-2-manifest.json) (all 1,000 game ids, strata counts, 100-game stability subset ids, prefix SHA-256, and normalized PGN SHA-256 `d5b8d2c41f8e…`). The PGNs stay out of git in `cache/`.
- **Selection rule (`scripts/build-audit-corpus.ts`, seed `20261224`, subset seed `20261225`):** Decompress the 48 MiB prefix via `zstd -dc`, drop the trailing partial record (`156,591` complete games scanned, `124,906` eligible), filter to `Rated` standard games with result `1-0`, `0-1`, or `1/2-1/2`, `>= 15` full moves (`>= 30` plies), and both players in the same rating band. Reservoir-sample (`Mulberry32`) per `(rating band × time control)` cell, validate with `parseGame`, and allocate `200` games per rating band (`50` per time control, redistributing rare-cell shortfalls such as `2400+ classical/daily` round-robin within the same rating band). Player names are anonymized to `"White"` / `"Black"`; `[%eval]` tags are stripped while `[%clk]` clocks are preserved.
- **Rebuild & verify:**
  ```bash
  pnpm build-audit-corpus --verify
  pnpm review-games cache/audit-2.pgn cache/audit-2-standard.ndjson --preset standard --engine lite-single --workers 8 --concurrency 3
  pnpm review-games cache/audit-2-stability-100.pgn cache/audit-2-stability-full.ndjson --preset standard --engine single --workers 8 --concurrency 3
  pnpm review-games cache/audit-2-stability-100.pgn cache/audit-2-stability-deep.ndjson --preset deep --engine lite-single --workers 8 --concurrency 2
  pnpm label-audit cache/audit-2-standard.ndjson --compare cache/audit-2-stability-deep.ndjson --sample 50 --seed 20261224
  ```
- **Engine, rules & wall times (Apple Silicon 8-core Mac, Node 24, `ANALYSIS_VERSION` 6):**
  - **Main corpus (1,000 games, 75,275 moves):** default `standard` preset (`depth 16`, `1,500,000` nodes, `16 MB` hash) with default shipped engine `stockfish-19-lite-single` (`--workers 8 --concurrency 3`): **8,338.1 s** (`2h 18m 58s`, `8.34 s/game`).
  - **Stability subset — full engine (100 games, 7,832 moves):** `standard` preset with `stockfish-19-single` (99 MB NNUE, `--workers 8 --concurrency 3`): **1,112.3 s** (`18m 32s`, `11.12 s/game`).
  - **Stability subset — deep preset (100 games, 7,832 moves):** `deep` preset (`depth 20`, `6,000,000` nodes) with `stockfish-19-lite-single` (`--workers 8 --concurrency 2`): **3,521.0 s** (`58m 41s`, `35.21 s/game`).

### Corpus composition (games)

| Rating band |  Bullet |   Blitz |   Rapid | Classical / Daily | Total games | Total moves |
| ----------- | ------: | ------: | ------: | ----------------: | ----------: | ----------: |
| `<1200`     |      57 |      56 |      56 |                31 |         200 |      12,866 |
| `1200–1599` |      50 |      50 |      50 |                50 |         200 |      13,251 |
| `1600–1999` |      50 |      50 |      50 |                50 |         200 |      15,032 |
| `2000–2399` |      59 |      59 |      58 |                24 |         200 |      15,364 |
| `2400+`     |      88 |      88 |      23 |                 1 |         200 |      18,762 |
| **All**     | **304** | **303** | **237** |           **156** |   **1,000** |  **75,275** |

---

## 1. Label distributions & sanity checks

### Per 100 moves by rating band (`standard` / `stockfish-19-lite-single`)

| Label                 |      All |  `<1200` | `1200–1599` | `1600–1999` | `2000–2399` |  `2400+` | Total count |
| --------------------- | -------: | -------: | ----------: | ----------: | ----------: | -------: | ----------: |
| Brilliant             |     0.2% |     0.1% |        0.1% |        0.1% |        0.1% |     0.3% |         123 |
| Great                 |     1.2% |     0.9% |        1.2% |        1.2% |        1.4% |     1.2% |         912 |
| Book                  |     7.0% |     6.5% |        6.7% |        6.8% |        7.5% |     7.2% |       5,253 |
| Best                  |    35.0% |    30.2% |       32.2% |       34.2% |       35.9% |    40.2% |      26,317 |
| Excellent             |    26.0% |    27.6% |       24.8% |       25.7% |       23.8% |    28.0% |      19,586 |
| Good                  |    12.2% |    12.0% |       12.9% |       12.7% |       13.1% |    10.4% |       9,192 |
| Inaccuracy            |     8.7% |     9.3% |        9.9% |        9.5% |        9.1% |     6.6% |       6,541 |
| Mistake               |     4.7% |     5.6% |        5.6% |        4.8% |        4.8% |     3.2% |       3,561 |
| Miss                  |     1.2% |     1.7% |        1.5% |        1.1% |        1.1% |     0.7% |         878 |
| Blunder               |     3.9% |     6.1% |        5.1% |        3.8% |        3.1% |     2.2% |       2,912 |
| _Moves (denominator)_ | _75,275_ | _12,866_ |    _13,251_ |    _15,032_ |    _15,364_ | _18,762_ |    _75,275_ |

### Per 100 moves by time control (`standard` / `stockfish-19-lite-single`)

| Label                 |      All |   Bullet |    Blitz |    Rapid | Classical / Daily |
| --------------------- | -------: | -------: | -------: | -------: | ----------------: |
| Brilliant             |     0.2% |     0.1% |     0.2% |     0.2% |              0.1% |
| Great                 |     1.2% |     0.9% |     1.4% |     1.2% |              1.3% |
| Book                  |     7.0% |     6.6% |     6.8% |     7.3% |              7.5% |
| Best                  |    35.0% |    33.1% |    36.7% |    35.0% |             35.1% |
| Excellent             |    26.0% |    26.3% |    25.5% |    26.9% |             25.4% |
| Good                  |    12.2% |    13.3% |    11.5% |    11.9% |             11.8% |
| Inaccuracy            |     8.7% |     9.2% |     8.5% |     8.5% |              8.7% |
| Mistake               |     4.7% |     4.9% |     4.7% |     4.6% |              4.4% |
| Miss                  |     1.2% |     1.3% |     1.1% |     1.0% |              1.3% |
| Blunder               |     3.9% |     4.3% |     3.5% |     3.5% |              4.3% |
| _Moves (denominator)_ | _75,275_ | _21,545_ | _24,556_ | _18,208_ |          _10,966_ |

Note on `classical/daily` blunder rate (`4.3%` vs `3.5%` in rapid/blitz): this is a composition effect, not worse classical play — `classical/daily` contains only 1 game in `2400+` and 24 in `2000–2399`, versus 88 each in `bullet` and `blitz`. Within every rating band, error rates drop monotonically with strength (`Blunder`: `6.1% → 5.1% → 3.8% → 3.1% → 2.2%`; `Best`: `30.2% → 32.2% → 34.2% → 35.9% → 40.2%`).

### Accuracy vs playing strength & results

| Rating band | Player-games | Mean accuracy |
| ----------- | -----------: | ------------: |
| `<1200`     |          400 |          67.9 |
| `1200–1599` |          400 |          72.1 |
| `1600–1999` |          400 |          76.7 |
| `2000–2399` |          400 |          79.8 |
| `2400+`     |          400 |          83.6 |

- Pearson correlation of accuracy with Elo: **`r = 0.38`** (`2,000` player-games).
- Winner vs loser mean accuracy: **`80.0` vs `71.2`**; in **`86.2%` of `937` decisive games** (`808 / 937`) the more accurate player won.

---

## 2. Stability across depth and engine strength (100-game subset, 7,832 moves)

Re-reviewing the 100-game stratified subset (`20` games per rating band) separates **search-depth stability** (`standard` → `deep`, 4× nodes, same `lite-single` engine) from **NNUE-size stability** (`lite-single` 1.7 MB → `single` 99 MB, same `standard` preset).

### Per-label keep rates

| Base label (`standard / lite-single`) | Base count | Kept vs `deep` (depth 20, 6M) | Keep % (`deep`) | Top flip (`deep`) | Kept vs `full` (99 MB NNUE) | Keep % (`full`) | Top flip (`full`) |
| ------------------------------------- | ---------: | ----------------------------: | --------------: | ----------------- | --------------------------: | --------------: | ----------------- |
| Brilliant                             |         19 |                            19 |          100.0% | –                 |                          18 |           94.7% | Best (1)          |
| Great                                 |        106 |                            99 |           93.4% | Best (7)          |                          94 |           88.7% | Best (12)         |
| Book                                  |        542 |                           535 |           98.7% | Inaccuracy (7)    |                         533 |           98.3% | Inaccuracy (9)    |
| Best                                  |      2,793 |                         2,475 |           88.6% | Excellent (259)   |                       2,332 |           83.5% | Excellent (405)   |
| Excellent                             |      2,138 |                         1,576 |           73.7% | Best (283)        |                       1,437 |           67.2% | Best (429)        |
| Good                                  |        931 |                           531 |           57.0% | Excellent (260)   |                         413 |           44.4% | Excellent (345)   |
| Inaccuracy                            |        620 |                           386 |           62.3% | Good (128)        |                         314 |           50.6% | Good (170)        |
| Mistake                               |        311 |                           220 |           70.7% | Inaccuracy (56)   |                         198 |           63.7% | Inaccuracy (64)   |
| Miss                                  |         76 |                            68 |           89.5% | Mistake (4)       |                          64 |           84.2% | Inaccuracy (4)    |
| Blunder                               |        296 |                           278 |           93.9% | Mistake (14)      |                         272 |           91.9% | Mistake (14)      |
| **All moves**                         |  **7,832** |                     **6,187** |       **79.0%** |                   |                   **5,675** |       **72.5%** |                   |

### Stability by rating band and time control

| Slice             | Moves | Exact agreement vs `deep` | Exact agreement vs `full` |
| ----------------- | ----: | ------------------------: | ------------------------: |
| `<1200`           | 1,388 |     1,091 / 1,388 (78.6%) |       985 / 1,388 (71.0%) |
| `1200–1599`       | 1,481 |     1,191 / 1,481 (80.4%) |     1,094 / 1,481 (73.9%) |
| `1600–1999`       | 1,427 |     1,110 / 1,427 (77.8%) |     1,030 / 1,427 (72.2%) |
| `2000–2399`       | 1,461 |     1,140 / 1,461 (78.0%) |     1,052 / 1,461 (72.0%) |
| `2400+`           | 2,075 |     1,655 / 2,075 (79.8%) |     1,514 / 2,075 (73.0%) |
| Bullet            | 1,768 |     1,400 / 1,768 (79.2%) |     1,263 / 1,768 (71.4%) |
| Blitz             | 1,959 |     1,571 / 1,959 (80.2%) |     1,449 / 1,959 (74.0%) |
| Rapid             | 2,308 |     1,810 / 2,308 (78.4%) |     1,659 / 2,308 (71.9%) |
| Classical / Daily | 1,797 |     1,406 / 1,797 (78.2%) |     1,304 / 1,797 (72.6%) |

### Agreement matrix: `standard / lite-single` (rows) vs `deep / lite-single` (cols)

| Base \ Deep | Brilliant | Great | Book |  Best | Excellent | Good | Inaccuracy | Mistake | Miss | Blunder |
| ----------- | --------: | ----: | ---: | ----: | --------: | ---: | ---------: | ------: | ---: | ------: |
| Brilliant   |        19 |     0 |    0 |     0 |         0 |    0 |          0 |       0 |    0 |       0 |
| Great       |         0 |    99 |    0 |     7 |         0 |    0 |          0 |       0 |    0 |       0 |
| Book        |         0 |     0 |  535 |     0 |         0 |    0 |          7 |       0 |    0 |       0 |
| Best        |         0 |    10 |    0 | 2,475 |       259 |   45 |          2 |       2 |    0 |       0 |
| Excellent   |         0 |     0 |    0 |   283 |     1,576 |  255 |         20 |       3 |    1 |       0 |
| Good        |         0 |     0 |    0 |    13 |       260 |  531 |        121 |       5 |    1 |       0 |
| Inaccuracy  |         0 |     0 |    3 |     2 |        24 |  128 |        386 |      64 |   12 |       1 |
| Mistake     |         0 |     0 |    0 |     0 |         2 |    3 |         56 |     220 |    5 |      25 |
| Miss        |         0 |     0 |    0 |     0 |         0 |    0 |          3 |       4 |   68 |       1 |
| Blunder     |         0 |     0 |    0 |     0 |         0 |    0 |          2 |      14 |    2 |     278 |

### Agreement matrix: `standard / lite-single` (rows) vs `standard / single` full NNUE (cols)

| Base \ Full | Brilliant | Great | Book |  Best | Excellent | Good | Inaccuracy | Mistake | Miss | Blunder |
| ----------- | --------: | ----: | ---: | ----: | --------: | ---: | ---------: | ------: | ---: | ------: |
| Brilliant   |        18 |     0 |    0 |     1 |         0 |    0 |          0 |       0 |    0 |       0 |
| Great       |         0 |    94 |    0 |    12 |         0 |    0 |          0 |       0 |    0 |       0 |
| Book        |         0 |     0 |  533 |     0 |         0 |    0 |          9 |       0 |    0 |       0 |
| Best        |         0 |    11 |    0 | 2,332 |       405 |   35 |          7 |       2 |    1 |       0 |
| Excellent   |         0 |     0 |    0 |   429 |     1,437 |  233 |         34 |       2 |    1 |       2 |
| Good        |         0 |     0 |    0 |    32 |       345 |  413 |        133 |       6 |    1 |       1 |
| Inaccuracy  |         0 |     0 |    1 |     9 |        28 |  170 |        314 |      84 |   13 |       1 |
| Mistake     |         0 |     0 |    0 |     1 |         0 |    4 |         64 |     198 |    7 |      37 |
| Miss        |         0 |     0 |    0 |     1 |         0 |    0 |          4 |       4 |   64 |       3 |
| Blunder     |         0 |     0 |    0 |     1 |         1 |    0 |          2 |      14 |    6 |     272 |

**Takeaway:** High-impact labels (`Brilliant` 100%/94.7%, `Blunder` 93.9%/91.9%, `Great` 93.4%/88.7%, `Miss` 89.5%/84.2%) are stable across both depth and NNUE size, and severe cross-tier flips (`Best`/`Excellent` ↔ `Blunder`/`Mistake`) occur on `< 0.1%` of moves (`5 / 7,832` vs `deep`, `8 / 7,832` vs `full`). Almost all churn is single-step boundary jitter between `Best ↔ Excellent ↔ Good ↔ Inaccuracy` (narrow `2%` and `3%` bands), and switching NNUE size (`72.5%`) moves those boundaries slightly more than quadrupling search nodes (`79.0%`).

---

## 3. Known-suspect pattern checks (all 75,275 moves)

| Suspect pattern                                                                             | Count / Denominator |  Rate |
| ------------------------------------------------------------------------------------------- | ------------------: | ----: |
| Great in already-won position (`winBefore > 90%`)                                           |             0 / 912 |  0.0% |
| Great near top of range (`70% <= winBefore <= 75%`)                                         |           100 / 912 | 11.0% |
| Great with single legal move (`legalUci.length === 1`)                                      |             0 / 912 |  0.0% |
| Great that is a recapture (`isRecapture`)                                                   |             0 / 912 |  0.0% |
| Great that is a check escape (`inCheck`)                                                    |           187 / 912 | 20.5% |
| Great that is a 2-legal-move check escape                                                   |            66 / 912 |  7.2% |
| Great where every other move is losing (`secondWin < 25%`)                                  |           658 / 912 | 72.1% |
| Great that is a winning capture (`see >= 2`)                                                |           143 / 912 | 15.7% |
| Great that is a free-piece capture (`see >= 3`)                                             |           128 / 912 | 14.0% |
| Great retreating an attacked non-pawn/non-king piece                                        |           193 / 912 | 21.2% |
| Great capturing the piece the opponent just moved (non-capture)                             |            97 / 912 | 10.6% |
| Great that is mate in 1 (`#`)                                                               |             0 / 912 |  0.0% |
| Brilliant in already-won position (`winBefore > 90%`)                                       |             0 / 123 |  0.0% |
| Brilliant in already-winning position (`80% <= winBefore < 90%`)                            |            42 / 123 | 34.1% |
| Brilliant that is a recapture (`isRecapture`)                                               |             7 / 123 |  5.7% |
| Brilliant that is a capture / trade                                                         |            85 / 123 | 69.1% |
| Brilliant not engine #1 (`0 < loss <= 2%`)                                                  |            17 / 123 | 13.8% |
| Brilliant in `[25%, 75%]` with computed runner-up `gap < 5%`                                |             24 / 57 | 42.1% |
| Brilliant in `[25%, 75%]` with computed runner-up `gap < 10%`                               |             39 / 57 | 68.4% |
| Brilliant in dead-level position (`45–55%` before & after)                                  |            47 / 123 | 38.2% |
| Brilliant where opponent does NOT capture destination in PV                                 |            50 / 123 | 40.7% |
| Brilliant with no net material drop after 4 plies of PV                                     |            87 / 123 | 70.7% |
| Miss with opponent error `< 10%`                                                            |             0 / 878 |  0.0% |
| Miss with borderline opponent error (`10% <= prevLoss < 15%`)                               |           266 / 878 | 30.3% |
| Miss where player gave back more than opponent gave (`loss > prevLoss`)                     |           355 / 878 | 40.4% |
| Miss from already-winning position (`winBefore >= 85%`)                                     |           324 / 878 | 36.9% |
| Miss where `explainReviewMove` reports `perspective === 'allowed'` (self-inflicted blunder) |            57 / 878 |  6.5% |
| Miss from mate-horizon cliff (`mate >= 5` → non-mate `winAfter >= 80%`)                     |             9 / 878 |  1.0% |
| Blunder in already-lost position (`winBefore < 10%` or `< 20%`)                             |           0 / 2,912 |  0.0% |
| Blunder in clearly-losing position (`20% <= winBefore < 30%`)                               |          45 / 2,912 |  1.5% |
| Inaccuracy / Mistake in already-lost position (`winBefore < 10%`)                           |         286 / 7,532 |  3.8% |
| Slow-mate penalty (`winBefore > 99%`, `winAfter > 97%`, labelled error)                     |           0 / 2,779 |  0.0% |
| Winning-position penalty (`winBefore > 90%`, `winAfter > 85%`, labelled error)              |         372 / 8,710 |  4.3% |
| Mate-to-cp horizon cliff errors (losing side `< 20%` → mate)                                |         97 / 75,275 | 0.13% |

---

## 4. Ranked findings & proposals

### Summary of seeded 150-position precision audit

| Label         |  Justified | Questionable |      Wrong | Sample size |
| ------------- | ---------: | -----------: | ---------: | ----------: |
| **Brilliant** | 16 (32.0%) |   11 (22.0%) | 23 (46.0%) |          50 |
| **Great**     | 27 (54.0%) |   16 (32.0%) |  7 (14.0%) |          50 |
| **Miss**      | 39 (78.0%) |    7 (14.0%) |   4 (8.0%) |          50 |

---

### Finding 1 (High) — Nearly half of `Brilliant` moves are false positives because the rule has no alternative-move gap check, allows suboptimal moves, and allows recaptures

- **Pattern:** `Brilliant` currently fires on `loss <= 2 && see <= -2 && wBefore < 90 && wAfter >= 45 && !promotion`. Because it never checks whether a non-sacrificial move is equally good, allows `0 < loss <= 2%`, and omits `!isRecapture`, it awards `Brilliant` to throwing away a full rook in a drawn endgame (`93... Re5 Kxe5`), routine trades in `85–90%` won positions where mundane moves win by the same margin, and recaptures.
- **Frequency:**
  - **23 / 50 (46.0%) wrong** and **11 / 50 (22.0%) questionable** in the seeded sample (only **16 / 50 = 32.0% justified**).
  - Full-engine alternative-move check across the 50 samples showed **16 / 16 justified** Brilliants beat the best alternative by **`>= 7.1%` win chance**, whereas **23 / 23 wrong** Brilliants beat it by **`<= 2.9%`** (13 of them had `gapVsAlt <= 0%`, meaning another move was equal or strictly better). **Caveat (circularity):** because these verdicts were assigned with the best alternative and its win-chance gap in view, this split cannot validate a gap threshold on its own; it motivates testing a gap requirement rather than proving a specific cutoff.
  - Across all 123 Brilliants: **17 / 123 (13.8%)** were not even engine #1 (`loss > 0`); **7 / 123 (5.7%)** were recaptures (`isRecapture`); of the 57 in `[25%, 75%]` with a computed `gap`, **24 / 57 (42.1%)** had `gap < 5%` and **39 / 57 (68.4%)** had `gap < 10%`; **42 / 123 (34.1%)** occurred at `80% <= winBefore < 90%`.
- **Example:** [B42 (`G4FegFwe#186`)](https://lichess.org/G4FegFwe#186) — `8/5k2/8/3N1r2/3K4/8/8/8 b - - 5 93`, `93… Re5` (`Brilliant`, `50.3% → 49.4%`, `loss = 0.9%`, `see = -5`). Black literally hangs their rook in a drawn K+R vs K+N endgame (`94. Kxe5`), while `93… Ke6` keeps the rook at `51.4%`. Also [B15 (`8i99u9Np#76`)](https://lichess.org/8i99u9Np#76), `38… Rxc7` (recapture in a dead draw where `Rd2` is identical `50%`).
- **Action:** **Proposed rule change (needs its own PR, Python first, `ANALYSIS_VERSION` 7):**
  1. Require `isBest` (not `loss <= 2`) and `!isRecapture(prev, mv)`.
  2. Compute the runner-up search (`secondCp`) for candidate sacrifices (`isBest && see <= BRILLIANT_SEE && wBefore < 90 && wAfter >= 45`) even when `wBefore > 75%` (cheap: ~100 positions per 1,000 games), and require a meaningful gap over the best alternative (e.g. `gap >= 5` or `>= 8` win-chance points). Do **not** lower `wBefore < 90` to `75`, because genuine knockout sacrifices after an opponent blunder ([B02 `16. Bxf7+`](https://lichess.org/9WjkvIKm#31), [B26 `21. Nxf7`](https://lichess.org/0E7RcMxK#41), [B37 `41. Rxe4`](https://lichess.org/PU0bQcZJ#81), [B46 `11. Bxf7+`](https://lichess.org/EXh64LBw#21)) sit in `[80%, 90%)` with gaps of `+21%` to `+41%`.
  3. **Required validation in that PR:** because the 50-move split above is partly circular, the rule-change PR must show (a) a fresh seeded sample of Brilliants judged blind to the alternative-move gap, and (b) the full list of all 123 corpus Brilliants the proposed rule would demote or keep so a human can scan it directly.

### Finding 2 (Medium-High) — 14% of `Great` moves are capturing a blatantly hanging piece, and another ~32% are mechanical check escapes or single-square piece retreats

- **Pattern:** Removing recaptures in `ANALYSIS_VERSION` 5 worked (`0 / 912` recaptures). However, the same "forced and obvious, not a find" pattern still fires when (a) the opponent leaves a piece completely hanging (`see >= 3`, like `20… Bxa1` taking an undefended rook or `16… Nxf5` taking a knight just placed en prise), (b) the player is in check with only 2 legal moves (`7… Kh8` when `Rxf7` drops the exchange), or (c) a pawn push attacks a minor piece with only one safe retreat (`7. h5 Bh7`, `8… g5 Bg3`).
- **Frequency:**
  - In the 50-move sample: **7 / 50 (14.0%) wrong** (all 7 were routine captures of hanging pieces with `see >= 2`), **16 / 50 (32.0%) questionable** (mostly 2–4 legal-move check escapes and forced piece retreats), **27 / 50 (54.0%) justified**.
  - Across all 912 `Great` moves: **128 / 912 (14.0%)** are `see >= 3` captures (**143 / 912 = 15.7%** at `see >= 2`); **187 / 912 (20.5%)** are check escapes, of which **66 / 912 (7.2%)** have only **2 legal moves**; **193 / 912 (21.2%)** are non-capture retreats of an attacked piece; **97 / 912 (10.6%)** capture the piece the opponent just moved without capturing.
- **Example:** [G24 (`6kZ0AuFT#40`)](https://lichess.org/6kZ0AuFT#40) — `1q3rk1/p2n1p1p/1pP3p1/1Np5/5P2/1Q2PR2/Pb4PP/R5K1 b - - 0 20`, `20… Bxa1` (`Great`, `see = 5`, `gap = 35.8%`). Taking a completely undefended rook is not a "Great" find. Also [G05 (`deKh6pPr#14`)](https://lichess.org/deKh6pPr#14) — `7… Kh8` (2 legal moves in check).
- **Action:** **Proposed rule change (needs its own PR, Python first):** Exclude obvious free-piece captures (`see >= 3` on a capture, or `see >= 2` when the target piece is undefended) and 2-legal-move check escapes (`inCheck && legalCount <= 2`) from `Great` (they stay `Best`). Keep check escapes with `>= 3` legal moves and attacked-piece retreats alone for now, because several (`G13 Qg4`, `G17 g3`, `G18 Nd5`, `G26 Ke2`) are genuine tactical choices among multiple retreats/blocks.

### Finding 3 (Medium) — `Miss` after ADR 0012 is 78% accurate, but 6.5% are self-inflicted blunders in winning positions

- **Pattern:** ADR 0012 (`winAfter >= 50`) fixed the main failure mode from round 1. However, when a player is already far ahead (`85–95%`) right after an opponent's error and then **hangs a full piece or walks into a tactic themselves**, they still stay `>= 50%` and receive **`Miss`** instead of **`Blunder`** — even when the tactic explainer itself reports `"Leaves the undefended rook on c5: Rxc5 wins it."` (`perspective: 'allowed'`).
- **Frequency:**
  - **57 / 878 (6.5%)** of all `Miss` moves (`57 / 362 = 15.7%` of explained Misses) have `explainReviewMove`'s `perspective === 'allowed'`.
  - In the 50-move sample: **3 / 50 (6.0%)** were self-inflicted blunders (`M02`, `M09`, `M42`) and **1 / 50 (2.0%)** was a mate-horizon artifact (`M40`), leaving **39 / 50 (78.0%) justified** and **7 / 50 (14.0%) questionable**.
- **Example:** [M42 (`5UVh6S94#74`)](https://lichess.org/5UVh6S94#74) — `R7/1p3kp1/2b1p3/2P1R3/p2r4/5PK1/2r3P1/8 b - - 7 37`, `37… Rxc5` (`Miss`, `95.1% → 59.3%`, `loss = 35.8%`). Black hangs a full rook on c5 (`38. Rxc5`), yet receives `Miss` paired with `"Leaves the undefended rook on c5: Rxc5 wins it."`
- **Action:** **Proposed rule change (needs its own PR, Python first):** Do not reclassify a `Blunder` (or `Mistake`) to `Miss` when the played move itself drops material (`see(fenBefore, uci) <= -2` or the move leaves a hanging piece/allows an `allowed` blunder), or cap `Miss` so a move with `loss > prevLoss` that loses more than 25% into a self-inflicted tactical loss stays `Blunder`. (Note: keep `review.ts` independent of the heavy tactic explainer; a pure `see` / `winBefore` / `loss` check in Python + TS is simple and fast.)

### Finding 4 (Low-Medium) — Mate-to-centipawn horizon cliffs create fake `Inaccuracy`, `Mistake`, and `Miss` labels in elementary won/lost endgames

- **Pattern:** `winPercent(MATE_CP)` maps any forced mate (`M1` through `M15`) to `100%` (or `0%` for the losing side), whereas a non-mate `+500` to `+750 cp` score maps to `84%–94%`. When a move crosses the depth-16 mate horizon (for example, `M10` `100%` → `+499 cp` `86.3%`, or `-532 cp` `12.4%` → `-M10` `0%`), the discontinuous `10–15%` jump triggers a spurious `Inaccuracy`, `Mistake`, or `Miss` in an elementary K+R vs K endgame.
- **Frequency:**
  - **22 / 75,275 (0.03%)** moves on the winning side dropped from `mate >= 4` (`100%`) to a non-mate `winAfter >= 80%` and were labelled `Inaccuracy` (15), `Mistake` (4), or `Miss` (3).
  - **97 / 75,275 (0.13%)** moves on the losing side went from non-mate `winBefore < 20%` to forced mate (`0%`) and were labelled `Inaccuracy` (61) or `Mistake` (36).
  - **9 / 878 (1.0%)** of `Miss` moves were mate-horizon drops (`mate >= 5` → non-mate `winAfter >= 80%`).
- **Example:** [M40 (`AmbmVnVp#128`)](https://lichess.org/AmbmVnVp#128) — `4r3/8/3k1K2/8/8/8/8/8 b - - 13 64`, `64… Kd5` (`Miss`, `100% → 86.3%`, `loss = 13.7%`, `"Missed a forced mate in 10, starting with Re5."`). In King + Rook vs bare King, White's `64. Kf6` was labelled `Mistake` (`12.4% → 0%`) and Black's routine winning `64… Kd5` was labelled `Miss`.
- **Action:** **Proposed rule change (low priority, can bundle with a future `ANALYSIS_VERSION` bump):** Either cap non-imminent mate scores (e.g., `|mate| >= 5`) smoothly near `winPercent(900)` (~97%) instead of jumping discontinuously to `100%`, or suppress `Inaccuracy`/`Mistake`/`Miss` when `winBefore >= 90% && winAfter >= 85%` (or `winBefore < 10%`).

### Finding 5 (Low) — Narrow middle-tier thresholds (`Good` 2–5%, `Inaccuracy` 5–10%) flip 38–56% of the time across depth or NNUE size

- **Pattern:** Between `standard / lite-single` and `deep / lite-single` (`7,832` moves), `Good` keeps its label only **57.0%** of the time (`531 / 931`) and `Inaccuracy` **62.3%** (`386 / 620`). Against `standard / single` (99 MB NNUE), those drop to **44.4%** (`413 / 931`) and **50.6%** (`314 / 620`).
- **Frequency:** `Good` + `Inaccuracy` account for **1,551 / 7,832 (19.8%)** of moves in the stability subset and **634 / 1,645 (38.5%)** of all label flips vs `deep` (**824 / 2,157 = 38.2%** vs `full`).
- **Example:** Any position where `loss` sits near `2%`, `5%`, or `10%` — a `0.15`-pawn eval shift flips `Excellent ↔ Good` or `Good ↔ Inaccuracy`.
- **Action:** **No change, here is why:** Almost every flip is a benign single-step shift between adjacent minor categories (`Excellent ↔ Good` or `Good ↔ Inaccuracy`), while severe cross-tier flips (`Best` ↔ `Mistake`/`Blunder`) occur on `< 0.1%` of moves (`5 / 7,832` vs `deep`). Widening thresholds or collapsing `Good` into `Excellent` would reduce granularity on real positional mistakes without improving accuracy or high-impact labels.

### Finding 6 (Low) — Minor penalties in already-decided positions (`winBefore < 10%` or `winBefore > 90% && winAfter > 85%`)

- **Pattern:** `Blunder` never fires when `winBefore < 20%` (`0 / 2,912`, mathematically impossible since `loss <= winBefore`), and `SlowMate` (`99%+ → 97%+`) never fires (`0 / 2,779`). However, `Inaccuracy` still fires on **286 / 7,532 (3.8%)** of moves from already-lost positions (`winBefore < 10%`, e.g., `8% → 1%`), and `Inaccuracy`/`Mistake`/`Miss` fire on **372 / 8,710 (4.3%)** of moves that stay above `85%` from `> 90%` (`326 Inaccuracy`, `29 Mistake`, `17 Miss`, `0 Blunder`).
- **Action:** **No change on its own, here is why:** At `3.8%–4.3%` and `0` Blunders, the noise is mild (mostly `Inaccuracy` on genuinely sloppy moves from `+6` to `+3.5` or `-5` to `-10`), and a big part of the worst cases (`97` lost-side and `22` won-side horizon cliffs) are better solved by Finding 4's mate-cliff fix than by blindly turning off feedback whenever `winBefore > 90%`.

### Finding 7 (Informational) — `Book` moves occasionally flip to `Inaccuracy` on the `BOOK_MAX_LOSS = 5%` boundary

- **Pattern:** **7 / 542 (1.3%)** `Book` moves in the stability subset flipped to `Inaccuracy` at `deep` (**9 / 542 = 1.7%** on `full` NNUE) when a gambit or dubious sideline hovered right around `loss = 5%`.
- **Action:** **No change, here is why:** `98.3%–98.7%` stability is already the highest of any label (other than `Brilliant` at `deep`), and keeping `BOOK_MAX_LOSS = 5%` prevents genuinely bad early blunders that happen to exist in ECO sidelines from being excused as `Book`.

---

## 5. Seeded 150-position precision audit

Seeded with `--sample 50 --seed 20261224` (`10` per rating band where available; `Brilliant` had `8` total in `<1200`, so `1200–1599` and `1600–1999` received `11` each). Every position links to its CC0 Lichess game at the exact ply (`https://lichess.org/<id>#<ply>`). For `Brilliant`, `alt` is the best alternative move and `gap` (`fullWin − altWin`) measured with `stockfish-19-single` at `standard` preset.

**Verdict method.** Every verdict below was assigned by one reviewer (an AI coding agent) reading the position FEN and engine lines—not blind to the rule inputs (including alternative-move gaps) and not yet audited by a human player. Rubric:

- **justified:** the move matches the intended meaning of the label on the engine lines (a real, meaningful sacrifice for `Brilliant`; a non-trivial only move for `Great`; an unpunished opponent error without a self-inflicted blunder or mate-horizon artifact for `Miss`).
- **questionable:** the move meets the literal rule and has some chess merit, but is borderline or mechanically straightforward (modest edge over mundane alternatives or already-winning for `Brilliant`; 2–4 legal-move check escapes, single-square retreats, or routine promotions for `Great`; borderline opponent mistakes or staying overwhelmingly winning for `Miss`).
- **wrong:** the label actively misleads on the engine lines (an unnecessary sacrifice, suboptimal trade, or endgame rook hang for `Brilliant`; taking a blatantly hanging piece for `Great`; a self-inflicted piece hang or mate-horizon artifact for `Miss`).

### 5a. 50 Sampled `Brilliant` moves (`16 justified`, `11 questionable`, `23 wrong`)

| #   | Game (Band)                                                    | Move (Best)           | Win% / Alt gap     | Verdict          | Reason (from engine lines)                                                                                     | FEN before move                                                         |
| --- | -------------------------------------------------------------- | --------------------- | ------------------ | ---------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| B01 | [89ux0r3R#28](https://lichess.org/89ux0r3R#28) (`<1200`)       | `14… Nxf2` (`Nd6`)    | 88.7→88.6 / −0.3%  | **wrong**        | Already 88.7% winning; not best (`Nf6` 91.9% is stronger without sacrificing).                                 | `r2q1rk1/1b1pb1p1/p1n1p1Np/1pp5/4n3/PB1P3P/1PP2PP1/R1BQ1RK1 b - - 1 14` |
| B02 | [9WjkvIKm#31](https://lichess.org/9WjkvIKm#31) (`<1200`)       | `16. Bxf7+` (`Bxf7+`) | 82.2→81.1 / +34.3% | **justified**    | Only winning move (`Bxf7+ Kxf7 Rxa3`); next best `c3` drops to 50.8%.                                          | `3qk2r/5pp1/3p1n1p/1pp1p3/3nP3/r2P3P/B1PB1PP1/R2Q1RK1 w k - 0 16`       |
| B03 | [ajyzPknX#65](https://lichess.org/ajyzPknX#65) (`<1200`)       | `33. Nxa5` (`f5`)     | 47.5→46.5 / −0.2%  | **wrong**        | Not best (`f5` 49.5%); SEE −2 blind spot because `Nc6` is pinned to `Rc8` (`Ne7 Rxc8+`).                       | `2r1k3/8/2n3r1/p2p4/4pP1p/1N6/PP4P1/2R2RK1 w - - 0 33`                  |
| B04 | [pXb5m4sB#9](https://lichess.org/pXb5m4sB#9) (`<1200`)         | `5. Nxe4` (`Nc3`)     | 66.4→65.7 / −1.5%  | **wrong**        | Not best (`Nc3` 72.3% is better); `dxe4` isn't played (`Qg6 Nec3`).                                            | `rnb1kbnr/ppp2ppp/8/3p2q1/2PPp3/8/PP1NPPPP/RNBQKB1R w KQkq - 2 5`       |
| B05 | [2D4TmwnJ#123](https://lichess.org/2D4TmwnJ#123) (`<1200`)     | `62. Bc3+` (`Bc3+`)   | 50.1→50.0 / −2.8%  | **wrong**        | Dead draw simplification (`Kxc3 Rxg8`); `Ke6` is better at 52.8%.                                              | `6r1/6B1/6R1/5K2/1k6/8/8/7r w - - 12 62`                                |
| B06 | [2OXc2NOa#57](https://lichess.org/2OXc2NOa#57) (`<1200`)       | `29. Rxg6+` (`Rxg6+`) | 69.8→72.0 / +42.0% | **justified**    | Only winning exchange sacrifice (`Rxg6+ fxg6 Kxh4`); `Rxf7` loses at 29.4%.                                    | `3r4/ppp2p1p/5Rnk/N3p3/4P2r/2P3K1/PP6/4R3 w - - 6 29`                   |
| B07 | [bnE0Xeva#49](https://lichess.org/bnE0Xeva#49) (`<1200`)       | `25. Bxf7+` (`Ra7`)   | 87.5→88.2 / +1.5%  | **wrong**        | Already 87.5% winning; simple `Rxb8` wins at 90.5%, `Bxf7+` isn't taken (`Kh8`).                               | `1r3rk1/1R3ppp/pp1p4/3B4/PP1p4/3P3P/5P2/5RK1 w - - 2 25`                |
| B08 | [A8XLkXg8#14](https://lichess.org/A8XLkXg8#14) (`<1200`)       | `7… Bxd2+` (`Bxd2+`)  | 88.5→89.3 / +7.1%  | **questionable** | Discovered attack winning `Qa4` (`Bxd2+ Bxd2 Qxa4`), not a sacrifice (SEE −2 blind spot); `Nc5` already 86.3%. | `r1b1k2r/pp1p1ppp/n4n2/8/Qb2q3/8/PPPPNPPP/RNB1KB1R b KQkq - 5 7`        |
| B09 | [DU1s6eMr#50](https://lichess.org/DU1s6eMr#50) (`1200–1599`)   | `25… Bxb4` (`Rh6`)    | 88.0→88.9 / +0.4%  | **wrong**        | Already 88% winning; `Rh6` is 94.3%, and `Bxb4` isn't captured (`Kg2 Ba5`).                                    | `4kb1r/np4p1/2q5/3NpP2/1P5p/5B1P/P4P2/3R2K1 b k - 0 25`                 |
| B10 | [8i99u9Np#113](https://lichess.org/8i99u9Np#113) (`1200–1599`) | `57. Rxf4+` (`Re5`)   | 50.0→50.0 / −0.2%  | **wrong**        | Dead draw liquidating to K vs K (`Kxf4 Kxf2`); `Rf6`/`Re5` draw equally without sacrificing.                   | `8/8/8/5R2/5n2/5k2/5p2/5K2 w - - 4 57`                                  |
| B11 | [cy7uz8I1#80](https://lichess.org/cy7uz8I1#80) (`1200–1599`)   | `40… Rxe3+` (`Rxe3+`) | 49.3→50.0 / +0.5%  | **wrong**        | Dead draw rook swap (`Kxe3 Rxf1`); `Rxf1` directly is identical (49.1%).                                       | `4r3/6k1/p2R1p2/1p3r2/8/4B3/PP2K3/5R2 b - - 3 40`                       |
| B12 | [8i99u9Np#96](https://lichess.org/8i99u9Np#96) (`1200–1599`)   | `48… Bxh6` (`Bxh6`)   | 49.4→50.0 / +1.7%  | **questionable** | Endgame piece offer (`Rxe5+ Kf4`) in a drawn position, only +1.7% over `Ke4`.                                  | `8/8/4R2P/4n3/5b2/4kp2/8/5K2 b - - 0 48`                                |
| B13 | [aqvqux6I#28](https://lichess.org/aqvqux6I#28) (`1200–1599`)   | `14… Rxf4` (`Rxf4`)   | 57.8→58.1 / +36.2% | **justified**    | Only saving/winning tactical sacrifice (`Rxf4 d4 Rxf1+`); `Qxe1` loses at 26.6%.                               | `r4r1k/ppp3pp/2n5/2bB4/4PPbq/P1N5/1PPP2PP/R1B1QR1K b - - 2 14`          |
| B14 | [ChQauT6Q#37](https://lichess.org/ChQauT6Q#37) (`1200–1599`)   | `19. Rxh5` (`Rxh5`)   | 53.1→51.1 / +7.5%  | **questionable** | Recapture (`18… Nxh5 19. Rxh5 gxh5 Qxf5`) giving up the exchange; modest +7.5% over `g4`.                      | `r2q1rk1/pp2bp1p/2p3p1/3pNp1n/3P1B2/P1P1PP2/1PQ3P1/R3K2R w KQ - 0 19`   |
| B15 | [8i99u9Np#76](https://lichess.org/8i99u9Np#76) (`1200–1599`)   | `38… Rxc7` (`Rd2`)    | 50.0→50.0 / +0.0%  | **wrong**        | Recapture in a dead draw (`38. bxc7 Rxc7`); `Rd2`/`Nd3` draw identically at 50%.                               | `8/2Pr4/5k2/2R1nP2/6pb/8/5PKP/8 b - - 0 38`                             |
| B16 | [0SKdZrfg#47](https://lichess.org/0SKdZrfg#47) (`1200–1599`)   | `24. Bh6` (`Bg5`)     | 86.5→100.0 / −0.2% | **questionable** | Real mating bishop sac (`gxh6 Qf6+`), but already 86.5% winning and `Qf8+` wins identically (93.1%).           | `7k/ppq1nQpp/3p4/2pPp2B/2n1P3/2P1B3/P1P3PP/6K1 w - - 5 24`              |
| B17 | [A5gBju8Z#76](https://lichess.org/A5gBju8Z#76) (`1200–1599`)   | `38… Rxb6` (`Rhd2`)   | 89.5→87.9 / −2.1%  | **wrong**        | Already 89.5% winning and suboptimal (`loss = 1.6%`); `Rhd2` wins cleanly at 92.3%.                            | `6k1/4K2p/pB1r2p1/P4p2/4p3/7P/7r/2R5 b - - 11 38`                       |
| B18 | [c4SkFLN2#47](https://lichess.org/c4SkFLN2#47) (`1200–1599`)   | `24. Nf6+` (`Nf6+`)   | 87.6→88.0 / +1.7%  | **questionable** | Nice knight deflection (`Nf6+ Rxf6 Rxe8+`), but already 87.6% winning and `Nc3` is 91.2%.                      | `r3qrk1/p1p3p1/1p5p/8/1b2N1Q1/5N1P/bP3PP1/3RR1K1 w - - 2 24`            |
| B19 | [4jeFmCMP#34](https://lichess.org/4jeFmCMP#34) (`1200–1599`)   | `17… Bxh3` (`Bxh3`)   | 60.2→62.4 / +5.2%  | **questionable** | Untakeable bishop capture on h3 (`Qd6 Bf5`), modest +5.2% edge over `h4`.                                      | `r4rk1/1p3pp1/n1p1b1qn/p3p2p/2P1N3/PP2P1PP/4NPB1/R2Q1RK1 b - - 3 17`    |
| B20 | [1Y8eOxaN#24](https://lichess.org/1Y8eOxaN#24) (`1600–1999`)   | `12… Nxe5` (`Nxe5`)   | 56.2→55.7 / +6.2%  | **questionable** | Tactical recapture (`12. dxe5 Nxe5 Qxd8 Nxf3+`), +6.2% over `Bxf3`.                                            | `r2q1rk1/pp1n1pbp/2p2np1/4P3/2P3b1/2N1PNP1/PB3PBP/R2Q1RK1 b - - 0 12`   |
| B21 | [1l8XIMXO#48](https://lichess.org/1l8XIMXO#48) (`1600–1999`)   | `24… Rxc2` (`Rxc2`)   | 56.9→53.5 / +7.1%  | **justified**    | Tactical deflection sacrifice (`Rxc2 Qxc2 Qxf4`) winning the f4 rook, +7.1% over `Re8`.                        | `5rk1/5p2/2p2Ppq/p1p5/3p1R2/P2P3P/1rP2QP1/R5K1 b - - 1 24`              |
| B22 | [1WUEgp4b#11](https://lichess.org/1WUEgp4b#11) (`1600–1999`)   | `6. Nxe4` (`Nxe4`)    | 48.8→48.7 / +0.0%  | **wrong**        | Opening recapture (`5… dxe4 6. Nxe4`); `Bb4+` ignores it and `Nge2` is identical (47.6%).                      | `rnbqkb1r/pp3ppp/2p1pn2/6B1/2PPp3/2N5/PP3PPP/R2QKBNR w KQkq - 0 6`      |
| B23 | [bZtmJc0v#25](https://lichess.org/bZtmJc0v#25) (`1600–1999`)   | `13. Nxb5` (`Nxb5`)   | 49.5→48.4 / +7.8%  | **justified**    | Untakeable knight offer (`Bb7 Nd6+`, `axb5` drops the a8 rook), +7.8% over `Rfd1`.                             | `r1bqkbnr/3p1ppp/p3p3/1p2P3/3Q4/1PN2N2/1B3PPP/R4RK1 w kq - 1 13`        |
| B24 | [5XABxmJW#44](https://lichess.org/5XABxmJW#44) (`1600–1999`)   | `22… Bxf2+` (`Bxf2+`) | 85.6→85.1 / +0.2%  | **wrong**        | Already 85.6% winning; `Rbd8` is 86.9% and `Bxf2+` isn't captured (`Kh1`).                                     | `1r3rk1/3Q1ppp/1p2p3/2pn4/3q3b/3B4/P1PN1PPP/R4RK1 b - - 5 22`           |
| B25 | [08EuxtJm#22](https://lichess.org/08EuxtJm#22) (`1600–1999`)   | `11… Nxe4` (`Bxf2+`)  | 50.6→50.2 / +2.4%  | **questionable** | Tactical pseudo-sac (`Rxe4 Bxf2+`), suboptimal by 0.4% to `Bxf2+` first.                                       | `r2qk2r/ppp2pp1/2np1n2/2b1p3/2B1P3/2P5/PP1P1NP1/RNBQR1K1 b kq - 0 11`   |
| B26 | [0E7RcMxK#41](https://lichess.org/0E7RcMxK#41) (`1600–1999`)   | `21. Nxf7` (`Nxf7`)   | 88.2→89.6 / +21.4% | **justified**    | Crushing untakeable kingside sacrifice (`21. Nxf7 Qd7 Bh3`), +21.4% over `Ne6+`.                               | `3qr3/p3ppk1/3p2pp/n1pP2NP/1rP5/5PP1/P3QPBK/4R3 w - - 0 21`             |
| B27 | [czdY02EK#24](https://lichess.org/czdY02EK#24) (`1600–1999`)   | `12… Bxh2+` (`Bxh2+`) | 47.4→46.4 / +12.0% | **justified**    | Only counter-sacrifice after `Bxg6` (`Bxh2+ Nxh2 hxg6`), +12.0% over `hxg6` (34.5%).                           | `r1bqk2r/pp1pnppp/3b2B1/8/2P5/5N2/PP3PPP/R1BQ1RK1 b kq - 0 12`          |
| B28 | [1d1f6mCw#74](https://lichess.org/1d1f6mCw#74) (`1600–1999`)   | `37… Rxe6` (`Rxe6`)   | 50.0→50.0 / +11.9% | **justified**    | Only saving exchange sacrifice (`Rxe6 fxe6 Nf2` holds 50% vs `Rxg5` 38.1%).                                    | `2k1r3/1p4r1/2p1N3/1p3PP1/1P3Kn1/P7/8/2R5 b - - 2 37`                   |
| B29 | [DPqStNu5#130](https://lichess.org/DPqStNu5#130) (`1600–1999`) | `65… Bxe6` (`a1=Q`)   | 50.3→50.0 / +0.5%  | **wrong**        | Not best (`a1=Q` immediately is 50.5%); dead-drawn queen race either way.                                      | `8/5P2/2pKP3/Bp1b4/2pPk3/2P5/p7/8 b - - 0 65`                           |
| B30 | [bvV9vqY6#70](https://lichess.org/bvV9vqY6#70) (`1600–1999`)   | `35… Rxb3` (`Rxb3`)   | 82.2→82.0 / +7.6%  | **justified**    | Textbook exchange sacrifice (`Rxb3 axb3 a2`) forcing pawn promotion, +7.6% over `Bc3+`.                        | `2r5/6R1/4k2P/3ppp2/1r6/pN1p2BP/Pb2PP2/4KB2 b - - 1 35`                 |
| B31 | [8sELBhoQ#37](https://lichess.org/8sELBhoQ#37) (`2000–2399`)   | `19. Rxe7+` (`Rxe7+`) | 88.5→88.8 / +2.9%  | **wrong**        | Already 88.5% winning; simple `Re5` wins at 90.6% without giving up the exchange.                              | `1N5r/p1p1bkpp/3nR3/2p5/8/8/PP3PPP/R1B3K1 w - - 1 19`                   |
| B32 | [E6doTDpg#27](https://lichess.org/E6doTDpg#27) (`2000–2399`)   | `14. Bxf7+` (`Bxf7+`) | 85.6→82.0 / +6.4%  | **questionable** | Real bishop sac (`Kxf7 fxg6+ Qxh8`), but already 85.6% winning and `fxg6` is 84.3%.                            | `rn2k1nr/1bq1bp1p/p2p2p1/1p2pPPQ/3NP2P/1BN5/PPP5/R1B1K2R w KQkq - 0 14` |
| B33 | [bovQUPub#63](https://lichess.org/bovQUPub#63) (`2000–2399`)   | `32. Qxd5` (`Qxd5`)   | 86.7→85.0 / +14.7% | **justified**    | Decisive queen sacrifice (`Qxd5 exd5 Rxe7`), +14.7% over `Nxd5` (75.8%).                                       | `r4r1k/4q3/pp2p2p/1Q1b2p1/3b1p2/P1NB1P1P/1P4P1/2R1R2K w - - 0 32`       |
| B34 | [oWc0IUUX#68](https://lichess.org/oWc0IUUX#68) (`2000–2399`)   | `34… Qf2` (`Rd1`)     | 50.0→49.6 / +0.0%  | **wrong**        | Not best (`Rd1` draws cleanly at 50%); `Qf2` isn't taken (`Qg5+` perpetual).                                   | `6Q1/3rkp1p/4p3/7p/4P3/8/2q3PP/5R1K b - - 5 34`                         |
| B35 | [D5kiMj78#7](https://lichess.org/D5kiMj78#7) (`2000–2399`)     | `4. Nxe5` (`Nxe5`)    | 56.6→55.9 / +4.4%  | **questionable** | Elementary opening center-fork trick (`4. Nxe5 Nxe5 5. d4`), only +4.4% over `Be2`.                            | `r1bqk1nr/pppp1ppp/2n5/2b1p3/4P3/2N2N2/PPPP1PPP/R1BQKB1R w KQkq - 4 4`  |
| B36 | [5sAyVdNd#33](https://lichess.org/5sAyVdNd#33) (`2000–2399`)   | `17. Nxe4` (`Nxe4`)   | 77.2→73.8 / −2.0%  | **wrong**        | Routine minor-piece trade (`Nxe4 Bxe4`); `Bxe4` first is better (78.8%, no SEE −2).                            | `rqb1r1k1/1p3pbp/5np1/pNp3N1/2P1p3/1PBnP1P1/P1Q2PBP/R2R2K1 w - - 1 17`  |
| B37 | [PU0bQcZJ#81](https://lichess.org/PU0bQcZJ#81) (`2000–2399`)   | `41. Rxe4` (`Rxe4`)   | 84.6→83.5 / +34.4% | **justified**    | Only winning exchange sacrifice while in check (`Rxe4 Rxe4 Bxb5`); `f3` drops to 51.0%.                        | `8/5pk1/BN5p/1p6/3Rb1p1/P5P1/5PKP/4r3 w - - 1 41`                       |
| B38 | [0J8nppnM#98](https://lichess.org/0J8nppnM#98) (`2000–2399`)   | `49… Bxd5` (`Bxd5`)   | 89.7→91.6 / +2.6%  | **wrong**        | Already 89.7% winning; `a2` wins cleanly at 90.6% and `Bxd5` isn't captured (`h3`).                            | `5k2/1p3p2/1P4pp/3PP3/1Np1bP2/p1P5/1b1K3P/8 b - - 0 49`                 |
| B39 | [9eXcyl3V#26](https://lichess.org/9eXcyl3V#26) (`2000–2399`)   | `13… Nxe4` (`Nxb3`)   | 69.0→68.2 / +2.8%  | **wrong**        | Not best (`Nxb3` first is better on both engines); SEE −2 artifact from move order.                            | `r2q1rk1/ppp2pp1/5n1p/n3p3/4P1b1/1BPP1NP1/P4P1P/R1BQ1RK1 b - - 5 13`    |
| B40 | [0x6MAHK5#36](https://lichess.org/0x6MAHK5#36) (`2000–2399`)   | `18… Nxh4` (`Nxh4`)   | 83.0→85.1 / −0.1%  | **wrong**        | Already 83% winning; `Rc8` is 86.9% and `Nxh4` isn't captured (`Nxe6`).                                        | `r2qk2r/1p2bpp1/p3p3/3pPnNp/3P1B1P/P7/1P2NPP1/Q3K2R b Kkq - 0 18`       |
| B41 | [3P56048Y#41](https://lichess.org/3P56048Y#41) (`2400+`)       | `21. Bh5` (`Bh5`)     | 48.4→48.3 / −0.2%  | **wrong**        | Full engine prefers `Nf4` (45.8%); `g5` ignores `Bh5`, equal position throughout.                              | `r1bq1r2/ppp4k/3p2pp/3Nn3/4P3/4QBR1/PPP4P/2K3R1 w - - 1 21`             |
| B42 | [G4FegFwe#186](https://lichess.org/G4FegFwe#186) (`2400+`)     | `93… Re5` (`Ke6`)     | 50.3→49.4 / +0.1%  | **wrong**        | Literally hangs a full rook (`Kxe5`) in a drawn K+R vs K+N endgame (`Ke6` 51.4%).                              | `8/5k2/8/3N1r2/3K4/8/8/8 b - - 5 93`                                    |
| B43 | [D5X2BDah#32](https://lichess.org/D5X2BDah#32) (`2400+`)       | `16… Nxd5` (`Nxd5`)   | 60.3→61.6 / +3.0%  | **questionable** | Tactical capture regaining the piece (`Nxd5 Bxe5`), only +3.0% over `Nxe4`.                                    | `r2q1rk1/pp1b1pbp/5np1/n1pPN3/2P1P1P1/P1N4P/3BB3/R2Q1RK1 b - - 0 16`    |
| B44 | [cDlsDo0O#18](https://lichess.org/cDlsDo0O#18) (`2400+`)       | `9… Nb4` (`e6`)       | 52.6→51.4 / −0.4%  | **wrong**        | Suboptimal developing move (`loss = 1.2%`, `e6` 51.9%); `O-O` doesn't capture `Nb4`.                           | `2r1kb1r/pp2pppp/1qn2n2/3p1b2/3P1B2/2P2N2/PP1NBPPP/R1Q1K2R b KQk - 4 9` |
| B45 | [ajLO41Gl#29](https://lichess.org/ajLO41Gl#29) (`2400+`)       | `15. Bxh6` (`Bxh6`)   | 62.8→62.4 / +10.3% | **justified**    | Strong untakeable bishop sacrifice (`Qb5 Bg5`), +10.3% over `Bxd6`.                                            | `r4rk1/pp1q1pp1/3b1n1p/3p4/3Q1B2/2P4P/PP1N1PP1/R3R1K1 w - - 1 15`       |
| B46 | [EXh64LBw#21](https://lichess.org/EXh64LBw#21) (`2400+`)       | `11. Bxf7+` (`Bxf7+`) | 87.5→89.3 / +41.2% | **justified**    | Only winning bishop sacrifice (`Bxf7+ Kxf7 Nxg6+`); `Bb5+` drops to 50.1%.                                     | `r1b1kbnr/pp3p1p/3q2p1/2p1p2Q/2B1PN2/8/PPPP2PP/R1B2RK1 w kq - 0 11`     |
| B47 | [1OUH9HUy#31](https://lichess.org/1OUH9HUy#31) (`2400+`)       | `16. Rxf6` (`Rxf6`)   | 75.9→76.5 / +18.8% | **justified**    | Textbook exchange sacrifice (`Rxf6 gxf6 Ne4`), +18.8% over `b4` (58.8%).                                       | `r1nq1rk1/p1p2ppp/1p3n2/3Pp3/2P5/2N1PRP1/PPQ3BP/5RK1 w - - 0 16`        |
| B48 | [bY7wwgeK#47](https://lichess.org/bY7wwgeK#47) (`2400+`)       | `24. Bh5` (`Bh5`)     | 62.4→71.7 / +10.5% | **justified**    | Quiet untakeable bishop offer opening the g-file (`Kg7 Bxg5`), +10.5% over `Rad1`.                             | `r2q1rk1/1p1nb3/2p3p1/4p1n1/4P3/pP2BB2/P1PNQ3/R5RK w - - 0 24`          |
| B49 | [HbZYi7ge#20](https://lichess.org/HbZYi7ge#20) (`2400+`)       | `10… Nxe4` (`Nxe4`)   | 61.0→63.6 / +22.5% | **justified**    | Only winning tactical sacrifice (`Nxe4 Bd2 Nxd2`), +22.5% over `h6` (41.5%).                                   | `rnbq1rk1/4ppbp/3p1np1/1BpP2B1/4P3/2N2N1P/PP3PP1/R2QK2R b KQ - 0 10`    |
| B50 | [bGU9SzOV#93](https://lichess.org/bGU9SzOV#93) (`2400+`)       | `47. Rc6` (`Nf5`)     | 50.0→50.0 / +0.1%  | **wrong**        | Dead draw overloaded-queen tactic (`Qb2 Rc2`); `Qc7`/`Nf5` draw identically at 50%.                            | `1r4k1/5pp1/1q2bn1p/3p3P/p2P1Q2/P3N3/2R2PP1/3B2K1 w - - 23 47`          |

### 5b. 50 Sampled `Great` moves (`27 justified`, `16 questionable`, `7 wrong`)

| #   | Game (Band)                                                    | Move        | Win% / Gap / Kind               | Verdict          | Reason (from engine lines)                                                                      | FEN before move                                                            |
| --- | -------------------------------------------------------------- | ----------- | ------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| G01 | [ndBoaTYR#14](https://lichess.org/ndBoaTYR#14) (`<1200`)       | `7… Bh7`    | 38.7→37.2 / 27.1 / quiet        | **questionable** | Routine single-safe-square retreat of `Bg6` attacked by `7. h5`.                                | `rn1qkbnr/ppp2pp1/3p2bp/4p2P/4P1P1/2N2N2/PPPP1P2/R1BQKB1R b KQkq - 0 7`    |
| G02 | [CauyAwZL#84](https://lichess.org/CauyAwZL#84) (`<1200`)       | `42… f4`    | 50.0→50.0 / 41.9 / quiet        | **justified**    | Only pawn-race move that promotes in time (`f4 c6 f3 c7 f2`); runner-up loses (8.1%).           | `8/8/7p/1kPK1p2/8/7P/8/8 b - - 2 42`                                       |
| G03 | [8TZ3NSVG#77](https://lichess.org/8TZ3NSVG#77) (`<1200`)       | `39. Kc4`   | 50.0→50.0 / 36.9 / quiet        | **justified**    | Only king move maintaining pawn-endgame draw (`Kc4 Ke5 d6`); runner-up 13.1%.                   | `8/6p1/1p1k1p1p/pP1P1P2/P7/1K6/7P/8 w - - 3 39`                            |
| G04 | [dksBkSDz#64](https://lichess.org/dksBkSDz#64) (`<1200`)       | `32… Nh3+`  | 50.7→50.0 / 41.7 / quiet        | **justified**    | Precise intermediate check setting up `Qf4` defense (`Nh3+ Kf1 Qf4`); runner-up 9.0%.           | `5r2/2kb1r2/p1pq1p1Q/2Pp1p2/3P1n1P/4NN2/P4P2/2R1R1K1 b - - 0 32`           |
| G05 | [deKh6pPr#14](https://lichess.org/deKh6pPr#14) (`<1200`)       | `7… Kh8`    | 41.6→41.8 / 20.9 / check escape | **questionable** | Only 2 legal moves in check (`Kh8` vs `Rxf7` losing the exchange).                              | `r1bq1rk1/pppp1Bp1/2n2n1p/4p1N1/1b2P3/2P5/PP1P1PPP/RNBQ1RK1 b - - 0 7`     |
| G06 | [B4eOpF16#35](https://lichess.org/B4eOpF16#35) (`<1200`)       | `18. Bxe6+` | 47.5→49.3 / 34.9 / win cap      | **wrong**        | Capturing a completely undefended bishop (`see = 3`) after `17… Nb4??`.                         | `r2q1rk1/pp1np1bp/4b1p1/P3Pp2/1nB5/1P3Q2/1B4PP/RN2K1NR w KQ - 2 18`        |
| G07 | [8iIZlbxo#25](https://lichess.org/8iIZlbxo#25) (`<1200`)       | `13. Nh2`   | 39.8→33.5 / 27.9 / quiet        | **justified**    | Non-obvious knight retreat stopping `Qg2#` and preparing `Bg4`; runner-up 11.9%.                | `rn2k2r/ppp1bp2/5p1p/3p4/3P4/5N1q/PPP1BP2/RN1QR1K1 w kq - 0 13`            |
| G08 | [b03d8tYc#36](https://lichess.org/b03d8tYc#36) (`<1200`)       | `18… Bxa1`  | 69.7→70.1 / 27.1 / win cap      | **wrong**        | Routine exchange capture (`see = 2`) after White hung the a1 rook with `18. Nf3??`.             | `r3rk2/1pp2ppQ/p2p1q2/4p3/1P1bP3/P4N2/2PP1PPP/R4RK1 b - - 1 18`            |
| G09 | [dksBkSDz#66](https://lichess.org/dksBkSDz#66) (`<1200`)       | `33… Qf4`   | 50.0→50.0 / 38.9 / quiet        | **justified**    | Tactical queen interposition forcing `Qxf4+ Nxf4` to hold the draw; runner-up 11.1%.            | `5r2/2kb1r2/p1pq1p1Q/2Pp1p2/3P3P/4NN1n/P4P2/2R1RK2 b - - 2 33`             |
| G10 | [a1HtfYbw#51](https://lichess.org/a1HtfYbw#51) (`<1200`)       | `26. Rxc5`  | 70.4→66.7 / 56.2 / capture      | **justified**    | Sharp tactical capture punishing `Kd7` (`Rxc5 Rxg2+ Kxg2`); runner-up loses at 14.2%.           | `4r1r1/1p1k3p/pQ1b3q/P1nP4/5p2/7P/1P2NPP1/2R1R1K1 w - - 2 26`              |
| G11 | [B7wjaWuB#17](https://lichess.org/B7wjaWuB#17) (`1200–1599`)   | `9. Bg3`    | 47.1→46.1 / 25.9 / quiet        | **questionable** | Routine single-safe-square retreat of `Bh4` attacked by `8… g5`.                                | `r1bqk2r/pppp1p2/1bn2n1p/4p1p1/1P2P2B/P1NP1N2/2P2PPP/R2QKB1R w KQkq - 0 9` |
| G12 | [aqvqux6I#33](https://lichess.org/aqvqux6I#33) (`1200–1599`)   | `17. Qxh3`  | 60.7→60.8 / 49.4 / capture      | **questionable** | Taking Black's queen just placed on `h3` threatening mate (`17. Qxh3 Bxh3`).                    | `r6k/ppp3pp/2n5/2bB4/4P1b1/P1N3Pq/1PPP3P/R1B2Q1K w - - 1 17`               |
| G13 | [1kDBtZaD#19](https://lichess.org/1kDBtZaD#19) (`1200–1599`)   | `10. Qg4`   | 52.4→51.7 / 37.8 / quiet        | **justified**    | Exact queen retreat among several squares, counter-attacking `d7` (`Qg4 Nf6 Qxd7+`).            | `rn2k1nr/pppqb2p/3p2p1/4p1Q1/2B1Pp2/2NP3P/PPP2PP1/R1B1K2R w KQkq - 2 10`   |
| G14 | [CRpz4vB2#60](https://lichess.org/CRpz4vB2#60) (`1200–1599`)   | `30… c5+`   | 49.9→50.0 / 37.6 / quiet        | **justified**    | Only saving pawn breakthrough in K+P endgame (`c5+ Ke3 bxc4`); runner-up 12.3%.                 | `8/7p/2pk2p1/1p3p2/2PK1P1P/2PP2P1/8/8 b - - 1 30`                          |
| G15 | [6NyNpsdF#29](https://lichess.org/6NyNpsdF#29) (`1200–1599`)   | `15. b3`    | 66.9→66.3 / 24.3 / quiet        | **justified**    | Subtle defensive pawn move neutralizing the `Ba6` pin on `Nc4`; runner-up 42.6%.                | `r3k2r/2ppbppp/b1p5/pq1nP1B1/2NP4/2PQ1N2/PP3PPP/R4RK1 w kq - 2 15`         |
| G16 | [4nBEPSMN#69](https://lichess.org/4nBEPSMN#69) (`1200–1599`)   | `35. Rxf4`  | 63.5→63.5 / 41.2 / capture      | **justified**    | Timely rook capture breaking Black's kingside pawn bind (`Rxf4 Kg6 d5`); runner-up 22.3%.       | `3r4/p4k2/5b2/2B5/2pP1p2/2P1p2r/PP2R3/2K2R2 w - - 6 35`                    |
| G17 | [1TqDuM8D#61](https://lichess.org/1TqDuM8D#61) (`1200–1599`)   | `31. g3`    | 49.4→49.4 / 22.9 / check escape | **justified**    | Only safe check block among 5 legal moves (`Kh1`/`Kg1` drop material); runner-up 26.5%.         | `r1r3k1/1R3p1p/6p1/4q3/8/1Q2B2P/5PPK/8 w - - 3 31`                         |
| G18 | [an1YaPja#41](https://lichess.org/an1YaPja#41) (`1200–1599`)   | `21. Nd5`   | 50.2→50.2 / 30.5 / quiet        | **justified**    | Active counterattacking knight move out of `e5` pawn attack hitting `c3`/`f6`; runner-up 19.7%. | `3nk1r1/5p1p/1R4p1/4p3/5N2/2b1P1P1/r4P1P/5RK1 w - - 0 21`                  |
| G19 | [ac35wB88#133](https://lichess.org/ac35wB88#133) (`1200–1599`) | `67. Kg1`   | 50.0→50.0 / 48.2 / quiet        | **justified**    | Exact theoretical opposition move saving K+P vs K (`Kg1 Kf3 Kf1`); `Kf1`/`Kh1` lose (1.8%).     | `8/8/8/8/6k1/6p1/6K1/8 w - - 2 67`                                         |
| G20 | [1kDBtZaD#87](https://lichess.org/1kDBtZaD#87) (`1200–1599`)   | `44. Kd5`   | 64.0→55.4 / 33.3 / quiet        | **justified**    | Only active king move keeping winning chances (`Kd5 Rb6 Bc2`); runner-up 30.7%.                 | `8/8/4n1p1/2p1P1k1/2P1KpP1/p1P2P2/1r6/1B5R w - - 0 44`                     |
| G21 | [2MnQB3Oc#32](https://lichess.org/2MnQB3Oc#32) (`1600–1999`)   | `16… Nxe5`  | 51.3→51.6 / 31.1 / capture      | **justified**    | Only tactical counter-capture after `16. e5` fork (`Nxe5 Bxb7 Nxc4`); runner-up 20.2%.          | `r4rk1/pbp1pp1p/1pnb2p1/4P3/1PN5/P5P1/5PBP/R1BR2K1 b - - 0 16`             |
| G22 | [6v4SRRSo#108](https://lichess.org/6v4SRRSo#108) (`1600–1999`) | `54… Kf8`   | 49.9→49.3 / 34.1 / check escape | **questionable** | Check escape among 4 king moves; only move keeping the `f7` rook defended.                      | `8/4kr2/6K1/8/8/8/4R3/8 b - - 1 54`                                        |
| G23 | [7vp5HqLs#32](https://lichess.org/7vp5HqLs#32) (`1600–1999`)   | `16… Nxf5`  | 53.0→55.2 / 23.9 / win cap      | **wrong**        | Capturing a knight White just placed en prise on `f5` (`see = 3`).                              | `rnb2r1k/1p2qPpp/p7/2p2N2/2B5/2N1n3/PPP1Q1PP/R4RK1 b - - 1 16`             |
| G24 | [6kZ0AuFT#40](https://lichess.org/6kZ0AuFT#40) (`1600–1999`)   | `20… Bxa1`  | 50.5→50.0 / 35.8 / win cap      | **wrong**        | Capturing a completely undefended rook on `a1` (`see = 5`).                                     | `1q3rk1/p2n1p1p/1pP3p1/1Np5/5P2/1Q2PR2/Pb4PP/R5K1 b - - 0 20`              |
| G25 | [1d1f6mCw#70](https://lichess.org/1d1f6mCw#70) (`1600–1999`)   | `35… Rxg7`  | 48.5→48.3 / 34.7 / win cap      | **wrong**        | Capturing a hanging rook on `g7` (`see = 5`).                                                   | `2k1r3/1p2r1R1/2p1Nn2/1p2KP2/1P4P1/P7/8/2R5 b - - 0 35`                    |
| G26 | [08EuxtJm#53](https://lichess.org/08EuxtJm#53) (`1600–1999`)   | `27. Ke2`   | 46.7→46.7 / 20.9 / check escape | **justified**    | Non-trivial king escape among 8 legal moves avoiding mate/fork tactics; runner-up 25.8%.        | `k5r1/pp6/2n5/4pr2/4R1N1/2PQB3/P7/qN3K2 w - - 0 27`                        |
| G27 | [5RMvzoTZ#59](https://lichess.org/5RMvzoTZ#59) (`1600–1999`)   | `30. Rxd3`  | 50.0→50.9 / 32.0 / capture      | **justified**    | Only defensive capture stopping Black's connected passed pawns (`Rxd3 cxb2`); runner-up 18.0%.  | `4r3/2q2pk1/6pp/1p1P3P/4PPQ1/2pp4/rP1R2P1/4R1K1 w - - 0 30`                |
| G28 | [2MnQB3Oc#65](https://lichess.org/2MnQB3Oc#65) (`1600–1999`)   | `33. Bf1`   | 73.6→77.6 / 53.6 / quiet        | **justified**    | Only winning skewer trapping `Rd3`/`Nc3` (`Bf1 Rd4 Rxc3`); runner-up 20.0%.                     | `6k1/p4p1p/1p4p1/8/8/2nr2PP/2R2PB1/6K1 w - - 3 33`                         |
| G29 | [EEXC0x0i#90](https://lichess.org/EEXC0x0i#90) (`1600–1999`)   | `45… Qf6`   | 41.5→39.8 / 39.1 / check escape | **questionable** | Check escape with only 3 legal moves; blocking with the queen is forced (others mate, 2.4%).    | `8/4qkp1/7p/3P1Q2/6P1/2pB3P/6K1/3n4 b - - 13 45`                           |
| G30 | [DPqStNu5#132](https://lichess.org/DPqStNu5#132) (`1600–1999`) | `66… a1=Q`  | 50.0→50.0 / 28.9 / promotion    | **questionable** | Routine promotion of a pawn already on `a2`.                                                    | `8/5P2/2p1K3/Bp6/2pPk3/2P5/p7/8 b - - 0 66`                                |
| G31 | [cTsb77Ep#102](https://lichess.org/cTsb77Ep#102) (`2000–2399`) | `51… Nd2`   | 35.1→38.7 / 20.9 / quiet        | **justified**    | Precise only saving knight jump in R vs N endgame (`Nd2 Ra4 h4`); runner-up 14.2%.              | `8/8/R5p1/6kp/8/5P2/5K2/5n2 b - - 10 51`                                   |
| G32 | [9WeZ6U8q#27](https://lichess.org/9WeZ6U8q#27) (`2000–2399`)   | `14. Bc3`   | 51.9→51.7 / 26.2 / check escape | **questionable** | Natural check block among 4 legal moves (`Ke2`/`Nd2` lose material).                            | `r2r2k1/pp3ppp/5n2/1P2Bb2/1bP5/4P3/5PPP/RN2KB1R w KQ - 1 14`               |
| G33 | [AGpTieXP#40](https://lichess.org/AGpTieXP#40) (`2000–2399`)   | `20… Bxc3`  | 59.7→57.2 / 25.4 / win cap      | **wrong**        | Capturing a hanging knight on `c3` (`see = 3`) left en prise after `20. O-O-O`.                 | `r1b2r2/1p3kp1/p2ppqn1/2p1b3/2P1P3/1PN1B2Q/P1P1NP2/2KR3R b - - 4 20`       |
| G34 | [9jG5f5N1#29](https://lichess.org/9jG5f5N1#29) (`2000–2399`)   | `15. a4`    | 61.9→60.3 / 32.7 / quiet        | **justified**    | Sharp positional/tactical pawn push countering `14… a6` and locking in `Na5`; runner-up 29.2%.  | `3rk2r/1p1b1p1p/pq2p1pb/nPp1Pn2/2PpBP2/P4NP1/1B1PQ2P/RN2K2R w KQk - 0 15`  |
| G35 | [5YY89jlo#53](https://lichess.org/5YY89jlo#53) (`2000–2399`)   | `27. Bxc5`  | 46.0→43.6 / 35.9 / check escape | **questionable** | Taking the checking bishop `26… Bc5+` (5 legal moves; king moves drop material).                | `4r1k1/B4pp1/2q4p/1pb1p3/2p1P1B1/1PPn1P1P/P1QR2P1/6K1 w - - 1 27`          |
| G36 | [d87MrIye#96](https://lichess.org/d87MrIye#96) (`2000–2399`)   | `48… e3`    | 50.0→50.0 / 30.9 / quiet        | **justified**    | Only pawn advance holding the rook endgame (`e3 a7 e2 Rxf2 e1=Q`); runner-up 19.1%.             | `8/5p2/PK1k4/2p2r2/4p3/1P6/2P2p2/5R2 b - - 0 48`                           |
| G37 | [cAQgp4Wy#70](https://lichess.org/cAQgp4Wy#70) (`2000–2399`)   | `35… Kg8`   | 50.0→50.0 / 38.4 / check escape | **questionable** | Check escape with only 3 legal moves (`Kg6` walks into mate, `Rh3` drops a rook).               | `8/pp3ppk/2p5/3p2P1/3Pn1P1/2P1r3/P2q1N1Q/5R1K b - - 0 35`                  |
| G38 | [E6doTDpg#17](https://lichess.org/E6doTDpg#17) (`2000–2399`)   | `9. g5`     | 70.8→70.5 / 21.0 / quiet        | **justified**    | Sharp Sicilian kingside thrust punishing `8… b5`; runner-up 49.8%.                              | `rnbqk2r/4bppp/p2ppn2/1p6/3NP1P1/1BN5/PPP2P1P/R1BQK2R w KQkq - 0 9`        |
| G39 | [AyqHJcaF#28](https://lichess.org/AyqHJcaF#28) (`2000–2399`)   | `14… Qxc1+` | 50.9→51.4 / 32.2 / win cap      | **wrong**        | Capturing a completely undefended bishop on `c1` with check (`see = 3`).                        | `r1b2rk1/ppq1bppp/8/3RN3/8/8/PP2QPPP/RNB3K1 b - - 0 14`                    |
| G40 | [2WsD78dX#67](https://lichess.org/2WsD78dX#67) (`2000–2399`)   | `34. Qxe5`  | 49.5→49.1 / 48.4 / capture      | **questionable** | Taking Black's offered queen (`33… Qe5`) to stop back-rank mate (`Qxe5 fxe5 Rxc2`).             | `6k1/5bpp/p4p2/4q3/5QB1/7P/2p2PPK/1rR5 w - - 2 34`                         |
| G41 | [7ZBvFKYQ#82](https://lichess.org/7ZBvFKYQ#82) (`2400+`)       | `41… Rh4`   | 50.0→49.6 / 21.5 / quiet        | **justified**    | Only active rook move maintaining equality in rook endgame; runner-up 28.5%.                    | `8/k1p5/8/3p1p2/Pp1P4/1P2KP1r/3R3P/8 b - - 1 41`                           |
| G42 | [IyIBywIG#45](https://lichess.org/IyIBywIG#45) (`2400+`)       | `23. Ne4`   | 45.9→46.1 / 22.3 / quiet        | **questionable** | Natural retreat of `Ng5` attacked by `22… h6` (other retreats drop the e4/f3 structure).        | `2k1r3/p1pr2p1/1p4np/4p1N1/8/2Pp4/PP1R1PPP/3R2K1 w - - 0 23`               |
| G43 | [e0J19LCb#59](https://lichess.org/e0J19LCb#59) (`2400+`)       | `30. Rxd3`  | 33.0→34.7 / 25.9 / capture      | **questionable** | Forced trade of the rook Black just placed on `d3` (`see = 0`); other moves lose (7.1%).        | `1k5r/pp3pp1/2p5/6P1/4PPQP/Pq1r3R/2R5/2K5 w - - 2 30`                      |
| G44 | [G4FegFwe#78](https://lichess.org/G4FegFwe#78) (`2400+`)       | `39… Kf8`   | 37.3→39.3 / 26.7 / check escape | **questionable** | Only 2 legal moves in check (`Kf8` vs `Kd8` walking into `Rd2+`).                               | `6N1/p1r1kp2/4p1p1/1B2P3/Prp4P/6P1/2R2PK1/8 b - - 1 39`                    |
| G45 | [FZsfTkQA#92](https://lichess.org/FZsfTkQA#92) (`2400+`)       | `46… Rb7`   | 54.6→51.7 / 45.8 / quiet        | **justified**    | Only precise rook defense stopping `Qc8+` mate threats (`Rb7 Qc8+ Ka7`); runner-up 8.8%.        | `kr6/2QN4/p6p/1q4p1/8/P4P1P/1P4PK/8 b - - 6 46`                            |
| G46 | [BCATt5ls#49](https://lichess.org/BCATt5ls#49) (`2400+`)       | `25. Qh5+`  | 50.0→50.6 / 28.3 / quiet        | **justified**    | Only perpetual-check saving resource (`Qh5+ g6 Qh7+ Kf6 Qh8+`); runner-up 21.7%.                | `r1b4Q/pp3kp1/8/3p4/8/7P/Pp3PP1/2qR1B1K w - - 3 25`                        |
| G47 | [EpKihv3p#30](https://lichess.org/EpKihv3p#30) (`2400+`)       | `15… Bxf4`  | 35.1→35.2 / 26.9 / capture      | **questionable** | Straightforward capture of the knight White just placed on `f4` attacking `Qh5` (`see = 0`).    | `rn4r1/pp2k2p/2pb1n2/7q/2BPbN2/5P2/PPP3PP/R1BQ1RK1 b - - 2 15`             |
| G48 | [1wi1ul4R#132](https://lichess.org/1wi1ul4R#132) (`2400+`)     | `66… Ra1+`  | 48.2→50.0 / 20.3 / quiet        | **justified**    | Only skewer saving the Q vs R endgame (`Ra1+ Kb7 Rxa8`); runner-up 27.9%.                       | `Q7/K7/3k4/8/8/8/8/1r6 b - - 2 66`                                         |
| G49 | [aRkYiAQl#88](https://lichess.org/aRkYiAQl#88) (`2400+`)       | `44… Kg8`   | 46.0→45.9 / 39.1 / check escape | **questionable** | Only 2 legal moves in check (`Kg8` vs `Bxd7` allowing `cxd7` promotion).                        | `2n2k2/p2N1bp1/2P1R2p/8/p2r2P1/3B4/1P5P/6K1 b - - 2 44`                    |
| G50 | [cSJ8kEt1#118](https://lichess.org/cSJ8kEt1#118) (`2400+`)     | `59… Nf5`   | 50.6→50.5 / 29.2 / quiet        | **justified**    | Only saving knight jump in R vs N endgame (`Nf5 Rf6 Nxh4`); runner-up 21.4%.                    | `5K2/5R2/6pk/7p/7P/6n1/8/8 b - - 2 59`                                     |

### 5c. 50 Sampled `Miss` moves (`39 justified`, `7 questionable`, `4 wrong`)

| #   | Game (Band)                                                    | Move (Best)          | Win% / Prev loss   | Verdict          | Reason (from engine lines)                                                                                     | FEN before move                                                         |
| --- | -------------------------------------------------------------- | -------------------- | ------------------ | ---------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| M01 | [78twnyND#37](https://lichess.org/78twnyND#37) (`<1200`)       | `19. Nh3` (`O-O-O`)  | 71.5→56.1 / 26.1%  | **justified**    | After `Re7??`, missed crushing `O-O-O` central attack while remaining slightly better.                         | `r2q2kn/p3rpp1/2p2n1p/1p1p2N1/3P3P/2N1BQ2/PPP5/R3K2R w KQ - 4 19`       |
| M02 | [bLEhWnWx#65](https://lichess.org/bLEhWnWx#65) (`<1200`)       | `33. Bd5` (`Rd4`)    | 88.5→50.0 / 68.1%  | **wrong**        | Self-inflicted blunder: `Bd5` drops material (`Ne5 Rcc7 Qb1+ Kg2 Nxd7`); explainer says "Loses material".      | `8/3R1pk1/6pp/8/1qn1B3/6P1/5P2/2R3K1 w - - 2 33`                        |
| M03 | [8BUixIG9#31](https://lichess.org/8BUixIG9#31) (`<1200`)       | `16. Qe4` (`Nd2`)    | 89.9→79.4 / 37.6%  | **questionable** | Missed quiet `Nd2`, but `Qe4` still leaves White completely winning (`+3.67`, 79.4%).                          | `r2qr1k1/ppp2p2/6pB/4b3/6Q1/2P4P/PP3PK1/RN2R3 w - - 0 16`               |
| M04 | [25EKFxQH#16](https://lichess.org/25EKFxQH#16) (`<1200`)       | `8… Kf7` (`Bxf3`)    | 92.0→61.1 / 11.2%  | **justified**    | Missed winning a full piece (`Bxf3 Qxe7+ Bxe7`) after `Qe2?`.                                                  | `rn2kb1r/ppp1q1pp/5p2/3p4/4b1P1/1P3N2/P1PPQP1P/RN2KB1R b KQkq - 4 8`    |
| M05 | [9orZzr8T#63](https://lichess.org/9orZzr8T#63) (`<1200`)       | `32. Rg1+` (`Bxh2`)  | 89.9→57.6 / 30.5%  | **justified**    | Missed the completely undefended knight on `h2` (`Bxh2`) after `Rf7??`.                                        | `8/ppB2rk1/7p/2P2p2/1P5b/1KP5/P2N3n/R7 w - - 1 32`                      |
| M06 | [pXb5m4sB#27](https://lichess.org/pXb5m4sB#27) (`<1200`)       | `14. Nb5` (`e5`)     | 86.7→67.3 / 10.0%  | **questionable** | Borderline opponent mistake (`Rd8`, 10.0%); missed `e5 Nh5 Nd5` deflection while staying `+2.0`.               | `rnbr3k/ppp1q1pp/5n2/5p2/2BPP3/P1N2P2/1PQ3PP/R1B2RK1 w - - 3 14`        |
| M07 | [Kr5ERpBg#48](https://lichess.org/Kr5ERpBg#48) (`<1200`)       | `24… Nd4` (`Qe5`)    | 70.1→51.6 / 15.5%  | **justified**    | Missed `Qe5` winning the b2 pawn and initiative after `Qd1?`.                                                  | `5r2/2q2pkp/1pn1p1p1/p1p3N1/8/6P1/PPPR1P1P/3Q2K1 b - - 2 24`            |
| M08 | [afLbZrZ3#11](https://lichess.org/afLbZrZ3#11) (`<1200`)       | `6. a4` (`Bxc6`)     | 64.1→52.1 / 13.5%  | **justified**    | Missed `Bxc6 bxc6 Nxe5` winning the undefended e5 pawn after `Be7?`.                                           | `r1bqk2r/ppppbppp/2n2n2/1B2p3/4P3/3P1N2/PPP2PPP/RNBQ1RK1 w kq - 3 6`    |
| M09 | [s7AyNvcf#29](https://lichess.org/s7AyNvcf#29) (`<1200`)       | `15. Bxh6` (`Nge5`)  | 90.2→56.0 / 35.4%  | **wrong**        | Self-inflicted blunder: `Bxh6` loses a rook's worth of material (`fxg4 Qf4 gxf3 Bxg7`).                        | `rnb3k1/ppp1b1p1/2q1p2p/3r1p1P/6N1/3BBN2/PPPQ1PP1/R3K2R w KQ - 1 15`    |
| M10 | [6uGO5U5T#23](https://lichess.org/6uGO5U5T#23) (`<1200`)       | `12. c5` (`b5`)      | 92.6→71.1 / 17.1%  | **justified**    | Missed `b5 axb5 cxb5 Nb8` winning decisive queenside space/material after `a6?`.                               | `2kr1b1r/1ppbq2p/p1np1pp1/4pn2/1PP5/P1NPPNP1/5PBP/1RBQ1RK1 w - - 0 12`  |
| M11 | [4ZQcKdq8#28](https://lichess.org/4ZQcKdq8#28) (`1200–1599`)   | `14… Qc7` (`Bxf4`)   | 80.6→56.9 / 19.4%  | **justified**    | Missed `Bxf4 Nxf4 Ne3` fork winning material after `Bf4?`.                                                     | `r1bq1rk1/1p3p1p/p3p1p1/2pnb3/P1B2B2/2PP4/1P2N1PP/R2Q1RK1 b - - 1 14`   |
| M12 | [1fkqBAc2#30](https://lichess.org/1fkqBAc2#30) (`1200–1599`)   | `15… Re8` (`Nxd4`)   | 78.0→67.1 / 10.5%  | **justified**    | Missed `Nxd4` winning material after `Ne5?`.                                                                   | `r5k1/2p2ppp/p1nq1n2/1p1pN3/3P2b1/1BN5/PPP2PPP/R3Q1K1 b - - 2 15`       |
| M13 | [bpFB3wNb#39](https://lichess.org/bpFB3wNb#39) (`1200–1599`)   | `20. Rad1` (`Qc6+`)  | 100.0→75.6 / 12.3% | **justified**    | Missed a forced mate in 6 (`Qc6+ Rd7 exd7+`) after `Qe7?`.                                                     | `3rkb1r/4q1pp/p2pP3/1ppQ1p2/7n/1B2BP1P/PPP2P2/R3R1K1 w k - 1 20`        |
| M14 | [1kDBtZaD#11](https://lichess.org/1kDBtZaD#11) (`1200–1599`)   | `6. h3` (`Nxe5`)     | 84.3→60.0 / 26.2%  | **justified**    | Missed discovered attack `Nxe5 dxe5 Qxg4` winning a piece after `Bg4??`.                                       | `rn1qkbnr/ppp3pp/3p4/4p3/2B1Ppb1/2NP1N2/PPP2PPP/R1BQK2R w KQkq - 2 6`   |
| M15 | [4SwIlal1#20](https://lichess.org/4SwIlal1#20) (`1200–1599`)   | `10… c5` (`Nxe4`)    | 70.3→50.8 / 24.3%  | **justified**    | Missed capturing the undefended central pawn `Nxe4` after `Bg5??`.                                             | `r2qk2r/3pppbp/n1p2np1/p5B1/1p1PP3/1P3N2/P1P1NPPP/R2QK2R b KQkq - 1 10` |
| M16 | [65og4jMt#31](https://lichess.org/65og4jMt#31) (`1200–1599`)   | `16. Rc1` (`e5`)     | 85.4→71.6 / 16.0%  | **justified**    | Missed `e5 Qb4 a3` trapping/harassing the queen after `b6?`.                                                   | `r1b1k2r/3p1ppp/pp1q3n/3P4/4Pp2/1P3N1P/P3BPP1/R2Q1RK1 w kq - 0 16`      |
| M17 | [aIwgwVZz#46](https://lichess.org/aIwgwVZz#46) (`1200–1599`)   | `23… gxh5` (`g5`)    | 86.6→57.2 / 24.9%  | **justified**    | Missed `g5 Rf6 Qd6+` winning a piece after `gxh5??`.                                                           | `3r1rk1/ppp2p2/2q1b1p1/7P/5R2/P4PK1/2PB3P/R3Q3 b - - 0 23`              |
| M18 | [AmSugJUT#41](https://lichess.org/AmSugJUT#41) (`1200–1599`)   | `21. Nxd7` (`Ng6`)   | 82.0→56.0 / 31.7%  | **justified**    | Missed royal/rook fork `Ng6` hitting `Qe7` and `Rh8` after `f6??`.                                             | `2kr3r/pb1nq2n/2pbpp2/1p2N3/3P2Pp/2NBQ2P/PPP2B2/R4RK1 w - - 0 21`       |
| M19 | [4RUFGVO6#22](https://lichess.org/4RUFGVO6#22) (`1200–1599`)   | `11… Bg4` (`Be3+`)   | 65.4→50.6 / 14.2%  | **justified**    | Missed `Be3+ Kb1 Bxf4` winning the f4 pawn after `f4?`.                                                        | `r1b1k1r1/ppp2p1p/2p2p2/2b5/4PP2/2N5/PPP3PP/2KR1B1R b - - 0 11`         |
| M20 | [4BKmHTLE#19](https://lichess.org/4BKmHTLE#19) (`1200–1599`)   | `10. Bxd5` (`Qe2+`)  | 79.3→63.6 / 21.9%  | **questionable** | Missed stronger `Qe2+ Kf8`, though `Bxd5` still wins a clean pawn (`+1.51`).                                   | `rn1qk2r/pp3pbp/5pp1/3p4/3P4/2N2B2/PPP2PPP/R2QK2R w KQkq - 1 10`        |
| M21 | [BjVNA3MQ#29](https://lichess.org/BjVNA3MQ#29) (`1600–1999`)   | `15. Bxf7` (`Rxf7+`) | 92.5→63.9 / 36.7%  | **justified**    | Missed crushing `Rxf7+ Rxf7 Qxf7+ Kh8` kingside demolition after `Kg7??`.                                      | `r1bq1r2/pp3pk1/2np3p/4p1pQ/2B5/1NP3P1/P1P3PP/R4RK1 w - - 1 15`         |
| M22 | [e1fytntR#22](https://lichess.org/e1fytntR#22) (`1600–1999`)   | `11… Nef5` (`Nxf3+`) | 80.0→54.6 / 10.0%  | **justified**    | Missed `Nxf3+ Rxf3 Bg4` pinning the rook to the queen after `Bb3?`.                                            | `r1bq1rk1/pp2npbp/6p1/2pp4/3n1P2/PB1P1N2/1PP1N1PP/R1BQ1RK1 b - - 1 11`  |
| M23 | [CV4a1bKB#35](https://lichess.org/CV4a1bKB#35) (`1600–1999`)   | `18. Qh5` (`Bxh7+`)  | 85.6→62.3 / 26.1%  | **justified**    | Missed classic `Bxh7+ Kf8 Qh5` Greek gift after `Rfe8??`.                                                      | `2r1r1k1/pb2nppp/1p1qpb2/3pN3/3P4/2PB2P1/PP1NQPP1/2R1R1K1 w - - 5 18`   |
| M24 | [E6ZFVi8l#69](https://lichess.org/E6ZFVi8l#69) (`1600–1999`)   | `35. Rh7` (`Rb7`)    | 92.7→80.9 / 11.3%  | **questionable** | Missed faster `Rb7` winning a piece, but `Rh7` stays completely winning (`+3.92`, 80.9%).                      | `r1rk4/4R1R1/p4p1p/5P1P/2p1pP1n/8/PPK5/8 w - - 5 35`                    |
| M25 | [BQ5pEMBh#29](https://lichess.org/BQ5pEMBh#29) (`1600–1999`)   | `15. Qd2` (`Bg5`)    | 66.5→51.6 / 16.6%  | **justified**    | Missed `Bg5` punishing `Bd6?` (tactical pin/queen harassment).                                                 | `rnb2rk1/ppqp1ppp/2pb4/8/2B1PB2/2NP4/P1P3PP/1R1Q1RK1 w - - 1 15`        |
| M26 | [cWatDc77#101](https://lichess.org/cWatDc77#101) (`1600–1999`) | `51. Ke2` (`g4`)     | 86.8→50.3 / 75.7%  | **justified**    | Missed winning pawn breakthrough `g4 Kf4 h5` after `Ke5??` threw away a won endgame.                           | `8/8/p5p1/2p1k3/2P1p2P/4p1P1/P7/3K4 w - - 2 51`                         |
| M27 | [cP5Nomb8#28](https://lichess.org/cP5Nomb8#28) (`1600–1999`)   | `14… Nxe2+` (`Nxd3`) | 93.5→59.2 / 29.3%  | **justified**    | Missed taking White's hanging queen (`Nxd3`) after `Qd3??`.                                                    | `r2q1rk1/pb2bppp/1p2p3/2p5/3P1n2/2PQ1NN1/PP2BPPP/2R2RK1 b - - 2 14`     |
| M28 | [bvV9vqY6#33](https://lichess.org/bvV9vqY6#33) (`1600–1999`)   | `17. Qc3` (`Bh3`)    | 73.8→59.1 / 21.7%  | **justified**    | Missed `Bh3` exploiting the pin on `Bd7` after `Bd7??`.                                                        | `r2qkb1r/3b2pp/2p1pp2/3p3P/p7/5NB1/PQ2PP1P/R3KB1R w KQkq - 1 17`        |
| M29 | [A63KmsGd#86](https://lichess.org/A63KmsGd#86) (`1600–1999`)   | `43… Qb4+` (`Nd3+`)  | 100.0→50.0 / 50.0% | **justified**    | Missed forced mate in 4 (`Nd3+ Kb3 Qb4+`) after `Qc2??`, settling for a draw.                                  | `R4rk1/6pp/2P1p1p1/1P6/5n2/5P2/1KQq3P/R7 b - - 7 43`                    |
| M30 | [EEXC0x0i#89](https://lichess.org/EEXC0x0i#89) (`1600–1999`)   | `45. Qf5+` (`Bg6+`)  | 100.0→58.5 / 50.0% | **justified**    | Missed forced mate in 4 (`Bg6+ Kg8 Qxe7`) after `Qe7??`.                                                       | `8/3Qqkp1/7p/3P4/6P1/2pB3P/6K1/3n4 w - - 12 45`                         |
| M31 | [84swKobS#24](https://lichess.org/84swKobS#24) (`2000–2399`)   | `12… b5` (`Nxc4`)    | 79.1→59.0 / 18.3%  | **justified**    | Missed `Nxc4 Qxc4 cxd5` winning a piece after `O-O?`.                                                          | `rn1qk2r/pb1p2bp/1pp2pp1/n2N4/Q1B1P3/2P1BN2/PP3PPP/R4RK1 b kq - 1 12`   |
| M32 | [Au6p6xeH#65](https://lichess.org/Au6p6xeH#65) (`2000–2399`)   | `33. Bd6` (`d5`)     | 86.4→61.2 / 27.4%  | **justified**    | Missed `d5 Qxd5 e6+` winning tactical breakthrough after `Qc6??`.                                              | `1r5k/3nB2p/2q3p1/p3Pp2/1rpPp3/2Q1P2P/P5RK/5R2 w - - 6 33`              |
| M33 | [cTsb77Ep#89](https://lichess.org/cTsb77Ep#89) (`2000–2399`)   | `45. Rf3` (`Rff6`)   | 77.1→54.4 / 19.6%  | **justified**    | Missed `Rff6` mating net after `Nxa3?`.                                                                        | `8/8/R5p1/4K1kp/8/n1r5/5RP1/8 w - - 0 45`                               |
| M34 | [AGpTieXP#48](https://lichess.org/AGpTieXP#48) (`2000–2399`)   | `24… Qxh3` (`Qa1+`)  | 87.9→64.7 / 86.4%  | **justified**    | Missed decisive `Qa1+ Kd2 Rd8+` attack after `Rc6??` blundered from +11.3 to −5.4.                             | `r1b2r2/5kp1/p1R1p1n1/2B5/2p1P3/1Pq4Q/P1P2P2/2K4R b - - 1 24`           |
| M35 | [BLakQOvB#43](https://lichess.org/BLakQOvB#43) (`2000–2399`)   | `22. Bxg7+` (`Qc3`)  | 85.7→61.7 / 21.2%  | **justified**    | Missed `Qc3` winning the pinned knight on the long diagonal after `Rg8??`.                                     | `q5rk/pbrp2bp/1p1Np2B/4np2/2P5/5P2/PP1QB1PP/2RR2K1 w - - 8 22`          |
| M36 | [7Yiw7j4g#75](https://lichess.org/7Yiw7j4g#75) (`2000–2399`)   | `38. Bf4` (`Bc1`)    | 80.5→60.6 / 29.7%  | **justified**    | Missed `Bc1` → `Ba3` winning the pinned `Bf8` after `Qf5??`.                                                   | `1Q3bk1/5pp1/4p2p/3p1q2/3P4/4B1PP/4PP2/6K1 w - - 2 38`                  |
| M37 | [dDIlzlTU#116](https://lichess.org/dDIlzlTU#116) (`2000–2399`) | `58… d4` (`Rxa4`)    | 98.3→84.3 / 10.1%  | **justified**    | Missed capturing a completely undefended rook (`Rxa4`) after `Rxa4?`.                                          | `8/8/8/2kp1K2/R1r5/8/8/8 b - - 0 58`                                    |
| M38 | [56o5btBT#31](https://lichess.org/56o5btBT#31) (`2000–2399`)   | `16. Bf4` (`Nxb5`)   | 90.8→75.9 / 21.9%  | **questionable** | Missed `Nxb5` winning a pawn/tempo, though `Bf4` stays completely winning (`+3.12`, 75.9%).                    | `b3kb1r/3npppp/3q1n2/1p1P4/2p5/2N1BN2/1P1QBPPP/5RK1 w k - 10 16`        |
| M39 | [1erK9kbv#80](https://lichess.org/1erK9kbv#80) (`2000–2399`)   | `40… h5` (`f3`)      | 76.7→54.9 / 20.1%  | **justified**    | Missed winning pawn breakthrough `f3 Re1` after `Rb1??`.                                                       | `8/7p/1p2k3/3np3/5ppP/P5P1/5K2/1R6 b - - 1 40`                          |
| M40 | [AmbmVnVp#128](https://lichess.org/AmbmVnVp#128) (`2000–2399`) | `64… Kd5` (`Re5`)    | 100.0→86.3 / 12.4% | **wrong**        | Mate-horizon artifact in elementary K+R vs bare King (`M10` 100% → `−499 cp` 86.3%).                           | `4r3/8/3k1K2/8/8/8/8/8 b - - 13 64`                                     |
| M41 | [emiKDIzm#15](https://lichess.org/emiKDIzm#15) (`2400+`)       | `8. Qc2` (`Bxb7`)    | 89.0→53.7 / 37.9%  | **justified**    | Missed trapping the a8 rook with `Bxb7 c6 Bxa8` after `Bd7??`.                                                 | `rn1q1rk1/pppbbppp/4pn2/4N3/2pP4/6P1/PP2PPBP/RNBQ1RK1 w - - 2 8`        |
| M42 | [5UVh6S94#74](https://lichess.org/5UVh6S94#74) (`2400+`)       | `37… Rxc5` (`Rdd2`)  | 95.1→59.3 / 40.9%  | **wrong**        | Self-inflicted rook hang (`37… Rxc5?? 38. Rxc5`); explainer literally says "Leaves the undefended rook on c5". | `R7/1p3kp1/2b1p3/2P1R3/p2r4/5PK1/2r3P1/8 b - - 7 37`                    |
| M43 | [FZmFZO4l#14](https://lichess.org/FZmFZO4l#14) (`2400+`)       | `7… c6` (`h3`)       | 73.1→50.2 / 15.2%  | **justified**    | Missed `h3 Bf1 Qxd5` punishing `exd5?` and winning strong play.                                                | `rnbqk1nr/ppp1ppb1/8/3P4/6pp/3P2P1/PPP2PBP/RNBQK1NR b KQkq - 0 7`       |
| M44 | [17W6EcPm#93](https://lichess.org/17W6EcPm#93) (`2400+`)       | `47. Be3` (`Nb7`)    | 100.0→82.1 / 17.9% | **justified**    | Missed forced mate in 2 (`Nb7 Bg8 Nc5#`) after `b5?`.                                                          | `8/8/3Nb3/1p6/kP6/2K5/8/2B5 w - - 0 47`                                 |
| M45 | [3P56048Y#33](https://lichess.org/3P56048Y#33) (`2400+`)       | `17. Rg3` (`Ng5+`)   | 68.2→54.4 / 11.3%  | **justified**    | Missed tactical `Ng5+ hxg5 Qh3+` kingside breakthrough after `Kh7?`.                                           | `r1bq1r2/pppn2pk/2np3p/8/4P3/2N1QN2/PPP1B2P/2KR2R1 w - - 1 17`          |
| M46 | [hl4asCGE#75](https://lichess.org/hl4asCGE#75) (`2400+`)       | `38. Nd2` (`Kd5`)    | 84.7→73.5 / 10.5%  | **questionable** | Borderline opponent mistake (`Be7`, 10.5%); subtle king-activity nuance while staying `+2.77`.                 | `8/1pk1b1p1/8/4p2P/1pK1N3/8/PPP2P2/8 w - - 4 38`                        |
| M47 | [0TenAgQW#111](https://lichess.org/0TenAgQW#111) (`2400+`)     | `56. Kb3` (`Qb7+`)   | 94.1→58.5 / 55.9%  | **justified**    | Missed `Qb7+ Bf7 Nxf7` winning a piece after `Rff6??`.                                                         | `8/P6k/2QNrrbp/6p1/8/7P/KP6/8 w - - 1 56`                               |
| M48 | [bZS3ICRj#70](https://lichess.org/bZS3ICRj#70) (`2400+`)       | `35… e5` (`d3+`)     | 86.9→61.7 / 14.2%  | **justified**    | Missed discovered attack `d3+ Kd1 Bxb2` winning the bishop after `Ke2?`.                                       | `8/5kp1/4pb1p/p7/1p1p3P/1P4P1/PB2KP2/8 b - - 3 35`                      |
| M49 | [d11fdGEZ#49](https://lichess.org/d11fdGEZ#49) (`2400+`)       | `25. Nc3` (`Nc5`)    | 72.2→60.4 / 12.5%  | **questionable** | Borderline opponent mistake (`Nd2`, 12.5%); subtle knight-square nuance (`Nc3` stays `+1.15`).                 | `5rk1/p6p/b1p3p1/3PP3/N2K4/1B4P1/PP1nr2P/R6R w - - 3 25`                |
| M50 | [e0J19LCb#84](https://lichess.org/e0J19LCb#84) (`2400+`)       | `42… Rxe5` (`Qxb3+`) | 100.0→67.7 / 50.5% | **justified**    | Missed forced mate in 3 (`Qxb3+ Ka1 Rxe5 h5 Re1#`) after `Rb3??`.                                              | `k3r3/1p3pp1/2p5/4PPP1/pq5P/PR6/K7/8 b - - 1 42`                        |
