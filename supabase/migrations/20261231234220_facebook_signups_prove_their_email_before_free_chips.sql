-- @file: club-arena 780bcca3734566a143b8d54808e15505a5c16256 supabase/migrations/20261231232759_facebook_signups_prove_their_email_before_free_chips.sql
-- A FACEBOOK SIGNUP THAT SKIPPED ITS EMAIL PROVES THE EMAIL AND THE PHONE BEFORE THE FREE 25 CHIPS
--
-- Dan, 2026-12-31: "if they signed up with facebook and there email is skipped, they
-- have to verify there email and phone number before they get the free chips, make sure
-- that is checked and notification sent to the user".
--
-- What was wrong: Facebook lets a person decline to share the email. Such an account was
-- refused as 'ineligible_account' and never told why. Once it typed an address, the
-- automatic door paid on the phone alone, with the address never confirmed. None had been
-- paid when this was written.
--
-- What this does:
--   1. smarter_private.facebook_email_unproven: a Facebook signup with no confirmed email.
--   2. public.fn_ca_signup_bonus answers 'email_not_verified' for it. The paid 1 USD VIP
--      signup keeps its own rule (PAID_SIGNUP_ALWAYS_PAYS_CHIPS_20261217). Every other
--      signup keeps PHONE_NOT_EMAIL_20261208.
--   3. smarter_private.owed_signup_chips: the club owner is not told such a player is owed.
--   4. public.fn_signup_chips_waiting_on_verification: who World Hub tells to verify.
-- The chips are paid by the doors that already exist, the moment the last step is done.
--
-- @replaces-md5: public.fn_ca_signup_bonus(uuid)=4fc5a99bbe23ff68285c5a300829c71b
-- @replaces-md5: smarter_private.owed_signup_chips(uuid)=d5b4fe0a0371404903771d1ef5ad15fc
-- @live-proof: SELECT md5(pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) = 'baf84bba681c11825fe61ed365f7af87' AND to_regprocedure('public.fn_signup_chips_waiting_on_verification(integer)') IS NOT NULL AND position('facebook_email_unproven' in pg_get_functiondef('smarter_private.owed_signup_chips(uuid)'::regprocedure)) > 0
--
-- ROLLBACK: remove the marked block from fn_ca_signup_bonus, reinstall owed_signup_chips
-- from 20261231183500, drop the two new functions.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) IS DISTINCT FROM '4fc5a99bbe23ff68285c5a300829c71b'
     OR md5(pg_get_functiondef('smarter_private.owed_signup_chips(uuid)'::regprocedure)) IS DISTINCT FROM 'd5b4fe0a0371404903771d1ef5ad15fc' THEN
    RAISE EXCEPTION 'facebook-email-20261231: a signup chip function changed since it was read';
  END IF;
END $pre$;

CREATE FUNCTION smarter_private.facebook_email_unproven(p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p JOIN auth.users u ON u.id = p.id
     WHERE p.id = p_user_id
       AND u.raw_app_meta_data ->> 'provider' = 'facebook'
       AND p.email_verified IS NOT TRUE
       AND (POSITION('@' IN COALESCE(u.email, '')) = 0 OR u.email_confirmed_at IS NULL)
  );
$function$;
REVOKE ALL ON FUNCTION smarter_private.facebook_email_unproven(uuid) FROM PUBLIC, anon, authenticated, service_role;

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure);
  v_acl aclitem[];
  v_old text := $q$  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = p_user_id;
$q$;
  v_new text := $q$  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = p_user_id;

  -- FACEBOOK_EMAIL_BEFORE_FREE_CHIPS_20261231 (Dan): a Facebook signup that skipped
  -- the email proves both the phone and an email before the free chips. The paid
  -- 1 USD VIP signup is bought, not free, and keeps its own rule.
  IF smarter_private.facebook_email_unproven(p_user_id)
     AND NOT smarter_private.vip_signup_promo_qualified(p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'email_not_verified', 'amount', 0);
  END IF;
$q$;
BEGIN
  SELECT p.proacl INTO v_acl FROM pg_proc p WHERE p.oid = 'public.fn_ca_signup_bonus(uuid)'::regprocedure;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'facebook-email-20261231: the email read is not written exactly once in fn_ca_signup_bonus';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
  IF md5(pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) IS DISTINCT FROM 'baf84bba681c11825fe61ed365f7af87' THEN
    RAISE EXCEPTION 'facebook-email-20261231: fn_ca_signup_bonus is not the expected body';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = 'public.fn_ca_signup_bonus(uuid)'::regprocedure
                    AND p.proacl IS NOT DISTINCT FROM v_acl) THEN
    RAISE EXCEPTION 'facebook-email-20261231: grants changed on fn_ca_signup_bonus';
  END IF;
END $edit$;

CREATE OR REPLACE FUNCTION smarter_private.owed_signup_chips(p_club_id uuid)
 RETURNS TABLE(user_id uuid, username text, owed_since timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT p.id, COALESCE(NULLIF(btrim(p.username), ''), 'Player'),
         GREATEST(COALESCE((SELECT vp.verified_at FROM public.ca_signup_promo_verified_phones vp WHERE vp.user_id = p.id), p.created_at), p.created_at)
    FROM public.profiles p
    JOIN public.club_members cm ON cm.club_id = p_club_id AND cm.user_id = p.id AND cm.status IN ('active', 'approved')
    JOIN smarter_private.sp_real_humans h ON h.id = p.id
   WHERE p.created_at >= '2026-12-23 06:00:00+00'::timestamptz AND p.created_at < '2027-03-01 06:00:00+00'::timestamptz
     AND p.phone_verified IS TRUE
     AND smarter_private.is_december_free_signup(p.id)
     AND NOT EXISTS (
       SELECT 1 FROM public.club_invite_ticket_queue q
        WHERE q.user_id = p.id
          AND q.offer_type = 'ticket35'
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.ca_signup_bonus_reviews r
        WHERE r.user_id = p.id
          AND r.decision = 'denied'
     )
     AND NOT smarter_private.facebook_email_unproven(p.id)
     AND smarter_private.december_signup_chips_unclaimed(p.id);
$function$;
REVOKE ALL ON FUNCTION smarter_private.owed_signup_chips(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Facebook signups whose 25 free chips wait on an email, a phone, or both, and who have
-- not been told. World Hub tells each one once (low_chip_notices, stage verify_for_chips).
CREATE FUNCTION public.fn_signup_chips_waiting_on_verification(p_limit integer DEFAULT 25)
 RETURNS TABLE(user_id uuid, needs_email boolean, needs_phone boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF public.fn_caller_is_engine() IS NOT TRUE THEN
    RAISE EXCEPTION 'fn_signup_chips_waiting_on_verification is service_role only' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT p.id, smarter_private.facebook_email_unproven(p.id), p.phone_verified IS NOT TRUE
    FROM public.profiles p JOIN auth.users u ON u.id = p.id
    LEFT JOIN public.club_invite_promo_offers o ON o.user_id = p.id
   WHERE u.raw_app_meta_data ->> 'provider' = 'facebook'
     AND p.created_at >= '2026-12-19 06:00:00+00'::timestamptz
     AND p.created_at < now() - interval '15 minutes'
     AND COALESCE(p.is_horse, false) IS FALSE
     AND (p.phone_verified IS NOT TRUE OR smarter_private.facebook_email_unproven(p.id))
     -- Owed the free chips: a signup inside the offer, or an older one holding a reserved 25.
     AND ((smarter_private.is_december_free_signup(p.id) AND smarter_private.december_signup_chips_unclaimed(p.id)
           AND COALESCE(o.status, 'pending') = 'pending')
          OR (o.offer_type = 'chips25' AND o.status = 'pending'))
     AND NOT EXISTS (SELECT 1 FROM public.sp_signup_welcome_back_awards w WHERE w.user_id = p.id AND w.status = 'awarded')
     AND NOT EXISTS (SELECT 1 FROM public.ca_signup_bonus_reviews r WHERE r.user_id = p.id AND r.decision = 'denied')
     AND NOT EXISTS (SELECT 1 FROM public.low_chip_notices n WHERE n.user_id = p.id AND n.stage = 'verify_for_chips')
   ORDER BY p.created_at DESC
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_signup_chips_waiting_on_verification(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_signup_chips_waiting_on_verification(integer) TO service_role;

-- @probe-for: public.fn_ca_signup_bonus
-- @probe-for: smarter_private.owed_signup_chips
-- @probe-for: public.fn_signup_chips_waiting_on_verification
DO $probe$
DECLARE
  v_answer jsonb;
  v_player uuid;
  v_count integer;
BEGIN
  BEGIN
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    PERFORM set_config('request.jwt.claim.role', 'service_role', true);
    SELECT count(*) INTO v_count FROM public.fn_signup_chips_waiting_on_verification(5);
    SELECT count(*) INTO v_count FROM smarter_private.owed_signup_chips('00000000-0000-0000-0000-000000000000'::uuid);
    v_answer := public.fn_ca_signup_bonus('00000000-0000-0000-0000-000000000000'::uuid);
    IF COALESCE((v_answer ->> 'success')::boolean, true) THEN
      RAISE EXCEPTION 'facebook-email-20261231: the door paid nobody''s account';
    END IF;
    -- A phone alone no longer pays a Facebook signup with no proven email.
    SELECT p.id INTO v_player FROM public.profiles p
     WHERE p.phone_verified IS TRUE AND smarter_private.facebook_email_unproven(p.id)
       AND NOT smarter_private.vip_signup_promo_qualified(p.id) LIMIT 1;
    IF v_player IS NOT NULL THEN
      v_answer := public.fn_ca_signup_bonus(v_player);
      IF v_answer ->> 'status' NOT IN ('email_not_verified', 'club_unavailable') THEN
        RAISE EXCEPTION 'facebook-email-20261231: expected email_not_verified, got %', v_answer;
      END IF;
    END IF;
    IF has_function_privilege('anon', 'public.fn_signup_chips_waiting_on_verification(integer)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.fn_signup_chips_waiting_on_verification(integer)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'smarter_private.facebook_email_unproven(uuid)', 'EXECUTE') THEN
      RAISE EXCEPTION 'facebook-email-20261231: a browser could call a new function';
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
    ('public.fn_ca_signup_bonus(uuid)', 'baf84bba681c11825fe61ed365f7af87'),
    ('smarter_private.owed_signup_chips(uuid)', '1d92aca28e93c3efd24d64250ec1c5fb')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'facebook-email-20261231: post-image mismatch on %: %', r.signature,
        md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
