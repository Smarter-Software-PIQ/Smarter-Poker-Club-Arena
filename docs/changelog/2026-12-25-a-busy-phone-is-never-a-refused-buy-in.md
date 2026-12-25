# A busy phone is never a refused buy-in

2026-12-25. In ten days 12 players, nearly all on Android, tapped Buy In and read "This Device Could Not Save Your Buy-In Request. Nothing Was Sent." 31 times. Two of them were among the promo players who left their first table within three minutes.

The buy-in waits up to two seconds for an in-memory browser lock and then refused. Those seconds were spent with nobody in the way: the page's own thread was busy opening the table, so its timer ran before the grant behind it (half of the refusals came with "Table Display Fell Behind The Engine"), or a tab the phone had frozen had just been handed the lock.

The work under the lock is one synchronous read and write, so a holder past two seconds is not working. The lock is now taken from it and the buy-in goes on. The database still seats a player once at a table.
