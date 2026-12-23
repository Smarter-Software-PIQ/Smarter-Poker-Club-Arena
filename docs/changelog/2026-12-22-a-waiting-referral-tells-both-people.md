# A waiting referral tells both people what to do

A referral has only ever paid once the friend's phone and email are verified and they are in the KINGS CLUB. Until
now nobody was told: 14 referrals were waiting (12 on the phone, 2 on the email, the oldest since October 22) and none
of those friends had ever had a notice about it.

`fn_send_referral_verification_reminders` (migration `20261223032411`) tells the friend "Complete Your Verification By
Verifying Your Phone Number." and the referrer "<Player> Needs To Verify Their Phone Number Before You Get Your
Bonus.", with email wording when only the email is missing.

- Asked by the same function that decides payment, so the notice and the pay rule cannot disagree.
- Once per friend and step, kept in `smarter_private.referral_verification_reminders`; safe to run concurrently.
- At least 15 minutes after the referral, 9 AM to 11 PM Central.
- A referrer with several friends waiting gets one notice naming them.
- It pays nothing.

World Hub's existing hourly `signup-welcome-back` job calls it; there is no new schedule. The retired signup and
verified invite notices (2026-12-02) stay retired.

Pinned by `scripts/ci/test-referral-reward-settlement.py` and `tests/every-referral-is-paid.law.test.ts`.
