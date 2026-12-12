-- 20261212181941_profiles_arena_avatar_default_ninja_and_guard_trigger.sql
--
-- Schema-level hardening for default Shadow Ninja avatars on public.profiles
-- (owner direction, 2026-12-12):
--   1. Column defaults on arena_avatar_url and avatar_url both default to
--      '/avatars/table/free_ninja@2x.webp'.
--   2. BEFORE INSERT OR UPDATE trigger trg_profiles_default_ninja_avatar
--      normalizes any NULL, empty, legacy letter-monogram SVG, or identicon
--      value on active non-horse human profiles to Shadow Ninja while leaving
--      horses, closed accounts, real uploaded/OAuth photos, library art, and
--      non-alphanumeric poker-symbol Quick Avatars untouched.
--
-- Runs in the daily 04:00 America/Chicago maintenance break because ALTER TABLE
-- and CREATE TRIGGER on public.profiles require table-level DDL locks.
--
-- @install-window: daily-maintenance
-- @locks: public.profiles
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'trg_profiles_default_ninja_avatar' AND NOT tgisinternal) AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'arena_avatar_url' AND column_default LIKE '%/avatars/table/free_ninja@2x.webp%') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'avatar_url' AND column_default LIKE '%/avatars/table/free_ninja@2x.webp%')

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

CREATE OR REPLACE FUNCTION public.fn_profiles_default_ninja_avatar()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_ninja constant text := '/avatars/table/free_ninja@2x.webp';
  c_legacy_svg constant text := '^data:image/svg\+xml.*(letter-spacing=|>[[:space:]]*[A-Za-z0-9?]{0,3}[[:space:]]*</text>)';
  c_identicon constant text := '(dicebear|ui-avatars\.com)';
  c_unsafe_svg constant text := '(<script\y|javascript:|foreignObject|on[a-z]+\s*=)';
BEGIN
  -- Horses own their separate roster art pipeline; closed accounts stay immutable.
  IF COALESCE(NEW.is_horse, false) OR COALESCE(NEW.status, 'active') = 'deleted' THEN
    RETURN NEW;
  END IF;

  IF NEW.arena_avatar_url IS NULL
     OR BTRIM(NEW.arena_avatar_url) = ''
     OR NEW.arena_avatar_url ~* c_legacy_svg
     OR NEW.arena_avatar_url ~* c_identicon
     OR (
       CASE
         WHEN NEW.arena_avatar_url ~* '^data:image/svg\+xml' THEN
           NEW.arena_avatar_url ~* c_unsafe_svg OR length(NEW.arena_avatar_url) > 4096
         ELSE
           public.fn_is_unsafe_url(NEW.arena_avatar_url)
       END
     ) THEN
    NEW.arena_avatar_url := c_ninja;
  END IF;

  IF NEW.avatar_url IS NULL
     OR BTRIM(NEW.avatar_url) = ''
     OR NEW.avatar_url ~* c_legacy_svg
     OR NEW.avatar_url ~* c_identicon
     OR (
       CASE
         WHEN NEW.avatar_url ~* '^data:image/svg\+xml' THEN
           NEW.avatar_url ~* c_unsafe_svg OR length(NEW.avatar_url) > 4096
         ELSE
           public.fn_is_unsafe_url(NEW.avatar_url)
       END
     ) THEN
    NEW.avatar_url := c_ninja;
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_profiles_default_ninja_avatar()
  FROM PUBLIC, anon, authenticated;

ALTER TABLE public.profiles
  ALTER COLUMN arena_avatar_url SET DEFAULT '/avatars/table/free_ninja@2x.webp',
  ALTER COLUMN avatar_url SET DEFAULT '/avatars/table/free_ninja@2x.webp';

DROP TRIGGER IF EXISTS trg_profiles_default_ninja_avatar ON public.profiles;
CREATE TRIGGER trg_profiles_default_ninja_avatar
  BEFORE INSERT OR UPDATE OF arena_avatar_url, avatar_url ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_profiles_default_ninja_avatar();

COMMIT;
