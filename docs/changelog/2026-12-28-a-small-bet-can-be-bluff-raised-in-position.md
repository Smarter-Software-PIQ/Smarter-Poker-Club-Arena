# A Small Bet Can Be Bluff Raised In Position

Date: 2026-12-28 (PLO/NLH lane, lead-28 worker blockraise28)

- Two new options, default OFF: `holdemTournamentSmallBetBluffRaiseIsPriced` and `holdemCashSmallBetBluffRaiseIsPriced`. In no-limit hold'em, heads-up on the flop or turn and last to act, a Horse facing a first bet of .10 to .35 of the pot may raise a weak hand where that prices above both the fold and the call on a board that favors its range. Not graded; nothing in play changes.
- People's answers to such raises are a new measured table with its own fit (`server/scripts/holdem-small-bet-raise-answer-fit`), public actions only.
- The public range measure takes a number of deals; every other reader keeps 128.

Root cause: `docs/horse-root-causes.d/nobody-had-asked-whether-a-small-bet-should-be-bluff-raised.md`.
