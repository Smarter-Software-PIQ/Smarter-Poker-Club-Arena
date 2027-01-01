# Supabase Storage backup and restore (2026-12-11)

Closes gap 1 of `docs/audits/2026-12-10-restore-readiness.md`: database
backups and PITR hold no Storage object bytes, so until this date the 31
buckets (13,8xx objects, about 9.0 GB read 2026-12-11) had no copy anywhere
but Supabase.

## What runs

| Piece                        | Where                                                                                                                                                                                           |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tool (backup and restore)    | `scripts/dr/storage_backup.py` (Python stdlib + `gpg`)                                                                                                                                          |
| Nightly copy                 | `.github/workflows/storage-backup.yml`, job `copy`                                                                                                                                              |
| Fixture proof (every change) | `.github/workflows/storage-backup-proof.yml` -> `scripts/dr/test_storage_backup.py`                                                                                                             |
| Law                          | `tests/storage-backup-is-encrypted-and-rides-the-nightly-backup.law.test.ts`                                                                                                                    |
| Encryption key (public)      | `scripts/dr/storage-backup-public-key.asc`, fingerprint `8A6C B83B 1A0F C1A8 3CE5 CA9F 0442 9B6E 0830 2347` (encryption subkey `2A396DC3C0548677`)                                              |
| Encryption key (private)     | The owner's Mac only: `GNUPGHOME=~/.smarter-poker/storage-backup-gnupg`, passphrase in the login keychain item `storage-backup-gpg-pass`. Escrow it: `docs/dr/ENGINE-SECRETS-ESCROW.md` step 3. |
| Target                       | Backup host `49.13.232.218` (`club-arena-engine-standby-cx53`, CX53 nbg1, 320 GB NVMe), `/var/lib/club-arena-storage-backup/current`                                                            |

**No new schedule.** The copy runs when a scheduled Backup Engine run of
`main` completes (that schedule already exists; GitHub delivers it late, often
in the Chicago afternoon), and by manual dispatch. A run within six hours of a
successful copy ends at its first step. **It never holds the Backup host**: no
certification lease, nothing in the standby copy's directory, host-side rsync at
idle I/O priority, and it refuses to bring the host under 40 GiB free (the
certification itself refuses under 12 GiB).

## How it works

1. One read-only SELECT lists `storage.objects` (id, bucket, name, eTag,
   size, type, updated_at) and `storage.buckets` (public flag, limits).
2. Each object's version is a hash of bucket, name, eTag, size and
   updated_at. The target's `index.json` (object UUID -> versions held; no
   bucket, no name) says what is already there; only new or changed versions
   are fetched (incremental). A replaced object keeps its old version too.
3. Each fetched object streams from the Storage API (service role) straight
   into `gpg --encrypt` to the public key. No plaintext byte touches a disk.
   Blobs land as `objects/<id[:2]>/<id>/<version>.gpg`, mode 600, dirs 700.
4. Batches of 512 MB are rsynced (`--ignore-existing`) and the index is
   updated after each batch, so a timed-out run resumes where it stopped.
5. A full encrypted manifest per run (`manifests/<UTC stamp>.json.gpg`) maps
   every object to bucket, name, type, size and, for objects copied in that
   run, plaintext sha256. `last-success` is written only when nothing failed.
6. Nothing is ever deleted from the target. A failed object turns the run red
   (read by `scripts/ci/check-main-is-green.mjs`) and is retried by the next
   run; an object deleted between listing and fetch is counted as vanished.

The host therefore holds ciphertext and object UUIDs only: a copy of its disk
reveals no file and no file name. Public and private buckets are treated the
same (everything encrypted).

## Restore

On the owner's Mac (the only place the private key lives), or any machine the
escrowed key has been imported into:

```bash
# 1. Pull the encrypted copy (or one bucket's worth is not separable: pull all; it is ciphertext)
rsync -a ca-backup:/var/lib/club-arena-storage-backup/current/ ~/restore/storage/
# 2. Credentials come from your shell, never an env file
export GNUPGHOME=~/.smarter-poker/storage-backup-gnupg
export SUPABASE_URL=https://kuklfnapbkmacvwxktbh.supabase.co
read -rs SUPABASE_SERVICE_ROLE_KEY; export SUPABASE_SERVICE_ROLE_KEY   # paste from the password manager
security find-generic-password -a smarter-poker -s storage-backup-gpg-pass -w > ~/restore/pass && chmod 600 ~/restore/pass
# 3. Dry run (writes nothing), then apply
python3 -B scripts/dr/storage_backup.py restore --source ~/restore/storage --passphrase-file ~/restore/pass \
  --bucket avatars --create-buckets
python3 -B scripts/dr/storage_backup.py restore --source ~/restore/storage --passphrase-file ~/restore/pass \
  --bucket avatars --create-buckets --apply
rm -f ~/restore/pass
```

Options: `--manifest <YYYYMMDDTHHMMSSZ>` restores the state as of that run (the
version each object had then), `--prefix <path/>` narrows within a bucket,
`--overwrite` replaces objects that exist (default: put back missing objects
only). Every object's bytes are checked against the manifest's sha256 and
size before upload; a mismatch is refused, never uploaded. Exit 1 if anything
was refused or a blob is missing.

## Proof (2026-12-11)

- Fixture: `python3 -B -m unittest discover -s scripts/dr -p test_storage_backup.py`
  10/10: first copy holds no plaintext and no names; a second run fetches
  nothing; a changed object is copied again and its old version kept; deleted
  objects and a deleted private bucket are restored byte for byte with type and
  privacy; restore as of an earlier manifest brings back earlier bytes; a
  swapped blob is refused; a 500 turns the run red and is retried next run; the
  disk floor refuses before anything is written.
- Real objects: see the changelog `docs/changelog/2026-12-11-storage-backup-and-restore-readiness.md`.

## Restore test (2026-12-28)

Run on the Mac against the real copy (34,325 objects, 184 GB): 238 objects from all 27 buckets plus the two
largest under 300 MB. All 238 were present, decrypted and had the listed size; 227 matched their sha256 and
none differed. The other 11 had no sha256 anywhere, all in `academy-voice`: 5,103 of its recordings were
copied by a run cut off on 2026-12-12 before fingerprints were kept in the index, and a restore refuses a
file without one. An object now counts as held only with its fingerprint, so the next run reads those again.

## Retention and cost

Every version is kept and nothing is pruned. Pruning is a deliberate act, never
a way to make room for a new bucket.

**Room (read 2026-12-28).** The host held steady at 257 to 247 GiB free from
December 13 to 26, losing about 1 GiB a day to everything on it. `academy-films`
added 170.5 GB on December 27 and 28 and took it to 90 GiB: 50 GiB above the
40 GiB floor.

- At the floor this copy refuses (red run) and new uploads have no second copy.
  Small buckets are copied first, so the bucket that grew is what waits.
- The database is not affected. Its backups are Supabase's own (PITR) and are
  not on this host; the host holds only a structure copy for certification.
- Under 12 GiB the engine certification refuses (`backup_disk_low`), which stops
  engine updates. The floor keeps this copy from causing that.

**Room (read 2027-01-01).** 71 GiB free, 31 usable, unchanged since December 29.
`academy-films` is 178 GiB, all of it uploaded December 27 to 29. About 132 GiB
sits in 229 folders that no film list in the World Hub names: earlier renders of
the same lessons. They are kept here and in Storage; nothing was deleted.

**Who is told.** Every nightly run counts the days of room above the floor at the
pace files arrive now: under a month opens one GitHub issue labelled
`backup-space` as a warning, under a week makes it critical, and the first reading
with enough room closes it (`scripts/ci/backup-space-alarm.mjs`). The pace is never
taken as less than 1 GiB a day. An upload in progress is seen the same night; one
that finished is not counted for ever; uploads that come back, such as one a week,
are counted on the quiet days between them too.

**Before a bulk upload** (films, archives), compare its size with the room in the
latest Storage Backup run, and upload the final render only. Every version ever
uploaded is copied here and kept.

**When it fires.** More space is the answer: a larger disk or a Hetzner Storage
Box, which would also give a second failure domain. The Backup host has no
provider backup (see the restore readiness doc for the owner steps).
