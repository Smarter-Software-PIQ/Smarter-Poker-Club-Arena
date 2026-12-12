-- 20261212181834_default_ninja_avatar_on_profile_birth_and_backfill.sql
--
-- Owner direction (2026-12-12):
--   1. New players must receive the default Shadow Ninja avatar
--      ('/avatars/table/free_ninja@2x.webp') at profile birth if they do not
--      choose one, rather than NULL/empty strings that fall back to letters.
--   2. Every existing active human profile currently missing an arena or
--      profile avatar (or holding a legacy letter-monogram SVG / identicon)
--      is backfilled to Shadow Ninja without overwriting any existing photo
--      or chosen avatar.
--
-- Companion daily-maintenance window migration 20261212181941 adds the column
-- DEFAULTs and BEFORE INSERT/UPDATE guard trigger directly on public.profiles.
--
-- @bounded-backfill: 591 active non-horse non-deleted rows in public.profiles missing arena_avatar_url or avatar_url (<1s)
-- @probe-exempt: public.handle_new_user trigger function on auth.users cannot be invoked directly; verified by plpgsql_check and isolated PG17 proof
-- @live-proof: md5(pg_get_functiondef('public.handle_new_user()'::regprocedure)) = 'c43e063b40639372ae3e87396ebb4b14' AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE COALESCE(is_horse, false) = false AND COALESCE(status, 'active') <> 'deleted' AND (arena_avatar_url IS NULL OR BTRIM(arena_avatar_url) = '' OR avatar_url IS NULL OR BTRIM(avatar_url) = ''))

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $patch$
DECLARE
  body text;
  n text;
BEGIN
  body := pg_get_functiondef('public.handle_new_user()'::regprocedure);
  IF md5(body) <> 'c323fccaba3de7046bf7a2ddcd20b7b4' THEN
    RAISE EXCEPTION 'handle_new_user preimage differs: %', md5(body);
  END IF;

  n := replace(
    body,
    $o$    INSERT INTO public.profiles (
        id, full_name, first_name, last_name, email, username, avatar_url,
        player_number, streak_count, diamonds, diamond_balance, diamond_multiplier, skill_tier,
        access_tier, is_vip, vip_tier, vip_expires_at,
        city, state, country,
        created_at, updated_at, last_login, last_active, is_online
    ) VALUES (
        NEW.id, resolved_full_name, v_first_name, v_last_name,
        COALESCE(NEW.email, ''), generated_username,
        COALESCE(NEW.raw_user_meta_data->>'avatar_url',
                 NEW.raw_user_meta_data->>'picture', ''),$o$,
    $n$    INSERT INTO public.profiles (
        id, full_name, first_name, last_name, email, username, avatar_url, arena_avatar_url,
        player_number, streak_count, diamonds, diamond_balance, diamond_multiplier, skill_tier,
        access_tier, is_vip, vip_tier, vip_expires_at,
        city, state, country,
        created_at, updated_at, last_login, last_active, is_online
    ) VALUES (
        NEW.id, resolved_full_name, v_first_name, v_last_name,
        COALESCE(NEW.email, ''), generated_username,
        CASE
            WHEN NULLIF(BTRIM(COALESCE(NEW.raw_user_meta_data->>'avatar_url', NEW.raw_user_meta_data->>'picture', '')), '') IS NOT NULL
                 AND NOT public.fn_is_unsafe_url(BTRIM(COALESCE(NEW.raw_user_meta_data->>'avatar_url', NEW.raw_user_meta_data->>'picture', '')))
                 AND BTRIM(COALESCE(NEW.raw_user_meta_data->>'avatar_url', NEW.raw_user_meta_data->>'picture', '')) !~ E'[\\s''"()<>\\\\]'
                 AND (
                     BTRIM(COALESCE(NEW.raw_user_meta_data->>'avatar_url', NEW.raw_user_meta_data->>'picture', '')) ~* '^https://'
                     OR (
                         BTRIM(COALESCE(NEW.raw_user_meta_data->>'avatar_url', NEW.raw_user_meta_data->>'picture', '')) ~* '^/avatars/(free|vip|table)/[A-Za-z0-9._@-]+\.(webp|png|jpg|jpeg)$'
                         AND POSITION('..' IN BTRIM(COALESCE(NEW.raw_user_meta_data->>'avatar_url', NEW.raw_user_meta_data->>'picture', ''))) = 0
                     )
                 )
            THEN BTRIM(COALESCE(NEW.raw_user_meta_data->>'avatar_url', NEW.raw_user_meta_data->>'picture', ''))
            ELSE '/avatars/table/free_ninja@2x.webp'
        END,
        CASE
            WHEN NULLIF(BTRIM(COALESCE(NEW.raw_user_meta_data->>'arena_avatar_url', '')), '') IS NOT NULL
                 AND NOT public.fn_is_unsafe_url(BTRIM(COALESCE(NEW.raw_user_meta_data->>'arena_avatar_url', '')))
                 AND BTRIM(COALESCE(NEW.raw_user_meta_data->>'arena_avatar_url', '')) !~ E'[\\s''"()<>\\\\]'
                 AND BTRIM(COALESCE(NEW.raw_user_meta_data->>'arena_avatar_url', '')) ~* '^/avatars/(free|vip|table)/[A-Za-z0-9._@-]+\.(webp|png|jpg|jpeg)$'
                 AND POSITION('..' IN BTRIM(COALESCE(NEW.raw_user_meta_data->>'arena_avatar_url', ''))) = 0
            THEN BTRIM(COALESCE(NEW.raw_user_meta_data->>'arena_avatar_url', ''))
            ELSE '/avatars/table/free_ninja@2x.webp'
        END,$n$
  );
  IF n = body THEN
    RAISE EXCEPTION 'handle_new_user INSERT hunk missing';
  END IF;
  body := n;

  n := replace(
    body,
    $o$        avatar_url    = CASE WHEN COALESCE(profiles.avatar_url, '') = '' THEN EXCLUDED.avatar_url ELSE profiles.avatar_url END,$o$,
    $n$        avatar_url       = CASE WHEN COALESCE(BTRIM(profiles.avatar_url), '') = '' THEN EXCLUDED.avatar_url ELSE profiles.avatar_url END,
        arena_avatar_url = CASE WHEN COALESCE(BTRIM(profiles.arena_avatar_url), '') = '' THEN EXCLUDED.arena_avatar_url ELSE profiles.arena_avatar_url END,$n$
  );
  IF n = body THEN
    RAISE EXCEPTION 'handle_new_user ON CONFLICT hunk missing';
  END IF;

  EXECUTE n;
END $patch$;

DO $post_images$
BEGIN
  IF md5(pg_get_functiondef('public.handle_new_user()'::regprocedure)) IS DISTINCT FROM 'c43e063b40639372ae3e87396ebb4b14' THEN
    RAISE EXCEPTION 'Post-image differs for public.handle_new_user()';
  END IF;
END $post_images$;

-- Backfill every active human profile whose poker or profile avatar is unset,
-- blank, a legacy letter-monogram SVG, or an identicon URL, without modifying
-- horses, deleted accounts, uploaded photos, Google photos, or chosen avatars.
UPDATE public.profiles
   SET arena_avatar_url = CASE
         WHEN arena_avatar_url IS NULL
              OR BTRIM(arena_avatar_url) = ''
              OR arena_avatar_url ~* '^data:image/svg\+xml.*(letter-spacing=|>[[:space:]]*[A-Za-z0-9?]{0,3}[[:space:]]*</text>)'
              OR arena_avatar_url ~* '(dicebear|ui-avatars\.com)'
         THEN '/avatars/table/free_ninja@2x.webp'
         ELSE arena_avatar_url
       END,
       avatar_url = CASE
         WHEN avatar_url IS NULL
              OR BTRIM(avatar_url) = ''
              OR avatar_url ~* '^data:image/svg\+xml.*(letter-spacing=|>[[:space:]]*[A-Za-z0-9?]{0,3}[[:space:]]*</text>)'
              OR avatar_url ~* '(dicebear|ui-avatars\.com)'
         THEN '/avatars/table/free_ninja@2x.webp'
         ELSE avatar_url
       END
 WHERE COALESCE(is_horse, false) = false
   AND COALESCE(status, 'active') <> 'deleted'
   AND (
     arena_avatar_url IS NULL
     OR BTRIM(arena_avatar_url) = ''
     OR arena_avatar_url ~* '^data:image/svg\+xml.*(letter-spacing=|>[[:space:]]*[A-Za-z0-9?]{0,3}[[:space:]]*</text>)'
     OR arena_avatar_url ~* '(dicebear|ui-avatars\.com)'
     OR avatar_url IS NULL
     OR BTRIM(avatar_url) = ''
     OR avatar_url ~* '^data:image/svg\+xml.*(letter-spacing=|>[[:space:]]*[A-Za-z0-9?]{0,3}[[:space:]]*</text>)'
     OR avatar_url ~* '(dicebear|ui-avatars\.com)'
   );

COMMIT;
