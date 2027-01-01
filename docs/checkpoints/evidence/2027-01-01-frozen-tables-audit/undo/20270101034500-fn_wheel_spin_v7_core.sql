CREATE OR REPLACE FUNCTION public.fn_wheel_spin_v7_core(p_club_id uuid, p_commit_id uuid, p_client_seed text, p_entry_diamonds bigint, p_mode text DEFAULT 'paid'::text, p_bonus_ticket_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  c_two48 constant numeric := 281474976710656;
  p_welcome boolean:=p_mode='welcome';
  v_contract integer:=7;
  v_domain text:='wheel-v7';
  v_book text; v_available numeric; v_extra bigint:=0; v_level integer:=0; v_stake bigint; v_proof jsonb; v_check record;
  v_user uuid := auth.uid();
  v_host uuid; v_kind text;
  cfg public.wheel_configs%ROWTYPE;
  pool public.wheel_pools%ROWTYPE;
  cm public.wheel_seed_commits%ROWTYPE;
  prior public.wheel_spins%ROWTYPE;
  a record;
  v_rate integer := public.fn_ca_bridge_rate();
  v_price bigint; v_mult integer; v_intake numeric;
  v_dia_now numeric; v_intake_chips numeric;
  v_owner uuid; v_owner_dia numeric;
  v_bank numeric; v_bank_after numeric;
  v_promo numeric; v_bank_only numeric; v_pay record;
  v_client text := left(btrim(COALESCE(p_client_seed, '')), 64);
  v_nonce bigint; v_hmac bytea; v_roll numeric; v_point numeric;
  v_total integer := 0; v_acc integer := 0;
  v_eligible smallint[] := '{}'; v_locked jsonb := '[]'::jsonb;
  seg record; v_pick record; v_found boolean := false;
  v_value_chips numeric := 0; v_prize_chips numeric := 0; v_prize_dia integer := 0;
  v_today integer; v_last timestamptz;
  v_spendable bigint; v_diamonds numeric; v_purchased bigint;
  v_purchased_used bigint := 0;
  v_free_used bigint := 0;
  v_payout_unrestricted boolean := false;
  v_lot record; v_remaining bigint; v_take integer;
  v_deduct jsonb; v_credit jsonb;
  held jsonb; reason text;
  v_member_after numeric; v_dia_after numeric;
  v_spin_id uuid := gen_random_uuid();
  v_is_fixture boolean := false;
  v_result jsonb;
  v_ticket public.diamond_bonus_spin_tickets;
  v_welcome_spent numeric := 0; v_welcome_top numeric := 0;
  v_gcfg public.diamond_game_configs; v_gpool public.diamond_game_pools; v_caps jsonb:='{}';
  v_boost integer; v_budget bigint; v_cap integer; v_hold numeric; v_reserved numeric;
  v_game text; v_award public.wheel_bonus_awards; v_secondary jsonb; v_secondary_segments jsonb; v_segments jsonb;
  v_second_hmac bytea; v_second_roll numeric; v_second_ord integer; v_outcome jsonb;
  v_second_point numeric; v_second_acc integer:=0; v_second_outcome jsonb;
  v_prize_multiplier numeric; v_prize_label text;
  v_feature text; v_cost integer:=0; v_unit integer; v_uses integer; v_remainder integer; v_grants jsonb:='[]';
  v_vip boolean := false;
  v_prev_spin uuid; v_prev_ord smallint; v_prev_super_game text; v_prev_game text; v_previous jsonb;
  v_weights integer[]; v_up_weights integer[]; v_second_total integer:=0; v_second_eligible jsonb:='[]';
  v_run public.wheel_runs; v_run_holds boolean:=false; v_cover_refusal text;
  v_card public.wheel_card_awards; v_card_hold numeric:=0; v_card_hold_float numeric:=0;
  v_card_hmac bytea; v_card_roll numeric; v_perm smallint; v_half bigint;

BEGIN
  IF p_mode IS NULL OR p_mode NOT IN('paid','welcome','daily') OR p_entry_diamonds IS NULL OR p_entry_diamonds < 1
   OR (p_mode<>'paid' AND p_entry_diamonds<>100) OR (p_mode='daily')<>(p_bonus_ticket_id IS NOT NULL)
   OR p_commit_id IS NULL OR p_client_seed IS NULL OR length(p_client_seed) NOT BETWEEN 1 AND 64 OR p_client_seed<>btrim(p_client_seed) THEN
   RETURN jsonb_build_object('ok',false,'error','Choose A Valid Diamond Spins Entry'); END IF;
  IF p_entry_diamonds%2<>0 THEN RETURN jsonb_build_object('ok',false,'error','Choose An Even Number Of Diamonds'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_commit_id::text,94613));
  IF v_user IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Sign In To Spin');
  END IF;
  SELECT h.host_id, h.host_kind INTO v_host, v_kind FROM public.fn_wheel_host(p_club_id) h;
  IF v_host IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That Club Could Not Be Found');
  END IF;
  IF v_rate IS NULL OR v_rate <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'The Bridge Rate Is Not Set');
  END IF;
  IF length(v_client) < 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'A Client Seed Is Required');
  END IF;

  SELECT * INTO prior FROM public.wheel_spins WHERE commit_id = p_commit_id;
  IF prior.id IS NOT NULL THEN
    IF prior.user_id IS DISTINCT FROM v_user THEN
      RETURN jsonb_build_object('ok', false, 'error', 'That Spin Belongs To Another Player');
    END IF;
    IF prior.receipt_v2 IS NULL OR (prior.receipt_v2->>'entry_value_diamonds')::bigint IS DISTINCT FROM p_entry_diamonds OR prior.club_id IS DISTINCT FROM p_club_id OR prior.client_seed IS DISTINCT FROM v_client
       OR prior.is_welcome IS DISTINCT FROM p_welcome OR prior.bonus_ticket_id IS DISTINCT FROM p_bonus_ticket_id THEN
      RETURN jsonb_build_object('ok',false,'error','That Spin Request Does Not Match Its Receipt');
    END IF;
    RETURN public.fn_wheel_spin_result(prior) || jsonb_build_object('replayed', true);
  END IF;

  IF NOT public.fn_diamond_sealed_live() THEN RETURN jsonb_build_object('ok',false,'error','Refresh Diamond Spins To Load The Current Wheel. No Diamonds Were Spent'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_user::text||':'||p_club_id::text,94614));
  PERFORM pg_advisory_xact_lock(hashtextextended(v_user::text,94615));
  UPDATE public.wheel_runs SET status='closed',closed_at=transaction_timestamp()
   WHERE user_id=v_user AND club_id=p_club_id AND status='open';
  IF EXISTS(SELECT 1 FROM public.wheel_bonus_awards unfinished_award WHERE unfinished_award.user_id=v_user AND unfinished_award.club_id=p_club_id AND public.fn_wheel_bonus_unfinished(unfinished_award)
            AND (v_run.id IS NULL OR unfinished_award.run_id IS DISTINCT FROM v_run.id)) THEN
    RETURN jsonb_build_object('ok',false,'error','Finish Your Bonus Game Before Another Spin');
  END IF;
  IF EXISTS(SELECT 1 FROM public.wheel_card_awards open_card WHERE open_card.user_id=v_user AND open_card.club_id=p_club_id AND open_card.status='pending'
            AND (v_run.id IS NULL OR open_card.run_id IS DISTINCT FROM v_run.id)) THEN
    RETURN jsonb_build_object('ok',false,'error','Pick Your Diamond Card Before Another Spin');
  END IF;
  IF v_run.id IS NOT NULL THEN
    IF v_run.spins_done>=v_run.spins THEN
      RETURN jsonb_build_object('ok',false,'error','This Run Is Finished. Play The Prizes You Won');
    END IF;
    SELECT EXISTS(SELECT 1 FROM public.wheel_bonus_awards ra WHERE ra.run_id=v_run.id AND public.fn_wheel_bonus_unfinished(ra))
        OR EXISTS(SELECT 1 FROM public.wheel_card_awards rc WHERE rc.run_id=v_run.id AND rc.status='pending') INTO v_run_holds;
  END IF;
  v_cover_refusal:=CASE WHEN v_run_holds THEN 'Play Your Bonus Games To Free The Club''s Prize Cover'
                        ELSE 'The Host Must Fund Every Prize Before A Spin' END;

  IF p_bonus_ticket_id IS NOT NULL THEN
    IF p_welcome THEN RETURN jsonb_build_object('ok',false,'error','Choose One Free Spin Reward'); END IF;
    SELECT * INTO v_ticket FROM public.diamond_bonus_spin_tickets WHERE id=p_bonus_ticket_id FOR UPDATE;
    IF v_ticket.id IS NULL OR v_ticket.user_id IS DISTINCT FROM v_user THEN
      RETURN jsonb_build_object('ok',false,'error','Claim This Bonus Spin In Daily Bonus First');
    END IF;
    IF v_ticket.redeemed_spin_id IS NOT NULL THEN
      SELECT * INTO prior FROM public.wheel_spins WHERE id=v_ticket.redeemed_spin_id;
      IF prior.user_id=v_user AND prior.club_id=p_club_id AND prior.commit_id=p_commit_id
         AND prior.client_seed=v_client AND prior.bonus_ticket_id=p_bonus_ticket_id AND NOT prior.is_welcome THEN
        RETURN public.fn_wheel_spin_result(prior)||jsonb_build_object('replayed',true);
      END IF;
      RETURN jsonb_build_object('ok',false,'error','That Bonus Spin Was Already Used');
    END IF;
    IF v_ticket.funded_at IS NOT NULL THEN
      RETURN jsonb_build_object('ok',false,'error','That Bonus Spin Was Already Used');
    END IF;
  END IF;

  IF p_bonus_ticket_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('ca_mint_ledger:diamonds'));
  END IF;

  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'The Platform Is In Its Maintenance Break. Spin Again In A Few Minutes');
  END IF;
  IF EXISTS (SELECT 1 FROM public.ca_payout_freeze f WHERE f.scope = 'wheel' AND f.cleared_at IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'The Diamond Wheel Is Paused');
  END IF;

  SELECT * INTO cfg FROM public.wheel_configs WHERE host_id = v_host FOR UPDATE;
  SELECT * INTO prior FROM public.wheel_spins WHERE commit_id=p_commit_id;
  IF prior.id IS NOT NULL THEN
    IF prior.receipt_v2 IS NULL OR (prior.receipt_v2->>'entry_value_diamonds')::bigint IS DISTINCT FROM p_entry_diamonds OR prior.user_id IS DISTINCT FROM v_user OR prior.club_id IS DISTINCT FROM p_club_id
       OR prior.client_seed IS DISTINCT FROM v_client OR prior.is_welcome IS DISTINCT FROM p_welcome
       OR prior.bonus_ticket_id IS DISTINCT FROM p_bonus_ticket_id THEN
      RETURN jsonb_build_object('ok',false,'error','That Spin Request Does Not Match Its Receipt');
    END IF;
    RETURN public.fn_wheel_spin_result(prior)||jsonb_build_object('replayed',true);
  END IF;
  IF cfg.host_id IS NULL OR NOT cfg.enabled THEN
    RETURN jsonb_build_object('ok', false, 'error', 'The Diamond Wheel Is Not Open Here');
  END IF;
  INSERT INTO public.wheel_pools (host_id) VALUES (v_host) ON CONFLICT (host_id) DO NOTHING;
  SELECT * INTO pool FROM public.wheel_pools WHERE host_id = v_host FOR UPDATE;

  v_vip:=true;
  IF (SELECT sum(weight) FROM public.fn_wheel_v4_model(v_vip))<>100000 OR (SELECT count(*) FROM public.fn_wheel_v4_model(v_vip))<>12
   OR (SELECT sum(weight*value_sixths) FROM public.fn_wheel_v4_model(v_vip))<>510000
   OR EXISTS(SELECT 1 FROM public.fn_wheel_v4_model(v_vip) WHERE kind IN('throwables','time_bank','rabbit_hunt')) THEN
   RAISE EXCEPTION 'The Wheel Model Is Invalid'; END IF;
  v_mult:=1; v_price:=p_entry_diamonds;
  v_segments:=public.fn_wheel_v6_segments(v_price,v_rate,false,v_vip);
  v_intake := v_price::numeric / v_rate;
  v_dia_now      := CASE WHEN p_welcome THEN 0 ELSE v_price END;
  v_intake_chips := round((pool.intake_diamonds + v_dia_now)::numeric / v_rate, 2);
  v_owner := public.fn_diamond_game_owner(v_host, v_kind);
  IF v_owner IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'This Host Has No Owner Wallet To Pay');
  END IF;

  IF NOT public.fn_diamond_spins_owner_agreed(v_host,v_kind) THEN
   RETURN jsonb_build_object('ok',false,'error','The Host Wallet Owner Must Accept Diamond Spins Before Play Opens'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.club_members m
                  WHERE m.club_id = p_club_id AND m.user_id = v_user
                    AND COALESCE(m.status, 'active') IN ('active', 'approved')) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Join The Club Before You Spin');
  END IF;
  v_is_fixture := public.fn_ca_is_fixture_account(v_user) OR public.fn_ca_is_cert_account(v_user);
  v_book:=COALESCE(public.fn_diamond_spin_book_of(v_user,p_welcome,p_bonus_ticket_id,v_is_fixture),'test');
  IF v_book='horse' AND COALESCE((SELECT sum(d.paid) FROM public.diamond_spin_returns_daily d WHERE d.host_id=v_host AND d.day=(now() AT TIME ZONE 'America/Chicago')::date AND d.book='horse'),0)>=cfg.horse_daily_chip_cap*100 THEN
    RETURN jsonb_build_object('ok',false,'error','The Horses Here Have Won Their Chips For Today');
  END IF;
  IF v_is_fixture AND NOT cfg.allow_fixture_accounts THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Certification Accounts Do Not Spin This Wheel');
  END IF;

  IF p_welcome THEN
    IF NOT cfg.welcome_spin_enabled THEN
      RETURN jsonb_build_object('ok', false, 'error', 'There Is No Welcome Spin Here');
    END IF;
    IF COALESCE(cfg.welcome_budget_chips, 0) <= 0 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'The Welcome Spin Is Not Funded Here Yet');
    END IF;
    IF v_user = v_owner THEN
      RETURN jsonb_build_object('ok', false, 'error', 'The Host Does Not Take Its Own Welcome Spin');
    END IF;
    IF EXISTS (SELECT 1 FROM public.wheel_spins s
                WHERE s.host_id = v_host AND s.user_id = v_user AND s.is_welcome) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'You Have Already Taken Your Welcome Spin Here');
    END IF;
    v_welcome_spent:=public.fn_wheel_v2_welcome_spent(v_host);
  END IF;
  SELECT * INTO cm FROM public.wheel_seed_commits
   WHERE id = p_commit_id AND user_id = v_user AND consumed_by IS NULL FOR UPDATE;
  IF cm.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That Spin Ticket Is Not Yours Or Was Already Used. Open The Wheel Again');
  END IF;
  IF cm.expires_at < now() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That Spin Ticket Expired. Open The Wheel Again');
  END IF;
  SELECT count(*)::integer, max(s.created_at) INTO v_today, v_last
    FROM public.wheel_spins s
   WHERE s.user_id = v_user AND s.host_id = v_host
     AND (s.created_at AT TIME ZONE 'America/Chicago')::date = (now() AT TIME ZONE 'America/Chicago')::date;

  IF v_last IS NOT NULL AND now() - v_last < make_interval(secs => cfg.min_seconds_between_spins) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'One Moment Between Spins');
  END IF;
  SELECT COALESCE(p.diamonds, 0) INTO v_diamonds FROM public.profiles p WHERE p.id = v_user;
  v_purchased := public.fn_wheel_purchased_balance(v_user);
  v_spendable := public.fn_wheel_spendable(v_user,v_diamonds);
  IF NOT p_welcome AND p_bonus_ticket_id IS NULL AND v_spendable < v_price THEN
    RETURN jsonb_build_object('ok', false,
      'error', CASE WHEN cfg.purchased_only AND v_diamonds >= v_price
                    THEN 'This Wheel Spins Purchased Diamonds Only'
                    ELSE 'Not Enough Diamonds For A Spin' END,
      'diamonds', v_diamonds, 'spendable', v_spendable, 'spin_price_diamonds', v_price);
  END IF;

  PERFORM 1 FROM public.diamond_game_configs WHERE host_id=v_host ORDER BY game FOR UPDATE;
  PERFORM 1 FROM public.diamond_game_pools WHERE host_id=v_host ORDER BY game FOR UPDATE;
  SELECT c.o_promo, c.o_bank, c.o_cover INTO v_promo, v_bank_only, v_bank
    FROM public.fn_diamond_game_cover_lock(v_host, v_kind) c;
  PERFORM 1 FROM public.profiles WHERE id IN(v_owner,v_user) ORDER BY id FOR NO KEY UPDATE;
  SELECT public.fn_diamond_spin_available(v_owner) INTO v_owner_dia;

  SELECT COALESCE(sum(reserved_chips),0) INTO v_reserved FROM public.diamond_game_pools WHERE host_id=v_host;
  SELECT COALESCE(sum(3::bigint*c.risk_diamonds),0),
         COALESCE(sum(CASE WHEN c.is_welcome THEN 0 ELSE 3::bigint*c.risk_diamonds END),0)
    INTO v_card_hold,v_card_hold_float
    FROM public.wheel_card_awards c WHERE c.host_id=v_host AND c.status='pending';
  IF p_welcome AND cfg.welcome_budget_chips-v_welcome_spent<100*v_price::numeric/v_rate THEN
   RETURN jsonb_build_object('ok',false,'error','The Welcome Spins Here Are Gone For Now'); END IF;
  IF (SELECT count(*) FROM public.fn_wheel_v3_upgrade_model())<>8 OR (SELECT sum(weight) FROM public.fn_wheel_v3_upgrade_model())<>100000 THEN
   RAISE EXCEPTION 'The Upgrade Model Is Invalid'; END IF;
  FOR v_game IN SELECT unnest(ARRAY['crash','crossing','mines','plinko']) LOOP
   SELECT * INTO v_gcfg FROM public.diamond_game_configs WHERE host_id=v_host AND game=v_game FOR UPDATE;
   IF NOT FOUND OR NOT v_gcfg.enabled OR (v_is_fixture AND NOT v_gcfg.allow_fixture_accounts) OR EXISTS(SELECT 1 FROM public.ca_payout_freeze WHERE scope=v_game AND cleared_at IS NULL) THEN
    RETURN jsonb_build_object('ok',false,'error','Every Bonus Game Must Be Open Before A Spin'); END IF;
   INSERT INTO public.diamond_game_pools(host_id,game) VALUES(v_host,v_game) ON CONFLICT DO NOTHING;
   SELECT * INTO v_gpool FROM public.diamond_game_pools WHERE host_id=v_host AND game=v_game FOR UPDATE;
   FOR v_boost IN 1..2 LOOP
    v_budget:=v_price::bigint*v_boost;
    v_cap:=2000;
    IF p_welcome THEN v_cap:=LEAST(v_cap,floor((cfg.welcome_budget_chips-v_welcome_spent)/(v_budget::numeric/v_rate)*100)::integer); END IF;
    IF v_cap<2000 OR v_gcfg.max_multiplier_cents<2000 THEN RETURN jsonb_build_object('ok',false,'error',
      CASE WHEN v_run_holds THEN v_cover_refusal ELSE 'The Host Must Fund Every Bonus Before A Spin' END); END IF;
    v_caps:=jsonb_set(v_caps,ARRAY[v_game||':'||v_boost],to_jsonb(v_cap));
   END LOOP;
  END LOOP;
  IF NOT EXISTS(SELECT 1 FROM public.plinko_tables WHERE activated_at IS NOT NULL AND max_multiplier_cents<=2000) THEN
   RETURN jsonb_build_object('ok',false,'error','An Approved Plinko Table Must Be Open Before A Spin'); END IF;
  IF v_book NOT IN('free','test') AND v_price>public.fn_diamond_sealed_room(v_host) THEN
   RETURN jsonb_build_object('ok',false,'error',v_cover_refusal); END IF;
  SELECT count(*)+1 INTO v_nonce FROM public.wheel_spins WHERE user_id=v_user;
  SELECT s.id,s.outcome_ord,
         CASE WHEN s.outcome_ord=12 AND s.receipt_v2#>>'{secondary,outcome,kind}'='bonus'
              THEN s.receipt_v2#>>'{secondary,outcome,game}' END
    INTO v_prev_spin,v_prev_ord,v_prev_super_game
    FROM public.wheel_spins s WHERE s.user_id=v_user ORDER BY s.nonce DESC LIMIT 1;
  SELECT COALESCE(v_prev_super_game,m.game) INTO v_prev_game FROM public.fn_wheel_v4_model() m WHERE m.ord=v_prev_ord;
  v_prev_game:=COALESCE(v_prev_game,v_prev_super_game);
  v_weights:=public.fn_wheel_v6_weights(v_prev_ord,v_prev_super_game);
  IF (SELECT sum(w) FROM unnest(v_weights) w)<>100000 THEN
   RAISE EXCEPTION 'The Wheel Follow Law Is Invalid'; END IF;
  SELECT array_agg(i::smallint ORDER BY i) INTO v_eligible FROM generate_series(1,12) i WHERE v_weights[i]>0;
  SELECT sum(w)::integer INTO v_total FROM unnest(v_weights) w;
  v_previous:=CASE WHEN v_prev_ord IS NULL THEN 'null'::jsonb ELSE jsonb_build_object(
   'spin_id',v_prev_spin,'ord',v_prev_ord,'game',v_prev_game,
   'tier',CASE WHEN v_prev_super_game IS NOT NULL THEN 'super' ELSE 'main' END) END;
  v_hmac:=extensions.hmac(convert_to(v_domain||':'||v_client||':'||v_nonce,'UTF8'),convert_to(cm.server_seed,'UTF8'),'sha256');
  v_roll:=(('x'||encode(substring(v_hmac from 1 for 6),'hex'))::bit(48)::bigint)::numeric;
  v_point:=floor(v_roll*v_total/c_two48);
  FOR seg IN SELECT * FROM public.fn_wheel_v4_model(v_vip) ORDER BY ord LOOP
   IF v_weights[seg.ord]>0 THEN
    v_acc:=v_acc+v_weights[seg.ord];
    IF v_point<v_acc THEN v_pick:=seg;v_found:=true;EXIT;END IF;
   END IF;
  END LOOP;
  IF NOT v_found THEN RAISE EXCEPTION 'The Wheel Draw Is Invalid'; END IF;
  SELECT value INTO v_outcome FROM jsonb_array_elements(v_segments) WHERE (value->>'ord')::integer=v_pick.ord;
  IF v_pick.kind='upgrade' THEN
   v_secondary_segments:=public.fn_wheel_v4_segments(v_price,v_rate,true);
   v_up_weights:=public.fn_wheel_v4_upgrade_weights(v_prev_game);
   SELECT sum(w)::integer INTO v_second_total FROM unnest(v_up_weights) w;
   IF v_second_total<>100000 THEN RAISE EXCEPTION 'The Upgrade Follow Law Is Invalid'; END IF;
   SELECT COALESCE(jsonb_agg(i ORDER BY i),'[]') INTO v_second_eligible FROM generate_series(1,8) i WHERE v_up_weights[i]>0;
   v_second_hmac:=extensions.hmac(convert_to(v_domain||'-upgrade:'||v_client||':'||v_nonce,'UTF8'),convert_to(cm.server_seed,'UTF8'),'sha256');
   v_second_roll:=(('x'||encode(substring(v_second_hmac from 1 for 6),'hex'))::bit(48)::bigint)::numeric;
   v_second_point:=floor(v_second_roll*v_second_total/c_two48);
   FOR seg IN SELECT * FROM public.fn_wheel_v3_upgrade_model() ORDER BY ord LOOP
    IF v_up_weights[seg.ord]>0 THEN
     v_second_acc:=v_second_acc+v_up_weights[seg.ord];
     IF v_second_point<v_second_acc THEN v_second_ord:=seg.ord;EXIT;END IF;
    END IF;
   END LOOP;
   IF v_second_ord IS NULL THEN RAISE EXCEPTION 'The Upgrade Draw Is Invalid'; END IF;
   v_second_outcome:=v_secondary_segments->(v_second_ord-1);
   IF v_second_outcome->>'kind'='bonus' THEN v_game:=v_second_outcome->>'game';
   ELSE v_prize_multiplier:=(v_second_outcome->>'multiplier')::numeric;v_prize_label:=v_second_outcome->>'label'; END IF;
   v_secondary:=jsonb_build_object('segments',v_secondary_segments,'outcome',v_secondary_segments->(v_second_ord-1),
    'fairness',jsonb_build_object('commit_id',p_commit_id,'server_seed_hash',cm.server_seed_hash,'server_seed',cm.server_seed,'client_seed',v_client,'nonce',v_nonce,'roll',v_second_roll,'weight_total',v_second_total,'eligible_ords',v_second_eligible,'locked','[]'::jsonb,'domain',v_domain||'-upgrade','weights',to_jsonb(v_up_weights)));
  ELSIF v_pick.kind='bonus' THEN v_game:=v_pick.game;
  ELSIF v_pick.kind='chips' THEN v_prize_multiplier:=v_pick.multiplier;v_prize_label:=v_pick.label; END IF;

  -- ── 1. Pay for spin and determine Purchased vs Free Diamonds split ────────
  IF p_bonus_ticket_id IS NOT NULL THEN
    v_purchased_used := 0;
    v_free_used := v_price;
    v_payout_unrestricted := false;
    BEGIN
      UPDATE public.diamond_bonus_spin_tickets SET club_id=p_club_id,host_id=v_host,host_kind=v_kind,
        owner_id=v_owner,commit_id=p_commit_id,client_seed=v_client,
        funded_at=transaction_timestamp(),mint_op_id='daily-bonus-spin:'||p_bonus_ticket_id::text
       WHERE id=p_bonus_ticket_id RETURNING * INTO v_ticket;
    EXCEPTION WHEN SQLSTATE 'PDS01' THEN
      RETURN jsonb_build_object('ok',false,'error',SQLERRM);
    END;
  ELSIF p_welcome THEN
    v_purchased_used := 0;
    v_free_used := v_price;
    v_payout_unrestricted := false;
  ELSE
    v_deduct := public.deduct_diamonds(
      v_user, v_price,
      format('Diamond Wheel Spin (%s Diamonds)', v_price),
      'wheel_spin', 'wheel_spin',
      jsonb_build_object('spin_id', v_spin_id, 'club_id', p_club_id, 'host_id', v_host,
                         'commit_id', p_commit_id, 'segment_version', cfg.segment_version,
                         'recipient_id', v_owner),
      'wheel:' || v_spin_id::text, 0);
    IF COALESCE((v_deduct->>'success')::boolean, false) = false THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Not Enough Diamonds For A Spin',
                                'detail', v_deduct->>'error');
    END IF;
    v_purchased_used := COALESCE((v_deduct->>'purchased_consumed')::bigint, 0);
    v_free_used := GREATEST(v_price - v_purchased_used, 0);
    v_payout_unrestricted := (v_purchased_used > v_free_used);

    v_credit := public.fn_diamond_spin_book(v_owner,p_club_id,v_host,v_kind,v_user,'entry',v_price,
                  'wheel:'||v_spin_id||':intake',format('Diamond Wheel Intake (%s Diamonds)',v_price));
    IF COALESCE((v_credit->>'success')::boolean, false) = false THEN
      RAISE EXCEPTION 'fn_wheel_spin_core: the spin price could not be credited to the host owner: %', v_credit->>'error';
    END IF;
    IF cfg.purchased_only AND v_purchased_used < v_price THEN
      RAISE EXCEPTION 'fn_wheel_spin_core: purchased lots could not cover the spin (% short) after the availability check passed', v_price - v_purchased_used;
    END IF;
  END IF;

  IF v_book='paid' THEN
   PERFORM public.fn_diamond_spin_pool_post(v_host,sl.component,v_price::numeric*sl.ppm/1000000,0,0,0,0,CASE WHEN sl.component='wheel' THEN 1 ELSE 0 END)
    FROM (SELECT * FROM public.fn_diamond_sealed_slices() ORDER BY component) sl;
  END IF;
  IF v_prize_multiplier IS NOT NULL THEN
   v_prize_chips:=public.fn_diamond_round_chip_cents(v_price::numeric*v_prize_multiplier/v_rate,cm.server_seed,'wheel-v4-rounding:'||v_client||':'||v_nonce);
   v_prize_chips:=GREATEST(v_prize_chips,CASE WHEN v_contract>=6 THEN floor(v_price::numeric*50/v_rate) ELSE ceil(v_price::numeric*50/v_rate) END/100);
   v_value_chips:=v_prize_chips;
   IF v_book='paid' THEN PERFORM public.fn_diamond_spin_pool_post(v_host,'wheel',0,v_prize_chips*100,0,0,0,0); END IF;
   BEGIN
   SELECT * INTO v_pay FROM public.fn_diamond_game_pay_chips('wheel_prize',v_host,v_kind,p_club_id,v_user,v_prize_chips,
    'wheel-prize:'||v_spin_id,'Diamond Spins: '||v_prize_label,jsonb_build_object(
      'spin_id',v_spin_id,'host_id',v_host,'host_kind',v_kind,'welcome',p_welcome,'bonus_ticket_id',p_bonus_ticket_id,
      'contract_version',v_contract,'vip',v_vip,'multiplier',v_prize_multiplier,'secondary_ord',v_second_ord,
      'purchased_diamonds_used',v_purchased_used,'free_diamonds_used',v_free_used,'payout_unrestricted',v_payout_unrestricted));
   v_member_after:=v_pay.member_after;
   EXCEPTION WHEN SQLSTATE 'PMW01' THEN
     GET STACKED DIAGNOSTICS reason=PG_EXCEPTION_DETAIL;
     held:=public.fn_midway_prize_wait(reason,jsonb_build_object('note','Diamond Spins: '||v_prize_label,'meta',
       jsonb_build_object('spin_id',v_spin_id,'host_id',v_host,'host_kind',v_kind,'welcome',p_welcome,'bonus_ticket_id',p_bonus_ticket_id,
         'contract_version',v_contract,'vip',v_vip,'multiplier',v_prize_multiplier,'secondary_ord',v_second_ord,
         'purchased_diamonds_used',v_purchased_used,'free_diamonds_used',v_free_used,'payout_unrestricted',v_payout_unrestricted)));
   END;
   IF v_pick.kind='chips' THEN v_outcome:=v_outcome||jsonb_build_object('amount',v_prize_chips,'value_chips',v_prize_chips,'payout_unrestricted',v_payout_unrestricted);
   ELSE v_secondary:=jsonb_set(v_secondary,'{outcome}',v_second_outcome||jsonb_build_object('amount',v_prize_chips,'value_chips',v_prize_chips,'payout_unrestricted',v_payout_unrestricted)); END IF;
  ELSIF v_pick.kind='diamonds' THEN
   v_card_hmac:=extensions.hmac(convert_to('wheel-v4-cards:'||v_client||':'||v_nonce,'UTF8'),convert_to(cm.server_seed,'UTF8'),'sha256');
   v_card_roll:=(('x'||encode(substring(v_card_hmac from 1 for 6),'hex'))::bit(48)::bigint)::numeric;
   v_perm:=floor(v_card_roll*6/c_two48)::smallint;
   v_half:=CASE WHEN v_contract>=6 THEN floor(v_price::numeric/2) ELSE ceil(v_price::numeric/2) END::bigint;
   INSERT INTO public.wheel_card_awards(spin_id,run_id,user_id,club_id,host_id,host_kind,owner_id,is_welcome,
     risk_diamonds,half_diamonds,permutation,roll,nonce,server_seed,server_seed_hash,client_seed)
   VALUES(v_spin_id,v_run.id,v_user,p_club_id,v_host,v_kind,v_owner,p_welcome,
     v_price,v_half,v_perm,v_card_roll,v_nonce,cm.server_seed,cm.server_seed_hash,v_client)
   RETURNING * INTO v_card;
   IF v_book='paid' THEN PERFORM public.fn_diamond_spin_pool_post(v_host,'wheel',0,0,3*v_price,0,0,0); END IF;
   v_value_chips:=3*v_price::numeric/v_rate;
   v_outcome:=v_outcome||jsonb_build_object('amount',v_price,'value_chips',v_price::numeric/v_rate,
    'cards',jsonb_build_object('award_id',v_card.id,'risk_diamonds',v_price,'status','pending'));
  ELSIF v_pick.kind IN('throwables','time_bank','rabbit_hunt') THEN
   v_feature:=CASE v_pick.kind WHEN 'throwables' THEN 'throwable' WHEN 'time_bank' THEN 'time_bank_seconds' ELSE 'rabbit_hunt' END;
   v_cost:=(public.fn_diamond_round_chip_cents(v_price*.25/100,cm.server_seed,'wheel-v4-item:'||v_client||':'||v_nonce)*100)::integer;
   SELECT diamond_cost INTO v_unit FROM public.feature_pricing WHERE feature=v_feature;
   v_uses:=v_cost/v_unit;v_remainder:=v_cost%v_unit;
   v_deduct:=public.fn_diamond_spin_book(v_owner,p_club_id,v_host,v_kind,v_user,CASE v_feature WHEN 'time_bank_seconds' THEN 'time_bank' ELSE v_feature END,-(v_cost-v_remainder),
    'wheel:'||v_spin_id||':inventory','Diamond Spins: '||v_pick.label||' for '||v_user);
   IF v_remainder>0 THEN
    PERFORM public.fn_diamond_spin_book(v_owner,p_club_id,v_host,v_kind,v_user,'throwable',-v_remainder,
      'wheel:'||v_spin_id||':inventory-remainder','Diamond Spins: Throwable Remainder');
   END IF;
   IF COALESCE((v_deduct->>'success')::boolean,false) IS NOT TRUE THEN RAISE EXCEPTION 'The Owner Reward Debit Failed'; END IF;
   INSERT INTO public.feature_purchases(user_id,feature,cost,usage_type,uses_remaining,source) VALUES(v_user,v_feature,v_uses*v_unit,'per_use',v_uses,'diamond_wheel');
   v_grants:=jsonb_build_array(jsonb_build_object('feature',v_feature,'uses',v_uses));
   IF v_remainder>0 THEN
    INSERT INTO public.feature_purchases(user_id,feature,cost,usage_type,uses_remaining,source) VALUES(v_user,'throwable',v_remainder,'per_use',v_remainder,'diamond_wheel');
    v_grants:=v_grants||jsonb_build_object('feature','throwable','uses',v_remainder);
   END IF;
   v_value_chips:=v_cost::numeric/v_rate;
   v_outcome:=v_outcome||jsonb_build_object('amount',v_uses,'value_chips',v_value_chips,'grants',v_grants);
  ELSE
   v_boost:=CASE WHEN v_pick.kind='upgrade' THEN 2 ELSE 1 END;v_budget:=v_price::bigint*v_boost;
   v_stake:=v_budget*100/v_rate;
   v_available:=CASE WHEN v_book='paid' THEN public.fn_diamond_spin_pool_available(v_host,v_game) ELSE 0 END;
   v_extra:=greatest(0,least(floor(v_available/2),30*v_stake))::bigint;
   v_level:=div(v_extra::numeric*1000000,30*v_stake)::integer;
   v_cap:=2000+div(3000::numeric*v_level,1000000)::integer;
   v_hold:=(20*v_stake+v_extra)::numeric/100;
   INSERT INTO public.wheel_bonus_awards(spin_id,run_id,user_id,club_id,host_id,host_kind,game,entry_diamonds,boost_multiplier,base_diamonds,cap_cents,reserved_chips)
   VALUES(v_spin_id,v_run.id,v_user,p_club_id,v_host,v_kind,v_game,v_price,v_boost,v_budget,v_cap,v_hold) RETURNING * INTO v_award;
   INSERT INTO public.diamond_sealed_awards(award_id,spin_id,host_id,game,book,contract,stake_cents,guarantee_cents,available_cents,extra_reserved,level_ppm)
   VALUES(v_award.id,v_spin_id,v_host,v_game,v_book,7,v_stake,ceil(v_stake::numeric*3/2)::bigint,v_available,v_extra,v_level);
   IF v_book='paid' THEN PERFORM public.fn_diamond_spin_pool_post(v_host,v_game,0,0,ceil(v_stake::numeric*3/2),v_extra,0,0); END IF;
   UPDATE public.diamond_game_pools SET wheel_allocated_diamonds=wheel_allocated_diamonds+v_budget,reserved_chips=reserved_chips+v_hold,updated_at=now() WHERE host_id=v_host AND game=v_game;
   v_value_chips:=v_hold;
  END IF;

  UPDATE public.wheel_pools
     SET spins = spins + CASE WHEN p_welcome THEN 0 ELSE 1 END,
         welcome_spins = welcome_spins + CASE WHEN p_welcome THEN 1 ELSE 0 END,
         intake_diamonds = intake_diamonds + v_dia_now,
         chips_paid = chips_paid + CASE WHEN p_welcome OR held IS NOT NULL THEN 0 ELSE v_prize_chips END,
         welcome_chips_paid = welcome_chips_paid + CASE WHEN p_welcome AND held IS NULL THEN v_value_chips ELSE 0 END,
         diamond_float = diamond_float + v_dia_now
                       - CASE WHEN p_welcome THEN 0 ELSE v_prize_dia+v_cost END,
         diamonds_paid = diamonds_paid + CASE WHEN p_welcome THEN 0 ELSE v_prize_dia END,
         constrained_spins = constrained_spins
                           + CASE WHEN NOT p_welcome AND jsonb_array_length(v_locked) > 0 THEN 1 ELSE 0 END,
         updated_at = now()
   WHERE host_id = v_host
   RETURNING * INTO pool;

  IF v_run.id IS NOT NULL THEN
   UPDATE public.wheel_runs SET spins_done=spins_done+1 WHERE id=v_run.id RETURNING * INTO v_run;
  END IF;
  SELECT COALESCE(p.diamonds, 0) INTO v_dia_after FROM public.profiles p WHERE p.id = v_user;
  IF v_member_after IS NULL THEN
    SELECT COALESCE(m.chip_balance, 0) INTO v_member_after FROM public.club_members m
     WHERE m.club_id = p_club_id AND m.user_id = v_user LIMIT 1;
  END IF;

  v_result:=jsonb_build_object('ok',true,'contract_version',v_contract,'payout_rules_version',2,'minimum_payout_chips',ceil(v_price::numeric*50/v_rate)/100,'minimum_bonus_payout_chips',ceil(v_award.base_diamonds::numeric*150/v_rate)/100,'model',v_domain,'vip',v_vip,'welcome',p_welcome,'daily_bonus',p_mode='daily','bonus_ticket_id',p_bonus_ticket_id,
   'player_cost_diamonds',CASE WHEN p_mode='paid' THEN v_price ELSE 0 END,'entry_value_diamonds',v_price,
   'entry_funded_by',CASE p_mode WHEN 'daily' THEN 'mint' WHEN 'welcome' THEN 'welcome' ELSE 'player' END,
   'purchased_diamonds_used',v_purchased_used,'free_diamonds_used',v_free_used,'payout_unrestricted',v_payout_unrestricted,
   'spin_id',v_spin_id,'club_id',p_club_id,'host_id',v_host,'segment_version',v_contract,'spin_price_diamonds',CASE WHEN p_welcome THEN 0 ELSE v_price END,
   'diamonds_per_chip',v_rate,'segments',v_segments,'outcome',v_outcome,
   'fairness',jsonb_build_object('commit_id',p_commit_id,'server_seed_hash',cm.server_seed_hash,'server_seed',cm.server_seed,'client_seed',v_client,'nonce',v_nonce,'roll',v_roll,'weight_total',v_total,'eligible_ords',to_jsonb(v_eligible),'locked','[]'::jsonb,'domain',v_domain,'previous',v_previous,'weights',to_jsonb(v_weights)),
   'balances',jsonb_build_object('diamonds',v_dia_after,'member_chips',v_member_after),'pool',jsonb_build_object('chips_paid',pool.chips_paid,'diamond_float',pool.diamond_float),'created_at',transaction_timestamp());
  IF held IS NOT NULL THEN v_result:=v_result||jsonb_build_object('chip_prize_reserved',true,'prize_chips',v_prize_chips); END IF;
  IF v_award.id IS NOT NULL THEN v_result:=v_result||jsonb_build_object('bonus',jsonb_build_object('id',v_award.id,'game',v_award.game,'club_id',v_award.club_id,'base_diamonds',v_award.base_diamonds,'entry_diamonds',v_award.entry_diamonds,'boost_multiplier',v_award.boost_multiplier,'cap_cents',v_award.cap_cents,'payout_unrestricted',v_payout_unrestricted)); END IF;
  IF v_secondary IS NOT NULL THEN v_result:=v_result||jsonb_build_object('secondary',v_secondary); END IF;
  IF v_run.id IS NOT NULL THEN v_result:=v_result||jsonb_build_object('auto_run',jsonb_build_object('run_id',v_run.id,'spins',v_run.spins,'spins_done',v_run.spins_done)); END IF;
  v_proof:=jsonb_build_object('fairness',v_result->'fairness','secondary',v_result#>'{secondary,fairness}');
  v_result:=public.fn_diamond_strip_odds(v_result);
  v_result:=jsonb_set(v_result,'{fairness}',(v_result->'fairness')-ARRAY['roll','locked','previous']||jsonb_build_object('checked',true));
  IF v_result ? 'secondary' THEN v_result:=v_result#-'{secondary,fairness}'; END IF;
  INSERT INTO public.wheel_spins
    (id, host_id, host_kind, club_id, user_id, segment_version, spin_price_diamonds, multiplier, diamonds_per_chip,
     commit_id, server_seed_hash, server_seed, client_seed, nonce, roll, weight_total, eligible_ords, locked,
     outcome_ord, outcome_kind, outcome_amount, prize_value_chips, chips_minted, diamond_accrual,
     pool_chips_minted_after, pool_chips_paid_after, pool_diamond_float_after, diamonds_after, member_chips_after,
     is_fixture, is_welcome, bonus_ticket_id, receipt_v2,
     purchased_diamonds_used, free_diamonds_used, payout_unrestricted)
  VALUES
    (v_spin_id, v_host, v_kind, p_club_id, v_user, v_contract,
     CASE WHEN p_welcome THEN 0 ELSE v_price END, v_mult, v_rate,
     cm.id, cm.server_seed_hash, cm.server_seed, v_client, v_nonce, v_roll, v_total, v_eligible, v_locked,
     v_pick.ord, v_pick.kind, (v_outcome->>'amount')::numeric, v_value_chips, 0, v_dia_now,
     pool.chips_minted, pool.chips_paid, pool.diamond_float, v_dia_after, v_member_after,
     v_is_fixture, p_welcome, p_bonus_ticket_id, v_result,
     v_purchased_used, v_free_used, v_payout_unrestricted)
  RETURNING * INTO prior;
  INSERT INTO public.diamond_sealed_spins(spin_id,book,entry_diamonds,previous_ord,previous_super_game,proof) VALUES(v_spin_id,v_book,v_price,v_prev_ord,v_prev_super_game,v_proof);
  SELECT * INTO v_check FROM public.fn_diamond_sealed_wheel_draw(cm.server_seed,v_client,v_nonce,v_prev_ord,v_prev_super_game);
  IF v_check.ord IS DISTINCT FROM v_pick.ord::integer OR v_check.upgrade_ord IS DISTINCT FROM v_second_ord THEN RAISE EXCEPTION 'The Wheel Draw Did Not Check'; END IF;
  UPDATE public.wheel_seed_commits SET consumed_by = v_spin_id WHERE id = cm.id;

  IF p_bonus_ticket_id IS NOT NULL THEN
    UPDATE public.diamond_bonus_spin_tickets SET redeemed_spin_id=v_spin_id,redeemed_at=transaction_timestamp()
     WHERE id=p_bonus_ticket_id;
  END IF;
  RETURN public.fn_wheel_spin_result(prior) || jsonb_build_object('replayed', false);
END $function$;
