# Promo Notices Keep The Day

**What broke.** The promo job runs every 15 minutes, day and night. Only its owner messages checked the hour, so "You Can Cash Out Now", the warnings before chips go back and the messages about unplayed chips could ring a phone at 3 AM. The cash-out message also said "Now" for chips that are paid from the 15th.

**Why.** Each message was added with its own condition, and the hour was one of them only where somebody remembered it.

**The fix.** `fn_ca_promo_send_rule_notices` checks the hour once, before any message: 9 AM to 8 PM Central. A message that comes due at night goes out in the morning; the shortest warnings still leave at least 35 hours. When the cashier would hold the cashout for the 15th, the message names the date.

**What stops it.** `tests/promo-notices-keep-the-day.law.test.ts` plays the job at five night hours and two day hours, and fails if a later migration drops the check or calls the play messages from anywhere else.

## The Migration Production Refused

**What broke.** `20261226012415` merged at 4:17 AM Central and production refused it: its own probe ran past the 8 second limit. Nothing was written. Newer migrations waited behind it.

**Why.** `fn_ca_promo_send_play_notices` asks whether a player is a depositor, and that reads his chip ledger. The planner asked it of every promo ever sent, 98,919 of them, before narrowing to the few that mattered. `fn_ca_promo_last_play` read a player's whole ledger for an event entry older than his last hand. Every check before the merge ran on a copy with no rows, so neither showed.

**The fix, in the same file, which had installed nowhere.** The short lists are built first and the question is asked only of them. The ledger is read only after the last hand. Measured on production's rows, rolled back: the notices query takes 0.67 seconds, and the last play of every recently sent promo takes 0.08 seconds instead of 7.3.

**What stops it.** `tests/promo-chips-nobody-plays-go-back.law.test.ts` counts who the question is asked about, and fails if it is a Horse or a player it cannot matter to.
