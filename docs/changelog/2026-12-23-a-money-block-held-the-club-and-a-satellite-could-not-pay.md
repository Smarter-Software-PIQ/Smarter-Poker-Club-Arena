# A money block held the club's rows and a satellite could not pay (2026-12-23)

From 14:03:21 to 14:05:21 UTC a one-off payment, run through the management API, held a club's rows. It paid a member,
then counted `chip_ledger` rows by key in the same transaction. That count never finished and the block was rolled back
by its own 120 second limit.

Satellite `b7b80771` could not pay its qualifiers and dealt no hand from 14:03:39 until the block ended (alerts 463186 to
463188). It completed at 14:05:18. Club joins and account cleanup also failed while waiting.

The writer lock sentinel should have ended that session after 15 seconds. It only looked for table locks, and this
session held rows. It now ends a direct session whose rows a live request has been waiting on past the same limit
(migration `20261223140856`). Scheduled database jobs are not touched.

Anyone running a one-off payment: do the slow reads first, then write in one short transaction.
