# Atomic functions of 2026-12-10: native proof

`run.sh` builds a throwaway PostgreSQL cluster, brings it to production's state
for the objects involved (the 2026-12-08 fixtures and migrations 20261208170409
and 20261208170417, which install `fn_ca_can_read_tournament_roster`;
production's own definitions of `fn_nit_check`, the five mystery bounty readers
and `fn_ca_fund_club` from `supabase/bootstrap/pokeriq-20261203.sql`, whose
md5 equals production's on 2026-12-10; and `fixture.sql`), then runs every case
before the six migrations, after them in merge order, and after a second
install. Cases run as PostgREST does: connected as `authenticator`, `SET ROLE`,
JWT claims, each statement rolled back.

    PG_BIN=/usr/lib/postgresql/16/bin bash tests/sql/atomic-functions-2026-12-10/run.sh

Four races run with two real sessions (A holds its transaction open while B
starts). Before the fix each runs what the code does today: the Commander
routes' whole-value desk write and read-compare-write payout check, and the old
`fn_ca_fund_club`. After it, the new functions. The promo race has no
single-call "before" (the route spans several requests), so its before row only
shows that the function did not exist.

It exits 0 only when every case passes after the fix and `verify.sql` reads
true on every row. A case named RESTRICTED or RACE is one the fix refuses or
serialises; the report shows it failing before the fix. The two anchored edits
(20261210071250, 20261210073440) refuse a second install because their pinned
preimage has moved; `run.sh` checks for that refusal.

Limits: no rows of scale, so nothing about cost. The NIT policy and sample
helpers, the ledger declaration and the treasury journal trigger are stubs; the
production commit-time trigger `zz_ca_issuance_leg_is_registered` is not
installed here, so the "before" funding race shows the missing lock rather than
what production's commit check would add. `verify.sql` is the catalog readback
for `scripts/dev/rehearse-migration.sh`.
