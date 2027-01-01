# The Backup host says when it is running out of room (2026-12-28)

**What was wrong.** 170 GB of `academy-films` took the Backup host from 247 to 90 GiB free in two days. The copy stops at 40, so 50 GiB is left, and nothing told anybody.

**Why.** Both limits only refuse: the file copy at 40 GiB free, the engine certification at 12. engine-01's monitoring has no view of that host's disk.

**The repair.** The nightly copy, which already reads the free space, compares the room left with what uploads added, and keeps one GitHub issue labelled `backup-space` open while it is short: a warning below the last 30 days' growth, critical below the last 7. It reads the room even when the copy failed, and a reading it cannot take turns the run red. It frees nothing and deletes nothing.

**Not affected.** Database backups. They are Supabase's own and are not on this host.

**What stops it coming back.** `scripts/dr/test_storage_backup.py` (December 26 and 28 as read) and the storage backup law.

## Also: a test fixture that failed one time in 15,000

The diamond games fixture let four clubs take the random default club number, and two collided on pull request 13651 (issue 13660). It now names its numbers. Players were never exposed: `fn_create_club_atomic` looks for a free number. Pinned by `tests/unit/diamondFixtureNamesItsClubNumbers.test.ts`.
