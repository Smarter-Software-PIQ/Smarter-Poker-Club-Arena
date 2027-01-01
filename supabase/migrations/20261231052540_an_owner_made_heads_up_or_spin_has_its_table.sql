-- AN OWNER'S HEADS UP OR SPIN HAS A TABLE TO SIT AT (2026-12-31).
--
-- A Heads Up Sit & Go and a Spin are entered by taking a seat. The engine's own
-- boards are written with their table (fn_create_seat_first_game_atomic). The
-- owner's door wrote only the event, so nobody could ever enter it. On
-- December 30 POW poker's "Nightly sit&go" and "Nightly turbo" sat open with no
-- table and no player. Every club has the same door.
--
-- The door now opens the table in the same transaction, and the games already
-- waiting without one are given theirs. No money moves: entry, rake, launch and
-- payout are the paths the engine's boards already use.
--
-- @replaces-md5: public.fn_create_tournament_governed_legacy(uuid,jsonb)=3d40ead690de9769287475c206341668
-- @live-proof: md5(pg_get_functiondef('public.fn_create_tournament_governed_legacy(uuid,jsonb)'::regprocedure)) = 'df12f37c87990f4dfa9e33894036d0b0' AND md5(pg_get_functiondef('public.fn_ca_open_seat_first_table(uuid)'::regprocedure)) = '5241a13ac0c17f66516b88071743fafb'

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_create_tournament_governed_legacy(uuid,jsonb)'::regprocedure)) <> '3d40ead690de9769287475c206341668' THEN
    RAISE EXCEPTION 'fn_create_tournament_governed_legacy changed since it was read';
  END IF;
  IF to_regprocedure('public.fn_ca_open_seat_first_table(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'fn_ca_open_seat_first_table already exists';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_ca_open_seat_first_table(p_tournament_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_t public.tournaments%ROWTYPE;
  v_level jsonb;
  v_small numeric;
  v_big numeric;
  v_table_id uuid;
BEGIN
  SELECT * INTO v_t FROM public.tournaments WHERE id = p_tournament_id;
  IF NOT FOUND OR v_t.status IS DISTINCT FROM 'REGISTERING'
     OR NOT public.fn_ca_tournament_recorded_seat_first(p_tournament_id, false) THEN
    RETURN NULL;
  END IF;

  SELECT tb.id INTO v_table_id FROM public.tables tb
   WHERE tb.tournament_id = p_tournament_id AND COALESCE(tb.is_deleted, false) = false
     AND tb.status IN ('waiting', 'running')
   LIMIT 1;
  IF v_table_id IS NOT NULL THEN
    RETURN v_table_id;
  END IF;

  v_level := (v_t.blind_structure)::jsonb -> 0;
  v_small := COALESCE(NULLIF(v_level->>'smallBlind', '')::numeric,
    NULLIF(v_level->>'small_blind', '')::numeric, NULLIF(v_level->>'sb', '')::numeric);
  v_big := COALESCE(NULLIF(v_level->>'bigBlind', '')::numeric,
    NULLIF(v_level->>'big_blind', '')::numeric, NULLIF(v_level->>'bb', '')::numeric);
  IF v_small IS NULL OR v_small <= 0 OR v_big IS NULL OR v_big < v_small THEN
    RAISE EXCEPTION 'SEAT_FIRST_CREATE_INVALID_BLINDS' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.tables (
    club_id, tournament_id, name, game_type, game_variant, stakes,
    small_blind, big_blind, min_buy_in, max_buy_in, max_players, current_players, status
  ) VALUES (
    v_t.club_id, p_tournament_id, v_t.name, 'tournament', lower(v_t.game_type),
    v_small::text || '/' || v_big::text,
    v_small, v_big, 0, 0, v_t.max_players, 0, 'waiting'
  ) RETURNING id INTO v_table_id;
  RETURN v_table_id;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_open_seat_first_table(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_open_seat_first_table(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_create_tournament_governed_legacy(p_club_id uuid, p_config jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid          uuid := auth.uid();
  v_id           uuid;
  v_total        numeric;
  v_buy_in       numeric;
  v_fee          numeric;
  v_max_players  int;
  v_min_players  int;
  v_type         text;
  v_variant      text;
  v_start        timestamptz;
  v_payouts      jsonb;
  v_blinds       jsonb;
  v_pct_total    numeric;
  v_is_bounty    boolean;
  v_bounty       numeric;
  v_union_id     uuid;
  v_is_private   boolean;
  v_action_time    int;
  v_table_size     int;
  v_addon_break    int;
  v_early_chips    int;
  v_restart_every  int;
  v_sync_breaks    boolean;
  v_max_rebuys     int;
  v_max_reentries  int;
  v_is_multi_day   boolean;
  v_total_days     int;
  v_mb_min_mult    numeric;
  v_mb_max_mult    numeric;
  v_mb_min_money   numeric := 0;
  v_mb_max_money   numeric := 0;
  v_sat_target     uuid;
  v_sat_seats      int;
  v_unlimited boolean;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_authenticated');
  END IF;

  v_is_private := COALESCE((p_config->>'isPrivate')::boolean, false);
  IF v_is_private THEN
    IF NOT (is_club_admin(p_club_id, v_uid) OR public.fn_can_create_games(p_club_id, v_uid)) THEN
      RETURN jsonb_build_object('success', false, 'error', 'not_authorised');
    END IF;
  ELSIF NOT public.fn_can_create_games(p_club_id, v_uid) THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_authorised');
  END IF;

  -- Keep the database launch boundary aligned with the tournament catalogue.
  -- Authentication and club authority above remain the existing first gates.
  IF p_config IS NOT NULL AND jsonb_typeof(p_config) <> 'object' THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_configuration');
  END IF;
  p_config := jsonb_set(COALESCE(p_config, '{}'::jsonb), '{gameVariant}',
    to_jsonb(upper(btrim(COALESCE(p_config->>'gameVariant', 'NLH')))), true);
  IF p_config->>'gameVariant' NOT IN ('NLH','PLO4','PLO5','PLO6','PLO8','SHORT_DECK','FLH','FLO8') THEN
    RETURN jsonb_build_object('success', false, 'error', 'unsupported_tournament_variant');
  END IF;

  IF lower(COALESCE(p_config->>'type','mtt'))='spin'
     AND p_config->>'gameVariant' NOT IN ('NLH','PLO4','PLO5','PLO6') THEN
    RETURN jsonb_build_object('success', false, 'error', 'unsupported_spin_variant');
  END IF;

  v_unlimited:=public.fn_ca_new_tournament_is_unlimited(
    jsonb_build_object('tournament_type',CASE WHEN p_config->>'type'='sng' THEN 'SNG'
      WHEN p_config->>'type'='spin' THEN 'SPIN' ELSE 'MTT' END,
      'satellite_target_id',NULLIF(p_config->>'satelliteTargetId','')));
  IF v_unlimited AND NULLIF(p_config->>'satelliteTargetId','') IS NOT NULL
     AND COALESCE(p_config->>'type','mtt') IN ('sng','spin') THEN
    RETURN jsonb_build_object('success',false,'error','satellite_requires_scheduled_mtt_config');
  END IF;
  v_total := COALESCE((p_config->>'buyIn')::numeric, 0);
  IF v_total < 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'buy_in_must_not_be_negative');
  END IF;
  IF v_total <> round(v_total) THEN
    RETURN jsonb_build_object('success', false, 'error', 'buy_in_must_be_whole');
  END IF;

  v_fee    := LEAST(v_total, GREATEST(0, trunc(v_total * (CASE WHEN NOT v_unlimited AND COALESCE((p_config->>'maxPlayers')::int, 0) BETWEEN 1 AND 2 THEN 0.05 ELSE 0.1 END) * 100 + 0.000001) / 100));
  v_buy_in := v_total - v_fee;

  v_max_players := CASE WHEN v_unlimited THEN NULL ELSE COALESCE((p_config->>'maxPlayers')::int, 0) END;
  IF NOT v_unlimited AND v_max_players <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'max_players_must_be_positive');
  END IF;
  v_min_players := GREATEST(COALESCE((p_config->>'minPlayers')::int, 3),CASE WHEN v_unlimited THEN 3 ELSE 2 END);
  IF NOT v_unlimited AND v_min_players > v_max_players THEN
    v_min_players := v_max_players;
  END IF;

  v_type := COALESCE(p_config->>'type', 'mtt');
  v_variant := CASE v_type
                 WHEN 'sng' THEN 'sng'
                 WHEN 'spin' THEN 'spin'
                 WHEN 'bounty' THEN 'bounty'
                 WHEN 'progressive_bounty' THEN 'progressive_bounty'
                 WHEN 'mystery_bounty' THEN 'mystery_bounty'
                 WHEN 'satellite' THEN 'satellite'
                 ELSE 'freezeout'
               END;

  IF v_type = 'spin' THEN
    v_fee    := 0;
    v_buy_in := v_total;
  END IF;

  v_blinds  := COALESCE(p_config->'blindStructure', '[]'::jsonb);
  v_payouts := COALESCE(p_config->'payoutStructure', '[]'::jsonb);

  IF jsonb_array_length(v_blinds) = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'blind_structure_required');
  END IF;
  IF jsonb_array_length(v_payouts) = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'payout_structure_required');
  END IF;

  SELECT COALESCE(SUM((e->>'percentage')::numeric), 0) INTO v_pct_total
    FROM jsonb_array_elements(v_payouts) e;
  IF abs(v_pct_total - 100) > 1 THEN
    RETURN jsonb_build_object('success', false, 'error', 'payouts_must_total_100',
                              'detail', v_pct_total);
  END IF;

  IF NOT v_unlimited AND jsonb_array_length(v_payouts) > v_max_players THEN
    RETURN jsonb_build_object('success', false, 'error', 'more_paid_places_than_players');
  END IF;

  v_start := COALESCE((p_config->>'startTime')::timestamptz, now() + interval '1 minute');

  v_is_bounty := v_type IN ('bounty', 'progressive_bounty', 'mystery_bounty');
  v_bounty := COALESCE((p_config->>'bountyAmount')::numeric, 0);
  IF v_is_bounty THEN
    IF v_bounty <= 0 THEN
      RETURN jsonb_build_object('success', false, 'error', 'bounty_amount_required');
    END IF;
    IF v_bounty <> round(v_bounty) THEN
      RETURN jsonb_build_object('success', false, 'error', 'bounty_must_be_whole');
    END IF;
    IF v_buy_in - v_bounty < 0 THEN
      RETURN jsonb_build_object('success', false, 'error', 'bounty_exceeds_buy_in');
    END IF;
  END IF;

  v_action_time := LEAST(60, GREATEST(5,  COALESCE((p_config->>'actionTimeSeconds')::int, 15)));
  v_table_size  := LEAST(10, GREATEST(2,  COALESCE((p_config->>'tableSize')::int, 9)));
  v_addon_break := LEAST(10, GREATEST(1,  COALESCE((p_config->>'addonBreakMinutes')::int, 1)));
  v_sync_breaks := COALESCE((p_config->>'synchronizedBreaks')::boolean, true);

  v_early_chips := COALESCE((p_config->>'earlyBirdChips')::int, 0);
  IF v_early_chips < 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'early_bird_chips_must_not_be_negative');
  END IF;

  v_restart_every := NULLIF(p_config->>'restartEveryMinutes', '')::int;
  -- 10080 = one week (Dan 2026-09-03: MTTs repeat weekly, as a Create Event
  -- checkbox). Was 1440; a day was never long enough for a weekly event.
  IF v_restart_every IS NOT NULL AND (v_restart_every < 5 OR v_restart_every > 10080) THEN
    RETURN jsonb_build_object('success', false, 'error', 'restart_every_minutes_out_of_range');
  END IF;

  v_max_rebuys    := NULLIF(p_config->>'maxRebuys', '')::int;
  v_max_reentries := NULLIF(p_config->>'maxReentries', '')::int;

  v_is_multi_day := COALESCE((p_config->>'isMultiDay')::boolean, false);
  v_total_days   := NULLIF(p_config->>'totalDays', '')::int;
  IF v_is_multi_day THEN
    IF v_total_days IS NULL OR v_total_days < 2 OR v_total_days > 7 THEN
      RETURN jsonb_build_object('success', false, 'error', 'total_days_out_of_range');
    END IF;
  ELSE
    v_total_days := 1;
  END IF;

  v_mb_min_mult := NULLIF(p_config->>'mysteryBountyMin', '')::numeric;
  v_mb_max_mult := NULLIF(p_config->>'mysteryBountyMax', '')::numeric;
  IF (v_mb_min_mult IS NOT NULL OR v_mb_max_mult IS NOT NULL)
     AND v_type <> 'mystery_bounty' THEN
    RETURN jsonb_build_object('success', false, 'error', 'mystery_range_requires_mystery_bounty');
  END IF;
  IF v_type = 'mystery_bounty' THEN
    v_mb_min_mult := COALESCE(v_mb_min_mult, 0.5);
    v_mb_max_mult := COALESCE(v_mb_max_mult, 13);
    IF v_mb_min_mult <= 0 OR v_mb_max_mult < v_mb_min_mult THEN
      RETURN jsonb_build_object('success', false, 'error', 'mystery_bounty_range_invalid');
    END IF;
    v_mb_min_money := round(v_bounty * v_mb_min_mult, 2);
    v_mb_max_money := round(v_bounty * v_mb_max_mult, 2);
  END IF;

  v_sat_target := NULLIF(p_config->>'satelliteTargetId', '')::uuid;
  v_sat_seats  := NULLIF(p_config->>'satelliteSeats', '')::int;
  IF v_sat_seats IS NOT NULL THEN
    IF v_sat_seats < 1 THEN
      RETURN jsonb_build_object('success', false, 'error', 'satellite_seats_invalid');
    END IF;
    IF v_sat_target IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'satellite_seats_requires_target');
    END IF;
  END IF;

  SELECT u.id INTO v_union_id FROM unions u
   WHERE u.id = (SELECT COALESCE(c.union_id,
                        (SELECT uc.union_id FROM union_clubs uc WHERE uc.club_id = c.id LIMIT 1))
                   FROM clubs c WHERE c.id = p_club_id);

  IF (COALESCE((p_config->>'freeBuy')::boolean,false) OR COALESCE((p_config->>'addOnFromStart')::boolean,false))
     AND NOT COALESCE(public.fn_is_free_buy_event((v_buy_in),(v_fee),(CASE WHEN v_type = 'sng' THEN 'SNG' WHEN v_type = 'spin' THEN 'SPIN' ELSE 'MTT' END),(v_variant)),false) THEN
    RAISE EXCEPTION 'Free Buy creation options require an eligible free-entry tournament' USING ERRCODE='22023';
  END IF;
  INSERT INTO tournaments (
    club_id, name, game_type, variant, tournament_type,
    buy_in_amount, buy_in_fee, starting_chips,
    max_players, min_players, current_players, status,
    blind_structure, payout_structure, guaranteed_prize,
    late_reg_levels, late_reg_mins, rebuy_levels,
    start_time,
    is_rebuy, is_reentry, rebuy_cost, rebuy_chips,
    add_on_available, addon_cost, addon_chips, addon_levels,
    is_bounty, bounty_amount, is_pko, is_mystery_bounty,
    spin_type, satellite_target_id, is_xmtt, union_id, is_private,
    short_description, is_vip_only, ban_chat, all_in_or_fold, label_as_new,
    hide_club_name, action_time_seconds, table_size, accelerated_mtt,
    addon_break_minutes, big_blind_ante, authorized_to_register,
    early_bird_enabled, early_bird_chips, bubble_protection,
    final_table_deal_enabled, restart_every_minutes, synchronized_breaks,
    max_rebuys, max_reentries, is_multi_day, total_days,
    mystery_bounty_min, mystery_bounty_max, is_pinned, satellite_seats
  ,
    free_buy, addon_from_start
  ) VALUES (
    p_club_id,
    COALESCE(NULLIF(trim(p_config->>'name'), ''), 'Tournament'),
    COALESCE(p_config->>'gameVariant', 'NLH'),
    v_variant,
    CASE WHEN v_type = 'sng' THEN 'SNG' WHEN v_type = 'spin' THEN 'SPIN' ELSE 'MTT' END,
    v_buy_in, v_fee,
    COALESCE((p_config->>'startingStack')::int, 10000),
    v_max_players, v_min_players, 0, 'REGISTERING',
    v_blinds::text, v_payouts::text,
    GREATEST(0, round(COALESCE((p_config->>'guaranteedPrize')::numeric, 0))),
    COALESCE((p_config->>'lateRegistrationLevels')::int, 0),
    COALESCE((p_config->>'lateRegistrationMinutes')::int, 0),
    COALESCE((p_config->>'lateRegistrationLevels')::int, 0),
    v_start,
    COALESCE((p_config->>'isRebuy')::boolean, false),
    COALESCE((p_config->>'isReentry')::boolean, false),
    GREATEST(0, round(COALESCE((p_config->>'rebuyCost')::numeric, 0))),
    COALESCE((p_config->>'rebuyChips')::int, 0),
    COALESCE((p_config->>'addOnAvailable')::boolean, false),
    GREATEST(0, round(COALESCE((p_config->>'addOnCost')::numeric, 0))),
    COALESCE((p_config->>'addOnChips')::int, 0),
    COALESCE((p_config->>'addOnLevels')::int, 1),
    v_is_bounty, v_bounty,
    v_type = 'progressive_bounty',
    v_type = 'mystery_bounty',
    CASE WHEN v_type = 'spin' THEN COALESCE(p_config->>'spinType', 'standard') ELSE NULL END,
    v_sat_target,
    COALESCE((p_config->>'isXmtt')::boolean, false),
    CASE WHEN v_is_private THEN NULL ELSE v_union_id END,
    v_is_private,
    NULLIF(trim(COALESCE(p_config->>'shortDescription', '')), ''),
    COALESCE((p_config->>'isVipOnly')::boolean, false),
    -- TOURNAMENT CHAT IS OFF BY DEFAULT (2026-10-11): unless the host says,
    -- only a Spin or a Sit N Go starts with chat on.
    COALESCE((p_config->>'banChat')::boolean, v_type NOT IN ('sng', 'spin')),
    COALESCE((p_config->>'allInOrFold')::boolean, false),
    COALESCE((p_config->>'labelAsNew')::boolean, false),
    COALESCE((p_config->>'hideClubName')::boolean, false),
    v_action_time, v_table_size,
    COALESCE((p_config->>'acceleratedMtt')::boolean, false),
    v_addon_break,
    COALESCE((p_config->>'bigBlindAnte')::boolean, false),
    COALESCE((p_config->>'authorizedToRegister')::boolean, false),
    COALESCE((p_config->>'earlyBirdEnabled')::boolean, false),
    v_early_chips,
    COALESCE((p_config->>'bubbleProtection')::boolean, false),
    COALESCE((p_config->>'finalTableDealEnabled')::boolean, false),
    v_restart_every, v_sync_breaks,
    v_max_rebuys, v_max_reentries,
    v_is_multi_day, v_total_days,
    v_mb_min_money, v_mb_max_money,
    COALESCE((p_config->>'isFeatured')::boolean, false),
    v_sat_seats
  ,
    COALESCE((p_config->>'freeBuy')::boolean, false),
    COALESCE((p_config->>'addOnFromStart')::boolean, false)
  )
  RETURNING id INTO v_id;

  -- A GAME ENTERED BY TAKING A SEAT IS CREATED WITH ITS TABLE (2026-12-31).
  -- Same transaction: the event and its table exist together or not at all.
  PERFORM public.fn_ca_open_seat_first_table(v_id);

  RETURN jsonb_build_object('success', true, 'tournament_id', v_id,
                            'buy_in', v_total, 'buy_in_fee', v_fee,
                            'status', 'REGISTERING');
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_create_tournament_governed_legacy(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_create_tournament_governed_legacy(uuid, jsonb) TO service_role;

-- The owner-made games still waiting without a table.
DO $repair$
DECLARE v record;
BEGIN
  FOR v IN
    SELECT t.id FROM smarter_private.tournament_create_receipts r
      JOIN public.tournaments t ON t.id = r.tournament_id
     WHERE t.status = 'REGISTERING' AND t.tournament_type IN ('SNG', 'SPIN')
     ORDER BY t.id
     LIMIT 50
  LOOP
    PERFORM public.fn_ca_open_seat_first_table(v.id);
  END LOOP;
END $repair$;

-- @probe-for: public.fn_ca_open_seat_first_table
DO $probe$
BEGIN
  IF public.fn_ca_open_seat_first_table(gen_random_uuid()) IS DISTINCT FROM NULL::uuid THEN
    RAISE EXCEPTION 'a table was opened for no event';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_create_tournament_governed_legacy
DO $probe$
BEGIN
  IF public.fn_create_tournament_governed_legacy(gen_random_uuid(), '{}'::jsonb)->>'error'
     IS DISTINCT FROM 'not_authenticated' THEN
    RAISE EXCEPTION 'a caller with no session was not refused';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_create_tournament_governed_legacy(uuid,jsonb)'::regprocedure)) <> 'df12f37c87990f4dfa9e33894036d0b0' OR md5(pg_get_functiondef('public.fn_ca_open_seat_first_table(uuid)'::regprocedure)) <> '5241a13ac0c17f66516b88071743fafb' THEN
    RAISE EXCEPTION 'the owner door was not installed as reviewed';
  END IF;
  IF has_function_privilege('authenticated', 'public.fn_ca_open_seat_first_table(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_create_tournament_governed_legacy(uuid,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'the owner door grants are wrong';
  END IF;
END $post$;

COMMIT;
