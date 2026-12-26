-- PROMO NOTICES KEEP THE DAY AND NAME THE PAYOUT DATE (2026-12-26)
--
-- fn_ca_promo_send_rule_notices runs every 15 minutes, day and night. Only its owner parts read
-- the clock, so a player whose account turned 14 days old at 3 AM was told then, and the messages
-- it sends for fn_ca_promo_send_play_notices followed. It now sends nothing before 9 AM or from
-- 8 PM on in Chicago. Nothing is lost by waiting: every message is found again on a later run, and
-- the shortest warnings, 48 hours and 2 days ahead, still leave at least 35 hours.
--
-- The cash-out message also said "Now" for chips paid from the 15th. When the cashier would hold
-- the cashout for the 15th, the message names that date.
--
-- @replaces-md5: public.fn_ca_promo_send_rule_notices(integer)=e1d1a42398784077213db5788711ec56
-- @live-proof: position('NOTICES_KEEP_THE_DAY_20261226' in pg_get_functiondef('public.fn_ca_promo_send_rule_notices(integer)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $migration$
DECLARE
  v_edit record; v_fn regprocedure := 'public.fn_ca_promo_send_rule_notices(integer)'::regprocedure;
  v_def text; v_before jsonb; v_after jsonb;
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_fn) <> 'e1d1a42398784077213db5788711ec56' THEN
    RAISE EXCEPTION 'promo_notices_preimage_refused';
  END IF;
  SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
    INTO v_before FROM pg_proc p WHERE p.oid = v_fn;
  v_def := pg_get_functiondef(v_fn);
  FOR v_edit IN SELECT * FROM (VALUES
    (1, $o$    RETURN jsonb_build_object('skipped', 'no_policy');
  END IF;
$o$, $n$    RETURN jsonb_build_object('skipped', 'no_policy');
  END IF;
  -- NOTICES_KEEP_THE_DAY_20261226: 9 AM to 8 PM Central, for every message below.
  IF EXTRACT(hour FROM v_local) NOT BETWEEN 9 AND 19 THEN
    RETURN jsonb_build_object('skipped', 'night');
  END IF;
$n$),
    (2, $o$      'Your Promo Requirements Are Met. Request Your Cashout In The Cashier.',
$o$, $n$      'Your Promo Requirements Are Met. Request Your Cashout In The Cashier.'
        || CASE WHEN public.fn_ca_promo_payout_opens_at(v_now) > v_now
                 AND public.fn_ca_promo_cashout_is_promo(r.club_id, r.user_id, r.chip_balance, 0)
                THEN ' Promo Cashouts Are Paid From '
                  || to_char(public.fn_ca_promo_payout_opens_at(v_now) AT TIME ZONE 'America/Chicago', 'FMMonth FMDD') || '.'
                ELSE '' END,
$n$)
  ) e(step, old_text, new_text) ORDER BY step LOOP
    IF (length(v_def) - length(replace(v_def, v_edit.old_text, ''))) / length(v_edit.old_text) <> 1 THEN
      RAISE EXCEPTION 'promo_notices_anchor_refused: step %', v_edit.step;
    END IF;
    v_def := replace(v_def, v_edit.old_text, v_edit.new_text);
  END LOOP;
  EXECUTE v_def;
  SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
    INTO v_after FROM pg_proc p WHERE p.oid = v_fn;
  IF v_after IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION 'promo_notices_identity_changed';
  END IF;
END
$migration$;

-- @probe-for: public.fn_ca_promo_send_rule_notices
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_send_rule_notices(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
