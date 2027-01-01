-- 20270101042110_only_a_clubs_own_active_staff_runs_it.sql
--
-- ONLY A CLUB'S OWN ACTIVE STAFF RUNS IT (2026-12-31)
--
-- Every permission door of production was run on an exact copy of its functions,
-- once for each role, in a club of the Midway Union and in a club on its own. The
-- two agree, apart from what a union keeps for its owner. Four doors were open to
-- people who are not staff at all, in every club:
--
--   fn_set_club_rules              a signed-in stranger could rewrite any club's rules
--   fn_request_manual_bomb_pot     a stranger could force a bomb pot on a table that
--                                  plays them, and every seated player pays its ante
--   fn_update_table_bomb_settings  a stranger could change a table's bomb pots
--   fn_launch_table_from_template  an agent could open a table, and the staff of a
--                                  union club could open one the union never made
--
-- Why: the first three read the caller's role and tested NOT (owner OR role IN
-- (...)). Somebody with no membership has no role, the test is then NULL and not
-- true, and IF NULL refuses nobody. A plain member was refused, so it looked
-- right. They now ask fn_club_is_staff, which answers yes or no. The fourth kept
-- a role list of its own and now asks fn_can_create_games, as every other door
-- that opens a game does.
--
-- And a suspended co-owner or admin kept the whole job: about fifty doors and
-- read rules look at the role and not at whether the membership is in force, so a
-- suspended admin could still unlock promo chips, pay the club's promo and ban
-- players. Removing or blacklisting staff already needs them changed to Player
-- first. Suspending and banning now need the same, so nobody holds a staff role
-- without an active membership, whatever a door looks at. Measured the same day:
-- no suspended or departed member holds a staff role.
--
-- Agents may be suspended with their role (their downline hangs from it), so the
-- five browser write rules that look only at a role also ask for an active
-- membership.
--
-- No row changes. Regression: tests/unit/onlyAClubsOwnStaffRunsIt.pg.test.ts.
--
-- @replaces-md5: public.fn_set_club_rules(uuid,text)=153fe3fb1bd153179d9be0826f90d10c
-- @replaces-md5: public.fn_update_table_bomb_settings(uuid,jsonb)=90eb0aee3a028d2a1f8cbcc64754b5e6
-- @replaces-md5: public.fn_request_manual_bomb_pot(uuid)=922484ef9f907b2297e145dad69076a8
-- @replaces-md5: public.fn_launch_table_from_template(uuid)=7d05917680ba1a9e3a18a7cc3d41ac3e
-- @replaces-md5: public.fn_club_set_member_status(uuid,uuid,text,text)=3aae4c7f6a6f3c651ea8034188b708f2
-- @live-proof: position('fn_club_is_staff(p_club_id, v_uid) IS NOT TRUE' in pg_get_functiondef('public.fn_set_club_rules(uuid,text)'::regprocedure)) > 0
-- @live-proof: position('fn_club_is_staff(v_club, v_uid) IS NOT TRUE' in pg_get_functiondef('public.fn_request_manual_bomb_pot(uuid)'::regprocedure)) > 0
-- @live-proof: position('fn_club_is_staff(v_club, v_uid) IS NOT TRUE' in pg_get_functiondef('public.fn_update_table_bomb_settings(uuid,jsonb)'::regprocedure)) > 0
-- @live-proof: position('fn_can_create_games(v_club, v_uid) IS NOT TRUE' in pg_get_functiondef('public.fn_launch_table_from_template(uuid)'::regprocedure)) > 0
-- @live-proof: position('Change This Staff Member To Player' in pg_get_functiondef('public.fn_club_set_member_status(uuid,uuid,text,text)'::regprocedure)) > 0

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

-- Each body is the installed one with its one check replaced, and nothing else.
DO $patch$
DECLARE
  v_change record;
  v_def text;
BEGIN
  FOR v_change IN
    SELECT * FROM (VALUES
      ('public.fn_set_club_rules(uuid,text)', '153fe3fb1bd153179d9be0826f90d10c',
       $old$  IF NOT (EXISTS (SELECT 1 FROM public.clubs c
                   WHERE c.id = p_club_id AND c.owner_id = v_uid)
          OR v_role IN ('owner', 'co_owner', 'admin')) THEN$old$,
       $new$  -- Asked as yes or no. A role test alone is NULL for somebody with no
  -- membership, and IF NULL refuses nobody (2026-12-31).
  IF public.fn_club_is_staff(p_club_id, v_uid) IS NOT TRUE THEN$new$),
      ('public.fn_update_table_bomb_settings(uuid,jsonb)', '90eb0aee3a028d2a1f8cbcc64754b5e6',
       $old$  IF NOT (v_owner OR v_role IN ('owner', 'co_owner', 'admin')) THEN$old$,
       $new$  -- Asked as yes or no: a role test is NULL for a stranger (2026-12-31).
  IF public.fn_club_is_staff(v_club, v_uid) IS NOT TRUE THEN$new$),
      ('public.fn_request_manual_bomb_pot(uuid)', '922484ef9f907b2297e145dad69076a8',
       $old$  IF NOT (v_is_owner OR v_role IN ('owner', 'co_owner', 'admin')) THEN$old$,
       $new$  -- Asked as yes or no: a role test is NULL for a stranger (2026-12-31).
  IF public.fn_club_is_staff(v_club, v_uid) IS NOT TRUE THEN$new$),
      ('public.fn_launch_table_from_template(uuid)', '7d05917680ba1a9e3a18a7cc3d41ac3e',
       $old$  IF NOT (
    EXISTS (SELECT 1 FROM public.club_members cm
             WHERE cm.club_id = v_club AND cm.user_id = v_uid
               AND cm.role IN ('owner', 'co_owner', 'admin', 'manager', 'agent'))
    OR EXISTS (SELECT 1 FROM public.clubs c
                WHERE c.id = v_club AND c.owner_id = v_uid)
  ) THEN$old$,
       $new$  -- Whoever may open any other game of this club may open this one.
  IF public.fn_can_create_games(v_club, v_uid) IS NOT TRUE THEN$new$),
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

ALTER POLICY blacklists_insert ON public.blacklists
  WITH CHECK (banned_by = (SELECT auth.uid()) AND EXISTS (
    SELECT 1 FROM public.club_members cm
     WHERE cm.club_id = blacklists.club_id AND cm.user_id = (SELECT auth.uid())
       AND cm.role IN ('owner', 'co_owner', 'admin', 'super_agent')
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')));

ALTER POLICY blacklists_delete ON public.blacklists
  USING (EXISTS (
    SELECT 1 FROM public.club_members cm
     WHERE cm.club_id = blacklists.club_id AND cm.user_id = (SELECT auth.uid())
       AND cm.role IN ('owner', 'co_owner', 'admin', 'super_agent')
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')));

ALTER POLICY templates_admin_access ON public.table_templates
  USING (EXISTS (
    SELECT 1 FROM public.club_members cm
     WHERE cm.club_id = table_templates.club_id AND cm.user_id = (SELECT auth.uid())
       AND cm.role IN ('owner', 'co_owner', 'admin', 'super_agent')
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')));

ALTER POLICY mutes_admin_manage ON public.table_chat_mutes
  USING (EXISTS (
    SELECT 1 FROM public.tables pt
      JOIN public.club_members cm ON cm.club_id = pt.club_id AND cm.user_id = (SELECT auth.uid())
     WHERE pt.id = table_chat_mutes.table_id
       AND cm.role IN ('owner', 'co_owner', 'admin', 'super_agent')
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')));

ALTER POLICY "Owners can manage announcements" ON public.club_announcements
  USING (public.fn_club_is_staff(club_id, (SELECT auth.uid())))
  WITH CHECK (public.fn_club_is_staff(club_id, (SELECT auth.uid())));

-- @probe-for: public.fn_set_club_rules, public.fn_request_manual_bomb_pot, public.fn_update_table_bomb_settings, public.fn_launch_table_from_template, public.fn_club_set_member_status
DO $probe$
DECLARE
  v_club uuid;
  v_stranger uuid := gen_random_uuid();
  v_refused boolean := false;
BEGIN
  SELECT c.id INTO v_club FROM public.clubs c WHERE c.lifecycle_status = 'active' LIMIT 1;
  IF v_club IS NULL THEN RETURN; END IF;
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', v_stranger, 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM 1 FROM public.fn_set_club_rules(v_club, 'probe');
    -- Unwinds the write whatever happened, and only this text can come out of it.
    RAISE EXCEPTION 'a stranger still writes a club''s rules' USING ERRCODE = 'ZX001';
  EXCEPTION WHEN insufficient_privilege THEN
    v_refused := true;
  END;
  PERFORM set_config('request.jwt.claims', '', true);
  IF NOT v_refused THEN RAISE EXCEPTION 'the stranger probe did not finish'; END IF;
END $probe$;

COMMIT;
