-- PROMO RULES START NOW, AND THE CASHOUT LIMIT IS 100 TIMES (2026-12-26)
--
-- Dan, 2026-12-26 9:31 AM Central: "why would you be waiting until december 28th instead of
-- getting this done now. and increase the cap to 100x not 10x."
--
-- The deposit rules and the 7 day return were installed with a start of December 28, the day
-- their Terms named. Both start when this installs. Nothing already sent goes back early: the
-- 7 days count for promo chips sent from now. A free player's cashouts can total 100 times the
-- promo chips he was given, plus his deposits, until he has deposited 100.
--
-- The Terms that say so are accepted here first. The client that shows them is published by the
-- same merge, and the publisher asks this function before it sends them to anybody.
--
-- @replaces-md5: public.fn_ca_accept_terms_revision(uuid,text)=082d157fba0d58e25a447770db08a904
-- @live-proof: public.fn_ca_promo_rules_follow_chips() AND (SELECT s.promo_only_max_cashout_multiplier = 100 AND s.promo_unplayed_counts_from <= now() FROM public.ca_promo_only_policy s WHERE s.id) AND position('2026-12-28-c47fc49f60793053' in pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $check$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = 'public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)
     <> '082d157fba0d58e25a447770db08a904' THEN
    RAISE EXCEPTION 'terms_preimage_refused';
  END IF;
END
$check$;

CREATE OR REPLACE FUNCTION public.fn_ca_accept_terms_revision(p_user_id uuid, p_terms_revision text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_accepted CONSTANT text[] := ARRAY['2026-12-23-18f2aacce0a36ac0', '2026-12-24-8dec828dc0465029', '2026-12-25-b78e4875a8dde5a0', '2026-12-26-c88157f0fe748ea6', '2026-12-27-933ec00bf051248d', '2026-12-28-c47fc49f60793053'];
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
  IF array_position(c_accepted, revision) > array_position(c_accepted, p_terms_revision) THEN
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
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_accept_terms_revision(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_accept_terms_revision(uuid, text) TO service_role;

ALTER TABLE public.ca_promo_only_policy ALTER COLUMN promo_only_max_cashout_multiplier SET DEFAULT 100;

DO $policy$
DECLARE
  v_rows integer;
BEGIN
  UPDATE public.ca_promo_only_policy s
     SET promo_only_max_cashout_multiplier = 100,
         deposit_keeps_rules_from = LEAST(s.deposit_keeps_rules_from, clock_timestamp()),
         promo_unplayed_counts_from = LEAST(s.promo_unplayed_counts_from, clock_timestamp())
   WHERE s.id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN RAISE EXCEPTION 'promo_policy_row_missing'; END IF;
END
$policy$;

-- @probe-exempt: public.fn_ca_accept_terms_revision it answers only to service_role and writes a player's acceptance; tests/legal-dates-move-with-the-words.law.test.tsx pins the revision and tests/the-promo-limit-is-one-number.law.test.ts plays it
DO $probe$
BEGIN
  IF NOT public.fn_ca_promo_rules_follow_chips() THEN RAISE EXCEPTION 'probe_rules_not_on'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
