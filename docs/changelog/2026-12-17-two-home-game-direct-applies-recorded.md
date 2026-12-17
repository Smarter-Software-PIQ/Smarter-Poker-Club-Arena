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
