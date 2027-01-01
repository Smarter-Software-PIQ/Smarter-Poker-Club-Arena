-- fn_club_set_member_status exactly as production held it on 2026-12-31, and the helpers
-- it asks, over the columns they touch. Read by onlyAClubsOwnStaffRunsIt.pg.test.ts.
CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
  $$SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid$$;
CREATE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE sql AS $$SELECT true$$;

CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_admin boolean DEFAULT false);
CREATE TABLE public.unions (id uuid PRIMARY KEY, owner_id uuid);
CREATE TABLE public.union_admins (union_id uuid, user_id uuid, role text);
CREATE TABLE public.union_clubs (union_id uuid, club_id uuid);
CREATE TABLE public.clubs (
  id uuid PRIMARY KEY, owner_id uuid, union_id uuid, is_union boolean DEFAULT false,
  asset text DEFAULT 'chips', lifecycle_status text DEFAULT 'active',
  settings jsonb DEFAULT '{}', updated_at timestamptz DEFAULT now());
CREATE TABLE public.club_members (
  club_id uuid, user_id uuid, role text, status text DEFAULT 'active',
  membership_lifecycle_status text DEFAULT 'active', updated_at timestamptz,
  PRIMARY KEY (club_id, user_id));
CREATE TABLE public.audit_trail (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid, actor_role text, action text,
  target_type text, target_id uuid, club_id uuid, before_state jsonb, after_state jsonb, reason text);
GRANT USAGE ON SCHEMA public, auth TO authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated;

CREATE OR REPLACE FUNCTION public.is_club_admin(p_club_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM public.clubs WHERE id=p_club_id AND asset='diamonds') THEN RETURN false; END IF;
    RETURN EXISTS (
        SELECT 1 FROM clubs WHERE id = p_club_id AND owner_id = p_user_id
    ) OR EXISTS (
        SELECT 1 FROM club_members
        WHERE club_id = p_club_id
        AND user_id = p_user_id
        AND role IN ('owner', 'co_owner', 'admin')
        AND status = 'active'
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_club_role_rank(p_role text)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT CASE p_role
    WHEN 'owner'       THEN 100
    WHEN 'co_owner'    THEN 90
    WHEN 'admin'       THEN 80
    WHEN 'super_agent' THEN 60
    WHEN 'agent'       THEN 40
    WHEN 'sub_agent'   THEN 20
    WHEN 'player'      THEN 0
    ELSE -1
  END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_club_set_member_status(p_club_id uuid, p_user_id uuid, p_status text, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_actor          uuid := auth.uid();
  v_status         text := lower(btrim(COALESCE(p_status, '')));
  v_reason         text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_owner          uuid;
  v_platform_admin boolean := false;
  v_staff          boolean := false;
  v_actor_role     text;
  v_target         public.club_members%ROWTYPE;
  v_old            text;
  v_changed        integer := 0;
  v_audit_id       uuid;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  -- IDENTITY. auth.uid() only; a caller cannot name someone else as the actor.
  IF v_actor IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Sign In To Change A Member''s Status');
  END IF;
  IF p_club_id IS NULL OR p_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Choose A Club Member');
  END IF;
  IF v_status NOT IN ('active', 'suspended', 'banned') THEN
    RETURN jsonb_build_object('success', false,
      'error', 'A Member Can Only Be Set Active, Suspended Or Banned');
  END IF;
  IF length(v_reason) > 500 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Keep The Reason Under 500 Characters');
  END IF;
  IF p_user_id = v_actor THEN
    RETURN jsonb_build_object('success', false,
      'error', 'You Cannot Change Your Own Membership Status');
  END IF;

  -- Same lock order as fn_remove_settled_club_member: hierarchy lock, club
  -- row, then both membership rows by user id.
  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || p_club_id::text, 0));

  SELECT c.owner_id INTO v_owner FROM public.clubs c WHERE c.id = p_club_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'That Club No Longer Exists');
  END IF;

  PERFORM 1 FROM public.club_members cm
   WHERE cm.club_id = p_club_id AND cm.user_id IN (v_actor, p_user_id)
   ORDER BY cm.user_id
   FOR UPDATE;

  -- AUTHORITY, read after the locks so a concurrent demotion lands first.
  SELECT COALESCE(p.is_admin, false) INTO v_platform_admin
    FROM public.profiles p WHERE p.id = v_actor;
  v_platform_admin := COALESCE(v_platform_admin, false);
  v_staff := COALESCE(public.is_club_admin(p_club_id, v_actor), false);

  SELECT cm.role INTO v_actor_role
    FROM public.club_members cm
   WHERE cm.club_id = p_club_id AND cm.user_id = v_actor
     AND cm.status::text IN ('active', 'approved');
  IF v_actor = v_owner THEN
    v_actor_role := 'owner';
  END IF;

  IF NOT v_staff AND NOT v_platform_admin THEN
    RETURN jsonb_build_object('success', false,
      'error', 'Only Club Staff Can Suspend, Ban Or Reinstate A Member');
  END IF;

  SELECT * INTO v_target
    FROM public.club_members cm
   WHERE cm.club_id = p_club_id AND cm.user_id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'That Person Is Not A Member Of This Club');
  END IF;
  IF v_target.membership_lifecycle_status = 'departed' THEN
    RETURN jsonb_build_object('success', false,
      'error', 'This Member Has Left The Club And Must Rejoin First');
  END IF;

  -- The owner is never suspended or banned through this path, by anyone.
  IF p_user_id = v_owner OR v_target.role = 'owner' THEN
    RETURN jsonb_build_object('success', false,
      'error', 'The Club Owner''s Membership Cannot Be Suspended Or Banned');
  END IF;

  -- A co-owner or admin acts only on members ranked below them, exactly as
  -- fn_club_grantable_roles limits their role changes.
  IF NOT v_platform_admin AND v_actor_role IS DISTINCT FROM 'owner'
     AND public.fn_club_role_rank(v_target.role) >= public.fn_club_role_rank(v_actor_role) THEN
    RETURN jsonb_build_object('success', false,
      'error', 'Staff Can Only Change The Status Of Members Ranked Below Them');
  END IF;

  v_old := COALESCE(v_target.status::text, 'active');

  IF v_old = 'pending' THEN
    RETURN jsonb_build_object('success', false,
      'error', 'Approve Or Deny This Join Request Instead');
  END IF;
  IF v_old NOT IN ('active', 'approved', 'suspended', 'banned') THEN
    RETURN jsonb_build_object('success', false,
      'error', 'This Membership Cannot Be Changed From Its Current State');
  END IF;

  IF v_old = v_status OR (v_status = 'active' AND v_old = 'approved') THEN
    RETURN jsonb_build_object('success', true, 'unchanged', true, 'user_id', p_user_id,
      'old_status', v_old, 'new_status', v_old);
  END IF;

  PERFORM set_config('app.club_status_change', 'on', true);
  UPDATE public.club_members cm
     SET status = v_status,
         updated_at = now()
   WHERE cm.club_id = p_club_id
     AND cm.user_id = p_user_id
     AND cm.status IS NOT DISTINCT FROM v_target.status;
  GET DIAGNOSTICS v_changed = ROW_COUNT;
  PERFORM set_config('app.club_status_change', '', true);

  IF v_changed <> 1 THEN
    RAISE EXCEPTION 'membership changed during status change' USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.audit_trail (actor_id, actor_role, action, target_type, target_id,
                                  club_id, before_state, after_state, reason)
  VALUES (v_actor,
          CASE WHEN v_staff AND v_actor_role IN ('owner', 'co_owner', 'admin') THEN v_actor_role
               ELSE 'platform_admin' END,
          'set_member_status', 'club_member', p_user_id, p_club_id,
          jsonb_build_object('status', v_old, 'role', v_target.role),
          jsonb_build_object('status', v_status),
          COALESCE(v_reason, 'No Reason Given'))
  RETURNING id INTO v_audit_id;

  RETURN jsonb_build_object('success', true, 'unchanged', false, 'user_id', p_user_id,
    'old_status', v_old, 'new_status', v_status, 'audit_id', v_audit_id,
    'reason', COALESCE(v_reason, 'No Reason Given'));
END;
$function$;
