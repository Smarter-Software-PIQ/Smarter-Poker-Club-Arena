# Referral And Expiry Notices Wait For Morning

**What broke.** Phones rang at night. "A friend still has to verify" at 3:37 AM Central on December 25, and "Promo Chips Expiring" at 5:50 and 7:50 AM the same day.

**Why.** Both are raised by a job inside the database: `smarter_private.notify_unverified_referrals_batch` at :37 of every hour, and `public.fn_ca_promo_send_expiry_reminders` with the quarter-hour expiry job. A bell row is mirrored to the phone. World Hub keeps promotions to 9 AM to 8 PM, but its gate is in its own code and cannot see a notice raised here. The welcome back bell had the same fault, and its fix covered only that function.

**How the rest were checked.** Every kind of notice that reached a real player at night in the last seven days was read from production. The others are receipts for something the player just did, a person writing to them, notices to staff, or senders the World Hub gate now covers.

**The fix.** Both send nothing outside 9 AM to 8 PM Central. Nobody is marked while they wait, so the first run after 9 tells them. The last 24 hours of every promo hold eleven of those hours, so no warning is missed. Nothing that pays, expires or unlocks a promo waits.

**What holds it.** `scripts/ci/test-owners-earn-no-referral-rake.py` and `tests/promo-notices-match-the-cashier.law.test.ts` run each new body with the clock at midnight, early morning, 8 and 9 AM, 7, 8 and 11 PM. `tests/owners-earn-no-referral-rake.law.test.ts` reads the newest definition of both, so a later migration that drops the hours fails.

The World Hub limit functions in `tests/fixtures/one-promo-message-a-day/world-hub.sql` are the ones World Hub installs the same morning.
