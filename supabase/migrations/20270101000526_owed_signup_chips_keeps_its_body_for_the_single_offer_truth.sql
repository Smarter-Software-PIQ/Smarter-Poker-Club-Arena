-- @file: club-arena afca2dfac938ef1741ecb3d2c5b5dccbee7cf5c8 supabase/migrations/20261231235114_owed_signup_chips_keeps_its_body_for_the_single_offer_truth.sql
-- OWED_SIGNUP_CHIPS KEEPS ITS BODY FOR THE SINGLE OFFER TRUTH (2026-12-31)
--
-- 20261231234220 added one line to smarter_private.owed_signup_chips. Pull request #15512
-- replaces the same function, reads the body this file puts back, and decides who is
-- owed from one place. The line changed nobody's list. The gate that matters is inside
-- public.fn_ca_signup_bonus, which 20261231234220 changed and this file does not touch.
--
-- @replaces-md5: smarter_private.owed_signup_chips(uuid)=1d92aca28e93c3efd24d64250ec1c5fb
-- @live-proof: SELECT position('email_not_verified' in pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) > 0 AND to_regprocedure('smarter_private.owed_signup_chips(uuid)') IS NOT NULL

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';
-- Deliberate: it undoes the one line 20261231234220 added, minutes after it went in.
SET LOCAL ca.allow_function_rollback = 'smarter_private.owed_signup_chips';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.owed_signup_chips(uuid)'::regprocedure)) IS DISTINCT FROM '1d92aca28e93c3efd24d64250ec1c5fb' THEN
    RAISE EXCEPTION 'owed-signup-chips-20261231: the function changed since it was read';
  END IF;
END $pre$;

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
     AND smarter_private.december_signup_chips_unclaimed(p.id);
$function$;
REVOKE ALL ON FUNCTION smarter_private.owed_signup_chips(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: smarter_private.owed_signup_chips
DO $probe$
DECLARE v_count integer;
BEGIN
  BEGIN
    SELECT count(*) INTO v_count FROM smarter_private.owed_signup_chips('00000000-0000-0000-0000-000000000000'::uuid);
    IF v_count <> 0 THEN
      RAISE EXCEPTION 'owed-signup-chips-20261231: a club that does not exist owes % players', v_count;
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
    ('smarter_private.owed_signup_chips(uuid)', 'd5b4fe0a0371404903771d1ef5ad15fc')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'owed-signup-chips-20261231: post-image mismatch on %: %', r.signature,
        md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
