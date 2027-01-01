# A Tournament's Horses Never Hold A Cash Table (2027-01-01)

On December 31 from 8:30 to 9:30 PM Chicago, 95 of 2,070 cash hands waited over
0.8 seconds for the next hand, up to 2.6 seconds.

**It was the engine's one main thread, not the database and not its slots.**
Supabase's own record of the engine's calls shows the database side unchanged:
100 ms at the median and about 120 ms on average, as at 8:10 PM, with about ten
calls in flight. The engine measured the same calls at 330 to 630 ms, because
their answers lay unread. Two CPU samples in the window (runs 53076564037 and 53080409853) show the thread 98% busy, and one pass of its event loop took 180 to
340 ms. While tournaments stood on their break at 8:56 PM and sold add-ons, 215
cash hands were dealt and none was slow.

**What filled it.** Garbage collection took 19 to 20%, in pauses of up to 937 ms
that no build before that evening had, because of the memory #15537 kept per
opponent. #15593 removed that at 1:05 AM and no such pause has happened since.
Preparing Horse turns took 22 to 24%: about 30 turns a second at 8 ms each, most
of them in tournaments. They begin in bunches, and each bunch ran to its end
before the thread read another answer. A cash hand needs several answers in a
row, so it paid for every bunch.

**The fix.** One pass of the event loop now prepares about one tournament turn
(8 ms), then reads what has arrived. Cash turns never wait. A tournament turn's
wait is inside the Horse's think time, which is counted from the turn's start.
Tournaments always get at least one turn a pass, and four times the share once
the oldest has waited a second. Nothing changes while the thread has time.

Two new counters, `poker_tournament_horse_turns_waited_total` and
`poker_tournament_horse_turn_wait_ms_total`, show when it acts.
