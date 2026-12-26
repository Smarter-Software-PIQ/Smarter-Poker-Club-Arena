-- 20261225163623_a_hand_that_could_not_settle_keeps_its_result.sql
--
-- A LIGHTNING HAND THAT COULD NOT SETTLE KEEPS ITS RESULT, SO IT CAN STILL BE PAID (2026-12-25).
--
-- On December 23 and 24 our own faults refused the settlement of sixteen finished Lightning hands. The refusal rolls
-- the whole call back, the reaper voids the hand ten minutes later, and every bet goes back. Twelve winners were paid
-- afterwards (20261224041211) because everybody else had folded and the folds are rows. Four hands had two players
-- left, and who won them existed only in the engine's memory. It was gone.
--
-- The engine knows the whole result before it asks to settle. From now on, when the settlement is refused or its answer
-- never arrives, the engine hands the same request to fn_lightning_keep_unsettled_hand: who put in what, who won what,
-- the rake, and the hand row. A physical table's hand already does this for every hand (hand_submissions).
--
--   * PRIVATE. The hand row can hold cards, so the record lives in smarter_private behind row security with no grant to
--     any role, service_role included. No function returns it. The alert names money and players, never a card.
--   * IT MOVES NO CHIP. It pays nobody and changes no hand. A hand that did settle keeps nothing.
--   * A VOIDED HAND WITH A RECORD IS OWED, AND SAYS SO: one alert a hand (source lightning_settlement, already a
--     money_integrity incident), raised by whichever comes second, the void or the record.
--
-- @replaces-md5: public.fn_lightning_abandoned_instance_voids_its_hand()=52c2ac6eba584adede4c15b541d468a5
-- @live-proof: (SELECT c.relrowsecurity AND NOT has_table_privilege('service_role', c.oid, 'SELECT') AND NOT has_table_privilege('authenticated', c.oid, 'SELECT') AND to_regprocedure('public.fn_lightning_keep_unsettled_hand(uuid,uuid,uuid,text,jsonb)') IS NOT NULL FROM pg_catalog.pg_class c WHERE c.oid = to_regclass('smarter_private.lightning_unsettled_hands'))
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE TABLE smarter_private.lightning_unsettled_hands (
  hand_id uuid PRIMARY KEY,
  request_id uuid NOT NULL,
  host_table_id uuid NOT NULL,
  outcome text NOT NULL CHECK (length(outcome) BETWEEN 1 AND 300),
  -- Exactly what fn_lightning_settle_hand was asked: p_results, p_rake, p_bbj, p_hand_row.
  request jsonb NOT NULL CHECK (jsonb_typeof(request -> 'p_results') = 'array' AND jsonb_typeof(request -> 'p_hand_row') = 'object'),
  kept_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE smarter_private.lightning_unsettled_hands ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.lightning_unsettled_hands FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE smarter_private.lightning_unsettled_hands IS
  'The settlement request of a finished Lightning hand that was refused or never answered. Private: the hand row can hold cards. No role reads it and no function returns it.';

-- One alert for a hand that is void, unsettled and has its result kept. NULL when any of the three is not so.
CREATE FUNCTION smarter_private.lightning_voided_hand_owed(p_hand_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  h record;
BEGIN
  SELECT lh.hand_id, lh.hand_number, lh.cluster_id, lh.voided_at, lh.void_reason, k.outcome, k.kept_at,
         (SELECT jsonb_agg(jsonb_build_object('player_id', x -> 'player_id', 'contributed', x -> 'contributed', 'won', x -> 'won')
                           ORDER BY x ->> 'player_id')
            FROM jsonb_array_elements(k.request -> 'p_results') x
           WHERE (x ->> 'won')::numeric > 0) AS winners
    INTO h
    FROM public.lightning_hand lh
    JOIN smarter_private.lightning_unsettled_hands k ON k.hand_id = lh.hand_id
   WHERE lh.hand_id = p_hand_id AND lh.voided_at IS NOT NULL AND lh.settled_at IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN public.fn_raise_server_financial_alert(
    'warning', 'lightning_settlement',
    format('A finished Lightning hand was voided before it settled: hand %s. Every bet went back and the winner was not paid. Its result is kept in smarter_private.lightning_unsettled_hands, so it can be settled exactly.',
           coalesce(h.hand_number::text, h.hand_id::text)),
    jsonb_build_object('hand_id', h.hand_id, 'hand_number', h.hand_number, 'cluster_id', h.cluster_id,
                       'voided_at', h.voided_at, 'void_reason', h.void_reason, 'settlement_outcome', h.outcome,
                       'kept_at', h.kept_at, 'winners', h.winners),
    'lightning_voided_hand_owed:' || h.hand_id, h.hand_id::text);
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.lightning_voided_hand_owed(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.fn_lightning_keep_unsettled_hand(
  p_hand_id uuid, p_request_id uuid, p_host_table_id uuid, p_outcome text, p_request jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  h record;
  v_kept boolean;
BEGIN
  IF p_hand_id IS NULL OR p_request_id IS NULL OR p_host_table_id IS NULL
     OR nullif(btrim(coalesce(p_outcome, '')), '') IS NULL
     OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_request -> 'p_results') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_request -> 'p_hand_row') IS DISTINCT FROM 'object' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_arguments');
  END IF;
  -- FOR SHARE waits for a settlement or a void still in flight, so this reads its answer; and a void that comes
  -- after waits for this row, so the void reads the record.
  SELECT lh.hand_id, lh.host_table_id, lh.settled_at, lh.voided_at INTO h
    FROM public.lightning_hand lh WHERE lh.hand_id = p_hand_id FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'hand_not_found'); END IF;
  IF h.host_table_id IS DISTINCT FROM p_host_table_id THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'host_table_mismatch');
  END IF;
  IF h.settled_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'kept', false, 'reason', 'settled');
  END IF;
  -- The first record stands: a hand has one result, and every attempt sends the same request.
  INSERT INTO smarter_private.lightning_unsettled_hands (hand_id, request_id, host_table_id, outcome, request)
  VALUES (p_hand_id, p_request_id, p_host_table_id, left(btrim(p_outcome), 300), p_request)
  ON CONFLICT (hand_id) DO NOTHING;
  v_kept := FOUND;
  IF h.voided_at IS NOT NULL THEN PERFORM smarter_private.lightning_voided_hand_owed(p_hand_id); END IF;
  RETURN jsonb_build_object('ok', true, 'kept', true, 'first', v_kept, 'voided', h.voided_at IS NOT NULL);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_keep_unsettled_hand(uuid, uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_keep_unsettled_hand(uuid, uuid, uuid, text, jsonb) TO service_role;

-- As it was, and then: a voided hand whose result is kept says it is owed. Nothing here can stop the void.
CREATE OR REPLACE FUNCTION public.fn_lightning_abandoned_instance_voids_its_hand()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.hand_id IS NOT NULL THEN
    UPDATE public.lightning_hand h
       SET voided_at = clock_timestamp(),
           void_reason = coalesce(NEW.abandon_reason, 'instance abandoned')
     WHERE h.hand_id = NEW.hand_id
       AND h.settled_at IS NULL
       AND h.voided_at IS NULL;
    IF FOUND THEN
      BEGIN
        PERFORM smarter_private.lightning_voided_hand_owed(NEW.hand_id);
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'lightning_voided_hand_owed(%): %', NEW.hand_id, SQLERRM;
      END;
    END IF;
  END IF;
  RETURN NULL;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_abandoned_instance_voids_its_hand() FROM PUBLIC, anon, authenticated;

-- @probe-for: public.fn_lightning_keep_unsettled_hand
-- @probe-for: smarter_private.lightning_voided_hand_owed
DO $probe$
DECLARE
  v_nobody uuid := gen_random_uuid();
  v_request jsonb := '{"p_results": [], "p_rake": 0, "p_bbj": 0, "p_hand_row": {}}';
BEGIN
  IF public.fn_lightning_keep_unsettled_hand(v_nobody, v_nobody, v_nobody, 'probe', v_request) ->> 'reason' IS DISTINCT FROM 'hand_not_found'
     OR public.fn_lightning_keep_unsettled_hand(v_nobody, v_nobody, v_nobody, 'probe', '{}') ->> 'reason' IS DISTINCT FROM 'invalid_arguments'
     OR smarter_private.lightning_voided_hand_owed(v_nobody) IS NOT NULL
     OR EXISTS (SELECT 1 FROM smarter_private.lightning_unsettled_hands) THEN
    RAISE EXCEPTION 'an unknown hand was kept or owed';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
