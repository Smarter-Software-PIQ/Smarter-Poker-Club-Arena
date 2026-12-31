# A Simple Change Waits For Few Machines, And A Heavy Shard Waits In A Fair Queue

Lane: ci-and-agent-tooling

Measured on 204 finished pull request runs of December 30, 9:30 PM to December 31, 3:00 AM Chicago.

## What Happened

- Three small changes (#15365, #15357, #15333) had 11 to 13 minutes of checks in 12 jobs and took 33 to 37 minutes.
- In a burst, a heavy shard waited 9.2 minutes for its machine at the median and up to 81. Every other job of the same runs waited 3.4.
- 121 runs ended as "cancelled". 30 of them were good: the pull request merged and GitHub closed the finished run. One was stopped by hand. In 57 of the other 90 a check had already failed when the author pushed again. Those 90 runs used about 10,000 of the 30,000 machine minutes of the night.
- The longest single jobs were "Engine tests that read the repository" 3 to 5 (15 to 20 minutes, while 1 and 2 ended after 8) and browser shard 4 (14 minutes, while 3 ended after 8).

## Why It Broke

1. **A numbered slot is a queue of its own.** `heavy-slots.mjs` (#15284) gives each heavy shard one of 140 slots in a burst. A run reserved places for all 56 heavy shards there are and used about 23, and the next run started 37 places on. Reservations lay on top of each other while other slots stood empty. A small change's one test machine stood in such a queue behind engine shards.
2. **A required name was a job of its own.** Tests, then a job that repeats the answer, then the report: three queues in a row for one answer.
3. **The compile job judged the change last.** The guards that refuse most changes ran after the compiler and after the proofs of our own tools, so 25 authors heard of it 7 to 13 minutes in.
4. **A cache nobody saved.** That job and two others asked for a `node_modules` entry that only a job on main can save, and they never run on main. Every pull request installed again, 62 seconds, three times.
5. **Wrong weights.** The readers' job used the starting load of the full suite, and one file was dealt at 39 minutes although it skips itself in nearly every run. Browser step groups had grown unevenly since December 26.

## What Changed

- A simple change starts 9 machines, not 12, and no required check waits for more than two in a row. Its one machine of tests reports as `Client Unit Tests (vitest)` and its one build as `Production Build`. The jobs that carried those names stand aside only when the machine answered; cancelled or never started, they answer, red. The same tests run.
- A run of three heavy shards or fewer takes no slot. Any other takes places side by side for exactly the shards it starts, and the next run starts 53 places on (the golden section of 140). Replayed on that night at three machine counts and three rates of arrival, the slowest tenth of full runs falls from 67 to 57 minutes and publications wait no longer.
- In the compile job, what judges the change runs first. A good run does the same work.
- The three jobs restore the entries the daily run saves on main.
- The readers' job has its own starting load, the file that skips itself is dealt as a short one, and the browser step groups were moved: five groups of 449 to 474 seconds, from 286 to 682.
- `aTurnCallAgainstAnAllInIsFinalIsFast` took 188 seconds against the 180 a timing law may take, which blocked refreshing the recorded times. Its worst case and slow tail are now `aTurnCallAgainstAnAllInIsFinalHasNoSlowTail`, on the same decisions. The recorded times were then refreshed from three full runs of main.

## What Stops It Returning

- `tests/a-simple-change-waits-for-few-machines.law.test.ts` runs the conditions of `ci.yml` for every way a run can go. It counts the machines, and it is red when a required name goes missing, is carried by a skipped job, or passes on a failed, cancelled, skipped or missing suite.
- `tests/a-burst-leaves-machines-for-publishing.law.test.ts` compares the slots with the shards `ci.yml` starts, for all 2,592 kinds of change, and refuses runs in a row that stack in one slot.
- `tests/unit/serverShardsAreBalancedByMeasuredTime.test.ts` holds the five reader machines within 15 percent of each other and the 14 engine machines within 5.

## Not Done, And Why

- **Heavy shards do not wait for the cheap checks.** It would add 5 to 7 minutes to every good run. The guards now answer about 2 minutes in, which saves most of the same machine time and slows nobody.
- **The two longest accounting proofs** (the weekly recompute, 9 to 14 minutes, and the weekly activation, 10) are single proofs. Moving the small steps beside them gains one minute.
