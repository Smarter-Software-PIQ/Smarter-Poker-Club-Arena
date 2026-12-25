# Promo Chips Nobody Plays Go Back, And Owners See Who Deposits

2026-12-25. Migration `20261225175741`. Stacked on `20261225162013`.

**Why.** 98 of 260 free players never played a hand and nobody wrote to them. Sitting down and standing up counted as playing. One fee figure for everybody hid that 46 depositors paid 14,583 and 260 free players 1,278. A refused top-up said "Insufficient wallet balance" to players whose wallet was full.

**What changed.**

- Chips a club, union or agent sends from December 28, 2026 go back after 7 days without a hand or event. Messages: two days before, and when they went back. The welcome messages already say the chips are waiting. Prizes are never taken early.
- The 30 idle days for locked winnings count from the last hand or event (`fn_ca_promo_last_play`). Nobody can be due before late January.
- One message at a free player's first unlock, and one near the 10x limit, saying what a deposit changes. Each is that player's one promo message of the day. Nobody on a break from playing gets them.
- The Promo Report shows depositors and free players apart, which first promo brings depositors, and accounts that share a browser.
- The wallet shows what is left of the 10x limit and the deposit that ends it.
- A top-up refused by the promo stake limit says so.
- The Bankroll Challenge rules say how its winnings are cashed out. The 2,500 bonus is ordinary chips, never promo chips.
- `fn_ca_accept_terms_revision` accepts the Terms that say this before any page asks for them.

**Kept by** `tests/promo-chips-nobody-plays-go-back.law.test.ts` and `tests/components/promoWhoDepositsAndLimit.test.tsx`.
