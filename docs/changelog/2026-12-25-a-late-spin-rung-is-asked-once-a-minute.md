# A late Spin rung is asked at least once a minute

2026-12-25. Alert rows 463839, 463849 and 463928 (`SpinFleetProducingNothing`).

## What broke

A horse-only Spin whose rung had closed waited longer after every short fill:
12 s, 24 s, 48 s, up to ten minutes. A freed horse sits at whichever board asks
first, so the board that had waited longest asked least often and lost every
freed horse to a fresher board.

This morning's board 9d646652 ("10 Chip Spin NLH") shows it. Rung 2 could close
no later than 08:10:35 Chicago (the 130-minute ceiling from its first seat at
06:00:35). Its third horse sat at 08:33:07, 1352 s later. The backoff's asks
fall at 0, 24, 72, 168, 360, 744 and 1344 s.

## Why it came back

The repair was written on November 19 (#11389), rewritten on November 24
(#11951) and never merged. Last night's two alerts had a second cause, the
prime-time horse reserve, fixed by #14387. That one is live and cannot explain
an alert at 08:26 in the morning.

## The fix

`seatFirstLadderBackoffMs` backs off 12, 24, 48, then 60 seconds, and never
longer. The fast lane reads boards oldest window first. A board with a person
seated still never backs off, and horses are treated as players throughout
(CLAUDE.md 10.5).

## Hardening

`server/src/aLateRungIsAskedOnceAMinute.law.test.ts` pins the one-minute
ceiling, the read order, and that the fast lane calls the one function rather
than an inline formula.

## The push gate failed healthy tests on a busy machine

Two files (`SynchronizedBreakDeadline`, `LevelClockMaintenanceThaw`) refused this
push twice. Both pass alone in 8 s; their setup imports the engine, and the
suite had no hook limit of its own, so vitest's 10 s default applied. Hooks now
have one limit, `HOOK_TIMEOUT_MS`, beside the test ceiling.
