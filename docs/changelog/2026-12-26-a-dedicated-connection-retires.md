# A dedicated database connection retires

**What happened.** On December 26 at 9:31:33 PM Chicago the whole database stood still for 37 seconds and about 150
tournament hands started late that hour. Nothing was logged.

**Cause.** The server ran out of memory. The five minute infrastructure samples (`smarter_private.infra_metric_samples`)
show 8.3 GB available at 9:20 PM, 3.6 at 9:25, 1.2 of 33 at 9:30:42 with the 1 GB swap full, and 6.9 at 9:36. Every
database connection keeps what it has planned and looked up. PostgREST's 40 are renewed every ten minutes for that
reason (cron 477, since the October 3 out-of-memory stops). The engine's own lanes (Lightning, F06 hand starts, and since
December 26 hand saves and purchases) hold up to 20 more, and nothing renewed them. Closing the engine's side does not
end them: the pooler keeps the database process, and some were seven hours old, across two engine releases. Average
memory available from 9 PM to midnight fell from 10.5 GB on December 24 to 8.9 and then 6.9 as the lanes were added.
The browsers that re-read balances on every hand that evening (#14676, #14637) added to it.

**Fix.** A lane ends its connection in the database itself (`pg_terminate_backend(pg_backend_pid())`) between two calls,
five to ten minutes after first using it, one at a time, and opens the successor before the next call needs it. The
caller already has its answer. `poker_*_lane_retired_total` counts them.

**Proof.** `server/src/services/lightningLaneSession.test.ts`; and against a real PostgreSQL 300 calls across 30
retirements: no error, no fallback, no unknown outcome.
