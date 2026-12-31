# A Tournament Counts In The Week It Starts

Migration 20261228155345. Rule: owner, 2026-11-14 (PR #10856, never merged or installed).

## What Production Did

- **Fee.** `fn_settle_tournament_rake` stamps a fee with the moment the event ends. Rakeback, agent commission, the union fee and the club and union statements all follow that stamp.
- **Player result.** `fn_union_pnl_boundary` held an event running at the cutoff at its entries less returns, so its result fell in the next week.

At the 2026-12-28 cutoff three Midway events were running. They belonged to the week of December 21 and were counted in the week of December 28: 53.50 of fees and 394.50 of player result (Deep Stack Society 319.13, The Felt Society 64.55, KINGS CLUB 10.82).

## What Changed

An event that started in the week that has just closed is earned at the last instant of that week, while that week's payout is not booked. One instant goes on the union rake receipt, the fee recognition, its sources and its commissions, so no weekly reader needed changing. The wallet, the chip journal and the settlement keep the real time, and the receipt's note says when it was banked.

The union P&L holds such an event at what it still moves after the cutoff, so the whole result is in the start week. The next week opens with the same figure, so two weeks always add up to what they did before.

If the payout is already booked, or its book stays busy for six seconds, the event counts when it ends, fee and result together.

An event still running when the payout is booked is counted in the week it ends, and the union's P&L and invoices do not wait for it. Money an event moves after the booking stays in the week it moves in, because the closed week's figure is final by then.

## Found In Independent Review, Fixed Before Install

- **Deadlock.** The settlement held the closed week's key while it waited for a club's commission key. The cash batch takes those two the other way round, so for the closed week's last cash the two deadlocked and the settlement was refused after about six seconds. It now takes the clubs' keys and the players' rows first.
- **Starved behind preparation.** From 3:05 AM the preparation shards hold the key without a gap. The settlement tried for it for two seconds and never got it (0 of 8), so an event ending before the payout was still counted in the wrong week. It now queues for the key (8 of 8, under a second).
- **A stuck event held every invoice.** An event that never finished kept the union's P&L blocked. Five events were stuck from November 1 to 5.
- **A later correction was lost.** A prize paid to a crossing event after the closed week was final was subtracted from the next week's opening and appeared in neither week.
- **The test edited times as text** and failed whenever the clock had a 10 in it.

## Found While It Waited, December 30

- **The proof passed only on a Monday.** Its fixture week begins an hour ago, on whatever day it runs, and `accounting_period_recompute_requests` accepts only a Monday. It passed on December 28 because that was one. The fixture now keeps the length of the week and drops only the weekday, and the Monday is checked on the real calendar, both clock changes included.
- **The start-week helper broke a law.** `fn_accounting_tournament_start_week_instant` called `fn_union_week_start` in a one-row subquery without `OFFSET 0`, which lets the planner copy the call into every place that reads it. It is now read once. No answer changes.
- No migration merged since December 28 redefines any of the twelve functions, so every pinned body is still the current one.

It begins at the cutoff of Monday 2027-01-04 2:00 AM Chicago. No earlier week changes. The file refuses to install after that cutoff.

## Not Changed

- A satellite prize delivered as a ticket still counts when the ticket is used, for every satellite.
- Standalone clubs keep the week an event ends: their receipt is the chip journal itself. They earned 2.30 in fees in 60 days.

## Proof

`scripts/ci/test-a-tournament-counts-in-the-week-it-starts.py` loads the production bootstrap dump and runs the real settlement, recognition, earned plan, quality and boundary functions, before and after.
