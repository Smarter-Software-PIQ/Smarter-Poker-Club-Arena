-- 20261223083904_club_share_figures_and_terms_revision_dec23.sql
--
-- 1. Remove forward-facing "Includes Horses", "Display Total", and "(+X Configured)"
--    jargon from public.fn_club_share_figures(uuid), and omit duplicate
--    club_active_display_line when Kings Club active_source uses the union floor
--    or active_addition is zero.
-- 2. Advance public.fn_ca_accept_terms_revision(uuid, text) to the December 23,
--    2026 Terms of Service revision (2026-12-23-18f2aacce0a36ac0) after removing
--    the forward-facing AI Opponents section.
-- @live-proof: position('Includes Horses' in pg_get_functiondef('public.fn_club_share_figures(uuid)'::regprocedure)) = 0 AND position('Configured)' in pg_get_functiondef('public.fn_club_share_figures(uuid)'::regprocedure)) = 0 AND position('Display Total' in pg_get_functiondef('public.fn_club_share_figures(uuid)'::regprocedure)) = 0 AND position('2026-12-23-18f2aacce0a36ac0' in pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) > 0 AND has_function_privilege('service_role', 'public.fn_club_share_figures(uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_club_share_figures(uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_club_share_figures(uuid)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_ca_accept_terms_revision(uuid,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_accept_terms_revision(uuid,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_accept_terms_revision(uuid,text)', 'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_club_share_figures(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_club record;
  v_is_union boolean;
  v_union_id uuid;
  v_union_name text;
  v_scope text;
  v_members integer;
  v_playing integer;
  v_members_line text;
  v_activity_line text;
  v_club_active_display_line text;
  v_display jsonb;
BEGIN
  SELECT c.id, c.club_id, c.name, c.asset, c.union_id
    INTO v_club
    FROM public.clubs c
   WHERE c.id = p_club_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_is_union := EXISTS (SELECT 1 FROM public.unions u WHERE u.id = p_club_id);

  IF v_is_union THEN
    BEGIN
      SELECT m.member_count::integer INTO v_members
        FROM public.fn_batch_union_realtime_member_counts(ARRAY[p_club_id]) m
       WHERE m.union_id = p_club_id;
    EXCEPTION WHEN OTHERS THEN
      v_members := NULL;
    END;
  ELSIF COALESCE(v_club.asset, '') <> 'diamonds' THEN
    BEGIN
      SELECT m.member_count::integer INTO v_members
        FROM public.fn_batch_club_realtime_member_counts(ARRAY[p_club_id]) m
       WHERE m.club_id = p_club_id;
    EXCEPTION WHEN OTHERS THEN
      v_members := NULL;
    END;
  END IF;

  IF v_is_union THEN
    v_union_id := p_club_id;
  ELSE
    SELECT uc.union_id INTO v_union_id
      FROM public.union_clubs uc
     WHERE uc.club_id = p_club_id
     LIMIT 1;
    v_union_id := COALESCE(v_union_id, v_club.union_id);
  END IF;

  IF v_union_id IS NOT NULL AND COALESCE(v_club.asset, '') <> 'diamonds' THEN
    v_scope := 'union';
    SELECT NULLIF(btrim(u.name), '') INTO v_union_name
      FROM public.unions u
     WHERE u.id = v_union_id;
    BEGIN
      SELECT a.active_count::integer INTO v_playing
        FROM public.fn_batch_union_floor_players(ARRAY[v_union_id]) a
       WHERE a.union_id = v_union_id;
    EXCEPTION WHEN OTHERS THEN
      v_playing := NULL;
    END;
  ELSE
    v_scope := 'club';
    BEGIN
      IF COALESCE(v_club.asset, '') = 'diamonds' THEN
        v_playing := public.fn_diamond_arena_players_playing(p_club_id);
      ELSE
        SELECT a.active_count::integer INTO v_playing
          FROM public.fn_batch_club_realtime_active_counts(ARRAY[p_club_id]) a
         WHERE a.club_id = p_club_id;
        IF v_members > 0 THEN
          v_playing := LEAST(v_playing, v_members);
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_playing := NULL;
    END;
  END IF;

  IF v_members IS NOT NULL THEN
    v_members_line := to_char(v_members, 'FM999,999,999,990')
      || CASE WHEN v_members = 1 THEN ' Member' ELSE ' Members' END
      || CASE WHEN v_is_union THEN ' Across ' || COALESCE(v_union_name, v_club.name)
              ELSE ' In ' || v_club.name END;
  END IF;

  IF v_playing IS NOT NULL THEN
    v_activity_line := to_char(v_playing, 'FM999,999,999,990')
      || CASE WHEN v_playing = 1 THEN ' Player' ELSE ' Players' END
      || CASE WHEN v_scope = 'union'
              THEN ' Across ' || COALESCE(v_union_name, 'The Union') || ' Now'
              ELSE ' In ' || v_club.name || ' Now' END;
  END IF;

  IF v_club.club_id = 25450 THEN
    v_display := public.fn_kings_club_display_totals();
    IF v_display->>'member_total' IS NOT NULL THEN
      v_members_line := to_char((v_display->>'member_total')::bigint, 'FM999,999,999,990')
        || CASE WHEN (v_display->>'member_total')::bigint = 1 THEN ' Member In ' ELSE ' Members In ' END
        || v_club.name;
    END IF;
    IF v_display->>'active_total' IS NOT NULL
       AND COALESCE(v_display->>'active_source', 'club') <> 'union'
       AND COALESCE((v_display->>'active_addition')::bigint, 0) > 0 THEN
      v_club_active_display_line := to_char((v_display->>'active_total')::bigint, 'FM999,999,999,990')
        || ' Active In ' || v_club.name;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'members', v_members,
    'players_playing', v_playing,
    'activity_scope', v_scope,
    'activity_scope_name', CASE WHEN v_scope = 'union' THEN v_union_name ELSE v_club.name END,
    'members_line', v_members_line,
    'activity_line', v_activity_line,
    'club_active_display_line', v_club_active_display_line
  );
END
$fn$;

REVOKE ALL ON FUNCTION public.fn_club_share_figures(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_club_share_figures(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_accept_terms_revision(p_user_id uuid, p_terms_revision text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  accepted_at timestamptz;
  revision text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'terms_acceptance_service_role_required' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR p_terms_revision IS DISTINCT FROM '2026-12-23-18f2aacce0a36ac0' THEN
    RAISE EXCEPTION 'current_terms_revision_required' USING ERRCODE = '22023';
  END IF;
  SELECT p.club_arena_tos_accepted_at, p.club_arena_tos_revision
    INTO accepted_at, revision
    FROM public.profiles p
   WHERE p.id = p_user_id
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'terms_acceptance_profile_missing' USING ERRCODE = 'P0002';
  END IF;
  IF revision IS DISTINCT FROM p_terms_revision OR accepted_at IS NULL OR NOT isfinite(accepted_at) THEN
    UPDATE public.profiles
       SET club_arena_tos_accepted_at = clock_timestamp(),
           club_arena_tos_revision = p_terms_revision
     WHERE id = p_user_id
     RETURNING club_arena_tos_accepted_at, club_arena_tos_revision INTO accepted_at, revision;
  END IF;
  RETURN jsonb_build_object('termsRevision', revision, 'acceptedAt', accepted_at);
END
$fn$;

REVOKE ALL ON FUNCTION public.fn_ca_accept_terms_revision(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_accept_terms_revision(uuid, text) TO service_role;

-- @probe-for: public.fn_club_share_figures
DO $probe$
DECLARE
  v_club uuid;
  v_res jsonb;
BEGIN
  SELECT c.id INTO v_club
    FROM public.clubs c
   ORDER BY (c.club_id = 25450) DESC NULLS LAST, c.id
   LIMIT 1;
  IF v_club IS NOT NULL THEN
    v_res := public.fn_club_share_figures(v_club);
    IF COALESCE(v_res->>'activity_line', '') LIKE '%Includes Horses%'
       OR COALESCE(v_res->>'members_line', '') LIKE '%Configured)%'
       OR COALESCE(v_res->>'club_active_display_line', '') LIKE '%Configured)%' THEN
      RAISE EXCEPTION 'fn_club_share_figures probe leaked forbidden copy: %', v_res;
    END IF;
  ELSE
    PERFORM public.fn_club_share_figures('00000000-0000-0000-0000-000000000000'::uuid);
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_accept_terms_revision
DO $probe$
DECLARE
  v_uid uuid;
  v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SELECT p.id INTO v_uid FROM public.profiles p LIMIT 1;
  IF v_uid IS NOT NULL THEN
    v_res := public.fn_ca_accept_terms_revision(v_uid, '2026-12-23-18f2aacce0a36ac0');
    IF v_res->>'termsRevision' IS DISTINCT FROM '2026-12-23-18f2aacce0a36ac0' THEN
      RAISE EXCEPTION 'fn_ca_accept_terms_revision probe mismatch: %', v_res;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
