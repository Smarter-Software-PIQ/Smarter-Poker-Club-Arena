# Engine tests on more machines

**What was slow.** A pull request that touches the engine or the database took 24
to 30 minutes to merge. Over nine runs the slowest of the eight engine shards had
a median of 1,448 seconds.

**Why.** The engine's files were already dealt by measured time, and the slowest
shard was a different one each run: hosted machines differ by up to 1.7 times. The
deal was not wrong, there were three other causes.

- Too few machines: eight, every one of them full.
- `aStagedOmahaOptionHasNoSlowTail` had grown to 190 cases in one file. A timing law
  runs alone, one file at a time, so that file took 490 to 867 seconds on its own
  and no shard could finish before it.
- The table of measured times was two weeks old.

**What changed.**

- Fourteen engine shards instead of eight. No command changed.
- The slow-tail law is eight files with the same nodes, bars and measurement. The
  187 timed cases listed before and after are identical.
- The table is refreshed from five runs, and the refresh script now reads pull
  request runs as well as release qualification runs. The release qualification
  reads the same table and keeps its own eight shards.

**Expected** from the measured table: longest engine shard about 640 seconds on a
typical machine instead of 1,040.

**Not done.** More than fourteen engine shards: shard 2's named work (the release
build and the proofs that must run before other tests) is then the longest, so
sixteen saves 30 seconds more. The money suites (PostgreSQL 17) keep their ten
shards. Over sixteen runs those had median walls of 518 to 1,006 seconds, and up to
1,269 for the longest, so they are now the last to finish. Two more machines would
take the longest to about 860, but that changes the reviewed projection of the
accounting job, which nine qualification bindings pin.

The engine checkout (50 to 104 seconds) still fetches everything. The publisher's
kept packs hold only the newest files, and the historical checkpoint proof runs with
fetching forbidden, so it needs every old file present
(`tests/legacyEngineCheckpointAdmission.test.ts`).

The size of a part also matters for pushing. The pre-push guard ends a run that has
been silent for four minutes, and a test file is silent until it is done, so a push
that selected the old file could not pass at all.
