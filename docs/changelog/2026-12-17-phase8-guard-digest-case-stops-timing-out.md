# The Phase 8 Guard Digest Case Stops Timing Out

## What Broke

`server/src/benchmark/phase8StrengthAssemble.test.ts`, case "separately binds every runtime and qualification source,
excluding plain selection metadata", timed out at its 60 s limit in Server Engine shard 8/8 on three unrelated pull
requests on 2026-12-17 (#13514, #13529 and #13531, jobs 154450551192 and 154455705678), turning "Server Engine
(typecheck + tests)" and "What this run verified" red. No assertion failed.

## Cause

The case proves that changing any listed source changes the digests by recomputing both digests once per listed file.
Each digest read and hashed every listed file's real bytes: measured locally, one pair is 1,582 reads and 47.9 MB. The
runtime list has grown to 525 files and the qualification list to 532, so the loop became about 1,600 full digests
(about 75 GB of hashing), quadratic in the list size, and crossed 60 s on hosted runners as the list grew.

## Fix

Both digests hash each listed file's bytes exactly as `read` returns them and never parse them
(`horseCatastropheGuardPolicyDigest`, `guardQualificationSourceDigest`), so the change-sensitivity loop now uses one
small stand-in buffer per path, and the changed variant a different stand-in. That proves the same property: a file
that did not feed the digest leaves it unchanged and is named. The real-content digests are still computed once and
still compared with the engine's own digest. The case now takes 2.6 s (whole file 19.8 s, 11 of 11 passed with
`GITHUB_ACTIONS=true`, which keeps the 60 s limit exact). No assertion was removed or loosened.

## Hardening

The loop's cost is now linear in content size and independent of it per variant, so the list can keep growing without
approaching the limit again. The reason sits in a comment beside the stand-in.
