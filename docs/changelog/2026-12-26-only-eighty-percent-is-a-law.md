# The 80% add-on rule is a law, and the code that said otherwise is gone

Follow-up to #14679 (owner, December 26: "ONLY 80% OF THE HORSES AT RANDOM TAKE
THE ADD ON").

## Why it broke

The add-on rate moved five times in ten weeks: 90% (October 22), 100% (October
25), 74% (October 27), 100% (December 14), 80% (December 26). Each change edited
one number. No law held the ruling, so the next agent to read an older quote put
the older number back. Two unused helpers also still stated a retired rule:
`addOnDecision` ("taken whenever the horse is alive") and `horseAddOnTiming` (35%
buy at sit-down, which no path does).

## What changed

- `onlyEightyPercentOfHorsesAddOn.law.test.ts` runs the production path (order,
  then batch purchase) on 900 seated horses and requires exactly the drawn set,
  also with a short guarantee, a second offer and a restarted engine. It refuses
  a second purchase path that skips the draw.
- The ruling is in the owner rules registry
  (`docs/owner-rules.d/only-eighty-percent-of-horses-add-on.json`). It never was,
  which is why older quotes kept winning.
- Removed, with their tests, because nothing in the engine called them:
  `addOnDecision`, `horseAddOnTiming`, `horseAddsOnImmediately`, `horseMayRebuy`
  (the live path uses `horseRebuyAllowance`) and `auditCompletedRebuyAddOns`.

No behaviour changes.

## Checked and found right (December 22 to 26)

- Money: on four finished 100 Chip Mystery Bounties prizes plus bounties equal
  net entries, rebuys and add-ons, with no house money due.
- Rebuys: 70.1% of ordinary-event busts bought back (owner rule 70%).
- Served in time: the misses of December 22 to 24 (300, 113, 31 and 21 horses)
  ended with 20261224145557 and 20261225165451; one horse missed since.
- Every upcoming rebuy event offers an add-on.
