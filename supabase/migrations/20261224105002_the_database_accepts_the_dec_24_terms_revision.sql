-- SUPERSEDED BY 20261224141724
-- The same function was installed directly at 08:17 CST on 2026-12-24, so this file must never run.
-- 20261224105002_the_database_accepts_the_dec_24_terms_revision.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- On 2026-12-24 at 4:15 AM Central commit 293811befff changed the Terms words and
-- with them TERMS_REVISION to 2026-12-24-8dec828dc0465029. The published client
-- sends that revision, and this function still accepted only the Dec 23 and Nov 16
-- ones, so every press of Accept was refused with 22023: the same lock-out at the
-- gate as 2026-12-23 (migration 20261223111445), one revision later.
--
-- It now accepts the Dec 24 revision and the one before it (Dec 23), and records
-- exactly the one the player was shown. Nothing else in the body changes. A player
-- who holds the Nov 16 or Dec 23 revision is asked for the Dec 24 terms and can
-- accept: the current revision always passes. An older acceptance never replaces a
-- newer one: a stale tab is still told to refresh.
-- @replaces-md5: public.fn_ca_accept_terms_revision(uuid,text)=9dcf44c97c893e4c606f3b5292a546d1
-- @live-proof: position('2026-12-24-8dec828dc0465029' in pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) > 0 AND position('2026-12-23-18f2aacce0a36ac0' in pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) > 0 AND has_function_privilege('service_role', 'public.fn_ca_accept_terms_revision(uuid,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_accept_terms_revision(uuid,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_accept_terms_revision(uuid,text)', 'EXECUTE')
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
