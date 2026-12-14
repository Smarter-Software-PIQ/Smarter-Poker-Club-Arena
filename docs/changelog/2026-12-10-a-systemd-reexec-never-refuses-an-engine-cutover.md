# A Systemd Re-Exec Never Refuses An Engine Cutover (2026-12-10)

## Why It Broke

The 07:00 CST cycle selected c7967faa4c4a (certified, prequalified, rollback rehearsed against the serving a12559230a06), and the host transaction refused it at admission: `foreign runtime ownership is unreadable`. Ubuntu's apt-daily-upgrade timer runs at 06:00 with up to 60 minutes of random delay. On December 10 it started at 06:34:36, unattended-upgrades upgraded libc and the kernel, and at 06:34:41 it re-executed systemd. At 06:34:42 `refuse_foreign_floor_owner` read the unit states of the nine retained release requests; systemctl answered nothing during the re-exec, and in the "any" mode an empty state is unknown. Nothing was mutated and production kept serving.

## What Changed

- Engine host (applied 07:18 CST, also on the Backup host): drop-ins pin apt-daily to 02:05 and apt-daily-upgrade to 02:15 Chicago, `RandomizedDelaySec=0`, `Persistent=false`.
- `install-engine-supervisor.sh` installs the same drop-ins, byte for byte, writing them only when they differ, so a rebuilt host keeps them and no release ever rewrites a timer calendar.
- The release transaction is unchanged: it is pinned by hash across the recovery readers, and with no package work inside a window it never meets a re-exec. (Later the same day the transaction gained a bounded re-read of an empty unit state: see `2026-12-10-an-empty-unit-state-is-re-read-before-a-cutover-is-refused.md`.)

## Prevention

Law: `tests/a-systemd-reexec-never-refuses-an-engine-cutover.law.test.ts`.
