-- COMPLETE SMS REGISTRY SCRUB: PROFILES.PHONE_VERIFIED + REMAINING CONTACT TABLES (2026-12-03)
--
-- Owner request (2026-12-03):
--   Remove permanently carrier-refused / blocked phone numbers (Twilio 30005
--   "1 number unknown or blocked by the carrier" and all other permanent
--   refusal codes 30004/30005/30006/21211/21610/21614) at the root cause and
--   across every remaining phone-bearing contact/claim table:
--     1. public.fn_sms_scrub_number(text, text) previously nulled profiles.phone
--        without resetting profiles.phone_verified = false, leaving stale
--        verified-phone flags on scrubbed profiles.
--     2. Five remaining phone-bearing contact/claim tables were omitted by
--        20261125163000:
--          - public.commander_home_groups (contact_phone)
--          - public.magazine_room_subscriptions (contact_phone)
--          - public.page_claims (contact_phone)
--          - public.venue_claims (claimant_phone)
--          - public.staking_arrangements (backer_phone)
--     3. Adds BEFORE INSERT OR UPDATE drop-suppressed-phone triggers on those
--        five non-hot contact/claim tables (zero DDL on hot live table profiles),
--        backfill-scrubs every already-suppressed number across all 19 covered
--        tables, and fails closed if any suppressed number survives.
--
-- No chips or money move anywhere in this migration.
--
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_commander_home_groups_drops_suppressed_phone') AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_magazine_room_subscriptions_drops_suppressed_phone') AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_page_claims_drops_suppressed_phone') AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_venue_claims_drops_suppressed_phone') AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_staking_arrangements_drops_suppressed_phone') AND position('phone_verified = false' IN pg_get_functiondef('public.fn_sms_scrub_number(text,text)'::regprocedure)) > 0 AND position('commander_home_groups' IN pg_get_functiondef('public.fn_sms_scrub_number(text,text)'::regprocedure)) > 0 AND position('staking_arrangements' IN pg_get_functiondef('public.fn_sms_scrub_number(text,text)'::regprocedure)) > 0 AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE phone IS NOT NULL AND public.fn_sms_number_is_suppressed(phone)) AND NOT EXISTS (SELECT 1 FROM public.commander_home_groups WHERE contact_phone IS NOT NULL AND public.fn_sms_number_is_suppressed(contact_phone)) AND NOT EXISTS (SELECT 1 FROM public.magazine_room_subscriptions WHERE contact_phone IS NOT NULL AND public.fn_sms_number_is_suppressed(contact_phone)) AND NOT EXISTS (SELECT 1 FROM public.page_claims WHERE contact_phone IS NOT NULL AND public.fn_sms_number_is_suppressed(contact_phone)) AND NOT EXISTS (SELECT 1 FROM public.venue_claims WHERE claimant_phone IS NOT NULL AND public.fn_sms_number_is_suppressed(claimant_phone)) AND NOT EXISTS (SELECT 1 FROM public.staking_arrangements WHERE backer_phone IS NOT NULL AND public.fn_sms_number_is_suppressed(backer_phone))

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '10s';

-- ── Preimage guard against 20261125163000 live definition ──────────────────
DO $guard$
DECLARE v_def text;
BEGIN
  IF to_regprocedure('public.fn_sms_scrub_number(text,text)') IS NULL THEN
    RAISE EXCEPTION 'SMS_SCRUB_PREIMAGE_MISSING public.fn_sms_scrub_number(text,text)';
  END IF;
  v_def := pg_get_functiondef('public.fn_sms_scrub_number(text,text)'::regprocedure);
  IF position('commander_members' IN v_def) = 0
     OR position('commander_staff' IN v_def) = 0
     OR position('newsletter_subscribers' IN v_def) = 0 THEN
    RAISE EXCEPTION 'SMS_SCRUB_PREIMAGE_DRIFT fn_sms_scrub_number missing 20261125163000 registries';
  END IF;
END $guard$;

-- ── 1. Extend fn_sms_scrub_number: clear phone_verified + 5 contact tables ─
CREATE OR REPLACE FUNCTION public.fn_sms_scrub_number(p_phone text, p_except_sid text DEFAULT NULL)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE d text := public.fn_sms_e164_digits(p_phone); n integer := 0; k integer;
BEGIN
  IF d IS NULL THEN RETURN 0; END IF;
  UPDATE public.profiles SET phone = NULL, phone_verified = false
   WHERE phone IS NOT NULL AND public.fn_sms_e164_digits(phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  UPDATE public.sp_relaunch_awards SET phone = NULL WHERE phone IS NOT NULL AND public.fn_sms_e164_digits(phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  UPDATE public.sp_player_announcement_recipients SET phone = NULL WHERE phone IS NOT NULL AND public.fn_sms_e164_digits(phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  UPDATE public.sp_signup_welcome_back_awards SET phone = NULL WHERE phone IS NOT NULL AND public.fn_sms_e164_digits(phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  DELETE FROM public.sms_otp_codes WHERE public.fn_sms_e164_digits(phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  DELETE FROM public.phone_verification_receipts WHERE public.fn_sms_e164_digits(phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  -- Commander & marketing SMS registries (2026-11-25).
  UPDATE public.commander_members SET phone = NULL WHERE phone IS NOT NULL AND public.fn_sms_e164_digits(phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  UPDATE public.commander_home_members SET phone = NULL WHERE phone IS NOT NULL AND public.fn_sms_e164_digits(phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  UPDATE public.commander_staff SET phone = NULL WHERE phone IS NOT NULL AND public.fn_sms_e164_digits(phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  UPDATE public.commander_onboarding_leads SET phone = NULL WHERE phone IS NOT NULL AND public.fn_sms_e164_digits(phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  UPDATE public.commander_waitlist SET player_phone = NULL WHERE player_phone IS NOT NULL AND public.fn_sms_e164_digits(player_phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  UPDATE public.commander_tournament_entries SET player_phone = NULL WHERE player_phone IS NOT NULL AND public.fn_sms_e164_digits(player_phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  DELETE FROM public.newsletter_subscribers
   WHERE email LIKE 'sms:%' AND public.fn_sms_e164_digits(substring(email FROM 5)) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  -- Remaining contact/claim/staking phone registries (2026-12-03).
  UPDATE public.commander_home_groups SET contact_phone = NULL
   WHERE contact_phone IS NOT NULL AND public.fn_sms_e164_digits(contact_phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  UPDATE public.magazine_room_subscriptions SET contact_phone = NULL
   WHERE contact_phone IS NOT NULL AND public.fn_sms_e164_digits(contact_phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  UPDATE public.page_claims SET contact_phone = NULL
   WHERE contact_phone IS NOT NULL AND public.fn_sms_e164_digits(contact_phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  UPDATE public.venue_claims SET claimant_phone = NULL
   WHERE claimant_phone IS NOT NULL AND public.fn_sms_e164_digits(claimant_phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  UPDATE public.staking_arrangements SET backer_phone = NULL
   WHERE backer_phone IS NOT NULL AND public.fn_sms_e164_digits(backer_phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  -- Older receipts to the same number keep their status and code, not the number.
  UPDATE public.sms_delivery_receipts SET to_number = NULL
   WHERE to_number IS NOT NULL AND public.fn_sms_e164_digits(to_number) = d
     -- The receipt whose own trigger is running is blanked through NEW.
     AND sid IS DISTINCT FROM p_except_sid;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.fn_sms_scrub_number(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sms_scrub_number(text, text) TO service_role;

-- @probe-for: public.fn_sms_scrub_number
DO $probe$
DECLARE v_scrubbed integer;
BEGIN
  SELECT public.fn_sms_scrub_number('+10000000000', NULL) INTO v_scrubbed;
  IF v_scrubbed IS NULL OR v_scrubbed < 0 THEN
    RAISE EXCEPTION 'fn_sms_scrub_number probe returned %', v_scrubbed;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- ── 2. Drop-suppressed triggers for contact_phone / claimant_phone / backer_phone
CREATE OR REPLACE FUNCTION public.fn_sms_contact_phone_row_drops_suppressed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NEW.contact_phone IS NOT NULL AND public.fn_sms_number_is_suppressed(NEW.contact_phone) THEN
    NEW.contact_phone := NULL;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fn_sms_contact_phone_row_drops_suppressed() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_sms_claimant_phone_row_drops_suppressed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NEW.claimant_phone IS NOT NULL AND public.fn_sms_number_is_suppressed(NEW.claimant_phone) THEN
    NEW.claimant_phone := NULL;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fn_sms_claimant_phone_row_drops_suppressed() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_sms_backer_phone_row_drops_suppressed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NEW.backer_phone IS NOT NULL AND public.fn_sms_number_is_suppressed(NEW.backer_phone) THEN
    NEW.backer_phone := NULL;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fn_sms_backer_phone_row_drops_suppressed() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_commander_home_groups_drops_suppressed_phone ON public.commander_home_groups;
CREATE TRIGGER trg_commander_home_groups_drops_suppressed_phone
  BEFORE INSERT OR UPDATE OF contact_phone ON public.commander_home_groups
  FOR EACH ROW EXECUTE FUNCTION public.fn_sms_contact_phone_row_drops_suppressed();

DROP TRIGGER IF EXISTS trg_magazine_room_subscriptions_drops_suppressed_phone ON public.magazine_room_subscriptions;
CREATE TRIGGER trg_magazine_room_subscriptions_drops_suppressed_phone
  BEFORE INSERT OR UPDATE OF contact_phone ON public.magazine_room_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.fn_sms_contact_phone_row_drops_suppressed();

DROP TRIGGER IF EXISTS trg_page_claims_drops_suppressed_phone ON public.page_claims;
CREATE TRIGGER trg_page_claims_drops_suppressed_phone
  BEFORE INSERT OR UPDATE OF contact_phone ON public.page_claims
  FOR EACH ROW EXECUTE FUNCTION public.fn_sms_contact_phone_row_drops_suppressed();

DROP TRIGGER IF EXISTS trg_venue_claims_drops_suppressed_phone ON public.venue_claims;
CREATE TRIGGER trg_venue_claims_drops_suppressed_phone
  BEFORE INSERT OR UPDATE OF claimant_phone ON public.venue_claims
  FOR EACH ROW EXECUTE FUNCTION public.fn_sms_claimant_phone_row_drops_suppressed();

DROP TRIGGER IF EXISTS trg_staking_arrangements_drops_suppressed_phone ON public.staking_arrangements;
CREATE TRIGGER trg_staking_arrangements_drops_suppressed_phone
  BEFORE INSERT OR UPDATE OF backer_phone ON public.staking_arrangements
  FOR EACH ROW EXECUTE FUNCTION public.fn_sms_backer_phone_row_drops_suppressed();

-- ── 3. Backfill scrub across all 19 SMS/contact registries ─────────────────
UPDATE public.profiles SET phone = NULL, phone_verified = false
 WHERE phone IS NOT NULL AND public.fn_sms_number_is_suppressed(phone);
UPDATE public.sp_relaunch_awards SET phone = NULL
 WHERE phone IS NOT NULL AND public.fn_sms_number_is_suppressed(phone);
UPDATE public.sp_player_announcement_recipients SET phone = NULL
 WHERE phone IS NOT NULL AND public.fn_sms_number_is_suppressed(phone);
UPDATE public.sp_signup_welcome_back_awards SET phone = NULL
 WHERE phone IS NOT NULL AND public.fn_sms_number_is_suppressed(phone);
DELETE FROM public.sms_otp_codes
 WHERE phone IS NOT NULL AND public.fn_sms_number_is_suppressed(phone);
DELETE FROM public.phone_verification_receipts
 WHERE phone IS NOT NULL AND public.fn_sms_number_is_suppressed(phone);
UPDATE public.commander_members SET phone = NULL
 WHERE phone IS NOT NULL AND public.fn_sms_number_is_suppressed(phone);
UPDATE public.commander_home_members SET phone = NULL
 WHERE phone IS NOT NULL AND public.fn_sms_number_is_suppressed(phone);
UPDATE public.commander_staff SET phone = NULL
 WHERE phone IS NOT NULL AND public.fn_sms_number_is_suppressed(phone);
UPDATE public.commander_onboarding_leads SET phone = NULL
 WHERE phone IS NOT NULL AND public.fn_sms_number_is_suppressed(phone);
UPDATE public.commander_waitlist SET player_phone = NULL
 WHERE player_phone IS NOT NULL AND public.fn_sms_number_is_suppressed(player_phone);
UPDATE public.commander_tournament_entries SET player_phone = NULL
 WHERE player_phone IS NOT NULL AND public.fn_sms_number_is_suppressed(player_phone);
DELETE FROM public.newsletter_subscribers
 WHERE email LIKE 'sms:%' AND public.fn_sms_number_is_suppressed(substring(email FROM 5));
UPDATE public.commander_home_groups SET contact_phone = NULL
 WHERE contact_phone IS NOT NULL AND public.fn_sms_number_is_suppressed(contact_phone);
UPDATE public.magazine_room_subscriptions SET contact_phone = NULL
 WHERE contact_phone IS NOT NULL AND public.fn_sms_number_is_suppressed(contact_phone);
UPDATE public.page_claims SET contact_phone = NULL
 WHERE contact_phone IS NOT NULL AND public.fn_sms_number_is_suppressed(contact_phone);
UPDATE public.venue_claims SET claimant_phone = NULL
 WHERE claimant_phone IS NOT NULL AND public.fn_sms_number_is_suppressed(claimant_phone);
UPDATE public.staking_arrangements SET backer_phone = NULL
 WHERE backer_phone IS NOT NULL AND public.fn_sms_number_is_suppressed(backer_phone);
UPDATE public.sms_delivery_receipts SET to_number = NULL
 WHERE to_number IS NOT NULL AND public.fn_sms_number_is_suppressed(to_number);

-- ── 4. Fail-closed verification across all 19 covered tables ───────────────
DO $verify_sms_registries$
BEGIN
  IF EXISTS (SELECT 1 FROM public.profiles WHERE phone IS NOT NULL AND public.fn_sms_number_is_suppressed(phone))
     OR EXISTS (SELECT 1 FROM public.sp_relaunch_awards WHERE phone IS NOT NULL AND public.fn_sms_number_is_suppressed(phone))
     OR EXISTS (SELECT 1 FROM public.sp_player_announcement_recipients WHERE phone IS NOT NULL AND public.fn_sms_number_is_suppressed(phone))
     OR EXISTS (SELECT 1 FROM public.sp_signup_welcome_back_awards WHERE phone IS NOT NULL AND public.fn_sms_number_is_suppressed(phone))
     OR EXISTS (SELECT 1 FROM public.sms_otp_codes WHERE phone IS NOT NULL AND public.fn_sms_number_is_suppressed(phone))
     OR EXISTS (SELECT 1 FROM public.phone_verification_receipts WHERE phone IS NOT NULL AND public.fn_sms_number_is_suppressed(phone))
     OR EXISTS (SELECT 1 FROM public.commander_members WHERE phone IS NOT NULL AND public.fn_sms_number_is_suppressed(phone))
     OR EXISTS (SELECT 1 FROM public.commander_home_members WHERE phone IS NOT NULL AND public.fn_sms_number_is_suppressed(phone))
     OR EXISTS (SELECT 1 FROM public.commander_staff WHERE phone IS NOT NULL AND public.fn_sms_number_is_suppressed(phone))
     OR EXISTS (SELECT 1 FROM public.commander_onboarding_leads WHERE phone IS NOT NULL AND public.fn_sms_number_is_suppressed(phone))
     OR EXISTS (SELECT 1 FROM public.commander_waitlist WHERE player_phone IS NOT NULL AND public.fn_sms_number_is_suppressed(player_phone))
     OR EXISTS (SELECT 1 FROM public.commander_tournament_entries WHERE player_phone IS NOT NULL AND public.fn_sms_number_is_suppressed(player_phone))
     OR EXISTS (SELECT 1 FROM public.newsletter_subscribers WHERE email LIKE 'sms:%' AND public.fn_sms_number_is_suppressed(substring(email FROM 5)))
     OR EXISTS (SELECT 1 FROM public.commander_home_groups WHERE contact_phone IS NOT NULL AND public.fn_sms_number_is_suppressed(contact_phone))
     OR EXISTS (SELECT 1 FROM public.magazine_room_subscriptions WHERE contact_phone IS NOT NULL AND public.fn_sms_number_is_suppressed(contact_phone))
     OR EXISTS (SELECT 1 FROM public.page_claims WHERE contact_phone IS NOT NULL AND public.fn_sms_number_is_suppressed(contact_phone))
     OR EXISTS (SELECT 1 FROM public.venue_claims WHERE claimant_phone IS NOT NULL AND public.fn_sms_number_is_suppressed(claimant_phone))
     OR EXISTS (SELECT 1 FROM public.staking_arrangements WHERE backer_phone IS NOT NULL AND public.fn_sms_number_is_suppressed(backer_phone))
     OR EXISTS (SELECT 1 FROM public.sms_delivery_receipts WHERE to_number IS NOT NULL AND public.fn_sms_number_is_suppressed(to_number)) THEN
    RAISE EXCEPTION 'SMS_REGISTRY_SCRUB_INCOMPLETE a permanently refused number still exists in a registry table';
  END IF;
END $verify_sms_registries$;

COMMIT;
