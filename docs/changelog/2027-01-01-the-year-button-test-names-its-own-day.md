# The Year Button Test Names Its Own Day

**What broke.** From January 1, 2027 every client publish failed in `tests/components/rake-snapshot-panel-union.test.tsx` (runs 53109376604 and 53110440549).

**Cause.** The test expected the Year button to be disabled. It is disabled while January 1 is older than the page's rolling window of days (`clubDataOldestDay`). At the start of a year it is inside that window, so the button is correctly offered. The test read the real clock.

**Fix.** The test is pinned to November 20, 2026, and a second case pins January 5, 2027, where Year is offered. The page is unchanged.
