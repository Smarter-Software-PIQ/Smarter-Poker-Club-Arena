-- On 2026-12-24 the Club Arena client and the World Hub accept-tos route were
-- published with terms revision 2026-12-24-8dec828dc0465029, but this function was
-- left on 2026-12-23 / 2026-11-16, so every Accept was refused with
-- "Terms have changed. Refresh Club Arena before accepting" and players could not
-- get in. It now accepts the same two revisions the route lets through.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_accept_terms_revision(p_user_id uuid, p_terms_revision text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  c_current CONSTANT text := '2026-12-24-8dec828dc0465029';
  c_previous CONSTANT text := '2026-12-23-18f2aacce0a36ac0';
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