# The bot-timing check reads each hand once (2026-12-23)

The hourly anti-cheat timing check failed 42 of its 96 runs in four days (alerts 462626 and 462627). It read the newest 20,000 full
hand records every time, and on a quiet morning most of those are no longer in memory. On production the newest 4,000
took 0.4 s; the newest 18,000 took 5.0 s, nearly all of it waiting for the disk. The limit is 10 s.

A finished hour is now totalled once per player and kept. A run reads the current hour and at most two finished hours
it has no totals for. The rules for judging a player are unchanged.

Migration `20261223151414`. No engine change and no maintenance window. After it installs, the check reaches back two
more hours each run until its totals fill.
