# A held event loop names what held it (2027-01-02)

**Problem.** On busy evenings every table stops for 0.6 to 1.5 s, many times an hour. The garbage-collection number
on /metrics said the worst stop was 0.38 s, so collection was ruled out.

**What the number left out.** V8 reports the last stop of a full collection and not the marking the main thread does
before it. From the live metrics, readings 15 s apart, 8 to 10 PM Chicago:

| evening     | readings with a pause over 600 ms that had a full collection | other readings | median worst pause with / without a collection | median stop V8 reported |
| ----------- | ------------------------------------------------------------ | -------------- | ---------------------------------------------- | ----------------------- |
| December 29 | 98%                                                          | 27%            | 718 / 145 ms                                   | 88 ms                   |
| December 31 | 95%                                                          | 23%            | 1,275 / 127 ms                                 | 140 ms                  |
| January 1   | 98%                                                          | 50%            | 432 / 80 ms                                    | 68 ms                   |

Timers ran a median of 0 to 20 ms late in the second before a hold, so it is not a queue building up. On a 2-core test
machine with the engine's memory flags a 4 ms piece of work took 640 to 705 ms while V8 reported 30 to 36 ms; its own
trace put 1.2 to 1.5 s of marking around a 26 to 32 ms stop.

**Change.** `loopHoldMonitor.ts` watches the loop every 50 ms. When it was held for 400 ms it says how long, how much lay
inside a collection cycle (from the start of marking), which named work ran and how often, and the part nobody claimed.
One row a minute in `engine_lifecycle_logs`, event `event_loop_hold`; every hold is counted on /metrics
(`poker_engine_loop_hold_total`, `poker_engine_loop_hold_ms_total`). The reader is the agent on `EngineMainThreadFull`,
whose text now names the row; the runbook step that read the old number is corrected.

**Cost.** About 0.16 microseconds for each named piece of work and 0.01 for each 50 ms look at a healthy loop.

**This is the measurement, not the fix.** What starts the collections so often, and the change that stops it, is
separate work.

Law: `server/src/observability/loopHoldMonitor.law.test.ts`.
