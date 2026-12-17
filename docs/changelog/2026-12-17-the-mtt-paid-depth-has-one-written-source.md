# The MTT Paid Depth Has One Written Source (2026-12-17)

## What Broke

A stored owner note said every MTT pays the top 12.5% (October 21) while the code enforces 15% by the owner's later order of October 29 (`supabase/migrations/20261029202310_all_new_mtt_tournaments_pay_the_top_fifteen_percent.sql`, `server/src/tournament/mttPayoutDepth.ts`). Two law descriptions in this repository still stated 12.5% as the current depth: `docs/laws.d/the-provisional-payout-ladder-follows-the-field.md` and `docs/laws.d/a-signed-in-entry-moves-the-ladder-and-a-deadlocked-payment-retries.md`.

## Cause

The October 29 change (20261029202310) moved the guard, the engine constant and their law, but did not revisit the October 21 law descriptions that quoted the old number, and nothing compared the written rule with the guard and the constant.

## Fix

- The two law descriptions now say 15% since 2026-10-29 and mark the 12.5% of 2026-10-21 superseded.
- `docs/laws.d/every-mtt-pays-the-top-fifteen-percent.md` carries the documented rule as `paid depth: 15%`.
- Left as dated history on purpose: verbatim owner quotes in code comments (`server/src/tournament/mysteryBountyTerms.ts`, `src/components/tournament/details/RewardsTab.tsx`), the legacy SNG `payout2` option, changelogs, and the 2026-11-07 Midway weekly sheet snapshot (its `payoutPercent: 12.5` rows are overridden to 15 by the creation guard on insert).

## Hardening

`tests/the-mtt-paid-depth-has-one-written-source.law.test.ts` reads the newest migration that defines `fn_ca_mtt_payout_depth_guard()`, the engine constant and the documented rule, and fails when they disagree or when any law description states 12.5% without marking it superseded.
