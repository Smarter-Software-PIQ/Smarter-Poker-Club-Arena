# tests/promo-only-cashout-rules.law.test.ts

Promo cashouts stay locked until 4x fees on all promo chips plus 2x on winnings are paid. The 14 day, cashout limit and owner approval checks sit on the cashout row. A scheduled job calls the heater alert and the idle-winnings expiry, and expired winnings leave the wallet for their fund with their lock. Unlocked winnings are never locked again.
