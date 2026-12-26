# Promo chips cash out at 4x, in one piece (2026-12-25)

Dan, 17:14 Chicago: "REMOVE ANYTHING AND EVERYTHING RELATED TO A 5% RULE AND MAKE SURE THAT WE ARE STRICTLY USING THE 4X AND 2X PROFIT RULES, WITH THE 14 DAY WAITING PERIOD".

**The rule.** A player has all his promo chips from the first second and can play every one. To cash them out he pays 4x their amount in fees, then 2x what he won with them. Cashouts open 14 days after signup. Nothing is released part way.

**Removed.** The 5% steps of 20261225164854 and the quarters of 20261224210848: `fn_ca_promo_unlock_parts` and `fn_ca_promo_unlock_progress` are dropped, `fn_ca_promo_unlock_paid` frees a promo only when its whole 4x is in, the "every X unlocks Y" sentence and the part-way notice are gone, and the receipts table refuses a new part-unlock.

**Players who already had a part released** keep it. The fees behind it still count toward the same promo's 4x, so nobody pays twice.

**Not changed.** The 14 days (`ca_promo_only_policy`), the 2x, the 10x limit, the 15th, and fees counted once.

**Pinned by** `tests/promo-unlock-rules.law.test.ts`, `tests/a-promo-goes-from-signup-to-payout.law.test.ts` and `tests/promo-notices-state-the-rule-the-cash-out-enforces.law.test.ts`.
