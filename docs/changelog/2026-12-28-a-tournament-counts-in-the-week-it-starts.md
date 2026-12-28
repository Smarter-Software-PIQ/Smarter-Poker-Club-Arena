# A Tournament Counts In The Week It Starts

Migration 20261228155345. Rule: owner, 2026-11-14 (PR #10856, never merged or installed).

## What Production Did

- **Fee.** `fn_settle_tournament_rake` stamps a fee with the moment the event ends. Rakeback, agent commission, the union fee and the club and union statements all follow that stamp.
- **Player result.** `fn_union_pnl_boundary` held an event running at the cutoff at its entries less returns, so its result fell in the next week.

At the 2026-12-28 cutoff three Midway events were running. They belonged to the week of December 21 and were counted in the week of December 28: 53.50 of fees and 394.50 of player result (Deep Stack Society 319.13, The Felt Society 64.55, KINGS CLUB 10.82).

## What Changed

An event that started in the week that has just closed is earned at the last instant of that week, while that week's payout is not booked. One instant goes on the union rake receipt, the fee recognition, its sources and its commissions, so no weekly reader needed changing. The wallet, the chip journal and the settlement keep the real time, and the receipt's note says when it was banked.

The union P&L holds such an event at what it still moves after the cutoff, so the whole result is in the start week. The next week opens with the same figure, so two weeks always add up to what they did before.

If the payout is already booked, or its book stays busy for two seconds, the event counts when it ends, fee and result together.

It begins at the cutoff of Monday 2027-01-04 2:00 AM Chicago. No earlier week changes. The file refuses to install after that cutoff.

## Not Changed

- A satellite prize delivered as a ticket still counts when the ticket is used, for every satellite.
- Standalone clubs keep the week an event ends: their receipt is the chip journal itself. They earned 2.30 in fees in 60 days.

## Proof

`scripts/ci/test-a-tournament-counts-in-the-week-it-starts.py` loads the production bootstrap dump and runs the real settlement, recognition, earned plan, quality and boundary functions, before and after.
