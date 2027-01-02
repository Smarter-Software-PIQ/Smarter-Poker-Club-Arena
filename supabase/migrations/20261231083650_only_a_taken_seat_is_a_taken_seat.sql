-- 20261231083650_only_a_taken_seat_is_a_taken_seat.sql
-- ONLY A TAKEN SEAT IS A TAKEN SEAT (2026-12-31).
-- The Spin and Heads-Up seat door answered seat_taken for every refusal raised
-- with SQLSTATE 55000. Some thirty guards on these tables use that code, so a
-- frozen, private or misconfigured game told the player "That Seat Was Just
-- Taken", and because that reason is known to the client, nothing reached error
-- reporting. Any other refusal now answers entry_guard_refused:<its own code>,
-- which the client shows as its generic refusal and reports. No chips move on
-- either path. The heads-up rematch copy is derived again from this source.
-- @replaces-md5: public.fn_take_seat_and_buy_in_before_maintenance_announcement_gate(uuid,integer)=67a6b85f00a785e22c4d89c6168253d3
-- @live-proof: md5(pg_get_functiondef('public.fn_take_seat_and_buy_in_before_maintenance_announcement_gate(uuid,integer)'::regprocedure)) = 'b020b605c2ddf7eae1306fe0a42cbd1e'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $edit$
DECLARE
  v_sig constant regprocedure := 'public.fn_take_seat_and_buy_in_before_maintenance_announcement_gate(uuid,integer)'::regprocedure;
  v_def text := pg_get_functiondef(v_sig);
  v_before text;
BEGIN
  IF md5(v_def) <> '67a6b85f00a785e22c4d89c6168253d3' THEN
    RAISE EXCEPTION 'SEAT_DOOR_PREIMAGE_MISMATCH: %', md5(v_def);
  END IF;
  SELECT concat_ws('|', p.proowner::regrole, p.prosecdef, p.provolatile, p.proconfig::text, p.proacl::text)
    INTO v_before FROM pg_proc p WHERE p.oid = v_sig;
  v_def := replace(v_def, $old$  WHEN sqlstate '55000' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'seat_taken');
$old$, $new$  WHEN sqlstate '55000' THEN
    /* ONLY A TAKEN SEAT IS A TAKEN SEAT (2026-12-31). Some thirty guards on
       these tables refuse with this same code, and every one of them reached
       the player as "That Seat Was Just Taken" and reached error reporting not
       at all. Any other refusal now answers with its own leading code. */
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err LIKE '%seat_taken%' THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'seat_taken');
    END IF;
    RETURN jsonb_build_object('ok', false, 'reason',
      'entry_guard_refused:' || lower(COALESCE(substring(v_err from '^[A-Z][A-Z0-9_]{5,60}'), 'unnamed')));
$new$);
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_sig)) <> 'b020b605c2ddf7eae1306fe0a42cbd1e' THEN
    RAISE EXCEPTION 'SEAT_DOOR_POSTIMAGE_MISMATCH';
  END IF;
  IF (SELECT concat_ws('|', p.proowner::regrole, p.prosecdef, p.provolatile, p.proconfig::text, p.proacl::text)
        FROM pg_proc p WHERE p.oid = v_sig) IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION 'SEAT_DOOR_SECURITY_CHANGED';
  END IF;
END $edit$;

-- The rematch copies follow their sources (20261126000707).
DO $rederive$
DECLARE v_doctrine jsonb;
BEGIN
  PERFORM smarter_private.heads_up_rematch_rederive();
  -- A derived copy can gain or lose a lane call with its source: prove the lock order.
  v_doctrine := public.fn_ca_settlement_lane_doctrine();
  IF (v_doctrine->>'ok')::boolean IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'SEAT_DOOR_LANE_DOCTRINE: %', v_doctrine;
  END IF;
END $rederive$;

-- @probe-for: public.fn_take_seat_and_buy_in_before_maintenance_announcement_gate
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_take_seat_and_buy_in_before_maintenance_announcement_gate(gen_random_uuid(), 1);
  EXCEPTION WHEN invalid_authorization_specification THEN
    NULL; -- no signed-in caller here: the door refuses before it reads a table
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
