# tests/a-private-match-closes-through-the-receipted-cancellation.law.test.ts

`fn_close_private_seat_first_match` refunds every player and ends the event through `atomic_cancel_tournament`, never with its own CANCELLED update, which production refuses. That call runs as the engine, so the function itself refuses a close during a maintenance break and puts the caller's identity back. `scripts/ci/cancel-chain/scenarios/private_match_close.sql` closes a private Spin and a private Heads-Up on production's own schema.
