-- 20261224162943_free_december_signup_chips_say_what_they_are.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- FREE DECEMBER SIGNUP CHIPS WERE WRITTEN DOWN AS "VIP SIGNUP" CHIPS.
-- 20261223203314 (Dan, 2026-12-23) gives a December 2026 signup 25 free chips on
-- a verified phone and club join, and another 25 on the 1 USD VIP signup. Both
-- grants are correct and each has its own key, but fn_ca_signup_bonus wrote the
-- free grant's ledger note with the VIP grant's words, so the two payments
-- carried one note, and the 2026-12-24 morning summary reported three correctly
-- paid players as "automated promo paid twice" (the rule check is corrected by
-- 20261224144340).
--
-- A December 2026 signup's grant under the kingfish-signup-bonus key is the free
-- signup grant (its VIP chips always travel under vip-signup-challenge-chips),
-- so that grant now says so. Every other player's grant under this key is the
-- paid VIP grant and keeps its note. Amount, key, source wallet, eligibility,
-- the notification and every refusal are unchanged: one format() call changes.
--
-- @replaces-md5: public.fn_ca_signup_bonus(uuid)=3f82e89ea6036e961a494e77c2e0b78f
-- @live-proof: position('SIGNUP_CHIPS_SAY_WHAT_THEY_ARE_20261224' in pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) > 0 AND has_function_privilege('service_role', 'public.fn_ca_signup_bonus(uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_signup_bonus(uuid)', 'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pin$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure))
     IS DISTINCT FROM '3f82e89ea6036e961a494e77c2e0b78f' THEN
    RAISE EXCEPTION 'signup-note-20261224: pre-image drift on fn_ca_signup_bonus: got %',
      md5(pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure));
  END IF;
END $pin$;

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
    RAISE EXCEPTION 'signup-note-20261224: the signup note is not written exactly once in fn_ca_signup_bonus';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
  v_def := pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure);
  IF strpos(v_def, v_new) = 0 OR strpos(v_def, v_old) > 0 THEN
    RAISE EXCEPTION 'signup-note-20261224: fn_ca_signup_bonus did not take the new note';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = 'public.fn_ca_signup_bonus(uuid)'::regprocedure AND p.proacl IS NOT DISTINCT FROM v_acl) THEN
    RAISE EXCEPTION 'signup-note-20261224: grants changed on fn_ca_signup_bonus';
  END IF;
END $edit_signup_bonus$;

-- @probe-for: public.fn_ca_signup_bonus
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  BEGIN
    v_res := public.fn_ca_signup_bonus(NULL::uuid);
    IF v_res ->> 'status' IS DISTINCT FROM 'invalid_user' THEN
      RAISE EXCEPTION 'signup-note-20261224: fn_ca_signup_bonus(NULL) returned %', v_res;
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
    ('public.fn_ca_signup_bonus(uuid)', 'ce11c525a88d1ea98c695774d4b476b7')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'signup-note-20261224: post-image mismatch on %: %', r.signature,
        md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
