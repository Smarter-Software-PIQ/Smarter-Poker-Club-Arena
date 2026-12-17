# A Resumed Multi-Day Event Settles Real Funded Entries

Date: 2026-12-17. Lane: tournaments. Owner item 6 (multi-day single-flight
tournaments, capability still `planned`).

## What Was Proved

The funded two-day settlement rehearsal now passes end to end on a schema-only
copy of production, through production's own triggers, with #13544 (Day 2
table while BAGGED) and #13551 (guarantee overlay journaled once) installed in
the copy. Run 50167594677 (window-migrations-install-before-merge.yml, manual
door, scratch branch `claude/multiday-rehearsal-scratch`), 22:05 UTC:

| Step                     | Result  | Figures                                                                                                                            |
| ------------------------ | ------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 1 Create and seal        | pass    | buy-in 90 + fee 10, guarantee 1,000, badged two-day                                                                                |
| 2 Restart guard          | skipped | 20261217152718 is not on production yet                                                                                            |
| 3 Six paid entries       | pass    | 100 each, 3 humans and 3 horses; escrow prize 540, fee 60                                                                          |
| 4 Launch and entry close | pass    | overlay 460 from the club treasury (100,000 to 99,540), pool 1,000, journaled once                                                 |
| 5a Day 2 table           | pass    | the engine's real insert accepted while BAGGED                                                                                     |
| 5 Bag and resume         | pass    | 60,000 chips bagged and reseated; pool, rake, guarantee, escrow, treasury and ledger unchanged across the break                    |
| 6 Five busts             | pass    | ranks 6 to 2 through fn_eliminate_tournament_player_atomic; 6 fee batches captured                                                 |
| 7 Terminal settlement    | pass    | COMPLETED; winner paid 1,000; escrow prize 0, fee 0, "exact zero"                                                                  |
| 8 Money end to end       | pass    | wallets 6,000 to 6,400; treasury -460; club wallet rake 60; ledger: buy-in 600 in, overlay 460 in, prize 1,000 out, fee 60 retired |

## What Changed

- `scripts/dev/rehearsals/20261217213000_a_resumed_multi_day_event_settles_with_funded_entries.verify.sql`:
  the rehearsal from lane-multiday2-settlement-rehearsal, squashed, plus the
  canonical club wallet fixture (the last missing row: terminal settlement
  refused with `tournament_fee_club_wallet_missing`), a step 2 that skips when
  the restart guard is not installed, a refused Day 2 table that fails the
  run instead of passing on a stand-in, and the step 8 money check.
- `tests/a-resumed-multi-day-event-settles-with-funded-entries.law.test.ts`
  keeps the query's contract.

## How To Run It Again

`bash scripts/dev/rehearse-migration.sh scripts/dev/rehearsals/20261217213000_a_resumed_multi_day_event_settles_with_funded_entries.verify.sql --wait`
from a pushed branch. Until #13544 and #13551 reach production, carry their two
migration files on that branch or the run fails at the entry close and the
Day 2 table.
