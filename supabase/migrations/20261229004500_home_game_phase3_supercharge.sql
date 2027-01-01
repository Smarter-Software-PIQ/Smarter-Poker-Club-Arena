-- Home Games Phase 3 Supercharge: potluck coordinator, host-only member notes & VIP regular waves,
-- 1-night sub-host desk handoff, city game-request board with server-side PII sanitization,
-- waitlist auto-offer 30-minute countdown, member self-exit, and channel-to-seat cohort telemetry.
-- Non-engine migration: touches zero Club Arena poker engine tables or functions.
-- 100% free ($0), zero rake, zero escrow, zero real-money movement.
-- @live-proof: to_regclass('public.commander_home_potluck_items') IS NOT NULL
-- @live-proof: to_regclass('public.commander_home_member_notes') IS NOT NULL
-- @live-proof: to_regclass('public.commander_home_subhost_assignments') IS NOT NULL
-- @live-proof: to_regclass('public.commander_home_local_requests') IS NOT NULL
-- @live-proof: to_regclass('public.commander_home_waitlist_offers') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_sanitize_public_text(text)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_potluck_manage(uuid,text,jsonb)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_member_private_note(uuid,text,jsonb)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_subhost_handoff(uuid,text,jsonb)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_local_game_requests(text,jsonb)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_waitlist_offer(uuid,text,jsonb)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_member_self_exit(uuid)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_admin_channel_cohorts(integer)') IS NOT NULL

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '10s';

-- 1. Potluck / Supplies Coordinator ("Who's Bringing What")
CREATE TABLE IF NOT EXISTS public.commander_home_potluck_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid NOT NULL REFERENCES public.commander_home_games(id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES public.commander_home_groups(id) ON DELETE CASCADE,
  label text NOT NULL CHECK (char_length(trim(label)) BETWEEN 1 AND 60),
  claimed_by uuid,
  claimed_name text,
  claimed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_home_potluck_game ON public.commander_home_potluck_items (game_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_home_potluck_group ON public.commander_home_potluck_items (group_id);
ALTER TABLE public.commander_home_potluck_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_home_potluck_items FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_home_potluck_items TO service_role;

-- 2. Private Host-Only Member Notes, Tags & Regulars-First VIP Flag
CREATE TABLE IF NOT EXISTS public.commander_home_member_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES public.commander_home_groups(id) ON DELETE CASCADE,
  member_user_id uuid NOT NULL,
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 280),
  tags text[] NOT NULL DEFAULT ARRAY[]::text[],
  vip_regular boolean NOT NULL DEFAULT false,
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (group_id, member_user_id)
);
CREATE INDEX IF NOT EXISTS idx_home_member_notes_group ON public.commander_home_member_notes (group_id);
ALTER TABLE public.commander_home_member_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_home_member_notes FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_home_member_notes TO service_role;

-- 3. One-Night Sub-Host Desk Handoff
CREATE TABLE IF NOT EXISTS public.commander_home_subhost_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid NOT NULL REFERENCES public.commander_home_games(id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES public.commander_home_groups(id) ON DELETE CASCADE,
  subhost_user_id uuid NOT NULL,
  assigned_by uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (game_id, subhost_user_id)
);
CREATE INDEX IF NOT EXISTS idx_home_subhost_game ON public.commander_home_subhost_assignments (game_id);
CREATE INDEX IF NOT EXISTS idx_home_subhost_group ON public.commander_home_subhost_assignments (group_id);
ALTER TABLE public.commander_home_subhost_assignments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_home_subhost_assignments FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_home_subhost_assignments TO service_role;

-- 4. City/Area "Looking For A Game" Player Request Board
CREATE TABLE IF NOT EXISTS public.commander_home_local_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  city text NOT NULL CHECK (char_length(trim(city)) BETWEEN 2 AND 80),
  state text NOT NULL CHECK (char_length(trim(state)) BETWEEN 2 AND 40),
  game_type text NOT NULL DEFAULT 'NLH' CHECK (char_length(trim(game_type)) BETWEEN 1 AND 32),
  stakes text NOT NULL DEFAULT 'Friendly' CHECK (char_length(trim(stakes)) BETWEEN 1 AND 40),
  preferred_day text NOT NULL DEFAULT 'Friday' CHECK (char_length(trim(preferred_day)) BETWEEN 1 AND 24),
  notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 200),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_home_local_requests_area ON public.commander_home_local_requests (lower(state), lower(city), created_at DESC);
ALTER TABLE public.commander_home_local_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commander_home_local_requests SET (autovacuum_vacuum_scale_factor = 0.02, autovacuum_analyze_scale_factor = 0.01);
REVOKE ALL ON TABLE public.commander_home_local_requests FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_home_local_requests TO service_role;

-- 5. Waitlist Auto-Offer 30-Minute Countdown
CREATE TABLE IF NOT EXISTS public.commander_home_waitlist_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid NOT NULL REFERENCES public.commander_home_games(id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES public.commander_home_groups(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  offered_by uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'claimed', 'declined', 'expired')),
  responded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_home_waitlist_offers_game ON public.commander_home_waitlist_offers (game_id, status, expires_at DESC);
CREATE INDEX IF NOT EXISTS idx_home_waitlist_offers_group ON public.commander_home_waitlist_offers (group_id);
ALTER TABLE public.commander_home_waitlist_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commander_home_waitlist_offers SET (autovacuum_vacuum_scale_factor = 0.02, autovacuum_analyze_scale_factor = 0.01);
REVOKE ALL ON TABLE public.commander_home_waitlist_offers FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_home_waitlist_offers TO service_role;

-- RPC 1: Server-side privacy sanitizer for public Home Games text
CREATE OR REPLACE FUNCTION public.hg_sanitize_public_text(p_text text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_out text := coalesce(p_text, '');
BEGIN
  -- Strip Google/Apple Maps links
  v_out := regexp_replace(v_out, 'https?://[^\s]*(maps\.google|goo\.gl/maps|maps\.apple|waze\.com)[^\s]*', '[private location redacted]', 'gi');
  -- Strip street addresses (number + street name + suffix)
  v_out := regexp_replace(v_out, '\m\d{1,6}\s+[A-Za-z0-9.\-'' ]{2,40}\s+(street|st\.?|avenue|ave\.?|road|rd\.?|drive|dr\.?|lane|ln\.?|court|ct\.?|boulevard|blvd\.?|way|circle|cir\.?|place|pl\.?|terrace|ter\.?|parkway|pkwy\.?)\M', '[private address redacted]', 'gi');
  -- Strip apartment / unit numbers
  v_out := regexp_replace(v_out, '\m(apt|apartment|unit|suite|ste|#)\s*[A-Za-z0-9\-]{1,10}\M', '[unit redacted]', 'gi');
  -- Strip raw phone numbers
  v_out := regexp_replace(v_out, '(\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}', '[contact redacted]', 'g');
  RETURN trim(v_out);
END;
$$;
REVOKE ALL ON FUNCTION public.hg_sanitize_public_text(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_sanitize_public_text(text) TO authenticated, service_role;

-- RPC 2: Potluck / Supplies Coordinator
CREATE OR REPLACE FUNCTION public.hg_potluck_manage(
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
  v_is_staff boolean := false;
  v_is_member boolean := false;
  v_item_id uuid;
  v_label text;
  v_name text;
  v_items jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  SELECT group_id INTO v_group FROM public.commander_home_games WHERE id = p_game;
  IF v_group IS NULL THEN RAISE EXCEPTION 'GAME_NOT_FOUND'; END IF;

  v_is_staff := smarter_private.hg_is_group_staff(v_group, v_uid);
  v_is_member := v_is_staff OR EXISTS (
    SELECT 1 FROM public.commander_home_members m
    WHERE m.group_id = v_group AND m.user_id = v_uid AND m.status = 'approved' AND m.banned_at IS NULL
  ) OR EXISTS (
    SELECT 1 FROM public.commander_home_rsvps r
    WHERE r.game_id = p_game AND r.user_id = v_uid AND r.response IN ('yes', 'going', 'waitlist')
  );
  IF NOT v_is_member THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;

  IF p_action = 'add' THEN
    IF NOT v_is_staff THEN RAISE EXCEPTION 'HOST_ONLY'; END IF;
    v_label := left(public.hg_sanitize_public_text(coalesce(p_data->>'label', '')), 60);
    IF char_length(v_label) < 1 THEN RAISE EXCEPTION 'INVALID_LABEL'; END IF;
    INSERT INTO public.commander_home_potluck_items (game_id, group_id, label)
    VALUES (p_game, v_group, v_label);
  ELSIF p_action = 'claim' THEN
    v_item_id := nullif(p_data->>'item_id', '')::uuid;
    v_name := left(trim(coalesce(p_data->>'player_name', 'Regular')), 60);
    UPDATE public.commander_home_potluck_items
    SET claimed_by = v_uid, claimed_name = nullif(v_name, ''), claimed_at = now()
    WHERE id = v_item_id AND game_id = p_game AND (claimed_by IS NULL OR claimed_by = v_uid);
  ELSIF p_action = 'unclaim' THEN
    v_item_id := nullif(p_data->>'item_id', '')::uuid;
    UPDATE public.commander_home_potluck_items
    SET claimed_by = NULL, claimed_name = NULL, claimed_at = NULL
    WHERE id = v_item_id AND game_id = p_game AND (claimed_by = v_uid OR v_is_staff);
  ELSIF p_action = 'remove' THEN
    IF NOT v_is_staff THEN RAISE EXCEPTION 'HOST_ONLY'; END IF;
    v_item_id := nullif(p_data->>'item_id', '')::uuid;
    DELETE FROM public.commander_home_potluck_items WHERE id = v_item_id AND game_id = p_game;
  ELSIF p_action <> 'list' THEN
    RAISE EXCEPTION 'UNKNOWN_ACTION';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', i.id,
    'label', i.label,
    'claimed_by', i.claimed_by,
    'claimed_name', i.claimed_name,
    'claimed_at', i.claimed_at
  ) ORDER BY i.created_at ASC), '[]'::jsonb)
  INTO v_items
  FROM public.commander_home_potluck_items i
  WHERE i.game_id = p_game;

  RETURN jsonb_build_object('ok', true, 'items', v_items);
END;
$$;
REVOKE ALL ON FUNCTION public.hg_potluck_manage(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_potluck_manage(uuid, text, jsonb) TO authenticated, service_role;

-- RPC 3: Host-Only Private Member Notes, Tags & Regulars-First VIP Flag
CREATE OR REPLACE FUNCTION public.hg_member_private_note(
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
  v_target uuid;
  v_note text;
  v_tags text[];
  v_vip boolean;
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  IF NOT smarter_private.hg_is_group_staff(p_group, v_uid) THEN RAISE EXCEPTION 'HOST_ONLY'; END IF;

  IF p_action = 'upsert' THEN
    v_target := nullif(p_data->>'member_user_id', '')::uuid;
    IF v_target IS NULL THEN RAISE EXCEPTION 'INVALID_MEMBER'; END IF;
    v_note := left(trim(coalesce(p_data->>'note', '')), 280);
    v_vip := coalesce((p_data->>'vip_regular')::boolean, false);
    SELECT coalesce(array_agg(left(trim(x), 32)), ARRAY[]::text[])
    INTO v_tags
    FROM jsonb_array_elements_text(coalesce(p_data->'tags', '[]'::jsonb)) AS t(x)
    WHERE char_length(trim(x)) > 0;

    INSERT INTO public.commander_home_member_notes (group_id, member_user_id, note, tags, vip_regular, updated_by, updated_at)
    VALUES (p_group, v_target, v_note, coalesce(v_tags, ARRAY[]::text[]), v_vip, v_uid, now())
    ON CONFLICT (group_id, member_user_id) DO UPDATE SET
      note = EXCLUDED.note,
      tags = EXCLUDED.tags,
      vip_regular = EXCLUDED.vip_regular,
      updated_by = EXCLUDED.updated_by,
      updated_at = now();
  ELSIF p_action <> 'list' THEN
    RAISE EXCEPTION 'UNKNOWN_ACTION';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'member_user_id', n.member_user_id,
    'note', n.note,
    'tags', n.tags,
    'vip_regular', n.vip_regular,
    'updated_at', n.updated_at
  )), '[]'::jsonb)
  INTO v_rows
  FROM public.commander_home_member_notes n
  WHERE n.group_id = p_group;

  RETURN jsonb_build_object('ok', true, 'notes', v_rows);
END;
$$;
REVOKE ALL ON FUNCTION public.hg_member_private_note(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_member_private_note(uuid, text, jsonb) TO authenticated, service_role;

-- RPC 4: One-Night Sub-Host Desk Handoff
CREATE OR REPLACE FUNCTION public.hg_subhost_handoff(
  p_game uuid,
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
  v_group uuid;
  v_sub uuid;
  v_hours int;
  v_active jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  SELECT group_id INTO v_group FROM public.commander_home_games WHERE id = p_game;
  IF v_group IS NULL THEN RAISE EXCEPTION 'GAME_NOT_FOUND'; END IF;
  IF NOT smarter_private.hg_is_group_staff(v_group, v_uid) THEN RAISE EXCEPTION 'HOST_ONLY'; END IF;

  IF p_action = 'assign' THEN
    v_sub := nullif(p_data->>'subhost_user_id', '')::uuid;
    IF v_sub IS NULL OR v_sub = v_uid THEN RAISE EXCEPTION 'INVALID_SUBHOST'; END IF;
    v_hours := greatest(2, least(24, coalesce((p_data->>'hours')::int, 12)));

    INSERT INTO public.commander_home_subhost_assignments (game_id, group_id, subhost_user_id, assigned_by, expires_at, revoked_at)
    VALUES (p_game, v_group, v_sub, v_uid, now() + make_interval(hours => v_hours), NULL)
    ON CONFLICT (game_id, subhost_user_id) DO UPDATE SET
      assigned_by = EXCLUDED.assigned_by,
      expires_at = EXCLUDED.expires_at,
      revoked_at = NULL;

    INSERT INTO public.commander_home_audit_log (group_id, actor_id, target_type, target_id, action, metadata)
    VALUES (v_group, v_uid, 'game', p_game, 'subhost.assigned', jsonb_build_object('subhost_user_id', v_sub, 'hours', v_hours));
  ELSIF p_action = 'revoke' THEN
    v_sub := nullif(p_data->>'subhost_user_id', '')::uuid;
    UPDATE public.commander_home_subhost_assignments
    SET revoked_at = now()
    WHERE game_id = p_game AND (v_sub IS NULL OR subhost_user_id = v_sub) AND revoked_at IS NULL;

    INSERT INTO public.commander_home_audit_log (group_id, actor_id, target_type, target_id, action, metadata)
    VALUES (v_group, v_uid, 'game', p_game, 'subhost.revoked', jsonb_build_object('subhost_user_id', v_sub));
  ELSIF p_action <> 'read' THEN
    RAISE EXCEPTION 'UNKNOWN_ACTION';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'subhost_user_id', s.subhost_user_id,
    'expires_at', s.expires_at,
    'assigned_by', s.assigned_by
  )), '[]'::jsonb)
  INTO v_active
  FROM public.commander_home_subhost_assignments s
  WHERE s.game_id = p_game AND s.revoked_at IS NULL AND s.expires_at > now();

  RETURN jsonb_build_object('ok', true, 'active_subhosts', v_active);
END;
$$;
REVOKE ALL ON FUNCTION public.hg_subhost_handoff(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_subhost_handoff(uuid, text, jsonb) TO authenticated, service_role;

-- RPC 5: City/Area "Looking For A Game" Request Board (server-side PII redacted)
CREATE OR REPLACE FUNCTION public.hg_local_game_requests(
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
  v_city text := left(trim(coalesce(p_data->>'city', '')), 80);
  v_state text := left(trim(coalesce(p_data->>'state', '')), 40);
  v_type text := left(trim(coalesce(p_data->>'game_type', 'NLH')), 32);
  v_stakes text := left(trim(coalesce(p_data->>'stakes', 'Friendly')), 40);
  v_day text := left(trim(coalesce(p_data->>'preferred_day', 'Friday')), 24);
  v_notes text := left(public.hg_sanitize_public_text(coalesce(p_data->>'notes', '')), 200);
  v_req_id uuid;
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;

  IF p_action = 'create' THEN
    IF char_length(v_city) < 2 OR char_length(v_state) < 2 THEN RAISE EXCEPTION 'INVALID_AREA'; END IF;
    INSERT INTO public.commander_home_local_requests (user_id, city, state, game_type, stakes, preferred_day, notes)
    VALUES (v_uid, v_city, v_state, v_type, v_stakes, v_day, v_notes)
    RETURNING id INTO v_req_id;
    RETURN jsonb_build_object('ok', true, 'request_id', v_req_id, 'sanitized_notes', v_notes);
  ELSIF p_action = 'close' THEN
    v_req_id := nullif(p_data->>'request_id', '')::uuid;
    UPDATE public.commander_home_local_requests
    SET status = 'closed'
    WHERE id = v_req_id AND user_id = v_uid;
    RETURN jsonb_build_object('ok', true, 'closed', true);
  ELSIF p_action <> 'list' THEN
    RAISE EXCEPTION 'UNKNOWN_ACTION';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', r.id,
    'city', r.city,
    'state', r.state,
    'game_type', r.game_type,
    'stakes', r.stakes,
    'preferred_day', r.preferred_day,
    'notes', public.hg_sanitize_public_text(r.notes),
    'mine', (r.user_id = v_uid),
    'created_at', r.created_at
  ) ORDER BY r.created_at DESC), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT * FROM public.commander_home_local_requests
    WHERE status = 'open'
      AND (v_state = '' OR lower(state) = lower(v_state))
      AND (v_city = '' OR lower(city) = lower(v_city))
      AND created_at >= now() - interval '30 days'
    ORDER BY created_at DESC
    LIMIT 40
  ) r;

  RETURN jsonb_build_object('ok', true, 'requests', v_rows);
END;
$$;
REVOKE ALL ON FUNCTION public.hg_local_game_requests(text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_local_game_requests(text, jsonb) TO authenticated, service_role;

-- RPC 6: Waitlist Auto-Offer 30-Minute Countdown & 1-Tap Claim
CREATE OR REPLACE FUNCTION public.hg_waitlist_offer(
  p_game uuid,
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
  v_group uuid;
  v_is_staff boolean;
  v_target uuid;
  v_mins int;
  v_offer_id uuid;
  v_offers jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  SELECT group_id INTO v_group FROM public.commander_home_games WHERE id = p_game;
  IF v_group IS NULL THEN RAISE EXCEPTION 'GAME_NOT_FOUND'; END IF;
  v_is_staff := smarter_private.hg_is_group_staff(v_group, v_uid);

  -- Expire stale pending offers cleanly
  UPDATE public.commander_home_waitlist_offers
  SET status = 'expired'
  WHERE game_id = p_game AND status = 'pending' AND expires_at <= now();

  IF p_action = 'offer' THEN
    IF NOT v_is_staff THEN RAISE EXCEPTION 'HOST_ONLY'; END IF;
    v_target := nullif(p_data->>'user_id', '')::uuid;
    IF v_target IS NULL THEN RAISE EXCEPTION 'INVALID_PLAYER'; END IF;
    v_mins := greatest(5, least(120, coalesce((p_data->>'minutes')::int, 30)));
    INSERT INTO public.commander_home_waitlist_offers (game_id, group_id, user_id, offered_by, expires_at)
    VALUES (p_game, v_group, v_target, v_uid, now() + make_interval(mins => v_mins))
    RETURNING id INTO v_offer_id;
  ELSIF p_action IN ('claim', 'decline') THEN
    v_offer_id := nullif(p_data->>'offer_id', '')::uuid;
    UPDATE public.commander_home_waitlist_offers
    SET status = CASE WHEN p_action = 'claim' THEN 'claimed' ELSE 'declined' END,
        responded_at = now()
    WHERE id = v_offer_id AND game_id = p_game AND user_id = v_uid AND status = 'pending' AND expires_at > now();
    IF NOT FOUND THEN RAISE EXCEPTION 'OFFER_EXPIRED'; END IF;
    IF p_action = 'claim' THEN
      UPDATE public.commander_home_rsvps
      SET response = 'yes', is_confirmed = true
      WHERE game_id = p_game AND user_id = v_uid;
    END IF;
  ELSIF p_action <> 'read' THEN
    RAISE EXCEPTION 'UNKNOWN_ACTION';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', o.id,
    'user_id', o.user_id,
    'status', o.status,
    'expires_at', o.expires_at,
    'responded_at', o.responded_at
  ) ORDER BY o.created_at DESC), '[]'::jsonb)
  INTO v_offers
  FROM public.commander_home_waitlist_offers o
  WHERE o.game_id = p_game AND (v_is_staff OR o.user_id = v_uid);

  RETURN jsonb_build_object('ok', true, 'offers', v_offers);
END;
$$;
REVOKE ALL ON FUNCTION public.hg_waitlist_offer(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_waitlist_offer(uuid, text, jsonb) TO authenticated, service_role;

-- RPC 7: One-Tap Member Self-Exit ("Leave Group & Clear My Roster Data")
CREATE OR REPLACE FUNCTION public.hg_member_self_exit(p_group uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_owner uuid;
  v_rsvps_cleared int := 0;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  SELECT owner_id INTO v_owner FROM public.commander_home_groups WHERE id = p_group;
  IF v_owner IS NULL THEN RAISE EXCEPTION 'GROUP_NOT_FOUND'; END IF;
  IF v_owner = v_uid THEN RAISE EXCEPTION 'OWNER_MUST_TRANSFER_FIRST'; END IF;

  UPDATE public.commander_home_members
  SET status = 'left'
  WHERE group_id = p_group AND user_id = v_uid AND status <> 'left';

  DELETE FROM public.commander_home_rsvps r
  USING public.commander_home_games g
  WHERE r.game_id = g.id
    AND g.group_id = p_group
    AND g.scheduled_date >= CURRENT_DATE
    AND g.status IN ('scheduled', 'confirmed')
    AND r.user_id = v_uid;
  GET DIAGNOSTICS v_rsvps_cleared = ROW_COUNT;

  DELETE FROM public.commander_home_member_notes
  WHERE group_id = p_group AND member_user_id = v_uid;

  INSERT INTO public.commander_home_audit_log (group_id, actor_id, target_type, target_id, action, metadata)
  VALUES (p_group, v_uid, 'member', v_uid, 'member.self_exit', jsonb_build_object('future_rsvps_cleared', v_rsvps_cleared));

  RETURN jsonb_build_object('ok', true, 'left', true, 'future_rsvps_cleared', v_rsvps_cleared);
END;
$$;
REVOKE ALL ON FUNCTION public.hg_member_self_exit(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_member_self_exit(uuid) TO authenticated, service_role;

-- RPC 8: Admin Channel-to-Seat Funnel & 30/60/90-Day Cohort Retention
CREATE OR REPLACE FUNCTION public.hg_admin_channel_cohorts(p_days int DEFAULT 30)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_days int := greatest(7, least(90, coalesce(p_days, 30)));
  v_channels jsonb;
  v_cohorts jsonb;
BEGIN
  IF auth.role() <> 'service_role' THEN RAISE EXCEPTION 'SERVICE_ROLE_ONLY'; END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'source', c.source,
    'views', c.views,
    'joins', c.joins,
    'rsvps', c.rsvps,
    'checkins', c.checkins
  ) ORDER BY c.views DESC), '[]'::jsonb)
  INTO v_channels
  FROM (
    SELECT
      source,
      count(*) FILTER (WHERE stage = 'view') AS views,
      count(*) FILTER (WHERE stage = 'join') AS joins,
      count(*) FILTER (WHERE stage = 'rsvp') AS rsvps,
      count(*) FILTER (WHERE stage = 'checkin') AS checkins
    FROM public.commander_home_attribution_events
    WHERE created_at >= now() - make_interval(days => v_days)
    GROUP BY source
  ) c;

  SELECT jsonb_build_object(
    'window_days', v_days,
    'active_30d_players', (
      SELECT count(DISTINCT r.user_id)
      FROM public.commander_home_rsvps r
      JOIN public.commander_home_games g ON g.id = r.game_id
      WHERE g.scheduled_date >= CURRENT_DATE - 30 AND r.response IN ('yes', 'going')
    ),
    'repeat_30d_players', (
      SELECT count(*) FROM (
        SELECT r.user_id
        FROM public.commander_home_rsvps r
        JOIN public.commander_home_games g ON g.id = r.game_id
        WHERE g.scheduled_date >= CURRENT_DATE - 30 AND r.response IN ('yes', 'going')
        GROUP BY r.user_id HAVING count(DISTINCT g.id) >= 2
      ) t
    ),
    'open_local_requests', (
      SELECT count(*) FROM public.commander_home_local_requests
      WHERE status = 'open' AND created_at >= now() - interval '30 days'
    )
  ) INTO v_cohorts;

  RETURN jsonb_build_object('ok', true, 'channels', v_channels, 'cohorts', v_cohorts);
END;
$$;
REVOKE ALL ON FUNCTION public.hg_admin_channel_cohorts(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hg_admin_channel_cohorts(integer) TO service_role;

-- Pre-commit subtransaction function probes (always unwound cleanly)
-- @probe-for: public.hg_sanitize_public_text
DO $probe$
BEGIN
  IF public.hg_sanitize_public_text('Meet at 123 Main St https://maps.google.com/?q=1') LIKE '%123 Main St%' THEN
    RAISE EXCEPTION 'sanitizer failed';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_potluck_manage
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_potluck_manage('00000000-0000-0000-0000-000000000000'::uuid, 'list', '{}'::jsonb);
    RAISE EXCEPTION 'probe unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT IN ('UNAUTHORIZED', 'GAME_NOT_FOUND') THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_member_private_note
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_member_private_note('00000000-0000-0000-0000-000000000000'::uuid, 'list', '{}'::jsonb);
    RAISE EXCEPTION 'probe unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT IN ('UNAUTHORIZED', 'HOST_ONLY') THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_subhost_handoff
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_subhost_handoff('00000000-0000-0000-0000-000000000000'::uuid, 'read', '{}'::jsonb);
    RAISE EXCEPTION 'probe unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT IN ('UNAUTHORIZED', 'GAME_NOT_FOUND') THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_local_game_requests
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_local_game_requests('list', '{}'::jsonb);
    RAISE EXCEPTION 'probe unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'UNAUTHORIZED' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_waitlist_offer
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_waitlist_offer('00000000-0000-0000-0000-000000000000'::uuid, 'read', '{}'::jsonb);
    RAISE EXCEPTION 'probe unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT IN ('UNAUTHORIZED', 'GAME_NOT_FOUND') THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_member_self_exit
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_member_self_exit('00000000-0000-0000-0000-000000000000'::uuid);
    RAISE EXCEPTION 'probe unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT IN ('UNAUTHORIZED', 'GROUP_NOT_FOUND') THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_admin_channel_cohorts
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_admin_channel_cohorts(30);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'SERVICE_ROLE_ONLY' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
