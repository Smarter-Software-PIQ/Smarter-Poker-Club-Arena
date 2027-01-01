# A jackpot closure is promo only for its promo part

Alerts 466928 and 466929 said 162.42 chips had left the jackpot promo bank unexplained. None had.

When a club closes, its jackpot goes back to the club bank in one `bbj_promo_sweep` row. The promo bank check knew that a union join row is mostly main and backup chips. It did not know the two closures added later, the welcome reset and the abandoned club, and counted each returned opening of 100 as promo. By January 1 there were 158 of them, 15,800 chips, and the March allowance that had been hiding them ran out.

- One rule, `smarter_private.bbj_promo_part_of_sweep`, now says how much of a row is promo. The check and the operator's jackpot page both ask it.
- A closure the rule does not know counts in full, so the alert fires rather than staying quiet.
- `close_abandoned_club` now records the main, backup and promo it returned. It can close a pool that holds promo, and did not say so.

No chips moved and no row was rewritten. Migration `20270101040856`.
