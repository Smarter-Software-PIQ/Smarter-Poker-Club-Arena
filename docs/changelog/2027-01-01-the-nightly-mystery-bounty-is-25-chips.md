# The nightly Mystery Bounty is 25 chips with 10,000 guaranteed, every day (2027-01-01)

Owner, 2027-01-01 10:43 Chicago: "change all future 100 chip mystery bounties including today's event to
a 25 chip mystery bounty ... lower the guarantee to 10k all the players that are currently registered,
credit there accounts with 75 chip refunds, and make this tournament the same for every other day of the
week as well."

## The schedule

| Series                       | Before                                | Now                                      |
| ---------------------------- | ------------------------------------- | ---------------------------------------- |
| Mystery Bounty, 9:00 PM      | 100 chips, 40,000, Saturday           | 25 chips (22.50 + 2.50), 10,000, daily   |
| 10 Chip Mystery Bounty, 9 PM | 1,000, Sunday to Friday               | retired: the 25 chip event has its start |
| Mystery Bounty satellites    | 15 chips, 1:45 PM and 10:45 PM, daily | 5 chips, same starts                     |

Rebuys and add-ons cost 25. The bounty is 12 of each 25: half the entry in whole chips, the standing rule
of `fn_ca_mystery_mtt_terms`. Chests run from 6 to 120, the same half a head to ten heads as before.

## Tonight

A sold entry's terms are immutable, so the 100 chip event was not repriced under its entrants:

1. `20270101165646` changes the calendar, and gives the new terms to posted events nobody had entered:
   tonight's empty 10 chip event (now tonight's 25 chip event), Saturday, Sunday, and Saturday's satellites.
2. `20270101165647` cancels tonight's 100 chip event through `atomic_cancel_tournament`. Every entry comes
   back in full, 100 chips, on the cancellation receipt.
3. `20270101165648` enters the players on that receipt in tonight's 25 chip event for 25.

100 back and 25 in leaves each player 75 chips up with the seat kept. A person's wallet is never charged
without that person: a person on the receipt would keep the full 100 and could enter at 25.

Tonight's satellites into the 100 chip event were already sold, and they play on.

**Corrected 12:50 PM.** This file and the header of `20270101165647` said their winners are paid 100 in cash.
They are not. Since `20261031082056` a seat that cannot be delivered becomes a reusable ticket, good for an
entry of exactly the same price. The 11:00 AM satellite paid four 100 chip tickets that way.

## Proof

- One self-aborting block on production, 2027-01-01 10:54 Chicago: 47 players, 4,700 returned, 47 of 47
  entered, every wallet exactly +75.00.
- `tests/unit/midwayMysteryBountyTwentyFiveDaily.pg.test.ts` runs the schedule file in PostgreSQL against
  production's catalog.
- `tests/unit/mttArtwork.test.tsx`: the event keeps its lobby art under the new name.
