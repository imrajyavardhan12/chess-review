# ADR 0013: Tighten Brilliant, Great, and Miss rules (`ANALYSIS_VERSION` 7)

Status: **accepted** (implemented in `ANALYSIS_VERSION` 7; validated in [`docs/label-rules-v7.md`](../label-rules-v7.md))

## Context

The round-2 label audit ([`docs/label-audit-2.md`](../label-audit-2.md), 1,000 real CC0 Lichess games, 75,275 moves, `standard` preset with `stockfish-19-lite-single`, `ANALYSIS_VERSION` 6) found three concrete, fixable sources of false positives in the three high-signal labels:

1. **Brilliant (`123` moves; 50-move sample: `16` justified, `11` questionable, `23` wrong):** The v6 rule (`loss <= 2 and see <= -2 and w_before < 90 and w_after >= 45 and not promotion`) has no alternative-move gap check, allows non-best moves (`29 / 123 = 23.6%` have `mv != best`, of which `17` have `loss > 0` and `12` are co-equal alternatives), and allows recaptures (`7 / 123 = 5.7%`). It awards `Brilliant` to hanging a rook in a drawn K+R vs K+N endgame (`93… Re5 Kxe5`), routine trades in `80–90%` won positions, and dead-draw simplifications.
2. **Great (`912` moves; 50-move sample: `27` justified, `16` questionable, `7` wrong):** Recaptures are gone (`0 / 912`), but the same "forced and obvious, not a find" failure still fires on capturing blatantly hanging pieces (`143 / 912 = 15.7%` at `see >= 2`, `128 / 912 = 14.0%` at `see >= 3`, accounting for all `7 / 7` wrong moves in the sample) and 2-legal-move check escapes (`66 / 912 = 7.2%`).
3. **Miss (`878` moves; 50-move sample: `39` justified, `7` questionable, `4` wrong):** ADR 0012 (`winAfter >= 50`) fixed the main round-1 bug, but `57 / 878 (6.5%)` of Misses (`3 / 50` in the sample) are self-inflicted material hangs or tactical blunders from winning positions (`37… Rxc5??` hanging an undefended rook while still staying `>= 50%`).

Bundling all three into one `ANALYSIS_VERSION` 6 → 7 bump means stored user reviews upgrade once. Finding 4 (mate-to-cp horizon cliffs) and Findings 5–7 are out of scope for this PR.

### Hard architectural constraint: zero-engine rebuild & `reviewKey` identity

Per [ADR 0012](0012-miss-rule.md), every stored v4+ review, device backup, `.chessreview.json` file, and serverless `#/share/` link rebuilds in place via `rebuildReview()` with **zero Stockfish calls** (`MIN_REBUILD_VERSION = 4`). Furthermore, a rebuilt v7 review and a fresh v7 review of the same PGN and settings share one `reviewKey(pgn, settings, v7)` and **must produce bit-for-bit identical labels** — any fallback rule for missing data breaks that invariant.

Today, `evaluatePositions` (in both `reference/python/src/chessreview/analysis.py` and `packages/core/src/evaluate.ts`) searches `second_cp` **only** when `best == played` and `25 <= w_before <= 75` (`GREAT_RANGE`). Stored v4–v6 reviews therefore already have `gap` (`second_cp`) for every `is_best` move in `[25, 75]`, and have `gap = None` for every move with `w_before > 75`.

---

## 1. Candidate predicates and input availability

### Rule 1 — `Brilliant`

See Section 2 for Options (a), (b), and (c). **Recommended predicate — Option (b):**

```python
BRILLIANT_SEE = -2
BRILLIANT_GAP = 4
BRILLIANT_RANGE = GREAT_RANGE  # (25, 75), where second_cp already exists in all v4+ reviews

is_brilliant = (
    is_best
    and not is_recapture(before_prev, prev, pos, mv)
    and see(pos, mv) <= BRILLIANT_SEE
    and BRILLIANT_RANGE[0] <= w_before <= BRILLIANT_RANGE[1]
    and w_after >= 45
    and not mv.promotion
    and gap is not None
    and gap >= BRILLIANT_GAP
)
```

| Input                                         | Source                                          | Availability in stored v4+ reviews                                             |
| --------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------ |
| `is_best`                                     | `mv.uci == infos[i].best`                       | Available in stored v4+ reviews                                                |
| `is_recapture(...)`                           | `prev` & `mv` capture on same square            | Available in stored v4+ reviews (pure from PGN)                                |
| `see(pos, mv)`                                | Static exchange evaluation on `fenBefore`       | Available in stored v4+ reviews (pure from `fenBefore` + `mv`)                 |
| `w_before`, `w_after`                         | `win_percent(evals[i].cp)`, `evals[i+1].cp`     | Available in stored v4+ reviews                                                |
| `mv.promotion`                                | `mv.promotion is not None`                      | Available in stored v4+ reviews (pure from PGN)                                |
| `gap` (`w_before <= 75`)                      | Reconstructed from `moves[i].gap` (`second_cp`) | **Available in stored v4+ reviews** (searched for all `is_best` in `[25, 75]`) |
| `gap` (`75 < w_before < 90`, Option (a) only) | Requires `second_cp` search above `75%`         | **Needs a new engine search** (absent in all stored v4–v6 reviews)             |

### Rule 2 — `Great`

```python
GREAT_GAP = 20
GREAT_RANGE = (25, 75)
GREAT_OBVIOUS_CAPTURE_SEE = 2
GREAT_MIN_CHECK_ESCAPES = 3    # check escapes with <= 2 legal moves stay Best

is_obvious_capture = pos.is_capture(mv) and see(pos, mv) >= GREAT_OBVIOUS_CAPTURE_SEE
is_trivial_check_escape = pos.is_check() and pos.legal_moves.count() < GREAT_MIN_CHECK_ESCAPES

is_great = (
    is_best
    and gap is not None
    and gap >= GREAT_GAP
    and GREAT_RANGE[0] <= w_before <= GREAT_RANGE[1]
    and not is_recapture(before_prev, prev, pos, mv)
    and not is_obvious_capture
    and not is_trivial_check_escape
)
```

| Input                                       | Source                       | Availability in stored v4+ reviews |
| ------------------------------------------- | ---------------------------- | ---------------------------------- |
| `is_best`, `gap`, `w_before`                | Stored v4+ evals & `gap`     | Available in stored v4+ reviews    |
| `is_recapture(...)`                         | Pure from PGN                | Available in stored v4+ reviews    |
| `pos.is_capture(mv)`, `see(pos, mv)`        | Pure from `fenBefore` + `mv` | Available in stored v4+ reviews    |
| `pos.is_check()`, `pos.legal_moves.count()` | Pure from `fenBefore`        | Available in stored v4+ reviews    |

### Rule 3 — `Miss`

```python
MISS_MAX_SELF_SAC_SEE = -2  # a move that hangs >= 2 pawns on its destination square stays Mistake/Blunder

is_miss = (
    label in ("Mistake", "Blunder")
    and prev_loss >= 10
    and w_before >= 50
    and w_after >= 50
    and see(pos, mv) > MISS_MAX_SELF_SAC_SEE
)
```

| Input                                       | Source                       | Availability in stored v4+ reviews                       |
| ------------------------------------------- | ---------------------------- | -------------------------------------------------------- |
| `label`, `prev_loss`, `w_before`, `w_after` | Stored v4+ evals             | Available in stored v4+ reviews                          |
| `see(pos, mv)`                              | Pure from `fenBefore` + `mv` | Available in stored v4+ reviews (already in Python & TS) |

**Why `see(pos, mv) > -2` rather than `pv_material_delta` or `loss > prev_loss`:**

- `loss > prev_loss` (even capped at `loss > 20`) destroys `14 / 39` justified Misses (sample precision drops from `78.0%` to `69.4%`) because missing a forced mate or hanging queen after a `15%` opponent Mistake legitimately loses `> 20%`.
- Scanning `oppMaxCapSee(fenAfter) >= 3` falsely demotes `6 / 39` justified Misses whenever an equal trade (`Qxh3`) lets the opponent recapture (`Rxh3`, `see = +9` on `fenAfter`).
- Checking 4-ply PV material drop (`pvMatDrop <= -2`) catches `28 / 57` of `perspective === 'allowed'` Misses (vs `6 / 57` for `see <= -2`), **but** `reference/python/src/chessreview/analysis.py` and the golden fixtures (`packages/core/test/fixtures/*.json`) do **not** record `pv` in `infos`, and PV lines are less stable across depths than evaluations.
- `see(pos, mv) > -2` is conservative and zero-risk: it demotes `16 / 878` corpus Misses (all genuine destination-square hangs like `M42 37… Rxc5??`, `see = -4`), loses **`0 / 39` justified Misses**, requires **zero engine searches**, and changes **zero fixture schemas**. (If the owner prefers stronger coverage of multi-move self-blunders like `M09`, adding `pv` to Python `infos` and checking 4-ply PV material drop is quantified in Section 3 below.)

---

## 2. Brilliant gap options & trade-offs

### Option (a) — Widen `second_cp` search to Brilliant candidates in `(75, 90)`

Widen `evaluatePositions` in Python and TS to run a second search when `best == played` and either `25 <= w_before <= 75` **or** (`75 < w_before < 90` and `see(pos, mv) <= -2` and `not promotion` and `not is_recapture`). Use `w_before < 90` and `gap >= BRILLIANT_GAP`.

- **Pros:** Keeps the `7 / 16` justified sampled Brilliants that occur between `75%` and `90%` (`B02 16. Bxf7+`, `B26 21. Nxf7`, `B30 35… Rxb3`, `B33 32. Qxd5`, `B37 41. Rxe4`, `B46 11. Bxf7+`, `B47 16. Rxf6`). On the 50-move sample: `16 J / 2 Q / 0 W` at `gap >= 5`, or `14 J / 0 Q / 0 W` at `gap >= 8`. Extra engine cost on new reviews is tiny (`41` positions across 1,000 games = `0.05%` of moves).
- **Cons (severe architectural cost to preserve `reviewKey` identity):**
  - Stored v4–v6 reviews lack `second_cp` for `(75, 90)` candidates (`41` moves across **`40 / 1,000 = 4.0%`** of games).
  - Because a rebuilt v7 review and a fresh v7 review share `reviewKey(pgn, settings, v7)` and **must** have identical labels, `rebuildReview()` cannot upgrade those `4.0%` of reviews to v7 without running Stockfish on the missing `(75, 90)` positions.
  - Maintaining the invariant would require: (1) keeping affected IndexedDB reviews at v6 until a new partial-search worker finishes those 1–2 positions and promotes them to v7 + writes aliases, **and** (2) for serverless `#/share/` links, `.chessreview.json` files, and device backups—which must open with **zero engine calls**—either refusing v4–v6 payloads containing a `(75, 90)` candidate or shipping both v6 and v7 classification logic side-by-side forever.
  - Also couples `evaluatePositions` (the engine runner) to `see()` and `isRecapture`, and requires re-running Stockfish on golden fixtures (`kasparov-topalov-1999.json` plies 71 & 73 sit at `76.7%` and `77.2%` with `second_cp: null`).

### Option (b) — Restrict `Brilliant` to `GREAT_RANGE` (`25 <= w_before <= 75`), where `second_cp` already exists (**Recommended**)

Require `25 <= w_before <= 75`, `is_best`, `not is_recapture`, `see <= -2`, `w_after >= 45`, `not promotion`, and `gap >= BRILLIANT_GAP`.

- **Pros:**
  - **Zero engine calls on upgrade**, **100% `reviewKey`-identity invariant** across IndexedDB, device backups, `.chessreview.json`, and serverless `#/share/` links.
  - **Zero changes to `evaluatePositions`**, zero extra engine work on new reviews, and fixtures reclassify with `reclassify_fixtures.py` (no Stockfish run needed).
  - Unifies `Brilliant` and `Great` on one coherent chess principle: both apply only in **contested positions (`25%–75%`)**—sacrifices in already-decided games (`+2.5` to `+6` pawns) are not `Brilliant`, just as only-moves in already-decided games are not `Great`.
  - Eliminates **`23 / 23 (100%)`** of wrong Brilliants in the 50-move sample (`9 J / 1 Q / 0 W` at `gap >= 4`; `9 J / 0 Q / 0 W` at `gap >= 5`).
- **Cons (quantified):**
  - Loses **`46 / 123 (37.4%)`** of v6 corpus Brilliants (`41` of which were `is_best and not is_recapture`).
  - In the 50-move sample, `(75, 90)` contained `7 / 16 (43.8%)` of the justified Brilliants (`B02`, `B26`, `B30`, `B33`, `B37`, `B46`, `B47`) alongside `4 / 11` questionable and `9 / 23` wrong (`B01, B07, B09, B17, B24, B31, B38, B40`, plus `B36` at 77.2%). Those 7 justified knockout tactics become `Best` instead of `Brilliant`.
  - In `kasparov-topalov-1999.json`: plies 71 (`36. Bf1`, `76.7%`) and 73 (`37. Rd7`, `77.2%`) demote to `Best`, while ply 47 (`24. Rxd4!!`, `46.7%`, `gap = 4.1`), ply 49 (`25. Re7+!!`, `56.7%`, `gap = 18.9`), and ply 59 (`30. Rxb7!!`, `55.5%`, `gap = 5.5`) **all remain `Brilliant` at `BRILLIANT_GAP = 4`** (at `BRILLIANT_GAP = 5`, `24. Rxd4!!` would demote to `Best`).

### Option (c) — Gap-free `Brilliant` using only engine-free inputs

Keep `w_before < 90` (or `<= 75`) without using `gap`, adding only engine-free filters (`is_best`, `not is_recapture`, optionally excluding dead draws `45–55%`).

- **Pros:** Zero engine calls on upgrade; preserves `reviewKey` identity; `(c1)` keeps all `16 / 16` justified sampled Brilliants.
- **Cons:** Precision stays poor because without a runner-up comparison the engine cannot distinguish a necessary sacrifice from a gratuitous one:
  - `(c1)` `is_best and not is_recapture`: still **`8 / 31 (25.8%)` wrong** in the sample (`88 / 123` kept in corpus).
  - `(c2)` `(c1) and w_before <= 75`: still **`3 / 16 (18.8%)` wrong** (`52 / 123` kept in corpus), including dead-draw simplifications like `B05 62. Bc3+` and `B11 40… Rxe3+`.
  - `(c4)` `(c2) and not dead_draw(45..55)`: drops wrong to `0 / 9`, **but** falsely kills real saving sacrifices in equal/drawn positions (`B23`, `B27`, `B28`) and drops justified recall to `6 / 16` (worse than Option (b)'s `9 / 16`).

### Recommendation

**Adopt Option (b) with `BRILLIANT_GAP = 4` (or `5` if the owner prefers 0 questionable over preserving Kasparov's `24. Rxd4!!`), Rule 2 excluding `see >= 2` captures and `<= 2`-legal-move check escapes, and Rule 3 adding `see(pos, mv) > -2`.**

Option (b) achieves the same `0%` wrong rate as Option (a) on contested games while preserving ADR 0012's zero-engine rebuild guarantee across all four interchange paths with zero `evaluatePositions` changes.

> **Reminder from `docs/label-audit-2.md` (circularity caveat):** Because the 50-move Brilliant verdicts were assigned with alternative-move gaps in view, Phase 2 (implementation PR) must validate the chosen Brilliant rule on (a) a **fresh seeded sample judged blind to the gap**, and (b) the **full list of all 123 corpus Brilliants** showing every demoted and kept move for human review.

---

## 3. Measured impact on the 1,000-game corpus (75,275 moves)

All corpus counts below are computed offline directly from `cache/audit-2-standard.ndjson` (zero engine runs); Option (a) sample rows use `cache/brilliant-alt-check.json` for moves with `w_before > 75`.

### 3a. Brilliant options (123 corpus Brilliants; 50-move sample: 16 J / 11 Q / 23 W)

| Option                                        | Corpus kept (of 123) | Sample kept (of 50) | Justified (of 16) | Questionable (of 11) | Wrong (of 23) |    Sample J% / W% | Zero-engine v4+ rebuild?                |
| --------------------------------------------- | -------------------: | ------------------: | ----------------: | -------------------: | ------------: | ----------------: | --------------------------------------- |
| Current (v6)                                  |                  123 |                  50 |                16 |                   11 |            23 |     32.0% / 46.0% | Yes                                     |
| **(a)** `w_before < 90`, `gap >= 5`           |             ~49–52\* |                  18 |                16 |                    2 |             0 |      88.9% / 0.0% | **No** (40/1,000 games need search)     |
| **(a)** `w_before < 90`, `gap >= 8`           |             ~39–41\* |                  14 |                14 |                    0 |             0 |     100.0% / 0.0% | **No** (40/1,000 games need search)     |
| **(b)** `w_before <= 75`, `gap >= 4` _(rec.)_ |               **31** |              **10** |             **9** |                **1** |         **0** |  **90.0% / 0.0%** | **Yes** (keeps Kasparov `24. Rxd4!!`)   |
| **(b)** `w_before <= 75`, `gap >= 5`          |               **30** |               **9** |             **9** |                **0** |         **0** | **100.0% / 0.0%** | **Yes** (demotes Kasparov `24. Rxd4!!`) |
| **(b)** `w_before <= 75`, `gap >= 8`          |                   26 |                   8 |                 8 |                    0 |             0 |     100.0% / 0.0% | Yes                                     |
| **(c1)** Engine-free: `is_best & !recap`      |                   88 |                  31 |                16 |                    7 |             8 |     51.6% / 25.8% | Yes                                     |
| **(c2)** Engine-free: `(c1) & w_before <= 75` |                   52 |                  16 |                 9 |                    4 |             3 |     56.3% / 18.8% | Yes                                     |
| **(c4)** Engine-free: `(c2) & !dead_draw`     |                   23 |                   9 |                 6 |                    3 |             0 |      66.7% / 0.0% | Yes                                     |

\*For Option (a), `[25, 75]` is exact from `cache/audit-2-standard.ndjson` (`30` at `gap >= 5`, `26` at `gap >= 8`); `(75, 90)` has `41` `is_best & !recap` candidates whose gaps are absent in v6, extrapolated from the `19` sampled `(75, 90)` moves in `cache/brilliant-alt-check.json` (`9/19` at `gap >= 5`, `6/19` at `gap >= 8`).

### 3b. Great options (912 corpus Greats; 50-move sample: 27 J / 16 Q / 7 W)

| Option                                               | Corpus kept (demoted) | Sample kept | Justified (of 27) | Questionable (of 16) | Wrong (of 7) |   Sample J% / W% |
| ---------------------------------------------------- | --------------------: | ----------: | ----------------: | -------------------: | -----------: | ---------------: |
| Current (v6)                                         |               912 (0) |          50 |                27 |                   16 |            7 |    54.0% / 14.0% |
| Exclude `cap see >= 3` + `inCheck <= 2`              |            720 (−192) |          41 |                27 |                   13 |            1 |     65.9% / 2.4% |
| **Exclude `cap see >= 2` + `inCheck <= 2` _(rec.)_** |        **694 (−218)** |      **40** |            **27** |               **13** |        **0** | **67.5% / 0.0%** |
| Exclude `cap see >= 2` + `inCheck <= 3`              |            655 (−257) |          38 |                27 |                   11 |            0 |     71.1% / 0.0% |

All 26 moves in the `see == 2` capture delta (`720 → 694`) are obvious material wins (pawns capturing hanging minor pieces like `dxc5`/`cxd5`/`bxc6` or minor pieces capturing hanging rooks like `Bxa1`/`Nxe8`).

### 3c. Miss options (878 corpus Misses; 50-move sample: 39 J / 7 Q / 4 W)

| Option                                      | Corpus kept (demoted) | `allowed` caught (of 57) | Sample kept | Justified (of 39) | Questionable (of 7) | Wrong (of 4) | Needs PV in Python? |
| ------------------------------------------- | --------------------: | -----------------------: | ----------: | ----------------: | ------------------: | -----------: | ------------------- |
| Current (v6)                                |               878 (0) |                   0 / 57 |          50 |                39 |                   7 |            4 | No                  |
| **Exclude `see(played) <= -2` _(rec.)_**    |         **862 (−16)** |               **6 / 57** |      **49** |            **39** |               **7** |        **3** | **No**              |
| Exclude `see(played) <= -1`                 |             840 (−38) |                  10 / 57 |          47 |                38 |                   7 |            2 | No                  |
| Exclude `see <= -2` OR `pvMatDrop(4) <= -2` |             831 (−47) |                  28 / 57 |          47 |                38 |                   7 |            2 | **Yes**             |
| Exclude `loss > prevLoss && loss > 20`      |            679 (−199) |                  21 / 57 |          36 |                25 |                   7 |            4 | No                  |

### 3d. Combined 10-label corpus counts before vs after (75,275 moves)

| Label      | v6 (current) | v7 rec. (`BRILLIANT_GAP = 4`, `Great see >= 2`, `Miss see > -2`) | Delta | v7 alt (`BRILLIANT_GAP = 5`) |
| ---------- | -----------: | ---------------------------------------------------------------: | ----: | ---------------------------: |
| Brilliant  |          123 |                                                               31 |   −92 |                           30 |
| Great      |          912 |                                                              694 |  −218 |                          694 |
| Book       |        5,245 |                                                            5,245 |     0 |                        5,245 |
| Best       |       26,362 |                                                           26,643 |  +281 |                       26,644 |
| Excellent  |       19,604 |                                                           19,633 |   +29 |                       19,633 |
| Good       |        9,147 |                                                            9,147 |     0 |                        9,147 |
| Inaccuracy |        6,569 |                                                            6,569 |     0 |                        6,569 |
| Mistake    |        3,523 |                                                            3,528 |    +5 |                        3,528 |
| Miss       |          878 |                                                              862 |   −16 |                          862 |
| Blunder    |        2,912 |                                                            2,923 |   +11 |                        2,923 |
| **Total**  |   **75,275** |                                                       **75,275** | **0** |                   **75,275** |

Notice: `Book`, `Good`, `Inaccuracy`, accuracy, ACPL, and rating estimates are **unchanged** (`0` moves change accuracy because only label classification changes, never `win_before`/`win_after`/`loss`). Demoted Brilliants become `Best` (`63`) or `Excellent` (`29`, the non-`is_best` moves); demoted Greats become `Best` (`218`); demoted Misses revert to their underlying `Mistake` (`5`) or `Blunder` (`11`).

---

## 4. User migration story & implementation procedure

### User migration (under recommended Option (b))

- **Engine runs required:** **Zero.** `MIN_REBUILD_VERSION` stays `4`.
- **Stored IndexedDB reviews:** Upgraded automatically in place on startup via the existing ADR 0012 cursor/batch driver (`pruneStale`), committing 10 reviews per atomic transaction with progress banner, creating `oldId → newId` entries in the `aliases` store (collapsing v5→v6→v7 chains cleanly), and refreshing Train puzzles' `gameId`, `puzzle.label`, `tactic`, and `perspective` while preserving spaced-repetition progress. No schema version bump is needed (IndexedDB stays at v4).
- **Pending requests:** Re-keyed from v6 to v7 before loading the opening book.
- **Share links (`#/share/`), device backups, and `.chessreview.json` files:** Existing v4, v5, and v6 payloads rebuild cleanly to v7 via `rebuildReview()` with zero Stockfish runs and register aliases so bookmarked links keep resolving.
- **Existing tests to extend:** Add v6-to-v7 upgrade tests (matching the real v5 sample tests in `exchange.test.ts`, `backup.test.ts`, `share.test.ts`, `storage.test.ts`, and `e2e/review.spec.ts`), plus verify v5→v7 multi-hop rebuild directly.

### "Changing a rule" procedure for Phase 2 (per `CONTRIBUTING.md`)

1. Change `reference/python/src/chessreview/analysis.py` and add unit tests in `reference/python/tests/test_analysis.py` covering every boundary of the three new predicates first. Run `pytest`.
2. Regenerate all golden fixtures via `reference/python/reclassify_fixtures.py` (never edit a fixture by hand). Expected fixture diffs: `chesscom-bullet.json` (ply 71), `chesscom-draw.json` (ply 92), `chesscom-promotion.json` (ply 83), `kasparov-topalov-1999.json` (plies 52, 54, 61, 71, 73; plus ply 47 only if `BRILLIANT_GAP = 5`).
3. Bump `ANALYSIS_VERSION` from `6` to `7` in `packages/core/src/rules.ts`, update `packages/core/src/review.ts` (and `packages/core/src/rules.ts` constants) to match Python identically, and verify `packages/core/test/parity.test.ts` + `packages/engine/test/integration.test.ts` pass with zero drift.
4. Update `docs/reading-a-review.md`, `docs/adr/README.md`, `docs/adr/0013-label-rules-v7.md` (`Status: accepted`), and `CHANGELOG.md`.
5. Run validation required by `docs/label-audit-2.md` Finding 1: (a) a fresh seeded Brilliant sample judged blind to the alternative-move gap, and (b) the full list of all 123 corpus Brilliants kept vs demoted, attached in the PR evidence.

---

## Decision

Accepted as recommended:

1. **Brilliant — Option (b):** `is_best and not is_recapture and see <= -2 and 25 <= w_before <= 75 and w_after >= 45 and not promotion and gap is not None and gap >= BRILLIANT_GAP`, with `BRILLIANT_GAP = 4`, `BRILLIANT_RANGE = GREAT_RANGE = (25, 75)`, and `BRILLIANT_SEE = -2`. Option (a) (`75–90%` band) is out of scope and `evaluatePositions` is unchanged.
2. **Great:** Exclude captures with `see(pos, mv) >= GREAT_OBVIOUS_CAPTURE_SEE` (`2`) and check escapes with fewer than `GREAT_MIN_CHECK_ESCAPES` (`3`, i.e., `<= 2`) legal moves.
3. **Miss:** Add `see(pos, mv) > MISS_MAX_SELF_SAC_SEE` (`-2`). Do not add `pv` to Python `infos` (possible later work, out of scope here).
4. **Migration & parity:** `ANALYSIS_VERSION` 6 → 7, `MIN_REBUILD_VERSION` stays `4`, IndexedDB schema stays at v4. Every v4, v5, and v6 stored review, backup, `.chessreview.json` file, and `#/share/` link rebuilds in place with zero engine calls and deep-equals a fresh v7 review built from the same engine records.
5. **Golden fixture diff (regenerated by `reference/python/scripts/reclassify_fixtures.py`):** Exactly the 8 expected plies — `chesscom-bullet.json` ply 71 (`Ke1`, Great → Best), `chesscom-draw.json` ply 92 (`fxe4`, Great → Best), `chesscom-promotion.json` ply 83 (`Bxh1`, Great → Best), and `kasparov-topalov-1999.json` plies 52 (`Kxa5`, Great → Best), 54 (`Ka4`, Great → Best), 61 (`Qxf6`, Great → Best), 71 (`Bf1`, Brilliant → Best), and 73 (`Rd7`, Brilliant → Best). Plies 47 (`24. Rxd4!!`), 49 (`25. Re7+!!`), and 59 (`30. Rxb7!!`) remain `Brilliant`.
6. **Validation:** Full 123-move v6 Brilliant table, blind 61-move Brilliant evaluation (all 31 kept + seeded random 30 demoted, judged without gap or label in view), and `pnpm label-audit` before/after counts are recorded in [`docs/label-rules-v7.md`](../label-rules-v7.md).
