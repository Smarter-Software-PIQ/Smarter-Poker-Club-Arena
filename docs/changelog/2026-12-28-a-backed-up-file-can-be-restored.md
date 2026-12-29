# A backed up file can be restored (2026-12-28)

A restore test decrypted 238 real files from the Backup host. Every one came back intact. It also found
5,103 Academy recordings the restore tool would have refused: they were copied by a run that was cut off
before their fingerprints were saved, and every run since skipped them as already held.

An object now counts as held only when its fingerprint is recorded. The next run reads 13,912 stored
versions again (9.1 GB, once) and records theirs. Details: `docs/dr/STORAGE-BACKUP.md`.

Pinned by `scripts/dr/test_storage_backup.py`.
