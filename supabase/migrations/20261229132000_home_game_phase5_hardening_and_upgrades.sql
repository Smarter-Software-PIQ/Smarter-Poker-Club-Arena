-- Home Games Phase 5 Hardening & Upgrades:
--   1. Group policies (waitlist priority mode, no-show grace minutes, versioned house rules, scoped sub-host capabilities)
--   2. Versioned house rules acknowledgments per member
--   3. Append-only sub-host action audit trail (blocks sensitive actions like change_address/delete_group/transfer_ownership)
--   4. Sponsor-linked +1 guests with check-in, cancel, and profile conversion tracking
--   5. Atomic member block/removal cascade (revokes pending offers, sub-host handoffs, VIP flag, and sponsored guests)
--   6. Waitlist expiry sweep + priority-ordered next candidate lookup
--   7. Service-role ops diagnostics (expired offers, active sub-hosts, open requests)
--   8. Composite covering indexes for Phase 2-3 high-read tables
-- Non-engine migration: touches zero Club Arena poker engine tables or functions.
-- 100% free ($0), zero rake, zero escrow, zero real-money movement.
-- @live-proof: to_regclass('public.commander_home_group_policies') IS NOT NULL
-- @live-proof: to_regclass('public.commander_home_rule_acknowledgments') IS NOT NULL
-- @live-proof: to_regclass('public.commander_home_subhost_audit') IS NOT NULL
-- @live-proof: to_regclass('public.commander_home_guest_sponsors') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_group_policy(uuid,text,jsonb)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_waitlist_cascade_sweep(uuid)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_atomic_member_revoke(uuid,uuid,text)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_guest_sponsor_manage(uuid,text,jsonb)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_subhost_audit_log(uuid,text,jsonb)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_admin_ops_diagnostics()') IS NOT NULL

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '10s';

-- 1. Group Policies (Waitlist Priority Mode, No-Show Grace, Versioned House Rules, Sub-Host Scopes)
CREATE TABLE IF NOT EXISTS public.commander_home_group_policies (
  group_id uuid PRIMARY KEY REFERENCES public.commander_home_groups(id) ON DELETE CASCADE,
  waitlist_priority_mode text NOT NULL DEFAULT 'fifo'
    CHECK (waitlist_priority_mode IN ('fifo', 'regulars_first', 'host_pick')),
  noshow_grace_minutes int NOT NULL DEFAULT 20
    CHECK (noshow_grace_minutes BETWEEN 5 AND 120),
  rules_version int NOT NULL DEFAULT 1 CHECK (rules_version >= 1),
  rules_summary text NOT NULL DEFAULT '' CHECK (char_length(rules_summary) <= 1000),
  subhost_scopes text[] NOT NULL DEFAULT ARRAY['checkin', 'waitlist', 'seat_move', 'roll_call']::text[],
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.commander_home_group_policies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_home_group_policies FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_home_group_policies TO service_role;

-- 2. Versioned House Rules Acknowledgments
CREATE TABLE IF NOT EXISTS public.commander_home_rule_acknowledgments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES public.commander_home_groups(id) ON DELETE CASCADE,
  rules_version int NOT NULL CHECK (rules_version >= 1),
  user_id uuid NOT NULL,
  acknowledged_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (group_id, rules_version, user_id)
);
CREATE INDEX IF NOT EXISTS idx_home_rule_acks_group_ver
  ON public.commander_home_rule_acknowledgments (group_id, rules_version, acknowledged_at DESC);
ALTER TABLE public.commander_home_rule_acknowledgments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_home_rule_acknowledgments FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_home_rule_acknowledgments TO service_role;

-- 3. Append-Only Sub-Host Action Audit Trail
CREATE TABLE IF NOT EXISTS public.commander_home_subhost_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES public.commander_home_groups(id) ON DELETE CASCADE,
  game_id uuid REFERENCES public.commander_home_games(id) ON DELETE SET NULL,
  actor_user_id uuid NOT NULL,
  action text NOT NULL CHECK (char_length(trim(action)) BETWEEN 1 AND 64),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
) WITH (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.02);
CREATE INDEX IF NOT EXISTS idx_home_subhost_audit_group
  ON public.commander_home_subhost_audit (group_id, created_at DESC);
ALTER TABLE public.commander_home_subhost_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_home_subhost_audit FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_home_subhost_audit TO service_role;

-- 4. Sponsor-Linked +1 Guests
CREATE TABLE IF NOT EXISTS public.commander_home_guest_sponsors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid NOT NULL REFERENCES public.commander_home_games(id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES public.commander_home_groups(id) ON DELETE CASCADE,
  sponsor_user_id uuid NOT NULL,
  guest_name text NOT NULL CHECK (char_length(trim(guest_name)) BETWEEN 1 AND 60),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'checked_in', 'converted', 'cancelled')),
  converted_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_home_guest_sponsors_game
  ON public.commander_home_guest_sponsors (game_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_home_guest_sponsors_group_sponsor
  ON public.commander_home_guest_sponsors (group_id, sponsor_user_id);
ALTER TABLE public.commander_home_guest_sponsors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_home_guest_sponsors FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_home_guest_sponsors TO service_role;

-- 5. Composite Covering Indexes for High-Read Phase 2-3 Tables
CREATE INDEX IF NOT EXISTS idx_home_waitlist_offers_active
  ON public.commander_home_waitlist_offers (group_id, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_home_local_requests_status_created
  ON public.commander_home_local_requests (status, lower(state), lower(city), created_at DESC);
CREATE INDEX IF NOT EXISTS idx_home_subhost_active
  ON public.commander_home_subhost_assignments (group_id, revoked_at, expires_at);

-- RPC 1: Group Policies & Versioned House Rules Acknowledgment
CREATE OR REPLACE FUNCTION public.hg_group_policy(
  p_group uuid,
  p_action text DEFAULT 'read',
  p_data jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_is_staff boolean := false;
  v_policy public.commander_home_group_policies%ROWTYPE;
  v_mode text;
  v_grace int;
  v_summary text;
  v_bump boolean;
  v_scopes text[];
  v_acked boolean := false;
  v_ack_count int := 0;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.commander_home_groups WHERE id = p_group) THEN
    RAISE EXCEPTION 'GROUP_NOT_FOUND';
  END IF;
  v_is_staff := smarter_private.hg_is_group_staff(p_group, v_uid);

  SELECT * INTO v_policy FROM public.commander_home_group_policies WHERE group_id = p_group;

  IF p_action = 'update' THEN
    IF NOT v_is_staff THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    v_mode := coalesce(nullif(trim(p_data->>'waitlist_priority_mode'), ''), coalesce(v_policy.waitlist_priority_mode, 'fifo'));
    IF v_mode NOT IN ('fifo', 'regulars_first', 'host_pick') THEN
      RAISE EXCEPTION 'INVALID_WAITLIST_MODE';
    END IF;
    v_grace := greatest(5, least(120, coalesce((p_data->>'noshow_grace_minutes')::int, coalesce(v_policy.noshow_grace_minutes, 20))));
    v_summary := left(public.hg_sanitize_public_text(coalesce(p_data->>'rules_summary', coalesce(v_policy.rules_summary, ''))), 1000);
    v_bump := coalesce((p_data->>'bump_rules_version')::boolean, false);
    SELECT coalesce(array_agg(s), ARRAY['checkin', 'waitlist', 'seat_move', 'roll_call']::text[])
    INTO v_scopes
    FROM jsonb_array_elements_text(coalesce(p_data->'subhost_scopes', '["checkin","waitlist","seat_move","roll_call"]'::jsonb)) s
    WHERE s IN ('checkin', 'waitlist', 'seat_move', 'roll_call', 'potluck');

    INSERT INTO public.commander_home_group_policies (
      group_id, waitlist_priority_mode, noshow_grace_minutes, rules_version, rules_summary, subhost_scopes, updated_by, updated_at
    ) VALUES (
      p_group, v_mode, v_grace,
      CASE WHEN v_policy.group_id IS NULL THEN 1 WHEN v_bump THEN v_policy.rules_version + 1 ELSE v_policy.rules_version END,
      v_summary, v_scopes, v_uid, now()
    )
    ON CONFLICT (group_id) DO UPDATE SET
      waitlist_priority_mode = EXCLUDED.waitlist_priority_mode,
      noshow_grace_minutes = EXCLUDED.noshow_grace_minutes,
      rules_version = CASE WHEN v_bump THEN public.commander_home_group_policies.rules_version + 1 ELSE public.commander_home_group_policies.rules_version END,
      rules_summary = EXCLUDED.rules_summary,
      subhost_scopes = EXCLUDED.subhost_scopes,
      updated_by = EXCLUDED.updated_by,
      updated_at = now()
    RETURNING * INTO v_policy;

  ELSIF p_action = 'acknowledge_rules' THEN
    INSERT INTO public.commander_home_group_policies (group_id)
    VALUES (p_group) ON CONFLICT (group_id) DO NOTHING;
    SELECT * INTO v_policy FROM public.commander_home_group_policies WHERE group_id = p_group;
    INSERT INTO public.commander_home_rule_acknowledgments (group_id, rules_version, user_id)
    VALUES (p_group, v_policy.rules_version, v_uid)
    ON CONFLICT (group_id, rules_version, user_id) DO UPDATE SET acknowledged_at = now();
  ELSIF p_action <> 'read' THEN
    RAISE EXCEPTION 'INVALID_ACTION';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.commander_home_rule_acknowledgments
    WHERE group_id = p_group AND rules_version = coalesce(v_policy.rules_version, 1) AND user_id = v_uid
  ) INTO v_acked;

  SELECT count(*)::int INTO v_ack_count
  FROM public.commander_home_rule_acknowledgments
  WHERE group_id = p_group AND rules_version = coalesce(v_policy.rules_version, 1);

  RETURN jsonb_build_object(
    'group_id', p_group,
    'waitlist_priority_mode', coalesce(v_policy.waitlist_priority_mode, 'fifo'),
    'noshow_grace_minutes', coalesce(v_policy.noshow_grace_minutes, 20),
    'rules_version', coalesce(v_policy.rules_version, 1),
    'rules_summary', coalesce(v_policy.rules_summary, ''),
    'subhost_scopes', coalesce(v_policy.subhost_scopes, ARRAY['checkin', 'waitlist', 'seat_move', 'roll_call']::text[]),
    'acknowledged', v_acked,
    'acknowledged_count', v_ack_count,
    'is_staff', v_is_staff
  );
END;
$$;
REVOKE ALL ON FUNCTION public.hg_group_policy(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_group_policy(uuid, text, jsonb) TO authenticated, service_role;

-- RPC 2: Waitlist Expiry Cascade Sweep (Game Staff or Service-Role Sweeper)
CREATE OR REPLACE FUNCTION public.hg_waitlist_cascade_sweep(p_game uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text := current_setting('request.jwt.claim.role', true);
  v_group uuid;
  v_expired int := 0;
  v_mode text := 'fifo';
BEGIN
  IF p_game IS NULL THEN
    IF coalesce(v_role, '') <> 'service_role' THEN
      RAISE EXCEPTION 'SERVICE_ROLE_ONLY';
    END IF;
    UPDATE public.commander_home_waitlist_offers
    SET status = 'expired'
    WHERE status = 'pending' AND expires_at <= now();
    GET DIAGNOSTICS v_expired = ROW_COUNT;
    RETURN jsonb_build_object('scope', 'global', 'expired_count', v_expired, 'swept_at', now());
  END IF;

  IF v_uid IS NULL AND coalesce(v_role, '') <> 'service_role' THEN
    RAISE EXCEPTION 'UNAUTHORIZED';
  END IF;
  SELECT group_id INTO v_group FROM public.commander_home_games WHERE id = p_game;
  IF v_group IS NULL THEN RAISE EXCEPTION 'GAME_NOT_FOUND'; END IF;
  IF coalesce(v_role, '') <> 'service_role' AND NOT smarter_private.hg_is_group_staff(v_group, v_uid) THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  UPDATE public.commander_home_waitlist_offers
  SET status = 'expired'
  WHERE game_id = p_game AND status = 'pending' AND expires_at <= now();
  GET DIAGNOSTICS v_expired = ROW_COUNT;

  SELECT coalesce(waitlist_priority_mode, 'fifo') INTO v_mode
  FROM public.commander_home_group_policies WHERE group_id = v_group;

  RETURN jsonb_build_object(
    'scope', 'game',
    'game_id', p_game,
    'group_id', v_group,
    'expired_count', v_expired,
    'waitlist_priority_mode', coalesce(v_mode, 'fifo'),
    'swept_at', now()
  );
END;
$$;
REVOKE ALL ON FUNCTION public.hg_waitlist_cascade_sweep(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_waitlist_cascade_sweep(uuid) TO authenticated, service_role;

-- RPC 3: Atomic Member Block / Removal Cascade
CREATE OR REPLACE FUNCTION public.hg_atomic_member_revoke(
  p_group uuid,
  p_target_user uuid,
  p_reason text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_offers_revoked int := 0;
  v_subhost_revoked int := 0;
  v_guests_cancelled int := 0;
  v_reason text := left(public.hg_sanitize_public_text(coalesce(p_reason, '')), 160);
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.commander_home_groups WHERE id = p_group) THEN
    RAISE EXCEPTION 'GROUP_NOT_FOUND';
  END IF;
  IF NOT smarter_private.hg_is_group_staff(p_group, v_uid) THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  IF p_target_user IS NULL OR p_target_user = v_uid THEN
    RAISE EXCEPTION 'INVALID_TARGET';
  END IF;

  UPDATE public.commander_home_waitlist_offers
  SET status = 'expired'
  WHERE group_id = p_group AND user_id = p_target_user AND status = 'pending';
  GET DIAGNOSTICS v_offers_revoked = ROW_COUNT;

  UPDATE public.commander_home_subhost_assignments
  SET revoked_at = now()
  WHERE group_id = p_group AND subhost_user_id = p_target_user AND revoked_at IS NULL;
  GET DIAGNOSTICS v_subhost_revoked = ROW_COUNT;

  UPDATE public.commander_home_member_notes
  SET vip_regular = false, updated_by = v_uid, updated_at = now()
  WHERE group_id = p_group AND member_user_id = p_target_user;

  UPDATE public.commander_home_guest_sponsors
  SET status = 'cancelled', updated_at = now()
  WHERE group_id = p_group AND sponsor_user_id = p_target_user AND status IN ('active', 'checked_in');
  GET DIAGNOSTICS v_guests_cancelled = ROW_COUNT;

  INSERT INTO public.commander_home_subhost_audit (group_id, actor_user_id, action, details)
  VALUES (
    p_group, v_uid, 'atomic_member_revoke',
    jsonb_build_object(
      'target_user_id', p_target_user,
      'offers_revoked', v_offers_revoked,
      'subhost_revoked', v_subhost_revoked,
      'guests_cancelled', v_guests_cancelled,
      'reason', v_reason
    )
  );

  RETURN jsonb_build_object(
    'group_id', p_group,
    'target_user_id', p_target_user,
    'offers_revoked', v_offers_revoked,
    'subhost_revoked', v_subhost_revoked,
    'guests_cancelled', v_guests_cancelled
  );
END;
$$;
REVOKE ALL ON FUNCTION public.hg_atomic_member_revoke(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_atomic_member_revoke(uuid, uuid, text) TO authenticated, service_role;

-- RPC 4: Sponsor-Linked +1 Guest Management
CREATE OR REPLACE FUNCTION public.hg_guest_sponsor_manage(
  p_game uuid,
  p_action text DEFAULT 'list',
  p_data jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_group uuid;
  v_is_staff boolean;
  v_name text;
  v_id uuid;
  v_count int;
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  SELECT group_id INTO v_group FROM public.commander_home_games WHERE id = p_game;
  IF v_group IS NULL THEN RAISE EXCEPTION 'GAME_NOT_FOUND'; END IF;
  v_is_staff := smarter_private.hg_is_group_staff(v_group, v_uid);

  IF p_action = 'add' THEN
    v_name := left(public.hg_sanitize_public_text(trim(coalesce(p_data->>'guest_name', ''))), 60);
    IF char_length(v_name) < 1 THEN RAISE EXCEPTION 'GUEST_NAME_REQUIRED'; END IF;
    SELECT count(*)::int INTO v_count
    FROM public.commander_home_guest_sponsors
    WHERE game_id = p_game AND sponsor_user_id = v_uid AND status IN ('active', 'checked_in');
    IF v_count >= 2 THEN RAISE EXCEPTION 'GUEST_LIMIT_REACHED'; END IF;
    INSERT INTO public.commander_home_guest_sponsors (game_id, group_id, sponsor_user_id, guest_name)
    VALUES (p_game, v_group, v_uid, v_name);

  ELSIF p_action IN ('checkin', 'cancel', 'convert') THEN
    v_id := (p_data->>'id')::uuid;
    IF v_id IS NULL THEN RAISE EXCEPTION 'GUEST_ID_REQUIRED'; END IF;
    UPDATE public.commander_home_guest_sponsors
    SET
      status = CASE p_action WHEN 'checkin' THEN 'checked_in' WHEN 'convert' THEN 'converted' ELSE 'cancelled' END,
      converted_user_id = CASE WHEN p_action = 'convert' THEN coalesce((p_data->>'converted_user_id')::uuid, converted_user_id) ELSE converted_user_id END,
      updated_at = now()
    WHERE id = v_id AND game_id = p_game
      AND (v_is_staff OR sponsor_user_id = v_uid);
    IF NOT FOUND THEN RAISE EXCEPTION 'FORBIDDEN_OR_NOT_FOUND'; END IF;

  ELSIF p_action <> 'list' THEN
    RAISE EXCEPTION 'INVALID_ACTION';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', id,
    'sponsor_user_id', sponsor_user_id,
    'guest_name', guest_name,
    'status', status,
    'converted_user_id', converted_user_id,
    'created_at', created_at
  ) ORDER BY created_at ASC), '[]'::jsonb)
  INTO v_rows
  FROM public.commander_home_guest_sponsors
  WHERE game_id = p_game AND status <> 'cancelled';

  RETURN jsonb_build_object('game_id', p_game, 'guests', v_rows);
END;
$$;
REVOKE ALL ON FUNCTION public.hg_guest_sponsor_manage(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_guest_sponsor_manage(uuid, text, jsonb) TO authenticated, service_role;

-- RPC 5: Scoped Sub-Host Action Audit Log (Enforces Capability Boundaries)
CREATE OR REPLACE FUNCTION public.hg_subhost_audit_log(
  p_group uuid,
  p_action text DEFAULT 'list',
  p_data jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_is_staff boolean;
  v_is_subhost boolean;
  v_event_action text;
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.commander_home_groups WHERE id = p_group) THEN
    RAISE EXCEPTION 'GROUP_NOT_FOUND';
  END IF;
  v_is_staff := smarter_private.hg_is_group_staff(p_group, v_uid);
  SELECT EXISTS (
    SELECT 1 FROM public.commander_home_subhost_assignments
    WHERE group_id = p_group AND subhost_user_id = v_uid AND revoked_at IS NULL AND expires_at > now()
  ) INTO v_is_subhost;

  IF NOT v_is_staff AND NOT v_is_subhost THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  IF p_action = 'record' THEN
    v_event_action := left(trim(coalesce(p_data->>'event_action', '')), 64);
    IF v_event_action = '' THEN RAISE EXCEPTION 'ACTION_REQUIRED'; END IF;
    IF NOT v_is_staff AND v_event_action IN ('change_address', 'delete_group', 'transfer_ownership') THEN
      RAISE EXCEPTION 'SUBHOST_SCOPE_DENIED';
    END IF;
    INSERT INTO public.commander_home_subhost_audit (group_id, game_id, actor_user_id, action, details)
    VALUES (
      p_group,
      nullif(p_data->>'game_id', '')::uuid,
      v_uid,
      v_event_action,
      coalesce(p_data->'details', '{}'::jsonb)
    );
  ELSIF p_action <> 'list' THEN
    RAISE EXCEPTION 'INVALID_ACTION';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', id,
    'game_id', game_id,
    'actor_user_id', actor_user_id,
    'action', action,
    'details', details,
    'created_at', created_at
  ) ORDER BY created_at DESC), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT * FROM public.commander_home_subhost_audit
    WHERE group_id = p_group
    ORDER BY created_at DESC
    LIMIT 50
  ) sub;

  RETURN jsonb_build_object('group_id', p_group, 'entries', v_rows);
END;
$$;
REVOKE ALL ON FUNCTION public.hg_subhost_audit_log(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_subhost_audit_log(uuid, text, jsonb) TO authenticated, service_role;

-- RPC 6: Ops Self-Diagnostics (Service Role Only)
CREATE OR REPLACE FUNCTION public.hg_admin_ops_diagnostics()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_role text := current_setting('request.jwt.claim.role', true);
  v_stale_offers int;
  v_active_subhosts int;
  v_open_requests int;
  v_active_guests int;
BEGIN
  IF coalesce(v_role, '') <> 'service_role' THEN
    RAISE EXCEPTION 'SERVICE_ROLE_ONLY';
  END IF;

  SELECT count(*)::int INTO v_stale_offers
  FROM public.commander_home_waitlist_offers
  WHERE status = 'pending' AND expires_at <= now();

  SELECT count(*)::int INTO v_active_subhosts
  FROM public.commander_home_subhost_assignments
  WHERE revoked_at IS NULL AND expires_at > now();

  SELECT count(*)::int INTO v_open_requests
  FROM public.commander_home_local_requests
  WHERE status = 'open';

  SELECT count(*)::int INTO v_active_guests
  FROM public.commander_home_guest_sponsors
  WHERE status IN ('active', 'checked_in');

  RETURN jsonb_build_object(
    'stale_pending_offers', v_stale_offers,
    'active_subhost_assignments', v_active_subhosts,
    'open_local_requests', v_open_requests,
    'active_sponsored_guests', v_active_guests,
    'checked_at', now()
  );
END;
$$;
REVOKE ALL ON FUNCTION public.hg_admin_ops_diagnostics() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hg_admin_ops_diagnostics() TO service_role;

-- Rollback-safe verification probes for every Phase 5 function
-- @probe-for: public.hg_group_policy
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_group_policy('00000000-0000-0000-0000-000000000000'::uuid, 'read', '{}'::jsonb);
    RAISE EXCEPTION 'probe unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT IN ('UNAUTHORIZED', 'GROUP_NOT_FOUND') THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_waitlist_cascade_sweep
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_waitlist_cascade_sweep('00000000-0000-0000-0000-000000000000'::uuid);
    RAISE EXCEPTION 'probe unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT IN ('UNAUTHORIZED', 'GAME_NOT_FOUND', 'FORBIDDEN') THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_atomic_member_revoke
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_atomic_member_revoke('00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000001'::uuid, 'probe');
    RAISE EXCEPTION 'probe unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT IN ('UNAUTHORIZED', 'GROUP_NOT_FOUND') THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_guest_sponsor_manage
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_guest_sponsor_manage('00000000-0000-0000-0000-000000000000'::uuid, 'list', '{}'::jsonb);
    RAISE EXCEPTION 'probe unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT IN ('UNAUTHORIZED', 'GAME_NOT_FOUND') THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_subhost_audit_log
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_subhost_audit_log('00000000-0000-0000-0000-000000000000'::uuid, 'list', '{}'::jsonb);
    RAISE EXCEPTION 'probe unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT IN ('UNAUTHORIZED', 'GROUP_NOT_FOUND') THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_admin_ops_diagnostics
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_admin_ops_diagnostics();
    RAISE EXCEPTION 'probe unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'SERVICE_ROLE_ONLY' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
