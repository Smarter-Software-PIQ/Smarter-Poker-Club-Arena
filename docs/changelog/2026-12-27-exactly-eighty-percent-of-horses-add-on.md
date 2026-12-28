# Exactly 80% of the Horses add on, not 80% on average

Owner, December 26, 2026: "ONLY 80% OF THE HORSES AT RANDOM TAKE THE ADD ON."

## What was wrong

#14679 went live at 04:00 Chicago on December 27 and did what it said: in the
first twelve paid events and one Free Buy every Horse that was drawn bought and no other
Horse did. But each Horse was drawn alone, so 80% was only the average. Among
those paid events one sent 18 of 18 (100%), one 25 of 26 and one 9 of 14 (64%).

## Why

`horseTakesAddOn(horse, event)` compared one Horse's hash with 80%. Nothing
looked at the field, so nothing could hold the field to a share.

## What changed

- `horsesTakingAddOn(field, event)` ranks every Horse still in by the same hash
  and lets the first 80% buy, rounded down: 14 of 18, 7 of 9, 109 of 137. One
  Horse alone does not add on. `horseTakesAddOn` is gone.
- `TournamentManagerBase.tryTournamentAddOns` draws over the whole field,
  including Horses that already bought, so a second pass or a restarted engine
  reaches the same 80%. If the field changed between passes, the ones already
  bought count against the 80%.
- A Midway Free Buy takes exactly its own 90% (owner, November 4) the same way,
  and still every Horse while its guarantee is short.
- The law, the FreeBuy tests and the read-only inspector now refuse a draw made
  one Horse at a time.

## What did not change

The rate, the guarantee forecast (it already expects fewer add-ons than 80%),
rebuys, prices, chips, and a person's own add-on.
