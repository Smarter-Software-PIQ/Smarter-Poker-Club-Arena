# Where The Test Machines Go

Read this before you change what CI runs, in what order, or when. Measured from December 31, 2026, 8:00 AM to January 1, 2027, 10:00 AM Central: 1,934 machine-hours over the runs that could be read (11,565 of 15,915).

## What Costs The Most

| Part                                                 | Share                         |
| ---------------------------------------------------- | ----------------------------- |
| CI on pull requests                                  | 58%                           |
| Engine certification                                 | 13%                           |
| Runs that ended cancelled, most after a real failure | 34% (overlaps the rows above) |

The largest avoidable part is a pull request that fails on a rule its author could have asked about in seconds.

## Tried On Paper, And Not Built

| Idea                                                     | What it would save                                                      | Why not                                                                                                             |
| -------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Hold the test batch until the quick checks pass          | About 10 machine-hours a day (0.5%)                                     | Every good pull request would wait five more minutes. A failed compile already ends its run (`stop_on_compilation`) |
| Stop a batch at its first failed shard                   | More                                                                    | Every failure in one round is deliberate (December 27): one push learns everything                                  |
| Free the machines that only wait                         | About 1%                                                                | The waits are short, and the longest belongs to the release route                                                   |
| Open every pull request as a draft                       | At most 77 machine-hours a day (4%): healthy runs a newer push replaced | 44 finished drafts were already waiting for somebody. A draft is for work you will push to again                    |
| Skip engine certification for an engine tree seen before | 60 runs covered 19 different `server` trees                             | 105 engine tests also read migrations, so the same tree can give another answer                                     |

## What Was Repaired Instead (January 1, 2027)

- A new migration asks every rule in the first check, drafts included (#15737).
- A test that lists its own folder is chosen by a change in that folder (#15739). Before it, a law that broke main was never run on the pull request that broke it.
- A timing figure over its bar is measured again before it is believed (#15752).
- A buy-in check waits out an engine break (#15736).
- The list of tests that fail by chance can be read again (#15749). In 24 hours, 14 of 636 pull request runs were started again.

## Live Checks: Cancelled Is Usually Right

Post-Deploy E2E runs one at a time. When a check ends it retires the older ones still waiting, because the newest covers them (`scripts/ci/retire-replaced-production-checks.mjs`). A list full of cancelled runs is that working. Look at the runs that reached a verdict. Run 53169945155 passed in full at 11:59 AM Central.
