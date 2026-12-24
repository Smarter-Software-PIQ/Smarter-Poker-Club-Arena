# A game is stuck only if a table is owed to it (2026-12-23)

`CashWaitlistStuckOverThreshold` fired seven times between December 15 and 22. In four episodes only Horses were
waiting, where `fn_cash_hourly_feeder_admissible` may refuse a second table; the alarm never asked it. The cap's answer
at those moments was not recorded. In two, both on December 15, the feeder had opened 3 and 12 seconds before the alarm,
which was reading an older table snapshot.

Before it raises, the alarm now reads whether a feeder is opening and asks the function the cluster tick obeys. A person
on the list always bypasses the cap, so a person kept waiting still raises. An unreadable answer still raises. The
thresholds (three waiting, 30 seconds) are unchanged.

Not explained: on December 21 at 21:17:33Z a person joined NLH 0.05/0.10 Classic behind two Horses and was offered a
seat 60 seconds later, with no second table opened.
