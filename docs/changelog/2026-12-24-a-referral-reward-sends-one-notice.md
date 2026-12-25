# A referral reward sends one notice (2026-12-24)

**What broke.** A player paid for a referral got two alerts for one payment: "10 Chips Added For Your Referral" and "Promo Chips Received". The second did not say what the chips were for.

**Why.** Since 2026-12-22 `smarter_private.midway_referral_pay` writes its own notice. The transfer it makes also records a play-through grant, and every grant already sends one. The rehearsal counted only the payer's notice, so it read one and passed.

**The fix** (migration `20261224235214`). The payer names the referral before its transfer, the way `promo_campaign_pay` has done since `20261224201802`, so the grant's notice says:

> You Got 10 Free Chips From Your Referral Of Sam. Pay 40 In Fees To Cash Them Out, Then 2x In Fees On What You Win With Them.

The payer writes its own notice only when the grant wrote none. A horse is paid and told exactly what it was before. The verdict, limits, transfer and receipts are unchanged, and notices already sent are left alone. The one visible difference besides the count: this notice opens the wallet, where the chips are, instead of the Promotions page.

**So it cannot come back.** Section 7c of `tests/sql/promo-engine.sql` runs the payer as it was installed (two notices) and as the migration leaves it (one). `tests/a-referral-reward-sends-one-notice.law.test.ts` holds every function that pays promo chips and writes a notice to the same order. The rehearsal file now counts both kinds.
