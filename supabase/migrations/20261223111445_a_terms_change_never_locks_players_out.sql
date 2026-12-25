-- 20261223111445_a_terms_change_never_locks_players_out.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- On 2026-12-23 migration 20261223083904 moved the terms revision this function
-- accepts about forty minutes before the client that sends it was published
-- (10:58:28Z). It accepts exactly one revision, so between the two every press of
-- Accept was refused with "Terms have changed. Refresh Club Arena before accepting"
-- and refreshing could not help. Installing the client first would fail the same way.
--
-- It now accepts the current revision and the one before it, the same two the World
-- Hub route already lets through, and records exactly the one the player was shown.
-- The new client then asks that player for the new terms as usual. An older
-- acceptance never replaces a newer one: a stale tab is still told to refresh.
-- @live-proof: position('2026-12-23-18f2aacce0a36ac0' in pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) > 0 AND position('2026-11-16-87a8e57589a09136' in pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) > 0 AND has_function_privilege('service_role', 'public.fn_ca_accept_terms_revision(uuid,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_accept_terms_revision(uuid,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_accept_terms_revision(uuid,text)', 'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_accept_terms_revision(p_user_id uuid, p_terms_revision text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  c_current CONSTANT text := '2026-12-23-18f2aacce0a36ac0';
  c_previous CONSTANT text := '2026-11-16-87a8e57589a09136';
  accepted_at timestamptz;
  revision text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'terms_acceptance_service_role_required' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR p_terms_revision IS NULL OR p_terms_revision NOT IN (c_current, c_previous) THEN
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
  IF p_terms_revision <> c_current AND revision = c_current THEN
    RAISE EXCEPTION 'current_terms_revision_required' USING ERRCODE = '22023';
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

-- @probe-for: public.fn_ca_accept_terms_revision
DO $probe$
DECLARE
  v_uid uuid;
  v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SELECT p.id INTO v_uid FROM public.profiles p
   WHERE p.club_arena_tos_revision IS DISTINCT FROM '2026-12-23-18f2aacce0a36ac0' LIMIT 1;
  IF v_uid IS NOT NULL THEN
    v_res := public.fn_ca_accept_terms_revision(v_uid, '2026-11-16-87a8e57589a09136');
    IF v_res->>'termsRevision' IS DISTINCT FROM '2026-11-16-87a8e57589a09136' THEN
      RAISE EXCEPTION 'fn_ca_accept_terms_revision probe mismatch: %', v_res;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
