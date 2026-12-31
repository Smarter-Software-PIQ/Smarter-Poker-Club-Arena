-- Leaderboard prizes are paid on the Midway Union board.
--
-- WHY. Dan, 2026-12-30: "This needs to be a Midway Union Leaderboard not an
-- individual club. 500 Chips A Week Is Fine". The only funded leaderboard was
-- Deep Stack Society's: Hands Played, weekly, 250 / 150 / 100, paid by the
-- Midway Union promo wallet. Players of the other three clubs could not win it.
--
-- WHAT. Two new program versions, same metric, same prizes, same wallet:
--   * Midway Union version 1, prizes on.
--   * Deep Stack Society version 3, prizes off.
-- Both start at the next weekly round, so the round already promised under Deep
-- Stack Society is still paid there and no week is paid twice. The union's own
-- row carries every hand its clubs' players deal at the shared tables, so its
-- board needs no home-club choice.
--
-- READERS. A player of any Midway club could read the union board but not its
-- prizes: the setup and settlement readers asked for a membership row on the
-- union itself. They now also accept a player of one of its clubs, by the same
-- rule the board uses. Union managers can find the union in prize setup.
--
-- MONEY. None moves here. The payout, basis and funding functions are untouched.
--
-- @live-proof: md5(pg_get_functiondef('public.fn_get_leaderboard_reward_setup(uuid)'::regprocedure)) = '64cc7bd4504b444809f4aa818351421d'
-- @live-proof: md5(pg_get_functiondef('public.fn_get_leaderboard_settlement_status(uuid,text,date)'::regprocedure)) = 'efbabda1f65e82d251fd31249f2dc995'
-- @live-proof: md5(pg_get_functiondef('public.fn_leaderboard_reward_contexts()'::regprocedure)) = '568a5b592d56b4dd8f94c0127784bc3f'
-- @live-proof: (SELECT count(*) FROM public.leaderboard_reward_program_versions WHERE rewards_enabled AND id='b7d1f0c2-5a34-4e0b-9c61-3f2a8d7e6101' AND club_id='fade0000-0000-0000-0000-000000000001') = 1
-- @live-proof: (SELECT count(*) FROM public.leaderboard_reward_program_versions WHERE NOT rewards_enabled AND id='b7d1f0c2-5a34-4e0b-9c61-3f2a8d7e6102' AND club_id='2a1132b9-5ba2-42e6-9f01-30a7fcffebe3') = 1
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';
DO $migration$
DECLARE
  v_def text;
  v_old text;
  v_new text;
BEGIN
  SELECT pg_get_functiondef('public.fn_get_leaderboard_reward_setup(uuid)'::regprocedure) INTO v_def;
  IF md5(v_def)<>'ce9b151f9cdbc8788c8a8d0b2bb4c5c4' THEN RAISE EXCEPTION 'UNION_PRIZES_PREIMAGE_SETUP'; END IF;
  v_old:=$o1$) INTO v_is_member;$o1$;
  v_new:=$n1$) OR (COALESCE((SELECT house.is_union FROM public.clubs house WHERE house.id = p_club_id), false)
        AND COALESCE(public.fn_poker_can_read_games(p_club_id), false)) INTO v_is_member;$n1$;
  IF cardinality(string_to_array(v_def,v_old))<>2 THEN RAISE EXCEPTION 'UNION_PRIZES_SOURCE_SETUP'; END IF;
  v_def:=replace(v_def,v_old,v_new);
  IF md5(v_def)<>'64cc7bd4504b444809f4aa818351421d' THEN RAISE EXCEPTION 'UNION_PRIZES_POSTIMAGE_SETUP'; END IF;
  EXECUTE v_def;
  SELECT pg_get_functiondef('public.fn_get_leaderboard_settlement_status(uuid,text,date)'::regprocedure) INTO v_def;
  IF md5(v_def)<>'c85df410568a9a1bb3532164b558df73' THEN RAISE EXCEPTION 'UNION_PRIZES_PREIMAGE_STATUS'; END IF;
  v_old:=$o2$) INTO v_is_member;$o2$;
  v_new:=$n2$) OR (COALESCE((SELECT house.is_union FROM public.clubs house WHERE house.id = p_club_id), false)
        AND COALESCE(public.fn_poker_can_read_games(p_club_id), false)) INTO v_is_member;$n2$;
  IF cardinality(string_to_array(v_def,v_old))<>2 THEN RAISE EXCEPTION 'UNION_PRIZES_SOURCE_STATUS'; END IF;
  v_def:=replace(v_def,v_old,v_new);
  IF md5(v_def)<>'efbabda1f65e82d251fd31249f2dc995' THEN RAISE EXCEPTION 'UNION_PRIZES_POSTIMAGE_STATUS'; END IF;
  EXECUTE v_def;
  SELECT pg_get_functiondef('public.fn_leaderboard_reward_contexts()'::regprocedure) INTO v_def;
  IF md5(v_def)<>'dcdf6fad1a3ee9e0fe692eba14ab8e39' THEN RAISE EXCEPTION 'UNION_PRIZES_PREIMAGE_CONTEXTS'; END IF;
  v_old:=$o3$WHERE COALESCE(club.is_union, false) = false$o3$;
  v_new:=$n3$WHERE (COALESCE(club.is_union, false) = false OR public.fn_union_can_manage_wallets(club.id, auth.uid()))$n3$;
  IF cardinality(string_to_array(v_def,v_old))<>2 THEN RAISE EXCEPTION 'UNION_PRIZES_SOURCE_CONTEXTS'; END IF;
  v_def:=replace(v_def,v_old,v_new);
  IF md5(v_def)<>'568a5b592d56b4dd8f94c0127784bc3f' THEN RAISE EXCEPTION 'UNION_PRIZES_POSTIMAGE_CONTEXTS'; END IF;
  EXECUTE v_def;
END
$migration$;

DO $program$
DECLARE
  v_union constant uuid:='fade0000-0000-0000-0000-000000000001';
  v_from constant uuid:='2a1132b9-5ba2-42e6-9f01-30a7fcffebe3';
  v_old public.leaderboard_reward_program_versions%ROWTYPE;
  v_new public.leaderboard_reward_program_versions%ROWTYPE;
  v_week date;
  v_month date;
  v_club uuid;
BEGIN
  SELECT * INTO v_old FROM public.leaderboard_reward_program_versions
   WHERE club_id=v_from ORDER BY version DESC LIMIT 1;
  IF NOT FOUND THEN
    -- A copy without the production program has nothing to move. On production
    -- the live proofs above fail if this branch is ever taken.
    RAISE NOTICE 'no Deep Stack Society prize program here, nothing to move';
    RETURN;
  END IF;
  IF v_old.id<>'d850f094-844d-4179-809e-00b1fda9bf6f' OR v_old.version<>2 OR NOT v_old.rewards_enabled
     OR v_old.payout_metric<>'hands_played' OR v_old.funding_union_id IS DISTINCT FROM v_union
     OR public.fn_leaderboard_program_commitment(true,v_old.weekly_prizes,v_old.monthly_prizes)<>500 THEN
    RAISE EXCEPTION 'UNION_PRIZES_PROGRAM_CHANGED';
  END IF;
  IF EXISTS (SELECT 1 FROM public.leaderboard_reward_program_versions WHERE club_id=v_union) THEN
    RAISE EXCEPTION 'UNION_PRIZES_UNION_PROGRAM_EXISTS';
  END IF;
  SELECT w.end_date INTO STRICT v_week FROM public.fn_leaderboard_period_window('weekly',0) w;
  SELECT w.end_date INTO STRICT v_month FROM public.fn_leaderboard_period_window('monthly',0) w;

  -- Deep Stack Society first: the funding gate then counts one 500-chip program.
  FOREACH v_club IN ARRAY ARRAY[v_from,v_union] LOOP
    v_new:=v_old;
    v_new.club_id:=v_club;
    v_new.rewards_enabled:=(v_club=v_union);
    IF v_club=v_union THEN
      v_new.id:='b7d1f0c2-5a34-4e0b-9c61-3f2a8d7e6101';
      v_new.operation_id:='b7d1f0c2-5a34-4e0b-9c61-3f2a8d7e6201';
      v_new.version:=1;
      v_new.supersedes_program_id:=NULL;
    ELSE
      v_new.id:='b7d1f0c2-5a34-4e0b-9c61-3f2a8d7e6102';
      v_new.operation_id:='b7d1f0c2-5a34-4e0b-9c61-3f2a8d7e6202';
      v_new.version:=v_old.version+1;
      v_new.supersedes_program_id:=v_old.id;
    END IF;
    v_new.weekly_effective_from:=v_week;
    v_new.monthly_effective_from:=v_month;
    v_new.published_at:=now();
    v_new.published_by:=NULL;
    v_new.program_hash:=md5(jsonb_build_object('club_id',v_new.club_id,'version',v_new.version,
      'rewards_enabled',v_new.rewards_enabled,'payout_metric',v_new.payout_metric,
      'weekly_prizes',v_new.weekly_prizes,'monthly_prizes',v_new.monthly_prizes,
      'funding_owner_type',v_new.funding_owner_type,'funding_union_id',v_new.funding_union_id,
      'weekly_effective_from',v_new.weekly_effective_from,'monthly_effective_from',v_new.monthly_effective_from)::text);
    INSERT INTO public.leaderboard_reward_program_versions SELECT v_new.*;
  END LOOP;

  INSERT INTO public.club_leaderboard_settings (club_id,rewards_enabled,payout_currency,payout_metric,
      weekly_prizes,monthly_prizes,suggestion_key,funding_owner_type,funding_union_id,
      setup_completed_at,setup_completed_by,updated_by)
    SELECT v_union,true,s.payout_currency,s.payout_metric,s.weekly_prizes,s.monthly_prizes,s.suggestion_key,
      'union',v_union,now(),s.setup_completed_by,s.updated_by
    FROM public.club_leaderboard_settings s WHERE s.club_id=v_from;
  IF NOT FOUND THEN RAISE EXCEPTION 'UNION_PRIZES_SETTINGS_MISSING'; END IF;
  UPDATE public.club_leaderboard_settings SET rewards_enabled=false,updated_at=now() WHERE club_id=v_from;

  -- Each round has exactly one paying board.
  IF (SELECT count(*) FROM unnest(ARRAY[v_from,v_union]) c(id)
       WHERE (public.fn_leaderboard_funding_summary(c.id)->>'funding_status')='funded')<>1 THEN
    RAISE EXCEPTION 'UNION_PRIZES_ONE_BOARD_MUST_PAY';
  END IF;
END
$program$;

-- @probe-for: public.fn_get_leaderboard_reward_setup
DO $probe$
DECLARE v_player uuid;
BEGIN
  SELECT cm.user_id INTO v_player FROM public.club_members cm
   WHERE cm.club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4' AND cm.status='active' AND cm.role='player' LIMIT 1;
  PERFORM set_config('request.jwt.claims',json_build_object('role','authenticated',
    'sub',COALESCE(v_player,'00000000-0000-4000-8000-000000000001'::uuid))::text,true);
  BEGIN
    PERFORM public.fn_get_leaderboard_reward_setup('fade0000-0000-0000-0000-000000000001'::uuid);
  EXCEPTION WHEN no_data_found OR insufficient_privilege THEN
    -- Only a copy without Midway Union or its players may be refused.
    IF v_player IS NOT NULL AND EXISTS (SELECT 1 FROM public.union_clubs uc
       WHERE uc.club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4' AND uc.union_id='fade0000-0000-0000-0000-000000000001')
      AND EXISTS (SELECT 1 FROM public.clubs c
       WHERE c.id='fade0000-0000-0000-0000-000000000001' AND c.is_union) THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_get_leaderboard_settlement_status
DO $probe$
DECLARE v_player uuid;
BEGIN
  SELECT cm.user_id INTO v_player FROM public.club_members cm
   WHERE cm.club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4' AND cm.status='active' AND cm.role='player' LIMIT 1;
  PERFORM set_config('request.jwt.claims',json_build_object('role','authenticated',
    'sub',COALESCE(v_player,'00000000-0000-4000-8000-000000000001'::uuid))::text,true);
  BEGIN
    PERFORM public.fn_get_leaderboard_settlement_status('fade0000-0000-0000-0000-000000000001'::uuid,'weekly','2026-12-27'::date);
  EXCEPTION WHEN no_data_found OR insufficient_privilege THEN
    -- Only a copy without Midway Union or its players may be refused.
    IF v_player IS NOT NULL AND EXISTS (SELECT 1 FROM public.union_clubs uc
       WHERE uc.club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4' AND uc.union_id='fade0000-0000-0000-0000-000000000001')
      AND EXISTS (SELECT 1 FROM public.clubs c
       WHERE c.id='fade0000-0000-0000-0000-000000000001' AND c.is_union) THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_leaderboard_reward_contexts
DO $probe$
DECLARE v_player uuid;
BEGIN
  SELECT cm.user_id INTO v_player FROM public.club_members cm
   WHERE cm.club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4' AND cm.status='active' AND cm.role='player' LIMIT 1;
  PERFORM set_config('request.jwt.claims',json_build_object('role','authenticated',
    'sub',COALESCE(v_player,'00000000-0000-4000-8000-000000000001'::uuid))::text,true);
  BEGIN
    PERFORM public.fn_leaderboard_reward_contexts();
  EXCEPTION WHEN no_data_found OR insufficient_privilege THEN
    -- Only a copy without Midway Union or its players may be refused.
    IF v_player IS NOT NULL AND EXISTS (SELECT 1 FROM public.union_clubs uc
       WHERE uc.club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4' AND uc.union_id='fade0000-0000-0000-0000-000000000001')
      AND EXISTS (SELECT 1 FROM public.clubs c
       WHERE c.id='fade0000-0000-0000-0000-000000000001' AND c.is_union) THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
