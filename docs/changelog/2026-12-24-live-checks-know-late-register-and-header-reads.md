# Two live checks failed on healthy pages

Post-deploy run 51601914479 (December 24):

- `tournament-watch` stopped on "row missing an expected watch action". All three live events were
  still in late registration, so each card correctly offered Late Register. That is now "nothing to
  watch", like Return To Table. "Entry Status Unavailable" and unknown buttons still fail.
- `stats-deep` counted the header's profile and balance reads as blocked writes. Both functions are
  STABLE and write nothing (read from production), and are on the reviewed list the Financial Admin
  check already uses. Every other POST is still blocked and still fails the check.
