# A Horse's hand count on an opponent falls inside one boot: measured, the record defect fixed, counted from now on (2026-12-22)

PLO lead-24 worker membug25. No Horse decision changes in this change.

## What was reported

In one PLO5 cash session a Horse decided as if it had never seen a player it had recorded 110 hands on a hand earlier, and seven decision records carried 147,000-231,000 hands "of the other Horses". The owner's order the same day: this can never happen.

## What was measured

Every stored decision record since the field exists (Dec 20 7:00 PM to Dec 22 9:46 AM Central, all games): 137,484 hands, 1,291,809 Horse decisions, 4,356,861 opponent counts.

|                                                                          | decisions              | share                 |
| ------------------------------------------------------------------------ | ---------------------- | --------------------- |
| read some opponent below the same Horse's earlier count in the same boot | 582,388                | 45.1%                 |
| under half of it                                                         | 427,414                | 33.1%                 |
| at zero                                                                  | 81,350                 | 6.3%                  |
| carried a count of 5,000 or more                                         | 710                    | 0.05%                 |
| read a person / on a fallen count of the person / under half             | 31,181 / 7,954 / 5,475 | 25.5% / 17.6% of them |

The same in every game and format, on each worker, in all eleven builds and at every time since a boot. #13916 and the worker routing are not the cause.

## Causes

A. A Horse has no single memory of an opponent: each decision runs in an observer view keyed by the Horse, the game, the format, the exact number of players dealt and the public memory domain (#8075, Oct 25). 431,000 of the 508,573 falls came at a change of dealt count or game.
B. The second look stored the worker's process mind in its record (all 710 large counts). Fixed here.
C. Inside one context a decision can read an empty or younger view (a completion learned after its snapshot, idle eviction, capacity, a tournament ante change, history not yet loaded): 53,035 falls, shares unknown until the new record field has been stored.

A boot does not wipe a view and does not keep it: it is rebuilt from the Horse's own last 64 hands in that exact context.

## What changed

- The second look's record carries the fast look's opponent counts and view (`workerRuntime.ts`).
- Record field `om`: the view each decision read (serial, disposition, dealt count, history window).
- Runtime invariant, counted on every fast decision after it is final: `observer_memory_fell_new_view`, `observer_memory_fell_in_view`, `observer_memory_not_own_view`.
- Laws `aHorsesOpponentCountNeverFallsInsideAView`, `aSecondLookRecordsTheViewItDecidedOn`; `tests/unit/theOpponentMemoryContinuityRead.test.ts`.
- Daily live read `scripts/ops/horse-opponent-memory-continuity.mjs` (zero tolerance; exit codes of `ops-report-exit-codes.mjs`).
- The guard replay labels a live record no view can hold; the replay's observer memory takes a measurement key (`viewKey`: `exact` (default, live), `table-size`, `one`).

## Not in this change

Causes A and C decide a third of all decisions, so removing them changes Horse decisions: one memory of an opponent per Horse with table size, format and dealt count as measured adjustments, and no empty view, is built as its own default-OFF option with bars and a replay grade.

Root cause record: `docs/horse-root-causes.d/a-horses-opponent-count-falls-inside-a-boot.md`.
