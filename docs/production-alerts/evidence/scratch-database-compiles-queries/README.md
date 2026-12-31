# A test database compiled its queries, and a client publication stopped

**Read December 31, 2026, 18:04Z to 18:20Z.**

## What happened

Client publication run 53010956171 (commit `7eb0aede8`, merged 17:45Z) ended red. One of 371 test files in shard 3 failed, job 164145916148, and the other shards were cancelled:

```
tests/unit/conservationSweepReads.pg.test.ts:40  s.migrate('_the_conservation_sweep_picks_its_pools_first.sql')
psql failed (3): ERROR: canceling statement due to statement timeout
... fn_ca_ledger_audit_checkpoint_advance() line 94
```

`7eb0aede8` changes only horse option records. The migration gives itself 8 s, and its tables hold nine pools and no journal rows.

## Measured

|                                            | compiling on | compiling off |
| ------------------------------------------ | ------------ | ------------- |
| the statement, first call on a cold server | 1,682 ms     | 11 ms         |
| the statement, later calls                 | 52 to 64 ms  | 10 to 13 ms   |
| the whole test file                        | 1,342 ms     | 499 ms        |

- PostgreSQL 16, 16 cores. The two columns differ only in `-c jit`.
- Production: `jit` is `off` (`pg_settings`, read 18:09Z). The scratch servers used PostgreSQL's default, `on`.

## Cause

The scratch tables have no statistics, so the planner takes this statement for a costly one and compiles it. The first compile on a server also loads the LLVM library (about 120 MB) inside the statement's own time limit.

**Inferred, not reproduced:** that this took more than 8 s on that runner. The slowest seen here is 1.7 s. A 10 ms statement has nothing else in it that could take seconds, apart from the machine itself stalling.

## Not covered

About 25 test files start their own server without `tests/helpers/scratchPostgres.ts` and still use the default.

## Tests run with the change

All 150 test files that use the shared scratch database: 144 pass. The other six (one case each) are refused by the machine they were run on, not by the change:

- Two fail with the same messages on the old helper.
- Four stop at `role "postgres" already exists`, because the run used an operating system account named `postgres`. They were not run on the old helper.
