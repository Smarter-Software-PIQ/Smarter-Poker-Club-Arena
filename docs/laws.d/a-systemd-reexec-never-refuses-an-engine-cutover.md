# tests/a-systemd-reexec-never-refuses-an-engine-cutover.law.test.ts

The engine host's apt-daily and apt-daily-upgrade timers run only at 02:05 and 02:15 Chicago, never randomized or caught up, so unattended-upgrades never runs inside an engine release window (after the 2026-12-10 07:00 CST cutover was refused with "foreign runtime ownership is unreadable" when unattended-upgrades re-executed systemd at 06:34:41).
