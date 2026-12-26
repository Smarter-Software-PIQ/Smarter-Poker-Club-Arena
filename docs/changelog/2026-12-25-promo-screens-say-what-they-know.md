# Promo screens say what they know (2026-12-25)

- **Cashout page.** While the promo or timeline read was out, or had failed, the page showed the whole wallet as available, passed the checks and could say All Clear. Each read is now loading, failed or ready, and only an answered read passes a check. Ready no longer stands beside a blocked check.
- **2x fees on profit.** The bar counted the 4x in its total: 300 for 100 won. It now reads the new `winnings_fee_*` figures, 200, and falls back to the old ones until the database sends them. The refusal message names each rule by its own fees and skips one with nothing left.
- **Expiry banner.** It put the fees of every open promo beside the chips of one. The figure now shows only with one open promo; otherwise it links to the wallet. Dismiss is for good, for that club and expiry day, not for every later promo.
- **Words.** Free chips are the player's to play now; the rule is about cashing out. No promo screen says unlock, and the rules page no longer names a button the wallet does not have. The Promotion Rules fingerprint moved with the link's subtitle.
- **Small.** An unknown refresh time says so. A stalled text permission save ends after 12 seconds. The unused inline figure and unread fields are gone.

**Why it broke.** Failed reads were swallowed and left the empty value, which reads as good news. Totals were labelled as parts. Words outlived the rule they described.

**What holds it.** `tests/promo-screens-never-say-unlock.law.test.ts` and new cases beside each screen's tests.
