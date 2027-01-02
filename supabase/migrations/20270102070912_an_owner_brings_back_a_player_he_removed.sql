-- 20270102070912_an_owner_brings_back_a_player_he_removed.sql
--
-- AN OWNER BRINGS BACK A PLAYER HE REMOVED (2027-01-02).
--
-- WHY. Removing a player (fn_remove_settled_club_member) keeps his membership row, his agent, his
-- notes and his record, and marks it departed. Nothing could turn that round but the player himself
-- joining again, so an owner who removed the wrong player had to find him outside the club and ask.
--
-- WHAT. fn_bring_back_club_member makes that same row a live membership again: same role, agent,
-- nickname, notes, rates and joining date, and the status he had when he was removed, so a player who
-- was banned comes back banned. Club staff may ask, for a player club staff removed. A player who left
-- by himself, closed his account or came for a visit comes back only by himself. The rules of a new
-- member still hold: the clubs one player may be in, the club's paid capacity, a closed club.
--
-- It moves no chips: a player is removed only when he holds and owes nothing.
--
-- @replaces-md5: public.fn_bring_back_club_member(uuid,uuid)=none
-- @live-proof: to_regprocedure('public.fn_bring_back_club_member(uuid,uuid)') IS NOT NULL
-- @live-proof: NOT has_function_privilege('anon','public.fn_bring_back_club_member(uuid,uuid)','EXECUTE') AND has_function_privilege('authenticated','public.fn_bring_back_club_member(uuid,uuid)','EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE FUNCTION public.fn_bring_back_club_member(p_club_id uuid, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_me uuid := auth.uid();
  v_owner uuid;
  v_lifecycle text;
  v_role text;
  v_target public.club_members%ROWTYPE;
  v_status text;
  v_admission jsonb;
  v_changed integer;
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_me IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication Required');
  END IF;
  IF NOT COALESCE(public.is_club_admin(p_club_id, v_me), false) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only Club Staff Can Bring Back A Member');
  END IF;

  -- The lock order of fn_join_club: the player, the club's members, the club, the rows. The club is
  -- only read, so a hand being saved there does not wait; a club closing now is refused by its guard.
  PERFORM public.fn_club_membership_lock(p_user_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || p_club_id::text, 0));
  SELECT c.owner_id, c.lifecycle_status INTO v_owner, v_lifecycle
    FROM public.clubs c WHERE c.id = p_club_id FOR KEY SHARE;
  PERFORM 1 FROM public.club_members cm
   WHERE cm.club_id = p_club_id AND cm.user_id IN (v_me, p_user_id)
   ORDER BY cm.user_id FOR UPDATE;
  -- Asked again behind the locks: a demotion that was under way is now done.
  IF NOT COALESCE(public.is_club_admin(p_club_id, v_me), false) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only Club Staff Can Bring Back A Member');
  END IF;
  IF v_lifecycle = 'retired' THEN
    RETURN jsonb_build_object('success', false, 'error', 'This Club Is Closed');
  END IF;

  SELECT * INTO v_target FROM public.club_members cm
   WHERE cm.club_id = p_club_id AND cm.user_id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'This Player Was Never A Member Of This Club');
  END IF;
  IF v_target.membership_lifecycle_status IS DISTINCT FROM 'departed' THEN
    RETURN jsonb_build_object('success', true, 'already_back', true, 'user_id', p_user_id, 'role', v_target.role);
  END IF;
  IF v_target.departure_reason IS DISTINCT FROM 'Removed By Club Staff' THEN
    RETURN jsonb_build_object('success', false, 'error', 'This Player Left By Themselves. They Can Join The Club Again.');
  END IF;
  -- Closing an account (fn_close_account and the staff deletion) leaves the reason of a membership that had
  -- already ended, so it is asked of the account. Both take the club's lock above first.
  IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id AND p.status = 'deleted') THEN
    RETURN jsonb_build_object('success', false, 'error', 'This Player Closed Their Account And Cannot Be Brought Back');
  END IF;
  IF public.fn_club_membership_count(p_user_id, p_club_id) >= public.fn_club_membership_cap() THEN
    RETURN jsonb_build_object('success', false, 'error', 'This Player Is Already In As Many Clubs As One Player May Join');
  END IF;
  v_admission := public.fn_ca_commerce_admit('club', p_club_id, 'approve_member', 'fn_bring_back_club_member', p_user_id);
  IF NOT COALESCE((v_admission ->> 'allowed')::boolean, true) THEN
    RETURN jsonb_build_object('success', false, 'code', 'operating_access_required', 'error', v_admission ->> 'message');
  END IF;

  SELECT a.before_state ->> 'status' INTO v_status FROM public.audit_trail a
   WHERE a.club_id = p_club_id AND a.target_id = p_user_id AND a.action = 'depart_club_member'
   ORDER BY a.created_at DESC LIMIT 1;
  IF v_status IS NULL OR v_status NOT IN ('active', 'approved', 'suspended', 'banned') THEN
    v_status := 'active';
  END IF;

  INSERT INTO public.audit_trail(
    actor_id, actor_role, action, target_type, target_id, club_id, before_state, after_state, reason
  ) VALUES (
    v_me, public.fn_audit_actor_role(p_club_id, v_me), 'set_member_status', 'membership', p_user_id, p_club_id,
    jsonb_build_object('status', v_target.status, 'role', v_target.role, 'membership_lifecycle_status', 'departed'),
    jsonb_build_object('status', v_status, 'role', v_target.role, 'membership_lifecycle_status', 'active'),
    'Brought Back By Club Staff'
  );

  PERFORM set_config('app.club_membership_lifecycle_write', 'rejoin', true);
  UPDATE public.club_members cm
     SET membership_lifecycle_status = 'active', status = v_status, is_active = true,
         departed_at = NULL, departed_by = NULL, departure_reason = NULL, updated_at = clock_timestamp()
   WHERE cm.club_id = p_club_id AND cm.user_id = p_user_id AND cm.membership_lifecycle_status = 'departed';
  GET DIAGNOSTICS v_changed = ROW_COUNT;
  PERFORM set_config('app.club_membership_lifecycle_write', '', true);
  IF v_changed <> 1 THEN
    RAISE EXCEPTION 'membership changed while the player was brought back' USING ERRCODE = '55000';
  END IF;

  RETURN jsonb_build_object('success', true, 'already_back', false, 'user_id', p_user_id,
    'role', v_target.role, 'status', v_status);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_bring_back_club_member(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_bring_back_club_member(uuid, uuid) TO authenticated;
COMMENT ON FUNCTION public.fn_bring_back_club_member(uuid, uuid) IS
  'Club staff bring back a player club staff removed: the same membership, with the role, agent, notes and status he had.';

-- Nobody can be brought back here without somebody's live sign-in, so this proves the refusal;
-- tests/unit/anOwnerBringsBackARemovedPlayer.pg.test.ts runs every path.
-- @probe-for: public.fn_bring_back_club_member
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
  BEGIN
    IF public.fn_bring_back_club_member(gen_random_uuid(), gen_random_uuid()) ->> 'success' IS DISTINCT FROM 'false' THEN
      RAISE EXCEPTION 'BRING_BACK: a stranger was not refused';
    END IF;
  EXCEPTION WHEN invalid_authorization_specification THEN NULL; -- signed out is refused first
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
