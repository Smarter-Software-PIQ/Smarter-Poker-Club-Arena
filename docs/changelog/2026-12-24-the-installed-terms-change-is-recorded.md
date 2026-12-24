# The installed terms change is recorded (2026-12-24)

Players were locked out at the terms until 8:17 AM Chicago, when the database was changed directly to accept the December 24 revision. No file here carried that change, and the merged file for the same change, `20261224105002`, was still waiting to install.

- The change is recorded byte for byte as `20261224141724_terms_revision_dec24_is_accepted.sql`. Nothing is replayed.
- `20261224105002` never installed and its function is identical, so its first line now names the file that replaced it. The installer refuses a superseded file without stopping the queue, and the engine selector skips it (`superseded_versions` in `server/scripts/engine-release-installed-migrations.py`), so later migrations and the next engine build can go ahead. It stays in `supabase/migrations` for now because the merge window reads a moved file as an unseen body (#14295 changes that); it can be archived afterwards.

An alias row in `scripts/ci/applied-migration-aliases.json` was considered. The ledger checks read that file, but the installer (`scripts/ci/install-older-merged-first.mjs`) does not, so it would still have sent the file.
