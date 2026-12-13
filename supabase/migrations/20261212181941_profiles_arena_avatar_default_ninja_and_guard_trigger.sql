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
  c_unsafe_svg constant text := '(<script\y|javascript:|foreignObject|\yon[a-z]+\s*=|<iframe\y|<object\y|<embed\y|<animate\y|<set\y|<use\y|\y(?:xlink:)?href\s*=|&#)';
  c_svg_encoded_bypass constant text := '(%25[0-9a-f]{2}|%(?:4[1-9a-f]|5[0-9a]|6[1-9a-f]|7[0-9a])|%26(?:%23|#))';
  v_svg text;
BEGIN
  -- Horses own their separate roster art pipeline; closed accounts stay immutable.
  IF COALESCE(NEW.is_horse, false) OR COALESCE(NEW.status, 'active') = 'deleted' THEN
    RETURN NEW;
  END IF;

  -- Guard arena_avatar_url (not covered by trg_validate_home_url_fields):
  -- normalize NULL/blank/legacy letter-SVG/identicon and unsafe URLs/SVGs to Shadow Ninja,
  -- while preserving real photos, library assets, and safe encodeURIComponent Quick Avatars.
  IF NEW.arena_avatar_url IS NULL
     OR BTRIM(NEW.arena_avatar_url) = ''
     OR NEW.arena_avatar_url ~* c_identicon THEN
    NEW.arena_avatar_url := c_ninja;
  ELSIF NEW.arena_avatar_url ~* '^data:image/svg\+xml' THEN
    IF NEW.arena_avatar_url ~* '^data:image/svg\+xml[^,]*;base64'
       OR NEW.arena_avatar_url ~* c_svg_encoded_bypass
       OR length(NEW.arena_avatar_url) > 4096 THEN
      NEW.arena_avatar_url := c_ninja;
    ELSE
      v_svg := NEW.arena_avatar_url;
      v_svg := regexp_replace(v_svg, '%3c', '<', 'gi');
      v_svg := regexp_replace(v_svg, '%3e', '>', 'gi');
      v_svg := regexp_replace(v_svg, '%3d', '=', 'gi');
      v_svg := regexp_replace(v_svg, '%3a', ':', 'gi');
      v_svg := regexp_replace(v_svg, '%2f', '/', 'gi');
      v_svg := regexp_replace(v_svg, '%20', ' ', 'gi');
      v_svg := regexp_replace(v_svg, '%09', ' ', 'gi');
      v_svg := regexp_replace(v_svg, '%0a', ' ', 'gi');
      v_svg := regexp_replace(v_svg, '%0d', ' ', 'gi');
      v_svg := regexp_replace(v_svg, '%22', '"', 'gi');
      v_svg := regexp_replace(v_svg, '%27', '''', 'gi');
      IF v_svg ~* c_legacy_svg OR v_svg ~* c_unsafe_svg THEN
        NEW.arena_avatar_url := c_ninja;
      END IF;
    END IF;
  ELSIF public.fn_is_unsafe_url(NEW.arena_avatar_url) THEN
    NEW.arena_avatar_url := c_ninja;
  END IF;

  -- Guard avatar_url: normalize NULL/blank/identicon and legacy letter-monogram SVGs
  -- to Shadow Ninja, leaving arbitrary unsafe URLs untouched so trg_validate_home_url_fields
  -- (which runs alphabetically after this trigger) still raises SQLSTATE 22023 fail-closed.
  IF NEW.avatar_url IS NULL
     OR BTRIM(NEW.avatar_url) = ''
     OR NEW.avatar_url ~* c_identicon THEN
    NEW.avatar_url := c_ninja;
  ELSIF NEW.avatar_url ~* '^data:image/svg\+xml'
        AND NOT (NEW.avatar_url ~* '^data:image/svg\+xml[^,]*;base64')
        AND NOT (NEW.avatar_url ~* c_svg_encoded_bypass) THEN
    v_svg := NEW.avatar_url;
    v_svg := regexp_replace(v_svg, '%3c', '<', 'gi');
    v_svg := regexp_replace(v_svg, '%3e', '>', 'gi');
    v_svg := regexp_replace(v_svg, '%3d', '=', 'gi');
    v_svg := regexp_replace(v_svg, '%3a', ':', 'gi');
    v_svg := regexp_replace(v_svg, '%2f', '/', 'gi');
    v_svg := regexp_replace(v_svg, '%20', ' ', 'gi');
    v_svg := regexp_replace(v_svg, '%09', ' ', 'gi');
    v_svg := regexp_replace(v_svg, '%0a', ' ', 'gi');
    v_svg := regexp_replace(v_svg, '%0d', ' ', 'gi');
    v_svg := regexp_replace(v_svg, '%22', '"', 'gi');
    v_svg := regexp_replace(v_svg, '%27', '''', 'gi');
    IF v_svg ~* c_legacy_svg AND NOT (v_svg ~* c_unsafe_svg) THEN
      NEW.avatar_url := c_ninja;
    END IF;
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
