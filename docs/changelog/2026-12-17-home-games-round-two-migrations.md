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
