-- A Club 25 portrait is a membership benefit. The legacy unlock ledger
-- continues to govern other collections, never these new reserved names.
-- @live-proof: (SELECT count(*) = 2 FROM pg_trigger WHERE tgname = 'trg_require_member_portrait' AND tgenabled = 'O' AND (tgrelid, tgfoid) IN (('public.profiles'::regclass, 'smarter_private.fn_guard_member_portrait()'::regprocedure), ('public.user_avatars'::regclass, 'smarter_private.fn_guard_member_portrait_history()'::regprocedure)))
BEGIN;
SET LOCAL lock_timeout = '1s';

CREATE OR REPLACE FUNCTION smarter_private.fn_guard_member_portrait()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $guard$
DECLARE
  member_only constant text := '(^|/)(vip_)?club25_';
BEGIN
  -- Check changed selections only. A subsequent edit to a different slot
  -- must still work after a monthly membership expires.
  IF (NEW.arena_avatar_url IS DISTINCT FROM OLD.arena_avatar_url AND NEW.arena_avatar_url ~* member_only)
     OR (NEW.avatar_url IS DISTINCT FROM OLD.avatar_url AND NEW.avatar_url ~* member_only) THEN
    IF public.sp_avatar_cosmetic_vip_is_active(NEW.is_vip, NEW.vip_tier, NEW.vip_expires_at) IS NOT TRUE THEN
      RAISE EXCEPTION 'An active VIP membership is required for this portrait'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$guard$;

CREATE OR REPLACE FUNCTION smarter_private.fn_guard_member_portrait_history()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $guard$
DECLARE
  member_only constant text := '(^|/)(vip_)?club25_';
BEGIN
  IF (NEW.preset_avatar_id ~* member_only OR NEW.custom_image_url ~* member_only)
     AND (NEW.preset_avatar_id IS DISTINCT FROM OLD.preset_avatar_id
          OR NEW.custom_image_url IS DISTINCT FROM OLD.custom_image_url
          OR NEW.user_id IS DISTINCT FROM OLD.user_id
          OR (NEW.is_active AND NEW.is_active IS DISTINCT FROM OLD.is_active)) THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.profiles AS p
       WHERE p.id = NEW.user_id
         AND public.sp_avatar_cosmetic_vip_is_active(p.is_vip, p.vip_tier, p.vip_expires_at)
    ) THEN
      RAISE EXCEPTION 'An active VIP membership is required for this portrait'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$guard$;

REVOKE ALL ON FUNCTION smarter_private.fn_guard_member_portrait() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.fn_guard_member_portrait_history() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_require_member_portrait
  BEFORE INSERT OR UPDATE OF arena_avatar_url, avatar_url ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION smarter_private.fn_guard_member_portrait();

CREATE OR REPLACE TRIGGER trg_require_member_portrait
  BEFORE INSERT OR UPDATE OF user_id, preset_avatar_id, custom_image_url, is_active ON public.user_avatars
  FOR EACH ROW EXECUTE FUNCTION smarter_private.fn_guard_member_portrait_history();

COMMIT;
