-- 20261211234043_a_club_owner_can_require_two_factor_for_the_club_s_staff.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A CLUB OWNER CAN SEE HOW MANY OF THE CLUB'S STAFF HAVE TWO-FACTOR, AND
-- REQUIRE IT FOR THE CLUB'S STAFF ONCE EVERY ONE OF THEM HAS IT
-- (2026-12-11, security wave 2: staff two-factor enrolment and the club rule)
--
-- THE GAP. 20261211030036 put fn_ca_require_second_factor() on the staff
-- doors that move chips, change roles and set rake terms, governed by one
-- global row per role in public.staff_second_factor_policy, all OFF for club
-- staff because turning a row ON refuses every owner, co-owner and admin on
-- the platform who has no authenticator yet. An owner whose own staff ARE all
-- enrolled had no way to turn the protection on for their club, and no way to
-- see whether it was safe to.
--
-- THE FIX.
--   1. public.club_staff_second_factor_rule: one row per club that has ever
--      set the rule (club_id, enforce, changed_by, changed_at). No foreign key
--      to clubs on purpose: a new foreign key takes SHARE ROW EXCLUSIVE on
--      that hot table (CLAUDE.md section 2 rule 10); the setter checks the
--      club exists. Nothing in a browser reads or writes the table directly.
--   2. public.fn_ca_club_staff_second_factor_counts(club): internal, counts
--      only - the club's distinct owners (clubs.owner_id plus active owner
--      memberships), co-owners and admins, and how many of them hold a
--      verified Supabase Auth MFA factor. Never a name or an id.
--   3. public.fn_ca_club_staff_second_factor_readiness(club): the club OWNER
--      (and only the owner) reads { staff_total, staff_enrolled, ready,
--      enforce } for "Staff With Two-Factor: N Of M" in Club Settings.
--   4. public.fn_ca_set_club_staff_second_factor_rule(club, enforce): the
--      club OWNER turns "Require Two-Factor For Staff" on or off for their
--      own club. The call needs this sign-in confirmed with the
--      authenticator (aal2; P0428 SECOND_FACTOR_REQUIRED otherwise, which the
--      Club Arena client answers with its step-up dialog). Turning it ON is
--      refused with the count unless every owner, co-owner and admin of the
--      club is enrolled (STAFF_NOT_ALL_ENROLLED). Each change leaves an
--      audit_trail row (update_club_settings, like the bbj switch).
--   5. public.fn_ca_second_factor_required() (the guard's question) now also
--      answers true when the caller is an owner, co-owner or admin of ANY
--      club whose rule is ON, in addition to the global policy rows. The
--      doors carry no club id, so the rule follows the person: a staff
--      member of a protected club confirms their sign-in at every staff
--      door. Everything else about the function is unchanged; the guard
--      fn_ca_require_second_factor() and the nine doors are not touched.
--
-- With no club rule ON (the state this file installs) nobody is asked for
-- anything new. The native proof (tests/sql/club-staff-second-factor-rule-
-- 2026-12-11/run.sh, PostgreSQL) shows the counts, the owner-only reads, the
-- refusal with the count, the aal2 requirement, and a door refusing an aal1
-- admin of a protected club while a player and an unprotected club's owner
-- pass.
--
-- COST: 1 small new table, 3 new functions, 1 CREATE OR REPLACE in one
-- transaction (one PostgREST reload); no lock on a hot table.
-- Pinned by tests/a-club-owner-can-require-two-factor-for-staff.law.test.ts.
--
-- ROLLBACK: restore fn_ca_second_factor_required() from 20261211030036; drop
-- the three functions and the table.
--
-- @live-proof: (SELECT to_regclass('public.club_staff_second_factor_rule') IS NOT NULL AND to_regprocedure('public.fn_ca_set_club_staff_second_factor_rule(uuid,boolean)') IS NOT NULL AND strpos(pg_get_functiondef('public.fn_ca_second_factor_required()'::regprocedure), 'club_staff_second_factor_rule') > 0)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE TABLE IF NOT EXISTS public.club_staff_second_factor_rule (
  club_id    uuid PRIMARY KEY,
  enforce    boolean NOT NULL DEFAULT false,
  changed_by uuid,
  changed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.club_staff_second_factor_rule ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.club_staff_second_factor_rule FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.club_staff_second_factor_rule TO service_role;
COMMENT ON TABLE public.club_staff_second_factor_rule IS
  'Per club: must the club''s owners, co-owners and admins confirm a second factor (aal2) at staff doors? Set by the owner through fn_ca_set_club_staff_second_factor_rule. 20261211234043.';

-- Counts only. Never returns who.
CREATE OR REPLACE FUNCTION public.fn_ca_club_staff_second_factor_counts(p_club_id uuid)
RETURNS TABLE (staff_total integer, staff_enrolled integer)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
DECLARE
  v_factors regclass;
  v_total   integer;
  v_enrol   integer;
  c_staff   constant text :=
    'WITH staff AS (
       SELECT DISTINCT s.user_id
         FROM (
           SELECT c.owner_id AS user_id FROM public.clubs c WHERE c.id = $1
           UNION ALL
           SELECT cm.user_id
             FROM public.club_members cm
            WHERE cm.club_id = $1
              AND cm.role::text IN (''owner'', ''co_owner'', ''admin'')
              AND COALESCE(cm.status::text, ''active'') IN (''active'', ''approved'')
         ) s
        WHERE s.user_id IS NOT NULL)';
BEGIN
  -- auth.mfa_factors is Supabase's own table; read through to_regclass as
  -- 20261211030036 does (absent on a schema-only copy reads as none).
  v_factors := to_regclass('auth.mfa_factors');
  IF v_factors IS NULL THEN
    EXECUTE c_staff || ' SELECT count(*)::integer, 0 FROM staff'
      INTO v_total, v_enrol USING p_club_id;
  ELSE
    EXECUTE c_staff || format(
      ' SELECT count(*)::integer,
               (count(*) FILTER (WHERE EXISTS (
                  SELECT 1 FROM %s f WHERE f.user_id = staff.user_id AND f.status::text = %L)))::integer
          FROM staff', v_factors, 'verified')
      INTO v_total, v_enrol USING p_club_id;
  END IF;
  RETURN QUERY SELECT COALESCE(v_total, 0), COALESCE(v_enrol, 0);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_club_staff_second_factor_counts(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_club_staff_second_factor_counts(uuid) TO service_role;

-- Is the caller this club's owner? (clubs.owner_id, or an active owner membership.)
CREATE OR REPLACE FUNCTION public.fn_ca_caller_owns_club(p_club_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
  SELECT auth.uid() IS NOT NULL AND (
    EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.owner_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.club_members cm
                WHERE cm.club_id = p_club_id AND cm.user_id = auth.uid()
                  AND cm.role::text = 'owner'
                  AND COALESCE(cm.status::text, 'active') IN ('active', 'approved')));
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_caller_owns_club(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_caller_owns_club(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_club_staff_second_factor_readiness(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
DECLARE
  v_total   integer;
  v_enrol   integer;
  v_enforce boolean;
BEGIN
  IF NOT public.fn_ca_caller_owns_club(p_club_id) THEN
    RAISE EXCEPTION 'NOT_CLUB_OWNER: only the club owner can see staff two-factor readiness'
      USING ERRCODE = '42501';
  END IF;
  SELECT c.staff_total, c.staff_enrolled INTO v_total, v_enrol
    FROM public.fn_ca_club_staff_second_factor_counts(p_club_id) c;
  SELECT r.enforce INTO v_enforce FROM public.club_staff_second_factor_rule r WHERE r.club_id = p_club_id;
  RETURN jsonb_build_object(
    'staff_total', v_total,
    'staff_enrolled', v_enrol,
    'ready', v_total > 0 AND v_enrol >= v_total,
    'enforce', COALESCE(v_enforce, false)
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_club_staff_second_factor_readiness(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_club_staff_second_factor_readiness(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_set_club_staff_second_factor_rule(p_club_id uuid, p_enforce boolean)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
DECLARE
  v_total  integer;
  v_enrol  integer;
  v_before boolean;
BEGIN
  IF p_club_id IS NULL OR p_enforce IS NULL THEN
    RAISE EXCEPTION 'INVALID_ARGUMENT: a club and an on or off are required' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id) THEN
    RAISE EXCEPTION 'CLUB_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.fn_ca_caller_owns_club(p_club_id) THEN
    RAISE EXCEPTION 'NOT_CLUB_OWNER: only the club owner can change the staff two-factor rule'
      USING ERRCODE = '42501';
  END IF;
  -- Changing the rule is itself a staff action: this sign-in must be confirmed.
  IF NOT public.fn_caller_has_aal2() THEN
    RAISE EXCEPTION 'SECOND_FACTOR_REQUIRED: confirm your authenticator code before changing the staff two-factor rule'
      USING ERRCODE = 'P0428',
            HINT = 'Sign in again with your second factor (aal2).';
  END IF;

  SELECT c.staff_total, c.staff_enrolled INTO v_total, v_enrol
    FROM public.fn_ca_club_staff_second_factor_counts(p_club_id) c;
  IF p_enforce AND (v_total = 0 OR v_enrol < v_total) THEN
    RAISE EXCEPTION 'STAFF_NOT_ALL_ENROLLED: % Of % Staff Have Two-Factor. Every Owner, Co-Owner And Admin Must Turn It On First', v_enrol, v_total
      USING ERRCODE = 'P0001',
            DETAIL = jsonb_build_object('staff_total', v_total, 'staff_enrolled', v_enrol)::text;
  END IF;

  SELECT r.enforce INTO v_before FROM public.club_staff_second_factor_rule r WHERE r.club_id = p_club_id FOR UPDATE;
  INSERT INTO public.club_staff_second_factor_rule AS r (club_id, enforce, changed_by, changed_at)
  VALUES (p_club_id, p_enforce, auth.uid(), now())
  ON CONFLICT (club_id) DO UPDATE
    SET enforce = EXCLUDED.enforce, changed_by = EXCLUDED.changed_by, changed_at = EXCLUDED.changed_at;

  IF COALESCE(v_before, false) IS DISTINCT FROM p_enforce THEN
    INSERT INTO public.audit_trail
      (actor_id, actor_role, action, target_type, target_id, club_id, before_state, after_state)
    VALUES
      (auth.uid(), 'owner', 'update_club_settings', 'club', p_club_id, p_club_id,
       jsonb_build_object('staff_second_factor_required', COALESCE(v_before, false)),
       jsonb_build_object('staff_second_factor_required', p_enforce));
  END IF;

  RETURN jsonb_build_object(
    'staff_total', v_total,
    'staff_enrolled', v_enrol,
    'ready', v_total > 0 AND v_enrol >= v_total,
    'enforce', p_enforce
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_set_club_staff_second_factor_rule(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_set_club_staff_second_factor_rule(uuid, boolean) TO authenticated, service_role;

-- The guard's question, with the per-club rule added beside the global rows.
CREATE OR REPLACE FUNCTION public.fn_ca_second_factor_required()
RETURNS boolean
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
BEGIN
  IF COALESCE(auth.role(), 'service_role') = 'service_role' OR auth.uid() IS NULL THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1
      FROM public.staff_second_factor_policy p
     WHERE p.enforce
       AND p.scope = ANY (public.fn_ca_caller_staff_scopes())
  ) OR EXISTS (
    -- 20261211234043: a club whose owner turned "Require Two-Factor For
    -- Staff" on, and where the caller is an owner, co-owner or admin.
    SELECT 1
      FROM public.club_staff_second_factor_rule r
     WHERE r.enforce
       AND (
         EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = r.club_id AND c.owner_id = auth.uid())
         OR EXISTS (SELECT 1 FROM public.club_members cm
                     WHERE cm.club_id = r.club_id AND cm.user_id = auth.uid()
                       AND cm.role::text IN ('owner', 'co_owner', 'admin')
                       AND COALESCE(cm.status::text, 'active') IN ('active', 'approved'))
       )
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_second_factor_required() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_second_factor_required() TO authenticated, service_role;

-- @probe-for: public.fn_ca_club_staff_second_factor_counts
DO $probe$
BEGIN
  PERFORM * FROM public.fn_ca_club_staff_second_factor_counts(gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_club_staff_second_factor_readiness
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid(), 'aal', 'aal1')::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  BEGIN
    PERFORM public.fn_ca_club_staff_second_factor_readiness(gen_random_uuid());
    RAISE EXCEPTION 'probe: a stranger read a club''s readiness';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL; -- refused, as it must be
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_set_club_staff_second_factor_rule
DO $probe$
DECLARE
  v_club uuid;
BEGIN
  SELECT c.id INTO v_club FROM public.clubs c LIMIT 1;
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid(), 'aal', 'aal2')::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  IF v_club IS NOT NULL THEN
    BEGIN
      PERFORM public.fn_ca_set_club_staff_second_factor_rule(v_club, true);
      RAISE EXCEPTION 'probe: a stranger changed a club''s staff two-factor rule';
    EXCEPTION WHEN insufficient_privilege THEN
      NULL; -- refused, as it must be
    END;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_second_factor_required
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid(), 'aal', 'aal1')::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  IF public.fn_ca_second_factor_required() THEN
    RAISE EXCEPTION 'probe: a caller with no staff role was asked for a second factor';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Installed state: no club has the rule ON, so nobody is asked anything new.
DO $proof$
BEGIN
  IF EXISTS (SELECT 1 FROM public.club_staff_second_factor_rule WHERE enforce) THEN
    RAISE NOTICE 'club staff second factor: a club rule is already ON (set after a previous install); left as is';
  END IF;
END $proof$;

COMMIT;
