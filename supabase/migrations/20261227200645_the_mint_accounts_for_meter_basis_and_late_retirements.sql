-- Reconstruct the missing meter intervals without changing a snapshot,
-- the register, the chip journal, player balances or policy.
-- @replaces-md5: public.fn_ca_mint_overview()=50741088d5a5f4a1c139bd5899052180
-- @replaces-md5: public.fn_ca_mint_register_vs_supply()=8477551f2e21472efe6783f34efa7c72
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_mint_meter_history(timestamptz,timestamptz)'::regprocedure)) = '7209d3afda7c1358ac092f549957ebe6'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_mint_overview()'::regprocedure)) = 'a7564eafcfe76e0d9fad504e852a01ee'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_mint_register_vs_supply()'::regprocedure)) = 'cd8aaf7d0f6783811e31d33b975bcc69'
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';
DO $guard$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_mint_overview()'::regprocedure)) IS DISTINCT FROM '50741088d5a5f4a1c139bd5899052180' THEN
    RAISE EXCEPTION 'Mint reader changed since review: public.fn_ca_mint_overview()';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_mint_register_vs_supply()'::regprocedure)) IS DISTINCT FROM '8477551f2e21472efe6783f34efa7c72' THEN
    RAISE EXCEPTION 'Mint reader changed since review: public.fn_ca_mint_register_vs_supply()';
  END IF;
END;
$guard$;

CREATE OR REPLACE FUNCTION public.fn_ca_mint_meter_history(p_base timestamp with time zone, p_meter timestamp with time zone)
 RETURNS TABLE(recorded numeric, transition_net numeric, transitions jsonb, legacy_burn numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH readings AS MATERIALIZED (
    SELECT s.taken_at, s.total, s.unexplained, s.basis_version,
           s.mint_since_prev, s.burn_since_prev, s.late_mint, s.late_burn,
           s.restated_burn,
           lag(s.taken_at) OVER ordered AS lower_cut,
           lag(s.basis_version) OVER ordered AS previous_basis,
           lag(s.total) OVER ordered AS previous_total
      FROM public.ca_supply_snapshots s
     WHERE s.taken_at <= p_meter
    WINDOW ordered AS (ORDER BY s.taken_at)
  ),
  -- The meter deliberately suppressed one reading at each basis change.
  -- Keep the entire unclassified movement there visible, net of actual
  -- issuance and retirement, including legs recognized one cut late.
  transitions AS (
    SELECT taken_at, basis_version,
           total - previous_total - mint_since_prev + burn_since_prev
              - coalesce(late_mint,0) + coalesce(late_burn,0) AS movement
      FROM readings
     WHERE lower_cut >= p_base AND unexplained IS NULL
       AND basis_version IS NOT NULL AND basis_version IS DISTINCT FROM previous_basis
  ),
  -- Before the adjacent-reading lookback, these cuts understated burns.
  -- Audit inputs, not offsets. Recheck each original reading against its
  -- complete settled window via the register's covering index. A changed
  -- reading, different journal aggregate or restatement stays unmatched.
  audited(cut, legs, original, settled) AS (
    VALUES
      ('2026-09-18 22:05:00.825901+00'::timestamptz, 2801, 5344.06, 5348.36),
      ('2026-09-20 23:05:00.180277+00'::timestamptz, 1562, 2121.32, 2125.07),
      ('2026-09-22 14:05:00.878312+00'::timestamptz, 1109, 3115.61, 3116.81),
      ('2026-09-26 17:05:01.232185+00'::timestamptz, 1231, 3991.33, 3994.45),
      ('2026-09-26 18:05:00.281794+00'::timestamptz, 1833, 4093.08, 4093.80),
      ('2026-09-26 19:05:01.084317+00'::timestamptz, 2258, 4645.27, 4648.74),
      ('2026-09-26 21:05:01.465031+00'::timestamptz, 2389, 4444.39, 4445.59),
      ('2026-09-27 01:05:03.882111+00'::timestamptz, 1371, 2761.70, 2762.20),
      ('2026-09-27 06:05:03.671413+00'::timestamptz, 1244, 1202080.88, 1202081.08),
      ('2026-09-27 15:05:01.320776+00'::timestamptz, 825, 601647.91, 601654.11),
      ('2026-09-27 22:05:00.770577+00'::timestamptz, 474, 901320.96, 901322.16),
      ('2026-09-28 07:05:00.895372+00'::timestamptz, 1119, 3383.10, 3385.10),
      ('2026-09-28 12:05:00.548332+00'::timestamptz, 1158, 2493.53, 2495.93),
      ('2026-09-28 13:05:00.263842+00'::timestamptz, 1028, 2091.98, 2101.98),
      ('2026-09-28 17:05:07.733949+00'::timestamptz, 708, 1101370.77, 1101371.25),
      ('2026-09-29 04:05:02.791461+00'::timestamptz, 1364, 1202721.07, 1202722.07),
      ('2026-09-29 18:05:02.247331+00'::timestamptz, 1973, 603971.65, 603972.85),
      ('2026-09-29 22:05:00.887881+00'::timestamptz, 5008, 610326.47, 610326.95),
      ('2026-09-30 02:05:00.368738+00'::timestamptz, 2368, 5166.77, 5168.77),
      ('2026-09-30 09:05:04.89309+00'::timestamptz, 1336, 3643.37, 3643.90),
      ('2026-09-30 10:05:02.468273+00'::timestamptz, 1374, 3704.44, 3728.44),
      ('2026-09-30 12:05:01.515365+00'::timestamptz, 1329, 303161.11, 303163.11),
      ('2026-09-30 14:05:00.897218+00'::timestamptz, 1205, 602580.46, 602585.46),
      ('2026-09-30 21:05:00.609786+00'::timestamptz, 2144, 4398.59, 4401.09),
      ('2026-10-01 00:05:00.74565+00'::timestamptz, 2101, 304432.72, 304456.72),
      ('2026-10-01 10:05:00.900273+00'::timestamptz, 1452, 3829.99, 3830.71),
      ('2026-10-01 12:05:01.02261+00'::timestamptz, 1247, 3157.97, 3158.45),
      ('2026-10-01 19:05:00.980649+00'::timestamptz, 2103, 603876.67, 603876.77),
      ('2026-10-01 20:05:00.546708+00'::timestamptz, 2329, 203979.65, 204003.65),
      ('2026-10-02 00:05:01.62621+00'::timestamptz, 4321, 207968.89, 207992.89),
      ('2026-10-02 02:05:05.364351+00'::timestamptz, 2585, 404166.15, 404167.15)
  ), matched AS (
    SELECT r.taken_at, j.settled - r.burn_since_prev AS omitted
      FROM audited a JOIN readings r ON r.taken_at = a.cut
      CROSS JOIN LATERAL (
        SELECT count(*) FILTER (WHERE m.action = 'burn') AS n,
               sum(m.amount) FILTER (WHERE m.action = 'burn') AS settled
          FROM public.ca_mint_ledger m
         WHERE m.asset = 'chips'
           AND m.created_at > r.lower_cut AND m.created_at <= r.taken_at
      ) j
     WHERE r.taken_at > p_base AND r.lower_cut >= p_base
       AND r.late_burn IS NULL AND r.restated_burn IS NULL
       AND r.burn_since_prev = a.original AND j.n = a.legs AND j.settled = a.settled
  )
  SELECT coalesce(sum(r.unexplained),0) AS recorded,
         (SELECT coalesce(sum(movement),0) FROM transitions) AS transition_net,
         (SELECT coalesce(jsonb_agg(jsonb_build_object('cut', taken_at, 'basis', basis_version,
                  'net_change', round(movement,2)) ORDER BY taken_at),'[]'::jsonb) FROM transitions) AS transitions,
         (SELECT coalesce(sum(omitted),0) FROM matched) AS legacy_burn
    FROM readings r WHERE r.taken_at > p_base;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_mint_meter_history(timestamptz,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_mint_meter_history(timestamptz,timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_mint_overview()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_rec record; v_group record; v_drec record;
  v_players numeric; v_holders bigint; v_house numeric; v_meter numeric;
  v_taken timestamptz; v_supply numeric; v_drift numeric; v_history record;
  v_pol public.ca_mint_policy%ROWTYPE; v_base timestamptz; v_dbase timestamptz;

BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT EXISTS (SELECT 1 FROM public.profiles p
                      WHERE p.id = v_actor AND p.role IN ('admin', 'god')) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'the_mint_is_admin_only');
  END IF;
  SELECT * INTO v_pol FROM public.ca_mint_policy WHERE id = 1;
  SELECT total, taken_at INTO v_supply, v_taken FROM public.ca_supply_snapshots ORDER BY taken_at DESC LIMIT 1;
  SELECT min(created_at) INTO v_base FROM public.ca_mint_ledger WHERE op_id LIKE 'register-opening-baseline:%';
  SELECT min(created_at) INTO v_dbase FROM public.ca_mint_ledger WHERE asset = 'diamonds' AND origin = 'baseline';
  SELECT * INTO v_history FROM public.fn_ca_mint_meter_history(v_base, v_taken);
  v_drift := v_history.recorded + v_history.transition_net + v_history.legacy_burn;

  -- One historical aggregation, then all the projections read its small result.
  -- The original date boundaries differ: issuance is exclusive, the meter inclusive.
  WITH bucket AS MATERIALIZED (
    SELECT asset, origin, action, count(*) n, sum(amount) total,
           count(*) FILTER (WHERE created_at > now() - interval '24 hours') recent_n,
           sum(amount) FILTER (WHERE created_at > now() - interval '24 hours') recent,
           sum(amount) FILTER (WHERE created_at > CASE WHEN asset = 'chips' THEN v_base ELSE v_dbase END) since_base,
           sum(amount) FILTER (WHERE asset = 'chips' AND created_at <= v_taken) at_meter,
           sum(amount) FILTER (WHERE asset = 'chips' AND created_at <= v_taken
                               AND op_id LIKE 'register-opening-baseline-correction:%') correction
      FROM public.ca_mint_ledger
     GROUP BY asset, origin, action
  )
  SELECT coalesce(sum(n),0) operations,
         coalesce(sum(CASE WHEN action = 'mint' THEN total ELSE -total END) FILTER (WHERE asset = 'chips'),0) chips,
         coalesce(sum(CASE WHEN action = 'mint' THEN total ELSE -total END) FILTER (WHERE asset = 'diamonds'),0) diamonds,
         coalesce(sum(CASE WHEN action = 'mint' THEN at_meter ELSE -at_meter END),0) at_meter,
         coalesce(sum(CASE WHEN action = 'mint' THEN -correction ELSE correction END),0) correction,
         coalesce(sum(recent) FILTER (WHERE asset = 'chips' AND action = 'mint' AND origin <> 'baseline'),0) chips_mint_recent,
         coalesce(sum(since_base) FILTER (WHERE asset = 'chips' AND action = 'mint' AND origin <> 'baseline'),0) chips_mint_since_base,
         coalesce(sum(recent) FILTER (WHERE asset = 'chips' AND action = 'burn' AND origin <> 'baseline'),0) chips_burn_recent,
         coalesce(sum(since_base) FILTER (WHERE asset = 'chips' AND action = 'burn' AND origin <> 'baseline'),0) chips_burn_since_base,
         coalesce(sum(recent) FILTER (WHERE asset = 'diamonds' AND action = 'mint' AND origin <> 'baseline'),0) diamonds_mint_recent,
         coalesce(sum(since_base) FILTER (WHERE asset = 'diamonds' AND action = 'mint' AND origin <> 'baseline'),0) diamonds_mint_since_base,
         coalesce(sum(recent) FILTER (WHERE asset = 'diamonds' AND action = 'burn' AND origin <> 'baseline'),0) diamonds_burn_recent,
         coalesce(sum(since_base) FILTER (WHERE asset = 'diamonds' AND action = 'burn' AND origin <> 'baseline'),0) diamonds_burn_since_base,
         coalesce(jsonb_agg(jsonb_build_object('origin',origin,'asset',asset,'action',action,
           'operations',n,'amount',total) ORDER BY asset,origin,action),'[]'::jsonb) all_origins,
         coalesce(jsonb_agg(jsonb_build_object('origin',origin,'action',action,'operations',n,'amount',total)
           ORDER BY action,total DESC,origin) FILTER (WHERE asset = 'diamonds' AND origin <> 'baseline'),'[]'::jsonb) diamond_origins,
         coalesce(jsonb_agg(jsonb_build_object('origin',origin,'action',action,'operations',recent_n,'amount',recent)
           ORDER BY action,recent DESC,origin) FILTER (WHERE asset = 'diamonds' AND recent_n > 0),'[]'::jsonb) diamond_recent
    INTO v_group FROM bucket;

  SELECT CASE WHEN v_taken IS NOT NULL THEN round(v_group.chips,2) END register_net,
         CASE WHEN v_taken IS NOT NULL THEN round(v_group.at_meter,2) END register_net_at_meter,
         round(v_supply,2) meter_total, v_taken meter_taken_at,
         round(v_supply-v_group.at_meter,2) difference,
         CASE WHEN v_taken IS NOT NULL THEN round(v_drift+v_group.correction,2) END unexplained_since_baseline
    INTO v_rec;
  SELECT coalesce(sum(diamonds),0), count(*) FILTER (WHERE diamonds > 0)
    INTO v_players, v_holders FROM public.profiles;
  SELECT coalesce(sum(balance),0) INTO v_house FROM public.ca_diamond_house;
  v_meter := v_players + v_house + public.fn_ca_arena_diamonds();
  SELECT round(v_group.diamonds,2) register_net, round(v_meter,2) meter_total,
         round(v_players,2) player_diamonds, round(v_house,2) house_diamonds,
         round(v_meter-v_group.diamonds,2) difference INTO v_drec;

  RETURN jsonb_build_object(
    'ok', true,
    'chips_issued',      v_group.chips,
    'diamonds_issued',   v_group.diamonds,
    'mint_operations',   v_group.operations,
    'club_treasuries',   (SELECT COALESCE(SUM(COALESCE(chip_treasury, 0)), 0) FROM public.clubs),
    'union_banks',       (SELECT COALESCE(SUM(COALESCE(chip_balance, 0)), 0) FROM public.union_wallets),
    'member_wallets',    (SELECT COALESCE(SUM(COALESCE(chip_balance, 0)), 0) FROM public.club_members),
    'chips_on_the_felt', (SELECT COALESCE(SUM(COALESCE(stack, 0)), 0) FROM public.table_seats WHERE left_at IS NULL),
    'diamonds_held',     v_players,
    'diamond_holders',   v_holders,
    'reconciliation', jsonb_build_object(
      'register_net',               v_rec.register_net,
      'register_net_at_meter',      v_rec.register_net_at_meter,
      'meter_total',                v_rec.meter_total,
      'meter_taken_at',             v_rec.meter_taken_at,
      'meter_age_seconds',          extract(epoch FROM (now() - v_rec.meter_taken_at))::int,
      'difference',                 v_rec.difference,
      'unexplained_since_baseline', v_rec.unexplained_since_baseline,
      'baseline_at',                v_base,
      'recorded_drift',            round(v_history.recorded,2),
      'basis_transitions',         v_history.transitions,
      'legacy_late_burn',          round(v_history.legacy_burn,2),
      'baseline_correction',       round(v_group.correction,2),
      'balanced',                   (v_rec.difference = v_rec.unexplained_since_baseline)),
    'issuance', jsonb_build_object(
      'issued_since_baseline',  v_group.chips_mint_since_base,
      'retired_since_baseline', v_group.chips_burn_since_base,
      'issued_24h',             v_group.chips_mint_recent,
      'retired_24h',            v_group.chips_burn_recent),
    'diamonds', jsonb_build_object(
      'register_net',     v_drec.register_net,
      'meter_total',      v_drec.meter_total,
      'player_diamonds',  v_drec.player_diamonds,
      'house_diamonds',   v_drec.house_diamonds,
      'difference',       v_drec.difference,
      'balanced',         (v_drec.difference = 0),
      'baseline_at',      v_dbase,
      'issued_24h',       v_group.diamonds_mint_recent,
      'retired_24h',      v_group.diamonds_burn_recent,
      'issued_since_baseline',  v_group.diamonds_mint_since_base,
      'retired_since_baseline', v_group.diamonds_burn_since_base,
      'headroom_24h',     v_pol.rolling_24h_cap_diamonds - public.fn_ca_mint_issued_24h('diamonds'),
      'by_origin_24h', v_group.diamond_recent,
      'by_origin', v_group.diamond_origins),
    'policy', jsonb_build_object(
      'per_operation_cap_chips',    v_pol.per_operation_cap_chips,
      'rolling_24h_cap_chips',      v_pol.rolling_24h_cap_chips,
      'per_operation_cap_diamonds', v_pol.per_operation_cap_diamonds,
      'rolling_24h_cap_diamonds',   v_pol.rolling_24h_cap_diamonds,
      'headroom_24h_chips',         v_pol.rolling_24h_cap_chips - v_group.chips_mint_recent,
      'note',                       v_pol.note,
      'updated_at',                 v_pol.updated_at),
    'by_origin', v_group.all_origins
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_mint_overview() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_mint_overview() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_mint_register_vs_supply()
 RETURNS TABLE(register_net numeric, register_net_at_meter numeric, meter_total numeric, meter_taken_at timestamp with time zone, difference numeric, unexplained_since_baseline numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH s AS (SELECT total, taken_at FROM public.ca_supply_snapshots ORDER BY taken_at DESC LIMIT 1),
       r AS (SELECT COALESCE(SUM(CASE WHEN action = 'mint' THEN amount ELSE -amount END), 0) AS net FROM public.ca_mint_ledger WHERE asset = 'chips'),
       ra AS (SELECT COALESCE(SUM(CASE WHEN m.action = 'mint' THEN m.amount ELSE -m.amount END), 0) AS net
                FROM public.ca_mint_ledger m, s WHERE m.asset = 'chips' AND m.created_at <= s.taken_at),
       b AS (SELECT min(created_at) AS at FROM public.ca_mint_ledger WHERE op_id LIKE 'register-opening-baseline:%'),
       u AS (SELECT h.recorded + h.transition_net + h.legacy_burn AS drift
               FROM b, s, LATERAL public.fn_ca_mint_meter_history(b.at, s.taken_at) h),
       -- A baseline correction re-sizes the register to a meter whose definition
       -- changed; it is neither issuance nor drift, so it is added back here.
       c AS (SELECT COALESCE(SUM(CASE WHEN m.action = 'mint' THEN -m.amount ELSE m.amount END), 0) AS corr
               FROM public.ca_mint_ledger m, s WHERE m.asset = 'chips' AND m.op_id LIKE 'register-opening-baseline-correction:%' AND m.created_at <= s.taken_at)
  SELECT round(r.net, 2), round(ra.net, 2), round(s.total, 2), s.taken_at, round(s.total - ra.net, 2), round(u.drift + c.corr, 2) FROM r, ra, s, u, c;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_mint_register_vs_supply() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_mint_register_vs_supply() TO service_role;

DO $verify$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_mint_meter_history(timestamptz,timestamptz)'::regprocedure)) IS DISTINCT FROM '7209d3afda7c1358ac092f549957ebe6' THEN
    RAISE EXCEPTION 'Unexpected installed definition: public.fn_ca_mint_meter_history(timestamptz,timestamptz)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_mint_overview()'::regprocedure)) IS DISTINCT FROM 'a7564eafcfe76e0d9fad504e852a01ee' THEN
    RAISE EXCEPTION 'Unexpected installed definition: public.fn_ca_mint_overview()';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_mint_register_vs_supply()'::regprocedure)) IS DISTINCT FROM 'cd8aaf7d0f6783811e31d33b975bcc69' THEN
    RAISE EXCEPTION 'Unexpected installed definition: public.fn_ca_mint_register_vs_supply()';
  END IF;
END;
$verify$;

-- @probe-for: public.fn_ca_mint_meter_history
DO $probe$
DECLARE h record;
BEGIN
  SELECT * INTO h FROM public.fn_ca_mint_meter_history(now(),now());
  IF h.recorded <> 0 OR h.transition_net <> 0 OR h.legacy_burn <> 0 OR h.transitions <> '[]'::jsonb THEN
    RAISE EXCEPTION 'Empty reconciliation interval was not empty';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- This SQL reader aggregates the entire register. Check its contract and
-- grants here without scanning a live ledger under the DDL transaction.
-- mintOverview.pg.test.ts executes the actual reader against both revisions.
DO $contract$
BEGIN
  IF pg_get_function_result('public.fn_ca_mint_register_vs_supply()'::regprocedure)
     IS DISTINCT FROM 'TABLE(register_net numeric, register_net_at_meter numeric, meter_total numeric, meter_taken_at timestamp with time zone, difference numeric, unexplained_since_baseline numeric)'
     OR has_function_privilege('authenticated','public.fn_ca_mint_register_vs_supply()','execute')
     OR has_function_privilege('anon','public.fn_ca_mint_register_vs_supply()','execute')
     OR NOT has_function_privilege('service_role','public.fn_ca_mint_register_vs_supply()','execute') THEN
    RAISE EXCEPTION 'Unexpected register reader contract or grants';
  END IF;
END;
$contract$;

-- @probe-for: public.fn_ca_mint_overview
DO $probe$
DECLARE result jsonb;
BEGIN
  SELECT public.fn_ca_mint_overview() INTO result;
  IF result IS DISTINCT FROM '{"ok":false,"reason":"the_mint_is_admin_only"}'::jsonb THEN
    RAISE EXCEPTION 'Unexpected overview access';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
