# finish-writes-only-changed-prizes

Production Alerts fleet, PRIMARY run 2027-01-01T10:04Z. Read-only evidence from production. Alert rows 467018 and 467130. This is the second part of `tournament-finish-blocks-others` (#15641 is the first).

## Where the time goes

`tournament_obligation_events.observed_at` is clock time, so it marks the steps of one finish. Midnight Free Buy (545 players, 181 paid), January 1:

| step                                                          | time   |
| ------------------------------------------------------------- | ------ |
| transaction start to first place booked                       | 1.04 s |
| the debts of places already paid, written again               | 0.77 s |
| **first place paid to the next debt booked**                  | 2.13 s |
| that debt paid to the first terminal mark (fees, seats, rank) | 2.07 s |
| terminal marks on 619 debts                                   | 1.40 s |

The bold step is `fn_settle_tournament_places` setting every prize to 0 and writing each paid place again.

## It grows with the rows written

Finishes from December 31 08:00Z to January 1 10:00Z where the step has a mark at both ends:

| event                     | players | paid | writes | step   | each   |
| ------------------------- | ------- | ---- | ------ | ------ | ------ |
| Midnight Free Buy, Jan 1  | 545     | 181  | 726    | 2.13 s | 2.9 ms |
| Midday Free Buy, Dec 31   | 542     | 170  | 712    | 2.25 s | 3.2 ms |
| Midnight Free Buy, Dec 31 | 429     | 127  | 556    | 1.73 s | 3.1 ms |

## The writes changed almost nothing

After the January 1 event 364 players hold 0 and 181 hold their prize. `fn_ca_pay_tournament_finishers_now` stamps a paid place when the player busts, and the column starts at 0. So only the players still in at the end can need a write.

No guard on the roster reads `prize` for a row that keeps it: they compare status, identity, chips, place or seat.

## Not proven here

The saving on production is inferred from the table above. It was not timed. The proof on PostgreSQL counts writes, not seconds.

## Still open in the same finish

- The debts of paid places get `updated_at` again though they are settled: 0.77 s above.
- The step to the first terminal mark took 5.0 s for the Nightly 35K and 6.7 s for Prime Time, against about 2 s for other events of that size. Not explained.
- The terminal marks: about 2.3 ms a debt, and every player, fee, seat and wallet row is marked too.
