-- EARLY COHORT SATELLITE QUALIFIER CLOSE AND EARLY UNION GUARANTEE PROMO FUNDING (2026-12-26).
--
-- Follow-up to 20261225182843 and 20261226045607 (Satellite Into Sunday 200
-- Deep Stack, 4522f699). Close-out audit of every connected early-finish and
-- dealing transition uncovered two remaining SQL gaps:
--
-- 1. MULTI-SEAT COHORT SATELLITES DECIDED EARLY WITH FIELD < SEATS CRASHED 23514
--    ON LEGACY V2 SETTLEMENT. 94.7% of MTT satellites use format_contract =
--    'mtt-v2' (cohort qualifier settlement, receipt_version = 3). Routing an
--    early-decided 3-seat cohort satellite with 2 entrants into legacy
--    fn_settle_satellite_tournament (receipt_version = 2) fails with 23514
--    ('satellite % pool needs 3 ticket/remainder finishers but field has 2')
--    because only fn_materialize_satellite_entitlements_locked +
--    fn_ca_settle_satellite_cohort (receipt_version = 3) clamp awarded tickets
--    to v_field and attach any excess remainder to slot v_field.
--    fn_get_satellite_qualifier_state(uuid), which already holds
--    fn_ca_lock_satellite_answer_lane and target-then-source FOR UPDATE, now
--    atomically closes and funds the pool via fn_finalize_tournament_entry_pool_locked
--    when an unfinalized RUNNING cohort satellite has busted down to 1 settled
--    live survivor with zero unresolved players, pending knockouts, or open
--    hand post-commits, then materializes entitlements and answers 'qualifying'
--    when full_ticket_count >= 2 (or 'continuing' -> engine 'legacy' when < 2).
--
-- 2. EARLY-DECIDED UNION GUARANTEED MTTS WERE REFUSED BY PROMO FUNDING.
--    20261114161610 allowed the terminal settlement authorities to close and
--    fund a finished event inside late registration by setting transaction-local
--    ca.guarantee_entry_period_ended = p_tournament_id::text in
--    fn_apply_prize_guarantee, without updating
--    fn_ca_fund_union_guarantee_promo_locked(uuid), which still raised
--    'guarantee promo cannot fund before registration closes' whenever
--    fn_tournament_late_registration_open(t.id) was true on a RUNNING event.
--    fn_ca_fund_union_guarantee_promo_locked now honors
--    ca.guarantee_entry_period_ended = p_tournament_id::text.
--
-- Unchanged: overlay timing while > 1 player is live and entry is open, lock
-- ordering, banks, amounts, ACLs, and idempotency keys. No rows move at install.
--
-- @live-proof: (SELECT bool_and(md5(pg_get_functiondef(p.sig::regprocedure)) = p.expected) FROM (VALUES ('public.fn_ca_fund_union_guarantee_promo_locked(uuid)', 'f6c46bd73753986a14567697b7252a6e'), ('public.fn_get_satellite_qualifier_state(uuid)', '2f2263eb3f689c294b8d36a68e70dfe3')) AS p(sig, expected)) AND (SELECT bool_and(p.prosecdef AND p.proowner = 'postgres'::regrole AND COALESCE(p.proacl::text, '') = e.acl) FROM (VALUES ('public.fn_ca_fund_union_guarantee_promo_locked(uuid)', '{postgres=X/postgres,service_role=X/postgres}'), ('public.fn_get_satellite_qualifier_state(uuid)', '{postgres=X/postgres,service_role=X/postgres}')) AS e(sig, acl) JOIN pg_proc p ON p.oid = e.sig::regprocedure)
BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('public.fn_ca_fund_union_guarantee_promo_locked(uuid)', '23798a4253ba93f5e540fafb5ca7d43f'),
      ('public.fn_get_satellite_qualifier_state(uuid)', '3d7d6152ba1406ba9865fa5450b5505f')
    ) AS t(sig, expected)
  LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'EARLY_COHORT_SATELLITE_AND_PROMO_PREIMAGE_DRIFT: % is % (expected %)',
        r.sig, md5(pg_get_functiondef(r.sig::regprocedure)), r.expected
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $preimage$;

-- 1. Union net-guarantee promo funder: honor the transaction-scoped settlement close marker on early finish
CREATE OR REPLACE FUNCTION public.fn_ca_fund_union_guarantee_promo_locked(p_tournament_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
 t public.tournaments%ROWTYPE; due numeric; k text; prev text;
 before_bank numeric; after_bank numeric; before_escrow numeric;
BEGIN
 PERFORM public.fn_ca_lock_settlement_lane_for_tournament(p_tournament_id);
 -- @lifecycle-exclusive-lock: net guarantee promo funding at entry close locks the event lifecycle row under the tournament settlement lane
 SELECT * INTO t FROM public.tournaments WHERE id=p_tournament_id FOR UPDATE;
 IF NOT FOUND OR coalesce(t.prize_pool_finalized,false) OR t.union_id IS NULL
   OR coalesce(t.is_private,false) OR coalesce(t.guaranteed_prize,0)<=0
   OR public.fn_poker_diamond_tournament(p_tournament_id) THEN RETURN 0; END IF;
 due:=round((public.fn_ca_guarantee_funding(p_tournament_id)->>'house_due')::numeric,2);
 IF due IS NULL OR due<=0 THEN RETURN 0; END IF;
 IF COALESCE(current_setting('ca.guarantee_entry_period_ended', true), '') IS DISTINCT FROM p_tournament_id::text THEN
   IF public.fn_tournament_late_registration_open(t.id) THEN
     RAISE EXCEPTION 'guarantee promo cannot fund before registration closes'; END IF;
 END IF;
 k:='tourney:'||p_tournament_id::text||':net_guarantee_promo';
 IF EXISTS(SELECT 1 FROM public.chip_ledger WHERE idempotency_key=k) THEN
   RAISE EXCEPTION 'existing guarantee promo receipt conflicts with outstanding shortfall';
 END IF;
 PERFORM public.fn_ca_escrow_apply(p_tournament_id,'Net guarantee promo prelock');
 SELECT prize_balance INTO STRICT before_escrow FROM public.tournament_escrow
   WHERE tournament_id=p_tournament_id FOR UPDATE;
 SELECT promo_wallet INTO STRICT before_bank FROM public.union_wallets
   WHERE union_id=t.union_id FOR UPDATE;
 IF before_bank IS NULL OR before_bank::text IN ('NaN','Infinity','-Infinity') OR before_bank<due THEN
   RAISE EXCEPTION 'union promo wallet cannot fund guarantee shortfall'; END IF;
 prev:=current_setting('app.ledger_autoskip_union_wallets',true);
 PERFORM set_config('app.ledger_autoskip_union_wallets','1',true);
 UPDATE public.union_wallets SET promo_wallet=promo_wallet-due,updated_at=now()
   WHERE union_id=t.union_id AND promo_wallet>=due RETURNING promo_wallet INTO after_bank;
 PERFORM set_config('app.ledger_autoskip_union_wallets',coalesce(prev,''),true);
 IF after_bank IS DISTINCT FROM before_bank-due THEN RAISE EXCEPTION 'union promo debit mismatch'; END IF;
 INSERT INTO public.chip_ledger(performed_by,from_type,from_entity_id,from_label,
   to_type,to_entity_id,to_label,amount,category,club_id,tournament_id,idempotency_key,description,metadata)
 VALUES(coalesce(auth.uid(),'2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid),
   'union_wallet',t.union_id,'union_wallets.promo_wallet','prize_liability',t.id,
   'tournament_escrow.prize_balance',due,'promo_send',t.club_id,t.id,k,
   'Union Promo Funds Net Tournament Guarantee At Registration Close',
   jsonb_build_object('kind','net_guarantee_promo','rake_excluded',t.total_rake,
     'prize_part',due,'bounty_part',0,'source_balance_before',before_bank,'source_balance_after',after_bank));
 PERFORM public.fn_ca_escrow_apply(t.id,'Net guarantee promo',p_gross_in=>due);
 UPDATE public.tournaments SET prize_pool=coalesce(prize_pool,0)+due WHERE id=t.id;
 IF (SELECT prize_balance FROM public.tournament_escrow WHERE tournament_id=t.id)
      IS DISTINCT FROM before_escrow+due
   OR (public.fn_ca_guarantee_funding(t.id)->>'house_due')::numeric<>0 THEN
   RAISE EXCEPTION 'net guarantee promo did not fund exact escrow and liability';
 END IF;
 RETURN due;
END;
$function$;

ALTER FUNCTION public.fn_ca_fund_union_guarantee_promo_locked(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_ca_fund_union_guarantee_promo_locked(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_fund_union_guarantee_promo_locked(uuid) TO service_role;

-- @probe-for: public.fn_ca_fund_union_guarantee_promo_locked
DO $probe$
DECLARE
  v_promo numeric;
BEGIN
  v_promo := public.fn_ca_fund_union_guarantee_promo_locked(gen_random_uuid());
  IF v_promo IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'fn_ca_fund_union_guarantee_promo_locked probe unexpected amount: %', v_promo;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 2. Satellite cohort qualifier state authority: atomically finalize and materialize entitlements when decided down to 1 survivor early
CREATE OR REPLACE FUNCTION public.fn_get_satellite_qualifier_state(p_tournament_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '30s'
AS $function$
DECLARE t public.tournaments%ROWTYPE; h public.tournament_satellite_settlements%ROWTYPE;
 e jsonb; n integer; ids uuid[]; unresolved boolean; target_id uuid;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'service_role required' USING ERRCODE='42501'; END IF;
 IF public.fn_ca_lock_mtt_admission_contract() IS DISTINCT FROM 'unlimited-mtt-v2' THEN
  RAISE EXCEPTION 'satellite qualifier admission is not activated' USING ERRCODE='55000';
 END IF;
 -- The same lane serializes this answer with an unknown prior finish, so a
 -- lost response cannot release a replacement dealer while its payer runs.
 -- Answer-only (2026-10-03): F shared, both T keys exclusive. The payer
 -- (F exclusive, both T keys) is still waited for; unrelated finishes are not.
 PERFORM public.fn_ca_lock_satellite_answer_lane(p_tournament_id);
 -- Retain the existing target-before-source row order, including the lazy
 -- entitlement materializer. A source-first read lock could invert its order.
 SELECT * INTO t FROM public.tournaments WHERE id=p_tournament_id;
 target_id:=coalesce(t.satellite_target_id,t.satellite_target);
 -- @lifecycle-exclusive-lock: satellite qualifier state and early-finish pool close lock target then source lifecycle rows under the satellite answer lane
 PERFORM 1 FROM public.tournaments x WHERE x.id IN (p_tournament_id,target_id)
   ORDER BY CASE WHEN x.id=p_tournament_id THEN 1 ELSE 0 END,x.id FOR UPDATE;
 SELECT * INTO t FROM public.tournaments WHERE id=p_tournament_id;
 IF NOT FOUND OR (t.format_contract='mtt-v2' OR (t.format_contract='sng-v1' AND public.fn_ca_is_fixed_sng_satellite(to_jsonb(t)))) IS NOT TRUE
   OR target_id IS NULL OR target_id=p_tournament_id
   OR coalesce(t.satellite_target_id,t.satellite_target) IS DISTINCT FROM target_id
   OR (t.satellite_target_id IS NOT NULL AND t.satellite_target IS NOT NULL
       AND t.satellite_target_id<>t.satellite_target) THEN
  RAISE EXCEPTION 'satellite qualifier source format unproven' USING ERRCODE='55000';
 END IF;
 SELECT * INTO h FROM public.tournament_satellite_settlements WHERE tournament_id=p_tournament_id FOR UPDATE;
 IF FOUND THEN
  IF h.receipt_version=2 THEN
   RETURN jsonb_build_object('ok',true,'state','completed_single_winner','tournament_id',p_tournament_id,
     'receipt',public.fn_ca_satellite_settlement_receipt(p_tournament_id,h.winner_id));
  END IF;
  RETURN jsonb_build_object('ok',true,'state','completed','tournament_id',p_tournament_id,
    'receipt',public.fn_ca_satellite_cohort_receipt(p_tournament_id,h.qualifier_ids));
 END IF;
 IF t.status<>'RUNNING' THEN RAISE EXCEPTION 'satellite qualifier source is not RUNNING' USING ERRCODE='55000'; END IF;
 IF NOT coalesce(t.prize_pool_finalized,false) THEN
  -- When a cohort satellite has busted all the way down to 1 settled live survivor
  -- before its scheduled entry/rebuy/add-on clock expires, no further hand can be
  -- dealt. Finalize and fund the pool atomically here so multi-seat cohort
  -- entitlements (capped at v_field) materialize and settle via receipt_version = 3
  -- (or fall through 'continuing' -> 'legacy' when full_ticket_count < 2).
  IF (SELECT count(*) FROM public.tournament_players tp WHERE tp.tournament_id=p_tournament_id)>=1
     AND (SELECT count(*) FROM public.tournament_players tp WHERE tp.tournament_id=p_tournament_id AND tp.status='playing' AND tp.chips>0)=1
     AND NOT EXISTS(SELECT 1 FROM public.tournament_players tp WHERE tp.tournament_id=p_tournament_id
          AND (tp.status IS NULL OR tp.status::text NOT IN ('playing','eliminated') OR (tp.status='playing' AND (tp.chips IS NULL OR tp.chips<=0))))
     AND NOT EXISTS(SELECT 1 FROM public.tournament_knockout_candidates WHERE tournament_id=p_tournament_id AND state='pending')
     AND NOT EXISTS(SELECT 1 FROM public.hand_atomic_commits c JOIN public.tables tb ON tb.id=c.table_id
          WHERE tb.tournament_id=p_tournament_id AND c.post_commit_completed_at IS NULL) THEN
   e:=public.fn_finalize_tournament_entry_pool_locked(p_tournament_id,'engine.fn_settle_satellite_tournament','immediate');
   IF coalesce((e->>'ok')::boolean,false) IS NOT TRUE THEN
    RAISE EXCEPTION 'satellite % guarantee/pool finalization refused: %',
      p_tournament_id,coalesce(e->>'reason','unreadable result') USING ERRCODE='55000';
   END IF;
   SELECT * INTO t FROM public.tournaments WHERE id=p_tournament_id;
  ELSE
   RETURN jsonb_build_object('ok',true,'state','entry_open','tournament_id',p_tournament_id);
  END IF;
 END IF;
 e:=public.fn_materialize_satellite_entitlements_locked(p_tournament_id);
 IF (e->>'ok')::boolean IS DISTINCT FROM true OR (e->>'ready')::boolean IS DISTINCT FROM true THEN
  RAISE EXCEPTION 'satellite qualifier entitlements unproven: %',e USING ERRCODE='P0404';
 END IF;
 SELECT count(*) INTO n FROM public.tournament_satellite_entitlements
  WHERE tournament_id=p_tournament_id AND award_kind='seat_or_cash';
 SELECT array_agg(user_id ORDER BY user_id) INTO ids FROM public.tournament_players
  WHERE tournament_id=p_tournament_id AND status='playing' AND chips>0;
 unresolved:=coalesce(cardinality(ids),0)=0 OR EXISTS(SELECT 1 FROM public.tournament_players WHERE tournament_id=p_tournament_id
       AND (status NOT IN ('playing','eliminated') OR (status='playing' AND (chips IS NULL OR chips<=0))))
   OR EXISTS(SELECT 1 FROM public.tournament_knockout_candidates WHERE tournament_id=p_tournament_id AND state='pending')
   OR EXISTS(SELECT 1 FROM public.hand_atomic_commits c JOIN public.tables tb ON tb.id=c.table_id
       WHERE tb.tournament_id=p_tournament_id AND c.post_commit_completed_at IS NULL);
 RETURN jsonb_build_object('ok',true,'tournament_id',p_tournament_id,'full_ticket_count',n,
   'qualifier_ids',coalesce(ids,ARRAY[]::uuid[]),'state',CASE WHEN unresolved THEN 'unresolved'
       WHEN n>=2 AND cardinality(ids)>0 AND cardinality(ids)<=n THEN 'qualifying' ELSE 'continuing' END);
END $function$;

ALTER FUNCTION public.fn_get_satellite_qualifier_state(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_get_satellite_qualifier_state(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_get_satellite_qualifier_state(uuid) TO service_role;

-- The rehearsal copy has production's schema and none of its rows, so the
-- admission contract this reads may be missing there. Production always has it.
-- @probe-for: public.fn_get_satellite_qualifier_state
DO $probe$
DECLARE
  v_probe_tid uuid := gen_random_uuid();
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('ca.finish_lane_tournament', v_probe_tid::text, true);
  BEGIN
    PERFORM public.fn_get_satellite_qualifier_state(v_probe_tid);
  EXCEPTION WHEN SQLSTATE '55000' THEN
    IF SQLERRM NOT IN ('MTT_ADMISSION_CONTRACT_MISSING_OR_UNKNOWN', 'satellite qualifier source format unproven') THEN
      RAISE;
    END IF;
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
      ('public.fn_ca_fund_union_guarantee_promo_locked(uuid)', 'f6c46bd73753986a14567697b7252a6e'),
      ('public.fn_get_satellite_qualifier_state(uuid)', '2f2263eb3f689c294b8d36a68e70dfe3')
    ) AS t(sig, expected)
  LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'EARLY_COHORT_SATELLITE_AND_PROMO_POSTIMAGE_DRIFT: % is % (expected %)',
        r.sig, md5(pg_get_functiondef(r.sig::regprocedure)), r.expected
        USING ERRCODE = '55000';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = r.sig::regprocedure AND p.prosecdef) THEN
      RAISE EXCEPTION 'EARLY_COHORT_SATELLITE_AND_PROMO_PROSECDEF_LOST: %', r.sig USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $postimage$;

COMMIT;
