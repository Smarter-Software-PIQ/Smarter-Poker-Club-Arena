# Promo Rules Start Now, And The Limit Is 100 Times

Dan, 2026-12-26: "why would you be waiting until december 28th instead of getting this done now. and increase the cap to 100x not 10x."

- The deposit rules start when `20261226153443` installs, not on December 28. The 7 day return counts for promo chips sent from then; nothing sent earlier goes back early.
- A free player's cashouts can total 100 times the promo chips he was given, plus his deposits, until he has deposited 100. 25 free chips can cash out 2,500.
- The Terms, Promotion Rules, promo chip rules page and the 25 to 1K challenge say so.

**Why it took a change in seven places.** "10x" was typed into each page. The number is now one constant, `PROMO_CASHOUT_LIMIT_TIMES`. The cashout screen and its refusal say "100x Promo Limit" from it. Four database functions that fell back to 10 now fall back to 100.

**What stops it drifting.** `tests/the-promo-limit-is-one-number.law.test.ts` compares the constant with the newest migration and refuses the number typed into any page.
