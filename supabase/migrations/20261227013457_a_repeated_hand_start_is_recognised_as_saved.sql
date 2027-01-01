-- 20261227013457_a_repeated_hand_start_is_recognised_as_saved.sql
-- @live-proof: (position('F06_FUSED_SEQ1_NOT_OK' in pg_get_functiondef('public.fn_f06_begin_and_retain_hand(uuid,uuid,uuid,bigint,uuid,bigint,uuid,text,text,text,text)'::regprocedure)) > 0 AND position('hand_continuations c' in pg_get_functiondef('public.fn_f06_begin_and_retain_hand(uuid,uuid,uuid,bigint,uuid,bigint,uuid,text,text,text,text)'::regprocedure)) > 0)
--
-- WHAT THIS CHANGES, AND WHY:
--
-- fn_f06_begin_and_retain_hand starts a tournament hand in one transaction: it
-- takes the hand's permit, saves sequence 0 and saves sequence 1. The engine
-- sends the same bytes again when the answer is lost, and its own comment calls
-- the door "idempotent on byte-identical retry". It was not. The first copy left
-- sequence 1 in the row, so the second copy's sequence 0 was refused with
-- HAND_CONTINUATION_SEQUENCE_CHANGED (55000) and the whole repeat rolled back.
-- The engine reads 55000 as "no hand was saved", lets the hand go and deals
-- another; every other hand is refused hand_permit_unresolved, because the first
-- one is still open. The table then deals hands that never exist, for ever.
--
-- Found on December 26 by the practice stall of the tournament load check: about
-- one table in seventy after twelve seconds of lost answers, on every build
-- since Phase 7. No production table shows it in engine_recovery_events
-- (December 18 to 26).
--
-- A repeat is now recognised: the same permit, still open, holding exactly the
-- sequence 1 this call carries. Sequence 1 is then answered by
-- fn_f06_retain_hand_continuation itself, on its own exact-replay path with every
-- one of its checks, and sequence 0 with the receipt it had. Anything that is
-- not that exact repeat goes the way it went before.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.fn_f06_begin_and_retain_hand(
  p_tournament_id uuid, p_lease_generation uuid, p_table_id uuid, p_lifecycle bigint, p_permit_id uuid,
  p_hand_number bigint, p_custody_id uuid, p_seq0_payload text, p_seq0_sha256 text,
  p_seq1_payload text DEFAULT NULL::text, p_seq1_sha256 text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'smarter_private', 'extensions', 'pg_temp'
AS $function$
DECLARE
  v_begin jsonb;
  v_r0 jsonb;
  v_r1 jsonb := NULL;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_f06_begin_and_retain_hand is engine-only'
      USING ERRCODE = '28000';
  END IF;

  IF p_seq0_payload IS NULL OR p_seq0_sha256 IS NULL THEN
    RAISE EXCEPTION 'HAND_CONTINUATION_INPUT_INVALID'
      USING ERRCODE = '22023';
  END IF;

  IF (p_seq1_payload IS NULL) <> (p_seq1_sha256 IS NULL) THEN
    RAISE EXCEPTION 'HAND_CONTINUATION_INPUT_INVALID'
      USING ERRCODE = '22023';
  END IF;

  v_begin := public.fn_f06_begin_hand(
    p_tournament_id,
    p_lease_generation,
    p_table_id,
    p_lifecycle,
    p_permit_id,
    p_hand_number,
    p_custody_id
  );
  IF COALESCE((v_begin->>'ok')::boolean, false) IS NOT TRUE THEN
    RETURN jsonb_build_object(
      'ok', false,
      'stage', 'begin_hand',
      'reason', v_begin->>'reason',
      'begin', v_begin
    );
  END IF;

  -- This very call, already saved. fn_f06_begin_hand holds the table's row, so
  -- no other copy can be part way through.
  IF p_seq1_payload IS NOT NULL AND EXISTS (
    SELECT 1 FROM smarter_private.hand_continuations c
     WHERE c.table_id = p_table_id AND c.hand_number = p_hand_number AND c.permit_id = p_permit_id
       AND c.sequence = 1 AND c.payload_sha256 = p_seq1_sha256 AND c.payload = p_seq1_payload
  ) THEN
    v_r1 := public.fn_f06_retain_hand_continuation(
      p_tournament_id, p_lease_generation, p_table_id, p_hand_number, 1, p_seq1_payload, p_seq1_sha256);
    IF COALESCE((v_r1->>'ok')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'F06_FUSED_SEQ1_NOT_OK' USING ERRCODE = '55000';
    END IF;
    RETURN jsonb_build_object(
      'ok', true,
      'begin', v_begin,
      'seq0', v_r1 || jsonb_build_object('sequence', '0', 'sha256', p_seq0_sha256),
      'seq1', v_r1
    );
  END IF;

  v_r0 := public.fn_f06_retain_hand_continuation(
    p_tournament_id,
    p_lease_generation,
    p_table_id,
    p_hand_number,
    0,
    p_seq0_payload,
    p_seq0_sha256
  );
  IF COALESCE((v_r0->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'F06_FUSED_SEQ0_NOT_OK' USING ERRCODE = '55000';
  END IF;

  IF p_seq1_payload IS NOT NULL THEN
    v_r1 := public.fn_f06_retain_hand_continuation(
      p_tournament_id,
      p_lease_generation,
      p_table_id,
      p_hand_number,
      1,
      p_seq1_payload,
      p_seq1_sha256
    );
    IF COALESCE((v_r1->>'ok')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'F06_FUSED_SEQ1_NOT_OK' USING ERRCODE = '55000';
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'begin', v_begin,
    'seq0', v_r0,
    'seq1', v_r1
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_f06_begin_and_retain_hand(uuid, uuid, uuid, bigint, uuid, bigint, uuid, text, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_f06_begin_and_retain_hand(uuid, uuid, uuid, bigint, uuid, bigint, uuid, text, text, text, text)
  TO service_role;

-- @probe-for: public.fn_f06_begin_and_retain_hand
-- An event that does not exist: the door's own refusals, and nothing written.
DO $probe$
DECLARE v_none uuid := '00000000-0000-4000-8000-000000000000';
BEGIN
  BEGIN
    PERFORM public.fn_f06_begin_and_retain_hand(
      v_none, v_none, v_none, 1, v_none, 1, v_none, '{}', repeat('0', 64), '{}', repeat('0', 64));
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE NOT IN ('22023', '42501', '55000', 'P0002') THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
