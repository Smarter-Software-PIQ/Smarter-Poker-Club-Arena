# 80% of the Horses add on, at random

Owner, December 26, 2026 (22:24 Chicago), verbatim: "not every horse is supposed
to take the add on, only 80% of them are... in the 100 chip mystery bounty 100%
of the horses in the field took the add on. CHANGE IT SO ONLY 80% OF THE HORSES
AT RANDOM TAKE THE ADD ON."

## What was wrong

`HORSE_ADDON_PARTICIPATION_RATE` was 1, the owner's October 25 rule restored on
December 14. The 100 Chip Mystery Bounty of December 26: 137 Horses still in at
the add-on break, 137 add-ons. The three nights before: 137 of 137, 133 of 133
and 142 of 142.

## What changed

- `server/src/services/FreeBuy.ts`: the rate is 0.8. The draw is the existing hash
  of (horse, event): a new random 80% in every event, and the same answer on
  every repeat offer, so a Horse that passed is not asked until it says yes. Each
  Horse is drawn separately, so one event lands near 80%, not exactly on it.
- A short guarantee no longer lifts a paid event's add-on to every Horse
  (November 13 cover). The short mark lasts up to five minutes after the entrants
  it asked for arrive, so it could send 100% at the break. Entrants and rebuys
  still cover it. Replaying the five days to December 26 at 80%, none of the 26
  paid guaranteed events with an add-on ends short.
- `bountyFieldCountsEveryPaidEntry.ts`: how many entrants a bounty guarantee still
  needs counts the add-ons ahead. Those estimates came from 100% nights, so they
  drop below the 80% draw (0.55 to 0.48 an entrant, 0.8 to 0.7 a live player). A
  low draw does not leave the guarantee to the house. The 40K event stays between
  40,000 and 55,000 net at every measured rate with a draw of 72%, 80% or 88%.
- `inspect-tournament-refill.py` (`--mtt-addon-policy`) expects 800 of 1,000.

## What did not change

- Midway Free Buys keep the owner's November 4 rate of 90%.
- Rebuys, prices, chips, and a person's own add-on.
