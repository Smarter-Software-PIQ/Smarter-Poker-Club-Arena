-- 20261229231053_an_older_tab_lets_in_a_player_who_accepted_newer_terms.sql
--
-- A phone can bring back a days-old Club Arena tab. Until 2026-12-24 the client asked for its own
-- exact revision, so such a tab shows the Terms to a player who has since accepted newer ones, and
-- this function refused every Accept there ("Terms have changed. Refresh Club Arena before
-- accepting"). On 2026-12-29 a player who had accepted the current Terms at 2:12 PM Central was
-- refused three times at 3:36 PM in a tab from December 24.
--
-- A player who holds newer terms is now let in. Nothing is written: the newer acceptance and its
-- time stay as they are, and the answer names the revision the tab showed. The November 16
-- revision is known again for the same reason. An unknown revision is still refused.
-- @replaces-md5: public.fn_ca_accept_terms_revision(uuid,text)=1eb842dba838efac6b880e848665eb91
-- @live-proof: position('nothing is written' in pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) > 0 AND position('2027-01-02-2235ec105d11709c' in pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) > 0 AND has_function_privilege('service_role', 'public.fn_ca_accept_terms_revision(uuid,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_accept_terms_revision(uuid,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_accept_terms_revision(uuid,text)', 'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) IS DISTINCT FROM '1eb842dba838efac6b880e848665eb91' THEN
    RAISE EXCEPTION 'pre-image drift on fn_ca_accept_terms_revision(uuid,text)';
  END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION public.fn_ca_accept_terms_revision(p_user_id uuid, p_terms_revision text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_accepted CONSTANT text[] := ARRAY[
    '2026-11-16-87a8e57589a09136',
    '2026-12-23-18f2aacce0a36ac0',
    '2026-12-24-8dec828dc0465029',
    '2026-12-25-b78e4875a8dde5a0',
    '2026-12-26-c88157f0fe748ea6',
    '2026-12-27-933ec00bf051248d',
    '2026-12-28-c47fc49f60793053',
    '2026-12-29-ca4c1f3f27a805e6',
    '2026-12-30-32230ede92f20add',
    '2026-12-31-e4384b1d0f6d5a65',
    '2027-01-01-f0c8d82ff7328c13',
    '2027-01-02-2235ec105d11709c'
  ];
  accepted_at timestamptz;
  revision text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'terms_acceptance_service_role_required' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR p_terms_revision IS NULL OR array_position(c_accepted, p_terms_revision) IS NULL THEN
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
  -- The player holds newer terms: the ones this tab shows are covered, and nothing is written.
  IF array_position(c_accepted, revision) > array_position(c_accepted, p_terms_revision)
     AND isfinite(accepted_at) THEN
    RETURN jsonb_build_object('termsRevision', p_terms_revision, 'acceptedAt', accepted_at);
  END IF;
  IF revision IS DISTINCT FROM p_terms_revision OR accepted_at IS NULL OR NOT isfinite(accepted_at) THEN
    UPDATE public.profiles
       SET club_arena_tos_accepted_at = clock_timestamp(),
           club_arena_tos_revision = p_terms_revision
     WHERE id = p_user_id
     RETURNING club_arena_tos_accepted_at, club_arena_tos_revision INTO accepted_at, revision;
  END IF;
  RETURN jsonb_build_object('termsRevision', revision, 'acceptedAt', accepted_at);
END;
$function$;

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) IS DISTINCT FROM '9595ca0b568942f0353e062e6643d009' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_accept_terms_revision';
  END IF;
END $postimage$;

REVOKE ALL ON FUNCTION public.fn_ca_accept_terms_revision(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_accept_terms_revision(uuid,text) TO service_role;

-- @probe-exempt: public.fn_ca_accept_terms_revision writes a real agreement and is tested in isolation.
COMMIT;
