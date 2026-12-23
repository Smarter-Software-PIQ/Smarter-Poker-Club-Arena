# An Unplayed Diamond Spins Game Pays Its Guarantee After A Day (2026-12-22)

## Owner Rule

Dan, 2026-12-22 19:47 Chicago: "games are lost or voided 24 hours after they aren't played. make that a rule as well. and it auto pays 1.5x there spin in chips if not played".

## What Was Wrong

A bonus game won on the wheel could end only by its owner playing it. A full payout audit of production on 2026-12-22 found every paid prize correct and nine games that could not end:

- Five horses suspended from KINGS CLUB by the 2026-11-09 club split hold Mines awards from 2026-11-02. Start is refused ("Join The Club Before You Play"), so 6,641.20 chips of Midway cover stayed reserved. The split's preflight checked seats, tournaments and balances, not unplayed Diamond Spins awards.
- Two people left Donkey Cross rounds open (2026-10-26, 2026-12-13).
- Two people never started an award (2026-10-17, 2026-11-09).

Crash settles an abandoned round (20260923173830). The other games had no rule.

## The Rule

Migration `20261223021500`, job `diamond-spins-unplayed-games-24h` (every ten minutes), function `fn_diamond_spins_expire_unplayed`. Twenty-four hours after the win:

- An award never started pays its sealed guarantee (150% of the spin, in chips) through `fn_diamond_game_pay_chips`, releases its reservation and becomes `expired`.
- An award whose owner is no longer an active member of that club is voided: reservation released, nothing paid.
- An open Donkey Cross or Mines round is finished through `fn_choice_act` as the player: one step if none was taken, then cash out. That door already pays at least the guarantee.

Each settlement is one row in `diamond_spins_unplayed_settlements`. No payout arithmetic is added. The schedule is the owner's rule itself, not a repair loop.

## Not Covered

A Plinko batch begun but not released and an unpicked Diamonds card keep waiting for their owner; none exists today.

## Verify After Install

```sql
SELECT status, count(*) FROM public.wheel_bonus_awards WHERE created_at < now() - interval '25 hours' AND status = 'pending' GROUP BY 1; -- no rows
SELECT kind, outcome, count(*), sum(paid_chips) FROM public.diamond_spins_unplayed_settlements GROUP BY 1, 2;
```

Expected on the first run: two awards paid 1.50 each, five voided, two rounds finished.
