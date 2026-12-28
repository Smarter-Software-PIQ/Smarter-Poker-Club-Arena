# A balance message means a balance moved

**What players saw.** On December 26 between 8:40 and 8:50 PM Chicago 247 of 1,621 tournament hands started late.

**Cause.** `20261221203954` sends a player's balances to the player's own open screens. The message was hung on
`fn_publish_member_record_user`, which runs for everything a member record shows: every hand, fee and seat, for the
player and for the agent above them. In one hour 117,168 of 118,138 messages (99%) repeated the figures of the message
before. Each was written inside the hand save or purchase that caused it, and each made an open browser re-read the
balance and the table: one owner's tabs sent about 25 requests a second, and several at once slowed every hand save.

**Fix.** The `club_members` row that holds the balance sends the message, and only when chips, promo chips or locked
chips differ, or the membership is new or gone. The record and roster messages are unchanged. The browser half (one
announcement per tab, at most every 5 seconds, none in a hidden tab) is the promo lane's #14637.

**Proof.** `scripts/ci/test-a-balance-message-means-a-balance-moved.py` runs production's functions before and after.
Law: `tests/a-balance-message-means-a-balance-moved.law.test.ts`.
