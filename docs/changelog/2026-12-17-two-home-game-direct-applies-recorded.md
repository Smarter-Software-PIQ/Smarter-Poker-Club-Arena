# Two Home Games Direct Applies Are Recorded

Two Home Games changes were applied to production through the Supabase MCP on
2026-12-17 before any pull request:

- `20261217161320_home_game_group_timezone_source` (10:13 AM Chicago): one time
  zone default for Home Games groups, enforced by trigger and CHECK.
- `20261217171640_home_game_trust_safety_schema` (11:16 AM Chicago): the
  `hg_terms_acceptance`, `hg_trust_events` and `hg_reports` relations that
  PR #13567's trust and safety functions require.

Both are recorded byte-exact (md5 equal to `fn_ca_migration_text`) with manifest
rows, so `Installed and merged migrations agree` stays green after their 24 hour
grace and the applier answers ALREADY-APPLIED instead of replaying them.

The trust and safety apply left three foreign-key columns with no leading index
(`hg_reports.group_id`, `hg_reports.resolved_by`, `hg_trust_events.actor`). The
recording cannot gain a line, so
`20261217192517_index_the_home_game_foreign_keys_the_direct_apply_left_unind`
builds them CONCURRENTLY, the same route 20261217154244 took for Commander. The
foreign-key law now accepts the index from any later migration, so each direct
apply's follow-up stays its own file.

## Follow-Up Fixes Found By CI

- **Home Group Time Zone Check No Longer Scans The Zone Directory:** the recorded trigger function `fn_validate_home_group_timezone()` checked zones against `pg_timezone_names`, which reads the whole OS zone directory (about 90 ms) on every insert or update. Migration `20261217200119` replaces it with the same refusals and messages, checked by one O(1) `pg_catalog.timezone()` call behind the IANA name shape filter. Proven on a local PostgreSQL 16: Chicago, UTC, Kyiv and Buenos Aires accepted; an unknown zone, an abbreviation, a POSIX offset and blank zones refused with `INVALID_TIMEZONE`.
- **Trust Events Log Gets Autovacuum Settings:** `hg_trust_events` was created without the high-churn autovacuum settings required of every new `*_events` relation; `20261217192517` now sets them.
- Both laws (`no-pg-timezone-names-in-row-validators`, Wave 21A autovacuum) accept a byte-exact recording only when a later migration carries the fix by name.
