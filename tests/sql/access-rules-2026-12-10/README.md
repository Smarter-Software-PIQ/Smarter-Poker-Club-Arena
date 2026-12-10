# Access rules of 2026-12-10: native proof

`run.sh` builds a throwaway PostgreSQL cluster, loads production's own
definitions of the functions under test from
`supabase/bootstrap/pokeriq-20261203.sql`, brings the scratch database to
production's state for the objects involved (the 2026-12-08 fixtures in
`../access-rules-2026-12-08` and migrations 20261208170409 and 20261208170417),
adds `fixture.sql` (the tables, policies and grants the three migrations of
2026-12-10 touch, as read from production's catalog on 2026-12-09), and runs
every case twice: before the migrations and after them, installed in merge
order. Cases run as the browser roles do, connected as `authenticator` with
`SET ROLE` and JWT claims, so `session_user` is never `postgres`. The
migrations are then installed a second time and the cases run again.

    PG_BIN=/usr/lib/postgresql/16/bin bash tests/sql/access-rules-2026-12-10/run.sh

It exits 0 only when every case passes after the fix and `verify.sql` reads
true on every row. A case named RESTRICTED is a caller the fix refuses; the
report shows it failing before the fix.

It is not a hosted check. The CI gate for these rules is
`tests/the-access-rules-of-2026-12-10-stay-closed.law.test.ts`; `verify.sql` is
the catalog readback for `scripts/dev/rehearse-migration.sh`.

Limits: the scratch database has no rows of scale, so it says nothing about
cost. Twelve of the fifteen helper predicates are installed with
`check_function_bodies` off because the relations they read are not built
here; their grants are tested, their bodies are not called. Realtime is
modelled as the two questions it asks before a private join (a SELECT and an
INSERT on `realtime.messages` with `realtime.topic()` set); no Realtime server
runs.
