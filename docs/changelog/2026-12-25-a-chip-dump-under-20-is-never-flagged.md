# A Chip Dump Under 20 Is Never Flagged, And A Real One Reaches The Owner

2026-12-25. Migration `20261225174709`.

**Why it broke.** The hand door wrote a case for every hand in which a player lost over half of their promo chips, with no floor and no message. Of 387 cases, 381 were under 20 chips. Real players had chips held for 3.90 and lost their signup chips over 6.78, holds were kept on Horses that can never collude, and the one real pair above 20 (22.69) reached nobody.

**What changed.**

- One floor of 20 chips in `ca_promo_only_policy.chip_dump_min_chips`, which a check keeps from going lower, asked by all five places that find dumping through `fn_ca_is_chip_dump` or `fn_ca_chip_dump_min_chips`.
- Every open case under 20 or against a Horse is released, the 3.90 among them.
- A flag of 20 or more sends a critical Messenger message and a push as its hand commits. If it cannot go out, the hand still saves and the five minute payout clock sends it.
- The message links to `/chip-review/:caseId`, with two buttons: Release The Chips and Confirm The Dump.
- The player is told when chips go on hold, and what was decided.

**Limits.** The floor is for one hand. Many hands of 19 chips are not added together. A pot with three or more players is not flagged, because nobody can prove who the chips went to.

**Kept by** `tests/a-chip-dump-under-20-is-never-flagged.law.test.ts`.
