# Emergency money freeze and sign-out: native proof (2026-12-11)

`run.sh` builds a throwaway PostgreSQL cluster with `fixture.sql`,
production's own `fn_platform_frozen`, `fn_refuse_while_frozen`,
`fn_freeze_bypass_active`, `fn_caller_session_is_live` and
`fn_ca_player_session_live` (extracted from `supabase/bootstrap/pokeriq-20261203.sql`
and migration 20261208201517; each body's md5 is checked against the value read
from production on 2026-12-11), production's `zz_freeze_guard` trigger on a money
table, a SECURITY DEFINER money door, and a stand-in for the original-inventory
proof list that pins fn_platform_frozen's md5 (so the pin move is exercised). Every case runs before migration
20261211141935, after it, and after a second install, as PostgREST does
(connected as `authenticator`, `SET ROLE`, JWT claims).

    PG_BIN=/usr/lib/postgresql/16/bin bash tests/sql/emergency-money-freeze-2026-12-11/run.sh

It also rehearses docs/security/INCIDENT-RUNBOOK.md step B: `DELETE FROM
auth.sessions` cascades refresh tokens and MFA claims, and the same unexpired
token is then refused by both liveness checks.

Exit 0 only when every after/again case passes and each case marked
fails-before did fail before the migration. Measured 2026-12-11: 63 passed,
0 failed; 18 of 18 fails-before cases failed before.

Limits: stubs stand in for the alert sink, the release boundary and the weekly
payout capability; no rows of scale. The service role passing the guard is
asserted as production's documented behaviour, not changed.
