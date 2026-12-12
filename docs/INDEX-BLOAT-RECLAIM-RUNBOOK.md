# Index Bloat Reclaim Runbook (135.9 GB Across 15 B-Tree Indexes)

This runbook documents the safe, non-blocking procedure to reclaim B-tree index bloat across the 4 retention-pruned high-churn tables in production, verify before/after database headroom using `scripts/ops/db-2xl-headroom-delta.mjs` and `public.fn_ops_db_headroom_scorecard(uuid)`, and right-size Supabase provisioned storage to capture `$125-$250/mo` in recurring disk savings.

## Scope: 15 Live-Measured Large B-Tree Indexes (135.9 GB Total)

Retention pruners delete aged rows from the 4 tables below, and autovacuum reclaims dead heap tuples, but PostgreSQL B-tree indexes do not shrink on disk when leaf pages remain partially populated. Live production measurement identified **15 large B-tree indexes totaling 135.9 GB** across these 4 pruned tables:

| Pruned Table                                | Retention / Churn Profile                                        | Primary Reclaim Target                                                                                        |
| ------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `public.ca_hand_facts`                      | High-volume per-hand stats facts pruned on rolling retention     | Primary key + composite user/time, club/roster, runout, observer context, and cash opportunity B-tree indexes |
| `public.daily_challenge_progress_events`    | High-churn daily mission event stream pruned after window expiry | Primary key + `created_at` and user/challenge lookup B-tree indexes                                           |
| `public.horse_adaptive_observation_journal` | High-churn adaptive observation journal pruned by `recorded_at`  | Primary key + `horse_adaptive_journal_retention` and lookup B-tree indexes                                    |
| `public.ca_settlements`                     | Continuous hand settlement ledger pruned on rolling window       | Primary key + `updated_at`, final-status, and table/hand lookup B-tree indexes                                |

Always enumerate the exact live index names and current sizes directly from `pg_stat_user_indexes` before starting a reclaim pass:

```sql
SELECT
  schemaname,
  relname AS table_name,
  indexrelname AS index_name,
  pg_size_pretty(pg_relation_size(indexrelid)) AS index_size,
  pg_relation_size(indexrelid) AS index_bytes,
  idx_scan
FROM pg_stat_user_indexes
WHERE schemaname = 'public'
  AND relname IN (
    'ca_hand_facts',
    'daily_challenge_progress_events',
    'horse_adaptive_observation_journal',
    'ca_settlements'
  )
ORDER BY pg_relation_size(indexrelid) DESC;
```

## Step 1: Safe Read-Only Pre-Check (`pgstattuple_approx` and Disk Headroom)

Before running any concurrent reindex, verify free disk headroom and measure bloat on each candidate table/index without taking heavy locks:

1. **Confirm free disk space** via `public.fn_ops_db_headroom_scorecard(uuid)` (defined in `supabase/migrations/20261211230423_phase7_stagger_cron_collisions_and_2xl_compute_scorecard.sql`) and `smarter_private.infra_metric_days`. Free disk space (`fs_avail_gb_min`) must be at least **2x the size of the single largest index** being rebuilt so the temporary concurrent shadow index never risks disk exhaustion.
2. **Confirm no long-running idle-in-transaction sessions or lock waits**: `bloat_and_txn_healthy` must be `true` (`idle_in_transaction_connections = 0`, `longest_idle_in_txn_sec < 30`, `waiting_on_locks_count = 0`).
3. **Run `pgstattuple_approx` (heap) and `pgstatindex` (B-tree) pre-checks** in read-only mode to confirm bloat density before rebuilding:

```sql
-- Fast, low-impact heap density check (skips visibility-map all-visible pages)
SELECT * FROM pgstattuple_approx('public.ca_hand_facts');
SELECT * FROM pgstattuple_approx('public.daily_challenge_progress_events');
SELECT * FROM pgstattuple_approx('public.horse_adaptive_observation_journal');
SELECT * FROM pgstattuple_approx('public.ca_settlements');
```

```sql
-- Check B-tree leaf density on a specific candidate index before rebuilding
SELECT
  index_size,
  avg_leaf_density,
  leaf_fragmentation
FROM pgstatindex('public.<index_name>');
```

Prioritize indexes where `avg_leaf_density < 50` or `index_size` is disproportionately larger than the live heap size reported by `pgstattuple_approx`.

## Step 2: Non-Transactional `REINDEX INDEX CONCURRENTLY` Rules

Follow every rule below strictly. Breaking any of these rules can lock live poker tables or leave orphaned invalid indexes on disk.

1. **Never wrap in a transaction block**: `REINDEX INDEX CONCURRENTLY` cannot run inside `BEGIN ... COMMIT` or a transactional migration file. Execute each statement directly in an autocommit `psql` session (not via a transaction-wrapped runner).
2. **Never run `VACUUM FULL` or non-concurrent `REINDEX TABLE`**: Both acquire `ACCESS EXCLUSIVE` locks and will stall live game writes and settlements.
3. **One index at a time, smallest-to-largest or off-peak only**: Never run multiple `REINDEX INDEX CONCURRENTLY` builds in parallel. Avoid the `04:00-04:05` America/Chicago engine maintenance cutover window.
4. **Session safety settings**:

```sql
SET statement_timeout = 0;
SET lock_timeout = '5s';
SET maintenance_work_mem = '512MB';

REINDEX INDEX CONCURRENTLY public.<index_name>;
```

5. **Watch progress live** from a second read-only session:

```sql
SELECT
  p.pid,
  a.query,
  p.phase,
  p.blocks_done,
  p.blocks_total,
  p.tuples_done,
  p.tuples_total
FROM pg_stat_progress_create_index p
JOIN pg_stat_activity a ON a.pid = p.pid;
```

6. **Check for `INVALID` leftover indexes after every statement**: If a concurrent reindex is interrupted (for example by `lock_timeout` or a disconnect), PostgreSQL leaves an `_ccnew` or `_ccold` index marked `indisvalid = false`. Verify zero invalid indexes exist before moving to the next index:

```sql
SELECT
  c.relname AS index_name,
  i.indisvalid,
  i.indisready,
  pg_size_pretty(pg_relation_size(i.indexrelid)) AS index_size
FROM pg_index i
JOIN pg_class c ON c.oid = i.indexrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND NOT i.indisvalid;
```

If an invalid `_ccnew` index remains from an aborted build, drop it non-blockingly with `DROP INDEX CONCURRENTLY public.<invalid_index_name>;` before retrying.

## Step 3: Before/After Headroom Verification

Verify the storage, memory, and IOPS impact across a 7-day before/after window using the read-only CLI in `scripts/ops/db-2xl-headroom-delta.mjs` and the live scorecard RPC `public.fn_ops_db_headroom_scorecard(uuid)`:

1. **Generate the read-only query** for `smarter_private.infra_metric_days`:

```bash
node scripts/ops/db-2xl-headroom-delta.mjs --sql --split-date YYYY-MM-DD
```

2. **Export the query result as JSON** (via the read-only SQL workflow or operator export) and run the offline delta comparison:

```bash
node scripts/ops/db-2xl-headroom-delta.mjs \
  --from-json /path/to/infra_metric_days_export.json \
  --split-date YYYY-MM-DD
```

3. **Confirm the 2XL compute gate**:
   - `mem_used_peak_pct <= 45`
   - `read_iops_peak <= 4800`
   - `connections_peak <= 90`
   - `readyFor2xlCompute: PASS`
   - Confirm `fs_avail_gb_min` increased by the reclaimed index footprint and `swap_used_peak_mb` remained flat or decreased.
4. **Confirm live scorecard agreement**: Call `public.fn_ops_db_headroom_scorecard(uuid)` from the Admin Dashboard (see `docs/COST-AND-CAPACITY-CONTROL-SHEET.md`) and verify `database_size_bytes` reflects the reclaimed space, `bloat_and_txn_healthy` is `true`, and `ready_for_2xl_compute` matches the CLI evaluation.

## Step 4: Supabase Provisioned Disk Right-Size Procedure (`$125-$250/mo` Savings)

PostgreSQL reclaims physical blocks back to the OS filesystem immediately upon completing `REINDEX INDEX CONCURRENTLY` (when the old index relfilenode is unlinked), which raises `fs_avail_gb_min` on the Supabase EBS volume. However, Supabase billing continues at the higher provisioned disk size until the disk volume is explicitly right-sized.

1. **Observe 7 full days post-reclaim** via `scripts/ops/db-2xl-headroom-delta.mjs` to confirm steady-state `fs_avail_gb_min` is stable and retention pruners are holding table and index growth flat.
2. **Compute target provisioned disk size**:
   - Start from steady-state used disk (`fs_size_gb - fs_avail_gb_min`).
   - Add a **minimum 35-40% headroom buffer** for WAL spikes, temporary sort files, and future concurrent reindex shadow builds.
   - Verify the target disk size still supports the required provisioned IOPS and throughput tier.
3. **Execute the Supabase disk right-size** in the Supabase Dashboard (Database -> Settings -> Disk Management, or via the Supabase disk shrink/migration workflow if shrinking an existing gp3 volume) during a low-traffic window, never overlapping the `04:00-04:05` America/Chicago engine cutover window.
4. **Verify post-resize savings and headroom**:
   - Re-run `public.fn_ops_db_headroom_scorecard(uuid)` and `scripts/ops/db-2xl-headroom-delta.mjs`.
   - Expected recurring storage cost reduction: **`$125-$250/mo`** depending on final provisioned GB and IOPS tier.

## Verification Contract

- This runbook and `scripts/ops/db-2xl-headroom-delta.mjs` are regression-guarded by `tests/unit/phase8-lazy-retry-and-2xl-ops.test.ts`.
- All repository paths cited in this runbook must remain valid in the tree, and prose must contain zero em dashes or en dashes.
