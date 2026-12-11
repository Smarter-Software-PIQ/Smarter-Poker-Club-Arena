# 2026-12-11 Storage backup, secrets escrow steps, old public files mover (lane Y2)

Follows `docs/audits/2026-12-10-restore-readiness.md` (#13146).

## What changed

- **Storage backup (gap 1).** `scripts/dr/storage_backup.py` and
  `.github/workflows/storage-backup.yml`. Every new or changed object is
  streamed from the Storage API into `gpg --encrypt` (public key
  `scripts/dr/storage-backup-public-key.asc`, fingerprint
  `8A6CB83B1A0FC1A83CE5CA9F04429B6E08302347`) and rsynced to the Backup host
  (`/var/lib/club-arena-storage-backup/current`). The host holds ciphertext and
  object UUIDs only; every version is kept. The private key was generated on
  the owner's Mac in a dedicated GnuPG home with its passphrase in the login
  keychain (`storage-backup-gpg-pass`); no agent saw either. No new schedule:
  the job follows the existing nightly scheduled Backup Engine run of main
  (workflow_run, bound to that file, repository, branch and the `schedule`
  event) and a manual dispatch; a run within six hours of a success exits at
  once. It never takes the Backup host's certification lease, writes at idle
  I/O priority, and refuses below 40 GiB free. Restore: `docs/dr/STORAGE-BACKUP.md`.
- **Proof workflow.** `.github/workflows/storage-backup-proof.yml` runs the
  10-case fixture on every change to the tool. Law
  `tests/storage-backup-is-encrypted-and-rides-the-nightly-backup.law.test.ts`.
- **Engine secret names (gap 4).** `scripts/dr/engine-secret-names.mjs`
  compares the secret names the engine code reads, a names-only presence probe
  of the engine host, and the GitHub Actions environment secret names. It
  refuses any host answer line that is not `<NAME> present|absent`, so a value
  cannot reach its output. Owner escrow steps (engine env, Storage backup key,
  Hetzner backups): `docs/dr/ENGINE-SECRETS-ESCROW.md`.
- **Old public files (security backlog X3 residual).**
  `scripts/ci/move-old-public-files-private.mjs` and the one-shot door
  `.github/workflows/move-old-public-files-private.yml` (plan / apply). Pinned:
  7 Messenger attachments in public `social-media/messages/*` (each named by
  exactly one `social_messages` row) and 6 bankroll receipts in public
  `user-media/<uid>/bankroll/*` (named by no row: `bankroll_receipts` is empty
  and no ledger, toke, dealer, tax, note or notification row holds their names).
  Per object: copy to `messenger_media/<conversation>/<file>` or
  `bankroll-private/<uid>/bankroll/<file>`, prove sha256 and a signed read,
  repoint the message to the authenticated address World Hub signs, then
  delete the public copy and prove its URL is gone. Idempotent; logs object
  ids only. `apply` refuses until World Hub #3913 is merged and both private
  buckets exist and are private (`bankroll-private` does not exist yet: Club
  Arena migration `20261211141644` from lane X3 creates it).

## Measured

- Engine host, names only (2026-12-11 09:20 CST, `ssh ca-engine`): 14 `NAME=`
  lines; present: `ALERT_WEBHOOK_SECRET`, `INTERNAL_API_KEY`,
  `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`; absent (optional):
  `ENGINE_PG_LISTEN_URL`, `FAULT_INJECTION_TOKEN`, `GITHUB_TOKEN`,
  `HORSE_*_TRUSTED_KEY_SHA256`, `PRIVATE_RECORD_GATEWAY_*`. GitHub Actions
  (repository scope empty; environments `ci-main`, `github-app-main`,
  `HorseCorrectiveQualification`, `money-trigger-recovery-trusted`) holds
  `SUPABASE_SERVICE_ROLE_KEY` and `INTERNAL_API_KEY` of those. Mac escrow file
  stamp: 2026-09-01T23:37:41Z.
- Storage listing SQL run read-only: 23 buckets with objects, about 9.0 GB.
- Real-object proof on the Mac (public `club-logos` + `uploads`, 8 objects):
  copy 1.8 s, second run 0 copied, no names or plaintext on the target, 8 of 8
  decrypted with the Mac key and matched live bytes and manifest sha256.
- Restore drill timings: `docs/audits/2026-12-10-restore-readiness.md`
  section 6 (not dispatched: inside the 10:00 cycle preparation window).

## Needs after merge

- Nothing to install (no migration). The first nightly copy runs after the
  next scheduled Backup Engine completion; or dispatch `storage-backup.yml`
  with `only_bucket=uploads` first, then empty.
- Owner: `docs/dr/ENGINE-SECRETS-ESCROW.md` steps 1-5 and the Hetzner
  backups section.
- After World Hub #3913 merges and migration `20261211141644` is installed:
  dispatch `move-old-public-files-private.yml` with `plan`, then `apply`; then
  delete the door and the script.
