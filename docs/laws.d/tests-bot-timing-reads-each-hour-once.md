# tests/bot-timing-reads-each-hour-once.law.test.ts

The hourly bot-timing check totals each finished hour of hands once in `smarter_private.bot_timing_hours` and never reads those hands again, reads at most two unread finished hours a run and says when more wait, never keeps an hour that may still gain hands, and gives every player, Horse or person, the same count, mean and deviation as reading every hand.
