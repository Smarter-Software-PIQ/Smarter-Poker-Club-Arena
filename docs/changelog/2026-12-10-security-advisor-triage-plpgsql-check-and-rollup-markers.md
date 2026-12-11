# 2026-12-10: Security Advisor Triage, plpgsql_check Leaves The API Schema

Lane: security advisor triage of the shared Supabase project, branch
`claude/security-db-advisors-2026-12-10`. Every finding was read from
production's catalog with SELECT-only queries on 2026-12-10 (no DDL, no user
rows). Nothing was applied by hand: the migration reaches production only by
merging to protected main.

## Advisor Findings

`get_advisors(security)` returned 3 ERROR, 1,224 WARN and 1,236 INFO lints.

| Advisor finding | Real? | Action |
| --- | --- | --- |
| ERROR security_definer_view `ca_closed_player_labels` | Real, already fixed | Closed by queued window file `20261210053038` (not yet in schema_migrations; installs at the next 04:00 window) |
| ERROR security_definer_view `tournament_players_public` | No | Filters by caller (`user_id = auth.uid()` or `fn_ca_can_read_tournament_roster`); decided 2026-12-10 |
| ERROR security_definer_view `hand_history_for_viewer` | No | No anon grant; rows filtered to hands the caller was dealt into |
| WARN extension_in_public `plpgsql_check` | **Real** | Moved to `extensions` by `20261210223241` (below) |
| WARN extension_in_public `pg_trgm`, `vector` | No | Pure operators and types; no definer function, nothing private to read; moving `vector` would break 106 dependents |
| WARN function_search_path_mutable (12) | No | None is SECURITY DEFINER; only `fn_diamond_kind_bucket` is executable by a browser role and it runs as the caller; browser roles cannot CREATE in public |
| WARN anon_security_definer_function_executable (34) | No | All 34 are in `docs/security/anon-executable-definers.json` with a reason; the ones taking a caller id (`get_venue_public_detail`, `get_home_group_public_detail`, `fn_home_is_group_staff`) check it against `auth.uid()`; `fn_tournament_fee_names_its_player` is a trigger function and cannot be called as an RPC |
| WARN authenticated_security_definer_function_executable (1,175) | Sampled, none new | Re-queried the definers whose arguments name a user/player/account and whose body names no caller check: each delegates to a checked core (`ca_club_roster_access`, `fn_cashier_cashout_transition`, `fn_club_set_member_role`, `fn_promo_vault_can_manage`) or is a membership predicate used by policies |
| INFO rls_enabled_no_policy (1,236) | No | Deny-all by design |
| (not linted) `club_rake_rollup_complete` USING (true) for authenticated with browser SELECT | **Real, low** | Browser grants withdrawn by `20261210223241` |
| (not linted) `tournament_bounties`, `tournament_deal_votes`, `tournament_final_table_events` USING (true) | Real, already fixed | Same queued window file `20261210053038` |

## plpgsql_check

The extension sat in `public`, the schema the Data API serves, and its 24
functions carry EXECUTE for PUBLIC, anon and authenticated granted by
`supabase_admin`. Proved on production as `SET LOCAL ROLE anon`:
`plpgsql_profiler_function_tb('public.get_home_group_public_detail(...)')`
returned that function's source line by line. Any of the 5,718 plpgsql
bodies (smarter_private included) was readable with the public key, and
`plpgsql_check_profiler(true)` / `plpgsql_check_tracer(true)` set session-level
switches that outlive the request on a pooled API connection.

A REVOKE does not work: `postgres` holds EXECUTE without grant option
(`postgres=X/supabase_admin`), so its REVOKE revokes nothing (proved in the
native harness: `WARNING: no privileges could be revoked`). The extension is not
relocatable. The fix is Supabase's documented one: `DROP EXTENSION
plpgsql_check RESTRICT; CREATE EXTENSION plpgsql_check WITH SCHEMA extensions;`
in one transaction, refusing if the 24 members drifted from the md5 read on
production (`15f5b1a6d00d2ed90643b30ab20dcf70`, identical on PostgreSQL 16 +
plpgsql_check 2.7 locally). postgres may run it because plpgsql_check is in
`supautils.privileged_extensions`; the same DROP EXTENSION shape installed
from this repository for pg_net (`20261029181526`).

Callers: no browser, engine, World Hub or Commander source calls a plpgsql_*
function. The one database caller, `smarter_private.fn_ca_unresolved_function_calls`
(commit-time guard), looks the extension schema up and calls
`%I.plpgsql_check_function_tb`, as does `scripts/ci/plpgsql-check-changed.sh`;
the rehearsal copy, CI workflow and standby already install it in
`extensions`. The library stays preloaded and `plpgsql_check.mode = disabled`
per role is untouched.

## Verification

- `tests/sql/plpgsql-check-and-rollups-2026-12-10/run.sh` (PostgreSQL 16.16,
  plpgsql_check 2.7.2): 6 of 6 restricted cases open before, 7 of 7 pass after
  the first and a second install, the REVOKE premise holds, drifted members are
  refused with nothing changed, the guard's lookup reaches the checker in
  `extensions`, verify.sql reads true on all 5 lines.
- `tests/plpgsql-check-and-rake-rollup-markers-stay-off-the-api.law.test.ts`
  (6 cases), mutation-checked.

## Left

- `pg_trgm` and `vector` stay in public (no exposure; `vector` has 106 dependents).
- The five 2026-12-10 lane-E items (F5.8 Realtime topics, F5.10 bucket names,
  F2.6 token liveness, World Hub table-chat, broad product reads) are unchanged
  and owned elsewhere.
- `club_rake_rollup_complete_read` policy is left in place: with no grant it
  admits nobody, and dropping it would take ACCESS EXCLUSIVE on a table the
  rollup cron writes.
