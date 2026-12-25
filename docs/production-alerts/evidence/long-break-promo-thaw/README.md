# long-break-promo-thaw

Read from production on 2026-12-24 between 22:06Z and 22:15Z (read only).

| break (UTC) | open promo grants | thaw finished | froze     |
| ----------- | ----------------- | ------------- | --------- |
| 12-19 19:00 | 8,721             | 19:04:16      | 300 s     |
| 12-21 10:00 | 12,203            | 10:04:35      | 300 s     |
| 12-22 16:00 | 14,446            | 16:06:15      | **606 s** |
| 12-24 04:00 | 15,883            | 04:06:06      | **617 s** |
| 12-24 19:00 | 16,252            | 19:04:54      | 300 s     |
| 12-24 22:00 | 16,519            | 22:06:05      | **632 s** |

12-15 16:00 froze 488 s; its grant count was not read. The other breaks from
12-10 to 12-24 froze 300 s.

Arithmetic for 22:00Z: 16,519 / 200 = 83 batches; reserve 4 + 83 x 4 = 336 s;
release 22:10:32 less 336 s puts the plan at 22:04:56, four seconds after the
last moment that allows an on-time release (8 s before 22:05:00).

Effect: the first hand anywhere after the break started 22:10:33, and the
"Satellite Into 100 Chip Mystery Bounty" booked for 22:00 dealt its first hand
that second. Its lateness raised alert 463742 (`MttStartedLate`). No alert named
the long break.

Cost of a larger batch, measured on a local PostgreSQL 16 with 16,519 grants
and a copy of the custody trigger: 200 grants 0.07 s, 3,000 grants 0.19 to
0.24 s, including the client start.

Not measured: the new batch on production.
