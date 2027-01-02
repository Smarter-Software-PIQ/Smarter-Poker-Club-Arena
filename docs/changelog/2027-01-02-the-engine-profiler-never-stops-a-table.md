# The engine profiler refuses while a hand is in play (2027-01-02)

`Profile Engine Main Thread` opens V8's profiler in the serving engine. Before the first sample V8 lists every compiled
function, and the main thread does nothing else meanwhile. Each run on the evening of December 31, 2026 stopped every table:

| run         | sample started (Chicago) | V8 start time it reported | pause the engine recorded |
| ----------- | ------------------------ | ------------------------- | ------------------------- |
| 53072942212 | 8:04:47 PM               | 3,336 ms                  | 3,358 ms at 8:05:00       |
| 53076564037 | 8:35:30 PM               | 3,963 ms                  | 4,142 ms at 8:35:45       |
| 53078434769 | 8:53:12 PM               | 3,526 ms                  | 3,653 ms at 8:53:30       |
| 53080409853 | 9:12:08 PM               | 3,748 ms                  | 3,861 ms at 9:12:15       |

It has no schedule: agents start it by hand, under the shared account. The note of December 23 put the price at "about
a second"; it grows with the amount of compiled code.

**Change.** It reads `handsInFlightTotal` first and refuses, before it touches the process, unless that is exactly 0. An
engine that does not report the number is refused too. There is no override input. What holds the thread at a busy hour
is now recorded by the engine itself (`event_loop_hold`), which costs nothing a player can feel.

Test: `tests/operations/engine-main-profile.test.mjs`.
