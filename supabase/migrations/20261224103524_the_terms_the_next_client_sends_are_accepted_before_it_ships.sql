-- 20261224103524_the_terms_the_next_client_sends_are_accepted_before_it_ships.sql
--
-- THE TERMS THE NEXT CLIENT SENDS ARE ACCEPTED BEFORE IT SHIPS (2026-12-24).
--
-- #14220 changed the Terms of Service at 10:15 UTC, so the client now sends
-- 2026-12-24-8dec828dc0465029. The database still accepted only 2026-12-23-18f2aacce0a36ac0
-- and the one before it. No player was refused: the law
-- a-terms-change-never-locks-players-out failed and stopped the client from
-- being published. It also stopped every other client change.
--
-- It now accepts the new revision and the one the published client sends, by the
-- rules 20261223111445 set: it records exactly the one the player was shown, and
-- an older acceptance never replaces a newer one.
--
-- WORLD HUB FIRST. /api/club-arena/accept-tos kept its own list of revisions and
-- refuses the new one until its companion change is live. This file must not
-- reach main before that: the next client publishes minutes after main is green.
--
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

DO $postimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_accept_terms_revision(uuid,text)', '4344d4b2bbec7c64f419faa8b37afeda')
  ) AS installed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'terms_revision_post_image_mismatch: % is %',
        r.signature, md5(pg_get_functiondef(r.signature::regprocedure)) USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $postimage$;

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
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
