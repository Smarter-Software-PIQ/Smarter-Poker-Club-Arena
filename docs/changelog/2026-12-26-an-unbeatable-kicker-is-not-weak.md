# An unbeatable kicker is not tagged as weak

**What was wrong.** `weak_kicker_trips_stackoff` spared only an ace kicker.
Review 4363993 (2026-12-25, Hold'em cash, -327bb) lost with AK on A-T-2-9-A
and was tagged for a weak kicker. With trip aces a king is the best kicker.

**Size.** Eight days to 2026-12-25: 64 of the 637 rows on this tag and its
`_won` mirror (19 of 226 losses) held a kicker no other hand could beat.

**Cause.** The test was `kicker < 14`. It did not leave out the trip rank
itself, or a higher rank already on the board, which would make a full house
and not a better kicker. The tag had no test.

**Fix.** The tag needs a higher rank that is neither the trip rank nor on the
board. The tag now has tests, which fail on the old rule.

**What it does not change.** No Horse decision: the tag is a measurement.
Stored rows are not rewritten, so the count steps down by about a tenth on the
release day; that step is the detector, not the Horses.
