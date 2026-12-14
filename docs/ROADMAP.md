# Roadmap

Where chessreview is heading, roughly in order. Nothing here needs a server, an account, tracking or
a paid API; anything that would is out of scope.

## Next

- **Label quality.** Measure the labels against a larger corpus (`pnpm review-games` and the audit
  script) and tune them through the rule-change procedure, with evidence.
- **Train, further.** Puzzles shipped ([ADR 0010](adr/0010-train-puzzles.md)). Next: re-check older puzzles
  when the check gets stricter.

## Later

- **A multi-threaded engine where the host allows cross-origin isolation**, as an option alongside
  the worker pool.

## Not planned

- Accounts, cloud sync, or any backend.
- LLM-written commentary: explanations must be deterministic and private.
- Copying chess.com's proprietary labels; ours are documented heuristics.
