# Label Rules v7 Validation (`ANALYSIS_VERSION` 6 → 7)

Validation of [ADR 0013](adr/0013-label-rules-v7.md) on the round-2 corpus (`data/corpus/audit-2-manifest.json`, 1,000 CC0 Lichess games, 75,275 moves, `standard` preset with `stockfish-19-lite-single`). All v7 reviews were rebuilt offline from `cache/audit-2-standard.ndjson` via `rebuildReview()` with **zero engine calls**.

## 1. `pnpm label-audit` before vs after (all 10 labels, 75,275 moves)

Commands run:

```sh
pnpm label-audit cache/audit-2-standard.ndjson   # v6 (before)
pnpm label-audit cache/audit-2-v7.ndjson         # v7 (rebuilt offline via rebuildReview)
```

| Label      |   v6 count |    v6 share |   v7 count |    v7 share | Delta |
| ---------- | ---------: | ----------: | ---------: | ----------: | ----: |
| Brilliant  |        123 |       0.16% |         31 |       0.04% |   −92 |
| Great      |        912 |       1.21% |        694 |       0.92% |  −218 |
| Book       |      5,245 |       6.97% |      5,245 |       6.97% |     0 |
| Best       |     26,362 |      35.02% |     26,643 |      35.39% |  +281 |
| Excellent  |     19,604 |      26.04% |     19,633 |      26.08% |   +29 |
| Good       |      9,147 |      12.15% |      9,147 |      12.15% |     0 |
| Inaccuracy |      6,569 |       8.73% |      6,569 |       8.73% |     0 |
| Mistake    |      3,523 |       4.68% |      3,528 |       4.69% |    +5 |
| Miss       |        878 |       1.17% |        862 |       1.15% |   −16 |
| Blunder    |      2,912 |       3.87% |      2,923 |       3.88% |   +11 |
| **Total**  | **75,275** | **100.00%** | **75,275** | **100.00%** | **0** |

Total label changes: **326 / 75,275 moves (0.43%)** — 92 Brilliants (63 → Best, 29 → Excellent), 218 Greats (all → Best), and 16 Misses (5 → Mistake, 11 → Blunder). Accuracy, ACPL, and rating estimates are unchanged (`r = 0.38`, winner mean `80.0`, loser mean `71.2`, more accurate player won `86.2%` of 937 decisive games).

### Selected `pnpm label-audit` suspect-pattern checks (v6 → v7)

| Check                                       |       v6 (before) |                         v7 (after) |
| ------------------------------------------- | ----------------: | ---------------------------------: |
| Great: quiet / tactical share               | 380 / 912 (41.7%) |                  380 / 694 (54.8%) |
| Great: winning capture (`see >= 2`)         | 143 / 912 (15.7%) |                     0 / 694 (0.0%) |
| Great: check escape                         | 187 / 912 (20.5%) |                  112 / 694 (16.1%) |
| Brilliant: `80% <= winBefore < 90%`         |  42 / 123 (34.1%) |                      0 / 31 (0.0%) |
| Brilliant: recapture (`isRecapture`)        |    7 / 123 (5.7%) |                      0 / 31 (0.0%) |
| Brilliant: not engine #1 (`0 < loss <= 2%`) |  17 / 123 (13.8%) |                      0 / 31 (0.0%) |
| Miss: total                                 |               878 | 862 (−16 destination-square hangs) |

## 2. Blind Brilliant judgment (61 moves: all 31 kept + seeded random 30 demoted)

### Method & blinding

To avoid the circularity noted in [`docs/label-audit-2.md`](label-audit-2.md) (where Brilliant verdicts were assigned with alternative-move gaps in view), we built a blinded pool of **61 moves**:

- All **31** v6 corpus Brilliants **kept** under v7.
- A seeded random **30** of the **92** v6 corpus Brilliants **demoted** under v7 (Fisher–Yates shuffle with `mulberry32(20261225)`).
- The 61 moves were shuffled (`mulberry32(20261225 ^ 0x5a5a5a5a)`) into anonymous IDs `P01`–`P61`.
- A fresh AI reviewer subagent (zero prior conversation context, restricted to reading only the blind JSON file) received **only** `blindId`, `fen`, `sideToMove`, `movePlayed` (SAN), `engineBestLine` (8-ply SAN from `fen`), and `continuationAfterPlayedMove` (8-ply SAN from `fenAfter`). It saw **no** `gap`, **no** `winBefore`/`winAfter`, **no** `loss`, **no** `see`, **no** v6/v7 label, and **no** game URL or kept/demoted flag. It was not checked by a human player.

Rubric given to the blind judge:

- **justified:** a genuine, purposeful tactical sacrifice or counter-intuitive piece offer that works out concretely in the engine line.
- **questionable:** a working tactic/sacrifice that feels routine, a tactical recapture, a move in a visibly one-sided position, or a move whose brilliance over quieter alternatives is unclear from the position and line alone.
- **wrong:** does not deserve `!!` (inferior to engine's best move, hangs material needlessly, routine simplification/book fork trick, or forced capture/gratuitous sacrifice).

### Blind verdict summary

| Group                               |  Total |      Justified |   Questionable |          Wrong |
| ----------------------------------- | -----: | -------------: | -------------: | -------------: |
| **Kept in v7 (all 31)**             |     31 |     18 (58.1%) |     10 (32.3%) |       3 (9.7%) |
| **Demoted in v7 (random 30 of 92)** |     30 |     12 (40.0%) |      9 (30.0%) |      9 (30.0%) |
| **Total blind pool**                | **61** | **30 (49.2%)** | **19 (31.1%)** | **12 (19.7%)** |

### Blind verdicts by v7 outcome / demotion clause

| v7 outcome / demotion clause | Sampled | Justified | Questionable | Wrong |
| ---------------------------- | ------: | --------: | -----------: | ----: |
| `kept`                       |      31 |        18 |           10 |     3 |
| `w_before > 75`              |      15 |         9 |            6 |     0 |
| `gap < 4`                    |       6 |         3 |            1 |     2 |
| `not is_best`                |       6 |         0 |            2 |     4 |
| `not is_best, w_before > 75` |       3 |         0 |            0 |     3 |

**Takeaways from the blind evaluation:**

1. **Wrong rate drops by more than 3×** between demoted moves (`9 / 30 = 30.0%`) and kept moves (`3 / 31 = 9.7%`), while the justified rate rises from `40.0%` to `58.1%` (`90.3%` justified-or-questionable in kept vs `70.0%` in demoted).
2. **`not is_best` has 0% precision (`0 / 9` justified, `7 / 9` wrong):** requiring `is_best` removes pure false positives with zero justified loss.
3. **Remaining kept false positives (`3 / 31 = 9.7%`):** two early-opening center-fork/pin pawn grabs (`P11 5… Nxe5`, `P34 4. Nxe5`) and one forced capture of a royal fork (`P40 42… Rxf6` against `Nf6+`). None are endgame piece hangs or suboptimal moves.
4. **Confirmed Option (b) trade-off (`w_before > 75`):** `9 / 15` sampled `w_before > 75` moves (e.g., `37. Qc8+`, `20. Rd7`, `14. Bxf7+`) were judged justified when blind to win chance. Per ADR 0013, demoting already-winning positions (`> 75%`) to `Best` is the deliberate trade-off that keeps v4–v6 upgrades 100% engine-free while aligning `Brilliant` and `Great` on the same contested `25–75%` band.

### All 61 blind-judged positions (unblinded after judgment)

| Blind ID | Game & ply                                       | Move        | v7 status             | Demotion clause(s)           | Blind verdict    | Blind reason                                                                                                                         |
| -------- | ------------------------------------------------ | ----------- | --------------------- | ---------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| P01      | [aqvqux6I#28](https://lichess.org/aqvqux6I#28)   | `14… Rxf4`  | kept (`Brilliant`)    | kept                         | **justified**    | Ignores the attack on Qh4 to sacrifice Rxf4 (Qxh4 Rxf1#, Rxf4 Qxe1+), seizing a decisive attack despite being three pawns down.      |
| P02      | [8sELBhoQ#37](https://lichess.org/8sELBhoQ#37)   | `19. Rxe7+` | demoted (`Best`)      | `w_before > 75`              | **questionable** | Neat desperado deflection freeing the trapped b8-knight via Nc6+, but routine and played while already ahead materially.             |
| P03      | [YPnJ3PGe#61](https://lichess.org/YPnJ3PGe#61)   | `31. Rxg5`  | kept (`Brilliant`)    | kept                         | **justified**    | Counter-intuitive exchange sacrifice while in check from Bg5, defusing Black's attack and seizing dark-square counterplay with Qf4.  |
| P04      | [9x2Q5EFp#87](https://lichess.org/9x2Q5EFp#87)   | `44. Bxb2`  | kept (`Brilliant`)    | kept                         | **questionable** | Eliminates the dangerous b2-pawn to reach a drawable R+B vs Q fortress, though Qe1 is already lost to the pin so it is practical.    |
| P05      | [G4FegFwe#180](https://lichess.org/G4FegFwe#180) | `90… Rxf5+` | kept (`Brilliant`)    | kept                         | **justified**    | Only drawing move under check: king moves walk into knight forks leaving winning B+N vs K, while Rxf5+ forces a drawn N vs K ending. |
| P06      | [1l8XIMXO#48](https://lichess.org/1l8XIMXO#48)   | `24… Rxc2`  | kept (`Brilliant`)    | kept                         | **questionable** | Working one-move overload tactic deflecting Qf2 from Rf4 (Qxc2 Qxf4) to win a pawn and blunt White's attack, but feels routine.      |
| P07      | [2lBQ8Rxq#31](https://lichess.org/2lBQ8Rxq#31)   | `16. Nd6+`  | demoted (`Best`)      | `w_before > 75`              | **questionable** | Clean one-move discovered check (Qa5-Nb5-Qg5) winning the queen for a knight, but a routine tactical motif rather than brilliance.   |
| P08      | [bGU9SzOV#95](https://lichess.org/bGU9SzOV#95)   | `48. Rc1`   | demoted (`Best`)      | `gap < 4`                    | **questionable** | Clever defensive move exploiting Qxb8+ if Qxc1 to hold Bd1, but it is just an equal rook-trade offer leading to repetition.          |
| P09      | [8i99u9Np#96](https://lichess.org/8i99u9Np#96)   | `48… Bxh6`  | demoted (`Best`)      | `gap < 4`                    | **justified**    | Sharp saving sacrifice giving up the pinned e5-knight to eliminate the dangerous h6-pawn and reach a drawn R vs B+f3 fortress.       |
| P10      | [9eXcyl3V#26](https://lichess.org/9eXcyl3V#26)   | `13… Nxe4`  | demoted (`Excellent`) | `not is_best`                | **questionable** | Transposes to a routine pin-and-queen-trade tactic winning e4, but not the engine's cleaner Nxb3 move order.                         |
| P11      | [A4kol2WY#10](https://lichess.org/A4kol2WY#10)   | `5… Nxe5`   | kept (`Brilliant`)    | kept                         | **wrong**        | Routine move-5 opening pawn recapture exploiting a trivial pin on Nf3 against Qd1.                                                   |
| P12      | [EDNfUF1O#68](https://lichess.org/EDNfUF1O#68)   | `34… Bxa3`  | demoted (`Best`)      | `w_before > 75`              | **justified**    | Sharp bishop sacrifice while Bd6 is attacked; bxa3 walks into Qb1#, tearing open White's king and seizing a fierce attack.           |
| P13      | [DdRBrOve#31](https://lichess.org/DdRBrOve#31)   | `16. Nxe6`  | demoted (`Best`)      | `w_before > 75`              | **questionable** | Clean discovered attack along the d-file winning Q+p for R+N (fxe6 Rxd8), but a familiar one-move motif that feels routine.          |
| P14      | [BCATt5ls#60](https://lichess.org/BCATt5ls#60)   | `30… Rc6`   | demoted (`Excellent`) | `not is_best, w_before > 75` | **wrong**        | Inferior to Kc7, unnecessarily giving up a rook for a bishop in an already winning position.                                         |
| P15      | [PU0bQcZJ#81](https://lichess.org/PU0bQcZJ#81)   | `41. Rxe4`  | demoted (`Best`)      | `w_before > 75`              | **questionable** | Best practical defense against mate (f3 fails to gxf3+), but near-forced with only two legal moves while already up a full piece.    |
| P16      | [2D4TmwnJ#123](https://lichess.org/2D4TmwnJ#123) | `62. Bc3+`  | demoted (`Best`)      | `gap < 4`                    | **justified**    | Only saving move while down the exchange: sacrifices the bishop with check to uncover Rxg8 and force a dead-drawn R vs R ending.     |
| P17      | [HbZYi7ge#20](https://lichess.org/HbZYi7ge#20)   | `10… Nxe4`  | kept (`Brilliant`)    | kept                         | **justified**    | Sharp tactical knight offer winning back the pawn via the three-move point Nxe4 Qa5+ Nc3 Bxc3+ bxc3 Qxb5.                            |
| P18      | [gQztmqRu#49](https://lichess.org/gQztmqRu#49)   | `25. Nxa6`  | kept (`Brilliant`)    | kept                         | **questionable** | Resourceful desperado creating a strong passed b7-pawn, though Nb8 is already completely trapped with Nxa6 as its only capture.      |
| P19      | [8VccyA5h#31](https://lichess.org/8VccyA5h#31)   | `16. Nxd5`  | kept (`Brilliant`)    | kept                         | **justified**    | Counter-intuitive knight sacrifice into four defenders, exploiting the discovered attack on Ba5 and loose Nd4 (exd5 Bxa5 Qxa5 Qxd4). |
| P20      | [7NdhZbo8#26](https://lichess.org/7NdhZbo8#26)   | `13… Ng4+`  | kept (`Brilliant`)    | kept                         | **justified**    | Concrete kingside knight sacrifice (hxg4 hxg4+ Nh3 gxh3, or Kh1 Nf2+) ripping open the h-file with discovered check.                 |
| P21      | [DU1s6eMr#50](https://lichess.org/DU1s6eMr#50)   | `25… Bxb4`  | demoted (`Excellent`) | `not is_best, w_before > 75` | **wrong**        | Inferior to Rh6 in a position where Black is already up a full queen, and not even a true sacrifice (Nxb4 Qxf3).                     |
| P22      | [72wlfih5#34](https://lichess.org/72wlfih5#34)   | `17… Nxd4`  | demoted (`Best`)      | `w_before > 75`              | **justified**    | Strong tactical knight sacrifice uncovering Rc8 on Qc1 and attacking Rb5, winning Q+p for R+N after exd4 Rxc1.                       |
| P23      | [0E7RcMxK#41](https://lichess.org/0E7RcMxK#41)   | `21. Nxf7`  | demoted (`Best`)      | `w_before > 75`              | **justified**    | Purposeful knight sacrifice while down the exchange and attacked by h6; Kxf7 allows a crushing Qe6+ attack, forcing Qd7 Bh3.         |
| P24      | [D5kiMj78#23](https://lichess.org/D5kiMj78#23)   | `12. Rxf5`  | kept (`Brilliant`)    | kept                         | **justified**    | Sharp rook offer while Bg5 is attacked by h6, exploiting the e7-pin (Nxf5 Bxd8) to win a pawn and launch a kingside attack.          |
| P25      | [0meEpCSc#54](https://lichess.org/0meEpCSc#54)   | `27… Ng4+`  | demoted (`Best`)      | `w_before > 75`              | **justified**    | Concrete knight sacrifice exploiting the discovered check hxg4+ winning Qf3, forcing Kg1 and a crushing kingside attack.             |
| P26      | [EpTH37cu#67](https://lichess.org/EpTH37cu#67)   | `34. Rxf3`  | demoted (`Best`)      | `gap < 4`                    | **wrong**        | Not a voluntary sacrifice: Nf3+ forks Kg1 and Re1, so losing the exchange is forced while White is already up three pawns.           |
| P27      | [ajLO41Gl#60](https://lichess.org/ajLO41Gl#60)   | `30… Ng3`   | kept (`Brilliant`)    | kept                         | **justified**    | Deadly tactical knight sacrifice attacking Rf1; fxg3 allows a forced mate via Rxg2+ Kh1 Rh2+ Kg1 Rag2#.                              |
| P28      | [bY7wwgeK#57](https://lichess.org/bY7wwgeK#57)   | `29. Bxg6`  | kept (`Brilliant`)    | kept                         | **questionable** | Opens the g-file effectively, but Bh5 is already completely trapped with Bxg6 as its only legal move in an exchange-up attack.       |
| P29      | [JnTWMzkB#98](https://lichess.org/JnTWMzkB#98)   | `49… R3xb7` | demoted (`Best`)      | `gap < 4`                    | **wrong**        | Routine forced endgame simplification trading an extra rook for two unstoppable pawns to reach a dead-drawn R vs R ending.           |
| P30      | [W2j0kgt1#89](https://lichess.org/W2j0kgt1#89)   | `45. Bxd2`  | kept (`Brilliant`)    | kept                         | **questionable** | Logical intermediate capture eliminating the d2-pawn before taking the hanging h4-knight (Rxd2 Qxh4), feeling routine.               |
| P31      | [FYKvqTXi#49](https://lichess.org/FYKvqTXi#49)   | `25. Nxf7`  | kept (`Brilliant`)    | kept                         | **justified**    | Decisive knight sacrifice while attacked by f6; Kxf7 Qh5+ Ke7 Bg8 creates an unstoppable mating attack in an equal position.         |
| P32      | [B53VHAFf#10](https://lichess.org/B53VHAFf#10)   | `5… Nxe4`   | demoted (`Excellent`) | `not is_best`                | **wrong**        | Inferior opening inaccuracy instead of O-O, punished by Bxf7+ Kxf7 Nxe4 leaving Black's king exposed.                                |
| P33      | [hl4asCGE#27](https://lichess.org/hl4asCGE#27)   | `14. Bb6+`  | kept (`Brilliant`)    | kept                         | **justified**    | Sharp counterattacking bishop sacrifice while down a piece and with Qe2 attacked by Bg4, winning Black's queen via axb6 Qxe5.        |
| P34      | [D5kiMj78#7](https://lichess.org/D5kiMj78#7)     | `4. Nxe5`   | kept (`Brilliant`)    | kept                         | **wrong**        | Routine move-4 opening book center-fork trick (Nxe5 d4) that merely simplifies into an equal position.                               |
| P35      | [cfptMdmB#39](https://lichess.org/cfptMdmB#39)   | `20. Nd4`   | kept (`Brilliant`)    | kept                         | **justified**    | Counter-intuitive knight offer into four Black attackers, uncovering Rf1 on Qf6 (Nxd4 cxd4!) to win the b5-pawn with tempo.          |
| P36      | [bZtmJc0v#25](https://lichess.org/bZtmJc0v#25)   | `13. Nxb5`  | kept (`Brilliant`)    | kept                         | **questionable** | Captures a pawn guarded only by an a6-pawn pinned to Ra8 along the open a-file; strong with Nd6+, but a routine pin tactic.          |
| P37      | [fENtdM5D#86](https://lichess.org/fENtdM5D#86)   | `43… Rg3`   | kept (`Brilliant`)    | kept                         | **justified**    | Stunning endgame rook sacrifice while Rd3 is attacked; hxg3 allows an unstoppable h2-h1=Q promotion, seizing active counterplay.     |
| P38      | [cLWqUnKx#49](https://lichess.org/cLWqUnKx#49)   | `25. Rxe7+` | kept (`Brilliant`)    | kept                         | **justified**    | Purposeful exchange sacrifice while Ra7 is attacked, opening Black's uncastled king via Bd5 (Bxd5 Nxd5+) and Qh4+.                   |
| P39      | [1d1f6mCw#74](https://lichess.org/1d1f6mCw#74)   | `37… Rxe6`  | kept (`Brilliant`)    | kept                         | **questionable** | Best practical decision giving back the extra exchange to remove the forking e6-knight and save Ng4 via Nf2, though fairly natural.  |
| P40      | [1wi1ul4R#84](https://lichess.org/1wi1ul4R#84)   | `42… Rxf6`  | kept (`Brilliant`)    | kept                         | **wrong**        | Elementary forced capture against a royal fork (Nf6+ forks Kd7 and Rg4) while already up the exchange.                               |
| P41      | [rFQJNNiX#35](https://lichess.org/rFQJNNiX#35)   | `18. Neg5+` | kept (`Brilliant`)    | kept                         | **justified**    | Crisp knight sacrifice while down the exchange; hxg5 Nxg5+ sets up the Ne6 fork on Qd8 and Rf4 to win back the exchange.             |
| P42      | [04poKtuh#23](https://lichess.org/04poKtuh#23)   | `12. Bg6`   | demoted (`Best`)      | `w_before > 75`              | **justified**    | Classic deflection bishop sacrifice attacking Qe8; hxg6 drops Rh8 to Qxh8, while Qe7 allows Bxh7 shattering Black's king.            |
| P43      | [CBCiM5Ut#32](https://lichess.org/CBCiM5Ut#32)   | `16… Nxb4`  | kept (`Brilliant`)    | kept                         | **justified**    | Slick tactical knight sacrifice while Rc5 is attacked, eliminating b4 and uncovering Qxd1 Rxd1 Rxe5 to equalize cleanly.             |
| P44      | [oWc0IUUX#68](https://lichess.org/oWc0IUUX#68)   | `34… Qf2`   | demoted (`Excellent`) | `not is_best`                | **wrong**        | Inferior to the drawing Rd1; White sidesteps the back-rank trap with Qg5+ Kf8 Qb5 and takes over the advantage.                      |
| P45      | [8i99u9Np#113](https://lichess.org/8i99u9Np#113) | `57. Rxf4+` | demoted (`Excellent`) | `not is_best`                | **wrong**        | Routine endgame simplification trading down into bare King vs King, and not even the engine's top move.                              |
| P46      | [czYfbc0F#33](https://lichess.org/czYfbc0F#33)   | `17. Bh7+`  | demoted (`Excellent`) | `not is_best`                | **wrong**        | Inferior move order missing the crushing Qc2 Nxc1 Bh7+ attack, settling instead for equal piece trades after Qd3+.                   |
| P47      | [9GLELNxX#43](https://lichess.org/9GLELNxX#43)   | `22. Bg5`   | kept (`Brilliant`)    | kept                         | **justified**    | Sharp bishop offer onto a square guarded by Qf6, exploiting the e-file x-ray (Qxg5 Rxe6) to trade rooks and win c7 via Bf4.          |
| P48      | [clXokLSZ#60](https://lichess.org/clXokLSZ#60)   | `30… Rd4`   | demoted (`Best`)      | `gap < 4`                    | **justified**    | Stunning rook offer rescuing Rd3; Qxd4 walks into Qxe1+ Kh2 Bxe5+ winning White's queen, forcing a winning endgame.                  |
| P49      | [0x6MAHK5#36](https://lichess.org/0x6MAHK5#36)   | `18… Nxh4`  | demoted (`Best`)      | `w_before > 75`              | **questionable** | Simple one-move removing-the-defender tactic (Rxh4 Bxg5) winning a pawn while already up the exchange.                               |
| P50      | [grOa56iF#39](https://lichess.org/grOa56iF#39)   | `20. Rd7`   | demoted (`Best`)      | `w_before > 75`              | **justified**    | Decisive deflection rook sacrifice (Qxd7 Bxf6# is checkmate), forcing Black to surrender the queen for the rook.                     |
| P51      | [E6doTDpg#27](https://lichess.org/E6doTDpg#27)   | `14. Bxf7+` | demoted (`Best`)      | `w_before > 75`              | **justified**    | Sharp bishop sacrifice while both Qh5 and Nd4 are attacked; Kxf7 fxg6+ rips open Black's king and wins Rh8.                          |
| P52      | [5sAyVdNd#33](https://lichess.org/5sAyVdNd#33)   | `17. Nxe4`  | demoted (`Best`)      | `w_before > 75`              | **questionable** | Neat tactical pawn capture relying on Rxe4 Qxd3 recovering Nd3 with tempo, but a routine calculation rather than a sacrifice.        |
| P53      | [czdY02EK#24](https://lichess.org/czdY02EK#24)   | `12… Bxh2+` | kept (`Brilliant`)    | kept                         | **questionable** | Classic desperado zwischenzug grabbing h2 with check before recapturing the hanging g6-bishop, a routine tactical recapture.         |
| P54      | [AvsGJc3e#61](https://lichess.org/AvsGJc3e#61)   | `31. Bxg7`  | kept (`Brilliant`)    | kept                         | **justified**    | Clever bishop sacrifice winning a pawn because Qxg7 runs into Qd3+ Kg8 Nxe6, recovering the piece with tempo on Qg7.                 |
| P55      | [ajLO41Gl#29](https://lichess.org/ajLO41Gl#29)   | `15. Bxh6`  | kept (`Brilliant`)    | kept                         | **questionable** | Working one-move overload sacrifice on g7 (gxh6 Qxf6) winning a pawn and exposing Black's king, though fairly routine.               |
| P56      | [W2j0kgt1#125](https://lichess.org/W2j0kgt1#125) | `63. Qxc5+` | demoted (`Excellent`) | `not is_best`                | **questionable** | Clever practical conversion sacrificing the queen to force f8=Q, but not the engine's top move Kd4 in an already winning ending.     |
| P57      | [cqIPyX5u#73](https://lichess.org/cqIPyX5u#73)   | `37. Qc8+`  | demoted (`Best`)      | `w_before > 75`              | **justified**    | Clean deflection queen sacrifice (Rxc8 Rxc8+ Kh7 a8=Q) breaking the a8-blockade and forcing a decisive conversion.                   |
| P58      | [bY7wwgeK#47](https://lichess.org/bY7wwgeK#47)   | `24. Bh5`   | kept (`Brilliant`)    | kept                         | **justified**    | Gorgeous kingside bishop sacrifice exploiting the g-file x-ray on Kg8 (gxh5 Qxh5 pins Ng5), tearing open Black's king.               |
| P59      | [bvV9vqY6#70](https://lichess.org/bvV9vqY6#70)   | `35… Rxb3`  | demoted (`Best`)      | `w_before > 75`              | **justified**    | Concrete breakthrough rook sacrifice clearing the a-pawn (axb3 a2 Rg6+ Kf7 Ra6 a1=Q+ Rxa1 Bxa1) to win White's rook.                 |
| P60      | [2OXc2NOa#57](https://lichess.org/2OXc2NOa#57)   | `29. Rxg6+` | kept (`Brilliant`)    | kept                         | **questionable** | Clean one-move removing-the-defender check (fxg6 Kxh4) winning a piece from two pawns down, though a fairly routine tactic.          |
| P61      | [A5gBju8Z#76](https://lichess.org/A5gBju8Z#76)   | `38… Rxb6`  | demoted (`Excellent`) | `not is_best, w_before > 75` | **wrong**        | Inferior to Rhd2, unnecessarily giving back an extra exchange in an already completely won endgame up three pawns.                   |

## 3. All 123 v6 corpus Brilliants (kept vs demoted in v7)

Clause distribution across all 123 v6 Brilliants:

| Outcome / failing clause(s)  | Count |
| ---------------------------- | ----: |
| `w_before > 75`              |    36 |
| `kept`                       |    31 |
| `gap < 4`                    |    21 |
| `not is_best`                |    19 |
| `not is_best, w_before > 75` |     9 |
| `recapture`                  |     3 |
| `recapture, gap < 4`         |     2 |
| `not is_best, recapture`     |     1 |
| `recapture, w_before > 75`   |     1 |

Note: `gap` is `—` whenever `second_cp` is not searched (i.e. `not is_best` or `w_before > 75`). Every move with `is_best` and `25 <= w_before <= 75` has an exact `gap`.

|   # | Game & ply                                       | Move        | `w_before` | `gap` | `see` | v7 label  | Rule clause(s)               |
| --: | ------------------------------------------------ | ----------- | ---------: | ----: | ----: | --------- | ---------------------------- |
|   1 | [89ux0r3R#28](https://lichess.org/89ux0r3R#28)   | `14… Nxf2`  |      88.7% |     — |    -2 | Excellent | `not is_best, w_before > 75` |
|   2 | [2OXc2NOa#57](https://lichess.org/2OXc2NOa#57)   | `29. Rxg6+` |      69.8% | 40.4% |    -2 | Brilliant | kept                         |
|   3 | [bnE0Xeva#49](https://lichess.org/bnE0Xeva#49)   | `25. Bxf7+` |      87.5% |     — |    -2 | Excellent | `not is_best, w_before > 75` |
|   4 | [2D4TmwnJ#123](https://lichess.org/2D4TmwnJ#123) | `62. Bc3+`  |      50.1% |  2.0% |    -3 | Best      | `gap < 4`                    |
|   5 | [9WjkvIKm#31](https://lichess.org/9WjkvIKm#31)   | `16. Bxf7+` |      82.2% |     — |    -2 | Best      | `w_before > 75`              |
|   6 | [A8XLkXg8#14](https://lichess.org/A8XLkXg8#14)   | `7… Bxd2+`  |      88.5% |     — |    -2 | Best      | `w_before > 75`              |
|   7 | [ajyzPknX#65](https://lichess.org/ajyzPknX#65)   | `33. Nxa5`  |      47.5% |     — |    -2 | Excellent | `not is_best`                |
|   8 | [pXb5m4sB#9](https://lichess.org/pXb5m4sB#9)     | `5. Nxe4`   |      66.4% |     — |    -2 | Excellent | `not is_best`                |
|   9 | [4jeFmCMP#34](https://lichess.org/4jeFmCMP#34)   | `17… Bxh3`  |      60.2% |  2.4% |    -2 | Best      | `gap < 4`                    |
|  10 | [6Beco9pl#33](https://lichess.org/6Beco9pl#33)   | `17. Qxe8`  |      58.7% |  1.3% |    -4 | Best      | `gap < 4`                    |
|  11 | [A5gBju8Z#76](https://lichess.org/A5gBju8Z#76)   | `38… Rxb6`  |      89.5% |     — |    -2 | Excellent | `not is_best, w_before > 75` |
|  12 | [8VccyA5h#31](https://lichess.org/8VccyA5h#31)   | `16. Nxd5`  |      46.8% | 18.4% |    -2 | Brilliant | kept                         |
|  13 | [ChQauT6Q#37](https://lichess.org/ChQauT6Q#37)   | `19. Rxh5`  |      53.1% |  7.5% |    -2 | Best      | `recapture`                  |
|  14 | [0SKdZrfg#47](https://lichess.org/0SKdZrfg#47)   | `24. Bh6`   |      86.5% |     — |    -3 | Excellent | `not is_best, w_before > 75` |
|  15 | [8i99u9Np#76](https://lichess.org/8i99u9Np#76)   | `38… Rxc7`  |      50.0% |     — |    -4 | Excellent | `not is_best, recapture`     |
|  16 | [8i99u9Np#96](https://lichess.org/8i99u9Np#96)   | `48… Bxh6`  |      49.4% |  3.9% |    -2 | Best      | `gap < 4`                    |
|  17 | [8i99u9Np#113](https://lichess.org/8i99u9Np#113) | `57. Rxf4+` |      50.0% |     — |    -2 | Excellent | `not is_best`                |
|  18 | [c4SkFLN2#47](https://lichess.org/c4SkFLN2#47)   | `24. Nf6+`  |      87.6% |     — |    -3 | Best      | `w_before > 75`              |
|  19 | [DU1s6eMr#50](https://lichess.org/DU1s6eMr#50)   | `25… Bxb4`  |      88.0% |     — |    -2 | Excellent | `not is_best, w_before > 75` |
|  20 | [aqvqux6I#28](https://lichess.org/aqvqux6I#28)   | `14… Rxf4`  |      57.8% | 32.2% |    -4 | Brilliant | kept                         |
|  21 | [cy7uz8I1#80](https://lichess.org/cy7uz8I1#80)   | `40… Rxe3+` |      49.3% | -0.5% |    -2 | Best      | `gap < 4`                    |
|  22 | [A4kol2WY#10](https://lichess.org/A4kol2WY#10)   | `5… Nxe5`   |      49.6% |  8.8% |    -2 | Brilliant | kept                         |
|  23 | [bvV9vqY6#70](https://lichess.org/bvV9vqY6#70)   | `35… Rxb3`  |      82.2% |     — |    -2 | Best      | `w_before > 75`              |
|  24 | [cyAW45Qi#25](https://lichess.org/cyAW45Qi#25)   | `13. Ne6`   |      57.7% |  0.8% |    -2 | Best      | `gap < 4`                    |
|  25 | [0E7RcMxK#41](https://lichess.org/0E7RcMxK#41)   | `21. Nxf7`  |      88.2% |     — |    -2 | Best      | `w_before > 75`              |
|  26 | [1d1f6mCw#74](https://lichess.org/1d1f6mCw#74)   | `37… Rxe6`  |      50.0% |  9.7% |    -2 | Brilliant | kept                         |
|  27 | [1VS25bxo#13](https://lichess.org/1VS25bxo#13)   | `7. Nd6+`   |      52.9% |     — |    -3 | Excellent | `not is_best`                |
|  28 | [5XABxmJW#44](https://lichess.org/5XABxmJW#44)   | `22… Bxf2+` |      85.6% |     — |    -2 | Best      | `w_before > 75`              |
|  29 | [B53VHAFf#10](https://lichess.org/B53VHAFf#10)   | `5… Nxe4`   |      46.7% |     — |    -2 | Excellent | `not is_best`                |
|  30 | [B53VHAFf#11](https://lichess.org/B53VHAFf#11)   | `6. Bxf7+`  |      54.8% |  2.6% |    -2 | Best      | `gap < 4`                    |
|  31 | [czdY02EK#24](https://lichess.org/czdY02EK#24)   | `12… Bxh2+` |      47.4% |  9.4% |    -2 | Brilliant | kept                         |
|  32 | [1l8XIMXO#48](https://lichess.org/1l8XIMXO#48)   | `24… Rxc2`  |      56.9% |  9.3% |    -4 | Brilliant | kept                         |
|  33 | [1Y8eOxaN#24](https://lichess.org/1Y8eOxaN#24)   | `12… Nxe5`  |      56.2% |  6.8% |    -2 | Best      | `recapture`                  |
|  34 | [cqIPyX5u#73](https://lichess.org/cqIPyX5u#73)   | `37. Qc8+`  |      89.6% |     — |    -4 | Best      | `w_before > 75`              |
|  35 | [czYfbc0F#33](https://lichess.org/czYfbc0F#33)   | `17. Bh7+`  |      66.9% |     — |    -3 | Excellent | `not is_best`                |
|  36 | [DPqStNu5#130](https://lichess.org/DPqStNu5#130) | `65… Bxe6`  |      50.3% |     — |    -2 | Excellent | `not is_best`                |
|  37 | [08EuxtJm#22](https://lichess.org/08EuxtJm#22)   | `11… Nxe4`  |      50.6% |     — |    -2 | Excellent | `not is_best`                |
|  38 | [1WUEgp4b#11](https://lichess.org/1WUEgp4b#11)   | `6. Nxe4`   |      48.8% |  0.4% |    -2 | Best      | `recapture, gap < 4`         |
|  39 | [2MnQB3Oc#57](https://lichess.org/2MnQB3Oc#57)   | `29. Bxc5`  |      82.6% |     — |    -2 | Best      | `recapture, w_before > 75`   |
|  40 | [5M96ePzN#44](https://lichess.org/5M96ePzN#44)   | `22… Qxc8`  |      85.1% |     — |    -4 | Best      | `w_before > 75`              |
|  41 | [bZtmJc0v#25](https://lichess.org/bZtmJc0v#25)   | `13. Nxb5`  |      49.5% |  7.2% |    -2 | Brilliant | kept                         |
|  42 | [EDNfUF1O#68](https://lichess.org/EDNfUF1O#68)   | `34… Bxa3`  |      82.7% |     — |    -2 | Best      | `w_before > 75`              |
|  43 | [2lBQ8Rxq#31](https://lichess.org/2lBQ8Rxq#31)   | `16. Nd6+`  |      82.3% |     — |    -2 | Best      | `w_before > 75`              |
|  44 | [7NdhZbo8#26](https://lichess.org/7NdhZbo8#26)   | `13… Ng4+`  |      51.6% | 11.6% |    -2 | Brilliant | kept                         |
|  45 | [bovQUPub#63](https://lichess.org/bovQUPub#63)   | `32. Qxd5`  |      86.7% |     — |    -5 | Best      | `w_before > 75`              |
|  46 | [cfptMdmB#39](https://lichess.org/cfptMdmB#39)   | `20. Nd4`   |      60.1% |  8.8% |    -3 | Brilliant | kept                         |
|  47 | [clXokLSZ#60](https://lichess.org/clXokLSZ#60)   | `30… Rd4`   |      73.8% | -3.3% |    -5 | Best      | `gap < 4`                    |
|  48 | [D5kiMj78#7](https://lichess.org/D5kiMj78#7)     | `4. Nxe5`   |      56.6% |  4.3% |    -2 | Brilliant | kept                         |
|  49 | [D5kiMj78#23](https://lichess.org/D5kiMj78#23)   | `12. Rxf5`  |      65.4% |  8.7% |    -2 | Brilliant | kept                         |
|  50 | [DdRBrOve#31](https://lichess.org/DdRBrOve#31)   | `16. Nxe6`  |      80.7% |     — |    -2 | Best      | `w_before > 75`              |
|  51 | [E6doTDpg#27](https://lichess.org/E6doTDpg#27)   | `14. Bxf7+` |      85.6% |     — |    -2 | Best      | `w_before > 75`              |
|  52 | [0J8nppnM#98](https://lichess.org/0J8nppnM#98)   | `49… Bxd5`  |      89.7% |     — |    -2 | Best      | `w_before > 75`              |
|  53 | [47bNOqti#60](https://lichess.org/47bNOqti#60)   | `30… Rxc4`  |      88.1% |     — |    -2 | Best      | `w_before > 75`              |
|  54 | [5DeoGFza#9](https://lichess.org/5DeoGFza#9)     | `5. Nxe5`   |      53.9% |  3.6% |    -2 | Best      | `gap < 4`                    |
|  55 | [5sAyVdNd#33](https://lichess.org/5sAyVdNd#33)   | `17. Nxe4`  |      77.2% |     — |    -2 | Best      | `w_before > 75`              |
|  56 | [8sELBhoQ#37](https://lichess.org/8sELBhoQ#37)   | `19. Rxe7+` |      88.5% |     — |    -2 | Best      | `w_before > 75`              |
|  57 | [9eXcyl3V#26](https://lichess.org/9eXcyl3V#26)   | `13… Nxe4`  |      69.0% |     — |    -2 | Excellent | `not is_best`                |
|  58 | [9x2Q5EFp#87](https://lichess.org/9x2Q5EFp#87)   | `44. Bxb2`  |      52.9% |  6.3% |    -2 | Brilliant | kept                         |
|  59 | [0x6MAHK5#36](https://lichess.org/0x6MAHK5#36)   | `18… Nxh4`  |      83.0% |     — |    -2 | Best      | `w_before > 75`              |
|  60 | [oWc0IUUX#68](https://lichess.org/oWc0IUUX#68)   | `34… Qf2`   |      50.0% |     — |    -9 | Excellent | `not is_best`                |
|  61 | [PU0bQcZJ#81](https://lichess.org/PU0bQcZJ#81)   | `41. Rxe4`  |      84.6% |     — |    -2 | Best      | `w_before > 75`              |
|  62 | [rFQJNNiX#35](https://lichess.org/rFQJNNiX#35)   | `18. Neg5+` |      74.3% |  5.1% |    -2 | Brilliant | kept                         |
|  63 | [04poKtuh#23](https://lichess.org/04poKtuh#23)   | `12. Bg6`   |      77.6% |     — |    -2 | Best      | `w_before > 75`              |
|  64 | [0meEpCSc#54](https://lichess.org/0meEpCSc#54)   | `27… Ng4+`  |      80.1% |     — |    -2 | Best      | `w_before > 75`              |
|  65 | [1wi1ul4R#84](https://lichess.org/1wi1ul4R#84)   | `42… Rxf6`  |      50.2% | 24.7% |    -2 | Brilliant | kept                         |
|  66 | [2zlXrvgG#77](https://lichess.org/2zlXrvgG#77)   | `39. Rxe6+` |      86.0% |     — |    -2 | Best      | `w_before > 75`              |
|  67 | [72wlfih5#34](https://lichess.org/72wlfih5#34)   | `17… Nxd4`  |      80.3% |     — |    -2 | Best      | `w_before > 75`              |
|  68 | [BCATt5ls#60](https://lichess.org/BCATt5ls#60)   | `30… Rc6`   |      85.2% |     — |    -2 | Excellent | `not is_best, w_before > 75` |
|  69 | [bGU9SzOV#89](https://lichess.org/bGU9SzOV#89)   | `45. Rc6`   |      50.0% |     — |    -5 | Excellent | `not is_best`                |
|  70 | [bGU9SzOV#93](https://lichess.org/bGU9SzOV#93)   | `47. Rc6`   |      50.0% |     — |    -5 | Excellent | `not is_best`                |
|  71 | [bGU9SzOV#95](https://lichess.org/bGU9SzOV#95)   | `48. Rc1`   |      50.0% |  1.7% |    -5 | Best      | `gap < 4`                    |
|  72 | [CBCiM5Ut#32](https://lichess.org/CBCiM5Ut#32)   | `16… Nxb4`  |      46.5% | 29.4% |    -2 | Brilliant | kept                         |
|  73 | [DKfzqaAI#59](https://lichess.org/DKfzqaAI#59)   | `30. Rxg7+` |      45.0% | -2.2% |    -2 | Best      | `gap < 4`                    |
|  74 | [EXh64LBw#21](https://lichess.org/EXh64LBw#21)   | `11. Bxf7+` |      87.5% |     — |    -2 | Best      | `w_before > 75`              |
|  75 | [fENtdM5D#86](https://lichess.org/fENtdM5D#86)   | `43… Rg3`   |      50.0% | 39.9% |    -4 | Brilliant | kept                         |
|  76 | [FYKvqTXi#49](https://lichess.org/FYKvqTXi#49)   | `25. Nxf7`  |      60.0% | 10.7% |    -2 | Brilliant | kept                         |
|  77 | [G0KSeafS#59](https://lichess.org/G0KSeafS#59)   | `30. Bxf5`  |      48.6% | 21.0% |    -2 | Best      | `recapture`                  |
|  78 | [G4FegFwe#180](https://lichess.org/G4FegFwe#180) | `90… Rxf5+` |      47.8% | 15.1% |    -2 | Brilliant | kept                         |
|  79 | [G4FegFwe#186](https://lichess.org/G4FegFwe#186) | `93… Re5`   |      50.3% |     — |    -5 | Excellent | `not is_best`                |
|  80 | [GOXOxSeT#29](https://lichess.org/GOXOxSeT#29)   | `15. Nxd5`  |      74.5% |  1.6% |    -2 | Best      | `recapture, gap < 4`         |
|  81 | [gQztmqRu#49](https://lichess.org/gQztmqRu#49)   | `25. Nxa6`  |      50.0% | 11.0% |    -2 | Brilliant | kept                         |
|  82 | [HbZYi7ge#20](https://lichess.org/HbZYi7ge#20)   | `10… Nxe4`  |      61.0% | 20.6% |    -2 | Brilliant | kept                         |
|  83 | [0FQhd8CF#60](https://lichess.org/0FQhd8CF#60)   | `30… Bxc2`  |      51.9% |  0.6% |    -2 | Best      | `gap < 4`                    |
|  84 | [1OUH9HUy#31](https://lichess.org/1OUH9HUy#31)   | `16. Rxf6`  |      75.9% |     — |    -2 | Best      | `w_before > 75`              |
|  85 | [2URExADJ#28](https://lichess.org/2URExADJ#28)   | `14… Nxd4`  |      50.9% |     — |    -2 | Excellent | `not is_best`                |
|  86 | [3ofYMhCu#80](https://lichess.org/3ofYMhCu#80)   | `40… Rxf4+` |      78.6% |     — |    -4 | Best      | `w_before > 75`              |
|  87 | [3ofYMhCu#92](https://lichess.org/3ofYMhCu#92)   | `46… Ng3`   |      88.3% |     — |    -3 | Best      | `w_before > 75`              |
|  88 | [3P56048Y#41](https://lichess.org/3P56048Y#41)   | `21. Bh5`   |      48.4% |  2.4% |    -3 | Best      | `gap < 4`                    |
|  89 | [4OwfU3Oi#41](https://lichess.org/4OwfU3Oi#41)   | `21. Nf5`   |      88.0% |     — |    -2 | Best      | `w_before > 75`              |
|  90 | [63HTo3J4#34](https://lichess.org/63HTo3J4#34)   | `17… Nd4`   |      47.2% |  1.4% |    -3 | Best      | `gap < 4`                    |
|  91 | [7ynwnp0j#164](https://lichess.org/7ynwnp0j#164) | `82… Rxf5`  |      85.2% |     — |    -4 | Excellent | `not is_best, w_before > 75` |
|  92 | [7ZBvFKYQ#51](https://lichess.org/7ZBvFKYQ#51)   | `26. Rg7`   |      52.7% |     — |    -5 | Excellent | `not is_best`                |
|  93 | [ajLO41Gl#29](https://lichess.org/ajLO41Gl#29)   | `15. Bxh6`  |      62.8% |  9.8% |    -2 | Brilliant | kept                         |
|  94 | [ajLO41Gl#60](https://lichess.org/ajLO41Gl#60)   | `30… Ng3`   |      49.4% | 19.1% |    -2 | Brilliant | kept                         |
|  95 | [ajLO41Gl#61](https://lichess.org/ajLO41Gl#61)   | `31. Rxd6`  |      50.0% |     — |    -2 | Excellent | `not is_best`                |
|  96 | [AvsGJc3e#61](https://lichess.org/AvsGJc3e#61)   | `31. Bxg7`  |      60.2% |  6.2% |    -2 | Brilliant | kept                         |
|  97 | [AvsGJc3e#83](https://lichess.org/AvsGJc3e#83)   | `42. Re2`   |      86.8% |     — |    -5 | Best      | `w_before > 75`              |
|  98 | [bY7wwgeK#47](https://lichess.org/bY7wwgeK#47)   | `24. Bh5`   |      62.4% |  8.1% |    -2 | Brilliant | kept                         |
|  99 | [bY7wwgeK#57](https://lichess.org/bY7wwgeK#57)   | `29. Bxg6`  |      67.2% | 24.1% |    -2 | Brilliant | kept                         |
| 100 | [cDlsDo0O#18](https://lichess.org/cDlsDo0O#18)   | `9… Nb4`    |      52.6% |     — |    -2 | Excellent | `not is_best`                |
| 101 | [cLWqUnKx#49](https://lichess.org/cLWqUnKx#49)   | `25. Rxe7+` |      74.3% | 19.9% |    -2 | Brilliant | kept                         |
| 102 | [cndoizHJ#109](https://lichess.org/cndoizHJ#109) | `55. Rxf2+` |      85.3% |     — |    -4 | Best      | `w_before > 75`              |
| 103 | [cSJ8kEt1#141](https://lichess.org/cSJ8kEt1#141) | `71. Rxh2`  |      48.7% | -0.3% |    -4 | Best      | `gap < 4`                    |
| 104 | [D5X2BDah#32](https://lichess.org/D5X2BDah#32)   | `16… Nxd5`  |      60.3% |  2.0% |    -2 | Best      | `gap < 4`                    |
| 105 | [EpTH37cu#67](https://lichess.org/EpTH37cu#67)   | `34. Rxf3`  |      54.0% |  3.8% |    -2 | Best      | `gap < 4`                    |
| 106 | [FEHXaFJ2#116](https://lichess.org/FEHXaFJ2#116) | `58… Nxc4`  |      50.7% |  0.6% |    -2 | Best      | `gap < 4`                    |
| 107 | [FyIHQEvj#58](https://lichess.org/FyIHQEvj#58)   | `29… Ne2+`  |      86.9% |     — |    -3 | Best      | `w_before > 75`              |
| 108 | [grOa56iF#39](https://lichess.org/grOa56iF#39)   | `20. Rd7`   |      89.0% |     — |    -5 | Best      | `w_before > 75`              |
| 109 | [HHVYhiQE#55](https://lichess.org/HHVYhiQE#55)   | `28. Rxe6`  |      88.7% |     — |    -2 | Best      | `w_before > 75`              |
| 110 | [hl4asCGE#27](https://lichess.org/hl4asCGE#27)   | `14. Bb6+`  |      73.9% | 51.0% |    -3 | Brilliant | kept                         |
| 111 | [hl4asCGE#69](https://lichess.org/hl4asCGE#69)   | `35. Qxd8+` |      86.2% |     — |    -4 | Best      | `w_before > 75`              |
| 112 | [HVeydgjc#64](https://lichess.org/HVeydgjc#64)   | `32… Ng6`   |      88.6% |     — |    -3 | Excellent | `not is_best, w_before > 75` |
| 113 | [2nuWRTXx#84](https://lichess.org/2nuWRTXx#84)   | `42… Nb3`   |      82.3% |     — |    -3 | Excellent | `not is_best, w_before > 75` |
| 114 | [8lHwYhQy#38](https://lichess.org/8lHwYhQy#38)   | `19… Rxb2+` |      89.2% |     — |    -4 | Best      | `w_before > 75`              |
| 115 | [9GLELNxX#43](https://lichess.org/9GLELNxX#43)   | `22. Bg5`   |      64.1% |  9.1% |    -3 | Brilliant | kept                         |
| 116 | [JnTWMzkB#98](https://lichess.org/JnTWMzkB#98)   | `49… R3xb7` |      50.0% | -0.4% |    -3 | Best      | `gap < 4`                    |
| 117 | [ofNoBvJp#58](https://lichess.org/ofNoBvJp#58)   | `29… Rxa7`  |      49.8% |  0.3% |    -2 | Best      | `gap < 4`                    |
| 118 | [W2j0kgt1#43](https://lichess.org/W2j0kgt1#43)   | `22. Nxf7`  |      50.0% |  3.5% |    -2 | Best      | `gap < 4`                    |
| 119 | [W2j0kgt1#89](https://lichess.org/W2j0kgt1#89)   | `45. Bxd2`  |      50.6% | 30.8% |    -2 | Brilliant | kept                         |
| 120 | [W2j0kgt1#125](https://lichess.org/W2j0kgt1#125) | `63. Qxc5+` |      51.3% |     — |    -4 | Excellent | `not is_best`                |
| 121 | [xge4hXWi#80](https://lichess.org/xge4hXWi#80)   | `40… Bf1`   |      73.6% |     — |    -3 | Excellent | `not is_best`                |
| 122 | [YPnJ3PGe#61](https://lichess.org/YPnJ3PGe#61)   | `31. Rxg5`  |      53.3% | 10.8% |    -2 | Brilliant | kept                         |
| 123 | [YPnJ3PGe#92](https://lichess.org/YPnJ3PGe#92)   | `46… Qg1`   |      89.3% |     — |    -4 | Best      | `w_before > 75`              |
