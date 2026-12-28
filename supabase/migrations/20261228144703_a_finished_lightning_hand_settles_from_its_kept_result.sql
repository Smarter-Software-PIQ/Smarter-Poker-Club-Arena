-- 20261228144703_a_finished_lightning_hand_settles_from_its_kept_result.sql
--
-- A FINISHED LIGHTNING HAND IS SETTLED FROM ITS KEPT RESULT INSTEAD OF BEING VOIDED (2026-12-28).
--
-- Since 20261225163623 a finished hand the engine could not settle keeps its whole settlement request. Nothing used it:
-- the hand was still voided and its winner still unpaid. Two on 2026-12-27:
--   * Hand 63585729 ended at 22:00:01 UTC, one second into the 16:00 Chicago engine cutover, whose freeze refuses every
--     chip. The new engine was dealing on the same host table at 22:05:03; the hand was voided at 22:07:52. 86.75 owed.
--   * Hand 63525615: the engine lost its table for a few seconds at 03:32 and voided the hand itself. The next engine was
--     dealing on the same table ten seconds later. 3.25 owed.
--
-- NOW. The reaper names each finished, unsettled hand whose result is kept (kept_due) and leaves it alone while it is
-- being asked for. The engine that receives the pass calls fn_lightning_settle_kept_hand once per hand, in a transaction
-- of its own. That sends the kept request, byte for byte and under its own request id, through the unchanged
-- fn_lightning_settle_hand with the lease that is live on the host table now. A definite refusal, or eight asks at least
-- ten seconds apart (about two minutes of unfrozen time), ends the wait: the hand is voided and alerted exactly as before.
--
-- WHY NOT INSIDE THE REAPER. It runs inside one transaction with every other game's tick, up to 5.5 seconds, and inside
-- fn_lightning_form_hand. A settlement there would hold the host table, every seat of the hand and the matcher gate for
-- the rest of that transaction, against the settlements of hands being played.
--
-- WHY IT CANNOT PAY TWICE OR AFTER A VOID. fn_lightning_settle_hand locks the instance and moves chips only out of
-- 'dealing'. The request hash does not contain the lease, so an old engine committing at the same moment and this door
-- are the same request: one commits, the other is answered with its receipt. A voided instance refuses both.
--
-- A SETTLEMENT THAT WOULD FREEZE THE CLUSTER IS UNDONE. fn_lightning_settle_hand freezes a Cluster on an impossible
-- state. For a hand being played that is right. For a hand minutes old the answer is the void and its alert, so the
-- freeze is rolled back with the attempt and the reason is kept (refused_reason).
--
-- LOCKS. The kept row is only ever taken SKIP LOCKED, so neither side waits for the other on it. Everything after it is
-- fn_lightning_settle_hand's own order. A frozen Cluster is left to its deadline and its operator, as before.
--
-- An engine that does not know kept_due (the one running until the next cutover) never asks: its hands are voided about
-- two minutes after they are first named, instead of at the deadline.
--
-- @replaces-md5: public.fn_lightning_reap_formations(timestamp with time zone,integer,uuid)=90a96498e8621f9a89809b7a8e21980e
-- @live-proof: (SELECT to_regprocedure('public.fn_lightning_settle_kept_hand(uuid)') IS NOT NULL AND NOT has_function_privilege('authenticated', 'public.fn_lightning_settle_kept_hand(uuid)', 'EXECUTE') AND position('lightning_kept_hands_due' in pg_get_functiondef('public.fn_lightning_reap_formations(timestamptz,integer,uuid)'::regprocedure)) > 0)
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE smarter_private.lightning_unsettled_hands
  ADD COLUMN offers integer NOT NULL DEFAULT 0,
  ADD COLUMN offered_at timestamptz,
  ADD COLUMN refused_at timestamptz,
  ADD COLUMN refused_reason text;

-- The finished hands still unsettled whose result is kept. offer: hand ids to ask for now. hold: instances not to void
-- yet. over: instances whose settlement was refused or has been asked for long enough. Moves no chip, returns no result.
CREATE FUNCTION smarter_private.lightning_kept_hands_due(p_cluster_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  k        record;
  v_now    timestamptz := clock_timestamp();
  v_frozen boolean;
  v_offer  uuid[] := '{}';
  v_hold   uuid[] := '{}';
  v_over   uuid[] := '{}';
BEGIN
  FOR k IN
    SELECT u.hand_id, u.offers, u.offered_at, u.refused_at, li.id AS instance_id
      FROM smarter_private.lightning_unsettled_hands u
      JOIN public.lightning_hand lh ON lh.hand_id = u.hand_id
      JOIN public.lightning_instance li ON li.id = lh.lightning_instance_id
      JOIN public.cash_games cg ON cg.id = li.cluster_id
     WHERE lh.settled_at IS NULL AND lh.voided_at IS NULL
       AND li.state IN ('dealing', 'settling')
       AND cg.cluster_mode IS DISTINCT FROM 'frozen'
       AND (p_cluster_id IS NULL OR li.cluster_id = p_cluster_id)
     ORDER BY u.kept_at, u.hand_id
  LOOP
    v_frozen := coalesce(v_frozen, public.fn_platform_frozen());
    IF k.refused_at IS NOT NULL
       OR (NOT v_frozen AND k.offers >= 8 AND k.offered_at <= v_now - interval '15 seconds') THEN
      v_over := v_over || k.instance_id;
      CONTINUE;
    END IF;
    v_hold := v_hold || k.instance_id;
    -- A frozen platform refuses every chip: the hand waits, and the wait is not counted.
    CONTINUE WHEN v_frozen;
    v_offer := v_offer || k.hand_id;
    IF k.offered_at IS NULL OR k.offered_at <= v_now - interval '10 seconds' THEN
      UPDATE smarter_private.lightning_unsettled_hands u
         SET offers = u.offers + 1, offered_at = v_now
       WHERE u.hand_id IN (SELECT x.hand_id FROM smarter_private.lightning_unsettled_hands x
                            WHERE x.hand_id = k.hand_id AND x.offered_at IS NOT DISTINCT FROM k.offered_at
                              FOR UPDATE SKIP LOCKED);
    END IF;
  END LOOP;
  RETURN jsonb_build_object('offer', to_jsonb(v_offer), 'hold', to_jsonb(v_hold), 'over', to_jsonb(v_over));
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.lightning_kept_hands_due(uuid) FROM PUBLIC, anon, authenticated, service_role;
-- fn_lightning_reap_formations is not SECURITY DEFINER, and fn_lightning_form_hand calls it as the engine.
GRANT EXECUTE ON FUNCTION smarter_private.lightning_kept_hands_due(uuid) TO service_role;

-- One kept hand, settled from its own request. 'again': the same call may succeed later; false: it never will.
CREATE FUNCTION public.fn_lightning_settle_kept_hand(p_hand_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  k        record;
  l        record;
  v_res    jsonb;
  v_detail text;
  v_reason text;
BEGIN
  SELECT u.hand_id, u.request_id, u.host_table_id, u.request, u.refused_at, u.refused_reason INTO k
    FROM smarter_private.lightning_unsettled_hands u WHERE u.hand_id = p_hand_id FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM smarter_private.lightning_unsettled_hands u WHERE u.hand_id = p_hand_id) THEN
      RETURN jsonb_build_object('ok', false, 'again', true, 'reason', 'already_being_settled');
    END IF;
    RETURN jsonb_build_object('ok', false, 'again', false, 'reason', 'no_kept_result');
  END IF;
  IF k.refused_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'again', false, 'reason', k.refused_reason);
  END IF;
  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('ok', false, 'again', true, 'reason', 'platform_frozen');
  END IF;
  -- The engine that holds the host table NOW. fn_lightning_settle_hand and the physical door both fence on it again.
  SELECT el.instance_id, el.lease_generation INTO l
    FROM public.engine_table_leases el
   WHERE el.table_id = k.host_table_id AND el.protocol_version = 2
     AND el.heartbeat_at >= clock_timestamp() - make_interval(secs => public.fn_engine_lease_stale_seconds());
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'again', true, 'reason', 'host_table_has_no_live_engine');
  END IF;

  BEGIN
    v_res := public.fn_lightning_settle_hand(
      k.hand_id, k.request_id, k.host_table_id, l.instance_id, l.lease_generation,
      k.request -> 'p_results', (k.request ->> 'p_rake')::numeric, (k.request ->> 'p_bbj')::numeric,
      k.request -> 'p_hand_row');
    IF v_res ->> 'reason' = 'settlement_invariant_failed' THEN
      RAISE EXCEPTION USING ERRCODE = 'PLT05', MESSAGE = 'a kept hand never freezes a Cluster', DETAIL = v_res ->> 'invariant';
    END IF;
  EXCEPTION WHEN SQLSTATE 'PLT05' THEN
    GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
    v_res := jsonb_build_object('ok', false, 'reason', 'settlement_invariant_failed:' || coalesce(v_detail, '?'));
  END;

  IF (v_res ->> 'ok')::boolean IS TRUE THEN
    RETURN jsonb_build_object('ok', true, 'hand_id', k.hand_id, 'hand_history_id', v_res -> 'hand_history_id',
                              'replay', coalesce(v_res -> 'replay', 'false'::jsonb));
  END IF;
  v_reason := left(coalesce(v_res ->> 'reason', 'no_answer'), 300);
  IF v_reason IN ('hand_lease_lost', 'hand_lease_stale', 'cluster_frozen') THEN
    RETURN jsonb_build_object('ok', false, 'again', true, 'reason', v_reason);
  END IF;
  IF v_reason NOT IN ('already_settled', 'instance_abandoned') THEN
    UPDATE smarter_private.lightning_unsettled_hands u
       SET refused_at = clock_timestamp(), refused_reason = v_reason WHERE u.hand_id = k.hand_id;
  END IF;
  RETURN jsonb_build_object('ok', false, 'again', false, 'reason', v_reason);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_settle_kept_hand(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_settle_kept_hand(uuid) TO service_role;

-- As it was, except: it asks for the kept hands first, holds or ends them, and names the ones to settle.
CREATE OR REPLACE FUNCTION public.fn_lightning_reap_formations(p_now timestamp with time zone DEFAULT clock_timestamp(), p_limit integer DEFAULT 200, p_cluster_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  i          record;
  v_expired  integer := 0;
  v_abandoned integer := 0;
  v_rows     jsonb := '[]'::jsonb;
  v_kept     jsonb;
  v_hold     uuid[];
  v_over     uuid[];
BEGIN
  -- DELIBERATELY NOT GATED ON fn_platform_frozen(). Giving a player back a
  -- reservation they can no longer use, and burying an instance that will
  -- never form, are recovery, and the break is when incidents are handled.
  -- fn_cash_cluster_abort_pending_on and fn_cash_cluster_reap_stuck_conversions
  -- make the same choice for the same reason, and Phase 5's header records it.

  -- NEVER REAP BY A CLOCK THAT HAS NOT ARRIVED (2026-09-26). This now reaps
  -- dealing and settling hands, and a caller passing a future p_now would
  -- otherwise abandon a live hand by asserting that its deadline had passed.
  -- A past p_now only ever reaps less.
  p_now := LEAST(coalesce(p_now, clock_timestamp()), clock_timestamp());

  UPDATE public.lightning_reservation r
     SET state = 'expired',
         resolved_at = p_now,
         reason = coalesce(r.reason, 'expired_before_commit')
   WHERE r.state = 'pending'
     AND r.expires_at <= p_now
     AND (p_cluster_id IS NULL OR r.cluster_id = p_cluster_id);
  GET DIAGNOSTICS v_expired = ROW_COUNT;

  -- A FINISHED HAND WHOSE RESULT IS KEPT IS SETTLED, NOT VOIDED (20261228144703).
  -- While its settlement is being asked for it is not touched, whatever its
  -- deadline says; once that is refused or has been asked for long enough, it is
  -- void now and its players stop waiting for the deadline.
  v_kept := smarter_private.lightning_kept_hands_due(p_cluster_id);
  v_hold := ARRAY(SELECT (x)::uuid FROM jsonb_array_elements_text(v_kept -> 'hold') x);
  v_over := ARRAY(SELECT (x)::uuid FROM jsonb_array_elements_text(v_kept -> 'over') x);

  FOR i IN
    SELECT li.id, li.cluster_id, li.cluster_epoch, li.state, li.hand_id,
           li.created_at, li.deadline_at
      FROM public.lightning_instance li
     -- ALL FOUR LIVE STATES (2026-09-26). A dealing or settling instance used
     -- to be invisible here, and its committed reservations were a permanent
     -- bar on its players. Its deadline_at is the one begin_dealing or its
     -- last keepalive set, so past it means nothing is vouching for the hand.
     WHERE li.state IN ('forming', 'reserved', 'dealing', 'settling')
       AND (li.deadline_at <= p_now OR li.id = ANY (v_over))
       AND li.id <> ALL (v_hold)
       AND (p_cluster_id IS NULL OR li.cluster_id = p_cluster_id)
     ORDER BY li.deadline_at, li.id
     LIMIT GREATEST(1, coalesce(p_limit, 200))
     FOR UPDATE SKIP LOCKED
  LOOP
    -- The AFTER trigger on lightning_instance is what hands the players back:
    -- see fn_lightning_instance_releases_its_reservations and DECISION 3.
    UPDATE public.lightning_instance li
       SET state = 'abandoned',
           -- A HAND THAT WAS BEING DEALT IS VOID (2026-09-26). Nothing writes
           -- money before settlement, so abandoning it moves no chips, and the
           -- reason says whose silence ended it.
           abandon_reason = CASE
             WHEN li.id = ANY (v_over) THEN
               'reaped: the hand was over but its kept result could not be settled; the hand is void'
             WHEN li.state IN ('dealing', 'settling') THEN
               format('reaped: %s since %s, past the deadline %s that begin_dealing or its last keepalive set, with nothing vouching for it since; the hand is void',
                      li.state, justify_interval(p_now - coalesce(li.started_at, li.created_at)), li.deadline_at)
             ELSE
               format('reaped: %s since %s, past the deadline this instance was born with',
                      li.state, justify_interval(p_now - li.created_at))
           END,
           -- lightning_instance_lifecycle_order wants completed_at on or after
           -- started_at; an instance that never dealt keeps a NULL, exactly as
           -- fn_lightning_instance_abandon leaves it.
           completed_at = CASE WHEN li.started_at IS NOT NULL
                               THEN GREATEST(p_now, li.started_at) ELSE li.completed_at END
     WHERE li.id = i.id;
    v_abandoned := v_abandoned + 1;
    v_rows := v_rows || jsonb_build_object('instance_id', i.id, 'cluster_id', i.cluster_id,
                                           'was', i.state, 'hand_id', i.hand_id,
                                           'deadline_at', i.deadline_at);
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'as_of', p_now,
                            'reservations_expired', v_expired,
                            'instances_abandoned', v_abandoned,
                            'instances', v_rows,
                            'kept_due', v_kept -> 'offer');
END
$function$;

-- @probe-for: smarter_private.lightning_kept_hands_due
-- @probe-for: public.fn_lightning_settle_kept_hand
-- @probe-for: public.fn_lightning_reap_formations
DO $probe$
DECLARE
  v_nobody uuid := gen_random_uuid();
BEGIN
  IF smarter_private.lightning_kept_hands_due(v_nobody) IS DISTINCT FROM '{"offer": [], "hold": [], "over": []}'::jsonb
     OR public.fn_lightning_settle_kept_hand(v_nobody) ->> 'reason' IS DISTINCT FROM 'no_kept_result'
     OR public.fn_lightning_reap_formations(clock_timestamp(), 1, v_nobody) -> 'kept_due' IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION 'a hand nobody dealt was offered or settled';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
