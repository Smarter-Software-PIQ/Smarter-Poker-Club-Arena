-- 20270101163402_a_club_is_given_a_real_name_by_its_owner.sql
--
-- A CLUB IS GIVEN A REAL NAME BY ITS OWNER (owner order, January 1, 2027).
--
-- The Create A Club screen filled in "Poker Club" and eight characters of a request
-- id when the name was left blank, and players met that name in search. The screen
-- now asks for a name. This is the same rule at the server, for an app version
-- already on a phone and for a direct call.
--
-- WHAT CHANGES
--   smarter_private.club_name_is_generated   the one definition of that pattern.
--   fn_create_club_atomic_membership_impl    refuses it, after the replay of a request
--     already committed, so a lost answer still returns the club it made. Every club is
--     created here: fn_create_club_atomic is the only caller, and no browser role may
--     insert into clubs.
--   fn_club_name_available                   answers false for it. An older screen then
--     keeps Create Club unavailable, beside its own line that the name can be changed
--     under Customize Club. Should it call the door anyway, the word "unique" in the
--     refusal is what makes that version say "Please choose a different name" and not
--     "Please Try Again".
--
-- A blank name was already refused (3 to 30 characters). No club is renamed, no row is
-- read or written here, and no chip moves.
--
-- @replaces-md5: public.fn_create_club_atomic_membership_impl(uuid,text,text,text,boolean,boolean,text)=e74c198c717cecbbe79247a2d01fbeae
-- @replaces-md5: public.fn_club_name_available(text)=e85253c90787194bfdf960d194c52e34
-- @live-proof: smarter_private.club_name_is_generated('Poker Club 344050e9') AND NOT smarter_private.club_name_is_generated('Friday Night Poker Club')
-- @live-proof: NOT public.fn_club_name_available('Poker Club 00000000')
-- @live-proof: has_function_privilege('anon', 'public.fn_club_name_available(text)', 'EXECUTE') AND has_function_privilege('authenticated', 'public.fn_club_name_available(text)', 'EXECUTE')
-- @live-proof: position('club_name_is_generated' in pg_get_functiondef('public.fn_create_club_atomic_membership_impl(uuid,text,text,text,boolean,boolean,text)'::regprocedure)) > 0
-- @live-proof: NOT has_function_privilege('authenticated', 'public.fn_create_club_atomic_membership_impl(uuid,text,text,text,boolean,boolean,text)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE FUNCTION smarter_private.club_name_is_generated(p_name text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT COALESCE(p_name, '') ~* '^\s*poker\s+club\s+[0-9a-f]{8}\s*$'
$function$;
REVOKE ALL ON FUNCTION smarter_private.club_name_is_generated(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_club_name_available(p_name text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT length(btrim(COALESCE(p_name, ''))) BETWEEN 3 AND 30
     AND NOT smarter_private.club_name_is_generated(p_name)
     AND NOT EXISTS (
       SELECT 1 FROM public.clubs WHERE lower(name) = lower(btrim(p_name))
     );
$function$;
-- The rights production has today, stated: a public name check.
REVOKE ALL ON FUNCTION public.fn_club_name_available(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_name_available(text) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_create_club_atomic_membership_impl(p_request_id uuid, p_name text, p_description text DEFAULT NULL::text, p_color_theme text DEFAULT 'royal-blue'::text, p_is_public boolean DEFAULT true, p_requires_approval boolean DEFAULT false, p_logo_url text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_name text := btrim(COALESCE(p_name, ''));
  v_description text := NULLIF(btrim(COALESCE(p_description, '')), '');
  v_existing uuid;
  v_club public.clubs%ROWTYPE;
  v_code integer;
  v_slug_root text;
  v_memberships integer;
  v_attempt integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'A creation request ID is required' USING ERRCODE = '22023';
  END IF;

  PERFORM public.fn_club_membership_lock(v_uid);
  SELECT club_id INTO v_existing
    FROM public.club_creation_requests
   WHERE user_id = v_uid AND request_id = p_request_id;
  IF FOUND THEN
    SELECT * INTO v_club FROM public.clubs WHERE id = v_existing;
    RETURN to_jsonb(v_club);
  END IF;

  IF NOT public.fn_club_creation_open(v_uid) THEN
    RAISE EXCEPTION 'Club creation is temporarily unavailable.' USING ERRCODE = 'P0001';
  END IF;
  IF length(v_name) < 3 OR length(v_name) > 30 THEN
    RAISE EXCEPTION 'Club name must be between 3 and 30 characters' USING ERRCODE = '22023';
  END IF;
  IF smarter_private.club_name_is_generated(v_name) THEN
    RAISE EXCEPTION 'Give Your Club Its Own Unique Name. A Generated Name Is Not Accepted.' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(77432);

  IF EXISTS (SELECT 1 FROM public.clubs WHERE lower(name) = lower(v_name)) THEN
    RAISE EXCEPTION 'A club with this name already exists' USING ERRCODE = '23505';
  END IF;

  v_memberships := public.fn_club_membership_count(v_uid);
  IF v_memberships >= public.fn_club_membership_cap() THEN
    RAISE EXCEPTION 'You can only be a member of up to % clubs. Leave a club to create a new one.',
      public.fn_club_membership_cap()
      USING ERRCODE = '23514';
  END IF;

  v_slug_root := trim(both '-' FROM regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'));
  IF v_slug_root = '' THEN v_slug_root := 'club'; END IF;

  LOOP
    v_attempt := v_attempt + 1;
    IF v_attempt > 25 THEN
      RAISE EXCEPTION 'Could not allocate a unique club code. Please try again.';
    END IF;
    v_code := 10000 + floor(random() * 90000)::integer;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.clubs WHERE club_id = v_code);
  END LOOP;

  INSERT INTO public.clubs (
    club_id, name, slug, description, color_theme, is_public,
    requires_approval, owner_id, level, logo_url, avatar_url
  ) VALUES (
    v_code, v_name, left(v_slug_root, 42) || '-' || v_code::text,
    v_description, COALESCE(NULLIF(btrim(p_color_theme), ''), 'royal-blue'),
    COALESCE(p_is_public, true), COALESCE(p_requires_approval, false),
    v_uid, 1, NULLIF(p_logo_url, ''), NULLIF(p_logo_url, '')
  ) RETURNING * INTO v_club;

  INSERT INTO public.club_members (club_id, user_id, role, status, chip_balance)
  VALUES (v_club.id, v_uid, 'owner', 'active', 0);

  INSERT INTO public.club_creation_requests (user_id, request_id, club_id)
  VALUES (v_uid, p_request_id, v_club.id);

  RETURN to_jsonb(v_club);
END;
$function$;
-- The rights production has today, stated: no browser role calls it directly.
REVOKE ALL ON FUNCTION public.fn_create_club_atomic_membership_impl(uuid, text, text, text, boolean, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_create_club_atomic_membership_impl(uuid, text, text, text, boolean, boolean, text) TO service_role;

-- @probe-for: public.fn_create_club_atomic_membership_impl
DO $probe$
DECLARE
  v_sub text := gen_random_uuid()::text;
  v_name text;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_sub, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_sub, true);
  FOREACH v_name IN ARRAY ARRAY['Poker Club 00000000', ''] LOOP
    BEGIN
      PERFORM public.fn_create_club_atomic_membership_impl(gen_random_uuid(), v_name);
      RAISE EXCEPTION 'a club was created with the name "%"', v_name;
    EXCEPTION WHEN invalid_parameter_value THEN
      IF SQLERRM IS DISTINCT FROM CASE v_name WHEN ''
           THEN 'Club name must be between 3 and 30 characters'
           ELSE 'Give Your Club Its Own Unique Name. A Generated Name Is Not Accepted.' END THEN
        RAISE;
      END IF;
    END;
  END LOOP;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  -- Creation switched off for everybody is the installed rule answering first.
  IF SQLERRM NOT IN ('probe-unwind', 'Club creation is temporarily unavailable.') THEN RAISE; END IF;
END $probe$;

COMMIT;
