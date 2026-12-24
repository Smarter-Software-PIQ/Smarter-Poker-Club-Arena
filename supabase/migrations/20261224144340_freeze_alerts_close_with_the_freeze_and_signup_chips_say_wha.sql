-- 20261224144340_freeze_alerts_close_with_the_freeze_and_signup_chips_say_wha.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- Two faults from the 2026-12-24 morning summary, each fixed where it happens.
--
-- 1. AN EMERGENCY FREEZE'S ALERTS NEVER CLOSED. fn_ca_emergency_money_freeze_open
--    files one critical alert and fn_ca_emergency_money_freeze_clear files a
--    second one, and nothing ever resolved either. The 2026-12-23 freeze
--    (435ce88e, opened 17:46:00Z by the money tripwire, cleared 18:29:20Z) left
--    alerts 8e6977d8 and b69fa9a3 open, so their two drift incidents sat past
--    their deadline and the morning summary reported "2 drift incidents are open
--    past their deadline" for a freeze that had ended the day before.
--    The clear now resolves, in its own transaction, every open alert of the
--    freeze it has just cleared: the OPENED alert (its condition has ended) and
--    its own CLEARED notice (a receipt, complete when written). The existing
--    statement trigger zz_ca_alert_resolution_reaches_the_incident closes the
--    drift incidents with them. Who may clear, the reason rule, the second
--    factor and the freeze row itself are unchanged; no chip, seat or balance
--    row is read or written. The standing rows of every freeze already cleared
--    are closed below through the same transition.
--
-- 2. FREE DECEMBER SIGNUP CHIPS WERE WRITTEN DOWN AS "VIP SIGNUP" CHIPS.
--    20261223203314 (Dan, 2026-12-23) gives a December 2026 signup 25 free chips
--    on a verified phone and club join, and another 25 on the 1 USD VIP signup.
--    Both grants are correct and each has its own key, but fn_ca_signup_bonus
--    wrote the free grant's ledger note with the VIP grant's words, so the two
--    payments carried one note. The daily promo rule check reads the same note
--    paid twice to one player in one club as a duplicate automated promo, and
--    reported corpusmilti, froggyxx420 and chillylopez as paid twice. They were
--    not: each holds exactly the two grants the ruling gives.
--    A December 2026 signup's grant under the kingfish-signup-bonus key is the
--    free signup grant (its VIP chips always travel under
--    vip-signup-challenge-chips), so that grant now says so. Every other
--    player's grant under this key is the paid VIP grant and keeps its note.
--    Amount, key, source wallet, eligibility and every refusal are unchanged.
--    chip_transactions is append-only, so the notes already written stay, and
--    the rule check itself (fn_sp_digest_promo_chips, last defined by
--    20261223143331) now tells the two grants apart by their key: the VIP stack
--    grant is counted on its own. The same grant paid twice is still reported.
--    On production's rows for 2026-12-23 the old clause reports 3 duplicates and
--    the new one 0.
--
-- @replaces-md5: public.fn_ca_emergency_money_freeze_clear(text)=d982fb6dff8edb8027add8ba3c8f106f
-- @replaces-md5: public.fn_ca_signup_bonus(uuid)=3f82e89ea6036e961a494e77c2e0b78f
-- @replaces-md5: public.fn_sp_digest_promo_chips(date)=59c6397ead61f89840c487a480b2af7d
-- @live-proof: position('FREEZE_ALERTS_CLOSE_WITH_THE_FREEZE_20261224' in pg_get_functiondef('public.fn_ca_emergency_money_freeze_clear(text)'::regprocedure)) > 0 AND position('SIGNUP_CHIPS_SAY_WHAT_THEY_ARE_20261224' in pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) > 0 AND position('DECEMBER_STACK_IS_NOT_A_DUPLICATE_20261224' in pg_get_functiondef('public.fn_sp_digest_promo_chips(date)'::regprocedure)) > 0
-- @live-proof: has_function_privilege('authenticated', 'public.fn_ca_emergency_money_freeze_clear(text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_emergency_money_freeze_clear(text)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_ca_signup_bonus(uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_signup_bonus(uuid)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_sp_digest_promo_chips(date)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_sp_digest_promo_chips(date)', 'EXECUTE')
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.financial_alerts f JOIN public.ca_emergency_money_freeze z ON z.id::text = f.context ->> 'freeze_id' WHERE f.source = 'ca_emergency_money_freeze' AND f.resolved IS NOT TRUE AND z.cleared_at IS NOT NULL)
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pin$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_emergency_money_freeze_clear(text)', 'd982fb6dff8edb8027add8ba3c8f106f'),
    ('public.fn_ca_signup_bonus(uuid)', '3f82e89ea6036e961a494e77c2e0b78f'),
    ('public.fn_sp_digest_promo_chips(date)', '59c6397ead61f89840c487a480b2af7d')
  ) AS reviewed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'freeze-alerts-and-signup-note-20261224: pre-image drift on %: got %',
        r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $pin$;

-- 1. The clear closes the alerts of the freeze it clears.
CREATE OR REPLACE FUNCTION public.fn_ca_emergency_money_freeze_clear(p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor text := public.fn_ca_emergency_money_freeze_caller();
  v_row   public.ca_emergency_money_freeze%ROWTYPE;
BEGIN
  -- A dead session moves no money and changes no role (20261211232145).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  -- Staff action: second factor when its policy row says so (20261211232145).
  PERFORM public.fn_ca_require_second_factor();
  IF v_actor IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'refused_reason', 'not_owner');
  END IF;
  IF length(btrim(COALESCE(p_reason, ''))) < 10 THEN
    RETURN jsonb_build_object('ok', false, 'refused_reason', 'reason_too_short');
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(hashtext('ca_emergency_money_freeze'));
  UPDATE public.ca_emergency_money_freeze
     SET cleared_at = clock_timestamp(), cleared_by = auth.uid(), cleared_by_label = v_actor,
         clear_reason = btrim(p_reason)
   WHERE cleared_at IS NULL
   RETURNING * INTO v_row;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'refused_reason', 'not_open');
  END IF;
  PERFORM public.fn_raise_server_financial_alert(
    'critical', 'ca_emergency_money_freeze',
    format('EMERGENCY FREEZE CLEARED by %s after %s (opened by %s: %s). Reason: %s',
           v_actor, (v_row.cleared_at - v_row.opened_at)::text, v_row.opened_by_label, v_row.reason,
           btrim(p_reason)),
    jsonb_build_object('freeze_id', v_row.id, 'cleared_by', v_row.cleared_by, 'cleared_by_label', v_actor,
                       'opened_at', v_row.opened_at, 'cleared_at', v_row.cleared_at),
    'emergency-freeze-cleared:' || v_row.id::text);
  -- FREEZE_ALERTS_CLOSE_WITH_THE_FREEZE_20261224: the freeze has ended, so the
  -- OPENED alert's condition has ended and the CLEARED notice above is a receipt
  -- that is complete when written. Both carry this freeze's id and close here, in
  -- the transaction that cleared it. Until 2026-12-24 nothing closed either, and
  -- every freeze left two drift incidents open past their deadline. A freeze that
  -- is still open keeps its alert open: only this freeze's rows are matched.
  UPDATE public.financial_alerts f
     SET resolved = true,
         resolved_at = v_row.cleared_at,
         resolution = format('Emergency freeze %s was cleared by %s at %s after %s. Reason: %s',
                             v_row.id, v_actor, v_row.cleared_at,
                             (v_row.cleared_at - v_row.opened_at)::text, btrim(p_reason))
   WHERE f.source = 'ca_emergency_money_freeze'
     AND f.resolved IS NOT TRUE
     AND f.context ->> 'freeze_id' = v_row.id::text;
  RETURN jsonb_build_object('ok', true, 'freeze_id', v_row.id, 'opened_at', v_row.opened_at,
    'cleared_at', v_row.cleared_at, 'cleared_by_label', v_actor);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_emergency_money_freeze_clear(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_emergency_money_freeze_clear(text) TO authenticated, service_role;

-- 2. The free December signup grant carries its own note.
DO $edit_signup_bonus$
DECLARE
  v_def text;
  v_acl aclitem[];
  v_old text;
  v_new text;
BEGIN
  v_def := pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure);
  SELECT p.proacl INTO v_acl FROM pg_proc p WHERE p.oid = 'public.fn_ca_signup_bonus(uuid)'::regprocedure;
  v_old := $q$        format('VIP Signup - 25 promo chips from the Midway Union promo fund in %s', COALESCE(v_club_name, 'your club')),$q$;
  v_new := $q$        -- SIGNUP_CHIPS_SAY_WHAT_THEY_ARE_20261224: a December 2026 signup's grant under
        -- this key is the free signup chips; its 1 USD VIP chips travel under their own
        -- key and note (fn_sp_vip_signup_promo_claim_chips). Any other player's grant
        -- under this key is the paid 1 USD VIP signup grant.
        format(CASE WHEN v_auth_created IS NOT NULL
                     AND LEAST(v_profile.created_at, v_auth_created) >= '2026-12-23 06:00:00+00'::timestamptz
                     AND LEAST(v_profile.created_at, v_auth_created) < '2027-01-01 06:00:00+00'::timestamptz
                    THEN 'December Signup - 25 free chips from the Midway Union promo fund in %s'
                    ELSE 'VIP Signup - 25 promo chips from the Midway Union promo fund in %s' END,
               COALESCE(v_club_name, 'your club')),$q$;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'freeze-alerts-and-signup-note-20261224: the signup note is not written exactly once in fn_ca_signup_bonus';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
  v_def := pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure);
  IF strpos(v_def, v_new) = 0 OR strpos(v_def, v_old) > 0 THEN
    RAISE EXCEPTION 'freeze-alerts-and-signup-note-20261224: fn_ca_signup_bonus did not take the new note';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = 'public.fn_ca_signup_bonus(uuid)'::regprocedure AND p.proacl IS NOT DISTINCT FROM v_acl) THEN
    RAISE EXCEPTION 'freeze-alerts-and-signup-note-20261224: grants changed on fn_ca_signup_bonus';
  END IF;
END $edit_signup_bonus$;

-- 3. The promo rule check counts the VIP stack grant on its own.
DO $edit_promo_rule$
DECLARE
  v_def text;
  v_acl aclitem[];
  v_old text;
  v_new text;
BEGIN
  v_def := pg_get_functiondef('public.fn_sp_digest_promo_chips(date)'::regprocedure);
  SELECT p.proacl INTO v_acl FROM pg_proc p WHERE p.oid = 'public.fn_sp_digest_promo_chips(date)'::regprocedure;
  v_old := $q$                      AND t.to_user_id = d.to_user_id AND t.club_id IS NOT DISTINCT FROM d.club_id AND t.notes = d.notes
                      AND t.created_at >= v_s AND t.created_at < v_e)
     GROUP BY d.to_user_id, d.club_id, d.notes
    HAVING count(*) > 1$q$;
  v_new := $q$                      AND t.to_user_id = d.to_user_id AND t.club_id IS NOT DISTINCT FROM d.club_id AND t.notes = d.notes
                      -- DECEMBER_STACK_IS_NOT_A_DUPLICATE_20261224: a December 2026 signup's 1 USD
                      -- VIP chips are a second, separate grant by ruling (20261223203314), paid
                      -- under their own key. Until 20261224144340 the free signup grant shared
                      -- their note, and the ledger is append-only, so the key tells them apart.
                      -- The same grant paid twice under its own key is still a duplicate.
                      AND (t.metadata ->> 'op_id' IS NOT DISTINCT FROM md5('vip-signup-challenge-chips:' || t.to_user_id::text)::uuid::text)
                        = (d.metadata ->> 'op_id' IS NOT DISTINCT FROM md5('vip-signup-challenge-chips:' || d.to_user_id::text)::uuid::text)
                      AND t.created_at >= v_s AND t.created_at < v_e)
     GROUP BY d.to_user_id, d.club_id, d.notes,
              (d.metadata ->> 'op_id' IS NOT DISTINCT FROM md5('vip-signup-challenge-chips:' || d.to_user_id::text)::uuid::text)
    HAVING count(*) > 1$q$;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'freeze-alerts-and-signup-note-20261224: the duplicate promo clause is not written exactly once in fn_sp_digest_promo_chips';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
  v_def := pg_get_functiondef('public.fn_sp_digest_promo_chips(date)'::regprocedure);
  IF strpos(v_def, v_new) = 0 OR strpos(v_def, v_old) > 0 THEN
    RAISE EXCEPTION 'freeze-alerts-and-signup-note-20261224: fn_sp_digest_promo_chips did not take the new clause';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = 'public.fn_sp_digest_promo_chips(date)'::regprocedure AND p.proacl IS NOT DISTINCT FROM v_acl) THEN
    RAISE EXCEPTION 'freeze-alerts-and-signup-note-20261224: grants changed on fn_sp_digest_promo_chips';
  END IF;
END $edit_promo_rule$;

-- 4. The standing alerts of every freeze that is already cleared close through the
--    same transition the function now makes (2 rows on 2026-12-24: 8e6977d8 and
--    b69fa9a3, freeze 435ce88e). An alert of a freeze that is still open is left open.
UPDATE public.financial_alerts f
   SET resolved = true,
       resolved_at = clock_timestamp(),
       resolution = format('Emergency freeze %s was cleared by %s at %s after %s. Reason: %s',
                           z.id, z.cleared_by_label, z.cleared_at,
                           (z.cleared_at - z.opened_at)::text, z.clear_reason)
  FROM public.ca_emergency_money_freeze z
 WHERE f.source = 'ca_emergency_money_freeze'
   AND f.resolved IS NOT TRUE
   AND z.id::text = f.context ->> 'freeze_id'
   AND z.cleared_at IS NOT NULL;

-- @probe-for: public.fn_ca_emergency_money_freeze_clear
-- @probe-for: public.fn_ca_signup_bonus
-- @probe-for: public.fn_sp_digest_promo_chips
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  BEGIN
    -- A reason under ten characters is refused before any freeze row is read or
    -- written, so this can never clear a freeze that is open during the install.
    v_res := public.fn_ca_emergency_money_freeze_clear('probe');
    IF COALESCE((v_res ->> 'ok')::boolean, true) IS DISTINCT FROM false
       OR v_res ->> 'refused_reason' NOT IN ('reason_too_short', 'not_owner') THEN
      RAISE EXCEPTION 'freeze-alerts-and-signup-note-20261224: fn_ca_emergency_money_freeze_clear(probe) returned %', v_res;
    END IF;
    v_res := public.fn_ca_signup_bonus(NULL::uuid);
    IF v_res ->> 'status' IS DISTINCT FROM 'invalid_user' THEN
      RAISE EXCEPTION 'freeze-alerts-and-signup-note-20261224: fn_ca_signup_bonus(NULL) returned %', v_res;
    END IF;
    -- A day with no promo payments: the whole body runs (63 ms on production) and
    -- must answer with an empty rule check.
    v_res := public.fn_sp_digest_promo_chips('2020-01-01'::date);
    IF jsonb_typeof(v_res -> 'violations') IS DISTINCT FROM 'array'
       OR COALESCE((v_res ->> 'violation_count')::integer, -1) <> 0 THEN
      RAISE EXCEPTION 'freeze-alerts-and-signup-note-20261224: fn_sp_digest_promo_chips(2020-01-01) returned %', left(v_res::text, 300);
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'probe-unwind' THEN
      RAISE;
    END IF;
  END;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_emergency_money_freeze_clear(text)', '7ee1a71a983bdb6b67b31d979d54b4cf'),
    ('public.fn_ca_signup_bonus(uuid)', 'ce11c525a88d1ea98c695774d4b476b7'),
    ('public.fn_sp_digest_promo_chips(date)', 'd110535d8815e3d236730620cb14d569')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'freeze-alerts-and-signup-note-20261224: post-image mismatch on %: %', r.signature,
        md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
