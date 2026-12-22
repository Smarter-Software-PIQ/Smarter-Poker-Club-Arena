-- @install-window: daily-maintenance
-- @locks: public.profiles
-- The referral reward is paid the moment the friend finishes verifying.
--
-- WHY THE DAILY WINDOW: CREATE TRIGGER takes SHARE ROW EXCLUSIVE on profiles,
-- which live play writes constantly. The function it runs is already installed.
-- The name sorts after zz_ca_signup_promo_verified_phone and
-- trg_club_invite_phone_verified, whose rows the verdict reads.
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'zzz_midway_referral_pays_on_verification' AND tgenabled = 'O')
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';
CREATE TRIGGER zzz_midway_referral_pays_on_verification
  AFTER UPDATE OF email_verified, phone_verified ON public.profiles
  FOR EACH ROW
  WHEN ((NEW.email_verified IS TRUE AND OLD.email_verified IS DISTINCT FROM true)
     OR (NEW.phone_verified IS TRUE AND OLD.phone_verified IS DISTINCT FROM true))
  EXECUTE FUNCTION smarter_private.midway_referral_on_verified();
COMMIT;
