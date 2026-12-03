# A Manual DDL Is Observed Before It Is Refused

2026-12-03. Follow-up to incident 77e30480 (the 2026-12-02 probe that locked
the hand save; write-up in
`docs/changelog/2026-12-02-a-probe-locked-the-hand-save-and-three-events-froze.md`).

## Why Observe First

The probe came in as login role `postgres` through Supavisor, the direct
pooler. Since 20261119053515 and 20261202233707 the database refuses that
session's DDL on a live table or anywhere in `smarter_private`. Every other
manual DDL from a postgres session that is not the claimed migration applier
is still admitted.

Refusing all of it is the obvious next step, and today it would break other
work, because this database is shared. `public.ca_ddl_events` since
2026-11-19, all as `postgres`:

| Application                                                                               | DDL events |
| ----------------------------------------------------------------------------------------- | ---------- |
| apply-recorded-migration (the installer, claimed)                                         | 1,255      |
| pg_cron                                                                                   | 1,391      |
| mgmt-api (Supabase MCP and management API; World Hub trivia, training, academy, bankroll) | 709        |
| antigravity-sql-push:kuklfnapbkmacvwxktbh                                                 | 152        |
| Supavisor (direct pooler, the probe's route)                                              | 68         |

A refusal written from a guess about who runs DDL here would stop other
repositories' daily work. So the database first records each DDL a refuse
rule would refuse. The refuse rule is a later, separate change, written from
these rows.

## What Changed

Migration `20261203051615_a_manual_ddl_is_observed_before_it_is_refused.sql`:

- `public.ca_manual_ddl_would_refuse`: one row per observed DDL (role,
  application, pid, backend start, txid, command tag, object identities,
  schemas, first 300 characters of the statement, claimed, verdict
  `would_refuse` or `could_not_tell`). RLS on, no policy, service_role read
  only, indexed on `observed_at`.
- `smarter_private.fn_ca_manual_ddl_observe_end()` on `ddl_command_end`
  (event trigger `ca_manual_ddl_observed`) and
  `smarter_private.fn_ca_manual_ddl_observe_drop()` on `sql_drop`
  (`ca_manual_ddl_observed_drops`, DROP commands only, so ALTER TABLE ...
  DROP COLUMN is recorded once).
- `smarter_private.fn_ca_manual_ddl_would_refuse_summary(p_since interval
DEFAULT '24 hours')`: per application, schema and verdict, the count and
  first and last seen.

## The Order

First match wins; "nothing" means no row.

1. Not governed by `public.fn_ca_break_window_governs(session_user,
application_name)` (a superuser, Supabase's own roles, or not a member of
   postgres): nothing.
2. `application_name` is `pg_cron`: nothing.
3. GRANT or REVOKE: nothing.
4. Every object temporary: nothing.
5. The claimed migration applier: nothing.
6. The same pid recorded the same application, tag and first object in the
   last 60 s: nothing. This is the growth bound, inside the write; there is
   no cron and no sweep.
7. One row, `would_refuse`.

## It Never Refuses

Neither observer contains a RAISE. Each body sits inside one `EXCEPTION WHEN
OTHERS` handler that records `could_not_tell` and whose own insert is
swallowed as well. The observer writes only its own table, reads only the
catalog, and never touches or locks a live table. Event triggers fire in name
order: `ca_manual_ddl_observed` runs after the live-table backstop and the
break-window guard and before the release freeze and PostgREST's watcher; an
observer that never raises and writes nothing a guard reads cannot change any
of their outcomes. A transaction that a later guard refuses takes its row
with it, so the table records DDL that was applied.

## Proof

`scripts/ci/test-manual-ddl-is-observed-postgres.py`, run by
`manual-ddl-guard-proof.yml` on PostgreSQL 16 and 17, installs production's
own guards beside it (20261119053515, 20261202233707 and the break-window
guard, whose body md5 matches production) and proves 30 assertions:
recorded manual DDL succeeds; temporary objects, GRANT/REVOKE, pg_cron, a
superuser and the claimed applier are not recorded; induced internal errors
never abort the DDL; the 60 s bound; the summary and privileges; and every
existing refusal is byte-identical before and after the observer is
installed. Law: `tests/a-manual-ddl-is-observed-before-it-is-refused.law.test.ts`.

Nothing was applied to production by this change; it installs through the
normal merged-migration route.
