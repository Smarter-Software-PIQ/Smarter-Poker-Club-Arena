-- @replaces-md5: smarter_private.owed_signup_chips(uuid)=663a6acb0590b6e2b300d5ca6af29daf
-- @live-proof: position('is_december_free_signup' in pg_get_functiondef('smarter_private.owed_signup_chips(uuid)'::regprocedure)) > 0 AND (SELECT is_nullable = 'YES' FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ca_signup_bonus_reviews' AND column_name = 'decided_by') AND position('datacenter_vpn_asn' in pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'sms_otp_send_log_outcome_check'))) > 0
-- Fix three signup-bonus / owner-alert reliability bugs (2026-12-31):
--   1. smarter_private.owed_signup_chips(uuid) emitted false-positive "Still Owed 25 Chips"
--      owner alerts for ticket35 players (e.g. SONNY619, who received and played his 35 Free
--      Tournament Ticket) and denied bonus reviews because it did not check
--      smarter_private.is_december_free_signup(p.id), club_invite_ticket_queue ticket35 rows,
--      or ca_signup_bonus_reviews denied rows.
--   2. public.ca_signup_bonus_reviews.decided_by was NOT NULL, causing every automated denial
--      in smarter_private.fn_ca_free_signup_bonus_auto_deny(uuid) (which writes decided_by = NULL)
--      to fail with 23502 and roll back.
--   3. public.sms_otp_send_log_outcome_check only permitted 4 outcomes while World Hub's
--      /api/sms/send-otp logs abuse/bot/geo/VPN/disposable-email block outcomes, causing silent
--      400 insert failures.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- 1. Exclude non-free-signup (ticket35) and denied-review players from owed_signup_chips.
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

-- 2. Allow NULL decided_by for automated system denials in ca_signup_bonus_reviews.
ALTER TABLE public.ca_signup_bonus_reviews
  ALTER COLUMN decided_by DROP NOT NULL;

-- 3. Expand sms_otp_send_log_outcome_check to accept all outcomes logged by /api/sms/send-otp.
ALTER TABLE public.sms_otp_send_log
  DROP CONSTRAINT IF EXISTS sms_otp_send_log_outcome_check;
ALTER TABLE public.sms_otp_send_log
  ADD CONSTRAINT sms_otp_send_log_outcome_check
  CHECK (outcome = ANY (ARRAY[
    'sent'::text,
    'failed'::text,
    'rate_limited'::text,
    'voip_blocked'::text,
    'abuse_denied'::text,
    'disposable_email'::text,
    'duplicate_canonical_email'::text,
    'duplicate_email'::text,
    'duplicate_phone'::text,
    'bot_velocity'::text,
    'headless_bot_ua'::text,
    'bot_signup_velocity'::text,
    'datacenter_vpn_asn'::text,
    'geo_blocked'::text,
    'geo_country_mismatch'::text,
    'review_denied'::text
  ])) NOT VALID;
ALTER TABLE public.sms_otp_send_log
  VALIDATE CONSTRAINT sms_otp_send_log_outcome_check;

-- @probe-for: smarter_private.owed_signup_chips
DO $probe$
DECLARE
  v_count integer;
  v_nullable text;
  v_check text;
BEGIN
  SELECT count(*) INTO v_count
    FROM smarter_private.owed_signup_chips('00000000-0000-0000-0000-000000000000'::uuid);
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'probe failed: owed_signup_chips returned % rows for nil club', v_count;
  END IF;

  IF has_function_privilege('anon', 'smarter_private.owed_signup_chips(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'smarter_private.owed_signup_chips(uuid)', 'EXECUTE')
     OR has_function_privilege('service_role', 'smarter_private.owed_signup_chips(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'probe failed: owed_signup_chips ACL widened';
  END IF;

  SELECT is_nullable INTO v_nullable
    FROM information_schema.columns
   WHERE table_schema = 'public'
     AND table_name = 'ca_signup_bonus_reviews'
     AND column_name = 'decided_by';
  IF v_nullable IS DISTINCT FROM 'YES' THEN
    RAISE EXCEPTION 'probe failed: ca_signup_bonus_reviews.decided_by is not nullable';
  END IF;

  SELECT pg_get_constraintdef(oid) INTO v_check
    FROM pg_constraint
   WHERE conname = 'sms_otp_send_log_outcome_check';
  IF v_check IS NULL
     OR position('abuse_denied' in v_check) = 0
     OR position('disposable_email' in v_check) = 0
     OR position('duplicate_canonical_email' in v_check) = 0
     OR position('bot_velocity' in v_check) = 0
     OR position('headless_bot_ua' in v_check) = 0
     OR position('bot_signup_velocity' in v_check) = 0
     OR position('datacenter_vpn_asn' in v_check) = 0
     OR position('geo_blocked' in v_check) = 0 THEN
    RAISE EXCEPTION 'probe failed: sms_otp_send_log_outcome_check missing expected outcomes: %', v_check;
  END IF;
END $probe$;

COMMIT;
