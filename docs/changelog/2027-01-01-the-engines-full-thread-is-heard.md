# The engine's full thread is heard (2027-01-01)

**Problem.** On December 31 from 8:30 to 9:40 PM Chicago cash hands started late because the engine's one main thread was full. No alert said so. `EngineCoreOutOfHeadroom` went pending and never fired: it reads one-second samples, and one sample under 40 ms starts its ten minutes again.

**Change.** Two warnings for the agents. Neither reaches the owner.

- `EngineMainThreadFull`: the thread's delay (95th percentile over a minute, averaged over five) above 80 ms for ten minutes.
- `TournamentHorseTurnsWaitTooLong`: tournament Horse turns that wait, wait over half a second on average for five minutes.

**Where the limits come from.** Every minute of December 25 to January 1. The first rule would have fired in eight spells, all between 8:06 and 9:43 PM on December 28, 29, 30 and 31, the evenings with late cash hands, and never outside them. Replayed on December 31 it fires at 8:42 PM. December 27, the busiest evening without late hands, stays quiet.

The turn counters start with the release that carries `tournamentHorseTurnLane.ts`, so the second limit has no production history. It comes from running the real lane at December 31's 30 turns a second: under 250 ms on average while it keeps up, 900 ms or more once it is behind.

**Guard.** `tests/monitoring/engine-main-thread-full.test.yml` and `server/src/engine/theLaneLimitSeparatesKeepingUpFromBehind.law.test.ts`.
