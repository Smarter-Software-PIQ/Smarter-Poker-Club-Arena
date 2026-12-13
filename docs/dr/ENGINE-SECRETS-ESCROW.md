# Escrow the recovery secrets in the password manager (owner steps)

Gap 4 of `docs/audits/2026-12-10-restore-readiness.md`: the engine's runtime
secrets (`/opt/club-arena/server/.env` on engine-01, `ccx33` server `180334729`) have ONE offline copy, an
encrypted file on the Mac (`~/Documents/club-arena/.dr-backups/engine.env.enc`,
stamped 2026-09-01T23:37:41Z, read 2026-12-11), and the Storage backup's
private key (2026-12-11) lives only on the Mac too. If the Mac is lost, both go
with it. These steps put a second encrypted copy of each in the owner's
password manager. Agents do not do them: they handle secret values, and an
agent never reads, prints or moves a secret value.

## Which names there are (agents may run this; it prints names only)

```bash
node scripts/dr/engine-secret-names.mjs host-probe | ssh ca-engine bash -s > /tmp/engine-presence.txt
env -u GH_TOKEN -u GITHUB_TOKEN node scripts/dr/engine-secret-names.mjs report \
  --host-presence /tmp/engine-presence.txt --gh
```

The probe asks the host only "is NAME present" for names the engine code
reads, plus one count of `NAME=` lines; nothing from the file is printed.
`report` adds the GitHub Actions environment secret names (the API never
returns values). Exit 1 means a required secret is absent on the host.
Reading on 2026-12-11 (`docs/changelog/2026-12-11-storage-backup-and-restore-readiness.md`):
14 `NAME=` lines; `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`,
`INTERNAL_API_KEY` and `ALERT_WEBHOOK_SECRET` present. GitHub Actions holds
copies of `SUPABASE_SERVICE_ROLE_KEY` and `INTERNAL_API_KEY` only, and Actions
secrets are write-only: they are NOT a recovery copy.

## Steps (owner, on the Mac, about 10 minutes)

1. **Refresh the engine copy** (the 2026-09-01 file predates every rotation
   since). From the Mac, per `docs/dr/RESTORE-RUNBOOK.md` Scenario C:
   `DR_ENGINE_HOST=5.161.252.33 DR_ENGINE_SSH_KEY_FILE=<the DR key> DR_ENGINE_HOST_KEY='<pinned line>' bash scripts/dr/backup-engine-secrets.sh --authorized-offline-backup`.
   It writes `engine.env.enc` (AES-256, passphrase from the keychain item
   `dr-engine-env-pass`) and a new `.stamp`.
2. **Store the engine copy.** In the password manager create a Secure Note
   "Club Arena engine env (encrypted) <date>", attach
   `~/Documents/club-arena/.dr-backups/engine.env.enc` and its `.stamp`. Put
   the passphrase in a SEPARATE login item "Club Arena engine env passphrase":
   open Keychain Access, search `dr-engine-env-pass`, Show password, copy it in.
   Separate items mean one leaked attachment is not a leaked env.
3. **Store the Storage backup key.** In Terminal:
   ```bash
   export GNUPGHOME=~/.smarter-poker/storage-backup-gnupg
   gpg --armor --export-secret-keys 8A6CB83B1A0FC1A83CE5CA9F04429B6E08302347 > ~/Desktop/storage-backup-secret.asc
   ```
   (gpg asks for the passphrase: Keychain Access item `storage-backup-gpg-pass`.)
   The exported key stays encrypted with that passphrase. Attach
   `storage-backup-secret.asc` and
   `~/.smarter-poker/storage-backup-gnupg/openpgp-revocs.d/8A6CB83B1A0FC1A83CE5CA9F04429B6E08302347.rev`
   to a Secure Note "Club Arena Storage backup key", put the passphrase in a
   separate login item, then delete the Desktop file (`rm ~/Desktop/storage-backup-secret.asc`).
4. **Prove both copies open,** from the password manager's copies, in a
   scratch folder, printing counts only:
   ```bash
   read -rs P   # paste the engine env passphrase from the password manager
   P="$P" openssl enc -d -aes-256-cbc -pbkdf2 -in engine.env.enc -pass env:P | grep -cE '^[A-Z_]+='   # expect 14
   unset P
   G=$(mktemp -d); GNUPGHOME=$G gpg --import storage-backup-secret.asc && GNUPGHOME=$G gpg --list-secret-keys | grep -c sec   # expect 1
   rm -rf "$G"
   ```
5. **Record it:** add a line "escrowed <date>" under section 1 of the restore
   readiness doc (or tell an agent the date and it will).
6. **Repeat after every rotation** of an engine secret (step 1, 2, 4). The
   Storage key needs no repeat unless it is replaced.

## Hetzner provider backups (owner setting, gap 3)

No server has Hetzner backups (2026-12-05 right-size changelog). Each costs 20%
of that server's monthly price and keeps 7 daily images, rolled in a window
Hetzner picks. Recommended: engine-01 (`5.161.252.33`, Ashburn `ccx33` server
`180334729`) and the static origin (`5.161.121.210`, Ashburn `cpx11`, holds the
append-only asset pool, gap 5); optional: the Backup host (`49.13.232.218`,
Nuremberg `cx53` `club-arena-engine-standby-cx53`, now also holds the Storage
backup).

1. Hetzner Cloud Console -> the Smarter Poker project -> Servers.
2. Click the server -> **Backups** tab -> **Enable backups** -> confirm the
   price shown. Repeat per server.
3. Next day, the Backups tab lists the first image. To restore: the image's
   menu -> **Restore** (replaces the disk; the server reboots) or **Convert to
   snapshot** and create a new server from it (non-destructive, for a drill).
4. API equivalent: `POST https://api.hetzner.cloud/v1/servers/<id>/actions/enable_backup`
   with the project token.

A provider image of engine-01 includes `server/.env`, so it is a second secrets
copy as well; it does not replace steps 1 to 4, because it lives in the same
Hetzner account as the server it protects.
