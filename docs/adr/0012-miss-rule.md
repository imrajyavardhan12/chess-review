# ADR 0012: Miss requires staying at least even, and durable link aliases across rule upgrades

Status: accepted

## Context

Under `ANALYSIS_VERSION` 4–5, a Mistake or Blunder right after an opponent's 10%+ win-chance error from an
at-least-even position (`winBefore >= 50`) was labelled **Miss**, regardless of where the move left the player.
Auditing 240 rated Lichess games (19,650 moves, Standard preset) showed that 282 of 518 Misses (54%) left the
player worse than even (`winAfter < 50`), and 217 of those were blunder-sized losses. Calling a move that threw
away a winning position into a lost one a "Miss" hid real blunders and caused the tactic explainer to lead with
what the player missed rather than what the move allowed.

Because `ANALYSIS_VERSION` is part of `reviewKey()`, bumping `ANALYSIS_VERSION` from 5 to 6 changes every
rebuilt review's id. This is the first release that rebuilds every user's stored reviews in place on startup,
so four upgrade questions had to be settled alongside the rule:

1. **Failed opening-book fetch on startup:** `openStore()` previously caught any error from `pruneStale()` and
   fell back to an empty `memoryStore()`, making the app appear empty if the book chunk failed to load.
2. **Unfinished requests:** `pruneStale()` re-keyed `reviews`, `meta`, and `puzzles`, but left pending
   `requests` under v5 ids, so an interrupted batch resumed and saved under an id the game list could not find.
3. **Existing `#/review/<id>` bookmarks and links:** Rebuilt reviews get a new id, breaking saved bookmarks
   and deep-links (`#/review/<oldId>?ply=<n>`) unless old ids resolve to their rebuilt target.
4. **Upgrade responsiveness and downstream labels:** Rebuilding 200+ stored reviews synchronously blocks the
   main thread, and stored Train puzzles carry a copy of the move's `label`, `tactic`, and `perspective`.

## Decision

- **Require `winAfter >= 50` for Miss (`ANALYSIS_VERSION` 6, issue #13 option 2).** A Mistake or Blunder right
  after an opponent's error (`prevLoss >= 10`, `winBefore >= 50`) becomes a Miss only if the player finishes at
  least even (`winAfter >= 50`). Otherwise it keeps its `Mistake` or `Blunder` label. Changed first in
  `reference/python/src/chessreview/analysis.py`, fixtures reclassified with `reclassify_fixtures.py`, then
  matched in `packages/core/src/review.ts`.
- **Keep IndexedDB on book-load failure and never delete unrebuildable v4+ reviews.** Only a failure to open
  IndexedDB falls back to `memoryStore()`. If `pruneStale()` fails (for example, offline book chunk fetch),
  `openStore()` logs a warning, deletes nothing, and returns the real IndexedDB store with existing reviews
  readable; the upgrade retries on the next start. If `rebuildReview()` throws on an individual v4+ review,
  that review is logged and kept readable with its link and puzzles untouched rather than pruned. Pre-v4
  reviews (which lack engine lines) are still pruned.
- **Re-key pending requests before loading the opening book, and refresh Train puzzles resiliently.**
  `pruneStale()` re-keys stored `requests` one by one using their recorded `pgn`, `preset`, and `engine`
  (falling back to the shipped engine for pre-selectable requests) _before_ fetching the opening book, so even
  if the book download fails, `resumePending()` still saves completed reviews under v6 ids while existing
  reviews remain untouched. Unreadable requests are skipped instead of aborting the upgrade, and any request
  whose upgraded review already exists is dropped. Rebuilt reviews also refresh matching Train puzzles'
  `gameId`, `puzzle.label`, `tactic`, and `perspective` (loading the tactics explainer lazily only when
  matching puzzles exist, keeping it out of the entry bundle; if that chunk fails to download, the error is
  logged and the batch still commits with refreshed `gameId` and `puzzle.label`) while preserving
  spaced-repetition progress.
- **Store `oldId -> newId` links in an IndexedDB `aliases` store (schema v3 → v4) and coordinate open tabs.**
  Written atomically alongside each rebuilt batch, restored backup, or imported v5 review file (collapsing
  multi-hop chains `a -> b -> c` to `a -> c`), consulted by `ReviewService` (`open`, `subscribe`, `stored`,
  `deleteReview`, `cancel`), and deleted whenever the target review is deleted or storage is cleared, so old
  links to a deleted review report missing. Downloading a review file from an old link exports the stored
  review's canonical v6 id so the file re-imports cleanly. `openDB` wires `blocked` (showing a banner asking
  the user to close other tabs, clearing automatically once unblocked) and `blocking` (closing this tab's
  connection immediately and showing a `"chessreview was updated in another tab."` Reload banner so future
  schema upgrades never hang).
- **Stream with a cursor, commit in small atomic batches, yield, and show progress.** `memoryStore` and
  `indexedDbStore` share one migration driver that scans stored reviews with a cursor (holding only stale
  reviews and the ids of current ones in memory), rebuilds and commits 10 reviews per atomic transaction
  (covering `reviews`, `meta`, `aliases`, and `puzzles`, skipping any review whose old row was deleted or
  upgraded concurrently), yields every 16 ms so main-thread tasks stay short even on slow CPUs, and reports
  `(done, total)` to the `.update` banner (`role="status"`). Closing a tab part-way preserves all completed
  batches so the next start rebuilds only what remains. Backup restore (`importBackup`) skips and counts
  older-version entries that fail validation or rebuild (keeping current-version entries strict and still
  failing on opening-book fetch errors) so an unrebuildable kept review never blocks restoring the rest of a
  backup.

## Alternatives considered

- **Drop Miss entirely or keep only Mistakes (not Blunders):** Option 1 / option 3 in #13. A blunder-sized loss
  that still leaves the player winning or equal (for example missing a forced mate from +99% to +65%) is still
  genuinely a missed opportunity rather than a self-inflicted defeat; `winAfter >= 50` separates the two cleanly.
- **Store old -> new link aliases in `localStorage`:** Not transactional with IndexedDB `pruneStale()`,
  `deleteReview()`, or `clearAll()`, unavailable in Node `fake-indexeddb` tests, and shares one global namespace
  across DB instances.
- **Scan `reviews` for a `legacyIds` array on miss:** Requires deserializing every stored review blob on any
  unknown link and does not cover re-keyed pending requests.

## Consequences

- On the 240-game Standard corpus (19,650 moves), Miss drops from 518 (2.6%) to 236 (1.2%), Blunder rises from
  731 (3.7%) to 948 (4.8%), and Mistake rises from 916 (4.7%) to 981 (5.0%).
- All four v4+ interchange paths (stored IndexedDB reviews, device backups, `.chessreview.json` files, and
  share links) rebuild v5 data in place with zero Stockfish runs.
- IndexedDB schema moves from v3 to v4 with an empty `aliases` store added non-destructively; existing v1–v3
  databases upgrade cleanly.

## Evidence

- Python oracle (`reference/python/tests/test_analysis.py`): covers `win_after > 50`, `win_after == 50`, and
  `win_after < 50` (both Mistake and Blunder) for both White and Black; `reclassify_fixtures.py` reclassifies
  `synthetic-en-passant-castling.json` (plies 5, 16, 17).
- Core & web tests: real v5 data produced on `origin/main` tested across `exchange.test.ts`, `backup.test.ts`,
  `share.test.ts`, `storage.test.ts` (including book-load failure, request re-keying, v3→v4 migration, alias
  deletion, and puzzle refresh), `reviews.test.ts`, and `apps/web/e2e/review.spec.ts` (real v5 bookmark with
  `?ply=5`, zero engine workers, and deletion).
- Corpus audit & Chromium startup benchmark: reported in `docs/label-audit.md` and the PR body.
