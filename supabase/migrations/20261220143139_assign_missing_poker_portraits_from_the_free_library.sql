-- Owner 2026-12-20: a skipped poker portrait gets a free library character.
-- The last three random UUID bits choose it once. The client can reproduce
-- the assignment before hydration, across devices and after a cleared value.
-- Keep the separate social photo, closed profiles and roster art intact.
-- @bounded-backfill: 50 recent default profiles without picker history or signup choice, zero blanks measured Dec 20. No external requests.
-- @probe-exempt: public.handle_new_user is an auth.users trigger. Native PostgreSQL tests exercise a signup on isolated rows.
-- @probe-exempt: public.fn_profiles_default_ninja_avatar is a profiles trigger. Native PostgreSQL tests cover explicit, missing, and legacy values on INSERT and UPDATE.
-- @live-proof: position('free_' in pg_get_functiondef('public.fn_profiles_default_ninja_avatar()'::regprocedure)) > 0 AND position('uuid_send(NEW.id)' in pg_get_functiondef('public.fn_profiles_default_ninja_avatar()'::regprocedure)) > 0 AND position('assign poker portrait' in pg_get_functiondef('public.handle_new_user()'::regprocedure)) > 0 AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE NOT coalesce(is_horse,false) AND coalesce(status,'active') <> 'deleted' AND coalesce(btrim(arena_avatar_url),'') = '')

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '10s';

-- Keep the installed metadata validation and social-photo decision intact.
-- Only the second fallback (poker) defers to the profile guard.
DO $signup$
DECLARE
  body text := pg_get_functiondef('public.handle_new_user()'::regprocedure);
  original constant text := $old$THEN BTRIM(COALESCE(NEW.raw_user_meta_data->>'arena_avatar_url', ''))
            ELSE '/avatars/table/free_ninja@2x.webp'$old$;
BEGIN
  IF array_length(string_to_array(body, original), 1) IS DISTINCT FROM 2
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass
          AND tgfoid = 'public.fn_profiles_default_ninja_avatar()'::regprocedure AND tgenabled = 'O') THEN
    RAISE EXCEPTION 'POKER_PORTRAIT_SIGNUP_PREIMAGE_CHANGED';
  END IF;
  EXECUTE replace(body, original, $new$THEN BTRIM(COALESCE(NEW.raw_user_meta_data->>'arena_avatar_url', ''))
            ELSE NULL /* assign poker portrait in the profile guard */$new$);
END $signup$;

-- Preserve the existing SVG, unsafe URL, social and account-state guards.
DO $guard$
DECLARE
  body text := pg_get_functiondef('public.fn_profiles_default_ninja_avatar()'::regprocedure);
  prefix constant text := '  IF NEW.arena_avatar_url IS NULL';
BEGIN
  IF position(prefix in body) = 0 OR position('NEW.arena_avatar_url := c_ninja;' in body) = 0
     OR position('uuid_send(NEW.id)' in body) > 0 THEN
    RAISE EXCEPTION 'POKER_PORTRAIT_GUARD_PREIMAGE_CHANGED';
  END IF;
  body := replace(body, prefix, prefix || $placeholder$
     OR btrim(NEW.arena_avatar_url) ~* '^([[:alnum:]?]{1,3}|null|undefined)$'$placeholder$);
  EXECUTE replace(body, 'NEW.arena_avatar_url := c_ninja;', $assign$NEW.arena_avatar_url :=
      '/avatars/table/free_' ||
      (ARRAY['ninja','fox','knight','cowboy','lion','pirate','wizard','samurai'])
        [1 + (get_byte(uuid_send(NEW.id), 15) % 8)] || '@2x.webp';$assign$);
END $guard$;

-- The guard fills the value before storage. An older Ninja can be a real
-- selection. Limit former automatic Ninjas to signups since the default
-- shipped with neither a recorded picker choice nor an avatar in metadata.
UPDATE public.profiles p
   SET arena_avatar_url = NULL
 WHERE NOT coalesce(p.is_horse,false) AND coalesce(p.status,'active') <> 'deleted'
   AND (coalesce(btrim(p.arena_avatar_url),'') = ''
     OR btrim(p.arena_avatar_url) ~* '^([[:alnum:]?]{1,3}|null|undefined)$'
     OR p.arena_avatar_url ~* '(dicebear|ui-avatars\.com|^data:image/svg\+xml.*letter-spacing=)'
     OR (p.arena_avatar_url = '/avatars/table/free_ninja@2x.webp'
         AND p.created_at >= timestamptz '2026-12-13 00:00:00Z'
         AND NOT EXISTS (SELECT 1 FROM public.user_avatars a WHERE a.user_id = p.id)
         AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p.id
                       AND coalesce(btrim(u.raw_user_meta_data->>'arena_avatar_url'),'') = '')));

DO $verify$
BEGIN
  IF EXISTS (SELECT 1 FROM public.profiles WHERE NOT coalesce(is_horse,false)
    AND coalesce(status,'active') <> 'deleted' AND coalesce(btrim(arena_avatar_url),'') = '') THEN
    RAISE EXCEPTION 'POKER_PORTRAIT_MISSING';
  END IF;
END $verify$;

COMMIT;
