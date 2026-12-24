# Evidence: terms-refusals-named-no-alert

`client_error_events`, source `TOSAcceptanceModal.onAccept_error`, read at 14:27Z
on 2026-12-24. The table holds 14 days, back to December 10. These are all the
clock hours with a refusal:

| Hour (UTC)   | Refusals | Different players |
| ------------ | -------- | ----------------- |
| Dec 19 06:00 | 4        | 1                 |
| Dec 23 10:00 | 12       | 3                 |
| Dec 23 11:00 | 1        | 1                 |
| Dec 23 15:00 | 3        | 1                 |
| Dec 23 18:00 | 2        | 1                 |
| Dec 24 10:00 | 32       | 4                 |
| Dec 24 11:00 | 28       | 4                 |
| Dec 24 12:00 | 64       | 8                 |
| Dec 24 13:00 | 36       | 8                 |
| Dec 24 14:00 | 35       | 7                 |

Two or more different players in an hour happened only in the two lockouts. The
alert counts a rolling hour, not a clock hour, so it can also join two quiet
hours; no such pair is in this table. `ClientErrorSpike` needs ten players with
one code in ten minutes, and no hour here had ten players.
