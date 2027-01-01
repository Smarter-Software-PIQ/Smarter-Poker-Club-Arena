# Just Sat is not Needs Attention (2027-01-01)

Client only; no migration, no engine change.

Player Management's Needs Attention key went red for a player who had only just
sat down. Sitting down is routine. The owner approved taking it out of the
count: Just Sat stays a tag on the card, and the key now counts and keeps only
Stuck and At Cashier, Empty Wallet (`COUNTS_AS_ATTENTION` in
`src/lib/rosterAttention.ts`, read by `src/lib/rosterLiveView.ts`). A new tag
does not compile until it is given an answer there.

Tests: `tests/unit/rosterAttention.test.ts`, `tests/unit/rosterLiveView.test.ts`.
