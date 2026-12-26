# A fold to a re-jam can be priced on the jammer's own shown jams (default OFF, not graded) (2026-12-25)

PLO lead-26 worker rejam38. The option ships dark: no Horse decision changes until the lane lead switches it after its grade.

## What was found

In Hold'em tournaments a Horse that opened and was re-jammed on, or 3-bet and was jammed on, prices the jammer on one stored table for every player and folds hands that are calls against players whose own shown jams are far wider than that table. No public frequency separates those players; the hands they showed do.

## What changed

- New option `holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams`, default OFF. At that one node, where the standing answer is a fold and the jammer has 8 or more shown re-jams on record, the fold is priced on the stored jam cell reweighted by his record and becomes the call where the engine's own all-in call price says call. It only adds calls and reads nobody's identity.
- The record reaches a decision only at that node and only while the option is not off (one new request field, `shownJams`: 18 derived counts of the one all-in opponent).
- Measured before the build, with bars hashed first: +4.94 +/- 1.03 big blinds a changed decision against people (27 decisions, 9 people, Nov 7 to Dec 24; values modelled, a folded-to jam is never shown); control against Horse jammers not negative.

## What is next

Its grade reads the recorded folds of Chicago days from 2026-12-26 on (16 changed decisions against people, about January 14). The record it reads must be released and backfilled first.
