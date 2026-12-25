# Restore drill, 2026-12-11

Run on the Ops Mac (Mac Studio) on 2026-12-11 between 13:58 and 14:20 Chicago
time. Owner approval: "FULLY BUILD, FIX AND ENHANCE... FULLY WIRED IN AND
TESTED BEFORE CLAIMING SUCCESS". Nothing was written to production. Every
production read was a read-only `SELECT` (`SET TRANSACTION READ ONLY`), and
the Backup host was read once (`scp` of the existing bundle through the
`ca-backup` alias). Raw evidence:
`/Volumes/SmarterArchives/agent-evidence/restore-drill-2026-12-11/` on the Mac.

## Result in one paragraph

The only database copy the platform keeps outside Supabase (the Backup host's
nightly bundle) restored cleanly into a throwaway local PostgreSQL 17.11 in
**75 seconds** (79 s including the copy from the host), and its structure
matched production exactly: 2,300 tables, 6,688 public functions, 1,661
policies, 2,053 tables with RLS, 4,814 SECURITY DEFINER functions, 2,294
triggers, and identical grant and policy fingerprints. **That bundle is not a
data backup.** It holds the schema and a horse-only seed (1,613,471 rows of
787 tables), with no real person's data and no ledger, hand or tournament rows.
The data backup is Supabase's physical backup with PITR (confirmed enabled
today, seven days). Production is **2,039 GB**. A full data restore was not
run and still has no measured time; the reasons and the honest estimate are
below.

## What the system actually keeps

| Copy                              | Where                                                                         | Holds                                                                                                                                                                                                                     | Verified today                                                                                                                          |
| --------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Supabase physical backups + PITR  | Supabase (us-west-2), WAL-G                                                   | Everything in the database (2,039 GB)                                                                                                                                                                                     | `supabase backups list`: `pitr_enabled: true`, `walg_enabled: true`, window 2026-12-04 20:01:10Z to 2026-12-11 20:01:10Z. Not restored. |
| Supabase downloadable daily dumps | n/a                                                                           | n/a                                                                                                                                                                                                                       | `backups: []`. A PITR project has none.                                                                                                 |
| Backup host bundle (`bundle.tgz`) | `5.161.236.0:/var/lib/club-arena-standby/` (refreshed by `backup-engine.yml`) | `schema.dump` (schema only, 8 app schemas), `schema-evidence.json`, `seed/` (horse accounts and platform structure; `seed-extract.py` excludes every person's data, ledgers, logs, histories and tables over 25,000 rows) | Restored locally, see below.                                                                                                            |
| Storage objects                   | Backup host, from PR #13183 once merged                                       | Encrypted Storage objects                                                                                                                                                                                                 | Not yet: `/var/lib/club-arena-storage-backup/current` did not exist at 14:05 Chicago.                                                   |

## Phases and timings (local restore of the Backup host bundle)

Bundle: `bundle.tgz` 142,391,558 bytes, sha256
`2fcffbf14db56cdd0b5f2a2e2a8f2ccb1d53418370488c509254eef4a3a0b8e5` (same on
the host and the Mac). Export captured 2026-12-11 19:18-19:20Z, restored on the
host at 19:22Z by control commit `c7f32c3fdb4f`.

| Phase                                                                                           | Seconds |
| ----------------------------------------------------------------------------------------------- | ------: |
| Copy from Backup host (`scp` via `ca-backup`)                                                   |       4 |
| Throwaway cluster (`initdb`, port 55432, Unix socket only, `listen_addresses=''`)               |     0.8 |
| Supabase stand-ins (roles, `auth`, `storage`, `realtime`, `vault`, inert `cron`, PostGIS types) |     1.1 |
| `pg_restore` schema, before-seed list (35,992 TOC entries)                                      |    17.5 |
| Seed: 787 tables, triggers suspended per table, as `cmd_seed` does                              |    55.7 |
| Deferred NOT VALID checks (86 entries), placeholders, two DDL event triggers                    |     0.5 |
| Schema evidence: `verify-dump`, `capture --body-only`, `compare --body-only`                    |     0.2 |
| **Total, copy to verified copy**                                                                | **≈79** |

The restore follows `cmd_restore` and `cmd_seed` in
`server/standby/standby-engine.sh` step for step (same TOC filtering, same
deferred CHECK split, same seed SQL, same placeholders), except Docker: the
Mac has none, so the Supabase objects the archive references but does not
carry were created by a small stand-in script (in the evidence folder). No
scheduler or network extension exists in the copy: `cron` is a stand-in
schema with no worker, there is no `pg_net` or `http`, and the server listens
on no TCP port.

## What verified

| Check                                                           | Restored copy                                  | Production (read-only, 20:08-20:11Z) |
| --------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------ |
| `pg_restore` errors                                             | 0                                              | n/a                                  |
| Schema evidence compare (required function bodies)              | `Schema evidence matches`                      | captured 19:20:00Z                   |
| App tables (8 app schemas)                                      | 2,300                                          | 2,300                                |
| Public functions                                                | 6,688                                          | 6,688                                |
| Public policies, and md5 of name/table/command/roles            | 1,661, `85cf17ce...`                           | 1,661, `85cf17ce...`                 |
| Public tables with RLS                                          | 2,053                                          | 2,053                                |
| SECURITY DEFINER public functions                               | 4,814                                          | 4,814                                |
| Triggers on app tables                                          | 2,294 (+2 event triggers)                      | 2,294                                |
| Table grants to anon/authenticated/service_role, md5 and count  | `16d1c4e1...`, 13,568                          | `16d1c4e1...`, 13,568                |
| Key-table privilege and RLS fingerprint (5 tables x 3 roles)    | `d6c05ce8...`                                  | `d6c05ce8...`                        |
| Seed rows per table against the bundle's own manifest           | 787 of 787 tables equal                        | n/a                                  |
| `clubs`                                                         | 66                                             | 66                                   |
| `profiles`                                                      | 1,125 = 1,062 horses + 63 id-only placeholders | 7,203 (1,062 horses)                 |
| `fn_ca_verify_ledger_chain(50000)`, `fn_ca_daily_attestation()` | run: 0 checked, 0 breaks, green                | n/a                                  |
| Scheduled jobs in the copy                                      | `cron.job` = 0                                 | n/a                                  |

## What did not verify, and why

1. **No real data was restored.** `chip_ledger` (about 32 million rows, 37 GB),
   `hand_history` (3.6 million rows, 56 GB) and real `profiles` are excluded
   from the bundle by design, and `tournaments` (2.7 GB) is skipped for size.
   The chip-balance-to-ledger reconciliation therefore had nothing to
   reconcile: the ledger chain check passed on zero rows, which proves the
   functions run, not that balances survive a restore.
2. **No full data copy was made to restore.** A full logical export of
   production is the exact operation that caused the 2026-10-06 production
   jam (`supabase/migrations/20261006170925_a_long_outside_snapshot_does_not_stall_the_tables.sql`:
   one 32-minute export snapshot pushed hand settlement to 4-9 s and 125-311
   HTTP 5xx a minute), and production now cancels any outside snapshot held
   over five minutes. A 2,039 GB consistent export cannot finish in five
   minutes. It would also not fit: the largest free Mac volume is 793 GB
   (SSD1), the work volume 164 GB.
3. **The Supabase physical backup was not restored.** An in-place PITR
   restore overwrites production, so the only drill route is a restore into a
   new project, and `RESTORE-RUNBOOK.md` Scenario B step 3 forbids starting
   one without pre-start containment of `pg_cron`,
   `pg_net` and integration credentials (a physical clone starts with
   production's jobs and keys). No such containment exists yet. This is an
   owner decision with a cost (a 2 TB project), not an agent step.
4. **Restore target time zone.** The first local pass ran with the Mac's
   default `TimeZone = America/Chicago` and one seed table failed:
   `lifetime_vip_diamond_lots_check1` requires
   `expires_at = issued_at + '90 days'`, and a `timestamptz + interval '90
days'` crosses the 2026-11-01 DST change differently per session time
   zone. With `timezone = 'UTC'` (production's and the Backup host's
   setting) all 787 tables loaded. Any logical restore target must run in
   UTC; recorded in the runbook. The constraint itself being time-zone
   dependent is a latent bug for any non-UTC writer (noted, not changed here).

## Honest restore time estimate for a full database loss

Unmeasured. Production is 2,039 GB, with eight tables between 67 and 142 GB.
The structure alone restores in under 20 s and the structure-plus-seed copy
in about 75 s, but that says nothing about 2 TB of rows and their indexes.

- **Supabase PITR restore to a new project** (the real recovery path): Supabase
  copies the physical backup and replays WAL. Duration is Supabase's, scales
  with size, and has never been observed for this project. Plan on **6 to 24
  hours** until it is measured, plus containment before start and the
  Scenario B step 4 checks after.
- **Logical restore from an export** (not available: no export exists, see
  above): at a typical 50 to 150 GB per hour for load plus index builds, 14 to
  40 hours, and no Mac volume can hold it.

## Gaps this drill leaves open, in priority order

1. A measured full restore: a Supabase restore-to-new-project with pre-start
   containment, then row counts of `profiles`, `clubs`, `chip_ledger`,
   `hand_history`, `tournaments` against production at the restore point,
   `fn_ca_verify_ledger_chain`, `fn_ca_daily_attestation`, and a sample of
   chip balances against the ledger. Needs the owner's go-ahead and a
   containment method.
2. Storage: PR #13183's encrypted copy has not run yet; its restore needs a
   drill once the first copy lands.
3. Hetzner provider backups for the engine and Backup hosts are still off (owner
   console toggle; steps in `docs/dr/ENGINE-SECRETS-ESCROW.md` from #13183).

## Next drill

2027-03-11 (quarterly, as `RESTORE-RUNBOOK.md` asks), or sooner once gap 1 has
a containment method.

## How to repeat this drill

Everything is in the evidence folder `scripts/`: `env.sh` (cluster on a Unix
socket in the drill folder), `supabase-shim.sql`, `shim-ext/` (a no-op
PostGIS typmod function, since Homebrew's PostGIS builds only for PG 18/19),
`run-all.sh` (shim, `run-restore.sh`, `run-seed.sh`, timings to
`logs/phases.tsv`). Set `timezone = 'UTC'` in the throwaway
`postgresql.conf`. Delete the throwaway cluster afterwards; it was deleted
on 2026-12-11 after this record was written.
