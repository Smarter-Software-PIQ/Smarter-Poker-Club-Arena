-- 20261224141724_terms_revision_dec24_is_accepted.sql
-- Recorded on main after a direct outage install at 08:17 CST on 2026-12-24. Production already holds this version, so
-- the installer answers ALREADY-APPLIED. The SQL between BEGIN and the probe is byte for byte what was installed
-- (md5 00b98e80a6faf9a93b766f3f40717247); the envelope, proof and probe were not part of that install.
-- @live-proof: position('2026-12-24-8dec828dc0465029' in pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) > 0 AND position('2026-12-23-18f2aacce0a36ac0' in pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) > 0 AND has_function_privilege('service_role', 'public.fn_ca_accept_terms_revision(uuid,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_accept_terms_revision(uuid,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_accept_terms_revision(uuid,text)', 'EXECUTE')
BEGIN;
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

-- @probe-for: public.fn_ca_accept_terms_revision
DO $probe$
DECLARE
  v_uid uuid;
  v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SELECT p.id INTO v_uid FROM public.profiles p
   WHERE p.club_arena_tos_revision IS DISTINCT FROM '2026-12-24-8dec828dc0465029' LIMIT 1;
  IF v_uid IS NOT NULL THEN
    v_res := public.fn_ca_accept_terms_revision(v_uid, '2026-12-23-18f2aacce0a36ac0');
    IF v_res->>'termsRevision' IS DISTINCT FROM '2026-12-23-18f2aacce0a36ac0' THEN
      RAISE EXCEPTION 'fn_ca_accept_terms_revision probe mismatch: %', v_res;
    END IF;
    v_res := public.fn_ca_accept_terms_revision(v_uid, '2026-12-24-8dec828dc0465029');
    IF v_res->>'termsRevision' IS DISTINCT FROM '2026-12-24-8dec828dc0465029' THEN
      RAISE EXCEPTION 'fn_ca_accept_terms_revision probe mismatch: %', v_res;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
