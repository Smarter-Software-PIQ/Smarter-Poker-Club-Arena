# WaitlistDeliverySlaDegraded, row 465432

Read from production on 2026-12-31 between 00:08Z and 00:14Z.

**The alert.** Median time from seat offer to buy-in on screen was 3,095 ms (limit 3,000) on
2026-12-29T06:46Z. It was 3,342 ms over the 24 hours to 2026-12-31T00:08Z.

**Where the time goes.** `smarter_private.cash_seat_receipts`, people only, direct joins (`join_hold`),
seven days, time from "delivered" to "buy-in opened":

| seconds | joins |
|---|---|
| 0 to 2 | 210 |
| 2 to 4 | 49 |
| 4 to 8 | 56 |
| 8 to 30 | 91 |
| over 30 | 23 |

114 of 429 joins (27%) took more than 8 seconds.

**Not a full table.** The slow joins had 6.7 to 7.1 open chairs on average when the chair was offered, and no
one left the table before the buy-in opened.

**What the slow ones look like.** Gateway log, calls to `fn_cash_game_join`. A table asks that function again
when the buy-in opens, by itself or from a tapped seat:

| player | join | next join | buy-in opened after delivery |
|---|---|---|---|
| a2d01d | 23:01:49.5 | 23:01:50.5 | 1.0 s |
| cf0518 | 16:19:46.6 | 16:20:03.0 | 16.1 s |
| 69f2ce | 19:13:51.6 | 19:14:26, :31, :35, :42 | 50.7 s |

**Established by code and test:** the lobby's destination never asked for the buy-in, and a repeated Join
within the hold could not open it. **Inferred:** how many of the 114 slow joins had this cause. Some may be
slow table loads. The browser does not record which navigation ran last.

**Proof.** Three tests fail on the old source and pass on the new.

**Detector.** `WaitlistDeliverySlaDegraded` stays as it is. It reaches `operational_alert_events` with
`target_task_id`.

**Close when** the fix is live and the alert has resolved. Compare the share above 8 seconds with 27%.
