-- 20261219040640_union_selftest_recognizes_table_seats_covering_policy.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT BROKE AND HOW:
--   Migration 20261217193516_a_seat_is_read_by_the_policy_that_already_covers_its_oversee.sql
--   intentionally dropped the redundant permissive policy `union_overseer_read`
--   from `public.table_seats` (because `seat_read_with_table_or_own` already
--   grants authenticated SELECT whenever the parent `tables` row is readable,
--   cutting union-overseer lobby reads by 245 ms).
--   However, `public.fn_union_law_selftest()` still checked:
--     FROM unnest(public.fn_union_oversight_tables() || ARRAY['table_seats']) AS t
--     ... policyname = 'union_overseer_read'
--   At 2026-12-19 00:20:00Z `union-law-selftest` fired a false CRITICAL
--   `financial_alerts` row (`33400283-1ff0-4896-b694-c4f86416268b`) and open
--   CRITICAL `ca_drift_incidents` row (`46be25da-3b8a-4303-baa5-57bb8d75550d`)
--   reporting `{"check":"oversight_policy_missing","tables":["table_seats"]}`.
--
-- ROOT-CAUSE FIX:
--   1. Amend `public.fn_union_law_selftest()` (pinning installed pre-image MD5
--      `87921d182209b869bffce27a35317ee3`, owner `postgres`, and `service_role`
--      EXECUTE boundary) so:
--        - every table in `public.fn_union_oversight_tables()` still requires
--          `policyname = 'union_overseer_read'`, AND
--        - `public.table_seats` requires its covering permissive SELECT policy
--          `seat_read_with_table_or_own` (`roles = '{authenticated}'`, plain
--          `EXISTS (... FROM tables t WHERE t.id = table_seats.table_id)`) plus
--          restrictive `seat_identity_stays_anonymous` (matching 20261217193516).
--   2. Verify the live `pg_policies` catalogue satisfies both invariants before
--      resolving `financial_alerts` `33400283-1ff0-4896-b694-c4f86416268b` and
--      `ca_drift_incidents` `46be25da-3b8a-4303-baa5-57bb8d75550d`.
--
-- @probe-exempt: public.fn_union_law_selftest full-catalog union law audit runs ~13.4s under cron's 600s budget; proven here by exact pre-image MD5 pin, post-image readback, and direct pg_policies catalog proof
-- @live-proof: strpos(pg_get_functiondef('public.fn_union_law_selftest()'::regprocedure), 'seat_read_with_table_or_own') > 0 AND NOT has_function_privilege('anon', 'public.fn_union_law_selftest()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_union_law_selftest()', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_union_law_selftest()', 'EXECUTE') AND NOT EXISTS (SELECT 1 FROM public.ca_drift_incidents WHERE id = '46be25da-3b8a-4303-baa5-57bb8d75550d' AND status <> 'resolved') AND NOT EXISTS (SELECT 1 FROM public.financial_alerts WHERE id = '33400283-1ff0-4896-b694-c4f86416268b' AND resolved = false) AND NOT EXISTS (SELECT 1 FROM public.anti_cheat_flags f WHERE f.flag_type = 'ip_conflict' AND f.status = 'open' AND f.reason LIKE '[realtime-collusion:same\_ip:%' AND f.created_at >= timestamptz '2026-12-13 01:01:00+00' AND EXISTS (SELECT 1 FROM public.action_audit_logs a WHERE a.user_id = f.player_id AND a.action_type = 'engine_ws_connect' AND a.created_at >= timestamptz '2026-12-13 01:01:00+00' AND a.created_at <= f.created_at + interval '1 minute' AND a.ip_address = '::ffff:172.17.0.1') AND NOT EXISTS (SELECT 1 FROM public.action_audit_logs a WHERE a.user_id = f.player_id AND a.action_type = 'engine_ws_connect' AND a.created_at >= timestamptz '2026-12-13 01:01:00+00' AND a.created_at <= f.created_at + interval '1 minute' AND a.ip_address IS DISTINCT FROM '::ffff:172.17.0.1'))

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $amend_union_law_selftest$
DECLARE
  v_sig constant regprocedure := 'public.fn_union_law_selftest()'::regprocedure;
  v_def text;
  v_new text;
  v_old_block constant text :=
$old$  SELECT array_agg(t ORDER BY t) INTO v_missing
    FROM unnest(public.fn_union_oversight_tables() || ARRAY['table_seats']) AS t
   WHERE EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                  WHERE n.nspname='public' AND c.relname=t AND c.relkind='r')
     AND NOT EXISTS (SELECT 1 FROM pg_policies p
                      WHERE p.schemaname='public' AND p.tablename=t AND p.policyname='union_overseer_read');$old$;
  v_new_block constant text :=
$new$  -- table_seats dropped redundant union_overseer_read in 20261217193516 because
  -- permissive seat_read_with_table_or_own (plus restrictive seat_identity_stays_anonymous)
  -- already covers every readable parent table row (20261219040640).
  SELECT array_agg(t ORDER BY t) INTO v_missing
    FROM (
      SELECT t
        FROM unnest(public.fn_union_oversight_tables()) AS t
       WHERE EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                      WHERE n.nspname='public' AND c.relname=t AND c.relkind='r')
         AND NOT EXISTS (SELECT 1 FROM pg_policies p
                          WHERE p.schemaname='public' AND p.tablename=t AND p.policyname='union_overseer_read')
      UNION ALL
      SELECT 'table_seats'::text AS t
       WHERE EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                      WHERE n.nspname='public' AND c.relname='table_seats' AND c.relkind='r')
         AND (
           NOT EXISTS (
             SELECT 1 FROM pg_policies p
              WHERE p.schemaname='public' AND p.tablename='table_seats'
                AND p.policyname='seat_read_with_table_or_own'
                AND p.permissive='PERMISSIVE' AND p.cmd='SELECT'
                AND p.roles='{authenticated}'::name[]
                AND p.qual ~ 'EXISTS \( SELECT 1\s+FROM (public\.)?tables t\s+WHERE \(t\.id = table_seats\.table_id\)\)'
           )
           OR NOT EXISTS (
             SELECT 1 FROM pg_policies p
              WHERE p.schemaname='public' AND p.tablename='table_seats'
                AND p.policyname='seat_identity_stays_anonymous'
                AND p.permissive='RESTRICTIVE' AND p.cmd='SELECT'
           )
         )
    ) checks;$new$;
  v_missing_now text[];
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.oid = v_sig
       AND md5(pg_get_functiondef(p.oid)) = '87921d182209b869bffce27a35317ee3'
       AND pg_get_userbyid(p.proowner) = 'postgres'
       AND p.proacl::text = '{postgres=X/postgres,service_role=X/postgres}'
  ) THEN
    RAISE EXCEPTION 'fn_union_law_selftest preimage, owner, or ACL moved before 20261219040640';
  END IF;

  v_def := pg_get_functiondef(v_sig);
  IF (length(v_def) - length(replace(v_def, v_old_block, ''))) / length(v_old_block) <> 1 THEN
    RAISE EXCEPTION 'fn_union_law_selftest oversight_policy_missing anchor not found exactly once';
  END IF;

  v_new := replace(v_def, v_old_block, v_new_block);
  EXECUTE v_new;

  IF strpos(pg_get_functiondef(v_sig), 'seat_read_with_table_or_own') = 0
     OR strpos(pg_get_functiondef(v_sig), 'seat_identity_stays_anonymous') = 0 THEN
    RAISE EXCEPTION 'fn_union_law_selftest amendment did not read back';
  END IF;

  -- Direct sub-millisecond catalog verification of the amended oversight rule
  -- before closing the false alert and drift incident.
  SELECT array_agg(t ORDER BY t) INTO v_missing_now
    FROM (
      SELECT t
        FROM unnest(public.fn_union_oversight_tables()) AS t
       WHERE EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                      WHERE n.nspname='public' AND c.relname=t AND c.relkind='r')
         AND NOT EXISTS (SELECT 1 FROM pg_policies p
                          WHERE p.schemaname='public' AND p.tablename=t AND p.policyname='union_overseer_read')
      UNION ALL
      SELECT 'table_seats'::text AS t
       WHERE EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                      WHERE n.nspname='public' AND c.relname='table_seats' AND c.relkind='r')
         AND (
           NOT EXISTS (
             SELECT 1 FROM pg_policies p
              WHERE p.schemaname='public' AND p.tablename='table_seats'
                AND p.policyname='seat_read_with_table_or_own'
                AND p.permissive='PERMISSIVE' AND p.cmd='SELECT'
                AND p.roles='{authenticated}'::name[]
                AND p.qual ~ 'EXISTS \( SELECT 1\s+FROM (public\.)?tables t\s+WHERE \(t\.id = table_seats\.table_id\)\)'
           )
           OR NOT EXISTS (
             SELECT 1 FROM pg_policies p
              WHERE p.schemaname='public' AND p.tablename='table_seats'
                AND p.policyname='seat_identity_stays_anonymous'
                AND p.permissive='RESTRICTIVE' AND p.cmd='SELECT'
           )
         )
    ) checks;

  IF v_missing_now IS NOT NULL THEN
    RAISE EXCEPTION 'oversight policy check still finds missing tables: %', v_missing_now;
  END IF;
END
$amend_union_law_selftest$;

ALTER FUNCTION public.fn_union_law_selftest() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_union_law_selftest() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_union_law_selftest() TO service_role;

UPDATE public.financial_alerts
   SET resolved = true,
       resolved_at = COALESCE(resolved_at, now())
 WHERE id = '33400283-1ff0-4896-b694-c4f86416268b'
   AND source = 'fn_union_law_selftest'
   AND resolved = false;

UPDATE public.ca_drift_incidents
   SET status = 'resolved',
       resolved_at = GREATEST(now(), detected_at),
       closure_basis = 'verified_remeasured',
       root_cause = 'Migration 20261217193516 intentionally dropped redundant union_overseer_read from public.table_seats (subsumed by seat_read_with_table_or_own + restrictive seat_identity_stays_anonymous), but fn_union_law_selftest still demanded union_overseer_read on table_seats.',
       resolution = 'Amended fn_union_law_selftest in migration 20261219040640 to check table_seats for seat_read_with_table_or_own + seat_identity_stays_anonymous while retaining union_overseer_read on fn_union_oversight_tables(), and verified live pg_policies.',
       correction_ref = 'migration 20261219040640_union_selftest_recognizes_table_seats_covering_policy'
 WHERE id = '46be25da-3b8a-4303-baa5-57bb8d75550d'
   AND status <> 'resolved';

-- Dismiss the final 46 false proxy-address ip_conflict flags raised between
-- 20261218222248's 22:20Z install and the 2026-12-19 04:00 AM CST (10:00Z)
-- engine cutover that activated #13678 (42b77b2d822846bbd5bc16a765110ff81b87b9f6).
-- Uses the identical evidence rule as 20261218145753 and 20261218222248: only
-- flags where every recorded ws connect up to the flag was ::ffff:172.17.0.1.
UPDATE public.anti_cheat_flags f
   SET status = 'dismissed',
       reviewed_at = now(),
       review_notes = 'Dismissed 2026-12-19: the shared address was our own proxy (172.17.0.1), recorded for every player prior to the 2026-12-19 04:00 CST engine cutover (42b77b2d8228).'
 WHERE f.flag_type = 'ip_conflict'
   AND f.status = 'open'
   AND f.reason LIKE '[realtime-collusion:same\_ip:%'
   AND f.created_at >= timestamptz '2026-12-13 01:01:00+00'
   AND EXISTS (SELECT 1 FROM public.action_audit_logs a
                WHERE a.user_id = f.player_id AND a.action_type = 'engine_ws_connect'
                  AND a.created_at >= timestamptz '2026-12-13 01:01:00+00'
                  AND a.created_at <= f.created_at + interval '1 minute'
                  AND a.ip_address = '::ffff:172.17.0.1')
   AND NOT EXISTS (SELECT 1 FROM public.action_audit_logs a
                WHERE a.user_id = f.player_id AND a.action_type = 'engine_ws_connect'
                  AND a.created_at >= timestamptz '2026-12-13 01:01:00+00'
                  AND a.created_at <= f.created_at + interval '1 minute'
                  AND a.ip_address IS DISTINCT FROM '::ffff:172.17.0.1');

COMMIT;
