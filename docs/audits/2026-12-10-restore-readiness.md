# Restore readiness, 2026-12-10 (security review lane W3-D)

Read-only audit. Nothing was restored, dispatched, created or changed in any
provider. Every number below says where it came from and when. Re-read before
an incident (CLAUDE.md 10.86: a claim about the environment expires).

## 1. What exists, per component

| Component                                                                       | What is backed up                                                                                                                                                                 | How often                                                                 | Retention                      | Where                               | Who can restore                                                                                                                                                            |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------ | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Database** (Supabase `kuklfnapbkmacvwxktbh`, Postgres 17.6, us-west-2)        | Physical base backup + WAL (PITR add-on `pitr_7`)                                                                                                                                 | Continuous (WAL; `archive_mode=on`, `wal_level=logical`, read 2026-12-10) | 7 days                         | Supabase-managed (AWS us-west-2)    | Org owner/admin of `jrehfqsxblymofnkdjbs` (plan `pro`, read 2026-12-10) through the dashboard or Management API: restore to a point in time, or restore into a NEW project |
| Database structure + horse-only seed                                            | `pg_dump --schema-only` + `server/standby/seed-extract.py` (no person's data), restored onto the isolated Backup host                                                             | Nightly (00:01 Chicago `backup-engine.yml`) and after every seal          | Latest copy only (overwritten) | Hetzner `club-arena-engine-standby` | The workflow itself; this is a certification copy, **not a backup of data**                                                                                                |
| **Storage** (31 buckets, 13,717 objects, 8,572 MB, read 2026-12-10)             | **Nothing.** Database backups and PITR do not contain Storage object bytes (RESTORE-RUNBOOK.md)                                                                                   | -                                                                         | -                              | Supabase Storage (S3) only          | -                                                                                                                                                                          |
| **Engine host** (`engine.smarter.poker`, 5.161.252.33)                          | Code: GitHub (exact-SHA release). Runtime secrets `server/.env`: one optional encrypted offline copy on the Mac (`scripts/dr/backup-engine-secrets.sh`, last recorded 2026-09-01) | Manual only                                                               | Until replaced                 | Mac `.dr-backups/`                  | Holder of the DR SSH identity + Mac keychain passphrase                                                                                                                    |
| Engine host disk / Backup host / TURN / Open Claw                               | **No Hetzner backups on any server** (docs/changelog/2026-12-05-hetzner-right-size.md)                                                                                            | -                                                                         | -                              | -                                   | -                                                                                                                                                                          |
| **Static origin** (`ca-static.smarter.poker`, 5.161.121.210, `/srv/club-arena`) | Current release: rebuildable from GitHub by `publish-club-arena.yml`. The append-only `pool/` of OLD hashed assets: **not backed up, not reproducible** from one build            | -                                                                         | -                              | -                                   | Any agent with merge rights (publisher)                                                                                                                                    |
| World Hub, Commander                                                            | Vercel keeps every deployment; source in GitHub                                                                                                                                   | Every merge                                                               | Vercel retention               | Vercel                              | Vercel team members (instant rollback)                                                                                                                                     |
| DNS (`smarter.poker`)                                                           | No export; records live only in Vercel DNS (30 records read 2026-12-10)                                                                                                           | -                                                                         | -                              | Vercel                              | Vercel team members                                                                                                                                                        |

PITR evidence: add-on and backup-API readback on 2026-10-06 02:20 UTC
(`docs/changelog/2026-10-06-recovery-configuration-and-drill-boundary.md`).
The Supabase MCP available to this lane exposes the org plan (`pro`) but not
the add-on list, so PITR was **not re-read today**. Re-read
`GET /v1/projects/kuklfnapbkmacvwxktbh/billing/addons` before relying on it.

## 2. Restore time: measured and estimated

| Operation                                                              | Time                                                                               | Basis                                                                                                                                                                                                       |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schema-only + horse-only seed restore onto the Backup host             | **2.2 min** restore, 5.4 min export, 17 min whole refresh job                      | Measured: run 48643911380, 2026-12-10 20:47 UTC, job `refresh` steps                                                                                                                                        |
| PITR restore of the full database (2,037 GB, read 2026-12-10) in place | **Estimate 6-24 h**, production down throughout                                    | Not measured. Size-driven; eight tables are 67-142 GB each (`union_pnl_inventory_events` 142 GB, `cash_hand_provenance_receipts` 139 GB, `ca_hand_facts` 137 GB, `smarter_private.hand_submissions` 127 GB) |
| PITR restore into a new project (drill shape)                          | **Estimate 6-24 h** plus repointing every client and the engine at the new project | Not measured; costs a second Pro project of equal disk for its lifetime                                                                                                                                     |
| Logical `pg_dump`/`pg_restore` of the full database                    | **Days**; not a viable recovery path at 2 TB                                       | Not measured; the native client in `docs/dr/NATIVE-LOGICAL-EXPORT.md` is qualified on fixtures only (`restore_qualified: false`)                                                                            |
| Engine host rebuild (Scenario A)                                       | Runbook target ~30 min                                                             | Not measured; secrets are the long pole if the Mac copy is stale or gone (then it is a rotation)                                                                                                            |
| Static origin republish                                                | Minutes                                                                            | `publish-club-arena.yml` run time; old-asset pool lost (stale tabs 404 until reload)                                                                                                                        |

**RPO:** database ~seconds (WAL) within the 7-day window; Storage objects:
everything since upload is unrecoverable if a bucket is lost; engine secrets:
as old as the last manual Mac backup (2026-09-01).

## 3. Gaps, worst first

1. **Storage has no backup at all.** 8.5 GB across 31 buckets (avatars, club
   logos, `video-source-masters`, `operator-export-artifacts`,
   `horse-cold-archive`, `messenger_media`). A deleted bucket or object is
   gone. Cheapest fix: a read-only nightly `rclone sync --immutable` of the
   S3-compatible Storage endpoint to a Hetzner Storage Box (BX11, about
   EUR 4/month) - needs an owner-approved schedule and a new S3 access key, so
   it is not built here (no new schedules or infra in this lane).
2. **No full database restore has ever been drilled.** PITR is configured,
   never exercised; the recovery time above is an estimate. Every drill shape
   that holds real data costs money (a second 2 TB project) and must start with
   cron, pg_net and integration credentials contained (RESTORE-RUNBOOK.md,
   Scenario B step 3).
3. **No Hetzner backups on any server.** Enabling provider backups on
   engine-01 and the static origin is 20% of each server's price and turns
   Scenario A into a rollback.
4. **Engine secrets have one offline copy, on the Mac, last refreshed
   2026-09-01.** Rotations since then are not in it. Keep a second encrypted
   copy in the password manager (runbook Scenario C).
5. **The static origin's append-only asset pool is single-copy.** Losing it
   breaks every open tab mid-hand until reload; not money-affecting.
6. **7-day PITR window.** A silent corruption found on day 8 is past it. The
   ledger chain (`fn_ca_verify_ledger_chain`) and forward correction
   (`fn_ca_post_correction`) are the mitigation for money rows; other tables
   have none.
7. **DNS is not exported.** Recreating 30 records by hand after a registrar or
   Vercel account loss is error-prone; a dated export in the repo would fix it.

## 4. Drills that cost nothing and touch no production data

The only no-cost restore drill available today is the Backup host's nightly
structure + seed restore, which already runs and is measured above. To run it
on demand (coordinator, from a logged-in `gh`, OUTSIDE a cutover preparation
window: not between S-100 min and S+10 min of 01/04/07/10/13/16/19/22 Chicago,
and never while an owner window booking is open, per
`docs/ENGINE-CUTOVER-EVERY-THREE-HOURS.md` Custodian Checklist):

```bash
gh workflow run backup-engine.yml \
  --repo Smarter-Software-PIQ/Smarter-Poker-Club-Arena \
  --ref main -f refresh=true
# then read the `refresh` job's "Ship to the standby host and restore" step
gh run list --repo Smarter-Software-PIQ/Smarter-Poker-Club-Arena \
  --workflow backup-engine.yml --limit 1
```

It proves the production schema restores (`restoreValidated`,
`schemaEvidenceValidated`, `restoreErrors == 0` in the standby's
`database.json`), not that data does. A schema+DATA drill to a throwaway
target needs either a second Supabase project (PITR "restore to new project",
paid) or ~2.5 TB of scratch disk for a logical restore; neither exists
without spending money, so none is proposed here. Supabase branches were not
created (they cost money).

## 5. Recommended next actions (owner of each: the platform, no human gate)

- Re-read the PITR add-on and backup list and record the window (one API call).
- Enable Hetzner backups on engine-01 and `ca-static` (provider console/API).
- Build the Storage-to-Storage-Box sync with an explicit owner instruction for
  the schedule (CLAUDE.md 10.85: Open Claw or GitHub schedule, never the Claude
  scheduler).
- Budget one quarterly PITR restore-to-new-project drill with containment, and
  record the measured time in `docs/dr/RESTORE-RUNBOOK.md` DRILL LOG.

## 6. Update 2026-12-11 (lane Y2)

| Gap                        | State on 2026-12-11                                                                                                                                                                                                                                                                                                                    |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Storage has no backup   | **Built** (`docs/dr/STORAGE-BACKUP.md`): encrypted, incremental, every version kept, on the Backup host under `/var/lib/club-arena-storage-backup`, riding the existing nightly Backup Engine schedule (no new timer). Live from the first scheduled Backup Engine completion after merge. Restore by bucket, prefix or point in time. |
| 2. No full database drill  | Unchanged (costs money; see section 4).                                                                                                                                                                                                                                                                                                |
| 3. No Hetzner backups      | Owner setting; exact steps in `docs/dr/ENGINE-SECRETS-ESCROW.md`, "Hetzner provider backups".                                                                                                                                                                                                                                          |
| 4. Engine secrets one copy | Owner steps in `docs/dr/ENGINE-SECRETS-ESCROW.md` (password manager, separate passphrase item, open-test). Names check: `scripts/dr/engine-secret-names.mjs` (names only). The Mac copy is still stamped 2026-09-01T23:37:41Z. The new Storage backup private key is on the Mac only until step 3 there is done.                       |
| 5, 6, 7                    | Unchanged.                                                                                                                                                                                                                                                                                                                             |

**Structure + seed restore, measured again 2026-12-11 (no dispatch needed).**
The drill in section 4 was not dispatched: at 09:18 CST the 10:00 cycle's
preparation window (S-100 to S+10, 08:20-10:10 CST) was open and the 13:00
window opens at 11:20, so a 70-minute refresh plus certification would have
held the single Backup host into a cycle (Custodian Checklist rule 4). The same
refresh ran twice today on its own and is measured from its job steps:

| Run                                | Lease wait | Export (read-only) | Ship + restore | Whole refresh job | Result                                                                                                                                 |
| ---------------------------------- | ---------- | ------------------ | -------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 48763484738 (keep-serving, 10:25Z) | 18.0 min   | 4.5 min            | 2.3 min        | 26.4 min          | success                                                                                                                                |
| 48789469039 (push, 13:11Z)         | 3.0 min    | 0.7 min            | 3.0 min        | 6.8 min           | success; standby `database.json` restoredAt 13:16:15Z, restoreValidated, schemaEvidenceValidated, restoreErrors 0; seed tablesFailed 0 |

**Storage backup proof.** Fixture 10/10 (`scripts/dr/test_storage_backup.py`).
Real objects: the 8 objects of the public `club-logos` and `uploads` buckets
(3.8 MB) copied in 1.8 s, a second run copied 0 in 0.02 s, the target held no
object name and no plaintext image chunk, and all 8 decrypted with the Mac's
private key matched both the live bytes and the manifest sha256 (run on the
Mac into a scratch folder, 2026-12-11; the authenticated whole-estate path runs
in the workflow after merge). Estimated first full copy: about 9 GB, well inside
the 300-minute job limit; later runs copy only new and changed objects.
