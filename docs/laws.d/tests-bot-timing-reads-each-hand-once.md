# tests/bot-timing-reads-each-hand-once.law.test.ts

The hourly bot-timing check totals each finished ten minutes of hands once in `smarter_private.bot_timing_slices` and never reads those hands again, opens no new slice after five seconds so a run is never cancelled with its work lost, never keeps a slice that may still gain hands, and gives every player, Horse or person, the same count, mean and deviation as reading every hand.
