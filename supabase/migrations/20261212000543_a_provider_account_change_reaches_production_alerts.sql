-- 20261212000543_a_provider_account_change_reaches_production_alerts.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A PROVIDER ACCOUNT CHANGE REACHES PRODUCTION ALERTS (2026-12-11, security
-- swarm item 2, lane account-security).
--
-- WHY. Nothing watched the accounts that own this platform: a new GitHub
-- ruleset bypass, a new Vercel token, a new team member or role, a new
-- integration, a new database login role, all arrived silently. World Hub's
-- daily (and on-demand) job pages/api/internal/provider-account-watch.js reads
-- what the existing credentials can see, read-only, and hands one snapshot to
-- this function, which compares it with a baseline and raises Production
-- Alerts for what is new or changed.
--
-- WHAT THIS ADDS (all in smarter_private, service role only through the
-- functions below; RLS on, no browser grant):
--   provider_account_items    the baseline: one row per (provider, kind, key)
--     with a fingerprint of everything that matters about it (a ruleset's
--     rules and bypass actors, a member's role, a token's scopes...).
--   provider_account_cursors  per provider, the newest audit event already
--     judged, so an event is alerted once and history is never replayed.
--   provider_account_events_seen  event ids already judged (60 days).
--   provider_account_runs     every run: trigger, what each endpoint answered
--     (coverage), counts, the kinds baselined. Gaps (an endpoint the
--     credential cannot read) are recorded here, never guessed around.
--
--   public.fn_provider_account_observe(trigger, items, events, coverage)
--     For each (provider, kind) the run listed COMPLETELY: the first time,
--     every item becomes the baseline and nothing alerts (the first run must
--     not alert on everything); afterwards a new key, a changed fingerprint,
--     and (for kinds the caller marks alert_on_removal: rulesets, roles,
--     members) a missing key each raise one alert. A kind the run could not
--     list completely is not diffed at all, so a failed fetch never reads as
--     "everything was removed". Events: the first run for a provider sets the
--     cursor and alerts nothing; afterwards each new event the caller marked
--     sensitive alerts once. A kind the caller marks accumulate (apps and
--     devices seen acting, read from a time window) keeps every key it has
--     seen. Alerts: source 'provider-account-watch',
--     addressed to the Production Alerts fleet. A run first resolves (status
--     only) the alerts of earlier runs: by then the change is the baseline,
--     and investigation_status stays with the fleet.
--   public.fn_provider_account_database_roles()  the database's own login and
--     privilege surface (pg_roles + memberships) as watch items, for the
--     job to include as provider 'supabase', kind 'database-role'.
--   Both SECURITY DEFINER, search_path pinned, EXECUTE revoked from PUBLIC,
--   anon and authenticated, granted to service_role only. Probed below inside
--   always-undone subtransactions.
--
-- COST. Four new tables in smarter_private, no foreign key to any existing
-- relation, no lock on a hot table; one transaction; 2 s lock_timeout and a
-- 10 s statement budget. periodic-work: one daily call (Open Claw), bounded
-- to 2,000 items and 1,000 events per call.
--
-- Native proof: tests/sql/provider-account-watch-2026-12-11/run.sh.
-- Pinned by tests/a-provider-account-change-reaches-production-alerts.law.test.ts.
--
-- @live-proof: to_regclass('smarter_private.provider_account_items') IS NOT NULL AND to_regclass('smarter_private.provider_account_runs') IS NOT NULL AND has_function_privilege('service_role', 'public.fn_provider_account_observe(text,jsonb,jsonb,jsonb)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_provider_account_observe(text,jsonb,jsonb,jsonb)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_provider_account_database_roles()', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $pre$
BEGIN
  IF to_regnamespace('smarter_private') IS NULL THEN
    RAISE EXCEPTION 'PROVIDER_WATCH_PREREQUISITE: schema smarter_private is not installed' USING ERRCODE = '55000';
  END IF;
  IF to_regprocedure('public.fn_record_operational_alert(text,text,text,text,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'PROVIDER_WATCH_PREREQUISITE: public.fn_record_operational_alert (the Production Alerts inbox) is not installed'
      USING ERRCODE = '55000';
  END IF;
END
$pre$;

CREATE TABLE IF NOT EXISTS smarter_private.provider_account_items (
  provider     text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9-]{1,30}$'),
  kind         text NOT NULL CHECK (kind ~ '^[a-z][a-z0-9-]{1,60}$'),
  item_key     text NOT NULL CHECK (char_length(item_key) BETWEEN 1 AND 300),
  fingerprint  text NOT NULL CHECK (char_length(fingerprint) BETWEEN 1 AND 128),
  detail       jsonb NOT NULL DEFAULT '{}' CHECK (octet_length(detail::text) <= 16384),
  first_seen   timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_seen    timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (provider, kind, item_key)
);
CREATE TABLE IF NOT EXISTS smarter_private.provider_account_cursors (
  provider   text PRIMARY KEY,
  watermark  timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS smarter_private.provider_account_events_seen (
  provider  text NOT NULL,
  event_id  text NOT NULL CHECK (char_length(event_id) BETWEEN 1 AND 200),
  seen_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (provider, event_id)
);
CREATE TABLE IF NOT EXISTS smarter_private.provider_account_runs (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  trigger    text NOT NULL CHECK (trigger IN ('scheduled', 'on-demand', 'probe')),
  coverage   jsonb NOT NULL DEFAULT '{}',
  observed   integer NOT NULL DEFAULT 0,
  findings   integer NOT NULL DEFAULT 0,
  baselined  text[] NOT NULL DEFAULT '{}'
);
DO $rls$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['provider_account_items', 'provider_account_cursors', 'provider_account_events_seen', 'provider_account_runs'] LOOP
    EXECUTE format('ALTER TABLE smarter_private.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON smarter_private.%I FROM PUBLIC, anon, authenticated, service_role', t);
  END LOOP;
END
$rls$;

COMMENT ON TABLE smarter_private.provider_account_items IS
  'Provider account watch baseline (20261212000543): one row per watched item, with the fingerprint of what matters about it. Read and written only by fn_provider_account_observe.';
COMMENT ON TABLE smarter_private.provider_account_runs IS
  'Provider account watch runs (20261212000543), with what each provider endpoint answered (coverage gaps recorded, never guessed around).';

CREATE OR REPLACE FUNCTION public.fn_provider_account_observe(
  p_trigger text, p_items jsonb, p_events jsonb, p_coverage jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  c_task     constant text := '01a09b86-5ba8-7290-8657-1041f13dd3ca';
  v_run      bigint;
  v_complete text[] := ARRAY(SELECT jsonb_array_elements_text(coalesce(p_coverage->'complete', '[]')));
  v_removal  text[] := ARRAY(SELECT jsonb_array_elements_text(coalesce(p_coverage->'alert_on_removal', '[]')));
  v_keep     text[] := ARRAY(SELECT jsonb_array_elements_text(coalesce(p_coverage->'accumulate', '[]')));
  v_pair     text;
  v_provider text;
  v_kind     text;
  v_baselined text[] := '{}';
  v_findings integer := 0;
  v_resolved integer := 0;
  r          record;
  e          jsonb;
  v_inserted boolean;
  v_wm       timestamptz;
  v_newest   timestamptz;
  v_event_providers text[];
  v_decoy_fn regprocedure;
  v_decoy_sql text;
BEGIN
  IF p_trigger IS NULL OR p_trigger NOT IN ('scheduled', 'on-demand', 'probe') THEN
    RAISE EXCEPTION 'PROVIDER_WATCH_INVALID: trigger must be scheduled, on-demand or probe' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(coalesce(p_items, '[]')) <> 'array' OR jsonb_array_length(coalesce(p_items, '[]')) > 2000
     OR jsonb_typeof(coalesce(p_events, '[]')) <> 'array' OR jsonb_array_length(coalesce(p_events, '[]')) > 1000 THEN
    RAISE EXCEPTION 'PROVIDER_WATCH_INVALID: at most 2,000 items and 1,000 events, as arrays' USING ERRCODE = '22023';
  END IF;

  INSERT INTO smarter_private.provider_account_runs (trigger, coverage, observed)
  VALUES (p_trigger, coalesce(p_coverage, '{}'), jsonb_array_length(coalesce(p_items, '[]')))
  RETURNING id INTO v_run;

  -- Earlier runs' alerts: the change is now the baseline (status only).
  UPDATE public.operational_alert_events a
     SET status = 'resolved',
         payload = a.payload || jsonb_build_object('resolved_at', clock_timestamp(),
           'resolution', 'a later provider account watch run absorbed this change into the baseline')
   WHERE a.source = 'provider-account-watch' AND a.status = 'firing'
     AND coalesce((a.payload->>'run_id')::bigint, 0) < v_run;
  GET DIAGNOSTICS v_resolved = ROW_COUNT;

  -- Decoy alerts of quiet sources resolve on this daily call too (if installed).
  v_decoy_fn := to_regprocedure('public.fn_security_decoy_resolve_quiet()');
  IF v_decoy_fn IS NOT NULL THEN
    SELECT format('SELECT %I.%I()', n.nspname, p.proname)
      INTO v_decoy_sql
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE p.oid = v_decoy_fn;
    IF v_decoy_sql IS NOT NULL THEN
      EXECUTE v_decoy_sql;
    END IF;
  END IF;

  FOREACH v_pair IN ARRAY v_complete LOOP
    v_provider := split_part(v_pair, ':', 1);
    v_kind := split_part(v_pair, ':', 2);
    IF NOT EXISTS (SELECT 1 FROM smarter_private.provider_account_items WHERE provider = v_provider AND kind = v_kind) THEN
      -- First complete listing of this kind: it becomes the baseline, silently.
      INSERT INTO smarter_private.provider_account_items (provider, kind, item_key, fingerprint, detail)
      SELECT DISTINCT ON (left(i->>'key', 300))
             i->>'provider', i->>'kind', left(i->>'key', 300), left(i->>'fingerprint', 128),
             coalesce(i->'detail', '{}')
        FROM jsonb_array_elements(coalesce(p_items, '[]')) i
       WHERE (i->>'provider') = v_provider AND (i->>'kind') = v_kind
         AND (i->>'provider') || ':' || (i->>'kind') = ANY (v_complete)
         AND nullif(i->>'key', '') IS NOT NULL AND nullif(i->>'fingerprint', '') IS NOT NULL
      ON CONFLICT DO NOTHING;
      v_baselined := v_baselined || v_pair;
      CONTINUE;
    END IF;

    FOR r IN
      WITH incoming AS (
        SELECT i->>'provider' AS provider,
               i->>'kind' AS kind,
               left(i->>'key', 300) AS item_key,
               left(i->>'fingerprint', 128) AS fingerprint,
               coalesce(i->'detail', '{}') AS detail,
               coalesce(nullif(i->>'severity', ''), 'critical') AS severity,
               left(i->>'summary', 300) AS summary
          FROM jsonb_array_elements(coalesce(p_items, '[]')) i
         WHERE (i->>'provider') = v_provider AND (i->>'kind') = v_kind
           AND (i->>'provider') || ':' || (i->>'kind') = ANY (v_complete)
           AND nullif(i->>'key', '') IS NOT NULL AND nullif(i->>'fingerprint', '') IS NOT NULL
      )
      SELECT DISTINCT ON (n.item_key) n.*, b.fingerprint AS old_fingerprint, b.detail AS old_detail,
             CASE WHEN b.item_key IS NULL THEN 'new' WHEN b.fingerprint <> n.fingerprint THEN 'changed' END AS change
        FROM incoming n
        LEFT JOIN smarter_private.provider_account_items b
          ON b.provider = n.provider AND b.kind = n.kind AND b.item_key = n.item_key
    LOOP
      IF r.change IS NOT NULL THEN
        v_findings := v_findings + 1;
        BEGIN
          PERFORM public.fn_record_operational_alert(
            'provider-account-watch',
            left(v_provider || ':' || v_kind || ':' || r.item_key || ':' || r.change || ':' || r.fingerprint, 500),
            'ProviderAccountChange', 'firing', r.severity,
            jsonb_build_object(
              'summary', coalesce(r.summary, initcap(r.change) || ' ' || v_kind || ' on ' || v_provider || ': ' || r.item_key),
              'provider', v_provider, 'kind', v_kind, 'key', r.item_key, 'change', r.change,
              'detail', r.detail, 'previous', r.old_detail, 'run_id', v_run, 'target_task_id', c_task));
        EXCEPTION WHEN OTHERS THEN
          RAISE WARNING 'provider_account_alert_failed SQLSTATE=%', SQLSTATE;
        END;
      END IF;
      INSERT INTO smarter_private.provider_account_items AS b (provider, kind, item_key, fingerprint, detail)
      VALUES (r.provider, r.kind, r.item_key, r.fingerprint, r.detail)
      ON CONFLICT (provider, kind, item_key) DO UPDATE
         SET fingerprint = EXCLUDED.fingerprint, detail = EXCLUDED.detail, last_seen = clock_timestamp();
    END LOOP;

    -- An accumulating kind (an app or device seen acting) keeps what it has
    -- seen: absence from one window is not a removal, and its return is not new.
    CONTINUE WHEN v_pair = ANY (v_keep);

    FOR r IN
      SELECT b.* FROM smarter_private.provider_account_items b
       WHERE b.provider = v_provider AND b.kind = v_kind
         AND NOT EXISTS (
           SELECT 1
             FROM jsonb_array_elements(coalesce(p_items, '[]')) i
            WHERE (i->>'provider') = b.provider AND (i->>'kind') = b.kind
              AND (i->>'provider') || ':' || (i->>'kind') = ANY (v_complete)
              AND nullif(i->>'key', '') IS NOT NULL AND nullif(i->>'fingerprint', '') IS NOT NULL
              AND left(i->>'key', 300) = b.item_key
         )
    LOOP
      IF v_pair = ANY (v_removal) THEN
        v_findings := v_findings + 1;
        BEGIN
          PERFORM public.fn_record_operational_alert(
            'provider-account-watch',
            left(v_provider || ':' || v_kind || ':' || r.item_key || ':removed:' || r.fingerprint, 500),
            'ProviderAccountChange', 'firing', 'critical',
            jsonb_build_object(
              'summary', 'Removed ' || v_kind || ' on ' || v_provider || ': ' || r.item_key,
              'provider', v_provider, 'kind', v_kind, 'key', r.item_key, 'change', 'removed',
              'previous', r.detail, 'run_id', v_run, 'target_task_id', c_task));
        EXCEPTION WHEN OTHERS THEN
          RAISE WARNING 'provider_account_alert_failed SQLSTATE=%', SQLSTATE;
        END;
      END IF;
      DELETE FROM smarter_private.provider_account_items
       WHERE provider = r.provider AND kind = r.kind AND item_key = r.item_key;
    END LOOP;
  END LOOP;

  -- Events. Only providers whose event listing was complete this run.
  v_event_providers := ARRAY(SELECT jsonb_array_elements_text(coalesce(p_coverage->'events_complete', '[]')));
  FOREACH v_provider IN ARRAY v_event_providers LOOP
    SELECT watermark INTO v_wm FROM smarter_private.provider_account_cursors WHERE provider = v_provider;
    SELECT max((ev->>'at')::timestamptz) INTO v_newest
      FROM jsonb_array_elements(coalesce(p_events, '[]')) ev
     WHERE ev->>'provider' = v_provider AND pg_input_is_valid(ev->>'at', 'timestamp with time zone');
    IF v_wm IS NULL THEN
      INSERT INTO smarter_private.provider_account_cursors (provider, watermark)
      VALUES (v_provider, coalesce(v_newest, clock_timestamp()));
      v_baselined := v_baselined || (v_provider || ':events');
      CONTINUE;
    END IF;
    FOR e IN
      SELECT ev FROM jsonb_array_elements(coalesce(p_events, '[]')) ev
       WHERE ev->>'provider' = v_provider AND nullif(ev->>'id', '') IS NOT NULL
         AND pg_input_is_valid(ev->>'at', 'timestamp with time zone')
         AND (ev->>'at')::timestamptz > v_wm
    LOOP
      INSERT INTO smarter_private.provider_account_events_seen (provider, event_id)
      VALUES (v_provider, left(e->>'id', 200))
      ON CONFLICT DO NOTHING
      RETURNING true INTO v_inserted;
      IF coalesce(v_inserted, false) AND coalesce((e->>'sensitive')::boolean, false) THEN
        v_findings := v_findings + 1;
        BEGIN
          PERFORM public.fn_record_operational_alert(
            'provider-account-watch',
            left(v_provider || ':event:' || (e->>'id'), 500),
            'ProviderAccountEvent', 'firing', coalesce(nullif(e->>'severity', ''), 'critical'),
            jsonb_build_object(
              'summary', left(coalesce(e->>'summary', e->>'type'), 500),
              'provider', v_provider, 'kind', 'event', 'event_type', e->>'type', 'event_id', e->>'id',
              'at', e->>'at', 'detail', coalesce(e->'detail', '{}'), 'run_id', v_run, 'target_task_id', c_task));
        EXCEPTION WHEN OTHERS THEN
          RAISE WARNING 'provider_account_alert_failed SQLSTATE=%', SQLSTATE;
        END;
      END IF;
      v_inserted := NULL;
    END LOOP;
    IF v_newest IS NOT NULL AND v_newest > v_wm THEN
      UPDATE smarter_private.provider_account_cursors SET watermark = v_newest WHERE provider = v_provider;
    END IF;
  END LOOP;
  DELETE FROM smarter_private.provider_account_events_seen WHERE seen_at < clock_timestamp() - interval '60 days';

  UPDATE smarter_private.provider_account_runs SET findings = v_findings, baselined = v_baselined WHERE id = v_run;
  RETURN jsonb_build_object('run_id', v_run, 'findings', v_findings, 'baselined', to_jsonb(v_baselined),
                            'resolved_earlier', v_resolved);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_provider_account_observe(text, jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_provider_account_observe(text, jsonb, jsonb, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_provider_account_database_roles()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'provider', 'supabase', 'kind', 'database-role', 'key', x.rolname,
           'fingerprint', md5(x.detail::text), 'detail', x.detail,
           'severity', CASE WHEN (x.detail->>'superuser')::boolean OR (x.detail->>'bypassrls')::boolean THEN 'critical' ELSE 'warning' END)
         ORDER BY x.rolname), '[]'::jsonb)
    FROM (
      SELECT r.rolname,
             jsonb_build_object(
               'login', r.rolcanlogin, 'superuser', r.rolsuper, 'bypassrls', r.rolbypassrls,
               'createrole', r.rolcreaterole, 'createdb', r.rolcreatedb, 'replication', r.rolreplication,
               'member_of', coalesce((SELECT jsonb_agg(g.rolname ORDER BY g.rolname)
                                        FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid
                                       WHERE m.member = r.oid), '[]'::jsonb)) AS detail
        FROM pg_roles r
       WHERE r.rolname !~ '^pg_'
    ) x;
$function$;
REVOKE ALL ON FUNCTION public.fn_provider_account_database_roles() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_provider_account_database_roles() TO service_role;

-- ── Probes (always undone) ──────────────────────────────────────────────────
-- @probe-for: public.fn_provider_account_observe
DO $probe$
DECLARE
  cov jsonb := '{"complete": ["probe:thing"], "alert_on_removal": ["probe:thing"], "events_complete": ["probe"]}';
  r1 jsonb; r2 jsonb;
BEGIN
  r1 := public.fn_provider_account_observe('probe',
    '[{"provider":"probe","kind":"thing","key":"a","fingerprint":"1"}]',
    '[{"provider":"probe","id":"e1","type":"x","at":"2026-01-01T00:00:00Z","sensitive":true}]', cov);
  IF (r1->>'findings')::int <> 0 THEN
    RAISE EXCEPTION 'PROVIDER_WATCH_PROBE: the first run must only baseline, got %', r1;
  END IF;
  r2 := public.fn_provider_account_observe('probe',
    '[{"provider":"probe","kind":"thing","key":"a","fingerprint":"2"},{"provider":"probe","kind":"thing","key":"b","fingerprint":"1"}]',
    '[{"provider":"probe","id":"e2","type":"x","at":"2026-01-02T00:00:00Z","sensitive":true}]', cov);
  IF (r2->>'findings')::int <> 3 THEN
    RAISE EXCEPTION 'PROVIDER_WATCH_PROBE: a change, a new item and a new event must each alert, got %', r2;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_provider_account_database_roles
DO $probe$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.fn_provider_account_database_roles()) x
                  WHERE x->>'key' = 'service_role') THEN
    RAISE EXCEPTION 'PROVIDER_WATCH_PROBE: the role snapshot does not list service_role';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $done$ BEGIN RAISE NOTICE 'provider account watch: installed'; END $done$;

COMMIT;
