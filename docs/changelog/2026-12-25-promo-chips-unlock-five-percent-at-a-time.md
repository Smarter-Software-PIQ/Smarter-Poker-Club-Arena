# Promo chips unlock 5% at a time

Dan, December 25, 2026: unlock every 5% instead of every 25%, same 4x total.

Of 245 real players given 10 or more promo chips, 11 had paid the first quarter of a promo's fees. 47 had paid 5%.

- A promo of 5 chips or more unlocks in 20 equal steps. On 25 chips, every 5 in fees frees 1.25. A smaller promo keeps its quarters: 5% of a 1 chip prize is 0.05, a write for almost every hand. `fn_ca_promo_unlock_parts` is the one place that decides.
- A quarter already unlocked counts as five steps. Nothing unlocked locks again.
- One receipt covers every step paid for since the last. The table still refuses an unlock with no fees behind it, and the hourly recount still counts every one again.
- Whether an unlock is due now asks exactly what the unlock would do. Before, a step too small to free a cent could be due forever.
- A player hears of his first step and of each quarter reached, not of every step.

**Order.** The database first; it accepts the December 26 Terms before any app asks for them. The screens and the Terms follow after midnight: two revisions dated the same day would lock out a player whose tab still shows the older one, because an open client compares dates.

Pinned by `tests/promo-unlock-rules.law.test.ts`.
