# Referral Verification Notices Wait For Morning

**What broke.** At 3:37 AM Central on December 25 a player's phone rang with "a friend still has to verify".

**Why.** pg_cron runs `smarter_private.notify_unverified_referrals_batch` at :37 of every hour, and a bell row is mirrored to the phone. World Hub keeps promotions to 9 AM to 8 PM, but its gate is in its own code and cannot see a notice raised inside the database. The welcome back bell had the same fault and was fixed on its own the day before; nobody looked for the second one.

**The fix.** The hourly list is empty outside 9 AM to 8 PM Central. Nobody is marked while they wait, so the first run after 9 tells them. No payout waits: the function only sends notices.

**What holds it.** `scripts/ci/test-owners-earn-no-referral-rake.py` runs the installed body at midnight, 3, 8, 9 AM, 7, 8 and 11 PM. `tests/owners-earn-no-referral-rake.law.test.ts` reads the newest definition, so a later migration that drops the hours fails.

The World Hub limit functions in `tests/fixtures/one-promo-message-a-day/world-hub.sql` are the ones World Hub installs the same morning.
