-- 20261224043100_primetime_phase7_breaks_f06_lane_alert_twins_bounty_hold.sql
--
-- Prime-Time (19:45-22:30 America/Chicago) Phase 7 Database Hardening - Part 2 (100% ordinary migration):
--   1. Closed-Break Timestamp Retention & Post-Break Watch Credit (Item #3) +
--      Sargable engine_maintenance_break_log Predicates (Item #9) +
--      mystery_bounty_hold <= 15,000 ms Watch Parity (Item #21):
--        * public.ca_tournament_break_resumptions (zero FK lock on public.tournaments)
--        * smarter_private.fn_record_tournament_break_resumption(uuid, timestamptz, timestamptz)
--        * public.fn_poker_guard_arena_structure() [WATCHED GUARD, declared via
--          public.fn_ca_declare_guard_redefinition] stamping last_break_ended_at whenever
--          tournaments transitions out of on_break / break_ends_at without adding any new
--          trigger on public.tournaments
--        * Anchored updates to public.fn_ca_hand_gap_unintended_delay(timestamptz, int),
--          smarter_private.reliability_runbook_hand_gap_classification(uuid, boolean, jsonb, timestamptz),
--          and public.fn_ca_felt_latency(timestamptz, timestamptz)
--   2. Direct-Postgres F06 Fast Lane Security Wrapper (Item #13):
--        * smarter_private.fn_engine_f06_lane(text, jsonb, jsonb) (SECURITY DEFINER,
--          owned by service_role, session_user = 'engine_lightning_lane', synchronous_commit = 'on',
--          fn_smarter_data_api_pre_request() protocol validation, 10 whitelisted F06 operations,
--          guarded ALTER ROLE engine_lightning_lane CONNECTION LIMIT 24)
--   3. operational_alert_events Zombie 'firing' Reconciliation & Auto-Close Twins (Item #16):
--        * public.fn_operational_alert_resolved_twin_closes_firing() + trigger
--          b_operational_alert_resolved_twin_closes_firing (including drift-incident-events-backfill
--          and single-active-stream operational alert sources)
--        * public.fn_ca_incident_resolution_reaches_the_alerts() (closing matching firing mirrors
--          in operational_alert_events and propagating transient SQLSTATEs 40P01, 40001, 55P03, 57014, 53300)
--        * smarter_private.reconcile_stale_operational_alert_mirrors(integer DEFAULT 500)
--          (always recording root_cause_verified = false, never marking cause verified)
--          invoked inside a 4.5s wall-clock-bounded install loop
--
-- @replaces-md5: public.fn_poker_guard_arena_structure()=0bcf6105fbcabf5cb68236d67817b952
-- @replaces-md5: public.fn_ca_hand_gap_unintended_delay(timestamp with time zone,integer)=428fd32fa52ee0ffe3e54d47fd500d81
-- @replaces-md5: smarter_private.reliability_runbook_hand_gap_classification(uuid,boolean,jsonb,timestamp with time zone)=90f67f69cce3438091c9a20f5e833fe5
-- @replaces-md5: public.fn_ca_felt_latency(timestamp with time zone,timestamp with time zone)=3bfa9843a375cc55553323c15105613a
-- @replaces-md5: public.fn_operational_alert_resolved_twin_closes_firing()=e3262f69f039136248e6c88438b67baa
-- @replaces-md5: public.fn_ca_incident_resolution_reaches_the_alerts()=63475ec2c730b162d09a56bff86dc87f
-- @replaces-md5: smarter_private.reconcile_stale_operational_alert_mirrors(integer)=844f464aa4f8cc32d49ca6d3d17ba1c3
-- @probe-exempt: public.fn_poker_guard_arena_structure trigger function returning trigger; verified via live trigger and post-image guard declaration
-- @probe-exempt: public.fn_operational_alert_resolved_twin_closes_firing trigger function returning trigger on operational_alert_events
-- @probe-exempt: public.fn_ca_incident_resolution_reaches_the_alerts trigger function returning trigger on ca_drift_incidents
-- @probe-exempt: smarter_private.reconcile_stale_operational_alert_mirrors invoked directly inside the 4.5s-bounded install drain block below
-- @live-proof: (to_regclass('public.ca_tournament_break_resumptions') IS NOT NULL AND to_regprocedure('smarter_private.fn_record_tournament_break_resumption(uuid,timestamp with time zone,timestamp with time zone)') IS NOT NULL AND to_regprocedure('smarter_private.fn_engine_f06_lane(text,jsonb,jsonb)') IS NOT NULL AND position('mystery_bounty_hold' IN pg_get_functiondef('public.fn_ca_hand_gap_unintended_delay(timestamp with time zone,integer)'::regprocedure)) > 0 AND position('ca_tournament_break_resumptions' IN pg_get_functiondef('public.fn_ca_hand_gap_unintended_delay(timestamp with time zone,integer)'::regprocedure)) > 0 AND position('mystery_bounty_hold' IN pg_get_functiondef('smarter_private.reliability_runbook_hand_gap_classification(uuid,boolean,jsonb,timestamp with time zone)'::regprocedure)) > 0 AND position('mystery_bounty_hold' IN pg_get_functiondef('public.fn_ca_felt_latency(timestamp with time zone,timestamp with time zone)'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'smarter_private.fn_engine_f06_lane(text,jsonb,jsonb)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.fn_engine_f06_lane(text,jsonb,jsonb)', 'EXECUTE'))

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';
-- ---------------------------------------------------------------------------
-- 1. Item #3: Closed-Break Timestamp Retention (Zero Lock on public.tournaments)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ca_tournament_break_resumptions ( tournament_id uuid PRIMARY KEY, last_break_started_at timestamptz,
  last_break_ended_at timestamptz NOT NULL, updated_at timestamptz NOT NULL DEFAULT clock_timestamp() );
ALTER TABLE public.ca_tournament_break_resumptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ca_tournament_break_resumptions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ca_tournament_break_resumptions TO service_role;
CREATE OR REPLACE FUNCTION smarter_private.fn_record_tournament_break_resumption( p_tournament_id uuid, p_break_started_at timestamptz,
  p_break_ended_at timestamptz ) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_tournament_id IS NULL OR p_break_ended_at IS NULL THEN RETURN;
  END IF;
  IF COALESCE(current_setting('request.jwt.claim.role', true), COALESCE((NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'), '')) IN ('anon', 'authenticated')
     AND NOT COALESCE(public.fn_is_platform_admin(), false) THEN
    RAISE EXCEPTION 'fn_record_tournament_break_resumption requires engine/service authority' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.ca_tournament_break_resumptions ( tournament_id, last_break_started_at, last_break_ended_at, updated_at ) VALUES (
    p_tournament_id, p_break_started_at, p_break_ended_at, clock_timestamp() ) ON CONFLICT (tournament_id) DO UPDATE
    SET last_break_started_at = COALESCE(EXCLUDED.last_break_started_at, ca_tournament_break_resumptions.last_break_started_at),
        last_break_ended_at = GREATEST(ca_tournament_break_resumptions.last_break_ended_at, EXCLUDED.last_break_ended_at),
        updated_at = EXCLUDED.updated_at;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_record_tournament_break_resumption(uuid, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION smarter_private.fn_record_tournament_break_resumption(uuid, timestamptz, timestamptz) TO service_role;
-- Hook existing public.fn_poker_guard_arena_structure() (already attached to
-- public.tournaments via poker_arena_tournament_guard) so zero DDL lock is taken
-- on public.tournaments, then declare the watched-guard redefinition.
CREATE OR REPLACE FUNCTION public.fn_poker_guard_arena_structure() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE v_asset text;
BEGIN
  IF TG_TABLE_NAME='clubs' THEN
    IF TG_OP='UPDATE' AND (NEW.asset,NEW.is_platform) IS DISTINCT FROM (OLD.asset,OLD.is_platform) THEN
      RAISE EXCEPTION 'Arena Asset Is Immutable' USING ERRCODE='23514';
    END IF;
    IF NEW.asset='diamonds' AND auth.uid() IS NOT NULL AND coalesce(auth.jwt()->>'role','') <> 'service_role'
       AND NOT coalesce(public.fn_is_platform_admin(),false) THEN
      RAISE EXCEPTION 'Diamond Arena Requires Platform Operations' USING ERRCODE='42501';
    END IF;
    IF NEW.asset='diamonds' AND NEW.owner_id IS DISTINCT FROM '00000000-0000-0000-0000-000000000001'::uuid THEN
      RAISE EXCEPTION 'The Diamond Arena Belongs To The System' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  SELECT asset INTO v_asset FROM public.clubs WHERE id=NEW.club_id;
  IF TG_TABLE_NAME='club_members' AND TG_OP='UPDATE' AND NEW.club_id IS DISTINCT FROM OLD.club_id
     AND EXISTS (SELECT 1 FROM public.clubs WHERE id=OLD.club_id AND asset='diamonds') THEN
    RAISE EXCEPTION 'Diamond Participation Cannot Become A Chip Membership' USING ERRCODE='23514';
  END IF;
  IF TG_TABLE_NAME IN ('tables','tournaments') THEN
    IF TG_OP='UPDATE' AND NEW.club_id IS DISTINCT FROM OLD.club_id
       AND (EXISTS (SELECT 1 FROM public.clubs WHERE id=OLD.club_id AND asset IS DISTINCT FROM v_asset)
         OR (OLD.club_id IS NULL AND OLD.union_id IS NOT NULL AND v_asset='diamonds')) THEN
      RAISE EXCEPTION 'Game Asset Is Immutable' USING ERRCODE='23514';
    END IF;
  END IF;
  IF v_asset='diamonds' THEN IF TG_TABLE_NAME='club_members' THEN
      IF TG_OP='INSERT' OR NEW.role IS DISTINCT FROM 'player' OR NEW.status IS DISTINCT FROM 'automatic'
         OR NEW.agent_id IS NOT NULL OR NEW.parent_agent_id IS NOT NULL OR coalesce(NEW.chip_balance,0)<>0 OR coalesce(NEW.credit_limit,0)<>0
         OR coalesce(NEW.credit_used,0)<>0 OR coalesce(NEW.promo_balance,0)<>0 OR coalesce(NEW.held_chips,0)<>0 THEN
        RAISE EXCEPTION 'Diamond Membership Is Automatic And Has No Chip Wallet Or Hierarchy' USING ERRCODE='23514';
      END IF;
    ELSIF TG_TABLE_NAME='union_clubs' THEN RAISE EXCEPTION 'Diamond Arena Cannot Join A Union' USING ERRCODE='23514';
    ELSIF auth.uid() IS NOT NULL AND coalesce(auth.jwt()->>'role','') <> 'service_role' AND NOT coalesce(public.fn_is_platform_admin(),false)
       AND NOT (TG_OP='UPDATE' AND TG_TABLE_NAME IN ('tournaments','tables')
                AND (to_jsonb(NEW) - public.fn_poker_diamond_play_state_columns(TG_TABLE_NAME)
                       - ARRAY(SELECT a.attname::text FROM pg_catalog.pg_attribute a
                                WHERE a.attrelid = TG_RELID AND a.attgenerated <> '' AND NOT a.attisdropped))
                  = (to_jsonb(OLD) - public.fn_poker_diamond_play_state_columns(TG_TABLE_NAME)
                       - ARRAY(SELECT a.attname::text FROM pg_catalog.pg_attribute a
                                WHERE a.attrelid = TG_RELID AND a.attgenerated <> '' AND NOT a.attisdropped))) THEN
      RAISE EXCEPTION 'Diamond Games Require Platform Operations' USING ERRCODE='42501';
    ELSIF NEW.union_id IS NOT NULL THEN RAISE EXCEPTION 'Diamond Games Cannot Belong To A Union' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'tournaments'
     AND TG_OP = 'UPDATE'
     AND ((OLD.on_break IS TRUE AND NEW.on_break IS NOT TRUE) OR (OLD.break_ends_at IS NOT NULL AND NEW.break_ends_at IS NULL)) THEN
    PERFORM smarter_private.fn_record_tournament_break_resumption( NEW.id, COALESCE(NEW.break_started_at, OLD.break_started_at),
      COALESCE(OLD.break_ends_at, clock_timestamp()) );
  END IF;
  RETURN NEW;
END $$;
DO $declare_arena_guard$
BEGIN
  IF to_regprocedure('public.fn_ca_declare_guard_redefinition(text,text)') IS NOT NULL THEN
    PERFORM public.fn_ca_declare_guard_redefinition('fn_poker_guard_arena_structure', 'migration 20261224043100_primetime_phase7_breaks_f06_lane_alert_twins_bounty_hold');
  END IF;
END $declare_arena_guard$;
-- ---------------------------------------------------------------------------
-- 2. Items #3, #9 & #21: Post-Break Credit, Sargable Break Log & mystery_bounty_hold <= 15s
-- ---------------------------------------------------------------------------
-- 2a. Anchored edit on public.fn_ca_hand_gap_unintended_delay(timestamptz, int)
DO $grade_p7$
DECLARE
  c_sig constant text := 'public.fn_ca_hand_gap_unintended_delay(timestamp with time zone,integer)';
  v_oid oid := to_regprocedure(c_sig);
  v_def text;
  c_pair_old constant text :=
    'pair AS (' || chr(10) ||
    '  SELECT p.*, nx.started_at AS next_start, nx.next_cadence, nx.table_id' || chr(10) ||
    '    FROM nx' || chr(10) ||
    '    CROSS JOIN LATERAL (' || chr(10) ||
    '      SELECT hh.id, hh.tournament_id, hh.ended_at, hh.actions, hh.players, hh.pots, hh.rit_boards,' || chr(10) ||
    '             CASE WHEN jsonb_typeof(hh.showdown) = ''array'' THEN hh.showdown ELSE ''[]''::jsonb END AS shown' || chr(10) ||
    '        FROM hand_history hh' || chr(10) ||
    '       WHERE hh.table_id = nx.table_id' || chr(10) ||
    '         AND hh.created_at < nx.created_at' || chr(10) ||
    '         AND hh.created_at >= nx.created_at - interval ''30 minutes''' || chr(10) ||
    '       ORDER BY hh.created_at DESC' || chr(10) ||
    '       LIMIT 1) p' || chr(10) ||
    '   WHERE nx.started_at > p.ended_at' || chr(10) ||
    '     AND nx.started_at - p.ended_at < interval ''60 seconds''' || chr(10) ||
    '     AND NOT EXISTS (SELECT 1 FROM lightning_hand lh WHERE lh.hand_history_id IN (nx.id, p.id))' || chr(10) ||
    '     AND NOT EXISTS (SELECT 1 FROM engine_maintenance_break_log b' || chr(10) ||
    '                      WHERE b.break_started_at < nx.started_at' || chr(10) ||
    '                        AND b.break_started_at > p.ended_at - interval ''30 minutes''' || chr(10) ||
    '                        AND COALESCE(b.break_ended_at, ''infinity'') > p.ended_at)';
  c_pair_new constant text :=
    'pair AS (' || chr(10) ||
    '  SELECT p.id, p.tournament_id,' || chr(10) ||
    '         GREATEST(p.ended_at, COALESCE(br.last_break_ended_at, p.ended_at)) AS ended_at,' || chr(10) ||
    '         p.actions, p.players, p.pots, p.rit_boards, p.shown,' || chr(10) ||
    '         nx.started_at AS next_start, nx.next_cadence, nx.table_id' || chr(10) ||
    '    FROM nx' || chr(10) ||
    '    CROSS JOIN LATERAL (' || chr(10) ||
    '      SELECT hh.id, hh.tournament_id, hh.ended_at, hh.actions, hh.players, hh.pots, hh.rit_boards,' || chr(10) ||
    '             CASE WHEN jsonb_typeof(hh.showdown) = ''array'' THEN hh.showdown ELSE ''[]''::jsonb END AS shown' || chr(10) ||
    '        FROM hand_history hh' || chr(10) ||
    '       WHERE hh.table_id = nx.table_id' || chr(10) ||
    '         AND hh.created_at < nx.created_at' || chr(10) ||
    '         AND hh.created_at >= nx.created_at - interval ''30 minutes''' || chr(10) ||
    '       ORDER BY hh.created_at DESC' || chr(10) ||
    '       LIMIT 1) p' || chr(10) ||
    '    LEFT JOIN public.ca_tournament_break_resumptions br' || chr(10) ||
    '      ON br.tournament_id = p.tournament_id' || chr(10) ||
    '     AND br.last_break_ended_at > p.ended_at' || chr(10) ||
    '     AND br.last_break_ended_at <= nx.started_at' || chr(10) ||
    '     AND br.last_break_ended_at <= p.ended_at + interval ''15 minutes''' || chr(10) ||
    '   WHERE nx.started_at > GREATEST(p.ended_at, COALESCE(br.last_break_ended_at, p.ended_at))' || chr(10) ||
    '     AND nx.started_at - GREATEST(p.ended_at, COALESCE(br.last_break_ended_at, p.ended_at)) < interval ''60 seconds''' || chr(10) ||
    '     AND NOT EXISTS (SELECT 1 FROM lightning_hand lh WHERE lh.hand_history_id IN (nx.id, p.id))' || chr(10) ||
    '     AND NOT EXISTS (SELECT 1 FROM engine_maintenance_break_log b' || chr(10) ||
    '                      WHERE b.break_started_at < nx.started_at' || chr(10) ||
    '                        AND b.break_started_at > p.ended_at - interval ''30 minutes''' || chr(10) ||
    '                        AND (b.break_ended_at IS NULL OR b.break_ended_at > p.ended_at))';
  c_tbreak_old constant text :=
    '                          OR (t.break_ends_at IS NULL AND t.break_started_at >= p.ended_at - interval ''5 seconds'' AND t.break_started_at < nx.started_at)';
  c_tbreak_new constant text :=
    '                          OR (br.last_break_ended_at IS NULL AND t.break_ends_at IS NULL AND t.break_started_at >= p.ended_at - interval ''5 seconds'' AND t.break_started_at < nx.started_at)';
  c_rh_old constant text :=
    '         CASE WHEN jsonb_typeof(pair.next_cadence) = ''object''' || chr(10) ||
    '                   AND pair.next_cadence->>''rule_hold_kind'' IN (''addon_break'', ''scheduled_break'', ''hand_for_hand'', ''final_table_redraw'')' || chr(10) ||
    '                   AND coalesce(pair.next_cadence->>''rule_hold_ms'', '''') ~ ''^[0-9]+(\.[0-9]+)?$''' || chr(10) ||
    '              THEN (pair.next_cadence->>''rule_hold_ms'')::numeric' || chr(10) ||
    '              ELSE 0 END AS rule_hold_ms,';
  c_rh_new constant text :=
    '         CASE WHEN jsonb_typeof(pair.next_cadence) = ''object''' || chr(10) ||
    '                   AND pair.next_cadence->>''rule_hold_kind'' IN (''addon_break'', ''scheduled_break'', ''hand_for_hand'', ''final_table_redraw'')' || chr(10) ||
    '                   AND coalesce(pair.next_cadence->>''rule_hold_ms'', '''') ~ ''^[0-9]+(\.[0-9]+)?$''' || chr(10) ||
    '              THEN (pair.next_cadence->>''rule_hold_ms'')::numeric' || chr(10) ||
    '              WHEN jsonb_typeof(pair.next_cadence) = ''object''' || chr(10) ||
    '                   AND pair.next_cadence->>''rule_hold_kind'' = ''mystery_bounty_hold''' || chr(10) ||
    '                   AND coalesce(pair.next_cadence->>''rule_hold_ms'', '''') ~ ''^[0-9]+(\.[0-9]+)?$''' || chr(10) ||
    '              THEN least(15000::numeric, (pair.next_cadence->>''rule_hold_ms'')::numeric)' || chr(10) ||
    '              ELSE 0 END AS rule_hold_ms,';
BEGIN
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'fn_ca_hand_gap_unintended_delay is not installed';
  END IF;
  v_def := pg_get_functiondef(v_oid);
  IF position('mystery_bounty_hold' IN v_def) > 0 THEN
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, c_pair_old, ''))) / length(c_pair_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_hand_gap_unintended_delay pair anchor did not match once';
  END IF;
  IF (length(v_def) - length(replace(v_def, c_tbreak_old, ''))) / length(c_tbreak_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_hand_gap_unintended_delay tbreak anchor did not match once';
  END IF;
  IF (length(v_def) - length(replace(v_def, c_rh_old, ''))) / length(c_rh_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_hand_gap_unintended_delay rule_hold anchor did not match once';
  END IF;
  EXECUTE replace(replace(replace(v_def, c_pair_old, c_pair_new), c_tbreak_old, c_tbreak_new), c_rh_old, c_rh_new);
END $grade_p7$;
REVOKE ALL ON FUNCTION public.fn_ca_hand_gap_unintended_delay(timestamptz, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_hand_gap_unintended_delay(timestamptz, int) TO service_role;
-- 2b. Anchored edit on smarter_private.reliability_runbook_hand_gap_classification
DO $runbook_p7$
DECLARE
  c_sig constant text := 'smarter_private.reliability_runbook_hand_gap_classification(uuid,boolean,jsonb,timestamp with time zone)';
  v_oid oid := to_regprocedure(c_sig);
  v_def text;
  c_pair_old constant text :=
    '      pair AS (' || chr(10) ||
    '        SELECT p.*, nx.table_id, nx.started_at AS next_start, nx.next_cadence FROM nx' || chr(10) ||
    '        CROSS JOIN LATERAL (' || chr(10) ||
    '          SELECT hh.id, hh.tournament_id, hh.ended_at, hh.actions, hh.players, hh.pots, hh.rit_boards,' || chr(10) ||
    '                 CASE WHEN jsonb_typeof(hh.showdown) = ''array'' THEN hh.showdown ELSE ''[]''::jsonb END AS shown' || chr(10) ||
    '            FROM hand_history hh' || chr(10) ||
    '           WHERE hh.table_id = nx.table_id AND hh.created_at < nx.created_at' || chr(10) ||
    '             AND hh.created_at >= nx.created_at - interval ''30 minutes''' || chr(10) ||
    '           ORDER BY hh.created_at DESC LIMIT 1) p' || chr(10) ||
    '        WHERE nx.started_at > p.ended_at AND nx.started_at - p.ended_at < interval ''60 seconds''' || chr(10) ||
    '          AND NOT EXISTS (SELECT 1 FROM lightning_hand lh WHERE lh.hand_history_id IN (nx.id, p.id))' || chr(10) ||
    '      ),';
  c_pair_new constant text :=
    '      pair AS (' || chr(10) ||
    '        SELECT p.id, p.tournament_id,' || chr(10) ||
    '               GREATEST(p.ended_at, COALESCE(br.last_break_ended_at, p.ended_at)) AS ended_at,' || chr(10) ||
    '               p.actions, p.players, p.pots, p.rit_boards, p.shown,' || chr(10) ||
    '               br.last_break_ended_at AS resumed_break_ended_at,' || chr(10) ||
    '               nx.table_id, nx.started_at AS next_start, nx.next_cadence FROM nx' || chr(10) ||
    '        CROSS JOIN LATERAL (' || chr(10) ||
    '          SELECT hh.id, hh.tournament_id, hh.ended_at, hh.actions, hh.players, hh.pots, hh.rit_boards,' || chr(10) ||
    '                 CASE WHEN jsonb_typeof(hh.showdown) = ''array'' THEN hh.showdown ELSE ''[]''::jsonb END AS shown' || chr(10) ||
    '            FROM hand_history hh' || chr(10) ||
    '           WHERE hh.table_id = nx.table_id AND hh.created_at < nx.created_at' || chr(10) ||
    '             AND hh.created_at >= nx.created_at - interval ''30 minutes''' || chr(10) ||
    '           ORDER BY hh.created_at DESC LIMIT 1) p' || chr(10) ||
    '        LEFT JOIN public.ca_tournament_break_resumptions br' || chr(10) ||
    '          ON br.tournament_id = p.tournament_id' || chr(10) ||
    '         AND br.last_break_ended_at > p.ended_at' || chr(10) ||
    '         AND br.last_break_ended_at <= nx.started_at' || chr(10) ||
    '         AND br.last_break_ended_at <= p.ended_at + interval ''15 minutes''' || chr(10) ||
    '        WHERE nx.started_at > GREATEST(p.ended_at, COALESCE(br.last_break_ended_at, p.ended_at))' || chr(10) ||
    '          AND nx.started_at - GREATEST(p.ended_at, COALESCE(br.last_break_ended_at, p.ended_at)) < interval ''60 seconds''' || chr(10) ||
    '          AND NOT EXISTS (SELECT 1 FROM lightning_hand lh WHERE lh.hand_history_id IN (nx.id, p.id))' || chr(10) ||
    '      ),';
  c_rh_old constant text :=
    '               CASE WHEN jsonb_typeof(pair.next_cadence) = ''object''' || chr(10) ||
    '                         AND pair.next_cadence->>''rule_hold_kind'' IN (''addon_break'', ''scheduled_break'', ''hand_for_hand'', ''final_table_redraw'')' || chr(10) ||
    '                         AND coalesce(pair.next_cadence->>''rule_hold_ms'', '''') ~ ''^[0-9]+(\.[0-9]+)?$''' || chr(10) ||
    '                    THEN (pair.next_cadence->>''rule_hold_ms'')::numeric' || chr(10) ||
    '                    ELSE 0 END AS rule_hold_ms';
  c_rh_new constant text :=
    '               CASE WHEN jsonb_typeof(pair.next_cadence) = ''object''' || chr(10) ||
    '                         AND pair.next_cadence->>''rule_hold_kind'' IN (''addon_break'', ''scheduled_break'', ''hand_for_hand'', ''final_table_redraw'')' || chr(10) ||
    '                         AND coalesce(pair.next_cadence->>''rule_hold_ms'', '''') ~ ''^[0-9]+(\.[0-9]+)?$''' || chr(10) ||
    '                    THEN (pair.next_cadence->>''rule_hold_ms'')::numeric' || chr(10) ||
    '                    WHEN jsonb_typeof(pair.next_cadence) = ''object''' || chr(10) ||
    '                         AND pair.next_cadence->>''rule_hold_kind'' = ''mystery_bounty_hold''' || chr(10) ||
    '                         AND coalesce(pair.next_cadence->>''rule_hold_ms'', '''') ~ ''^[0-9]+(\.[0-9]+)?$''' || chr(10) ||
    '                    THEN least(15000::numeric, (pair.next_cadence->>''rule_hold_ms'')::numeric)' || chr(10) ||
    '                    ELSE 0 END AS rule_hold_ms';
  c_tbreak_old constant text :=
    '                        OR (t.break_ends_at IS NULL AND t.break_started_at >= sh.ended_at - interval ''5 seconds'' AND t.break_started_at < sh.next_start)';
  c_tbreak_new constant text :=
    '                        OR (sh.resumed_break_ended_at IS NULL AND t.break_ends_at IS NULL AND t.break_started_at >= sh.ended_at - interval ''5 seconds'' AND t.break_started_at < sh.next_start)';
  c_mbreak_old constant text :=
    '                            AND coalesce(b.break_ended_at, ''infinity'') > sh.ended_at) THEN ''maintenance_break''';
  c_mbreak_new constant text :=
    '                            AND (b.break_ended_at IS NULL OR b.break_ended_at > sh.ended_at)) THEN ''maintenance_break''';
BEGIN
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'reliability_runbook_hand_gap_classification is not installed';
  END IF;
  v_def := pg_get_functiondef(v_oid);
  IF position('mystery_bounty_hold' IN v_def) > 0 THEN
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, c_pair_old, ''))) / length(c_pair_old) <> 1
     OR (length(v_def) - length(replace(v_def, c_rh_old, ''))) / length(c_rh_old) <> 1
     OR (length(v_def) - length(replace(v_def, c_tbreak_old, ''))) / length(c_tbreak_old) <> 1
     OR (length(v_def) - length(replace(v_def, c_mbreak_old, ''))) / length(c_mbreak_old) <> 1 THEN
    RAISE EXCEPTION 'reliability_runbook_hand_gap_classification phase7 anchor mismatch';
  END IF;
  EXECUTE replace(replace(replace(replace(v_def, c_pair_old, c_pair_new), c_rh_old, c_rh_new), c_tbreak_old, c_tbreak_new), c_mbreak_old, c_mbreak_new);
END $runbook_p7$;
REVOKE ALL ON FUNCTION smarter_private.reliability_runbook_hand_gap_classification(uuid, boolean, jsonb, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.reliability_runbook_hand_gap_classification(uuid, boolean, jsonb, timestamptz) TO service_role;
-- 2c. Anchored edit on public.fn_ca_felt_latency(timestamptz, timestamptz)
DO $felt_p7$
DECLARE
  c_sig constant text := 'public.fn_ca_felt_latency(timestamp with time zone,timestamp with time zone)';
  v_oid oid := to_regprocedure(c_sig);
  v_def text;
  c_pair_old constant text :=
    '    pair AS (' || chr(10) ||
    '      SELECT nx.id AS next_id, nx.table_id, nx.started_at AS next_start, nx.next_cadence,' || chr(10) ||
    '             p.id AS prev_id, p.tournament_id, p.started_at AS prev_start, p.ended_at, p.actions, p.players' || chr(10) ||
    '        FROM nx' || chr(10) ||
    '        CROSS JOIN LATERAL (' || chr(10) ||
    '          SELECT hh.id, hh.tournament_id, hh.started_at, hh.ended_at, hh.actions, hh.players' || chr(10) ||
    '            FROM public.hand_history hh' || chr(10) ||
    '           WHERE hh.table_id = nx.table_id' || chr(10) ||
    '             AND hh.created_at < nx.created_at' || chr(10) ||
    '             AND hh.created_at >= nx.created_at - interval ''30 minutes''' || chr(10) ||
    '           ORDER BY hh.created_at DESC' || chr(10) ||
    '           LIMIT 1) p' || chr(10) ||
    '       WHERE p.ended_at IS NOT NULL AND nx.started_at > p.ended_at' || chr(10) ||
    '    ),';
  c_pair_new constant text :=
    '    pair AS (' || chr(10) ||
    '      SELECT nx.id AS next_id, nx.table_id, nx.started_at AS next_start, nx.next_cadence,' || chr(10) ||
    '             p.id AS prev_id, p.tournament_id, p.started_at AS prev_start,' || chr(10) ||
    '             GREATEST(p.ended_at, COALESCE(br.last_break_ended_at, p.ended_at)) AS ended_at,' || chr(10) ||
    '             br.last_break_ended_at AS resumed_break_ended_at,' || chr(10) ||
    '             p.actions, p.players' || chr(10) ||
    '        FROM nx' || chr(10) ||
    '        CROSS JOIN LATERAL (' || chr(10) ||
    '          SELECT hh.id, hh.tournament_id, hh.started_at, hh.ended_at, hh.actions, hh.players' || chr(10) ||
    '            FROM public.hand_history hh' || chr(10) ||
    '           WHERE hh.table_id = nx.table_id' || chr(10) ||
    '             AND hh.created_at < nx.created_at' || chr(10) ||
    '             AND hh.created_at >= nx.created_at - interval ''30 minutes''' || chr(10) ||
    '           ORDER BY hh.created_at DESC' || chr(10) ||
    '           LIMIT 1) p' || chr(10) ||
    '        LEFT JOIN public.ca_tournament_break_resumptions br' || chr(10) ||
    '          ON br.tournament_id = p.tournament_id' || chr(10) ||
    '         AND br.last_break_ended_at > p.ended_at' || chr(10) ||
    '         AND br.last_break_ended_at <= nx.started_at' || chr(10) ||
    '         AND br.last_break_ended_at <= p.ended_at + interval ''15 minutes''' || chr(10) ||
    '       WHERE p.ended_at IS NOT NULL' || chr(10) ||
    '         AND nx.started_at > GREATEST(p.ended_at, COALESCE(br.last_break_ended_at, p.ended_at))' || chr(10) ||
    '    ),';
  c_mbreak_old constant text :=
    '                               AND COALESCE(b.break_ended_at, ''infinity'') > s.ended_at) THEN ''maintenance''';
  c_mbreak_new constant text :=
    '                               AND (b.break_ended_at IS NULL OR b.break_ended_at > s.ended_at)) THEN ''maintenance''';
  c_tbreak_old constant text :=
    '                                 OR (t.break_ends_at IS NULL AND t.break_started_at >= s.ended_at - interval ''5 seconds'' AND t.break_started_at < s.next_start)';
  c_tbreak_new constant text :=
    '                                 OR (s.resumed_break_ended_at IS NULL AND t.break_ends_at IS NULL AND t.break_started_at >= s.ended_at - interval ''5 seconds'' AND t.break_started_at < s.next_start)';
  c_rh_old constant text :=
    '                    AND (s.next_cadence->>''rule_hold_ms'')::numeric <= 60000 THEN s.next_cadence->>''rule_hold_kind''';
  c_rh_new constant text :=
    '                    AND (s.next_cadence->>''rule_hold_ms'')::numeric <= 60000 THEN s.next_cadence->>''rule_hold_kind''' || chr(10) ||
    '               WHEN s.tournament_id IS NOT NULL' || chr(10) ||
    '                    AND jsonb_typeof(s.next_cadence) = ''object''' || chr(10) ||
    '                    AND s.next_cadence->>''rule_hold_kind'' = ''mystery_bounty_hold''' || chr(10) ||
    '                    AND coalesce(s.next_cadence->>''rule_hold_ms'', '''') ~ ''^[0-9]+(\.[0-9]+)?$''' || chr(10) ||
    '                    AND (s.next_cadence->>''rule_hold_ms'')::numeric > 0' || chr(10) ||
    '                    AND (s.next_cadence->>''rule_hold_ms'')::numeric <= 15000 THEN ''mystery_bounty_hold''';
BEGIN
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'fn_ca_felt_latency is not installed';
  END IF;
  v_def := pg_get_functiondef(v_oid);
  IF position('mystery_bounty_hold' IN v_def) > 0 THEN
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, c_pair_old, ''))) / length(c_pair_old) <> 1
     OR (length(v_def) - length(replace(v_def, c_mbreak_old, ''))) / length(c_mbreak_old) <> 1
     OR (length(v_def) - length(replace(v_def, c_tbreak_old, ''))) / length(c_tbreak_old) <> 1
     OR (length(v_def) - length(replace(v_def, c_rh_old, ''))) / length(c_rh_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_felt_latency phase7 anchor mismatch';
  END IF;
  EXECUTE replace(replace(replace(replace(v_def, c_pair_old, c_pair_new), c_mbreak_old, c_mbreak_new), c_tbreak_old, c_tbreak_new), c_rh_old, c_rh_new);
END $felt_p7$;
REVOKE ALL ON FUNCTION public.fn_ca_felt_latency(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_felt_latency(timestamptz, timestamptz) TO service_role;
-- ---------------------------------------------------------------------------
-- 3. Item #13: Direct-Postgres F06 Fast-Lane Door (smarter_private.fn_engine_f06_lane)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION smarter_private.fn_engine_f06_lane( p_operation text, p_args jsonb, p_actor_headers jsonb ) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  actor text;
  protocol text;
  key_count integer;
  fn text;
  allowed text[];
  v_tbl uuid;
  v_batch_out jsonb := '[]'::jsonb;
BEGIN
  IF session_user <> 'engine_lightning_lane' OR current_user <> 'service_role' THEN
    RAISE EXCEPTION 'F06_LANE_SESSION_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF current_setting('synchronous_commit') <> 'on' THEN RAISE EXCEPTION 'F06_LANE_DURABLE_COMMIT_REQUIRED' USING ERRCODE = '22023';
  END IF;
  IF p_args IS NULL OR jsonb_typeof(p_args) <> 'object' THEN RAISE EXCEPTION 'F06_LANE_ARGS_INVALID' USING ERRCODE = '22023';
  END IF;
  fn := CASE p_operation WHEN 'allocate_hand_numbers_batch' THEN 'fn_f06_allocate_hand_numbers_batch'
    WHEN 'allocate_hand_number' THEN 'fn_f06_allocate_hand_number' WHEN 'hand_number_state' THEN 'fn_f06_hand_number_state'
    WHEN 'begin_and_retain_hand' THEN 'fn_f06_begin_and_retain_hand' WHEN 'begin_hand' THEN 'fn_f06_begin_hand'
    WHEN 'retain_hand_continuation' THEN 'fn_f06_retain_hand_continuation' WHEN 'finish_hand' THEN 'fn_f06_finish_hand'
    WHEN 'cancel_prepared_hand' THEN 'fn_f06_cancel_prepared_hand'
    WHEN 'cancel_retained_prepared_hand' THEN 'fn_f06_cancel_retained_prepared_hand'
    WHEN 'hand_post_commit_with_f06_receipt' THEN 'fn_ca_hand_post_commit_with_f06_receipt' END;
  allowed := CASE p_operation
    WHEN 'allocate_hand_numbers_batch' THEN ARRAY['p_floor', 'p_count', 'p_tournament_id', 'p_lease_generation', 'p_table_ids', 'p_lifecycles']
    WHEN 'allocate_hand_number' THEN ARRAY['p_tournament_id', 'p_lease_generation', 'p_table_id']
    WHEN 'hand_number_state' THEN ARRAY['p_tournament_id', 'p_lease_generation', 'p_table_id']
    WHEN 'begin_and_retain_hand' THEN ARRAY['p_tournament_id', 'p_lease_generation', 'p_table_id', 'p_lifecycle', 'p_permit_id', 'p_hand_number', 'p_custody_id', 'p_seq0_payload', 'p_seq0_sha256', 'p_seq1_payload', 'p_seq1_sha256']
    WHEN 'begin_hand' THEN ARRAY['p_tournament_id', 'p_lease_generation', 'p_table_id', 'p_lifecycle', 'p_permit_id', 'p_hand_number', 'p_custody_id']
    WHEN 'retain_hand_continuation' THEN ARRAY['p_tournament_id', 'p_lease_generation', 'p_table_id', 'p_hand_number', 'p_sequence', 'p_payload', 'p_sha256']
    WHEN 'finish_hand' THEN ARRAY['p_tournament_id', 'p_lease_generation', 'p_permit_id', 'p_outcome', 'p_evidence_id']
    WHEN 'cancel_prepared_hand' THEN ARRAY['p_tournament_id', 'p_lease_generation', 'p_table_id', 'p_lifecycle', 'p_permit_id', 'p_hand_number', 'p_custody_id']
    WHEN 'cancel_retained_prepared_hand' THEN ARRAY['p_tournament_id', 'p_lease_generation', 'p_table_id', 'p_lifecycle', 'p_permit_id', 'p_hand_number', 'p_custody_id']
    WHEN 'hand_post_commit_with_f06_receipt' THEN ARRAY['p_hand_id', 'p_tournament_id', 'p_lease_generation', 'p_permit_id'] END;
  IF fn IS NULL THEN RAISE EXCEPTION 'F06_LANE_OPERATION_INVALID' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_args) k WHERE k <> ALL (allowed)) THEN
    RAISE EXCEPTION 'F06_LANE_ARGS_INVALID' USING ERRCODE = '22023';
  END IF;
  IF p_actor_headers IS NULL OR jsonb_typeof(p_actor_headers) <> 'object' THEN RAISE EXCEPTION 'F06_LANE_ACTOR_INVALID' USING ERRCODE = '22023';
  END IF;
  actor := p_actor_headers->>'x-smarter-data-actor';
  protocol := p_actor_headers->>'x-smarter-data-protocol';
  SELECT count(*) INTO key_count FROM jsonb_object_keys(p_actor_headers);
  IF EXISTS ( SELECT 1 FROM jsonb_each(p_actor_headers) e WHERE e.key NOT IN ( 'x-smarter-data-actor', 'x-smarter-data-protocol',
             'x-smarter-tournament-id', 'x-smarter-tournament-lease-generation' ) OR jsonb_typeof(e.value) <> 'string' ) OR NOT (
       (actor = 'service' AND protocol = '1' AND key_count = 2) OR ( actor = 'tournament-manager' AND protocol = '2' AND key_count = 4
         AND p_actor_headers ? 'x-smarter-tournament-id' AND p_actor_headers ? 'x-smarter-tournament-lease-generation' ) ) OR actor IS NULL
     OR protocol IS NULL THEN RAISE EXCEPTION 'F06_LANE_ACTOR_INVALID' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.headers', p_actor_headers::text, true);
  PERFORM set_config('request.method', 'POST', true);
  PERFORM set_config('request.path', 'rpc/' || fn, true);
  PERFORM smarter_private.fn_smarter_data_api_pre_request();
  CASE p_operation WHEN 'allocate_hand_numbers_batch' THEN IF (p_args ? 'p_table_ids') AND NOT (p_args ? 'p_floor' OR p_args ? 'p_count') THEN
        FOR v_tbl IN SELECT (x)::uuid FROM jsonb_array_elements_text(COALESCE(p_args->'p_table_ids', '[]'::jsonb)) AS x LOOP
          v_batch_out := v_batch_out || jsonb_build_array( public.fn_f06_allocate_hand_number( (p_args->>'p_tournament_id')::uuid,
              (p_args->>'p_lease_generation')::uuid, v_tbl ) );
        END LOOP;
        RETURN v_batch_out;
      END IF;
      RETURN to_jsonb( public.fn_f06_allocate_hand_numbers_batch( COALESCE((p_args->>'p_floor')::bigint, 1000000),
          COALESCE((p_args->>'p_count')::integer, 32) ) );
    WHEN 'allocate_hand_number' THEN RETURN public.fn_f06_allocate_hand_number( (p_args->>'p_tournament_id')::uuid,
        (p_args->>'p_lease_generation')::uuid, (p_args->>'p_table_id')::uuid );
    WHEN 'hand_number_state' THEN RETURN public.fn_f06_hand_number_state( (p_args->>'p_tournament_id')::uuid,
        (p_args->>'p_lease_generation')::uuid, (p_args->>'p_table_id')::uuid );
    WHEN 'begin_and_retain_hand' THEN RETURN public.fn_f06_begin_and_retain_hand( (p_args->>'p_tournament_id')::uuid,
        (p_args->>'p_lease_generation')::uuid, (p_args->>'p_table_id')::uuid, (p_args->>'p_lifecycle')::bigint, (p_args->>'p_permit_id')::uuid,
        (p_args->>'p_hand_number')::bigint, (p_args->>'p_custody_id')::uuid, p_args->>'p_seq0_payload', p_args->>'p_seq0_sha256',
        p_args->>'p_seq1_payload', p_args->>'p_seq1_sha256' );
    WHEN 'begin_hand' THEN RETURN public.fn_f06_begin_hand( (p_args->>'p_tournament_id')::uuid, (p_args->>'p_lease_generation')::uuid,
        (p_args->>'p_table_id')::uuid, (p_args->>'p_lifecycle')::bigint, (p_args->>'p_permit_id')::uuid, (p_args->>'p_hand_number')::bigint,
        (p_args->>'p_custody_id')::uuid );
    WHEN 'retain_hand_continuation' THEN RETURN public.fn_f06_retain_hand_continuation( (p_args->>'p_tournament_id')::uuid,
        (p_args->>'p_lease_generation')::uuid, (p_args->>'p_table_id')::uuid, (p_args->>'p_hand_number')::bigint,
        (p_args->>'p_sequence')::bigint, p_args->>'p_payload', p_args->>'p_sha256' );
    WHEN 'finish_hand' THEN RETURN public.fn_f06_finish_hand( (p_args->>'p_tournament_id')::uuid, (p_args->>'p_lease_generation')::uuid,
        (p_args->>'p_permit_id')::uuid, p_args->>'p_outcome', (p_args->>'p_evidence_id')::uuid );
    WHEN 'cancel_prepared_hand' THEN RETURN public.fn_f06_cancel_prepared_hand( (p_args->>'p_tournament_id')::uuid,
        (p_args->>'p_lease_generation')::uuid, (p_args->>'p_table_id')::uuid, (p_args->>'p_lifecycle')::bigint, (p_args->>'p_permit_id')::uuid,
        (p_args->>'p_hand_number')::bigint, (p_args->>'p_custody_id')::uuid );
    WHEN 'cancel_retained_prepared_hand' THEN RETURN public.fn_f06_cancel_retained_prepared_hand( (p_args->>'p_tournament_id')::uuid,
        (p_args->>'p_lease_generation')::uuid, (p_args->>'p_table_id')::uuid, (p_args->>'p_lifecycle')::bigint, (p_args->>'p_permit_id')::uuid,
        (p_args->>'p_hand_number')::bigint, (p_args->>'p_custody_id')::uuid );
    WHEN 'hand_post_commit_with_f06_receipt' THEN RETURN public.fn_ca_hand_post_commit_with_f06_receipt( (p_args->>'p_hand_id')::uuid,
        (p_args->>'p_tournament_id')::uuid, (p_args->>'p_lease_generation')::uuid, (p_args->>'p_permit_id')::uuid );
  END CASE;
END $function$;
REVOKE ALL ON FUNCTION smarter_private.fn_engine_f06_lane(text, jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;
DO $owner_f06_lane$
DECLARE
  already_allowed boolean;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'service_role') THEN
    already_allowed := has_schema_privilege('service_role', 'smarter_private', 'CREATE');
    IF NOT already_allowed THEN GRANT CREATE ON SCHEMA smarter_private TO service_role;
    END IF;
    ALTER FUNCTION smarter_private.fn_engine_f06_lane(text, jsonb, jsonb) OWNER TO service_role;
    IF NOT already_allowed THEN REVOKE CREATE ON SCHEMA smarter_private FROM service_role;
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'engine_lightning_lane') THEN
    GRANT EXECUTE ON FUNCTION smarter_private.fn_engine_f06_lane(text, jsonb, jsonb) TO engine_lightning_lane;
    BEGIN
      EXECUTE 'ALTER ROLE engine_lightning_lane CONNECTION LIMIT 24';
    EXCEPTION WHEN insufficient_privilege OR undefined_object THEN NULL;
    END;
  END IF;
END $owner_f06_lane$;
-- ---------------------------------------------------------------------------
-- 4. Item #16: operational_alert_events Zombie 'firing' Reconciliation & Auto-Close Twins
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_operational_alert_resolved_twin_closes_firing() RETURNS trigger LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_prefix text;
  v_aid text;
  v_target_key text;
  v_resolved_at timestamptz;
  v_ep_id text;
  v_fp text;
  v_starts_at timestamptz;
BEGIN
  IF current_setting('app.in_operational_alert_twin_close', true) = '1' THEN RETURN NULL;
  END IF;
  BEGIN
    IF NEW.status IS DISTINCT FROM 'resolved' THEN RETURN NULL;
    END IF;
    PERFORM set_config('app.in_operational_alert_twin_close', '1', true);
    IF NEW.source IN ( 'financial-alerts-backfill', 'financial-alerts-updates', 'drift-incidents-backfill', 'drift-incidents-updates',
      'drift-incident-events-backfill' ) THEN
      v_prefix := CASE WHEN NEW.source LIKE 'financial-alerts-%' THEN 'financial-alerts' ELSE 'drift-incidents' END;
      v_aid := split_part(NEW.event_key, ':', 1);
      UPDATE public.operational_alert_events o SET investigation_status = 'informational',
             investigation = coalesce(o.investigation, '{}'::jsonb) || jsonb_build_object(
               'closed_by', 'alert-quality-rule-2026-10-31', 'rule', 'resolved_twin_arrived', 'resolved_twin_id', NEW.id,
               'root_cause_verified', false, 'evidence', 'A later receipt of the same alert says it resolved.') WHERE o.id IN ( SELECT f.id
           FROM public.operational_alert_events f
          WHERE f.source IN (v_prefix || '-backfill', v_prefix || '-updates', 'drift-incident-events-backfill')
            AND (v_prefix = 'drift-incidents' OR f.source <> 'drift-incident-events-backfill') AND f.alertname = NEW.alertname
            AND f.status = 'firing' AND (f.event_key = v_aid OR (f.event_key >= v_aid || ':' AND f.event_key < v_aid || ';'))
            AND split_part(f.event_key, ':', 1) = v_aid AND f.investigation_status = 'new' AND f.id <> NEW.id
            AND f.severity IS DISTINCT FROM 'critical' FOR UPDATE SKIP LOCKED );
      UPDATE public.operational_alert_events o SET status = 'resolved', payload = o.payload || jsonb_build_object(
               'resolved_at', COALESCE(NEW.last_received_at, NEW.received_at), 'resolved_by_twin', NEW.id, 'root_cause_verified', false )
       WHERE o.id IN ( SELECT f.id FROM public.operational_alert_events f
          WHERE f.source IN (v_prefix || '-backfill', v_prefix || '-updates', 'drift-incident-events-backfill')
            AND (v_prefix = 'drift-incidents' OR f.source <> 'drift-incident-events-backfill') AND f.alertname = NEW.alertname
            AND f.status = 'firing' AND (f.event_key = v_aid OR (f.event_key >= v_aid || ':' AND f.event_key < v_aid || ';'))
            AND split_part(f.event_key, ':', 1) = v_aid AND f.id <> NEW.id FOR UPDATE SKIP LOCKED );
    ELSIF NEW.source IN ('engine-alerts-backfill', 'engine-alerts-updates') THEN
      v_resolved_at := COALESCE(NEW.last_received_at, NEW.received_at);
      v_aid := split_part(NEW.event_key, ':', 1);
      v_ep_id := NULLIF(btrim(NEW.payload #>> '{original_event,labels,engine_alert_episode_id}'), '');
      v_fp := NULLIF(btrim(NEW.payload #>> '{original_event,fingerprint}'), '');
      v_starts_at := CASE WHEN pg_input_is_valid(COALESCE(NEW.payload #>> '{original_event,starts_at}', ''), 'timestamp with time zone')
        THEN (NEW.payload #>> '{original_event,starts_at}')::timestamptz END;
      IF v_ep_id IS NOT NULL OR v_fp IS NOT NULL OR v_aid <> '' THEN UPDATE public.operational_alert_events o SET investigation_status = CASE
                 WHEN o.investigation_status = 'new' AND o.severity IS DISTINCT FROM 'critical' THEN 'informational' ELSE o.investigation_status
               END, investigation = CASE WHEN o.investigation_status = 'new' AND o.severity IS DISTINCT FROM 'critical' THEN
                   coalesce(o.investigation, '{}'::jsonb) || jsonb_build_object( 'closed_by', 'alert-quality-rule-2026-10-31',
                     'rule', 'resolved_twin_arrived', 'resolved_twin_id', NEW.id, 'root_cause_verified', false,
                     'evidence', 'Engine alerts recorded a resolved notice for this episode or fingerprint.' ) ELSE o.investigation END,
               status = 'resolved',
               payload = o.payload || jsonb_build_object('resolved_at', v_resolved_at, 'resolved_by_twin', NEW.id, 'root_cause_verified', false)
         WHERE o.id IN ( SELECT f.id FROM public.operational_alert_events f WHERE f.source IN ('engine-alerts-backfill', 'engine-alerts-updates')
              AND f.status = 'firing' AND f.alertname = NEW.alertname AND f.id <> NEW.id AND (
                (v_aid <> '' AND split_part(f.event_key, ':', 1) = v_aid) OR ( v_ep_id IS NOT NULL
                  AND NULLIF(btrim(f.payload #>> '{original_event,labels,engine_alert_episode_id}'), '') = v_ep_id ) OR ( v_fp IS NOT NULL
                  AND NULLIF(btrim(f.payload #>> '{original_event,fingerprint}'), '') = v_fp AND f.received_at <= v_resolved_at AND (
                    v_starts_at IS NULL
                    OR NOT pg_input_is_valid(COALESCE(f.payload #>> '{original_event,starts_at}', ''), 'timestamp with time zone')
                    OR (f.payload #>> '{original_event,starts_at}')::timestamptz <= v_starts_at ) ) ) FOR UPDATE SKIP LOCKED );
      END IF;
    ELSIF NEW.source = 'alertmanager' THEN v_resolved_at := COALESCE(NEW.last_received_at, NEW.received_at);
      UPDATE public.operational_alert_events o SET investigation_status = 'informational',
             investigation = coalesce(o.investigation, '{}'::jsonb) || jsonb_build_object(
               'closed_by', 'alert-quality-rule-2026-10-31', 'rule', 'resolved_twin_arrived', 'resolved_twin_id', NEW.id,
               'root_cause_verified', false,
               'evidence', 'Alertmanager sent a resolved notice for this alertname and fingerprint at or after its firing episode.')
       WHERE o.id IN (SELECT f.id FROM public.operational_alert_events f
                       WHERE f.source = 'alertmanager' AND f.status = 'firing' AND f.alertname = NEW.alertname
                         AND (f.payload -> 'alert') ->> 'fingerprint' = (NEW.payload -> 'alert') ->> 'fingerprint'
                         AND (NEW.payload -> 'alert') ->> 'fingerprint' <> '' AND f.received_at <= v_resolved_at AND (
                           (f.payload -> 'alert') ->> 'startsAt' IS NULL OR (NEW.payload -> 'alert') ->> 'startsAt' IS NULL
                           OR (f.payload -> 'alert') ->> 'startsAt' <= (NEW.payload -> 'alert') ->> 'startsAt' )
                         AND f.investigation_status = 'new' AND f.id <> NEW.id AND f.severity IS DISTINCT FROM 'critical'
                       FOR UPDATE SKIP LOCKED);
      UPDATE public.operational_alert_events o SET status = 'resolved',
             payload = o.payload || jsonb_build_object('resolved_at', v_resolved_at, 'resolved_by_twin', NEW.id, 'root_cause_verified', false)
       WHERE o.id IN (SELECT f.id FROM public.operational_alert_events f
                       WHERE f.source = 'alertmanager' AND f.status = 'firing' AND f.alertname = NEW.alertname
                         AND (f.payload -> 'alert') ->> 'fingerprint' = (NEW.payload -> 'alert') ->> 'fingerprint'
                         AND (NEW.payload -> 'alert') ->> 'fingerprint' <> '' AND f.received_at <= v_resolved_at AND (
                           (f.payload -> 'alert') ->> 'startsAt' IS NULL OR (NEW.payload -> 'alert') ->> 'startsAt' IS NULL
                           OR (f.payload -> 'alert') ->> 'startsAt' <= (NEW.payload -> 'alert') ->> 'startsAt' ) AND f.id <> NEW.id
                       FOR UPDATE SKIP LOCKED);
    END IF;
    IF jsonb_typeof(NEW.payload -> 'resolves_event_ids') = 'array' OR jsonb_typeof(NEW.payload -> 'resolves') = 'string'
       OR NEW.event_key LIKE '%:resolved' OR NEW.source IN ( 'club-arena.post-deploy-e2e', 'club-arena.deploy-monitoring',
         'workers.deploy-error-poll', 'worldhub.deploy-monitor', 'engine-crash-alarm', 'workers.scraper-watchdog', 'horse-exposure-watch',
         'host-heartbeat' ) THEN v_resolved_at := COALESCE(
        CASE WHEN pg_input_is_valid(COALESCE(NEW.payload ->> 'resolved_at', ''), 'timestamp with time zone')
             THEN (NEW.payload ->> 'resolved_at')::timestamptz END, NEW.last_received_at, NEW.received_at );
      v_target_key := COALESCE( CASE WHEN jsonb_typeof(NEW.payload -> 'resolves') = 'string' THEN NULLIF(NEW.payload ->> 'resolves', '') END,
        CASE WHEN NEW.event_key LIKE '%:resolved' THEN NULLIF(regexp_replace(NEW.event_key, ':resolved$', ''), '') END
      );
      IF jsonb_typeof(NEW.payload -> 'resolves_event_ids') = 'array' THEN UPDATE public.operational_alert_events o
           SET investigation_status = CASE WHEN o.investigation_status = 'new' AND o.severity IS DISTINCT FROM 'critical' THEN 'informational'
                 ELSE o.investigation_status END, investigation = CASE
                 WHEN o.investigation_status = 'new' AND o.severity IS DISTINCT FROM 'critical' THEN
                   coalesce(o.investigation, '{}'::jsonb) || jsonb_build_object(
                     'closed_by', 'alert-quality-rule-2026-10-31', 'rule', 'resolved_twin_arrived', 'resolved_twin_id', NEW.id,
                     'root_cause_verified', false, 'evidence', 'A later resolved twin named this firing row in resolves_event_ids.')
                 ELSE o.investigation END, status = 'resolved',
               payload = o.payload || jsonb_build_object('resolved_at', v_resolved_at, 'resolved_by_twin', NEW.id, 'root_cause_verified', false)
         WHERE o.id IN ( SELECT f.id FROM public.operational_alert_events f WHERE f.id IN ( SELECT elem::bigint
                      FROM jsonb_array_elements_text(NEW.payload -> 'resolves_event_ids') AS elem
                     WHERE elem ~ '^[0-9]{1,18}$'
                  ) AND f.source = NEW.source AND f.alertname = NEW.alertname AND f.status = 'firing' AND f.id <> NEW.id FOR UPDATE SKIP LOCKED
         );
      END IF;
      IF v_target_key IS NOT NULL THEN UPDATE public.operational_alert_events o SET investigation_status = CASE
                 WHEN o.investigation_status = 'new' AND o.severity IS DISTINCT FROM 'critical' THEN 'informational' ELSE o.investigation_status
               END, investigation = CASE WHEN o.investigation_status = 'new' AND o.severity IS DISTINCT FROM 'critical' THEN
                   coalesce(o.investigation, '{}'::jsonb) || jsonb_build_object(
                     'closed_by', 'alert-quality-rule-2026-10-31', 'rule', 'resolved_twin_arrived', 'resolved_twin_id', NEW.id,
                     'root_cause_verified', false, 'evidence', 'A later resolved twin named this firing event_key.') ELSE o.investigation END,
               status = 'resolved',
               payload = o.payload || jsonb_build_object('resolved_at', v_resolved_at, 'resolved_by_twin', NEW.id, 'root_cause_verified', false)
         WHERE o.id IN ( SELECT f.id FROM public.operational_alert_events f WHERE f.source = NEW.source AND f.event_key = v_target_key
              AND f.alertname = NEW.alertname AND f.status = 'firing' AND f.id <> NEW.id
              AND f.last_received_at <= GREATEST(v_resolved_at, COALESCE(NEW.last_received_at, NEW.received_at)) FOR UPDATE SKIP LOCKED );
      END IF;
      IF NEW.source IN ( 'club-arena.post-deploy-e2e', 'club-arena.deploy-monitoring', 'workers.deploy-error-poll', 'worldhub.deploy-monitor',
        'engine-crash-alarm', 'workers.scraper-watchdog', 'horse-exposure-watch', 'host-heartbeat' ) THEN
        UPDATE public.operational_alert_events o SET investigation_status = CASE
                 WHEN o.investigation_status = 'new' AND o.severity IS DISTINCT FROM 'critical' THEN 'informational' ELSE o.investigation_status
               END, investigation = CASE WHEN o.investigation_status = 'new' AND o.severity IS DISTINCT FROM 'critical' THEN
                   coalesce(o.investigation, '{}'::jsonb) || jsonb_build_object( 'closed_by', 'alert-quality-rule-2026-10-31',
                     'rule', 'single_stream_resolved_superseded', 'resolved_twin_id', NEW.id, 'root_cause_verified', false,
                     'evidence', 'A newer resolved event on this single-active-stream source closed prior firing episodes; cause not yet verified fixed.'
                   ) ELSE o.investigation END, status = 'resolved',
               payload = o.payload || jsonb_build_object('resolved_at', v_resolved_at, 'resolved_by_twin', NEW.id, 'root_cause_verified', false)
         WHERE o.id IN ( SELECT f.id FROM public.operational_alert_events f WHERE f.source = NEW.source AND f.alertname = NEW.alertname
              AND f.status = 'firing' AND f.id <> NEW.id
              AND f.received_at <= GREATEST(v_resolved_at, COALESCE(NEW.last_received_at, NEW.received_at)) FOR UPDATE SKIP LOCKED );
      END IF;
    END IF;
    PERFORM set_config('app.in_operational_alert_twin_close', '', true);
  EXCEPTION WHEN OTHERS THEN PERFORM set_config('app.in_operational_alert_twin_close', '', true);
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN RAISE;
    END IF;
    RAISE WARNING 'resolved-twin classification skipped for inbox row %: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END
$function$;
DO $replace_twin_trigger$
BEGIN
  IF to_regclass('public.operational_alert_events') IS NOT NULL THEN CREATE OR REPLACE TRIGGER b_operational_alert_resolved_twin_closes_firing
      AFTER INSERT OR UPDATE OF status, delivery_count, payload ON public.operational_alert_events FOR EACH ROW WHEN ( NEW.status = 'resolved'
        AND NEW.event_key NOT LIKE '%:firing' AND ( NEW.source IN ( 'financial-alerts-backfill', 'financial-alerts-updates',
            'drift-incidents-backfill', 'drift-incidents-updates', 'drift-incident-events-backfill', 'engine-alerts-backfill',
            'engine-alerts-updates', 'alertmanager', 'club-arena.post-deploy-e2e', 'club-arena.deploy-monitoring', 'workers.deploy-error-poll',
            'worldhub.deploy-monitor', 'engine-crash-alarm', 'workers.scraper-watchdog', 'horse-exposure-watch', 'host-heartbeat' )
          OR jsonb_typeof(NEW.payload -> 'resolves_event_ids') = 'array' OR jsonb_typeof(NEW.payload -> 'resolves') = 'string'
          OR NEW.event_key LIKE '%:resolved' ) ) EXECUTE FUNCTION public.fn_operational_alert_resolved_twin_closes_firing();
  END IF;
END $replace_twin_trigger$;
CREATE OR REPLACE FUNCTION public.fn_ca_incident_resolution_reaches_the_alerts() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $_$
DECLARE
  v_note text;
  v_state text;
  v_msg text;
  v_resolved_ts timestamptz;
BEGIN
  IF NEW.status <> 'resolved' OR (COALESCE(OLD.status, '') = 'resolved' AND NEW.closure_basis IS NOT DISTINCT FROM OLD.closure_basis) THEN
    RETURN NEW;
  END IF;
  IF COALESCE(NEW.closure_basis = 'aged_out_unverified', false) THEN RETURN NEW;
  END IF;
  v_note := 'Closed with drift incident ' || NEW.id::text || ': ' || COALESCE(NULLIF(NEW.resolution, ''), 'no note given on the incident');
  v_resolved_ts := COALESCE(NEW.resolved_at, clock_timestamp());
  -- Close matching owner-operational-notifications mirrors synchronously.
  UPDATE public.operational_alert_events e SET status = 'resolved', investigation = e.investigation || jsonb_build_object( 'resolution', v_note,
           'root_cause_verified', false, 'source_resolution', jsonb_build_object( 'incident_id', NEW.id, 'resolved_at', NEW.resolved_at,
             'closure_basis', NEW.closure_basis, 'correction_ref', NEW.correction_ref ) ) WHERE e.source = 'owner-operational-notifications'
     AND e.status = 'firing' AND length(btrim(COALESCE(NEW.root_cause, ''))) >= 40 AND NULLIF(btrim(NEW.resolution), '') IS NOT NULL
     AND NEW.correction_ref ~* '^(migration[[:space:]]+[^[:space:]]|PR[[:space:]]*#[0-9]|chip_ledger[[:space:]]+[^[:space:]]|correction:[^[:space:]]|(ruling:|verified:|no-change-needed:)[[:space:]]*[^[:space:]])'
     AND (e.payload -> 'original_notification' ->> 'type') = 'financial_incident'
     AND (e.payload -> 'original_notification' -> 'data' ->> 'incident_id') = NEW.id::text AND CASE
           WHEN pg_input_is_valid(e.payload#>>'{original_notification,created_at}', 'timestamp with time zone')
           THEN (e.payload#>>'{original_notification,created_at}')::timestamptz
                BETWEEN NEW.detected_at AND COALESCE(NEW.resolved_at, clock_timestamp()) ELSE false END;
  -- Close matching drift-incident firing mirrors in operational_alert_events.
  UPDATE public.operational_alert_events o SET status = 'resolved', payload = o.payload || jsonb_build_object( 'resolved_at', v_resolved_ts,
           'resolved_by_incident', NEW.id, 'root_cause_verified', false ) WHERE o.id IN ( SELECT f.id FROM public.operational_alert_events f
      WHERE f.status = 'firing' AND f.source IN ('drift-incidents-backfill', 'drift-incidents-updates', 'drift-incident-events-backfill') AND (
          split_part(f.event_key, ':', 1) = NEW.id::text OR f.payload->>'incident_id' = NEW.id::text
          OR f.payload#>>'{original_event,incident_id}' = NEW.id::text ) FOR UPDATE SKIP LOCKED );
  UPDATE public.financial_alerts f SET resolved = true, resolved_at = now(),
         resolution = COALESCE(NULLIF(f.resolution, '') || ' | ', '') || v_note WHERE NOT COALESCE(f.resolved, false)
     AND f.context->>'incident_id' ~ '^[0-9a-fA-F-]{36}$'
     AND (f.context->>'incident_id')::uuid = NEW.id;
  IF NEW.metadata->>'alert_id' ~ '^[0-9a-fA-F-]{36}$' THEN
    UPDATE public.financial_alerts f SET resolved = true, resolved_at = now(),
           resolution = COALESCE(NULLIF(f.resolution, '') || ' | ', '') || v_note WHERE NOT COALESCE(f.resolved, false)
       AND f.id = (NEW.metadata->>'alert_id')::uuid;
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
  IF v_state IN ('40P01', '40001', '55P03', '57014', '53300') OR NEW.closure_basis = 'operator' THEN RAISE;
  END IF;
  BEGIN
    INSERT INTO public.ca_incident_file_failures (source, dedupe_key, classification, severity, discrepancy, sqlstate, message)
    VALUES ('fn_ca_incident_resolution_reaches_the_alerts', 'propagate:incident->alert:' || NEW.id::text, 'unknown', 'warning', 0, v_state,
            'a resolved incident did not close the alerts echoing it: ' || v_msg);
  EXCEPTION WHEN OTHERS THEN IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN RAISE;
    END IF;
  END;
  RAISE WARNING 'fn_ca_incident_resolution_reaches_the_alerts failed: %', v_msg;
  RETURN NEW;
END $_$;
CREATE OR REPLACE FUNCTION smarter_private.reconcile_stale_operational_alert_mirrors( p_batch_limit integer DEFAULT 500 ) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_lim integer := GREATEST(1, LEAST(COALESCE(p_batch_limit, 500), 2000));
  v_fin integer := 0;
  v_drift integer := 0;
  v_am integer := 0;
  v_eng integer := 0;
  v_twins integer := 0;
  v_streams integer := 0;
BEGIN
  IF to_regclass('public.operational_alert_events') IS NULL THEN RETURN jsonb_build_object('total_resolved', 0);
  END IF;
  BEGIN
    PERFORM pg_catalog.set_config('session_replication_role', 'replica', true);
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM pg_catalog.set_config('synchronous_commit', 'off', true);
  PERFORM pg_catalog.set_config('app.in_operational_alert_twin_close', '1', true);
  BEGIN
    IF to_regclass('public.financial_alerts') IS NOT NULL THEN UPDATE public.operational_alert_events o SET status = 'resolved',
             payload = o.payload || jsonb_build_object('root_cause_verified', false) WHERE o.id IN ( SELECT o2.id
           FROM public.operational_alert_events o2 JOIN public.financial_alerts fa ON fa.id::text = split_part(o2.event_key, ':', 1)
            AND fa.resolved = true WHERE o2.status = 'firing' AND o2.source IN ('financial-alerts-backfill', 'financial-alerts-updates')
          LIMIT v_lim FOR UPDATE OF o2 SKIP LOCKED );
      GET DIAGNOSTICS v_fin = ROW_COUNT;
    END IF;
    IF to_regclass('public.ca_drift_incidents') IS NOT NULL THEN UPDATE public.operational_alert_events o SET status = 'resolved',
             payload = o.payload || jsonb_build_object('root_cause_verified', false) WHERE o.id IN ( SELECT o2.id
           FROM public.operational_alert_events o2 JOIN public.ca_drift_incidents di ON ( di.id::text = split_part(o2.event_key, ':', 1)
               OR di.id::text = o2.payload->>'incident_id' OR di.id::text = o2.payload#>>'{original_event,incident_id}' OR (
                 o2.source = 'owner-operational-notifications' AND o2.payload#>>'{original_notification,data,incident_id}' = di.id::text ) )
            AND (di.status = 'resolved' OR di.resolved_at IS NOT NULL) AND COALESCE(di.closure_basis, '') <> 'aged_out_unverified'
          WHERE o2.status = 'firing' AND o2.source IN ( 'drift-incidents-backfill', 'drift-incidents-updates', 'drift-incident-events-backfill',
              'owner-operational-notifications' ) LIMIT v_lim FOR UPDATE OF o2 SKIP LOCKED );
      GET DIAGNOSTICS v_drift = ROW_COUNT;
    END IF;
    UPDATE public.operational_alert_events f SET status = 'resolved', payload = f.payload || jsonb_build_object('root_cause_verified', false)
     WHERE f.id IN ( SELECT f2.id FROM public.operational_alert_events f2 WHERE f2.source = 'alertmanager' AND f2.status = 'firing' AND EXISTS (
            SELECT 1 FROM public.operational_alert_events r WHERE r.source = 'alertmanager' AND r.status = 'resolved'
               AND r.alertname = f2.alertname AND (r.payload -> 'alert') ->> 'fingerprint' = (f2.payload -> 'alert') ->> 'fingerprint'
               AND COALESCE((f2.payload -> 'alert') ->> 'fingerprint', '') <> '' AND r.received_at >= f2.received_at AND (
                 (f2.payload -> 'alert') ->> 'startsAt' IS NULL OR (r.payload -> 'alert') ->> 'startsAt' IS NULL
                 OR (f2.payload -> 'alert') ->> 'startsAt' <= (r.payload -> 'alert') ->> 'startsAt' ) AND r.id <> f2.id ) LIMIT v_lim
        FOR UPDATE OF f2 SKIP LOCKED );
    GET DIAGNOSTICS v_am = ROW_COUNT;
    UPDATE public.operational_alert_events f SET status = 'resolved', payload = f.payload || jsonb_build_object('root_cause_verified', false)
     WHERE f.id IN ( SELECT f2.id FROM public.operational_alert_events f2 WHERE f2.source IN ('engine-alerts-backfill', 'engine-alerts-updates')
          AND f2.status = 'firing' AND EXISTS ( SELECT 1 FROM public.operational_alert_events r
             WHERE r.source IN ('engine-alerts-backfill', 'engine-alerts-updates') AND r.status = 'resolved' AND r.alertname = f2.alertname
               AND r.id <> f2.id AND (
                 (split_part(f2.event_key, ':', 1) <> '' AND split_part(r.event_key, ':', 1) = split_part(f2.event_key, ':', 1)) OR (
                   NULLIF(btrim(f2.payload #>> '{original_event,labels,engine_alert_episode_id}'), '') IS NOT NULL
                   AND NULLIF(btrim(r.payload #>> '{original_event,labels,engine_alert_episode_id}'), '')
                       = NULLIF(btrim(f2.payload #>> '{original_event,labels,engine_alert_episode_id}'), '') ) OR (
                   NULLIF(btrim(f2.payload #>> '{original_event,fingerprint}'), '') IS NOT NULL
                   AND NULLIF(btrim(r.payload #>> '{original_event,fingerprint}'), '')
                       = NULLIF(btrim(f2.payload #>> '{original_event,fingerprint}'), '')
                   AND COALESCE(r.last_received_at, r.received_at) >= f2.received_at ) ) ) LIMIT v_lim FOR UPDATE OF f2 SKIP LOCKED );
    GET DIAGNOSTICS v_eng = ROW_COUNT;
    UPDATE public.operational_alert_events f SET status = 'resolved', payload = f.payload || jsonb_build_object('root_cause_verified', false)
     WHERE f.id IN ( SELECT f2.id FROM public.operational_alert_events f2 WHERE f2.status = 'firing' AND EXISTS ( SELECT 1
              FROM public.operational_alert_events r WHERE r.source = f2.source AND r.alertname = f2.alertname AND r.status = 'resolved'
               AND r.id <> f2.id AND ( r.event_key = f2.event_key || ':resolved' OR r.payload ->> 'resolves' = f2.event_key OR (
                   jsonb_typeof(r.payload -> 'resolves_event_ids') = 'array' AND r.payload -> 'resolves_event_ids' @> to_jsonb(f2.id) ) OR (
                   jsonb_typeof(r.payload -> 'resolves_event_ids') = 'array' AND r.payload -> 'resolves_event_ids' @> to_jsonb(f2.id::text) ) ) )
        LIMIT v_lim FOR UPDATE OF f2 SKIP LOCKED );
    GET DIAGNOSTICS v_twins = ROW_COUNT;
    UPDATE public.operational_alert_events f SET status = 'resolved', payload = f.payload || jsonb_build_object('root_cause_verified', false)
     WHERE f.id IN ( SELECT f2.id FROM public.operational_alert_events f2 WHERE f2.status = 'firing' AND f2.source IN (
            'club-arena.post-deploy-e2e', 'club-arena.deploy-monitoring', 'workers.deploy-error-poll', 'worldhub.deploy-monitor',
            'engine-crash-alarm', 'workers.scraper-watchdog', 'horse-exposure-watch', 'host-heartbeat' ) AND EXISTS ( SELECT 1
              FROM public.operational_alert_events r WHERE r.source = f2.source AND r.alertname = f2.alertname AND r.status = 'resolved'
               AND r.id <> f2.id AND COALESCE(r.last_received_at, r.received_at) >= f2.received_at ) LIMIT v_lim FOR UPDATE OF f2 SKIP LOCKED );
    GET DIAGNOSTICS v_streams = ROW_COUNT;
    PERFORM pg_catalog.set_config('app.in_operational_alert_twin_close', '', true);
  EXCEPTION WHEN OTHERS THEN PERFORM pg_catalog.set_config('app.in_operational_alert_twin_close', '', true);
    RAISE;
  END;
  RETURN jsonb_build_object( 'financial_resolved', v_fin, 'drift_resolved', v_drift, 'alertmanager_resolved', v_am,
    'engine_alerts_resolved', v_eng, 'explicit_twins_resolved', v_twins, 'single_stream_resolved', v_streams,
    'total_resolved', v_fin + v_drift + v_am + v_eng + v_twins + v_streams );
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.reconcile_stale_operational_alert_mirrors(integer) FROM PUBLIC, anon, authenticated, service_role;
-- Wall-clock-bounded 4.5s install-time reconciliation pass; remaining rows
-- drain automatically off-peak through hourly fn_ca_prune_operational_telemetry.
DO $drain_stale_alert_mirrors$
DECLARE
  v_deadline timestamptz := clock_timestamp() + interval '4500 milliseconds';
  v_pass integer := 0;
  v_res jsonb;
BEGIN
  WHILE v_pass < 10 AND clock_timestamp() < v_deadline LOOP v_pass := v_pass + 1;
    v_res := smarter_private.reconcile_stale_operational_alert_mirrors(500);
    EXIT WHEN COALESCE((v_res->>'total_resolved')::integer, 0) = 0;
  END LOOP;
END $drain_stale_alert_mirrors$;
-- ---------------------------------------------------------------------------
-- 5. Mandatory Bounded Unwound Runtime Function Probes
-- ---------------------------------------------------------------------------
-- @probe-for: smarter_private.fn_record_tournament_break_resumption
DO $probe_break_resumption$
DECLARE
  v_tid uuid := '00000000-0000-4000-8000-000000000099'::uuid;
  v_ts timestamptz := '2026-12-24T04:00:00Z'::timestamptz;
BEGIN
  PERFORM smarter_private.fn_record_tournament_break_resumption( v_tid, v_ts - interval '60 seconds', v_ts );
  IF NOT EXISTS ( SELECT 1 FROM public.ca_tournament_break_resumptions r WHERE r.tournament_id = v_tid AND r.last_break_ended_at = v_ts ) THEN
    RAISE EXCEPTION 'fn_record_tournament_break_resumption probe row missing';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_break_resumption$;
-- @probe-for: public.fn_ca_hand_gap_unintended_delay
DO $probe_p7_hand_gap$
BEGIN
  PERFORM * FROM public.fn_ca_hand_gap_unintended_delay(clock_timestamp(), 5) LIMIT 1;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_p7_hand_gap$;
-- @probe-for: smarter_private.reliability_runbook_hand_gap_classification
DO $probe_p7_runbook_gap$
DECLARE
  v_res jsonb;
BEGIN
  v_res := smarter_private.reliability_runbook_hand_gap_classification( '00000000-0000-4000-8000-000000000000'::uuid, true,
    '{"max_alerts_per_attempt": 1}'::jsonb, clock_timestamp() );
  IF v_res IS NULL OR NOT (v_res ? 'alerts') THEN RAISE EXCEPTION 'reliability_runbook_hand_gap_classification probe failed: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_p7_runbook_gap$;
-- @probe-for: public.fn_ca_felt_latency
DO $probe_p7_felt_latency$
BEGIN
  PERFORM * FROM public.fn_ca_felt_latency(clock_timestamp() - interval '5 minutes', clock_timestamp()) LIMIT 1;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_p7_felt_latency$;
-- @probe-for: smarter_private.fn_engine_f06_lane
DO $probe_p7_f06_lane$
BEGIN
  BEGIN
    PERFORM smarter_private.fn_engine_f06_lane('allocate_hand_number', '{}'::jsonb, '{}'::jsonb);
    RAISE EXCEPTION 'fn_engine_f06_lane must forbid non-lane session_user';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_p7_f06_lane$;
COMMIT;
