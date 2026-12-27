# Tests That Fail By Chance

A failure is random when the same commit passes on a second run. This page lists the ones
seen, what caused each, and what was done. Add to it; do not add an automatic retry. A retry
turns a real defect that shows one time in five into one that nobody sees.

## Find Them

```bash
node scripts/ops/random-test-failures.mjs            # CI runs of the last 3 days
node scripts/ops/random-test-failures.mjs --days 7
```

It reads the runs somebody started again, and prints each job that failed first and passed
later on the same commit, with the test that failed. A few hundred GitHub requests: run it
when you want to clear the list, never in a loop.

## December 23 To 26, 2026 (87 runs started again, 80 jobs passed the second time)

| Seen | What failed                                            | Cause                                                                          | Now                                                                                     |
| ---- | ------------------------------------------------------ | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| 16   | `sensitive-paths-reviewed`                             | Not a test: a pull request opened by the machine had an empty description      | The description is the commit message (#14616)                                          |
| 6    | `kernelCliLifecycle`                                   | A started program had too little time to start on a busy machine               | Fixed December 25 (#14355)                                                              |
| 7    | Checkout step                                          | GitHub's download hung                                                         | Asked for twice (#14584); six of seven hangs since then recovered, once both tries hung |
| 5    | `native-smoke` image build                             | `raw.githubusercontent.com` answered with a different body for a 26-line patch | The patch is in the repository                                                          |
| 4    | `HorseHoldemEliteOverhaul` 50,000 hands                | It timed the wait for a processor                                              | Fixed December 24 (#14358)                                                              |
| 2    | `aHoldemRiverFacingBetPrior…` cost                     | Compared two timings of different work                                         | Fixed December 26 (#14591)                                                              |
| 2    | `ClubPromotions`, `agentPush…`, `a-light-push…` (each) | Read a page or a file before it was finished                                   | Fixed December 25 and 26                                                                |
| 1    | `agents-see-who-to-follow-up-with`                     | A random id contained the digits it looked for                                 | Fixed December 26                                                                       |
| 1    | `club-data-rake-refresh`                               | Its two minutes crossed midnight Pacific: a new day is a new period            | Runs at noon                                                                            |
| 1    | `a-first-task-is-easy-to-find`                         | Did not wait for a value set after the page is drawn                           | Waits for it                                                                            |
| 1    | `a-bet-sits-in-front-of-its-own-player`                | 2,057 ms against 2,000 on a busy machine                                       | Counts its own processor time, best of three                                            |
| 1    | Money suite "Accounting and Diamond entries"           | The database's own clean-up held a table a migration locks without waiting     | Clean-up is off in that test database                                                   |
| 1    | `cashierContractNamesItsSuccessors`                    | Reads every migration; 30 s was not enough on a slow machine                   | Seen once; not changed                                                                  |
| 1    | `primeTime200TableHardening`, `LightningHorseVpip…`    | Not found                                                                      | Seen once each before December 25                                                       |
