# tests/a-private-match-closes-through-the-receipted-cancellation.law.test.ts

`fn_close_private_seat_first_match` refunds every player and then ends the empty event through `atomic_cancel_tournament`, never with its own CANCELLED update, which production refuses. `scripts/ci/cancel-chain/scenarios/private_match_close.sql` closes a private Spin and a private Heads-Up on production's own schema.
