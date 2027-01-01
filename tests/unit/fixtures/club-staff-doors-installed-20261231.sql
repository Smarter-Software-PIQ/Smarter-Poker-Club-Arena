-- The five doors exactly as production held them on 2026-12-31, and the helpers they
-- ask, over the columns they touch. Read by onlyAClubsOwnStaffRunsIt.pg.test.ts.
CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
CREATE SCHEMA auth; CREATE SCHEMA realtime; CREATE SCHEMA smarter_private;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
  $$SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid$$;
CREATE FUNCTION realtime.send(jsonb, text, text, boolean) RETURNS void LANGUAGE sql AS $$SELECT$$;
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
CREATE TABLE public.tables (
  id uuid PRIMARY KEY, club_id uuid, union_id uuid, cluster_id uuid, status text,
  is_template boolean DEFAULT false, created_by uuid, updated_at timestamptz,
  bomb_pot_announce_seconds integer,
  bomb_pot_ante_fixed numeric,
  bomb_pot_ante_multiplier integer,
  bomb_pot_board_count smallint,
  bomb_pot_button_policy text,
  bomb_pot_double_board boolean,
  bomb_pot_enabled boolean,
  bomb_pot_frequency integer,
  bomb_pot_interval_seconds integer,
  bomb_pot_manual_pending boolean,
  bomb_pot_min_players smallint,
  bomb_pot_next_due_at timestamp with time zone,
  bomb_pot_sched_state jsonb,
  bomb_pot_trigger_mode text,
  bomb_pot_variant text);
CREATE TABLE public.table_settings_changes (table_id uuid, club_id uuid, changed_by uuid, before jsonb, after jsonb);
CREATE TABLE public.bomb_pot_manual_requests (table_id uuid, club_id uuid, requested_by uuid);
CREATE TABLE public.audit_trail (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid, actor_role text, action text,
  target_type text, target_id uuid, club_id uuid, before_state jsonb, after_state jsonb, reason text);
CREATE TABLE public.blacklists (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, user_id uuid, banned_by uuid);
CREATE TABLE public.table_templates (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid);
CREATE TABLE public.table_chat_mutes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_id uuid);
CREATE TABLE public.club_announcements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid);
ALTER TABLE public.blacklists ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.table_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.table_chat_mutes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.club_announcements ENABLE ROW LEVEL SECURITY;
CREATE POLICY blacklists_insert ON public.blacklists FOR INSERT TO authenticated WITH CHECK (
  banned_by = (SELECT auth.uid()) AND EXISTS (SELECT 1 FROM public.club_members cm
    WHERE cm.club_id = blacklists.club_id AND cm.user_id = (SELECT auth.uid())
      AND cm.role IN ('owner', 'co_owner', 'admin', 'super_agent')));
CREATE POLICY blacklists_delete ON public.blacklists FOR DELETE TO authenticated USING (
  EXISTS (SELECT 1 FROM public.club_members cm
    WHERE cm.club_id = blacklists.club_id AND cm.user_id = (SELECT auth.uid())
      AND cm.role IN ('owner', 'co_owner', 'admin', 'super_agent')));
CREATE POLICY templates_admin_access ON public.table_templates TO authenticated USING (
  EXISTS (SELECT 1 FROM public.club_members cm
    WHERE cm.club_id = table_templates.club_id AND cm.user_id = (SELECT auth.uid())
      AND cm.role IN ('owner', 'co_owner', 'admin', 'super_agent')));
CREATE POLICY mutes_admin_manage ON public.table_chat_mutes TO authenticated USING (
  EXISTS (SELECT 1 FROM public.tables pt JOIN public.club_members cm
      ON cm.club_id = pt.club_id AND cm.user_id = (SELECT auth.uid())
    WHERE pt.id = table_chat_mutes.table_id
      AND cm.role IN ('owner', 'co_owner', 'admin', 'super_agent')));
CREATE POLICY "Owners can manage announcements" ON public.club_announcements TO authenticated USING (
  EXISTS (SELECT 1 FROM public.club_members cm
    WHERE cm.club_id = club_announcements.club_id AND cm.user_id = (SELECT auth.uid())
      AND cm.role IN ('owner', 'co_owner', 'admin')));
GRANT USAGE ON SCHEMA public, auth TO authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated;
CREATE FUNCTION public.fn_clone_table_row(p_source uuid, p_name text) RETURNS uuid
  LANGUAGE sql SECURITY DEFINER AS $$
  INSERT INTO public.tables (id, club_id) SELECT gen_random_uuid(), club_id FROM public.tables WHERE id = p_source
  RETURNING id$$;

CREATE OR REPLACE FUNCTION public.fn_club_is_staff(p_club_id uuid, p_user_id uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.clubs c
     WHERE c.id = p_club_id
       AND c.owner_id = COALESCE(p_user_id, auth.uid())
  ) OR EXISTS (
    SELECT 1 FROM public.club_members cm
     WHERE cm.club_id = p_club_id
       AND cm.user_id = COALESCE(p_user_id, auth.uid())
       AND cm.role IN ('owner', 'co_owner', 'admin')
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')
  );
$function$;

CREATE OR REPLACE FUNCTION public.fn_can_create_games(p_club_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_own uuid;
  v_member uuid;
BEGIN
  IF p_club_id IS NULL OR p_user_id IS NULL THEN RETURN false; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.clubs c
     WHERE c.id = p_club_id AND c.lifecycle_status = 'active'
  ) THEN RETURN false; END IF;

  SELECT own_union_id, member_union_id INTO v_own, v_member
    FROM public.fn_club_union_context(p_club_id);
  IF v_own IS NOT NULL THEN
    RETURN EXISTS (SELECT 1 FROM public.unions u WHERE u.id = v_own AND u.owner_id = p_user_id)
        OR EXISTS (SELECT 1 FROM public.union_admins a WHERE a.union_id = v_own AND a.user_id = p_user_id)
        OR public.fn_club_is_staff(p_club_id,p_user_id);
  END IF;
  IF v_member IS NOT NULL THEN
    RETURN EXISTS (SELECT 1 FROM public.unions u WHERE u.id = v_member AND u.owner_id = p_user_id)
        OR EXISTS (SELECT 1 FROM public.union_admins a WHERE a.union_id = v_member AND a.user_id = p_user_id);
  END IF;
  RETURN public.fn_club_is_staff(p_club_id,p_user_id);
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_club_union_context(p_club_id uuid)
 RETURNS TABLE(own_union_id uuid, member_union_id uuid)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_is_union boolean;
  v_union_id uuid;
  v_own      uuid;
BEGIN
  own_union_id := NULL;
  member_union_id := NULL;

  IF p_club_id IS NULL THEN
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT COALESCE(c.is_union, false), c.union_id
    INTO v_is_union, v_union_id
    FROM clubs c
   WHERE c.id = p_club_id;

  IF NOT FOUND THEN
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_is_union OR v_union_id = p_club_id
     OR EXISTS (SELECT 1 FROM unions u WHERE u.id = p_club_id) THEN
    v_own := p_club_id;
    v_union_id := NULL;
  END IF;

  IF v_own IS NULL AND v_union_id IS NULL THEN
    SELECT uc.union_id INTO v_union_id
      FROM union_clubs uc
     WHERE uc.club_id = p_club_id
       AND uc.union_id <> p_club_id
     LIMIT 1;
  END IF;

  own_union_id := v_own;
  member_union_id := v_union_id;
  RETURN NEXT;
END;
$function$;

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

CREATE OR REPLACE FUNCTION public.fn_set_club_rules(p_club_id uuid, p_rules text)
 RETURNS TABLE(club_id uuid, rules_text text, updated_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid   uuid := auth.uid();
  v_role  text;
  v_text  text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '28000';
  END IF;
  IF p_club_id IS NULL THEN
    RAISE EXCEPTION 'no club was named' USING ERRCODE = '22004';
  END IF;

  -- Owner, co-owner or admin. The owner is checked separately because a club's
  -- owner is not required to hold a `club_members` row.
  SELECT lower(cm.role) INTO v_role
    FROM public.club_members cm
   WHERE cm.club_id = p_club_id AND cm.user_id = v_uid
     AND coalesce(cm.status, 'approved') NOT IN ('banned', 'rejected', 'left');

  IF NOT (EXISTS (SELECT 1 FROM public.clubs c
                   WHERE c.id = p_club_id AND c.owner_id = v_uid)
          OR v_role IN ('owner', 'co_owner', 'admin')) THEN
    RAISE EXCEPTION 'only an owner, co-owner or admin can change the club rules'
      USING ERRCODE = '42501';
  END IF;

  -- 60,000 characters is the page's own cap. Enforced here as well, because a
  -- limit that lives only in a text area is not a limit.
  v_text := left(coalesce(p_rules, ''), 60000);

  -- ONE KEY. Never a read-modify-write of the whole document: everything else
  -- in `settings` is left exactly as the row holds it at the moment of the
  -- write, so a concurrent buy-in change cannot be rolled back by a rules save.
  UPDATE public.clubs c
     SET settings = jsonb_set(
           coalesce(c.settings, '{}'::jsonb), '{rules_text}', to_jsonb(v_text), true)
   WHERE c.id = p_club_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'no club with that id' USING ERRCODE = 'P0002';
  END IF;

  RETURN QUERY
  SELECT c.id, c.settings ->> 'rules_text', c.updated_at
    FROM public.clubs c WHERE c.id = p_club_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_update_table_bomb_settings(p_table_id uuid, p_settings jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid   uuid := auth.uid();
  v_club  uuid;
  v_role  text;
  v_owner boolean := false;
  v_before jsonb;
  v_after  jsonb;
  v_enabled   boolean;
  v_mode      text;
  v_freq      int;
  v_interval  int;
  v_boards    int;
  v_minp      int;
  v_anteBBraw numeric;
  v_anteBB    int;
  v_anteFix   numeric;
  v_variant   text;
  v_button    text;
  v_announce  int;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authenticated');
  END IF;

  SELECT club_id INTO v_club FROM public.tables WHERE id = p_table_id;
  IF v_club IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'table_not_found');
  END IF;

  SELECT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = v_club AND c.owner_id = v_uid)
    INTO v_owner;
  SELECT lower(cm.role) INTO v_role
  FROM public.club_members cm
  WHERE cm.club_id = v_club AND cm.user_id = v_uid
  LIMIT 1;

  IF NOT (v_owner OR v_role IN ('owner', 'co_owner', 'admin')) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;

  -- THE TEMPLATE IS THE ONE AUTHORITY (launch audit 2026-10-05). A table that
  -- belongs to a cash game has these columns written back from the game's
  -- ruleset on every cluster tick, so an edit here was undone within seconds
  -- after wiping the bomb schedule. Refused before anything is written.
  IF EXISTS (
    SELECT 1 FROM public.tables t WHERE t.id = p_table_id AND t.cluster_id IS NOT NULL
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'set_by_the_game_template');
  END IF;

  v_enabled := COALESCE((p_settings ->> 'bomb_pot_enabled')::boolean, false);

  v_mode := lower(COALESCE(p_settings ->> 'bomb_pot_trigger_mode', 'every_n_hands'));
  IF v_mode NOT IN ('every_n_hands', 'once_per_orbit', 'timed', 'bomb_pot_only') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'bad_trigger_mode');
  END IF;

  v_freq := GREATEST(COALESCE((p_settings ->> 'bomb_pot_frequency')::int, 0), 0);
  IF v_enabled AND v_mode = 'every_n_hands' AND v_freq < 1 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'frequency_must_be_at_least_1');
  END IF;

  v_interval := COALESCE((p_settings ->> 'bomb_pot_interval_seconds')::int, 0);
  IF v_enabled AND v_mode = 'timed' AND v_interval < 60 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'interval_must_be_at_least_60s');
  END IF;

  v_boards := LEAST(GREATEST(COALESCE((p_settings ->> 'bomb_pot_board_count')::int, 1), 1), 3);
  v_minp   := LEAST(GREATEST(COALESCE((p_settings ->> 'bomb_pot_min_players')::int, 3), 2), 10);

  -- WHOLE BIG BLINDS. The column is an integer; rounding here rather than on
  -- assignment means the caller is TOLD what was stored (ante_multiplier_rounded
  -- in the return) instead of discovering it later at the table.
  v_anteBBraw := GREATEST(COALESCE((p_settings ->> 'bomb_pot_ante_multiplier')::numeric, 0), 0);
  v_anteBB    := LEAST(round(v_anteBBraw)::int, 100);

  v_anteFix := NULLIF(GREATEST(COALESCE((p_settings ->> 'bomb_pot_ante_fixed')::numeric, 0), 0), 0);

  v_variant := NULLIF(lower(COALESCE(p_settings ->> 'bomb_pot_variant', '')), '');
  IF v_variant IS NOT NULL AND v_variant NOT IN ('nlh', 'plo4', 'plo5', 'plo6') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'bad_variant');
  END IF;

  v_button := lower(COALESCE(p_settings ->> 'bomb_pot_button_policy', 'regular'));
  IF v_button NOT IN ('regular', 'separate') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'bad_button_policy');
  END IF;

  v_announce := GREATEST(COALESCE((p_settings ->> 'bomb_pot_announce_seconds')::int, 0), 0);

  SELECT to_jsonb(t) INTO v_before
  FROM (
    SELECT bomb_pot_enabled, bomb_pot_trigger_mode, bomb_pot_frequency,
           bomb_pot_interval_seconds, bomb_pot_board_count, bomb_pot_min_players,
           bomb_pot_ante_multiplier, bomb_pot_ante_fixed, bomb_pot_variant,
           bomb_pot_button_policy, bomb_pot_announce_seconds, bomb_pot_double_board
    FROM public.tables WHERE id = p_table_id
  ) t;

  UPDATE public.tables SET
    bomb_pot_enabled           = v_enabled,
    bomb_pot_trigger_mode      = CASE WHEN v_enabled THEN v_mode ELSE 'every_n_hands' END,
    bomb_pot_frequency         = CASE WHEN v_enabled THEN v_freq ELSE 0 END,
    bomb_pot_interval_seconds  = CASE WHEN v_enabled AND v_mode = 'timed' THEN 1800 ELSE NULL END,
    bomb_pot_board_count       = CASE WHEN v_enabled THEN v_boards ELSE 1 END,
    bomb_pot_min_players       = CASE WHEN v_enabled THEN v_minp ELSE 3 END,
    bomb_pot_ante_multiplier   = CASE WHEN v_enabled THEN v_anteBB ELSE 0 END,
    bomb_pot_ante_fixed        = CASE WHEN v_enabled THEN v_anteFix ELSE NULL END,
    bomb_pot_variant           = CASE WHEN v_enabled THEN v_variant ELSE NULL END,
    bomb_pot_button_policy     = CASE WHEN v_enabled THEN v_button ELSE 'regular' END,
    bomb_pot_announce_seconds  = CASE WHEN v_enabled AND v_mode = 'timed' AND v_announce > 0
                                      THEN v_announce ELSE NULL END,
    bomb_pot_double_board      = v_enabled AND v_boards >= 2,
    bomb_pot_sched_state       = NULL,
    bomb_pot_next_due_at       = NULL,
    bomb_pot_manual_pending    = false
  WHERE id = p_table_id;

  SELECT to_jsonb(t) INTO v_after
  FROM (
    SELECT bomb_pot_enabled, bomb_pot_trigger_mode, bomb_pot_frequency,
           bomb_pot_interval_seconds, bomb_pot_board_count, bomb_pot_min_players,
           bomb_pot_ante_multiplier, bomb_pot_ante_fixed, bomb_pot_variant,
           bomb_pot_button_policy, bomb_pot_announce_seconds, bomb_pot_double_board
    FROM public.tables WHERE id = p_table_id
  ) t;

  IF v_before IS DISTINCT FROM v_after THEN
    INSERT INTO public.table_settings_changes (table_id, club_id, changed_by, before, after)
    VALUES (p_table_id, v_club, v_uid, v_before, v_after);
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'changed', v_before IS DISTINCT FROM v_after,
    -- Say so when the ante was not stored as asked, rather than letting the
    -- caller find out from the felt.
    'ante_multiplier_rounded', v_anteBBraw IS DISTINCT FROM v_anteBB::numeric,
    'settings', v_after);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_request_manual_bomb_pot(p_table_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_club uuid;
  v_enabled boolean;
  v_role text;
  v_is_owner boolean := false;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authenticated');
  END IF;

  SELECT club_id, bomb_pot_enabled INTO v_club, v_enabled
  FROM public.tables WHERE id = p_table_id;

  IF v_club IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'table_not_found');
  END IF;
  IF v_enabled IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'bomb_pots_disabled');
  END IF;

  SELECT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = v_club AND c.owner_id = v_uid)
    INTO v_is_owner;
  SELECT lower(cm.role) INTO v_role
  FROM public.club_members cm
  WHERE cm.club_id = v_club AND cm.user_id = v_uid
  LIMIT 1;

  IF NOT (v_is_owner OR v_role IN ('owner', 'co_owner', 'admin')) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;

  UPDATE public.tables SET bomb_pot_manual_pending = true WHERE id = p_table_id;
  INSERT INTO public.bomb_pot_manual_requests (table_id, club_id, requested_by)
  VALUES (p_table_id, v_club, v_uid);

  BEGIN
    PERFORM realtime.send(
      jsonb_build_object('table_id', p_table_id, 'requested_by', v_uid),
      'bomb_pot_manual_requested',
      'engine:bomb-requests',
      false
    );
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'fn_request_manual_bomb_pot: realtime.send failed: %', SQLERRM;
  END;

  RETURN jsonb_build_object('ok', true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_launch_table_from_template(p_template_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid  uuid := auth.uid();
  v_club uuid;
  v_new  uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'fn_launch_table_from_template requires an authenticated caller'
      USING ERRCODE = '28000';
  END IF;

  SELECT t.club_id INTO v_club FROM public.tables t
   WHERE t.id = p_template_id AND COALESCE(t.is_template, false) = true LIMIT 1;
  IF v_club IS NULL AND NOT EXISTS (
    SELECT 1 FROM public.tables t
     WHERE t.id = p_template_id AND COALESCE(t.is_template, false) = true) THEN
    RAISE EXCEPTION 'TEMPLATE_NOT_FOUND: % is not a table template', p_template_id;
  END IF;

  IF NOT (
    EXISTS (SELECT 1 FROM public.club_members cm
             WHERE cm.club_id = v_club AND cm.user_id = v_uid
               AND cm.role IN ('owner', 'co_owner', 'admin', 'manager', 'agent'))
    OR EXISTS (SELECT 1 FROM public.clubs c
                WHERE c.id = v_club AND c.owner_id = v_uid)
  ) THEN
    RAISE EXCEPTION 'NOT_CLUB_STAFF: only club staff may launch a table';
  END IF;

  v_new := public.fn_clone_table_row(p_template_id, NULL);
  UPDATE public.tables SET status = 'active', created_by = v_uid WHERE id = v_new;
  RETURN v_new;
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
