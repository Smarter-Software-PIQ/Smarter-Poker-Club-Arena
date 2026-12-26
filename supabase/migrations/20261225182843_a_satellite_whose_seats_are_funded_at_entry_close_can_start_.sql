-- 20261225182843_a_satellite_whose_seats_are_funded_at_entry_close_can_start_
-- @live-proof: position('v_funded_at_close' in pg_get_functiondef('public.trg_capture_satellite_economics_on_start()'::regprocedure)) > 0
--
-- A SATELLITE WHOSE SEATS ARE FUNDED AT ENTRY CLOSE CAN START BELOW ITS PROMISE.
--
-- WHAT HAPPENED (read from production 2026-12-25 18:2x UTC):
--   Satellite Into Sunday 200 Deep Stack (4522f699), booked 17:15Z, 19 entries,
--   prize_pool 427.50, 3 guaranteed seats x 200.00 = 600.00, late registration
--   9 levels, rebuys, re-entry and an add-on. At 18:22Z it was still
--   REGISTERING. engine-01 logged, every ~7 s since the start time:
--     [Tournament.launch_completion_unproven] ... satellite cannot start:
--     funded pool 427.50 is below advertised seat promise 600.00
--   TournamentNeverStarted fired 17:31Z (MttStartedLate 17:21Z).
--
-- WHY:
--   20261114161610 (owner law, Dan 2026-11-14: no overlay chips before the
--   entry period ends) moved the guaranteed-seat funding of a satellite with
--   late registration / rebuy / re-entry / add-on from the start
--   (fn_ca_fund_overlay_on_lock) to the close
--   (fn_ca_fund_satellite_seats_at_close_locked inside fn_apply_prize_guarantee).
--   trg_capture_satellite_economics_on_start (20260908042300), which runs last
--   on the start statement (zzzz_), was not changed: it still refuses any start
--   whose pool is below the seat promise. For a satellite with an entry period
--   after its start the pool is never topped up before the start, so an
--   under-subscribed one can never start: the two rules deadlock. It went
--   unseen for six weeks because every satellite since had enough entries
--   (228 completed in 14 days, none below promise); Christmas was the first
--   thin field.
--
-- THE CHANGE:
--   The refusal still applies, unchanged, to a satellite whose entry closes at
--   its start (funded at the start by fn_ca_fund_overlay_on_lock, which runs
--   first). For a satellite whose entry period runs past its start (the same
--   predicate fn_ca_fund_overlay_on_lock uses to defer), a pool below the
--   promise is not refused: the shortfall is funded once at the close. Its
--   snapshot records funded_source_pool NULL (the table CHECK already allows
--   NULL; 9 contract_history rows carry it) instead of an unfunded figure. The
--   promise itself (configured seats, ticket value, both contract hashes) is
--   frozen exactly as before, so the finish pays the same frozen plan.
--
-- Not changed: overlay timing, fn_apply_prize_guarantee, the readiness guard,
-- the frozen-promise conflict check. No chips, balances or settled rows move.
-- Function image only, one transaction, md5-guarded against the installed
-- image (read 2026-12-25 18:2x UTC).
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$ BEGIN
  IF md5(pg_get_functiondef('public.trg_capture_satellite_economics_on_start()'::regprocedure))
       IS DISTINCT FROM '9a39bb425387ade0232c76f78267d598' THEN
    RAISE EXCEPTION 'SATELLITE_START_CAPTURE_SOURCE_CHANGED: qualify against the current installed image';
  END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION public.trg_capture_satellite_economics_on_start()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_is_start boolean;
  v_is_satellite boolean;
  v_target public.tournaments%ROWTYPE;
  v_target_id uuid;
  v_seats integer;
  v_ticket numeric;
  v_required numeric;
  v_funded_at_close boolean;
  v_funded_pool numeric;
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
  v_required:=round(v_seats*v_ticket,2);
  v_funded_pool:=round(COALESCE(NEW.prize_pool,0),2);
  -- NO OVERLAY CHIPS BEFORE THE ENTRY PERIOD ENDS (20261114161610). A satellite
  -- with late registration, rebuys, re-entry or an add-on has its guaranteed
  -- seats funded at the close (fn_ca_fund_satellite_seats_at_close_locked), not
  -- here; this is the same predicate fn_ca_fund_overlay_on_lock defers on. Its
  -- start is not refused for a pool the close will top up, and its snapshot
  -- records no funded figure. A satellite whose entry closes at the start was
  -- funded by fn_ca_fund_overlay_on_lock earlier in this statement and is
  -- still refused if that left it short.
  v_funded_at_close := COALESCE(NEW.late_reg_levels, NEW.rebuy_levels, 0) > 0
     OR COALESCE(NEW.late_reg_mins, 0) > 0
     OR COALESCE(NEW.is_rebuy, false) OR COALESCE(NEW.is_reentry, false)
     OR COALESCE(NEW.add_on_available, false);
  IF v_funded_pool<v_required THEN
    IF NOT v_funded_at_close THEN
      RAISE EXCEPTION
        'satellite cannot start: funded pool % is below advertised seat promise %',
        v_funded_pool,v_required
        USING ERRCODE='check_violation';
    END IF;
    v_funded_pool:=NULL;
  END IF;
  v_source_hash:=public.fn_managed_game_contract_hash(
    public.fn_managed_game_contract_document('tournament',to_jsonb(NEW)));

  INSERT INTO public.tournament_satellite_economic_snapshots(
    tournament_id,target_tournament_id,configured_seats,ticket_value,
    promised_seat_value,funded_source_pool,source_contract_hash,
    target_contract_hash,source_started_at,capture_source)
  VALUES (
    NEW.id,v_target_id,v_seats,v_ticket,v_required,
    v_funded_pool,v_source_hash,v_target_hash,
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

-- Already closed in production; stated here so this file can never reopen it.
REVOKE EXECUTE ON FUNCTION public.trg_capture_satellite_economics_on_start() FROM PUBLIC, anon, authenticated;

DO $postimage$ BEGIN
  IF md5(pg_get_functiondef('public.trg_capture_satellite_economics_on_start()'::regprocedure))
       IS DISTINCT FROM '0c9875ba1a0f4bae0e2e4c7d826cef5e' THEN
    RAISE EXCEPTION 'SATELLITE_START_CAPTURE_POSTIMAGE_MISMATCH';
  END IF;
END $postimage$;

COMMIT;
