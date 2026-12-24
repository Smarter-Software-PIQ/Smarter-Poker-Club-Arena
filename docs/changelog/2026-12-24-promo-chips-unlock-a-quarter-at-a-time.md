# Promo chips unlock a quarter at a time (2026-12-24)

Dan approved the list on 2026-12-24. Five migrations, one set of rules.

| Rule               | Before                                                                      | Now                                                                                                                                                      |
| ------------------ | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unlocking          | Nothing until the whole 4x was paid. 0 of 191 promo-only players got there. | Same 4x, a quarter at a time, oldest promo first.                                                                                                        |
| Proof of payment   | Each writer decided for itself.                                             | Every unlock is a row in `ca_promo_unlock_receipts`; the table refuses a row whose fees were already spent, and a trigger refuses an unlock with no row. |
| Tournament fees    | Counted at registration, then refundable.                                   | Count when the event starts. All 202 refunds on record came before the start.                                                                            |
| Depositor          | One chip, or your own commission, for good.                                 | 25 chips really bought and not taken back unplayed (`fn_ca_net_deposits`).                                                                               |
| Small stakes limit | Looked at the wallet only.                                                  | Counts promo anywhere in play.                                                                                                                           |
| Leftovers          | 0.05 of promo kept a 600 fee bill.                                          | One chip or less of a mostly lost promo returns to its fund within the hour.                                                                             |
| Giving up          | Not possible.                                                               | `fn_ca_give_up_promo`: locked promo and its locked winnings go back, everything else stays.                                                              |
| Staff cashout card | Called chips cashable that the rules refused (25 players, 391.71).          | Shows deposits, past cashouts, when cashouts open and what is left of the 10x limit.                                                                     |
| Bought chips       | Nothing was said when chips arrived beside a locked promo.                  | "Your 20 Is Yours And Gets Used First. Your 150 Promo Still Needs 600 In Fees."                                                                          |
| Tiny prizes        | One promo per 0.20 prize.                                                   | Game prizes under one chip share one promo a day per fund.                                                                                               |

**Checked first.** 201 real players with an open promo or locked winnings were worked out both ways
on a copy: nobody loses a chip, 21 people get 17.51 chips at once. Over 1,000 random players were
played through the new rules (cash hands, deposits, busts, refunds, give-ups) with no fee spent
twice, no chip freed twice and nobody holding less than is locked. That run found two mistakes of
ours before they shipped: giving up the oldest promo first moved its part-paid fees to the next one,
and an entry fee could unlock a quarter and then be refunded.

**What changes for seven people.** They stop counting as depositors. All are under the 50 cashout
minimum today and nothing they hold is locked again.

**Not covered here.** Prize and bounty payouts keep their own owners and tests; these files do not
touch them.

**Pinned by** `tests/promo-unlock-rules.law.test.ts`.
