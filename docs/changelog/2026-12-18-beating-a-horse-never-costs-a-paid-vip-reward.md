# Beating a horse never costs a paid VIP reward (2026-12-18)

**Found while:** landing the Capalot fix (#13642). His open `CHIP_DUMP` row came from beating a horse, and that row alone would still refuse a paying player.

**Cause:** `smarter_private.bankroll_challenge_has_chip_dumping` counted collusion rows and promo integrity cases whose other player is a horse. Ordinary play files both. On 2026-12-18 it disqualified 63 of 272 real players from the 25 signup chips, the 20 renewal chips and the Bankroll Challenge. A refused renewal payout also raised no alert.

**Fix (migration 20261218143127):**

- Only evidence between two people counts. Person-to-person rows, `anti_cheat_flags` and an owner disqualification still refuse. The scanner still files every row for review.
- A paid renewal whose 20 chips did not pay raises a critical `financial_alerts` row (`vip_renewal_promo_chips`). Both paid-reward alerts close themselves when the chips land.
- john745 is back in his Bankroll Challenge. Y134 had since lost his last chips, so his entry now says `busted`.

**Also learned:** #13642 missed its 04:15 and 07:10 merge windows because GitHub removed its auto-merge at 04:15:23 ("Base branch was modified") while other migrations merged. After a window, check `autoMergeRequest` and arm it again if it is null.

**Pinned by:** `tests/beating-a-horse-never-costs-a-paid-vip-reward.law.test.ts` and the behavior checks in `scripts/ci/test-recorded-referral-placement.py`.
