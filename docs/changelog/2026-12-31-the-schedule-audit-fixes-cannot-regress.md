# The schedule audit fixes cannot regress (2026-12-31)

Owner order, December 31: after each fix, find why it broke and make it impossible to break again.
This records the cause of each defect the tournament audit found and the test that now pins it.

## 1. Events were stacked on the same start, and satellites ran with no real entrant

Cause: the Midway schedule is one SQL function rewritten whole by each schedule migration
(`fn_ca_midway_weekly_catalog`). It came from the owner's sheet of November 7 and nothing ever
compared it with entries again, and no migration compared one series' starts with another's.

Fix (already live): migration `20261231194149` rebuilt the calendar from 14 days of real entries
and refuses two active events on one start.

Pinned by `tests/the-midway-schedule-audit-fixes-stay-fixed.law.test.ts`: every later migration that
redefines the catalog must carry the `MIDWAY_TWO_EVENTS_SHARE_A_START` check.

## 2. Nobody was told when a series had no real players

Cause: no report compared a series with who entered it. The 24 daily satellites ran for weeks.

Fix (already live): migration `20261231201611` adds a Monday line to the daily email naming every
active Midway series with no real entrant in 14 days.

Pinned by the same law: a later rewrite of `fn_sp_digest_attention` must keep the scorecard call, and
no migration may drop its two functions. The scorecard reads; it writes nothing.

## 3. Horse fields were sized past the guarantee, and Free Buys opened with 400 to 600 Horses

Cause: the December 22 ruling (a guarantee counts every paid entry) was coded as a bounty-only test
called directly in `HorseOverlayGuard.ts`, so guaranteed rebuy events were left out. The free field
was two constants, 400 and 600.

Fix (merged in #15519, live after the engine cutover and a settings publish): one rule,
`guaranteeCountsEveryPaidEntry`, and a published free-entry field.

Pinned by `server/src/services/horseFieldFitsTheGuarantee.law.test.ts`: the guard may not call the
bounty-only test, and every pre-start field plan must pass the published field.

## Checked

Each law was run green, then run against a deliberately broken copy (the guard reverted to the
bounty-only test; a catalog migration without the check; a digest rewrite without the scorecard) and
failed on the broken rule.
