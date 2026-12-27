-- Keep the register, supply and issuance projections on one historical aggregation.
-- Existing snapshot and baseline cutoffs differ intentionally. Preserve the existing ACL.
-- @replaces-md5: public.fn_ca_mint_overview()=45d5d16b6ca76f4c55a74bf859f693a2
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_mint_overview()'::regprocedure)) = '50741088d5a5f4a1c139bd5899052180'
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';
DO $guard$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_mint_overview()'::regprocedure)) IS DISTINCT FROM '45d5d16b6ca76f4c55a74bf859f693a2' THEN
    RAISE EXCEPTION 'Mint overview changed since review';
  END IF;
END;
$guard$;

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
  v_taken timestamptz; v_supply numeric; v_drift numeric;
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
  SELECT coalesce(sum(unexplained),0) INTO v_drift FROM public.ca_supply_snapshots WHERE taken_at > v_base;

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

REVOKE ALL ON FUNCTION public.fn_ca_mint_overview() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_mint_overview() TO authenticated, service_role;

DO $verify$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_mint_overview()'::regprocedure)) IS DISTINCT FROM '50741088d5a5f4a1c139bd5899052180' THEN
    RAISE EXCEPTION 'Unexpected Mint overview definition';
  END IF;
END;
$verify$;
-- The installer has no operator session. Check the refusal without changing identity.
-- The isolated PostgreSQL test also executes the full authorized reconciliation.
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
