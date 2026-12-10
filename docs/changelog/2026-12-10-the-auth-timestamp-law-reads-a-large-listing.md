# The Auth Timestamp Law Reads A Large Listing

Date: 2026-12-10

`tests/no-auth-user-timestamp-is-infinite.law.test.ts` lists every tracked migration, script and engine source file with `execSync`. On 2026-12-10 that listing passed 1 MiB, the default `maxBuffer`, and Client Unit Tests shard 7 failed with `spawnSync /bin/sh ENOBUFS` before the law read a single file (PR #13067 run, job 149077624507).

The call now allows 64 MiB. The law itself is unchanged.
