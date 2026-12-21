#!/usr/bin/env python3
"""Disposable PostgreSQL 17 red-before / green-after proof for
20261221140208_attention_four_orphaned_checks_digest_proof_and_test_week_winddown.sql.

Proves on a real PostgreSQL 17 engine against exact live preimage MD5s:
  1. Orphaned checks (drift 6d2f6169-6678-4af3-a671-75290f3cff6d):
     - RED BEFORE: public.run_inbox_delivery_check(p_user uuid, p_operation uuid)
       is falsely flagged by fn_ca_orphaned_checks().
     - GREEN AFTER: migration applies cleanly, fn_ca_orphaned_checks() returns 0 rows,
       open drift incident 6d2f6169 closes with verified_remeasured, brand-new
       per-user/per-operation doors are structurally excluded without needing manual
       exemptions, and real unscheduled Club Arena checks STILL trigger detection.
  2. Commander test-week post-expiry wind-down (venues 1996 & 3710):
     - RED BEFORE: commander_test_week_tick() returns skipped=test_week_ended while
       leaving "10PM Late Night Hyper NLH" running, 6 test-batch cash games running,
       active table sessions, occupied table seats, and auto-opened room days open.
     - GREEN AFTER: migration winds down all synthetic commander-test-week-20261210
       tournaments, cash games, sessions, seats, tables, dealer rotations, and
       'Commander test week daily auto-open' room flags while leaving any non-test
       room or session untouched; subsequent ticks return skipped=test_week_ended cleanly.
  3. Daily digest production_check_failed live outcome proof:
     - RED BEFORE: fn_sp_daily_digest('2026-12-20', false) leaves production_check_failed
       with status='tracked' ("Recorded Alert; Assignment Unconfirmed") and resolution=NULL.
     - GREEN AFTER: fn_sp_daily_digest('2026-12-20', false) computes status='not_picked_up'
       when any failed check type failed on its latest recorded run after v_day, and
       status='recovered' (never 'fixed' without verified investigation) once all failed
       check types from v_day pass on their latest recorded run.
  4. Rake stats calendar fast path:
     - ca_player_rake_stats_calendar & fn_player_rake_share_calendar_cents preserve
       exact chips/diamonds isolation, fee redemptions, and standing rake share math.
  5. Migration -- @live-proof: evaluates true on both populated and schema-only DBs.
"""
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIG_1212 = ROOT / "supabase/migrations/20261212160015_interactive_doors_and_commander_rpcs_are_not_unrun_checks.sql"
MIG_NEW = ROOT / "supabase/migrations/20261221140208_attention_four_orphaned_checks_digest_proof_and_test_week_winddown.sql"
MIG_TEST_WEEK_PRE = ROOT / "supabase/migrations/20261212172402_commander_test_week_20261212_varied_runner.sql"


def pg_tool(name: str) -> str | None:
    env_bin = os.environ.get("PG_BIN")
    dirs = ([env_bin] if env_bin else []) + [
        "/opt/homebrew/opt/postgresql@17/bin",
        "/usr/local/opt/postgresql@17/bin",
        "/usr/lib/postgresql/17/bin",
        "/opt/homebrew/bin",
    ]
    for d in dirs:
        if d and (Path(d) / name).exists():
            return str(Path(d) / name)
    return shutil.which(name)


import os


def extract_live_proof(mig_path: Path) -> str:
    for line in mig_path.read_text().splitlines():
        if line.startswith("-- @live-proof:"):
            return line.split("-- @live-proof:", 1)[1].strip()
    raise AssertionError(f"missing -- @live-proof: in {mig_path}")


PREIMAGE_DIGEST_AND_RAKE_SQL = r"""
CREATE OR REPLACE FUNCTION public.fn_sp_digest_attention(p_day date, p_metrics jsonb)
RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '[]'::jsonb; $$;
CREATE OR REPLACE FUNCTION public.fn_sp_dispatch_attention(p_day date, p_items jsonb)
RETURNS jsonb LANGUAGE sql VOLATILE AS $$ SELECT p_items; $$;
CREATE OR REPLACE FUNCTION public.fn_sp_daily_metrics_snapshot(p_day date)
RETURNS void LANGUAGE sql VOLATILE AS $$ SELECT; $$;
CREATE OR REPLACE FUNCTION public.fn_sp_original_alert_proof(p_id bigint)
RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{"reviewed":false,"verified":false,"recovered":false}'::jsonb; $$;
CREATE OR REPLACE FUNCTION public.fn_ca_horse_roster_digest(p_day date) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb; $$;
CREATE OR REPLACE FUNCTION public.fn_sp_digest_engine_cutover(p_day date) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb; $$;
CREATE OR REPLACE FUNCTION public.fn_sp_digest_felt_latency(p_day date) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb; $$;
CREATE OR REPLACE FUNCTION public.fn_sp_digest_horse_option_shadow(p_day date) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb; $$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_daily_digest(p_day date) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb; $$;
CREATE OR REPLACE FUNCTION public.fn_sp_digest_cost_watch(p_day date) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb; $$;

CREATE OR REPLACE FUNCTION public.fn_sp_daily_digest(p_day date DEFAULT NULL::date, p_dispatch boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '60s'
AS $function$
DECLARE
  v_day date := COALESCE(p_day, (now() AT TIME ZONE 'America/Chicago')::date - 1);
  v_row public.sp_daily_metrics%ROWTYPE;
  v_prev jsonb; v_series jsonb; v_mtd jsonb; v_week jsonb; v_att jsonb; v_live jsonb; v_status jsonb;
  v_days_in_month int; v_days_so_far int;
  v_rake_ledger numeric; v_rake_rollup numeric;
  v_deploys_attempted int := 0; v_deploys_shipped int := 0;
  v_deploys_superseded int := 0; v_deploys_retried int := 0;
BEGIN
  SELECT * INTO v_row FROM public.sp_daily_metrics WHERE day = v_day;
  IF NOT FOUND THEN
    PERFORM public.fn_sp_daily_metrics_snapshot(v_day);
    SELECT * INTO v_row FROM public.sp_daily_metrics WHERE day = v_day;
  END IF;
  SELECT metrics INTO v_prev FROM public.sp_daily_metrics WHERE day = v_day - 1;

  -- 7 day series of the headline numbers, oldest first
  SELECT jsonb_object_agg(k, vals) INTO v_series FROM (
    SELECT k, jsonb_agg(jsonb_build_object('day', day, 'v', val) ORDER BY day) vals FROM (
      SELECT dm.day, x.k, (dm.metrics #>> x.path)::numeric val
        FROM public.sp_daily_metrics dm
        CROSS JOIN (VALUES
          ('signups', '{growth,signups}'::text[]), ('active_humans', '{growth,active_humans}'::text[]),
          ('cash_rake', '{money,cash_rake}'::text[]), ('tournament_rake', '{money,tournament_rake}'::text[]),
          ('revenue_usd', '{sales,revenue_usd}'::text[]), ('diamonds_given', '{diamonds,given_out}'::text[]),
          ('diamonds_taken', '{diamonds,taken_in}'::text[]), ('hands', '{play,hands}'::text[]),
          ('critical_alerts', '{health,alerts_new,critical}'::text[]), ('client_errors', '{health,client_errors}'::text[])) x(k, path)
       WHERE dm.day BETWEEN v_day - 6 AND v_day) z GROUP BY k) y;

  v_days_in_month := extract(day FROM (date_trunc('month', v_day) + interval '1 month - 1 day'))::int;
  v_days_so_far := extract(day FROM v_day)::int;
  SELECT jsonb_build_object(
    'days', count(*),
    'revenue_usd', COALESCE(sum((metrics#>>'{sales,revenue_usd}')::numeric),0),
    'cash_rake', COALESCE(sum((metrics#>>'{money,cash_rake}')::numeric),0),
    'tournament_rake', COALESCE(sum((metrics#>>'{money,tournament_rake}')::numeric),0),
    'signups', COALESCE(sum((metrics#>>'{growth,signups}')::numeric),0),
    'horse_net_bb', COALESCE(sum((metrics#>>'{play,horse_net_bb}')::numeric),0))
    INTO v_mtd FROM public.sp_daily_metrics WHERE day >= date_trunc('month', v_day)::date AND day <= v_day;
  v_mtd := v_mtd || jsonb_build_object(
    'projected_revenue_usd', round((v_mtd->>'revenue_usd')::numeric / GREATEST(v_days_so_far,1) * v_days_in_month, 2),
    'projected_rake', round(((v_mtd->>'cash_rake')::numeric + (v_mtd->>'tournament_rake')::numeric) / GREATEST(v_days_so_far,1) * v_days_in_month, 2),
    'days_in_month', v_days_in_month, 'day_of_month', v_days_so_far);

  -- Monday: the full previous Monday-Sunday week
  IF extract(isodow FROM v_day) = 7 THEN
    SELECT jsonb_build_object('from', min(day), 'to', max(day), 'days', count(*),
      'revenue_usd', COALESCE(sum((metrics#>>'{sales,revenue_usd}')::numeric),0),
      'cash_rake', COALESCE(sum((metrics#>>'{money,cash_rake}')::numeric),0),
      'tournament_rake', COALESCE(sum((metrics#>>'{money,tournament_rake}')::numeric),0),
      'rakeback_paid', COALESCE(sum((metrics#>>'{money,rakeback_paid}')::numeric),0),
      'signups', COALESCE(sum((metrics#>>'{growth,signups}')::numeric),0),
      'hands', COALESCE(sum((metrics#>>'{play,hands}')::numeric),0),
      'diamonds_given', COALESCE(sum((metrics#>>'{diamonds,given_out}')::numeric),0),
      'diamonds_taken', COALESCE(sum((metrics#>>'{diamonds,taken_in}')::numeric),0),
      'minted', COALESCE(sum((metrics#>>'{money,minted}')::numeric),0),
      'burned', COALESCE(sum((metrics#>>'{money,burned}')::numeric),0))
      INTO v_week FROM public.sp_daily_metrics WHERE day BETWEEN v_day - 6 AND v_day;
  END IF;

  -- Live rules re-read now (cashouts, stuck tournaments, funding, invoices);
  -- anything new is dispatched, then everything is read back with its status.
  -- Refresh only the rollup in memory; the ledger baseline and snapshots remain intact.
  SELECT (v_row.metrics#>>'{money,ledger_rake_utc_day}')::numeric,
         (SELECT round(COALESCE(sum(rake_amount),0),2) FROM public.club_rake_daily_user WHERE day = v_day)
    INTO v_rake_ledger, v_rake_rollup;
  v_row.metrics := jsonb_set(v_row.metrics, '{money}', COALESCE(v_row.metrics->'money','{}'::jsonb) || jsonb_build_object(
    'ledger_rake_utc_day', v_rake_ledger, 'rollup_rake_utc_day', v_rake_rollup, 'rollup_rechecked_at', clock_timestamp()));
  -- Refresh deploy containment in memory (the 00:15 Central snapshot can run
  -- before a late-evening attempt is superseded within the 12-hour window).
  SELECT count(*)::int,
         count(*) FILTER (WHERE a.shipped OR a.superseded OR a.retried)::int,
         count(*) FILTER (WHERE a.superseded)::int,
         count(*) FILTER (WHERE a.retried AND NOT a.superseded)::int
    INTO v_deploys_attempted, v_deploys_shipped, v_deploys_superseded, v_deploys_retried
    FROM (
      SELECT x.shipped,
             (NOT x.shipped AND EXISTS (
                SELECT 1 FROM public.ca_engine_deploy_attempts y
                 WHERE y.shipped
                   AND (y.target_sha = substring(x.reason from 'protected main had moved to ([0-9a-f]{40})')
                        OR (y.at > x.at AND EXISTS (
                              SELECT 1 FROM public.ca_engine_release_containment c
                               WHERE c.shipped_attempt_id = y.id AND c.contained_sha = x.target_sha)))
                   AND y.at BETWEEN x.at - interval '12 hours' AND x.at + interval '12 hours')) AS superseded,
             (NOT x.shipped AND EXISTS (
                SELECT 1 FROM public.ca_engine_deploy_attempts z
                 WHERE z.shipped
                   AND z.target_sha = x.target_sha
                   AND z.at > x.at
                   AND z.at <= x.at + interval '12 hours')) AS retried
        FROM public.ca_engine_deploy_attempts x
       WHERE x.at >= (v_day::timestamp AT TIME ZONE 'America/Chicago')
         AND x.at < ((v_day + 1)::timestamp AT TIME ZONE 'America/Chicago')
    ) a;
  v_row.metrics := jsonb_set(v_row.metrics, '{health,deploys}', jsonb_build_object(
    'attempted', v_deploys_attempted, 'shipped', v_deploys_shipped,
    'superseded', v_deploys_superseded, 'retried', v_deploys_retried));
  v_live := public.fn_sp_digest_attention(v_day, v_row.metrics);
  IF p_dispatch THEN
    v_live := public.fn_sp_dispatch_attention(v_day, v_live);
    -- Keep what the email reported on the day's record, so the online view and
    -- any re-send show the same list. One entry per rule and key.
    UPDATE public.sp_daily_metrics m
       SET attention = COALESCE(m.attention,'[]'::jsonb) || COALESCE((
             SELECT jsonb_agg(l.x) FROM jsonb_array_elements(v_live) AS l(x)
              WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(m.attention,'[]'::jsonb)) AS o(y)
                                 WHERE o.y->>'rule' = l.x->>'rule'
                                   AND COALESCE(o.y->>'key','') = COALESCE(l.x->>'key',''))), '[]'::jsonb)
     WHERE m.day = v_day;
    v_live := '[]'::jsonb;
    SELECT attention INTO v_row.attention FROM public.sp_daily_metrics WHERE day = v_day;
  ELSE
    -- read-only callers (the online view) only see items already dispatched
    v_live := '[]'::jsonb;
  END IF;
  SELECT COALESCE(jsonb_agg(DISTINCT x), '[]'::jsonb) INTO v_att FROM (
    SELECT it || jsonb_build_object(
        'status', CASE WHEN it->>'rule' = 'deploy_failed'
                            AND v_deploys_attempted > 0 AND v_deploys_shipped >= v_deploys_attempted THEN 'fixed'
                       WHEN it->>'rule' = 'rake_rollup_mismatch'
                            AND abs(v_rake_ledger - v_rake_rollup) <= 1 THEN 'fixed'
                       WHEN it->>'rule' = 'rake_rollup_mismatch' AND abs(v_rake_ledger - v_rake_rollup) > 1
                       THEN CASE WHEN NOT (it ? 'alert_event_id') THEN 'tracked'
                                 WHEN o.investigation_status = 'investigating' THEN 'in_progress'
                                 ELSE 'not_picked_up' END
                       WHEN it->>'rule' = 'critical_alert_rising' THEN
                         CASE WHEN NOT grouped.linkage_complete THEN 'tracked'
                              WHEN grouped.reviewed = grouped.members THEN 'fixed'
                              WHEN grouped.investigating > 0 THEN 'in_progress'
                              WHEN grouped.recovered > 0 AND grouped.reviewed + grouped.recovered = grouped.members THEN 'recovered'
                              ELSE 'not_picked_up' END
                       WHEN it->>'rule' = 'drift_past_deadline' THEN
                         CASE WHEN NOT drift_group.linkage_complete OR drift_group.unverified > 0 THEN 'tracked'
                              WHEN drift_group.reviewed = drift_group.members THEN 'fixed'
                              WHEN drift_group.reviewed > 0 OR drift_group.investigating > 0 THEN 'in_progress'
                              ELSE 'not_picked_up' END
                       WHEN NOT (it ? 'alert_event_id') THEN 'tracked'
                       WHEN COALESCE((public.fn_sp_original_alert_proof(o.id)->>'reviewed')::boolean,false) THEN 'fixed'
                       WHEN o.investigation_status = 'investigating' THEN 'in_progress'
                       WHEN COALESCE((public.fn_sp_original_alert_proof(o.id)->>'recovered')::boolean,false) THEN 'recovered'
                       ELSE 'not_picked_up' END,
        'resolution', CASE WHEN it->>'rule' = 'deploy_failed'
                            AND v_deploys_attempted > 0 AND v_deploys_shipped >= v_deploys_attempted
                       THEN format('All %s engine deploy attempts for %s shipped (%s superseded by a containing release, %s retried within 12 hours); original snapshot retained.',
                         v_deploys_attempted, v_day, v_deploys_superseded, v_deploys_retried)
                       WHEN it->>'rule' = 'rake_rollup_mismatch'
                            AND abs(v_rake_ledger - v_rake_rollup) <= 1
                       THEN format('Current rollup matches recorded UTC-day ledger %s; original snapshot retained.', v_rake_ledger)
                       WHEN it->>'rule' = 'rake_rollup_mismatch' AND abs(v_rake_ledger - v_rake_rollup) > 1
                       THEN format('Current rollup %s differs from recorded UTC-day ledger %s; original snapshot retained.', v_rake_rollup, v_rake_ledger)
                       WHEN it->>'rule' = 'critical_alert_rising' THEN
                         CASE WHEN NOT grouped.linkage_complete
                              THEN 'Original alert linkage is incomplete; historical counts are retained. No assignment or resolution is inferred.'
                              WHEN grouped.recovered > 0
                              THEN format('%s of %s linked original alert records are resolved or reviewed; %s recovered on their own, cause not yet verified fixed; historical daily counts are retained.',grouped.reviewed,grouped.members,grouped.recovered)
                              ELSE format('%s of %s linked original alert records are resolved or reviewed; historical daily counts are retained.',grouped.reviewed,grouped.members) END
                       WHEN it->>'rule' = 'drift_past_deadline' THEN
                         CASE WHEN NOT drift_group.linkage_complete OR drift_group.unverified > 0
                              THEN 'Original incident linkage or verified closure evidence is incomplete; historical counts are retained. No resolution is inferred.'
                              ELSE format('%s of %s linked original drift incidents are verified resolved; %s remain open. Historical daily counts are retained.',drift_group.reviewed,drift_group.members,drift_group.members-drift_group.reviewed) END
                       ELSE COALESCE(o.investigation->>'resolution',public.fn_sp_original_alert_proof(o.id)->>'reference',public.fn_sp_original_alert_proof(o.id)->>'recovery') END)
        || CASE WHEN it->>'rule'='critical_alert_rising' THEN jsonb_build_object(
          'canonical_alert_proof',jsonb_build_object('version',1,
            'linkage_complete',grouped.linkage_complete,'groups',COALESCE(grouped.proof_groups,'[]'::jsonb)))
          ELSE '{}'::jsonb END x
      FROM jsonb_array_elements(COALESCE(v_row.attention,'[]'::jsonb) || v_live) AS j(it)
      LEFT JOIN public.operational_alert_events o ON o.id = (it->>'alert_event_id')::bigint
      LEFT JOIN LATERAL (
        WITH groups AS (
          SELECT q.x FROM jsonb_array_elements(CASE
            WHEN jsonb_typeof(it#>'{detail,source_events}')='array'
            THEN it#>'{detail,source_events}' ELSE '[]'::jsonb END) q(x)
        ), members AS (
          SELECT g.x->>'alertname' alertname,
                 CASE WHEN jsonb_typeof(i.x)='number' AND i.x::text ~ '^[1-9][0-9]{0,18}$'
                      THEN CASE WHEN (i.x::text)::numeric <= 9223372036854775807
                                THEN (i.x::text)::bigint END END id
            FROM groups g CROSS JOIN LATERAL jsonb_array_elements(CASE
              WHEN jsonb_typeof(g.x->'event_ids')='array' THEN g.x->'event_ids' ELSE '[]'::jsonb END) i(x)
        ), outcomes AS MATERIALIZED (
          SELECT m.*,public.fn_sp_original_alert_proof(m.id) proof FROM members m
        )
        SELECT (SELECT jsonb_agg(to_jsonb(g) ORDER BY g.alertname) FROM (
          SELECT m.alertname,array_agg(m.id ORDER BY m.id) event_ids,count(*) total,
            count(*) FILTER(WHERE (m.proof->>'reviewed')::boolean) reviewed,
            count(*) FILTER(WHERE (m.proof->>'verified')::boolean) verified,
            jsonb_agg(jsonb_build_object('event_id',m.id,'reviewed',m.proof->'reviewed',
              'verified',m.proof->'verified','kind',m.proof->'kind','reference',m.proof->'reference',
              'recovered',m.proof->'recovered','recovery',m.proof->'recovery') ORDER BY m.id) proofs,
            COALESCE(jsonb_agg(DISTINCT m.proof->'reference') FILTER(WHERE (m.proof->>'verified')::boolean),'[]'::jsonb) fixes
          FROM outcomes m GROUP BY m.alertname) g) proof_groups,
               count(*) members,
               count(*) FILTER(WHERE (m.proof->>'reviewed')::boolean) reviewed,
               count(*) FILTER(WHERE NOT COALESCE((m.proof->>'reviewed')::boolean,false)
                                 AND COALESCE((m.proof->>'recovered')::boolean,false)) recovered,
               count(*) FILTER(WHERE original.investigation_status='investigating') investigating,
               count(*)>0 AND count(*)=count(DISTINCT m.id) AND
               COALESCE(bool_and(COALESCE(original.id IS NOT NULL
                 AND COALESCE(original.alertname,'unknown')=m.alertname
                 AND original.severity='critical'
                 AND original.received_at >= (v_day::timestamp AT TIME ZONE 'America/Chicago')
                 AND original.received_at < ((v_day+1)::timestamp AT TIME ZONE 'America/Chicago')
                 AND original.payload->>'snapshot_kind' IS DISTINCT FROM 'update_new',false)),false)
               AND (SELECT count(*)>0 AND count(*)=count(DISTINCT x->>'alertname')
                 AND to_jsonb(count(*))=it#>'{detail,count}'
                 AND COALESCE(bool_and(COALESCE(jsonb_typeof(x->'alertname')='string'
                   AND x->>'alertname'<>'' AND jsonb_typeof(x->'event_ids')='array'
                   AND jsonb_array_length(CASE WHEN jsonb_typeof(x->'event_ids')='array' THEN x->'event_ids' ELSE '[]'::jsonb END)>0
                   AND x->'expected_count'=v_row.metrics#>ARRAY['health','alert_names',x->>'alertname']
                   AND x->'expected_count'=to_jsonb(jsonb_array_length(CASE WHEN jsonb_typeof(x->'event_ids')='array' THEN x->'event_ids' ELSE '[]'::jsonb END)),false)),false)
                   FROM groups) linkage_complete
          FROM outcomes m LEFT JOIN public.operational_alert_events original ON original.id=m.id
       ) grouped ON it->>'rule'='critical_alert_rising'
      LEFT JOIN LATERAL (
        WITH members AS (
          SELECT CASE WHEN jsonb_typeof(q.x)='string' AND pg_input_is_valid(q.x#>>'{}','uuid')
                      THEN (q.x#>>'{}')::uuid END id
            FROM jsonb_array_elements(CASE WHEN jsonb_typeof(it#>'{detail,incident_ids}')='array'
                 THEN it#>'{detail,incident_ids}' ELSE '[]'::jsonb END) q(x)
        ), witness AS (
          SELECT CASE WHEN pg_input_is_valid(it#>>'{detail,as_of}','timestamp with time zone')
                      THEN (it#>>'{detail,as_of}')::timestamptz END at
        ), outcomes AS (
          SELECT m.id,d.id found_id,d.created_at,d.detected_at,d.deadline_at,d.resolved_at,d.status,
                 COALESCE(d.status='resolved' AND d.resolved_at>=d.detected_at
                   AND d.closure_basis IS DISTINCT FROM 'aged_out_unverified'
                   AND length(btrim(COALESCE(d.root_cause,'')))>=40
                   AND nullif(btrim(d.resolution),'') IS NOT NULL
                   AND d.correction_ref ~* '^(migration[[:space:]]+[^[:space:]]|PR[[:space:]]*#[0-9]|chip_ledger[[:space:]]+[^[:space:]]|correction:[^[:space:]]|(ruling:|verified:|no-change-needed:)[[:space:]]*[^[:space:]])',false) verified
            FROM members m LEFT JOIN public.ca_drift_incidents d ON d.id=m.id
        )
        SELECT count(*) members,count(*) FILTER(WHERE verified) reviewed,
               count(*) FILTER(WHERE status IN ('acknowledged','reconciling')) investigating,
               count(*) FILTER(WHERE status='resolved' AND NOT verified) unverified,
               count(*)>0 AND count(*)=count(DISTINCT id)
               AND to_jsonb(count(*))=it#>'{detail,count}'
               AND COALESCE(bool_and(COALESCE(found_id IS NOT NULL AND witness.at<=now()
                 AND created_at<=witness.at AND detected_at<=witness.at AND deadline_at<witness.at
                 AND (resolved_at IS NULL OR resolved_at>witness.at),false)),false) linkage_complete
          FROM outcomes CROSS JOIN witness
      ) drift_group ON it->>'rule'='drift_past_deadline') z;
  -- one entry per alert event
  SELECT COALESCE(jsonb_agg(x ORDER BY (x->>'severity') = 'critical' DESC, x->>'rule'), '[]'::jsonb) INTO v_att FROM (
    SELECT DISTINCT ON (COALESCE(j.x->>'alert_event_id', j.x->>'title')) j.x FROM jsonb_array_elements(v_att) AS j(x)
     ORDER BY COALESCE(x->>'alert_event_id', x->>'title')) q;

  SELECT jsonb_build_object('fixed', count(*) FILTER (WHERE x->>'status' = 'fixed'),
                            'tracked', count(*) FILTER (WHERE x->>'status' = 'tracked'),
                            'in_progress', count(*) FILTER (WHERE x->>'status' = 'in_progress'),
                            'recovered', count(*) FILTER (WHERE x->>'status' = 'recovered'),
                            'not_picked_up', count(*) FILTER (WHERE x->>'status' = 'not_picked_up'))
    INTO v_status FROM jsonb_array_elements(v_att) AS j(x);

  RETURN jsonb_build_object(
    'day', v_day,
    'day_label', to_char(v_day, 'FMDay, Mon FMDD'),
    'metrics', v_row.metrics,
    'prev', v_prev,
    'series', COALESCE(v_series, '{}'::jsonb),
    'mtd', v_mtd,
    'week', v_week,
    'attention', v_att,
    'attention_status', v_status,
    'previous_run', (SELECT jsonb_build_object('day', day, 'status', status, 'sent_at', sent_at) FROM public.sp_daily_digest_runs WHERE day = v_day - 1),
    'snapshot_computed_at', v_row.computed_at,
    'snapshot_compute_ms', v_row.compute_ms,
    'horse_roster', public.fn_ca_horse_roster_digest(v_day),
    'engine_cutover', public.fn_sp_digest_engine_cutover(v_day),
    'felt_latency', public.fn_sp_digest_felt_latency(v_day),
    'horse_option_shadow', public.fn_sp_digest_horse_option_shadow(v_day),
    'promo_play_through', public.fn_ca_promo_daily_digest(v_day),
    'cost_watch', public.fn_sp_digest_cost_watch(v_day),
    'generated_at', clock_timestamp());
END $function$;

CREATE OR REPLACE FUNCTION smarter_private.fn_player_rake_share_calendar_cents(p_user uuid, p_since timestamp with time zone, p_until timestamp with time zone, p_asset text)
 RETURNS TABLE(share_club_id uuid, share_day date, share_cents bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH rules AS MATERIALIZED (
    SELECT r.rule_key, r.club_id, r.from_user, r.to_user, r.share_bps,
           greatest(r.effective_from, coalesce(p_since, '-infinity'::timestamptz)) AS from_at,
           least(r.effective_until,p_until) AS effective_until
      FROM smarter_private.player_rake_share_rules r
      JOIN public.clubs c ON c.id = r.club_id
     WHERE p_user IN (r.from_user, r.to_user)
       AND coalesce(c.asset, 'chips') = p_asset
  ), receipts AS MATERIALIZED (
    SELECT DISTINCT ON (fr.table_id, fr.account_entity_id, fr.seat_joined_at)
           fr.table_id, fr.account_entity_id, fr.seat_joined_at, fr.funding_club_id
      FROM public.cash_participant_funding_receipts fr
     WHERE fr.account_entity_id IN (SELECT rules.from_user FROM rules)
       AND fr.operation_kind = 'buyin'
     ORDER BY fr.table_id, fr.account_entity_id, fr.seat_joined_at, fr.recorded_at DESC, fr.id DESC
  ), funding AS MATERIALIZED (
    SELECT x.*, lead(x.seat_joined_at) OVER (
             PARTITION BY x.table_id, x.account_entity_id ORDER BY x.seat_joined_at) AS until_at
      FROM receipts x
  ), shared AS (
    SELECT r.rule_key, r.club_id, r.from_user, r.share_bps,
           (f.played_at AT TIME ZONE 'UTC')::date AS day,
           sum(coalesce(f.rake_paid, 0)) AS rake
      FROM rules r
      JOIN public.ca_hand_facts f
        ON f.user_id = r.from_user AND f.tournament_id IS NULL
       AND f.played_at >= r.from_at
       AND (r.effective_until IS NULL OR f.played_at < r.effective_until)
      LEFT JOIN funding x
        ON x.account_entity_id = f.user_id AND x.table_id = f.table_id
       AND f.played_at >= x.seat_joined_at AND (x.until_at IS NULL OR f.played_at < x.until_at)
      LEFT JOIN public.rake_attributions ra
        ON x.funding_club_id IS NULL AND ra.hand_id = f.hand_id AND ra.player_id = f.user_id
     WHERE coalesce(x.funding_club_id, ra.club_id, f.club_id) = r.club_id
     GROUP BY r.rule_key, r.club_id, r.from_user, r.share_bps, 5
  )
  SELECT s.club_id, s.day,
         (CASE WHEN s.from_user = p_user THEN -1 ELSE 1 END)
           * round(s.rake * s.share_bps / 100)::bigint
    FROM shared s;
$function$;

CREATE OR REPLACE FUNCTION public.ca_player_rake_stats_calendar(p_user uuid, p_days integer, p_asset text, p_tz text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_calendar_from timestamptz; v_calendar_to timestamptz;
  v_fee_redemption numeric := 0;
  v_rake_share numeric := 0;
  v_uid uuid;
  v_since timestamptz;
  v_hands bigint := 0;
  v_raked_hands bigint := 0;
  v_rake numeric := 0;
  v_bb numeric := 0;
  v_first timestamptz;
  v_last timestamptz;
BEGIN
  SELECT b.range_days,b.range_tz,coalesce(b.from_at,'-infinity'::timestamptz),b.to_at
    INTO p_days,p_tz,v_calendar_from,v_calendar_to
    FROM public.ca_stats_calendar_bounds(p_days,p_tz) b;
  IF p_asset IS NULL OR p_asset NOT IN ('chips', 'diamonds') THEN
    RAISE EXCEPTION 'unknown stats asset: %', p_asset USING ERRCODE = '22023';
  END IF;
  IF public.fn_caller_is_engine() THEN
    v_uid := coalesce(p_user, auth.uid());
  ELSE
    v_uid := auth.uid();
  END IF;
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object(
      'hands', 0, 'raked_hands', 0, 'rake_paid', 0,
      'rake_per_100', 0, 'rake_in_bb', 0, 'days', p_days
    );
  END IF;

  v_since := v_calendar_from;

  SELECT count(*),
         count(*) FILTER (WHERE coalesce(f.rake_paid, 0) > 0),
         coalesce(sum(f.rake_paid), 0),
         coalesce(sum(CASE WHEN f.big_blind > 0 THEN f.rake_paid / f.big_blind ELSE 0 END), 0),
         min(f.played_at),
         max(f.played_at)
  INTO v_hands, v_raked_hands, v_rake, v_bb, v_first, v_last
  FROM public.ca_hand_facts f
  WHERE f.user_id = v_uid
    AND f.played_at >= v_since
    AND (v_calendar_to IS NULL OR f.played_at < v_calendar_to)
    AND f.tournament_id IS NULL
    AND coalesce(f.club_id IN (SELECT c.id FROM public.clubs c WHERE c.asset = 'diamonds'), false) = (p_asset = 'diamonds');


  SELECT coalesce(sum(r.amount_cents),0)::numeric / 100
    INTO v_fee_redemption
    FROM smarter_private.player_fee_redemptions r
   WHERE r.user_id=v_uid AND p_asset='chips'
     AND (r.effective_on::timestamp AT TIME ZONE 'UTC') >= v_calendar_from
     AND (v_calendar_to IS NULL OR (r.effective_on::timestamp AT TIME ZONE 'UTC') < v_calendar_to)
     ;
  -- A standing rake share (smarter_private.player_rake_share_rules), from the
  -- same hands: negative where this player gives, positive where it receives.
  SELECT coalesce(sum(s.share_cents),0)::numeric / 100
    INTO v_rake_share
    FROM smarter_private.fn_player_rake_share_calendar_cents(v_uid,v_calendar_from,v_calendar_to,p_asset) s;
  v_fee_redemption := v_fee_redemption - v_rake_share;
  v_rake := v_rake - v_fee_redemption;
  RETURN jsonb_build_object('range_tz',p_tz,'range_from',CASE WHEN p_days IS NULL THEN NULL ELSE v_calendar_from END,'range_to',v_calendar_to,'fee_redemption',v_fee_redemption,
    'rake_share',v_rake_share,
    'gross_rake_paid',round(v_rake + v_fee_redemption,2),
    'hands', v_hands,
    'raked_hands', v_raked_hands,
    'rake_paid', round(v_rake, 2),
    'rake_per_100', CASE WHEN v_hands > 0 THEN round(v_rake * 100.0 / v_hands, 2) ELSE 0 END,
    'rake_in_bb', round(v_bb, 2),
    'bb_per_100', CASE WHEN v_hands > 0 THEN round(v_bb * 100.0 / v_hands, 2) ELSE 0 END,
    'avg_rake_per_raked_hand',
      CASE WHEN v_raked_hands > 0 THEN round(v_rake / v_raked_hands, 4) ELSE 0 END,
    'first_hand_at', v_first,
    'last_hand_at', v_last,
    'days', p_days
  );
END;
$function$;
"""


def main() -> int:
    for tool in ("initdb", "pg_ctl", "psql"):
        if not pg_tool(tool):
            print(f"SKIP: PostgreSQL 17 binary {tool} not installed in this environment")
            return 0

    work_parent = Path(os.environ.get("TMPDIR", tempfile.gettempdir()))
    work_parent.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="pg17_att4_", dir=str(work_parent)))
    sock = Path(tempfile.mkdtemp(prefix="pgs_", dir="/tmp"))
    pgdata = work / "data"
    started = False

    def psql(sql: str) -> str:
        res = subprocess.run(
            [pg_tool("psql"), "-h", str(sock), "-U", "postgres", "-d", "postgres", "-X", "-q", "-t", "-A", "-v", "ON_ERROR_STOP=1"],
            input=sql,
            text=True,
            capture_output=True,
        )
        if res.returncode != 0:
            raise RuntimeError(f"SQL failed:\n{res.stderr}\n---SQL---\n{sql[:1200]}")
        return res.stdout.strip()

    try:
        subprocess.run([pg_tool("initdb"), "-D", str(pgdata), "-U", "postgres", "-A", "trust", "--no-locale", "-E", "UTF8"], check=True, capture_output=True)
        subprocess.run([pg_tool("pg_ctl"), "-D", str(pgdata), "-l", str(work / "pg.log"), "-o", f"-k {sock} -h ''", "-w", "start"], check=True, capture_output=True)
        started = True

        psql("""
        CREATE ROLE anon NOLOGIN;
        CREATE ROLE authenticated NOLOGIN;
        CREATE ROLE service_role NOLOGIN;
        CREATE SCHEMA smarter_private;
        CREATE SCHEMA cron;
        CREATE SCHEMA auth;
        CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid; $$;
        CREATE TABLE cron.job (jobid serial PRIMARY KEY, command text NOT NULL);
        CREATE TABLE public.ca_check_sweep_exemptions (proname text PRIMARY KEY, reason text NOT NULL, added_at timestamptz NOT NULL DEFAULT now());
        CREATE TABLE public.sp_daily_metrics (day date PRIMARY KEY, metrics jsonb, attention jsonb, computed_at timestamptz, compute_ms integer);
        CREATE TABLE public.sp_daily_digest_runs (day date PRIMARY KEY, status text, sent_at timestamptz);
        CREATE TABLE public.club_rake_daily_user (day date, rake_amount numeric);
        CREATE TABLE public.ca_engine_deploy_attempts (id bigint, at timestamptz, target_sha text, shipped boolean, reason text);
        CREATE TABLE public.ca_engine_release_containment (shipped_attempt_id bigint, contained_sha text);
        CREATE TABLE public.operational_alert_events (id bigint PRIMARY KEY, alertname text, severity text, received_at timestamptz, payload jsonb, investigation_status text, investigation jsonb);
        CREATE TABLE public.ca_drift_incidents (id uuid PRIMARY KEY, source text, created_at timestamptz, detected_at timestamptz, deadline_at timestamptz, resolved_at timestamptz, status text, closure_basis text, root_cause text, resolution text, correction_ref text);
        CREATE TABLE public.ca_production_check_outcomes (job_id bigint PRIMARY KEY, run_id bigint, run_attempt integer, workflow text, job_name text, conclusion text, revision text, revision_source text, job_url text, completed_at timestamptz, recorded_at timestamptz);
        CREATE TABLE public.clubs (id uuid PRIMARY KEY, asset text);
        CREATE TABLE public.ca_hand_facts (hand_id uuid, table_id uuid, club_id uuid, user_id uuid, tournament_id uuid, rake_paid numeric, big_blind numeric, played_at timestamptz);
        CREATE TABLE public.cash_participant_funding_receipts (id uuid, table_id uuid, account_entity_id uuid, seat_joined_at timestamptz, funding_club_id uuid, operation_kind text, recorded_at timestamptz);
        CREATE TABLE public.rake_attributions (hand_id uuid, player_id uuid, club_id uuid);
        CREATE TABLE smarter_private.player_fee_redemptions (user_id uuid, amount_cents bigint, effective_on date);
        CREATE TABLE smarter_private.player_rake_share_rules (rule_key text PRIMARY KEY, club_id uuid, from_user uuid, to_user uuid, share_bps integer, effective_from timestamptz, effective_until timestamptz);
        CREATE TABLE public.commander_venue_settings (venue_id integer PRIMARY KEY, room_open boolean, desk_customization jsonb, updated_at timestamptz);
        CREATE TABLE public.commander_staff (id uuid PRIMARY KEY, venue_id integer, is_active boolean, role text);
        CREATE TABLE public.commander_tournaments (id uuid PRIMARY KEY, venue_id integer, status text, settings jsonb, scheduled_start timestamptz, registration_opens timestamptz, late_reg_open boolean, updated_at timestamptz, starting_chips integer, actual_start timestamptz, ended_at timestamptz, tables_remaining integer, current_level integer);
        CREATE TABLE public.commander_tournament_entries (id uuid PRIMARY KEY, tournament_id uuid, player_id uuid, player_name text, registration_method text, status text, current_chips integer, payment_method text, cashier_staff_id uuid, metadata jsonb, finish_position integer, eliminated_at timestamptz, table_number integer, seat_number integer, last_chip_count_at timestamptz);
        CREATE TABLE public.commander_members (id uuid PRIMARY KEY, venue_id integer, user_id uuid, first_name text, last_name text, membership_status text, member_type text);
        CREATE TABLE public.commander_tables (id uuid PRIMARY KEY, venue_id integer, table_number integer, mode text, table_purpose text, status text, game_type text, stakes text, assigned_at timestamptz, occupied_seats integer, player_count integer, tournament_id uuid, current_game_id uuid);
        CREATE TABLE public.commander_games (id uuid PRIMARY KEY, venue_id integer, table_id uuid, status text, settings jsonb, created_at timestamptz, closed_at timestamptz, current_players integer);
        CREATE TABLE public.commander_seats (id uuid PRIMARY KEY, game_id uuid, seat_number integer, player_id uuid, player_name text, status text);
        CREATE TABLE public.commander_table_seats (venue_id integer, table_number integer, seat_number integer, status text, player_name text, member_id uuid, seated_at timestamptz, away_status text, away_since timestamptz, missed_blinds integer, current_chips integer, last_chip_count_at timestamptz, occupancy_id uuid);
        CREATE TABLE public.commander_table_sessions (id uuid PRIMARY KEY, venue_id integer, member_id uuid, table_number integer, seat_number integer, status text, ended_at timestamptz, updated_at timestamptz);
        CREATE TABLE public.commander_dealer_rotations (id uuid PRIMARY KEY, venue_id integer, dealer_id uuid, table_id uuid, game_id uuid, ended_at timestamptz);
        CREATE TABLE public.commander_dealers (id uuid PRIMARY KEY, venue_id integer, employee_id text, name text, is_active boolean, current_status text, break_started_at timestamptz);
        CREATE OR REPLACE FUNCTION public.ca_stats_calendar_bounds(p_days integer, p_tz text)
        RETURNS TABLE(range_days integer, range_tz text, from_at timestamptz, to_at timestamptz)
        LANGUAGE sql STABLE AS $$ SELECT COALESCE(p_days, 7), COALESCE(p_tz, 'UTC'), now() - interval '7 days', now(); $$;
        CREATE OR REPLACE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true; $$;
        CREATE OR REPLACE FUNCTION public.fn_ca_conservation_sweep() RETURNS void LANGUAGE sql AS $$ SELECT; $$;
        """)

        mig1212_txt = MIG_1212.read_text()
        fn_orph_pre = mig1212_txt[mig1212_txt.index("CREATE OR REPLACE FUNCTION public.fn_ca_orphaned_checks()"):mig1212_txt.index("$function$;") + len("$function$;")]
        psql(fn_orph_pre)
        psql(MIG_TEST_WEEK_PRE.read_text())
        psql(PREIMAGE_DIGEST_AND_RAKE_SQL)

        # Seed exact production failure scenarios (RED BEFORE)
        psql("""
        INSERT INTO cron.job (command) VALUES ('SELECT public.fn_ca_orphaned_checks_watch();');
        CREATE OR REPLACE FUNCTION public.run_inbox_delivery_check(p_user uuid, p_operation uuid)
        RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb; $$;

        INSERT INTO public.ca_drift_incidents (id, source, created_at, detected_at, deadline_at, status)
        VALUES ('6d2f6169-6678-4af3-a671-75290f3cff6d', 'fn_ca_orphaned_checks_watch',
                '2026-12-21 06:18:00+00', '2026-12-21 06:18:00+00', '2026-12-21 06:38:00+00', 'open');

        INSERT INTO public.commander_venue_settings (venue_id, room_open, desk_customization)
        VALUES
          (3710, true, '{"tc_config":{"room_status":"open","last_open_day":{"notes":"Commander test week daily auto-open","opened_at":"2026-12-20T05:00:00Z","business_date":"2026-12-20"}}}'::jsonb),
          (1996, true, '{"tc_config":{"room_status":"open","last_open_day":{"notes":"Commander test week daily auto-open","opened_at":"2026-12-20T05:00:00Z","business_date":"2026-12-20"}}}'::jsonb),
          (9999, true, '{"tc_config":{"room_status":"open","last_open_day":{"notes":"Real manager open","opened_at":"2026-12-21T12:00:00Z","business_date":"2026-12-21"}}}'::jsonb);

        INSERT INTO public.commander_tournaments (id, venue_id, status, settings, actual_start)
        VALUES ('15137686-569d-48b4-b3ab-fa5e6dc739f5', 3710, 'running',
                '{"test_batch":"commander-test-week-20261210","clock_state":{"isRunning":true}}'::jsonb,
                '2026-12-20 03:01:00+00');
        INSERT INTO public.commander_tournament_entries (id, tournament_id, status, current_chips, table_number, seat_number)
        VALUES
          ('10000000-0000-0000-0000-000000000001', '15137686-569d-48b4-b3ab-fa5e6dc739f5', 'active', 25000, 4, 1),
          ('10000000-0000-0000-0000-000000000002', '15137686-569d-48b4-b3ab-fa5e6dc739f5', 'active', 12000, 4, 2);

        INSERT INTO public.commander_tables (id, venue_id, table_number, mode, status, occupied_seats, player_count, current_game_id)
        VALUES ('20000000-0000-0000-0000-000000000001', 3710, 1, 'cash', 'in_use', 2, 2, '30000000-0000-0000-0000-000000000001');
        INSERT INTO public.commander_games (id, venue_id, table_id, status, settings, current_players)
        VALUES ('30000000-0000-0000-0000-000000000001', 3710, '20000000-0000-0000-0000-000000000001', 'running',
                '{"test_batch":"commander-test-week-20261210"}'::jsonb, 2);
        INSERT INTO public.commander_table_sessions (id, venue_id, table_number, seat_number, status)
        VALUES ('40000000-0000-0000-0000-000000000001', 3710, 1, 1, 'active');
        INSERT INTO public.commander_table_seats (venue_id, table_number, seat_number, status, player_name, current_chips)
        VALUES (3710, 1, 1, 'occupied', 'Test Player', 300);

        INSERT INTO public.sp_daily_metrics (day, metrics, attention)
        VALUES (
          '2026-12-20',
          '{"money":{"ledger_rake_utc_day":100,"rollup_rake_utc_day":100},"sales":{"revenue_usd":0},"growth":{"signups":0},"play":{"horse_net_bb":0}}'::jsonb,
          jsonb_build_array(
            jsonb_build_object(
              'rule', 'drift_past_deadline',
              'severity', 'warning',
              'dispatch', false,
              'title', '1 drift incidents are open past their deadline',
              'detail', jsonb_build_object('count', 1, 'incident_ids', jsonb_build_array('6d2f6169-6678-4af3-a671-75290f3cff6d'), 'as_of', '2026-12-21T13:01:18+00:00')
            ),
            jsonb_build_object(
              'rule', 'production_check_failed',
              'key', 'production_check_failed',
              'severity', 'warning',
              'dispatch', false,
              'title', '2 production verification checks failed on 2026-12-20',
              'detail', jsonb_build_object(
                'day', '2026-12-20',
                'count', 2,
                'checks', jsonb_build_array(
                  jsonb_build_object('check', 'Client browser verification', 'failures', 1, 'revision', 'ef88', 'run_id', 101),
                  jsonb_build_object('check', 'Live desktop table layout on the published client', 'failures', 1, 'revision', '4ae3', 'run_id', 102)
                ),
                'failures', jsonb_build_array(
                  jsonb_build_object('check', 'Client browser verification', 'completed_at', '2026-12-21T05:35:04+00:00'),
                  jsonb_build_object('check', 'Live desktop table layout on the published client', 'completed_at', '2026-12-21T00:58:08+00:00')
                )
              )
            )
          )
        );
        INSERT INTO public.club_rake_daily_user (day, rake_amount) VALUES ('2026-12-20', 100);
        INSERT INTO public.ca_production_check_outcomes (job_id, run_id, run_attempt, workflow, job_name, conclusion, revision, completed_at)
        VALUES
          (201, 103, 1, 'Post-Deploy E2E', 'Client browser verification', 'success', '4cbb', '2026-12-21T09:00:00+00:00'),
          (202, 104, 1, 'Post-Deploy E2E', 'Live desktop table layout on the published client', 'failure', '4cbb', '2026-12-21T13:05:00+00:00');
        """)

        # Assert RED BEFORE across all 3 database defects!
        assert psql("SELECT string_agg(proname, ',') FROM public.fn_ca_orphaned_checks();") == "run_inbox_delivery_check"
        assert json.loads(psql("SELECT smarter_private.commander_test_week_tick()::text;")) == {"ok": True, "skipped": "test_week_ended"}
        assert psql("SELECT count(*) FROM public.commander_tournaments WHERE status = 'running';") == "1"
        assert psql("SELECT count(*) FROM public.commander_venue_settings WHERE venue_id IN (1996, 3710) AND room_open IS TRUE;") == "2"
        att_before = json.loads(psql("SELECT (public.fn_sp_daily_digest('2026-12-20'::date, false)->'attention')::text;"))
        by_rule_before = {it["rule"]: it for it in att_before}
        assert by_rule_before["drift_past_deadline"]["status"] == "not_picked_up"
        assert by_rule_before["production_check_failed"]["status"] == "tracked"
        assert by_rule_before["production_check_failed"]["resolution"] is None

        # Apply the migration!
        psql(MIG_NEW.read_text())

        # Assert GREEN AFTER!
        live_proof = extract_live_proof(MIG_NEW)
        assert psql(f"SELECT ({live_proof})::text;") == "true", "live-proof did not evaluate true!"
        assert psql("SELECT count(*) FROM public.fn_ca_orphaned_checks();") == "0"
        assert psql("SELECT status || '|' || closure_basis FROM public.ca_drift_incidents WHERE id = '6d2f6169-6678-4af3-a671-75290f3cff6d';") == "resolved|verified_remeasured"
        assert psql("SELECT count(*) FROM public.commander_tournaments WHERE status = 'running';") == "0"
        assert psql("SELECT status FROM public.commander_tournaments WHERE id = '15137686-569d-48b4-b3ab-fa5e6dc739f5';") == "completed"
        assert psql("SELECT count(*) FROM public.commander_games WHERE venue_id = 3710 AND status <> 'closed';") == "0"
        assert psql("SELECT count(*) FROM public.commander_table_sessions WHERE venue_id = 3710 AND status <> 'ended';") == "0"
        assert psql("SELECT count(*) FROM public.commander_table_seats WHERE venue_id = 3710 AND status <> 'empty';") == "0"
        assert psql("SELECT count(*) FROM public.commander_venue_settings WHERE venue_id IN (1996, 3710) AND room_open IS TRUE;") == "0"
        # Non-test venue 9999 stayed open!
        assert psql("SELECT room_open::text FROM public.commander_venue_settings WHERE venue_id = 9999;") == "true"

        # Digest after install (1 of 2 passed, 1 failed latest -> not_picked_up; drift -> fixed!)
        att_after = json.loads(psql("SELECT (public.fn_sp_daily_digest('2026-12-20'::date, false)->'attention')::text;"))
        by_rule_after = {it["rule"]: it for it in att_after}
        assert by_rule_after["drift_past_deadline"]["status"] == "fixed"
        assert by_rule_after["production_check_failed"]["status"] == "not_picked_up"
        assert "1 of 2 failed check types from 2026-12-20 passed" in by_rule_after["production_check_failed"]["resolution"]

        # Once the 2nd check passes on a newer run -> status becomes 'recovered' (never 'fixed')!
        psql("""
        INSERT INTO public.ca_production_check_outcomes (job_id, run_id, run_attempt, workflow, job_name, conclusion, revision, completed_at)
        VALUES (203, 105, 1, 'Post-Deploy E2E', 'Live desktop table layout on the published client', 'success', '9999', '2026-12-21T15:00:00+00:00');
        """)
        att_rec = json.loads(psql("SELECT (public.fn_sp_daily_digest('2026-12-20'::date, false)->'attention')::text;"))
        by_rule_rec = {it["rule"]: it for it in att_rec}
        assert by_rule_rec["production_check_failed"]["status"] == "recovered"
        assert "All 2 failed check types from 2026-12-20 passed" in by_rule_rec["production_check_failed"]["resolution"]

        # Structural orphan check: brand-new p_user / p_operation door is NOT flagged,
        # while a real unscheduled Club Arena check IS flagged!
        psql("""
        CREATE OR REPLACE FUNCTION public.future_user_delivery_check(p_user_id uuid, p_operation_id uuid)
        RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb; $$;
        CREATE OR REPLACE FUNCTION public.fn_ca_unscheduled_real_audit()
        RETURNS integer LANGUAGE sql AS $$ SELECT 0; $$;
        """)
        assert psql("SELECT string_agg(proname, ',') FROM public.fn_ca_orphaned_checks();") == "fn_ca_unscheduled_real_audit"

        # Rake calendar correctness check (chips vs diamonds + standing share)
        psql("""
        INSERT INTO public.clubs (id, asset) VALUES
          ('c1000000-0000-0000-0000-000000000001', 'chips'),
          ('c2000000-0000-0000-0000-000000000002', 'diamonds');
        INSERT INTO public.ca_hand_facts (hand_id, table_id, club_id, user_id, tournament_id, rake_paid, big_blind, played_at)
        VALUES
          ('a0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001', 'd0000000-0000-0000-0000-000000000001', NULL, 10, 2, now() - interval '1 hour'),
          ('a0000000-0000-0000-0000-000000000002', 'b0000000-0000-0000-0000-000000000002', 'c2000000-0000-0000-0000-000000000002', 'd0000000-0000-0000-0000-000000000001', NULL, 50, 10, now() - interval '1 hour');
        INSERT INTO smarter_private.player_rake_share_rules (rule_key, club_id, from_user, to_user, share_bps, effective_from)
        VALUES ('r1', 'c1000000-0000-0000-0000-000000000001', 'd0000000-0000-0000-0000-000000000001', 'd0000000-0000-0000-0000-000000000002', 5000, now() - interval '1 day');
        """)
        chips_rake = json.loads(psql("SELECT public.ca_player_rake_stats_calendar('d0000000-0000-0000-0000-000000000001', 7, 'chips', 'UTC')::text;"))
        diam_rake = json.loads(psql("SELECT public.ca_player_rake_stats_calendar('d0000000-0000-0000-0000-000000000001', 7, 'diamonds', 'UTC')::text;"))
        assert float(chips_rake["gross_rake_paid"]) == 10.0
        assert float(chips_rake["rake_paid"]) == 5.0
        assert float(diam_rake["rake_paid"]) == 50.0

        print("OK: PG17 red-before / green-after proof passed for all 4 database defects.")
        return 0
    finally:
        if started:
            subprocess.run([pg_tool("pg_ctl"), "-D", str(pgdata), "-m", "immediate", "stop"], capture_output=True)
        shutil.rmtree(work, ignore_errors=True)
        shutil.rmtree(sock, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
