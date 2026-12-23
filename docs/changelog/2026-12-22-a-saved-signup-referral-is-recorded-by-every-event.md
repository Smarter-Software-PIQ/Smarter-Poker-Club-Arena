# A saved signup referral is recorded by every settling event (2026-12-22)

**What was broken, read from production.** Signups since 2026-11-15 that carry a referrer: email 100 of 100 on record,
Google 13 of 14, Facebook 27 of 32. The missing six (ARCHIKNOCK, referred by elzevach, and five unfinished Facebook
accounts from kingfish's link) had the referrer saved on the account and no row in `public.referrals`.

**Why.** A social account is created before it has a referrer, so the trigger that records an email signup finds
nothing. The website recorded the referral only when Step 2 was finished. After that, `referral_settle_if_waiting`,
called by the phone, the join and the next app open, looked only for a row that already existed.

**Root fix.** The website records the referral when it saves the referrer (World Hub, same day). Here the same three
events record a saved referrer who is not on record. A referral on record keeps its referrer, a blocked self referral
stays out, and an account older than 30 days needs the server's own binding. Amounts and the phone, email and club rule
are unchanged.

**The six.** Recorded once through the same door. All six still wait for a phone, so nobody is paid now. Probed on
production in a rolled-back transaction: six recorded, no diamonds, no chips, no agent changed, no notification.

**Proof.** `scripts/ci/test-referral-reward-settlement.py`, `tests/every-referral-is-paid.law.test.ts`.
