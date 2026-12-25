# An Add-On Asked For In Time Is Served

2026-12-25

## What was wrong

One event's add-ons are bought one at a time, and each buyer was judged by the clock when their turn came, not when
they asked. On December 24 the Nightly 35K's break ended with 113 Horses still in line and all were refused. The same
line could refuse a person who clicked with seconds to spare. Nothing warned when a break only just made it, and a
person's miss was counted nowhere.

## What changed

- `20261225165451`: a purchase counts from when it was asked for. Horses are recorded once as the break opens. The deadline has not
  moved, and nobody who asks after it is served.
- The engine keeps the tables on break and the pool open only while a purchase asked for in time is waiting, for at
  most 45 seconds.
- `20261225165629`: five checks inside each purchase keep their plan instead of making it again every time. Same answers.
- `TournamentAddOnBreakSlow` warns when a field took 70 percent of its break. `TournamentAddOnPeopleMissed` is
  critical for one person.
