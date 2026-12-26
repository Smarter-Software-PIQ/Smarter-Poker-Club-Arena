-- SATELLITE START, EARLY-FINISH CLOSE, OVERLAY AT RISK, AND OWNER ALERT PUNCTUATION HARDENING (2026-12-25)
--
-- Root causes fixed at their authoritative SQL owners:
--   1. public.trg_capture_satellite_economics_on_start():
--      20261114161610 deferred guaranteed-seat overlay funding in fn_ca_fund_overlay_on_lock()
--      until entry close whenever a satellite has a post-start entry period
--      (late_reg_levels/rebuy_levels > 0, late_reg_mins > 0, is_rebuy, is_reentry,
--      or add_on_available), but left trg_capture_satellite_economics_on_start()
--      requiring round(COALESCE(NEW.prize_pool, 0), 2) >= v_required at start.
--      Any under-subscribed deferred-funding satellite (live incident 4522f699,
--      "Satellite Into Sunday 200 Deep Stack", 427.50 pool vs 600.00 3-seat promise)
--      was permanently refused at start with check_violation and never started.
--      Aligned with fn_ca_fund_overlay_on_lock()'s exact post-start entry deferral
--      predicate, recording funded_source_pool = NULL when deferred below v_required
--      (satisfying tournament_satellite_economic_snapshots_check2) while preserving
--      the start-time funding refusal for immediate-close satellites.
--   2. public.fn_apply_prize_guarantee(uuid, text),
--      public.fn_ca_fund_satellite_seats_at_close_locked(uuid),
--      public.fn_settle_satellite_tournament(uuid, uuid):
--      20261114161610 exempted 'engine.fn_settle_tournament_places' and
--      'engine.fn_settle_tournament_final_table_deal' so an event finishing down to
--      one survivor before its entry/rebuy/add-on clock expires can close and fund
--      its pool atomically, but omitted 'engine.fn_settle_satellite_tournament' in
--      all three functions. A cohort satellite finishing down to its lone survivor
--      before its entry/rebuy/add-on window ended could never finalize or settle.
--   3. public.fn_overlay_at_risk(uuid):
--      Checked only t.guaranteed_prize > 0 (plus Nov 3 attendance_floor), leaving
--      every guaranteed-seat MTT satellite (guaranteed_prize = 0, satellite_seats > 0)
--      invisible to pre-start Horse overlay top-up. Seat promises compare against
--      t.prize_pool (buy_in_amount per entry, excluding fee), so entries_needed is
--      ceil(GREATEST(guaranteed_prize, seat_promise) / nullif(buy_in_amount, 0)).
--      Scoped strictly to MTT contracts ('mtt-v1', 'mtt-v2') so seat-first SNG
--      satellites remain untouched.
--   4. public.fn_ca_a_real_alert_reaches_the_owner():
--      Appended format(' %s more of this kind since the last alert.', held_since_page)
--      with no terminal sentence separator when v_summary lacked trailing punctuation,
--      producing run-on owner notifications ("1 MTT(s) past their start time and never
--      started 1 more of this kind since the last alert."). Both the notification bell
--      and Messenger now ensure terminal punctuation before the held-repeat sentence.
--
-- @live-proof: (SELECT bool_and((p.sig, md5(pg_get_functiondef(p.sig::regprocedure))) = (p.sig, p.expected)) FROM (VALUES ('public.trg_capture_satellite_economics_on_start()', '2f4ee3c11a63b27665c9fe4a0204bc29'), ('public.fn_apply_prize_guarantee(uuid,text)', '74a00d8543096a8237be11275148796c'), ('public.fn_ca_fund_satellite_seats_at_close_locked(uuid)', 'f461522730a36affc6a6244c107336e9'), ('public.fn_settle_satellite_tournament(uuid,uuid)', 'a67799d9bfcb8ce412a4ac9c8e57278b'), ('public.fn_overlay_at_risk(uuid)', '0241f065accba286d4e2aa0a9301c3df'), ('public.fn_ca_a_real_alert_reaches_the_owner()', 'b6900183df85c5e962387f3fcc0db769')) AS p(sig, expected))

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $preimage$
DECLARE
  r record;
  v_actual text;
BEGIN
  FOR r IN
    SELECT *
    FROM (VALUES
      ('public.trg_capture_satellite_economics_on_start()', '9a39bb425387ade0232c76f78267d598'),
      ('public.fn_apply_prize_guarantee(uuid,text)', 'e4af2ae76eff01e45cb80729e2e3ac46'),
      ('public.fn_ca_fund_satellite_seats_at_close_locked(uuid)', '88abb3b6e51ef1b753e295dd07b24caa'),
      ('public.fn_settle_satellite_tournament(uuid,uuid)', '5537ad0729a9a2cd9d14c961de5fcee2'),
      ('public.fn_overlay_at_risk(uuid)', 'c67cf06323b076c2daa51c8aec66c7b2'),
      ('public.fn_ca_a_real_alert_reaches_the_owner()', '81ff25ad9fdfe8ea86e5374859fe50c9')
    ) AS t(sig, expected)
  LOOP
    v_actual := md5(pg_get_functiondef(r.sig::regprocedure));
    IF v_actual IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'SATELLITE_START_HARDENING_PREIMAGE_DRIFT: % expected %, got %',
        r.sig, r.expected, v_actual
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $preimage$;

-- 1. Satellite start economics snapshot: honor deferred seat funding when a post-start entry period exists
CREATE OR REPLACE FUNCTION public.trg_capture_satellite_economics_on_start()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_is_start boolean;
  v_is_satellite boolean;
  v_defers_seat_funding boolean;
  v_target public.tournaments%ROWTYPE;
  v_target_id uuid;
  v_seats integer;
  v_ticket numeric;
  v_required numeric;
  v_funded_source_pool numeric;
  v_source_hash text;
  v_target_hash text;
  v_existing public.tournament_satellite_economic_snapshots%ROWTYPE;
BEGIN
  v_is_start := CASE
    WHEN TG_OP='INSERT' THEN upper(COALESCE(NEW.status,'')) IN
      ('RUNNING','COMPLETING','COMPLETED')
    ELSE upper(COALESCE(NEW.status,'')) IN ('RUNNING','COMPLETING','COMPLETED')
      AND upper(COALESCE(OLD.status,'')) NOT IN ('RUNNING','COMPLETING','COMPLETED')
  END;
  IF NOT v_is_start THEN RETURN NEW; END IF;
  v_is_satellite := lower(COALESCE(NEW.variant,''))='satellite'
    OR upper(COALESCE(NEW.tournament_type,''))='SATELLITE'
    OR NEW.satellite_target_id IS NOT NULL;
  IF NOT v_is_satellite THEN RETURN NEW; END IF;

  v_target_id:=NEW.satellite_target_id;
  v_seats:=GREATEST(COALESCE(NEW.satellite_seats,0),0);
  IF v_target_id=NEW.id THEN
    RAISE EXCEPTION 'a satellite cannot target itself' USING ERRCODE='check_violation';
  END IF;
  IF v_target_id IS NULL THEN
    IF v_seats>0 THEN
      RAISE EXCEPTION 'a satellite cannot guarantee seats without a target'
        USING ERRCODE='check_violation';
    END IF;
    v_ticket:=0;
    v_target_hash:=NULL;
  ELSE
    -- Deliberately no target row lock. Every BEFORE trigger in this source
    -- start statement sees the same command snapshot, including the guarantee
    -- overlay that priced/funded the seat. Avoiding a target lock also prevents
    -- a source->target lock inversion with finish's target->source order.
    SELECT * INTO v_target FROM public.tournaments WHERE id=v_target_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'satellite target is missing' USING ERRCODE='foreign_key_violation';
    END IF;
    v_ticket:=round(GREATEST(COALESCE(v_target.buy_in_amount,0),0)
                    +GREATEST(COALESCE(v_target.buy_in_fee,0),0),2);
    IF v_ticket<=0 THEN
      RAISE EXCEPTION 'satellite target ticket value must be positive'
        USING ERRCODE='check_violation';
    END IF;
    v_target_hash:=public.fn_managed_game_contract_hash(
      public.fn_managed_game_contract_document('tournament',to_jsonb(v_target)));
  END IF;

  -- Exact same post-start entry period deferral rule as fn_ca_fund_overlay_on_lock (20261114161610):
  -- when registration, rebuys, re-entries, or an add-on follow the start, guaranteed seats
  -- are funded at entry close (fn_ca_fund_satellite_seats_at_close_locked), never at start.
  v_defers_seat_funding := COALESCE(NEW.late_reg_levels, NEW.rebuy_levels, 0) > 0
    OR COALESCE(NEW.late_reg_mins, 0) > 0
    OR COALESCE(NEW.is_rebuy, false)
    OR COALESCE(NEW.is_reentry, false)
    OR COALESCE(NEW.add_on_available, false);

  v_required:=round(v_seats*v_ticket,2);
  IF round(COALESCE(NEW.prize_pool,0),2)<v_required AND NOT v_defers_seat_funding THEN
    RAISE EXCEPTION
      'satellite cannot start: funded pool % is below advertised seat promise %',
      round(COALESCE(NEW.prize_pool,0),2),v_required
      USING ERRCODE='check_violation';
  END IF;
  v_funded_source_pool := CASE
    WHEN round(COALESCE(NEW.prize_pool,0),2)>=v_required THEN round(COALESCE(NEW.prize_pool,0),2)
    ELSE NULL
  END;
  v_source_hash:=public.fn_managed_game_contract_hash(
    public.fn_managed_game_contract_document('tournament',to_jsonb(NEW)));

  INSERT INTO public.tournament_satellite_economic_snapshots(
    tournament_id,target_tournament_id,configured_seats,ticket_value,
    promised_seat_value,funded_source_pool,source_contract_hash,
    target_contract_hash,source_started_at,capture_source)
  VALUES (
    NEW.id,v_target_id,v_seats,v_ticket,v_required,
    v_funded_source_pool,v_source_hash,v_target_hash,
    NEW.started_at,'start_trigger')
  ON CONFLICT (tournament_id) DO NOTHING;
  SELECT * INTO v_existing
    FROM public.tournament_satellite_economic_snapshots
   WHERE tournament_id=NEW.id;
  IF ROW(v_existing.target_tournament_id,v_existing.configured_seats,
         v_existing.ticket_value,v_existing.promised_seat_value,
         v_existing.source_contract_hash,v_existing.target_contract_hash)
     IS DISTINCT FROM
     ROW(v_target_id,v_seats,v_ticket,v_required,v_source_hash,v_target_hash) THEN
    RAISE EXCEPTION 'satellite start conflicts with its frozen economic promise'
      USING ERRCODE='check_violation';
  END IF;
  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.trg_capture_satellite_economics_on_start() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.trg_capture_satellite_economics_on_start()
  FROM PUBLIC, anon, authenticated, service_role;

-- 2. Prize guarantee authority: admit all three terminal settlement authorities on early finish
CREATE OR REPLACE FUNCTION public.fn_apply_prize_guarantee(p_tournament_id uuid, p_source text DEFAULT 'engine'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_result jsonb;
  v_overlay numeric;
  v_ledger_count integer;
  v_escrow public.tournament_escrow%ROWTYPE;
  v_return jsonb := NULL;
  v_refusal jsonb;
BEGIN
  /* THE LANE BEFORE THE ROW (2026-10-25). G shared, then T(id) exclusive,
     then the tournaments row: the order of every other writer of this
     event. Finalizing the pool here fires the deferred payer, which asks
     for T(id) exclusive at COMMIT; holding the row without the lane made
     that a deadlock with any rebuy, add-on or hand that holds T(id) and
     waits for the row. Re-entrant for callers that already hold it. */
  IF p_tournament_id IS NOT NULL THEN
    PERFORM public.fn_ca_lock_settlement_lane_for_tournament(p_tournament_id);
  END IF;
  /* NO GUARANTEE CHIPS BEFORE THE ENTRY PERIOD ENDS (Dan, 2026-11-14: "NO
     CHIPS ARE EVER EVER EVER SUPPOSED TO GO TO ANY TOURNAMENT 'FOR OVERLAYS'
     UNTIL THE REGISTRATION / REBUY / ADD ON PERIOD HAS OFFICALLY ENDED").
     Every overlay, guarantee promo and Free Buy cutoff funding below moves
     only after registration, rebuys and the add-on have all ended
     (fn_ca_guarantee_entry_period_ended). The three terminal settlement
     authorities close a finished event: once its winner is known no entry
     can follow. */
  IF p_tournament_id IS NOT NULL
     AND COALESCE(p_source,'') NOT IN ('engine.fn_settle_tournament_places',
                                       'engine.fn_settle_tournament_final_table_deal',
                                       'engine.fn_settle_satellite_tournament')
     AND NOT public.fn_ca_guarantee_entry_period_ended(p_tournament_id) THEN
    RETURN jsonb_build_object('ok',false,'reason','entry_period_open','retryable',true,
      'detail','No guarantee chips move until registration, rebuys and the add-on have all ended');
  END IF;
  IF p_tournament_id IS NOT NULL THEN
    PERFORM set_config('ca.guarantee_entry_period_ended',p_tournament_id::text,true);
  END IF;
  /* A GUARANTEE IS A FLOOR (2026-10-01). The start-time overlay part that
     money collected since has made unnecessary goes back to its bank before
     the pool is finalized, so the final pool is max(guarantee, collected).
     One subtransaction with the finalization: a refused finalization rolls
     the return back too, and the caller sees the refusal unchanged. */
  BEGIN
    v_return := public.fn_ca_return_excess_start_overlay_locked(p_tournament_id);
    /* A SATELLITE'S GUARANTEED SEATS ARE FUNDED HERE, AT THE CLOSE (2026-11-14),
       not at its start, whenever it has an entry period after the start. */
    PERFORM public.fn_ca_fund_satellite_seats_at_close_locked(p_tournament_id);
    /* TICKET FUNDING IS PART OF H (2026-11-05): promo above max(0, G - C)
       goes back to the promo wallet before the pool finalizes. */
    /* FREE BUY PROMO MOVES AT THE CUTOFF (2026-11-06): the prize-pool
       promo part is funded once here, after every entry window closed. */
    PERFORM public.fn_ca_fund_free_buy_at_cutoff_locked(p_tournament_id);
    PERFORM public.fn_ca_return_excess_guarantee_promo_locked(p_tournament_id);
    PERFORM public.fn_ca_fund_union_guarantee_promo_locked(p_tournament_id);
    v_result:=public.fn_ca_apply_prize_guarantee_core(
      p_tournament_id,p_source);
    IF COALESCE((v_result->>'ok')::boolean,false) IS NOT TRUE THEN
      v_refusal := v_result;
      RAISE EXCEPTION USING ERRCODE='P0405',
        MESSAGE='guarantee finalization refused; the excess return is rolled back with it';
    END IF;
  EXCEPTION WHEN SQLSTATE 'P0405' THEN
    RETURN v_refusal;
  END;
  v_overlay:=COALESCE((v_result->>'overlay')::numeric,0);
  IF v_overlay::text IN ('NaN','Infinity','-Infinity')
     OR v_overlay<0 OR v_overlay IS DISTINCT FROM round(v_overlay,2) THEN
    RAISE EXCEPTION 'guarantee core returned invalid overlay %',v_overlay
      USING ERRCODE='P0404';
  END IF;
  IF v_overlay>0 THEN
    SELECT count(*) INTO v_ledger_count
      FROM public.chip_ledger l
     WHERE l.idempotency_key=
             'tourney:'||p_tournament_id::text||':guarantee_overlay'
       AND l.tournament_id=p_tournament_id
       AND l.to_type='prize_liability'
       AND l.to_entity_id=p_tournament_id
       AND l.category='overlay'
       AND l.amount=v_overlay
       AND l.from_entity_id=(v_result->>'bank_entity_id')::uuid
       AND l.from_type=CASE WHEN v_result->>'bank_type'='union'
                            THEN 'union_bank' ELSE 'club_treasury' END;
    SELECT * INTO v_escrow
      FROM public.tournament_escrow e
     WHERE e.tournament_id=p_tournament_id
     FOR UPDATE;
    IF v_ledger_count<>1 OR NOT FOUND
       OR COALESCE(v_escrow.enforced,false) IS NOT TRUE
       OR v_result->>'escrow_after' IS NULL
       OR v_escrow.prize_balance IS DISTINCT FROM
            (v_result->>'escrow_after')::numeric THEN
      RAISE EXCEPTION
        'guarantee overlay is not one exact journaled escrow credit'
        USING ERRCODE='P0404';
    END IF;
  END IF;
  RETURN v_result||jsonb_build_object('overlay_journaled',true)
    ||CASE WHEN v_return IS NOT NULL
           THEN jsonb_build_object('excess_overlay_returned',v_return)
           ELSE '{}'::jsonb END;
END;
$function$;

ALTER FUNCTION public.fn_apply_prize_guarantee(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_apply_prize_guarantee(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_apply_prize_guarantee(uuid, text) TO service_role;

-- @probe-for: public.fn_apply_prize_guarantee
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_apply_prize_guarantee(gen_random_uuid(), 'engine.probe');
  IF COALESCE((v_res->>'ok')::boolean, true) IS NOT FALSE
     OR COALESCE(v_res->>'reason', '') <> 'entry_period_open' THEN
    RAISE EXCEPTION 'fn_apply_prize_guarantee probe unexpected response: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 3. Satellite close seat funder: honor the transaction-scoped settlement close marker
CREATE OR REPLACE FUNCTION public.fn_ca_fund_satellite_seats_at_close_locked(p_tournament_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  t public.tournaments%ROWTYPE;
  v_target uuid; v_seat numeric; v_pool numeric; v_short numeric;
  v_union uuid; v_bank numeric; v_fallback numeric; v_from text;
  k text;
BEGIN
  SELECT * INTO t FROM public.tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND OR COALESCE(t.prize_pool_finalized, false) THEN RETURN 0; END IF;
  IF COALESCE(t.satellite_seats, 0) <= 0
     OR NOT (t.variant = 'satellite' OR upper(COALESCE(t.tournament_type, '')) = 'SATELLITE'
             OR t.satellite_target_id IS NOT NULL) THEN
    RETURN 0;
  END IF;
  IF EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = t.club_id AND c.asset = 'diamonds') THEN
    RETURN 0;
  END IF;
  IF COALESCE(current_setting('ca.guarantee_entry_period_ended', true), '') IS DISTINCT FROM p_tournament_id::text THEN
    IF NOT public.fn_ca_guarantee_entry_period_ended(p_tournament_id) THEN
      RAISE EXCEPTION 'GUARANTEE_CHIPS_BEFORE_ENTRY_CLOSE: satellite % seats cannot be funded before its entry period ends',
        p_tournament_id USING ERRCODE = '55000';
    END IF;
  END IF;
  k := 'tourney:' || p_tournament_id::text || ':satellite_seat_overlay';
  IF EXISTS (SELECT 1 FROM public.chip_ledger WHERE idempotency_key = k) THEN RETURN 0; END IF;
  v_target := COALESCE(t.satellite_target_id, t.satellite_target);
  IF v_target IS NULL THEN RETURN 0; END IF;
  SELECT round((COALESCE(t2.buy_in_amount, 0) + COALESCE(t2.buy_in_fee, 0)) * t.satellite_seats, 2)
    INTO v_seat FROM public.tournaments t2 WHERE t2.id = v_target;
  v_pool := round(COALESCE(t.prize_pool, 0), 2);
  v_short := round(GREATEST(0, COALESCE(v_seat, 0) - v_pool), 2);
  IF v_short <= 0 THEN RETURN 0; END IF;

  -- The same banks, order and alerts as the start funding it replaces.
  v_union := CASE WHEN COALESCE(t.is_private, false) THEN NULL ELSE t.union_id END;
  IF v_union IS NOT NULL THEN
    SELECT chip_balance INTO v_bank FROM public.union_wallets WHERE union_id = v_union FOR NO KEY UPDATE;
    v_from := 'union_bank';
    IF COALESCE(v_bank, 0) < v_short THEN
      SELECT chip_treasury INTO v_fallback FROM public.clubs WHERE id = t.club_id FOR NO KEY UPDATE;
      IF COALESCE(v_fallback, 0) >= v_short THEN
        v_from := 'club_treasury';
        PERFORM set_config('app.ledger_autoskip_clubs', '1', true);
        UPDATE public.clubs SET chip_treasury = COALESCE(chip_treasury, 0) - v_short, updated_at = now()
         WHERE id = t.club_id;
        PERFORM set_config('app.ledger_autoskip_clubs', '0', true);
        PERFORM public.fn_raise_server_financial_alert(
          'warning', 'fn_ca_fund_satellite_seats_at_close_locked',
          format('%s took its %s chip seat overlay from the club treasury: the union bank held only %s. The seats WERE funded. Refill the union bank.',
                 COALESCE(t.name, t.id::text), v_short, COALESCE(v_bank, 0)),
          jsonb_build_object('kind', 'overlay_funded_from_fallback', 'tournament_id', t.id,
            'shortfall', v_short, 'union_bank', COALESCE(v_bank, 0), 'club_treasury', COALESCE(v_fallback, 0)),
          t.id::text);
        v_union := NULL;
      ELSE
        PERFORM public.fn_raise_server_financial_alert(
          'critical', 'fn_ca_fund_satellite_seats_at_close_locked',
          format('%s needs %s chips to fund its guaranteed seats. The union bank holds %s and the club treasury holds %s. BOTH are short and the pool was NOT topped up.',
                 COALESCE(t.name, t.id::text), v_short, COALESCE(v_bank, 0), COALESCE(v_fallback, 0)),
          jsonb_build_object('kind', 'overlay_unfunded', 'tournament_id', t.id, 'shortfall', v_short,
            'bank', COALESCE(v_bank, 0), 'club_treasury', COALESCE(v_fallback, 0)),
          t.id::text);
        RETURN 0;
      END IF;
    ELSE
      PERFORM set_config('app.ledger_autoskip_union_wallets', '1', true);
      UPDATE public.union_wallets SET chip_balance = chip_balance - v_short, updated_at = now()
       WHERE union_id = v_union;
      PERFORM set_config('app.ledger_autoskip_union_wallets', '0', true);
    END IF;
  ELSE
    SELECT chip_treasury INTO v_bank FROM public.clubs WHERE id = t.club_id FOR NO KEY UPDATE;
    v_from := 'club_treasury';
    IF COALESCE(v_bank, 0) < v_short THEN
      PERFORM public.fn_raise_server_financial_alert(
        'critical', 'fn_ca_fund_satellite_seats_at_close_locked',
        format('%s needs %s chips to fund its guaranteed seats and the club treasury holds %s. The pool was NOT topped up.',
               COALESCE(t.name, t.id::text), v_short, COALESCE(v_bank, 0)),
        jsonb_build_object('kind', 'overlay_unfunded', 'tournament_id', t.id, 'shortfall', v_short,
          'bank', COALESCE(v_bank, 0)),
        t.id::text);
      RETURN 0;
    END IF;
    PERFORM set_config('app.ledger_autoskip_clubs', '1', true);
    UPDATE public.clubs SET chip_treasury = COALESCE(chip_treasury, 0) - v_short, updated_at = now()
     WHERE id = t.club_id;
    PERFORM set_config('app.ledger_autoskip_clubs', '0', true);
  END IF;

  -- The explicit leg; zz_ca_escrow_overlay_leg credits the event's escrow.
  INSERT INTO public.chip_ledger (
    performed_by, from_type, from_entity_id, to_type, to_entity_id,
    amount, category, club_id, tournament_id, idempotency_key, description)
  VALUES (
    COALESCE(auth.uid(), '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid),
    v_from, COALESCE(v_union, t.club_id), 'prize_liability', t.id,
    v_short, 'overlay', t.club_id, t.id, k,
    format('Satellite Seat Guarantee Funded At Entry Close: %s (%s) was %s short of %s seats worth %s',
           COALESCE(t.name, 'tournament'), t.id::text, v_short, t.satellite_seats, v_seat));
  UPDATE public.tournaments SET prize_pool = round(COALESCE(prize_pool, 0) + v_short, 2)
   WHERE id = t.id;
  RETURN v_short;
END;
$function$;

ALTER FUNCTION public.fn_ca_fund_satellite_seats_at_close_locked(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_ca_fund_satellite_seats_at_close_locked(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: public.fn_ca_fund_satellite_seats_at_close_locked
DO $probe$
DECLARE
  v_funded numeric;
BEGIN
  v_funded := public.fn_ca_fund_satellite_seats_at_close_locked(gen_random_uuid());
  IF v_funded IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'fn_ca_fund_satellite_seats_at_close_locked probe unexpected amount: %', v_funded;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 4. Satellite terminal settlement authority: finalize and fund pool atomically when decided early
CREATE OR REPLACE FUNCTION public.fn_settle_satellite_tournament(p_tournament_id uuid, p_observed_winner_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '30s'
AS $function$
DECLARE
  v_prior_path text := COALESCE(
    current_setting('app.money_path',true),'');
  v_t public.tournaments%ROWTYPE;
  v_finalize jsonb;
  v_result jsonb;
BEGIN
  PERFORM set_config(
    'app.money_path','fn_settle_satellite_tournament',true);
  BEGIN
    -- When a satellite finishes down to its lone survivor before its scheduled
    -- entry/rebuy/add-on clock expires, acquire the canonical satellite finish
    -- lane first (G shared, F exclusive, T(min) & T(max) exclusive, target then
    -- source row lock) and atomically close/fund the entry pool inside this same
    -- settlement transaction so guarantee seats are funded and settled together.
    IF p_tournament_id IS NOT NULL AND p_observed_winner_id IS NOT NULL THEN
      SELECT * INTO v_t FROM public.tournaments t WHERE t.id = p_tournament_id;
      IF FOUND
         AND v_t.status = 'RUNNING'
         AND NOT COALESCE(v_t.prize_pool_finalized, false)
         AND NOT EXISTS (
           SELECT 1 FROM public.tournament_satellite_settlements s
            WHERE s.tournament_id = p_tournament_id
         ) THEN
        PERFORM public.fn_ca_lock_settlement_lane_for_satellite_finish(p_tournament_id);
        SELECT * INTO v_t FROM public.tournaments t WHERE t.id = p_tournament_id;
        IF FOUND
           AND v_t.status = 'RUNNING'
           AND NOT COALESCE(v_t.prize_pool_finalized, false)
           AND NOT EXISTS (
             SELECT 1 FROM public.tournament_satellite_settlements s
              WHERE s.tournament_id = p_tournament_id
           )
           AND (
             SELECT count(*) FROM public.tournament_players tp
              WHERE tp.tournament_id = p_tournament_id
                AND tp.status::text IN ('playing', 'winner')
           ) = 1
           AND EXISTS (
             SELECT 1 FROM public.tournament_players tp
              WHERE tp.tournament_id = p_tournament_id
                AND tp.user_id = p_observed_winner_id
                AND tp.status::text IN ('playing', 'winner')
           )
           AND NOT EXISTS (
             SELECT 1 FROM public.tournament_players tp
              WHERE tp.tournament_id = p_tournament_id
                AND (tp.status IS NULL OR tp.status::text NOT IN ('playing', 'winner', 'eliminated'))
           ) THEN
          v_finalize := public.fn_finalize_tournament_entry_pool_locked(
            p_tournament_id, 'engine.fn_settle_satellite_tournament', 'immediate');
          IF COALESCE((v_finalize->>'ok')::boolean, false) IS NOT TRUE THEN
            RAISE EXCEPTION 'satellite % guarantee/pool finalization refused: %',
              p_tournament_id, COALESCE(v_finalize->>'reason', 'unreadable result')
              USING ERRCODE = '55000';
          END IF;
        END IF;
      END IF;
    END IF;

    v_result :=
      public.fn_settle_satellite_tournament_pre_money_path_gate(
        p_tournament_id,p_observed_winner_id);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('app.money_path',v_prior_path,true);
    RAISE;
  END;
  PERFORM set_config('app.money_path',v_prior_path,true);
  RETURN v_result;
END;
$function$;

ALTER FUNCTION public.fn_settle_satellite_tournament(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_settle_satellite_tournament(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_settle_satellite_tournament(uuid, uuid) TO service_role;

-- @probe-for: public.fn_settle_satellite_tournament
DO $probe$
DECLARE
  v_probe_tid uuid := gen_random_uuid();
  v_not_found boolean := false;
BEGIN
  PERFORM set_config('ca.finish_lane_tournament', v_probe_tid::text, true);
  BEGIN
    PERFORM public.fn_settle_satellite_tournament(v_probe_tid, gen_random_uuid());
  EXCEPTION WHEN SQLSTATE 'P0002' THEN
    v_not_found := true;
  END;
  IF NOT v_not_found THEN
    RAISE EXCEPTION 'fn_settle_satellite_tournament probe did not raise P0002 for missing tournament';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 5. Pre-start overlay risk reader: include MTT guaranteed-seat satellites at buy_in_amount coverage
CREATE OR REPLACE FUNCTION public.fn_overlay_at_risk(p_union uuid DEFAULT NULL::uuid)
 RETURNS TABLE(tournament_id uuid, name text, club_id uuid, status text, start_time timestamp with time zone, buy_in numeric, guaranteed_prize numeric, entries_needed integer, current_players integer, shortfall integer, max_players integer, minutes_to_start numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH admission AS MATERIALIZED (SELECT public.fn_ca_read_mtt_admission_contract() AS abi)
  select t.id, t.name, t.club_id, t.status, t.start_time,
         t.buy_in_amount,
         GREATEST(COALESCE(t.guaranteed_prize, 0), COALESCE(sat.seat_promise, 0)) AS guaranteed_prize,
         coalesce(att.attendance_floor, ceil(GREATEST(COALESCE(t.guaranteed_prize, 0), COALESCE(sat.seat_promise, 0)) / nullif(t.buy_in_amount, 0))::int),
         coalesce(t.current_players, 0),
         greatest(
           least(
             coalesce(att.attendance_floor, ceil(GREATEST(COALESCE(t.guaranteed_prize, 0), COALESCE(sat.seat_promise, 0)) / nullif(t.buy_in_amount, 0))::int)
               - coalesce(t.current_players, 0),
             CASE WHEN a.abi='unlimited-mtt-v2' AND t.format_contract IN ('mtt-v1','mtt-v2') THEN NULL
               ELSE coalesce(t.max_players, 0) - coalesce(t.current_players, 0) END
           ), 0)::int,
         CASE WHEN a.abi='unlimited-mtt-v2' AND t.format_contract IN ('mtt-v1','mtt-v2') THEN NULL ELSE coalesce(t.max_players, 0) END,
         round(extract(epoch from (t.start_time - now())) / 60.0, 1)
  from tournaments t CROSS JOIN admission a
  CROSS JOIN LATERAL public.fn_tournament_entry_split(
    t.buy_in_amount, t.buy_in_fee, t.bounty_amount,
    COALESCE(t.is_bounty,false) OR COALESCE(t.is_pko,false)
      OR COALESCE(t.is_mystery_bounty,false)) funding
  LEFT JOIN LATERAL (
    SELECT round((GREATEST(COALESCE(t2.buy_in_amount, 0), 0) + GREATEST(COALESCE(t2.buy_in_fee, 0), 0)) * t.satellite_seats, 2) AS seat_promise
      FROM public.tournaments t2
     WHERE t2.id = COALESCE(t.satellite_target_id, t.satellite_target)
       AND COALESCE(t.satellite_seats, 0) > 0
       AND t.format_contract IN ('mtt-v1', 'mtt-v2')
       AND (lower(COALESCE(t.variant, '')) = 'satellite'
            OR upper(COALESCE(t.tournament_type, '')) = 'SATELLITE'
            OR t.satellite_target_id IS NOT NULL
            OR t.satellite_target IS NOT NULL)
  ) sat ON true
  LEFT JOIN smarter_private.nov3_tournament_attendance att ON att.tournament_id=t.id
    AND (t.start_time AT TIME ZONE 'America/Chicago')::date=DATE '2026-11-03'
  left join clubs c on c.id = t.club_id
  where (t.guaranteed_prize > 0 OR COALESCE(sat.seat_promise, 0) > 0 OR att.attendance_floor > 0)
    and t.buy_in_amount > 0
    and upper(t.status) in ('SCHEDULED', 'REGISTERING', 'ANNOUNCED', 'RUNNING')
    and t.start_time > now() - interval '30 minutes'
    and t.start_time < now() + interval '3 hours'
    and (p_union is null or c.union_id = p_union or c.id = p_union)
    and coalesce(att.attendance_floor, ceil(GREATEST(COALESCE(t.guaranteed_prize, 0), COALESCE(sat.seat_promise, 0)) / nullif(t.buy_in_amount, 0))::int) > coalesce(t.current_players, 0)
  order by t.start_time asc;
$function$;

ALTER FUNCTION public.fn_overlay_at_risk(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_overlay_at_risk(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_overlay_at_risk(uuid) TO service_role;

-- 6. Owner alert pager: separate summary sentence cleanly before held-repeat count
CREATE OR REPLACE FUNCTION public.fn_ca_a_real_alert_reaches_the_owner()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_new_episode CONSTANT interval := interval '3 hours';
  c_reminder CONSTANT interval := interval '12 hours';
  c_flap_window CONSTANT interval := interval '24 hours';
  c_flap_threshold CONSTANT integer := 3;
  c_flap_cooldown CONSTANT interval := interval '6 hours';
  v_table_id text;
  v_tournament_id text;
  v_entity_tag text;
  v_action_url text;
  v_raw_delay_kind text;
  v_raw_delay_shape text;
  v_delay_kind_label text;
  v_delay_shape_label text;
  v_next_window_start timestamptz;
  v_next_pages_in_window integer;
  v_kind text;
  v_state public.ca_owner_page_state%ROWTYPE;
  v_now timestamptz := clock_timestamp();
  v_page boolean;
  v_title text;
  v_summary text;
  v_held_suffix text;
  v_rec uuid;
BEGIN
  v_kind := public.fn_ca_owner_page_kind(NEW.source, NEW.alertname, NEW.severity);
  IF v_kind IS NULL THEN RETURN NULL; END IF;

  IF v_kind = 'dealing' AND NEW.source = 'alertmanager'
     AND NEW.alertname IN ('SLOTableHasStalled', 'MttPlayStopped', 'MttFleetNotDealing')
     AND NOT public.fn_ca_stall_watch_confirms_people_stuck() THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_state FROM public.ca_owner_page_state WHERE kind = v_kind FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  v_page := v_state.last_firing_at IS NULL
         OR v_now - v_state.last_firing_at >= c_new_episode
         OR v_state.last_paged_at IS NULL
         OR v_now - v_state.last_paged_at >= c_reminder;

  -- Anti-flap dampening (2026-11-21): after 3 pages in 24h, enforce a 6h
  -- minimum cooldown from last_paged_at even if quiet gaps exceed 3h.
  IF v_page
     AND v_state.last_paged_at IS NOT NULL
     AND v_state.window_started_at IS NOT NULL
     AND v_now - v_state.window_started_at < c_flap_window
     AND v_state.pages_in_window >= c_flap_threshold
     AND v_now - v_state.last_paged_at < c_flap_cooldown THEN
    v_page := false;
  END IF;

  IF NOT v_page THEN
    UPDATE public.ca_owner_page_state
       SET last_firing_at = v_now, held_since_page = held_since_page + 1
     WHERE kind = v_kind;
    RETURN NULL;
  END IF;

  v_title := CASE v_kind
               WHEN 'dealing' THEN 'Tables Have Stopped Dealing'
               WHEN 'restarts' THEN 'Engine Restart Storm'
               WHEN 'releases' THEN 'Engine Update Missed At 4 AM'
               WHEN 'daily_window' THEN '3 AM Lobby Close Keeps Failing'
               WHEN 'migrations' THEN 'Merged Migration Not Installed'
               WHEN 'cutover_readiness' THEN '4 AM Engine Update At Risk'
               WHEN 'hand_delay' THEN 'Unintended Delay Between Hands'
               WHEN 'domain_renewal' THEN 'Domain Renewal Due'
               WHEN 'certificate_expiry' THEN 'Certificate Renewal Failed'
               WHEN 'hetzner_blocked' THEN 'Hetzner Blocked Our Servers'
               WHEN 'engine_unreachable' THEN 'Engine Unreachable From Outside'
               WHEN 'stage_held' THEN 'Tournament Day Is Held'
               ELSE 'Money Check Failed'
             END;

  IF v_kind = 'hand_delay' THEN
    v_raw_delay_kind := btrim(COALESCE(NEW.payload->'original_event'->'context'->>'kind', ''));
    v_raw_delay_shape := btrim(COALESCE(NEW.payload->'original_event'->'context'->>'shape', ''));
    v_delay_kind_label := CASE lower(v_raw_delay_kind)
      WHEN 'tournament' THEN 'Tournament'
      WHEN 'cash' THEN 'Cash'
      ELSE initcap(replace(v_raw_delay_kind, '_', ' '))
    END;
    v_delay_shape_label := CASE lower(v_raw_delay_shape)
      WHEN 'all_in_showdown' THEN 'All-In Showdown'
      WHEN 'showdown_river_chips' THEN 'Showdown River Chips'
      WHEN 'showdown_checked_river' THEN 'Showdown Checked River'
      WHEN 'cash_bust' THEN 'Cash Bust'
      WHEN 'rit' THEN 'Run-It-Twice'
      WHEN 'fold' THEN 'Fold'
      ELSE regexp_replace(initcap(replace(v_raw_delay_shape, '_', ' ')), '^All In(\M|\s)', 'All-In\1')
    END;
  END IF;

  -- OWNER ALERT SUMMARY NEVER TRUNCATES MID-WORD (20261215024000).
  v_summary := btrim(COALESCE(
      NULLIF(CASE WHEN v_kind = 'hand_delay' THEN format(
        '%s %s hands have been delayed for %s minutes (p95 +%s ms over the %s ms budget).%s',
        v_delay_kind_label, v_delay_shape_label,
        NEW.payload->'original_event'->'context'->>'sustained_minutes',
        NEW.payload->'original_event'->'context'->>'unintended_p95_ms',
        NEW.payload->'original_event'->'context'->>'budget_ms',
        COALESCE(' ' || NULLIF(NEW.payload->'original_event'->'context'->>'attribution', ''), '')) END, ''),
      NULLIF(CASE WHEN v_kind IN ('releases', 'daily_window', 'migrations', 'cutover_readiness') THEN NEW.payload->>'summary' END, ''),
      NULLIF(NEW.payload->'alert'->'annotations'->>'summary', ''),
      NULLIF(NEW.payload->'original_event'->>'summary', ''),
      NULLIF(NEW.payload->>'summary', ''),
      NULLIF(btrim(NEW.payload->'original_notification'->>'message'), ''),
      NULLIF(NEW.payload->'original_notification'->>'title', ''),
      NEW.alertname));
  IF length(v_summary) > 500 THEN
    v_summary := regexp_replace(left(v_summary, 497), '\s+\S*$', '') || '...';
  END IF;

  IF v_state.window_started_at IS NULL OR v_now - v_state.window_started_at >= c_flap_window THEN
    v_next_window_start := v_now;
    v_next_pages_in_window := 1;
  ELSE
    v_next_window_start := v_state.window_started_at;
    v_next_pages_in_window := COALESCE(v_state.pages_in_window, 0) + 1;
  END IF;

  v_table_id := COALESCE(
    NULLIF(btrim(NEW.payload->'original_event'->'context'->>'table_id'), ''),
    NULLIF(btrim(NEW.payload->'original_event'->>'table_id'), ''),
    NULLIF(btrim(NEW.payload->'alert'->'labels'->>'table_id'), ''),
    NULLIF(btrim(NEW.payload->>'table_id'), ''),
    NULLIF(btrim(NEW.payload->'original_notification'->'data'->>'table_id'), ''));
  v_tournament_id := COALESCE(
    NULLIF(btrim(NEW.payload->'original_event'->'context'->>'tournament_id'), ''),
    NULLIF(btrim(NEW.payload->'original_event'->>'tournament_id'), ''),
    NULLIF(btrim(NEW.payload->'alert'->'labels'->>'tournament_id'), ''),
    NULLIF(btrim(NEW.payload->>'tournament_id'), ''),
    NULLIF(btrim(NEW.payload->'original_notification'->'data'->>'tournament_id'), ''));
  v_entity_tag := concat_ws(' ',
    CASE WHEN v_table_id IS NOT NULL AND position(left(v_table_id, 8) in v_summary) = 0
         THEN format('[table %s]', left(v_table_id, 8)) END,
    CASE WHEN v_tournament_id IS NOT NULL AND position(left(v_tournament_id, 8) in v_summary) = 0
         THEN format('[tournament %s]', left(v_tournament_id, 8)) END);
  IF v_entity_tag <> '' THEN
    v_summary := left(v_summary || ' ' || v_entity_tag, 540);
  END IF;

  v_held_suffix := CASE
    WHEN v_state.held_since_page > 0 THEN
      (CASE WHEN v_summary <> '' AND right(v_summary, 1) NOT IN ('.', '!', '?') THEN '.' ELSE '' END)
      || format(' %s more of this kind since the last alert.', v_state.held_since_page)
    ELSE ''
  END;

  v_action_url := CASE
    WHEN v_kind = 'money' THEN '/hub/club-arena/financial-incidents'
    WHEN v_tournament_id IS NOT NULL THEN '/hub/club-arena/tournaments/' || v_tournament_id
    WHEN v_table_id IS NOT NULL THEN '/hub/club-arena/table/' || v_table_id
    ELSE '/hub/club-arena'
  END;

  FOR v_rec IN
    SELECT DISTINCT r.user_id FROM public.ca_incident_recipients r
     WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL
  LOOP
    PERFORM public.fn_raise_notification(
      v_rec, 'system', v_title,
      v_summary || v_held_suffix,
      v_action_url,
      jsonb_build_object(
        'source', 'owner-real-alert',
        'alert_source', NEW.source,
        'kind', v_kind,
        'alert', NEW.alertname,
        'inbox_id', NEW.id,
        'held_since_last_page', v_state.held_since_page,
        'pages_in_24h', v_next_pages_in_window,
        'table_id', v_table_id,
        'tournament_id', v_tournament_id,
        'action_url', v_action_url
      ));
  END LOOP;

  -- OWNER_PAGE_REACHES_MESSENGER_20261225 (owner order 2026-12-25: "IF ITS A
  -- CRITICAL ISSUE, IT SHOULD BE SENT TO MY MESSENGER INSIDE OF SMARTER POKER").
  -- The page just sent to the bell also goes to the owner's Messenger, once per
  -- alert row, from the SmarterPokerOfficial sender. A failure here is a
  -- warning and never takes back the bell.
  BEGIN
    PERFORM public.fn_send_message_once(
      smarter_private.reliability_owner_conversation(),
      (SELECT rs.system_sender_id FROM smarter_private.reliability_settings rs WHERE rs.id),
      md5('owner-real-alert:' || NEW.id::text)::uuid,
      left(upper(v_title) || E'\n' || v_summary
           || v_held_suffix
           || E'\nOpen: https://smarter.poker' || v_action_url, 2000),
      'text',
      jsonb_build_object('kind', 'owner_critical_alert', 'alert_kind', v_kind, 'alert', NEW.alertname,
                         'inbox_id', NEW.id, 'action_url', v_action_url));
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'owner page % did not reach Messenger: %', NEW.id, SQLERRM;
  END;

  UPDATE public.ca_owner_page_state
     SET last_firing_at = v_now, last_paged_at = v_now, held_since_page = 0,
         pages_sent = pages_sent + 1,
         window_started_at = v_next_window_start,
         pages_in_window = v_next_pages_in_window
   WHERE kind = v_kind;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
    RAISE;
  END IF;
  RAISE WARNING 'fn_ca_a_real_alert_reaches_the_owner failed for %: %', NEW.id, SQLERRM;
  RETURN NULL;
END;
$function$;

ALTER FUNCTION public.fn_ca_a_real_alert_reaches_the_owner() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_ca_a_real_alert_reaches_the_owner()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_a_real_alert_reaches_the_owner() TO service_role;

DO $postimage$
DECLARE
  r record;
  v_actual text;
  v_secdef boolean;
BEGIN
  FOR r IN
    SELECT *
    FROM (VALUES
      ('public.trg_capture_satellite_economics_on_start()', '2f4ee3c11a63b27665c9fe4a0204bc29', true),
      ('public.fn_apply_prize_guarantee(uuid,text)', '74a00d8543096a8237be11275148796c', true),
      ('public.fn_ca_fund_satellite_seats_at_close_locked(uuid)', 'f461522730a36affc6a6244c107336e9', true),
      ('public.fn_settle_satellite_tournament(uuid,uuid)', 'a67799d9bfcb8ce412a4ac9c8e57278b', true),
      ('public.fn_overlay_at_risk(uuid)', '0241f065accba286d4e2aa0a9301c3df', true),
      ('public.fn_ca_a_real_alert_reaches_the_owner()', 'b6900183df85c5e962387f3fcc0db769', true)
    ) AS t(sig, expected, secdef)
  LOOP
    v_actual := md5(pg_get_functiondef(r.sig::regprocedure));
    SELECT prosecdef INTO v_secdef FROM pg_proc WHERE oid = r.sig::regprocedure;
    IF v_actual IS DISTINCT FROM r.expected OR v_secdef IS DISTINCT FROM r.secdef THEN
      RAISE EXCEPTION 'SATELLITE_START_HARDENING_POSTIMAGE_DRIFT: % expected % (secdef=%), got % (secdef=%)',
        r.sig, r.expected, r.secdef, v_actual, v_secdef
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $postimage$;

COMMIT;
