# A finished tournament is never paged as frozen

December 31, 2026.

## What happened

At 1:57 AM Chicago the owner was paged: "A tournament has had busted players
waiting 5m 1s to be recorded out; its tables cannot break or balance.
Tournament: PLO4 Heads-Up 2 (Midway Union)."

The tournament was not frozen. PLO4 Heads-Up 2 (`f632cb4e`) started at
1:49:23 AM, its one bust was recorded at 1:51:42 AM, it completed at 1:51:44 AM
and the winner was paid the whole 3.80 pool. Two NLH Heads-Up 1 Turbo games
(`4d2e30b9`, finished 1:49:16 AM, and `5d96876c`, finished 1:51:59 AM) carried
the same false clock. All three were paid in full.

## Why

The alert was added on December 30 (#15303) after the Nightly 35K restart loop.
It keeps the bust wait outside the tournament manager so that a hand-off cannot
restart it. Nothing ended that wait when the tournament finished:

1. The watchdog pass read each manager in the two seconds between the last bust
   and the committed finish, and opened a wait.
2. The manager left with its finished event. The wait is only closed by a
   manager reporting a clean bust stage, and no manager reported again.
3. `forget()` existed for "the tournament finished or was cancelled" and had no
   caller. The wait ran on for 15 minutes and crossed the 240 second page.

A heads-up Sit & Go always ends on a bust, so every one of them could trip it.

## What changed

- The wait is published only while a manager is reporting on the event. A
  minute of silence withholds the series; a successor that finds the busts
  still waiting continues the first clock, the silence included, so the
  December 30 restart loop still pages.
- The tournament manager ends its own bust clock where the finish receipt
  commits: the finish records the last bust.
- The engine watchdog forgets an event whose finish is committed instead of
  observing it.
- The law `aFrozenTournamentPagesWithItsName` replays the December 31 page and
  holds all three.
