# Promo Notices Keep The Day

**What broke.** The promo job runs every 15 minutes, day and night. Only its owner messages checked the hour, so "You Can Cash Out Now", the warnings before chips go back and the messages about unplayed chips could ring a phone at 3 AM. The cash-out message also said "Now" for chips that are paid from the 15th.

**Why.** Each message was added with its own condition, and the hour was one of them only where somebody remembered it.

**The fix.** `fn_ca_promo_send_rule_notices` checks the hour once, before any message: 9 AM to 8 PM Central. A message that comes due at night goes out in the morning; the shortest warnings still leave at least 35 hours. When the cashier would hold the cashout for the 15th, the message names the date.

**What stops it.** `tests/promo-notices-keep-the-day.law.test.ts` plays the job at five night hours and two day hours, and fails if a later migration drops the check or calls the play messages from anywhere else.
