# No Cashout Request Until The Promo Rake Is Paid

Owner, December 27, 2026: "IT CAN'T EVEN ALLOW A REQUEST TO BE REQUESTED IF THEY AREN'T ELGIBLE!",
then "THEY NEED TO DEPOSIT MORE THEN THEY RECEIVED IN PROMO CHIPS".

**The rule.** While a player's free chips in a club still need fees, he cannot request any cashout
there. It ends when the fees are paid, when the promo is over (lost or given up), or when his net
deposits are more than the promo chips he has received. The same amount is not more.

**Why it was possible.** The fee rule held back the free chips and what they won, nothing else. A
player who deposited 20, won 183.79 with 10 of it and still owed 24.38 in promo fees could ask for
135.60 once his 14 days were up. The payout forecast listed him as "Has Not Asked Yet" and did not
say he could not ask before January 3.

**What changed.**

- `fn_ca_promo_cashout_block` is the one answer. The request guard, the player's wallet, the owner's
  forecast and the ticket and transfer doors all ask it.
- The wallet and the cashout form say how much is left before a request is sent.
- The forecast counts only players who may ask, says from which day, and totals the blocked ones.
- The Terms, the rules page and World Hub say it.

**What stops it coming back.** `tests/no-cashout-before-the-promo-rake.law.test.ts` plays it on
PostgreSQL: before and after, part paid, a second promo, equal deposits, the side doors.
