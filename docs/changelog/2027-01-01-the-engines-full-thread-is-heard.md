# The engine's full thread is heard (2027-01-01)

**Problem.** On December 31 from 8:30 to 9:40 PM Chicago cash hands started late because the engine's one main thread was full. No alert said so. `EngineCoreOutOfHeadroom` went pending and never fired: it reads one-second samples, and one sample under 40 ms starts its ten minutes again.

**Change.** One warning for the agents, `EngineMainThreadFull`: the thread's delay (95th percentile over a minute, averaged over five) above 80 ms for ten minutes. It never reaches the owner.

**Where the limit comes from.** Every minute of December 25 to January 1. The rule would have fired in eight spells, all between 8:06 and 9:43 PM on December 28, 29, 30 and 31, the evenings with late cash hands, and never outside them. Replayed on December 31 it fires at 8:42 PM. December 27, the busiest evening without late hands, stays quiet.

**Guard.** `tests/monitoring/engine-main-thread-full.test.yml` and `tests/the-full-main-thread-stays-with-the-agents.law.test.ts`.
