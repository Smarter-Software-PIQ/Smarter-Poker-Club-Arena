-- Route omitted poker avatars through the existing BEFORE INSERT guard, just
-- like explicit NULL. A supplied Ninja stays distinguishable from a skipped
-- selection. Social photos and their separate default remain unchanged.
-- @install-window: daily-maintenance
-- @locks: public.profiles
-- @live-proof: EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'arena_avatar_url' AND column_default IS NULL) AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'trg_profiles_default_ninja_avatar' AND tgenabled = 'O')

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $guard$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass
    AND tgname = 'trg_profiles_default_ninja_avatar' AND tgenabled = 'O') THEN
    RAISE EXCEPTION 'POKER_AVATAR_GUARD_MISSING';
  END IF;
END $guard$;

ALTER TABLE public.profiles ALTER COLUMN arena_avatar_url DROP DEFAULT;

COMMIT;
