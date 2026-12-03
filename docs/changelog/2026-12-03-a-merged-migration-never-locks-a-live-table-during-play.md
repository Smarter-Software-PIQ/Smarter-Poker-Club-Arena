# A Merged Migration Never Locks A Live Table During Play

Date: 2026-12-03. Lane: 77e3 T2 (pre-merge hot-table migration check).

## Why

On 2026-12-02 at 22:40 UTC a DROP TRIGGER and CREATE TRIGGER on
`smarter_private.hand_submission_dispositions` held ACCESS EXCLUSIVE for 38 s.
Every hand save reads that table, so 63 tournament tables fenced themselves and
three events stopped dealing
(`docs/changelog/2026-12-02-a-probe-locked-the-hand-save-and-three-events-froze.md`).
The database now refuses such DDL from a manual session, and PR #12593 extends
that guard to every relation in a live schema. Neither stops the migration
applier, which is allowed to run DDL: the same two statements in a merged
ordinary migration would install during play. CLAUDE.md Production DDL policy
rule 10 already says such a file waits for the daily break. Nothing read that
rule from the file before it merged.

## What Changed

- `scripts/ci/check-migration-live-table-locks.mjs` judges every migration a
  branch adds or changes against its base (history is grandfathered). A
  statement taking SHARE, SHARE ROW EXCLUSIVE, EXCLUSIVE or ACCESS EXCLUSIVE on
  a relation in a live schema (`smarter_private`, the `ca_live_schemas` rows) or
  on a hot public table (the 31 `ca_live_tables` rows) is refused unless the
  file declares `-- @install-window: daily-maintenance`. The message names the
  file, line, statement, lock mode, relation and remedy.
- Detected: ALTER TABLE (all forms except the SHARE UPDATE EXCLUSIVE ones:
  VALIDATE CONSTRAINT, SET STATISTICS, CLUSTER ON, SET WITHOUT CLUSTER, and
  SET or RESET of fillfactor, parallel_workers and autovacuum parameters),
  ENABLE and DISABLE TRIGGER, DROP TABLE, TRUNCATE, CREATE, DROP and ALTER
  TRIGGER, CREATE and DROP INDEX without CONCURRENTLY, REINDEX, CLUSTER, VACUUM
  FULL, REFRESH MATERIALIZED VIEW without CONCURRENTLY, LOCK TABLE in a
  writer-blocking mode, CREATE, ALTER and DROP RULE and POLICY, and a FOREIGN
  KEY or REFERENCES to a live table from ALTER TABLE or CREATE TABLE (and
  PARTITION OF or INHERITS). A plain CREATE TABLE of a new table in a live
  schema, and DDL on it later in the same file, is allowed. CREATE OR REPLACE
  FUNCTION is allowed.
- Statements in DO blocks are read. Dynamic SQL is read on a best-effort
  basis: the literals of an EXECUTE (format() included) and of the assignments
  to a variable an EXECUTE names.
- Not detected: a statement inside a function the file creates and then calls,
  SQL built from table data, locks taken by CASCADE, CREATE OR REPLACE VIEW,
  ALTER INDEX and ALTER SEQUENCE. The database guards stay the last word there.
- Three outcomes: exit 0 pass, 1 refuse, 2 could not tell (a relation built at
  run time, a DROP INDEX whose table no migration names, an unqualified name
  under a search_path that includes a live schema, an unreadable diff). Could
  not tell fails like a refusal and is never printed as OK. The author settles
  it with the window annotation or one `-- @ddl-lock-targets:` header line.
- Wired into CI (`ci.yml`, step "Supabase Invariants - No Live Table Lock
  During Play", against `CA_GATE_BASE` or the PR base) and `.husky/pre-push`
  (against the merge base with origin/main).
- Law `tests/a-merged-migration-never-locks-a-live-table-during-play.law.test.ts`:
  the check's live schemas equal the `ca_live_schemas` rows inserted by the
  migrations on the tree (before #12593 lands there are none and the constant
  equals the row it inserts), its hot tables equal the `ca_live_tables` rows,
  it refuses the 2026-12-02 draft, and could-not-tell has its own exit code.
  Unit cases in `tests/unit/migrationLiveTableLocks.test.ts`.

## Proof

- On origin/main's tree the check passes (no migration added or changed).
- The 2026-12-02 draft is refused on both statements; with the window
  annotation it is exempt.
- PR #12593's two migrations pass the check.
- 81 vitest cases pass (76 unit, 5 law).
