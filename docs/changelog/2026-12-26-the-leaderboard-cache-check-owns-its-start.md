# The leaderboard cache check starts from a known board

**Seen.** Client browser sweep shard 3 of run 51902151868 failed "Leaderboard Cache Paints Before Real Revalidation And Expires Safely", and its re-run failed too, so it was reported as reproduced. The leaderboard was working.

**Why.** Two faults in the check, not the page.

- The check expired the saved board in the open page, then reloaded. A refresh still in flight could store a fresh copy in between, and the board then correctly painted it.
- The board opens on the scope the account last chose. The first run ends on Global, so the re-run pressed Global when it was already selected. That loads nothing, and the check waited for a response that could not come. Any failure here would have been "reproduced".

**Fix.** The saved board is expired by the next page before the app starts, the way the paint marker already is, and the check chooses My Clubs before it begins.

**Stays fixed.** `tests/unit/leaderboardPhaseTwoHardening.test.ts` refuses either shape.
