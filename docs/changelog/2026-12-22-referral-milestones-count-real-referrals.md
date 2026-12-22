# Referral milestones count the referrals on record (2026-12-22)

Follows `2026-12-22-shared-links-credit-their-sender.md`, which left this open.

## Cause

`fn_claim_referral_milestone` and the Promotions count read `referral_redemptions`. Only the retired random-code path writes that table and it has never held a row. Every claim answered "milestone not reached": 230 completed referrals, eight players past a milestone, zero claims paid.

## Fix

`20261222143350_referral_milestones_count_recorded_referrals.sql` counts completed rows in `public.referrals` whose referred account exists with a confirmed email (a signed-in account can insert its own referral row, so the row alone is not enough). The Promotions count and the profile panel read the same table. Amounts, the live session check, one claim per player per milestone and the idempotent credit are unchanged.

## What is owed, and how it is paid

The migration pays nobody. Each player's profile panel claims through the same door the next time it opens. At writing: kingfish 7,250 (all four milestones); phucmot and twin2983 750 each; burls, muff, Probyourmom, HankFrank and thefalloff 250 each. 10,000 diamonds in total, all of it already promised on the panel.

## Proof

`scripts/ci/test-referral-milestones.py` reproduces the defect on the body read from production, then proves the amounts, the threshold, pending referrals, one payment under six simultaneous claims, a dead session, and that a refused credit leaves no claim behind.
