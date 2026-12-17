# tests/the-sweep-shards-cover-every-suite.law.test.ts

The Post-Deploy E2E client sweep runs as parallel shard jobs whose union is exactly the pinned sequential spec list; each shard provisions, prepares and hard-deletes its own isolated account with the client job's exact steps and runs its exact run_suite; the client job waits for and merges every shard into the one sweep report its unchanged verdict steps read; a missing shard fails and a different live SHA is a non-verdict.
