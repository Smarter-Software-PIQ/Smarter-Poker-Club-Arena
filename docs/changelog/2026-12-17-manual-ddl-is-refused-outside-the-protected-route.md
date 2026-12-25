# Manual DDL Is Refused Outside The Protected Route

**What was wrong.** Production refused a hand session's schema change in only three places: inside the hourly break
window, inside the nightly release freeze, and on a live table or live schema. Anywhere else, a postgres session that
was not the protected applier could create, replace or drop tables, functions, views, triggers, policies and indexes
through the pooler, psql, the Supabase CLI, the dashboard or the management API's `execute_sql`. Between December 12 and
December 15 eighteen migrations reached production without a file in the repository. The release-freeze guard also
trusted `application_name` alone, so a session that named itself `apply-recorded-migration` passed it.

## Why It Broke

Every guard so far was written to stop one consequence (a PostgREST reload storm during the break, a schema missing from
the 04:00 Backup copy, a lock on a live table) rather than the cause they share: production accepted schema changes from
any session that logged in as `postgres`. The rule "a migration reaches production only from protected main" (CLAUDE.md
section 2, rule 11) lived in documents and in the applier, not in the database. PR #12613 began the fix in observe-only
mode and was never installed, so nothing recorded or refused the remaining routes.

## What Was Measured First

From `public.ca_ddl_events` (the DDL watchdog), the last 14 days of non-GRANT, non-temporary commands, all as `postgres`:
the protected applier 1,767; the management API migration endpoint (MCP `apply_migration`, always inside its own
`begin; -- apply sql from post body` envelope, and the documented install route of the World Hub, Trivia, Home Games and
Commander repositories that share this database) 1,174; pg_cron 902 (materialized view refreshes and the weekly
accounting rule drop); the direct pooler 17 (hand probes and hand fixes); management API `execute_sql` 3 (hand-built
concurrent indexes). No engine role, PostgREST role or Supabase platform role issued DDL as a governed session.

## The Fix

Migration `20261217153456_manual_ddl_is_refused_outside_the_protected_route.sql` adds three event triggers
(`ca_manual_ddl_refused` on `ddl_command_end`, `ca_manual_ddl_refused_drops` on `sql_drop`,
`ca_manual_ddl_refused_concurrent` on `ddl_command_start`). They judge the same sessions the break-window guard judges
(a non-superuser member of `postgres`, never pg_cron) and refuse every non-temporary DDL command unless it comes from:

1. the protected applier, proved by its claim (`fn_ca_migration_applier_claimed()`: bound to the backend and the
   transaction, committing only with its exact history row), which covers Apply Merged Migration and the daily window
   installer;
2. the applier's single `CREATE INDEX CONCURRENTLY` preamble or its own failed-build cleanup, decided before the build
   starts, because no transaction can carry a claim and a refusal after the build would leave the index behind;
3. the management API migration endpoint (its envelope, or its own `supabase_migrations` history table), the other
   repositories' install route; its `execute_sql` is refused;
4. the documented override, `SET LOCAL ca.break_window_migration_override = '<why>'`, honoured for one transaction,
   cleared when used and recorded in `public.ca_break_window_migration_overrides` as `manual DDL: <why>`.

Temporary objects, GRANT and REVOKE, `REFRESH MATERIALIZED VIEW`, Supabase's own roles, superusers, PostgREST, the engine
roles, pg_cron and every SELECT pass. A refusal raises, so the whole transaction rolls back and leaves nothing behind.
The message names the protected route, the window installer and the override.

## Hardening

- **Law:** `tests/manual-ddl-is-refused-outside-the-protected-route.law.test.ts` pins the three triggers, the governed
  test, the claim (never `application_name` alone for anything but a concurrent index statement), the envelope, the
  one-shot recorded override, the never-refused classes and CLAUDE.md rule 12.
- **Native proof:** `scripts/ci/test-manual-ddl-is-refused-postgres.py`, run by `manual-ddl-guard-proof.yml` on
  PostgreSQL 16 and 17, executes 42 cases: a manual `CREATE TABLE` from a postgres session is refused with the route
  named and leaves nothing; function, alter, drop column, drop table, comment, dynamic DDL, `execute_sql`, the CLI, a
  forged applier identity and manual concurrent index builds are refused; the applier's real bound transaction and its
  concurrent preamble install; the envelope installs; the override works once and is recorded once; a switch value is
  refused; temporary objects (including a temporary view, whose `_RETURN` rule PostgreSQL does not flag as temporary),
  SELECTs, grants, refreshes, pg_cron, non-member roles and superusers pass.
- **Live proof in the install itself:** the migration ends with a probe that runs only when the installing session is
  governed (production). Inside a subtransaction it drops its own applier claim, sends a manual `CREATE TABLE`, requires
  the refusal that names the protected route, and lets the rollback restore the claim and leave nothing. If production
  ever admitted that statement the install would fail and nothing would commit. The native proof sends the same block
  inside the applier's real claimed transaction.
- **Policy text:** CLAUDE.md section 2 rule 12 states what is enforced.
- **Superseded:** PR #12613 (observe only) is closed in favour of this change.
