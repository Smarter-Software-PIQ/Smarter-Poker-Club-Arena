# tests/a-standby-postgres-test-uses-a-short-socket-and-c-locale.law.test.ts

Every `server/standby/test_*.py` suite that starts `pg_ctl` uses a private Unix socket directory bounded to <= 100 bytes (so an external-SSD `TMPDIR` never exceeds macOS's 104-byte `AF_UNIX` `sun_path` limit), pins `LC_ALL=C` and `LANG=C` (so Homebrew PostgreSQL 17 starts even from a locale-less agent shell), never guesses an ephemeral port, and appends `pg.log` on startup failure.
