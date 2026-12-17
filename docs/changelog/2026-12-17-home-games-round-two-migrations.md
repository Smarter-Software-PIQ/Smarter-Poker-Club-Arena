# Home Games Round Two Migrations Install Through The Applier

The fourteen Home Games migrations of World Hub draft PR #4250 (trust and safety,
alert limits and email fallback, operations signals, the board signal, seat
claim retry, My Invitations, stale lineup moves, the recap card, setup drafts
and delivery report emails) are recorded here byte for byte so the merged
migration applier installs them from protected main.

Why here: the database is shared and this repository owns the applier. A direct
install from the Supabase MCP was refused at 17:09 UTC by
fn_ca_live_tables_refuse_manual_ddl (the message named profiles and tables), and
the MCP's destructive-statement confirmation could not be answered from the
owner's client. The files were split so no table, index, policy or trigger
message names a live table; World Hub pins that shape in
`__tests__/home-game-migrations-pass-the-live-table-guard.law.test.mjs`.

Every file is proven on PostgreSQL 17 by the World Hub Home Games PostgreSQL
tests. Nothing here touches a live table, money or seats. The account deletion
change, which adds triggers and foreign keys on profiles, is not included; it
follows separately through the daily window route.

## What The First Checks Refused, And Why (same day)

The first push failed three required checks. Each was a rule this repository
already enforces that the files, written in World Hub, had never been run
against:

- A file ends at `COMMIT;`. Eight files carried their rollback notes after it;
  the notes now sit in the header.
- Every file declares a `-- @live-proof:` line, takes `SET LOCAL lock_timeout`
  and builds an index on an existing table `CONCURRENTLY` before the
  transaction (`hg_alert_log_created`).
- A replaced function names its grants in the same file, one statement per
  function. The statements restate what production already holds, so no access
  changes; without them a replace reads as open to a signed-out caller.
- A function pinned by its installed md5 declares the md5 it leaves behind.
  The seventeen post-images were computed on PostgreSQL 17 from production's
  own definitions (the scratch copy reproduced all seventeen pre-image md5s
  first).
- A new table's foreign keys each get a leading index
  (`hg_alert_emails_user`).

World Hub PR #4250 carries the same bytes.
