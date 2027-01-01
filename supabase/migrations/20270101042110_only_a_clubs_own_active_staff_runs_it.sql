-- 20270101042110_only_a_clubs_own_active_staff_runs_it.sql
--
-- ONLY A CLUB'S OWN ACTIVE STAFF RUNS IT (2026-12-31)
--
-- Every permission door of production was run on an exact copy of its functions,
-- once for each role, in a club of the Midway Union and in a club on its own. The
-- two agree, apart from what a union keeps for its owner. In both, a suspended
-- co-owner or admin kept the whole job: about fifty doors and read rules look at
-- the role and not at whether the membership is in force, so a suspended admin
-- could still unlock promo chips, pay the club's promo and ban players.
--
-- Removing or blacklisting staff already needs them changed to Player first.
-- Suspending and banning now need the same, so nobody holds a staff role without
-- an active membership, whatever a door looks at. Measured the same day: no
-- suspended or departed member holds a staff role. Agents may still be suspended
-- with their role, because their downline hangs from it.
--
-- The doors open to people who are no members at all are closed by
-- 20270101041527 and 20270101041528; this file touches nothing they do, so the
-- two install in either order.
--
-- No row changes. Regression: tests/unit/onlyAClubsOwnStaffRunsIt.pg.test.ts.
--
-- @replaces-md5: public.fn_club_set_member_status(uuid,uuid,text,text)=3aae4c7f6a6f3c651ea8034188b708f2
-- @live-proof: position('Change This Staff Member To Player' in pg_get_functiondef('public.fn_club_set_member_status(uuid,uuid,text,text)'::regprocedure)) > 0

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

-- The installed body with one refusal added, and nothing else.
DO $patch$
DECLARE
  v_change record;
  v_def text;
BEGIN
  FOR v_change IN
    SELECT * FROM (VALUES
      ('public.fn_club_set_member_status(uuid,uuid,text,text)', '3aae4c7f6a6f3c651ea8034188b708f2',
       $old$  v_old := COALESCE(v_target.status::text, 'active');$old$,
       $new$  -- A staff role ends before the membership does, as it does when staff are
  -- removed or blacklisted, so no suspended member still runs the club.
  IF v_status IN ('suspended', 'banned') AND v_target.role IN ('co_owner', 'admin') THEN
    RETURN jsonb_build_object('success', false,
      'error', 'Change This Staff Member To Player Before Suspending Or Banning Them');
  END IF;

  v_old := COALESCE(v_target.status::text, 'active');$new$)
    ) AS c(signature, installed, old_text, new_text)
  LOOP
    v_def := pg_get_functiondef(v_change.signature::regprocedure);
    IF md5(v_def) <> v_change.installed THEN
      RAISE EXCEPTION '% is not the reviewed definition', v_change.signature;
    END IF;
    IF length(v_def) - length(replace(v_def, v_change.old_text, '')) <> length(v_change.old_text) THEN
      RAISE EXCEPTION '% does not hold its check exactly once', v_change.signature;
    END IF;
    EXECUTE replace(v_def, v_change.old_text, v_change.new_text);
  END LOOP;
END $patch$;

-- @probe-for: public.fn_club_set_member_status
DO $probe$
BEGIN
  -- Signed in as nobody, the door still answers, and refuses.
  PERFORM set_config('request.jwt.claims', '', true);
  IF (public.fn_club_set_member_status(gen_random_uuid(), gen_random_uuid(), 'suspended', NULL)
        ->> 'success') IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'a signed-out caller was not refused';
  END IF;
END $probe$;

COMMIT;
