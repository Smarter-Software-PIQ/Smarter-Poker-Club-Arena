-- A SATELLITE DECIDED EARLY SETTLES, AND A SHORT ONE IS FILLED (2026-12-25).
--
-- Two siblings of the start refusal fixed by 20261225182843 (Satellite Into
-- Sunday 200 Deep Stack, 4522f699). Both came from 20261114161610 and the
-- overlay guard being written for a cash guarantee and never for a seat one.
--
-- 1. A SATELLITE DOWN TO ONE PLAYER BEFORE ITS ENTRY PERIOD ENDS COULD NOT END.
--    20261114161610 lets the place and the final-table settlements close and
--    fund a finished event early, because no entry can follow its winner. The
--    satellite settlement was left out, so its pool could never be finalized
--    and its own gate refuses an unfinalized pool. It would have frozen with
--    one player left. fn_settle_satellite_tournament now closes and funds the
--    pool in its own transaction, under the satellite finish lane, and only
--    when exactly one player is live, it is the observed winner and every
--    other entry is eliminated. The seat funder accepts the close that
--    fn_apply_prize_guarantee has already marked for this event.
--
-- 2. NOBODY FILLED A SEAT GUARANTEE. fn_overlay_at_risk read guaranteed_prize
--    only, and a seat satellite carries 0 there, so the Horses never saw that
--    4522f699 stood at 19 entries of the 27 its three seats need. It now reads
--    the larger of the two promises, for MTTs only.
--
-- 3. A SHORT BANK LOCKED A SHORT POOL. When neither bank could cover the seats
--    the funder returned 0 and the close finalized the short pool anyway, since
--    the finalizer checks only guaranteed_prize. A finalized pool is never
--    funded again, so the settlement would have refused for ever, refilled bank
--    or not. The close is now refused until the seats can be funded, exactly as
--    a chip guarantee is. Found in independent review before this merged.
--
-- Unchanged: overlay timing (nothing moves while more than one player is
-- live and entry is open), banks, amounts and idempotency keys. No chips,
-- balances or settled rows move at install. First written in #14495.
--
-- @live-proof: (SELECT bool_and(md5(pg_get_functiondef(p.sig::regprocedure)) = p.expected) FROM (VALUES ('public.fn_apply_prize_guarantee(uuid,text)', '9d553566ed0dc0f081bfceee6412bc66'), ('public.fn_ca_fund_satellite_seats_at_close_locked(uuid)', 'b65308fa9f38047bfd2f0f61ffd85389'), ('public.fn_settle_satellite_tournament(uuid,uuid)', 'a67799d9bfcb8ce412a4ac9c8e57278b'), ('public.fn_overlay_at_risk(uuid)', '0241f065accba286d4e2aa0a9301c3df')) AS p(sig, expected))
BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('public.fn_apply_prize_guarantee(uuid,text)', 'e4af2ae76eff01e45cb80729e2e3ac46'),
      ('public.fn_ca_fund_satellite_seats_at_close_locked(uuid)', '88abb3b6e51ef1b753e295dd07b24caa'),
      ('public.fn_settle_satellite_tournament(uuid,uuid)', '5537ad0729a9a2cd9d14c961de5fcee2'),
      ('public.fn_overlay_at_risk(uuid)', 'c67cf06323b076c2daa51c8aec66c7b2')
    ) AS t(sig, expected)
  LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'SATELLITE_EARLY_SETTLE_PREIMAGE_DRIFT: %', r.sig USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $preimage$;

-- 1. Prize guarantee authority: admit all three terminal settlement authorities on early finish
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
  EXCEPTION
    WHEN SQLSTATE 'P0405' THEN
      RETURN v_refusal;
    WHEN SQLSTATE 'P0407' THEN
      -- A seat guarantee nobody can fund yet refuses the close, as a chip
      -- guarantee does. The pool stays open and the next attempt pays it.
      PERFORM public.fn_raise_server_financial_alert(
        'critical', 'fn_ca_fund_satellite_seats_at_close_locked', SQLERRM || '. The entry close waits for the bank.',
        jsonb_build_object('kind', 'overlay_unfunded', 'tournament_id', p_tournament_id), p_tournament_id::text);
      RETURN jsonb_build_object('ok', false, 'reason', 'satellite_seats_unfunded: ' || SQLERRM, 'retryable', true);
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

-- 2. Satellite close seat funder: honor the transaction-scoped settlement close marker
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
  -- @lifecycle-exclusive-lock: the entry period closes here; the finalizer already holds this row FOR UPDATE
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
        -- Finalizing a short pool would lock it: no later refill could fund the
        -- seats and the settlement would refuse for ever. The close waits.
        RAISE EXCEPTION '% needs % chips to fund its guaranteed seats. The union bank holds % and the club treasury holds %',
          COALESCE(t.name, t.id::text), v_short, COALESCE(v_bank, 0), COALESCE(v_fallback, 0)
          USING ERRCODE = 'P0407';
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
      RAISE EXCEPTION '% needs % chips to fund its guaranteed seats and the club treasury holds %',
        COALESCE(t.name, t.id::text), v_short, COALESCE(v_bank, 0)
        USING ERRCODE = 'P0407';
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

-- 3. Satellite terminal settlement authority: finalize and fund pool atomically when decided early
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
  EXCEPTION
    WHEN SQLSTATE 'P0002' THEN
      v_not_found := true;
    WHEN SQLSTATE '55000' THEN
      -- The settlement gate was reached: it reads the admission contract row,
      -- which a schema-only copy of production does not hold.
      IF SQLERRM <> 'MTT_ADMISSION_CONTRACT_MISSING_OR_UNKNOWN' THEN RAISE; END IF;
      v_not_found := true;
  END;
  IF NOT v_not_found THEN
    RAISE EXCEPTION 'fn_settle_satellite_tournament probe did not raise P0002 for missing tournament';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 4. Pre-start overlay risk reader: include MTT guaranteed-seat satellites at buy_in_amount coverage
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

-- The rehearsal copy has production's schema and none of its rows, so the
-- admission contract this reads may be missing there. Production always has it.
-- @probe-for: public.fn_overlay_at_risk
DO $probe$
BEGIN
  BEGIN
    PERFORM count(*) FROM public.fn_overlay_at_risk(gen_random_uuid());
  EXCEPTION WHEN SQLSTATE '55000' THEN
    IF SQLERRM <> 'MTT_ADMISSION_CONTRACT_MISSING_OR_UNKNOWN' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $postimage$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('public.fn_apply_prize_guarantee(uuid,text)', '9d553566ed0dc0f081bfceee6412bc66'),
      ('public.fn_ca_fund_satellite_seats_at_close_locked(uuid)', 'b65308fa9f38047bfd2f0f61ffd85389'),
      ('public.fn_settle_satellite_tournament(uuid,uuid)', 'a67799d9bfcb8ce412a4ac9c8e57278b'),
      ('public.fn_overlay_at_risk(uuid)', '0241f065accba286d4e2aa0a9301c3df')
    ) AS t(sig, expected)
  LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'SATELLITE_EARLY_SETTLE_POSTIMAGE_DRIFT: % is %', r.sig, md5(pg_get_functiondef(r.sig::regprocedure)) USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $postimage$;

COMMIT;
