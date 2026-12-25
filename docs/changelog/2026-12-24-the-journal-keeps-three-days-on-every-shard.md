# The Horse decision journal keeps three days on every shard

**What happened.** From the 4:04 PM CST engine release on December 24, all four
Horse decision journal writers refused new records. `/health` read
`0 of 4 decision-shard publishers running`, `paused` at `archive_bytes` or
`failed` at `retry_exhausted`, with about 6,800 records waiting. No alert fired.

**Cause.** Phase 7 item 22 (#14226) read the archive's 23.7 GB as a leak over
its 8.6 GB allocation. It was not: the allocation yields to the 72 hour
guarantee while the disk keeps its 32 GiB floor, and 56 GB were free. The item
added `hardMaxBytes` to sharded writers only. Over that cap the ring retired up
to 1,024 segments and then refused the batch, so capture stopped while segments
younger than three days were deleted.

**Why it was not caught.** The three-day law opened the unsharded writer.
Production opens one writer per shard.

**Fix.** `hardMaxBytes` and the pacing that only it used are removed, so every
shard is back to the rule in `config.ts`: three days, the disk floor, the inode
target, and a drain that never refuses a record.

**Hardening.** The law now builds its ring from the options each production
shard is given. On the code of `f332194e7` its new cases fail for every shard.

**Not recovered.** Hands retired early and records refused between the release
and the one that carries this are gone from the journal. `hand_history` and
`ca_horse_decision_records` are separate stores and were written throughout.
