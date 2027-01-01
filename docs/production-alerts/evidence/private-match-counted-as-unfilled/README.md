# private-match-counted-as-unfilled

Rows 466381, 466391, 466405 (and 466334, 466353, 466359, which #15322 also names).

Read on production, 2026-12-31T06:08Z, read only:

- `private_seat_first_matches` holds `1c65760c` as `open`, format `spin`, created 03:40:49Z.
- `v_spin_unfilled_waits`: it is the only board with a person seated. The other four hold horses and the oldest had waited 118 minutes, inside the 140 minute ladder.
- `fn_spin_fill_waits()` returned 1 human board, 8843 s for both waits.
- `spin_fill_policy.unfilled_timeout_minutes` is 160.

Proof, PostgreSQL 16 (CI runs it on 17):

```
ok - the body it replaces pages on a private Spin
ok - a private Spin waiting for friends is silent
ok - a person at a public board counts beside it
ok - a horse board counts as before
ok - the refund sweep has its turn
ok - a private Spin whose refund is overdue counts
ok - a closed match still holding a seat counts
ok - only the engine may read it
ok - a second run refuses
```
