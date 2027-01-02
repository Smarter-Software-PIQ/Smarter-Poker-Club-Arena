-- 20270102111139_the_league_audit_calls_a_losing_arm_a_live_layer_only_when_t.sql
--
-- THE LEAGUE AUDIT CALLS A LOSING ARM A LIVE LAYER ONLY WHEN THE SWITCH IS ON
--
-- What was wrong: both league sections of the nightly horse audit read a
-- significant negative as "a strategy layer is losing money" (critical) without
-- asking whether any live Horse runs it. Most cards now measure a CANDIDATE: arm A
-- adds one option to arm B's brain, and the option is off in production. The
-- audit of 2027-01-01 raised 12 league criticals; 11 were for eight options no Horse
-- runs, and the one live option among them (omahaRiverMediumBetStrongHandCalls)
-- was lost in the list. The only exemption was a hand-kept list of six names.
--
-- What this does:
--   1. fn_league_arm_not_live(matchup, on): the options a card's arm A adds, when
--      EVERY one of them is off in ca_horse_style_switch (the live authority; no row
--      is the release default, and arm B without the key is that default). NULL
--      means live or not provable, and the finding stays critical.
--   2. Both league sections report a not-live candidate as info, under its own code.
-- Measurements, verdicts and every other finding are unchanged. A past day re-run
-- reads today's switch, not that day's.
--
-- @replaces-md5: public.fn_audit_league_pooled_findings(date)=a09c3c73bd0b09c1a3212c867725f201
-- @replaces-md5: public.fn_run_horse_daily_audit(date)=b98b318b2960dab6ba36f148fbe8cb3a
-- @live-proof: SELECT md5(pg_get_functiondef('public.fn_audit_league_pooled_findings(date)'::regprocedure)) = '8bfb7bcb868d5eef2d27dee375f7ee26' AND md5(pg_get_functiondef('public.fn_run_horse_daily_audit(date)'::regprocedure)) = 'c3ddeac023892f4270fb067c57e790bb' AND to_regprocedure('public.fn_league_arm_not_live(text,date)') IS NOT NULL
--
-- ROLLBACK: remove the two blocks marked LEAGUE_ARM_NOT_LIVE_20270102, then drop
-- fn_league_arm_not_live.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_audit_league_pooled_findings(date)'::regprocedure)) IS DISTINCT FROM 'a09c3c73bd0b09c1a3212c867725f201'
     OR md5(pg_get_functiondef('public.fn_run_horse_daily_audit(date)'::regprocedure)) IS DISTINCT FROM 'b98b318b2960dab6ba36f148fbe8cb3a' THEN
    RAISE EXCEPTION 'league-arm-not-live: an audit function changed since it was read';
  END IF;
END $pre$;

CREATE FUNCTION public.fn_league_arm_not_live(p_matchup text, p_on date)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH card AS (
    SELECT r.config_a AS a, r.config_b AS b
      FROM public.horse_league_results r
     WHERE r.matchup = p_matchup AND r.run_date <= p_on AND r.status = 'measured'
     ORDER BY r.run_date DESC
     LIMIT 1
  )
  SELECT CASE
           WHEN count(*) > 0
            AND bool_and(c.a -> k.key = 'true'::jsonb
                         AND NOT c.b ? k.key
                         AND coalesce(s.state, 'off') IN ('off', 'shadow'))
            AND NOT EXISTS (SELECT 1 FROM card c2, jsonb_object_keys(c2.b) bk WHERE NOT c2.a ? bk)
           THEN string_agg(k.key, ', ' ORDER BY k.key)
         END
    FROM card c
   CROSS JOIN LATERAL jsonb_object_keys(c.a) AS k(key)
    LEFT JOIN public.ca_horse_style_switch s ON s.option = k.key
   WHERE c.a -> k.key IS DISTINCT FROM c.b -> k.key;
$function$;
REVOKE ALL ON FUNCTION public.fn_league_arm_not_live(text, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_league_arm_not_live(text, date) TO service_role;

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_audit_league_pooled_findings(date)'::regprocedure);
  v_old text := $o$      else
        v := v || jsonb_build_object(
          'severity', 'critical', 'category', 'gto', 'code', 'league_layer_negative_pooled',$o$;
  v_new text := $n$      elsif public.fn_league_arm_not_live(r.matchup, r.newest_run) is not null then
        -- LEAGUE_ARM_NOT_LIVE_20270102: arm A adds an option no live horse runs.
        v := v || jsonb_build_object(
          'severity', 'info', 'category', 'gto', 'code', 'league_candidate_negative_pooled',
          'title', 'Pooled over ' || r.runs || ' run(s): candidate ' || r.matchup || ' is NEGATIVE at ' || r.bb100 || ' bb/100 and is not live',
          'evidence', jsonb_build_object('matchup', r.matchup, 'bb100', r.bb100, 'stderr', r.stderr,
                                         'runs', r.runs, 'hands', r.hands, 'newest_run', r.newest_run,
                                         'options_not_live', public.fn_league_arm_not_live(r.matchup, r.newest_run)),
          'recommendation', 'The option switch does not run this option for any horse, so it costs the live fleet nothing. Keep it off. Nothing to ablate.'
        );
      else
        v := v || jsonb_build_object(
          'severity', 'critical', 'category', 'gto', 'code', 'league_layer_negative_pooled',$n$;
BEGIN
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'league-arm-not-live: the pooled critical is not written exactly once';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
  IF md5(pg_get_functiondef('public.fn_audit_league_pooled_findings(date)'::regprocedure)) IS DISTINCT FROM '8bfb7bcb868d5eef2d27dee375f7ee26' THEN
    RAISE EXCEPTION 'league-arm-not-live: fn_audit_league_pooled_findings is not the expected body';
  END IF;
END $edit$;

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_run_horse_daily_audit(date)'::regprocedure);
  v_old text := $o$    if r.bb100 < 0 and abs(r.bb100) > 2 * r.stderr and coalesce(r.hands, 0) >= 1000 then
$o$;
  v_new text := $n$    if r.bb100 < 0 and abs(r.bb100) > 2 * r.stderr and coalesce(r.hands, 0) >= 1000
       and r.matchup not in ('hu_v16_overlay','v16_hu_overlay_6max')
       and public.fn_league_arm_not_live(r.matchup, p_day + 1) is not null then
      -- LEAGUE_ARM_NOT_LIVE_20270102: arm A adds an option no live horse runs.
      v_findings := v_findings || jsonb_build_object('severity','info','category','gto','code','league_candidate_negative',
        'title','League candidate ' || r.matchup || ' resolves NEGATIVE and is not live',
        'evidence', jsonb_build_object('matchup',r.matchup,'bb100',r.bb100,'stderr',r.stderr,
                                       'options_not_live',public.fn_league_arm_not_live(r.matchup, p_day + 1)),
        'recommendation','The option switch does not run this option for any horse, so it costs the live fleet nothing. Keep it off. Nothing to ablate.');
    elsif r.bb100 < 0 and abs(r.bb100) > 2 * r.stderr and coalesce(r.hands, 0) >= 1000 then
$n$;
BEGIN
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'league-arm-not-live: the nightly league verdict is not written exactly once';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
  IF md5(pg_get_functiondef('public.fn_run_horse_daily_audit(date)'::regprocedure)) IS DISTINCT FROM 'c3ddeac023892f4270fb067c57e790bb' THEN
    RAISE EXCEPTION 'league-arm-not-live: fn_run_horse_daily_audit is not the expected body';
  END IF;
END $edit$;

-- @probe-exempt: public.fn_run_horse_daily_audit it writes the audit row and runs up to 60 s; its edit calls the helper probed below
-- @probe-for: public.fn_audit_league_pooled_findings
DO $probe$
DECLARE
  v jsonb;
  v_live text;
BEGIN
  INSERT INTO public.horse_league_results (run_date, matchup, hands, bb100, stderr, config_a, config_b)
  VALUES ('2000-01-01', 'zz_probe_candidate', 12000, -9, 1, '{"zzProbeKept": true, "zzProbeNew": true}', '{"zzProbeKept": true}'),
         ('2000-01-01', 'zz_probe_ablation',  12000, -9, 1, '{}', '{"zzProbeLayer": false}');

  IF public.fn_league_arm_not_live('zz_probe_candidate', '2000-01-01') IS DISTINCT FROM 'zzProbeNew' THEN
    RAISE EXCEPTION 'league-arm-not-live: an unlaunched candidate was not recognised';
  END IF;
  IF public.fn_league_arm_not_live('zz_probe_ablation', '2000-01-01') IS NOT NULL
     OR public.fn_league_arm_not_live('zz_probe_absent', '2000-01-01') IS NOT NULL THEN
    RAISE EXCEPTION 'league-arm-not-live: a live layer or an unknown card was called not live';
  END IF;

  -- a copy of the schema holds no switch rows, so this arm runs where there are some
  SELECT s.option INTO v_live FROM public.ca_horse_style_switch s WHERE s.state = 'on' ORDER BY s.option LIMIT 1;
  IF v_live IS NOT NULL THEN
    INSERT INTO public.horse_league_results (run_date, matchup, hands, bb100, stderr, config_a, config_b)
    VALUES ('2000-01-01', 'zz_probe_live', 12000, -9, 1, jsonb_build_object(v_live, true), '{}');
    IF public.fn_league_arm_not_live('zz_probe_live', '2000-01-01') IS NOT NULL THEN
      RAISE EXCEPTION 'league-arm-not-live: an option switched on was called not live';
    END IF;
  END IF;

  v := public.fn_audit_league_pooled_findings('2000-01-01');
  IF NOT v @> '[{"severity": "info", "code": "league_candidate_negative_pooled", "evidence": {"matchup": "zz_probe_candidate", "options_not_live": "zzProbeNew"}}]'
     OR NOT v @> '[{"severity": "critical", "code": "league_layer_negative_pooled", "evidence": {"matchup": "zz_probe_ablation"}}]' THEN
    RAISE EXCEPTION 'league-arm-not-live: the pooled section answered %', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
