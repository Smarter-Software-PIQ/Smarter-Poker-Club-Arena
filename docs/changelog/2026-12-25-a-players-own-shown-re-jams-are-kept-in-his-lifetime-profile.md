# A player's own shown re-jams are kept in his lifetime profile (record only) (2026-12-25)

PLO lead-26 worker rejam38. No Horse decision changes in this change.

## What was found

In Hold'em tournaments a Horse facing a re-jam, or a jam over its 3-bet, prices the jammer on one stored table for every player. Some players re-jam far wider than that table, and no public frequency tells them apart (jamrole36). What does is the hands a player showed when his jam was called. The platform kept those nowhere: the per-worker view lives 72 hours, and the lifetime profile's only reader of the showdown reveal runs under an option that is off and refuses tournament hands.

Measured on Nov 7 to Dec 24 with definitions and bars hashed before the prices: the 23 people with 8 or more shown re-jams show the stored cell's strong, middle and weak thirds at 16, 20 and 64 percent (Horses 35, 34, 31). A read of that record would turn recorded folds into calls worth +4.94 +/- 1.03 big blinds each (27 decisions, 9 people; values modelled, because a jam that was folded to is never shown).

## What changed

- The lifetime profile keeps 18 integers per player (`sj`): his preflop re-jams and jams over a 3-bet that were shown at showdown in Hold'em tournament hands, by role, depth band and tier of the stored jam table. Unmucked showdown entries only. No card is stored. The same rule for every player. Nothing reads it to decide.
- The record is a top-level optional field of the profile, outside the profile check, the hand digest and the day sums, so no profile can be refused, read as empty or rebuilt because of it, and an engine one release behind carries it through a save unchanged (proved on the serving release's own code).
- Migration `20261225144540`: the two hands pages the store's catch-up reads pass each action's `allInOrFold` flag through (each body as installed, one line added), so the catch-up and the live update count the same hands. All-In-Or-Fold hands are not re-jams and are left out; a hand that does not say adds nothing.
- `server/scripts/shown-jam-backfill.ts`: adds the shown re-jams of earlier hands to stored profiles, additively and once per profile. `--plan` writes nothing. Not run by this change.

## What is next

The option that reads the record (default off, adds calls only) is a separate change with its own bars; its grade reads decisions from Dec 26 on.
