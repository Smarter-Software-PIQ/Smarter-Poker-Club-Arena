-- 20261224185211_approve_at_any_rate_undo_and_club_growth.sql
--
-- APPROVE AN AGENT AT ANY PERCENTAGE, UNDO IT FOR A DAY, AND SEE THE CLUB GROW.
--
-- OWNER ORDER (Dan, 2026-12-24 12:46 America/Chicago): fully build the list.
--
--   1. fn_approve_referral_agent: the owner picks the percentage. The approval
--      was fixed at 40, so any other deal meant approving at 40 and correcting
--      it on the player page.
--   2. fn_undo_referral_agent: one approval moves a whole downline and there was
--      no way back but by hand. For 24 hours one tap restores it, all or nothing.
--   3. fn_club_growth_overview: unverified signups, players owed chips and since
--      when, the December path from signup to coming back, and each new agent's
--      first 30 days.
--   4. fn_tell_owners_about_owed_signup_chips: chips owed 48 hours are named to
--      the owner once. It pays nothing, and it rides the hourly
--      fn_send_referral_verification_reminders: no new job.
--   5. The approval note says what an agent stops earning (Dan, 2026-12-23: an
--      agent never receives the 10 chip referral reward).
--
-- LOCKS: five columns on club_referral_agent_requests, which holds one row.
-- MONEY: this migration moves none.
-- ROLLBACK: drop the four public functions and the owed list, restore the prior
-- fn_review_club_referral_agent_request and
-- fn_send_referral_verification_reminders, drop the five columns.
--
-- @replaces-md5: public.fn_review_club_referral_agent_request(uuid,text,text)=a89418f47a86109415d98019c7d917d8
-- @replaces-md5: public.fn_send_referral_verification_reminders(integer,timestamptz)=2a02bdb4294ad99871d4564cd206e515
-- @probe-exempt: public.fn_review_club_referral_agent_request Promotes a player; executed in scripts/ci/test-agent-approval-and-club-growth.py.
-- @probe-exempt: public.fn_send_referral_verification_reminders Notifies real players; executed in scripts/ci/test-agent-approval-and-club-growth.py.
-- @live-proof: position('OWNERS_HEAR_WHO_IS_OWED_20261224' in pg_get_functiondef('public.fn_send_referral_verification_reminders(integer,timestamptz)'::regprocedure)) > 0
-- @live-proof: to_regprocedure('public.fn_undo_referral_agent(uuid,uuid)') IS NOT NULL AND to_regprocedure('public.fn_club_growth_overview(uuid)') IS NOT NULL
-- @live-proof: position('approved_commission_rate' in pg_get_functiondef('public.fn_review_club_referral_agent_request(uuid,text,text)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pin$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_review_club_referral_agent_request(uuid,text,text)', 'a89418f47a86109415d98019c7d917d8'),
    ('public.fn_send_referral_verification_reminders(integer,timestamptz)', '2a02bdb4294ad99871d4564cd206e515')
  ) AS reviewed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'agent-approval-and-growth-20261224: pre-image drift on %: got %',
        r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $pin$;

ALTER TABLE public.club_referral_agent_requests
  ADD COLUMN IF NOT EXISTS approved_commission_rate numeric(5,4)
    CONSTRAINT club_referral_agent_requests_approved_rate_check CHECK (approved_commission_rate > 0 AND approved_commission_rate <= 0.7000),
  ADD COLUMN IF NOT EXISTS owner_initiated boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS made_agent boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS undone_at timestamptz,
  ADD COLUMN IF NOT EXISTS undone_by uuid;

-- One door for the owner's list: asked or not asked, at the rate the owner picks.
CREATE OR REPLACE FUNCTION public.fn_approve_referral_agent(p_club_id uuid, p_user_id uuid, p_commission_rate numeric DEFAULT 0.4000)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE v_uid uuid := (SELECT auth.uid()); v_verified integer; v_request uuid; v_result jsonb; v_error text;
BEGIN
  IF public.fn_caller_session_is_live() IS NOT TRUE THEN
    RAISE EXCEPTION 'SESSION_REVOKED: please sign in again before approving an agent.' USING ERRCODE = '28000';
  END IF;
  IF v_uid IS NULL OR p_club_id IS NULL OR p_user_id IS NULL OR p_user_id = v_uid THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_args', 'error', 'Club And Player Are Required.');
  END IF;
  IF p_commission_rate IS NULL OR p_commission_rate::text = 'NaN' OR p_commission_rate <= 0 OR p_commission_rate > 0.70
     OR p_commission_rate <> round(p_commission_rate, 4) THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_rate', 'error', 'Choose A Percentage From 1 To 70.');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND (c.owner_id = v_uid
       OR EXISTS (SELECT 1 FROM public.club_members cm WHERE cm.club_id = c.id AND cm.user_id = v_uid
                   AND cm.status IN ('active', 'approved', 'automatic') AND cm.role IN ('owner', 'co_owner', 'admin')))) THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_authorized', 'error', 'Only Club Owners And Admins Can Approve An Agent.');
  END IF;
  BEGIN
    SELECT ar.id INTO v_request FROM public.club_referral_agent_requests ar
     WHERE ar.club_id = p_club_id AND ar.user_id = p_user_id AND ar.status = 'pending' FOR UPDATE;
    IF v_request IS NULL THEN
      IF EXISTS (SELECT 1 FROM public.agents a WHERE a.club_id = p_club_id AND a.user_id = p_user_id AND a.status = 'active') THEN
        RETURN jsonb_build_object('success', false, 'code', 'already_agent', 'error', 'That Player Is Already An Agent.');
      END IF;
      v_verified := (smarter_private.referral_quality(p_club_id, p_user_id) ->> 'verified')::integer;
      IF COALESCE(v_verified, 0) < 4 THEN
        RETURN jsonb_build_object('success', false, 'code', 'goal_not_reached', 'error', 'That Player Has Fewer Than 4 Verified Referrals.');
      END IF;
      INSERT INTO public.club_referral_agent_requests (club_id, user_id, referral_count_at_request, requested_commission_rate, status, owner_initiated)
      VALUES (p_club_id, p_user_id, v_verified, 0.4000, 'pending', true) RETURNING id INTO v_request;
    END IF;
    UPDATE public.club_referral_agent_requests SET approved_commission_rate = p_commission_rate WHERE id = v_request;
    v_result := public.fn_review_club_referral_agent_request(v_request, 'approved', NULL);
    IF COALESCE((v_result ->> 'success')::boolean, false) IS NOT TRUE THEN
      v_error := COALESCE(v_result ->> 'error', 'Could Not Approve That Player.');
      RAISE EXCEPTION 'approval refused' USING ERRCODE = 'PAG01';
    END IF;
  EXCEPTION WHEN SQLSTATE 'PAG01' THEN
    RETURN jsonb_build_object('success', false, 'code', COALESCE(v_result ->> 'code', 'agent_create_failed'), 'error', v_error);
  END;
  RETURN v_result;
END
$fn$;
REVOKE ALL ON FUNCTION public.fn_approve_referral_agent(uuid, uuid, numeric) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_approve_referral_agent(uuid, uuid, numeric) TO authenticated;

-- One mis-tap moves up to a whole downline. For 24 hours one tap puts it back:
-- the players who moved return to the owner and the role goes with the role
-- door's own refusals (chips held, a debt, players added since). All or nothing.
CREATE OR REPLACE FUNCTION public.fn_undo_referral_agent(p_club_id uuid, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE v_uid uuid := (SELECT auth.uid()); v_owner uuid; v_club text; v_req record; v_players uuid[]; v_moved integer := 0; v_role jsonb; v_error text;
BEGIN
  IF public.fn_caller_session_is_live() IS NOT TRUE THEN
    RAISE EXCEPTION 'SESSION_REVOKED: please sign in again before undoing an approval.' USING ERRCODE = '28000';
  END IF;
  SELECT c.owner_id, c.name INTO v_owner, v_club FROM public.clubs c WHERE c.id = p_club_id AND v_uid IS NOT NULL AND (c.owner_id = v_uid
     OR EXISTS (SELECT 1 FROM public.club_members cm WHERE cm.club_id = c.id AND cm.user_id = v_uid
                 AND cm.status IN ('active', 'approved', 'automatic') AND cm.role IN ('owner', 'co_owner', 'admin')));
  IF v_owner IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_authorized', 'error', 'Only Club Owners And Admins Can Undo An Approval.');
  END IF;
  SELECT * INTO v_req FROM public.club_referral_agent_requests ar
   WHERE ar.club_id = p_club_id AND ar.user_id = p_user_id AND ar.status = 'approved' AND ar.undone_at IS NULL
     AND ar.reviewed_at > now() - interval '24 hours'
   ORDER BY ar.reviewed_at DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'too_late', 'error', 'An Approval Can Be Undone For 24 Hours. Use The Player Page To Change Their Role.');
  END IF;
  BEGIN
    SELECT array_agg(cm.user_id ORDER BY cm.user_id) INTO v_players
      FROM public.club_assignment_operations o
      JOIN public.club_members cm ON cm.club_id = o.club_id AND cm.user_id = ANY (o.member_user_ids) AND cm.agent_id = p_user_id
     WHERE o.id = v_req.id AND o.club_id = p_club_id AND public.fn_cashier_member_is_active(cm.club_id, cm.user_id);
    IF cardinality(v_players) > 0 THEN
      v_moved := (public.fn_reassign_club_members(p_club_id, v_players, v_owner, gen_random_uuid(), p_user_id) ->> 'moved')::integer;
    END IF;
    IF v_req.made_agent THEN
      v_role := public.fn_club_set_member_role(p_club_id, p_user_id, 'player');
      IF COALESCE((v_role ->> 'success')::boolean, false) IS NOT TRUE THEN
        v_error := COALESCE(v_role ->> 'error', 'That Role Could Not Be Changed.');
        RAISE EXCEPTION 'undo refused' USING ERRCODE = 'PAG01';
      END IF;
    END IF;
    UPDATE public.club_referral_agent_requests
       SET status = 'declined', undone_at = now(), undone_by = v_uid, updated_at = now()
     WHERE id = v_req.id;
    -- The player's own request waits again under a NEW id. The move door treats
    -- a repeated id as the same move, so the old one would approve and move nobody.
    IF NOT v_req.owner_initiated THEN
      INSERT INTO public.club_referral_agent_requests (club_id, user_id, referral_count_at_request, requested_commission_rate, status, created_at)
      VALUES (p_club_id, p_user_id, v_req.referral_count_at_request, v_req.requested_commission_rate, 'pending', v_req.created_at);
    END IF;
    IF v_req.made_agent THEN
      PERFORM public.fn_raise_notification(p_user_id, 'agent_upgrade_undone', 'Your Agent Status Was Reversed',
        'Your Agent Status In ' || COALESCE(v_club, 'Your Club') || ' Was Reversed By The Club. You Are A Player Again, And Referral Rewards Apply.',
        '/hub/club-arena/clubs/' || p_club_id::text || '/promotions', jsonb_build_object('club_id', p_club_id, 'request_id', v_req.id));
    END IF;
  EXCEPTION WHEN SQLSTATE 'PAG01' THEN
    RETURN jsonb_build_object('success', false, 'code', 'undo_refused', 'error', v_error);
  END;
  RETURN jsonb_build_object('success', true, 'moved_back', v_moved, 'was_made_agent', v_req.made_agent);
END
$fn$;
REVOKE ALL ON FUNCTION public.fn_undo_referral_agent(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_undo_referral_agent(uuid, uuid) TO authenticated;

-- Who is owed the December chips, and since when: the phone was proved, and no
-- door has paid. Named, so nobody waits unseen.
CREATE OR REPLACE FUNCTION smarter_private.owed_signup_chips(p_club_id uuid)
RETURNS TABLE(user_id uuid, username text, owed_since timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT p.id, COALESCE(NULLIF(btrim(p.username), ''), 'Player'),
         GREATEST(COALESCE((SELECT vp.verified_at FROM public.ca_signup_promo_verified_phones vp WHERE vp.user_id = p.id), p.created_at), p.created_at)
    FROM public.profiles p
    JOIN public.club_members cm ON cm.club_id = p_club_id AND cm.user_id = p.id AND cm.status IN ('active', 'approved')
    JOIN smarter_private.sp_real_humans h ON h.id = p.id
   WHERE p.created_at >= '2026-12-23 06:00:00+00'::timestamptz AND p.created_at < '2027-01-01 06:00:00+00'::timestamptz
     AND p.phone_verified IS TRUE AND smarter_private.december_signup_chips_unclaimed(p.id);
$fn$;
REVOKE ALL ON FUNCTION smarter_private.owed_signup_chips(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The owner's growth page: who has not verified, who is owed, how the December
-- signups moved along, and how each newly approved agent is doing.
CREATE OR REPLACE FUNCTION public.fn_club_growth_overview(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE v_uid uuid := (SELECT auth.uid()); v_unverified jsonb; v_unverified_count integer; v_owed jsonb; v_funnel jsonb; v_agents jsonb;
BEGIN
  IF v_uid IS NULL OR p_club_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND (c.owner_id = v_uid
       OR EXISTS (SELECT 1 FROM public.club_members cm WHERE cm.club_id = c.id AND cm.user_id = v_uid
                   AND cm.status IN ('active', 'approved', 'automatic') AND cm.role IN ('owner', 'co_owner', 'admin')))) THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_authorized', 'error', 'Club Owner Or Admin Access Required.');
  END IF;

  WITH recent AS (
    SELECT p.id, COALESCE(NULLIF(btrim(p.username), ''), 'Player') AS username, p.created_at,
           v.phone_verified IS TRUE AS phone_ok, v.email_verified IS TRUE AS email_ok, inv.username AS invited_by
      FROM public.club_members cm
      JOIN public.profiles p ON p.id = cm.user_id
      JOIN smarter_private.sp_real_humans h ON h.id = p.id
      CROSS JOIN LATERAL smarter_private.user_email_and_phone_verified(p.id) v
      LEFT JOIN public.profiles inv ON inv.id = cm.invited_by
     WHERE cm.club_id = p_club_id AND cm.status IN ('active', 'approved') AND cm.user_id <> v_uid
       AND p.created_at > now() - interval '30 days' AND v.fully_verified IS NOT TRUE
  )
  SELECT count(*), COALESCE(jsonb_agg(jsonb_build_object('user_id', r.id, 'username', r.username, 'joined_at', r.created_at,
           'phone_verified', r.phone_ok, 'email_verified', r.email_ok, 'invited_by', r.invited_by) ORDER BY r.created_at DESC)
           FILTER (WHERE r.rn <= 200), '[]'::jsonb)
    INTO v_unverified_count, v_unverified
    FROM (SELECT recent.*, row_number() OVER (ORDER BY created_at DESC) AS rn FROM recent) r;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', o.user_id, 'username', o.username, 'owed_since', o.owed_since) ORDER BY o.owed_since), '[]'::jsonb)
    INTO v_owed FROM smarter_private.owed_signup_chips(p_club_id) o;

  WITH december AS (
    SELECT p.id, p.phone_verified IS TRUE AS verified FROM public.profiles p
      JOIN public.club_members cm ON cm.club_id = p_club_id AND cm.user_id = p.id AND cm.status IN ('active', 'approved')
      JOIN smarter_private.sp_real_humans h ON h.id = p.id
     WHERE p.created_at >= '2026-12-23 06:00:00+00'::timestamptz AND p.created_at < '2027-01-01 06:00:00+00'::timestamptz
  ), play AS (
    SELECT d.user_id, count(DISTINCT d.day) AS days FROM public.ca_club_rake_daily_user d
     WHERE d.club_id = p_club_id AND d.day >= date '2026-12-22' AND d.hands > 0 AND d.user_id IN (SELECT id FROM december) GROUP BY d.user_id
  )
  SELECT jsonb_build_object('signed_up', count(*), 'verified', count(*) FILTER (WHERE e.verified),
           'paid', count(*) FILTER (WHERE e.verified AND NOT smarter_private.december_signup_chips_unclaimed(e.id)),
           'played', count(*) FILTER (WHERE pl.user_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.tournament_players tp
                       WHERE tp.user_id = e.id AND tp.status IN ('playing', 'eliminated', 'winner'))),
           'came_back', count(*) FILTER (WHERE pl.days >= 2))
    INTO v_funnel FROM december e LEFT JOIN play pl ON pl.user_id = e.id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', q.user_id, 'username', q.username, 'approved_at', q.approved_at,
           'commission_rate', q.commission_rate, 'can_undo', q.can_undo, 'players', s.players, 'active_players', s.active_players,
           'rake', s.rake, 'new_signups', s.new_signups) ORDER BY q.approved_at DESC), '[]'::jsonb)
    INTO v_agents
    FROM (SELECT DISTINCT ON (ar.user_id) ar.user_id, COALESCE(NULLIF(btrim(p.username), ''), 'Player') AS username, ar.reviewed_at AS approved_at,
                 a.commission_rate, ar.reviewed_at > now() - interval '24 hours' AS can_undo
            FROM public.club_referral_agent_requests ar
            JOIN public.agents a ON a.club_id = ar.club_id AND a.user_id = ar.user_id AND a.status = 'active'
            LEFT JOIN public.profiles p ON p.id = ar.user_id
           WHERE ar.club_id = p_club_id AND ar.status = 'approved' AND ar.reviewed_at > now() - interval '30 days'
           ORDER BY ar.user_id, ar.reviewed_at DESC) q
    CROSS JOIN LATERAL (
      SELECT (SELECT count(*) FROM public.club_members m WHERE m.club_id = p_club_id AND m.agent_id = q.user_id) AS players,
             (SELECT count(*) FROM public.club_members m WHERE m.club_id = p_club_id AND m.invited_by = q.user_id AND m.created_at >= q.approved_at) AS new_signups,
             count(DISTINCT d.user_id) FILTER (WHERE d.day >= (now() - interval '7 days')::date AND d.hands > 0) AS active_players,
             round(COALESCE(sum(d.rake_cents) FILTER (WHERE d.day >= q.approved_at::date), 0) / 100.0, 2) AS rake
        FROM public.ca_club_rake_daily_user d
       WHERE d.club_id = p_club_id AND d.day >= (now() - interval '31 days')::date
         AND d.user_id IN (SELECT m.user_id FROM public.club_members m WHERE m.club_id = p_club_id AND m.agent_id = q.user_id)) s;

  RETURN jsonb_build_object('success', true, 'unverified', v_unverified, 'unverified_count', v_unverified_count,
    'owed', v_owed, 'funnel', v_funnel, 'new_agents', v_agents);
END
$fn$;
REVOKE ALL ON FUNCTION public.fn_club_growth_overview(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_club_growth_overview(uuid) TO authenticated;

-- Chips owed for 48 hours reach the owner once per player, by name. It pays
-- nothing: the player's own app open does. Asked by World Hub's hourly signup job.
CREATE OR REPLACE FUNCTION public.fn_tell_owners_about_owed_signup_chips()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE v record; v_told integer := 0;
BEGIN
  IF public.fn_caller_is_engine() IS NOT TRUE THEN
    RAISE EXCEPTION 'fn_tell_owners_about_owed_signup_chips is service_role only' USING ERRCODE = '42501';
  END IF;
  FOR v IN
    SELECT c.id AS club_id, c.name, c.owner_id, array_agg(o.username ORDER BY o.owed_since) AS names, jsonb_agg(o.user_id) AS players
      FROM (SELECT DISTINCT cm.club_id FROM public.club_members cm JOIN public.profiles p ON p.id = cm.user_id
             WHERE p.created_at >= '2026-12-23 06:00:00+00'::timestamptz AND p.created_at < '2027-01-01 06:00:00+00'::timestamptz) x
      JOIN public.clubs c ON c.id = x.club_id AND c.owner_id IS NOT NULL
      CROSS JOIN LATERAL smarter_private.owed_signup_chips(c.id) o
     WHERE o.owed_since < now() - interval '48 hours'
       AND NOT EXISTS (SELECT 1 FROM public.notifications n WHERE n.user_id = c.owner_id AND n.type = 'referral_signup_chips_owed'
                        AND n.data ->> 'club_id' = c.id::text AND n.data -> 'players' ? o.user_id::text)
     GROUP BY c.id, c.name, c.owner_id
  LOOP
    PERFORM public.fn_raise_notification(v.owner_id, 'referral_signup_chips_owed',
      cardinality(v.names) || CASE WHEN cardinality(v.names) = 1 THEN ' Player Is' ELSE ' Players Are' END || ' Still Owed 25 Chips',
      array_to_string(v.names[1:5], ', ') || CASE WHEN cardinality(v.names) > 5 THEN ' And ' || (cardinality(v.names) - 5) || ' More' ELSE '' END
        || ' Verified Over 48 Hours Ago And Have Not Opened The App Since. They Are Paid When They Do. Message Them From Agents.',
      '/hub/club-arena/clubs/' || v.club_id::text || '/agents', jsonb_build_object('club_id', v.club_id, 'players', v.players));
    v_told := v_told + cardinality(v.names);
  END LOOP;
  RETURN v_told;
END
$fn$;
REVOKE ALL ON FUNCTION public.fn_tell_owners_about_owed_signup_chips() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_tell_owners_about_owed_signup_chips() TO service_role;

CREATE OR REPLACE FUNCTION public.fn_review_club_referral_agent_request(p_request_id uuid, p_decision text, p_review_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid               uuid := (SELECT auth.uid());
  v_req               record;
  v_club              record;
  v_settle_res        jsonb := NULL;
  v_create_res        jsonb := NULL;
  v_agent_id          uuid := NULL;
  v_attached_count    integer := 0;
  v_players           uuid[];
  v_role              text;
  v_agent_status      text;
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: please sign in again before reviewing agent requests.' USING ERRCODE = '28000';
  END IF;

  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'unauthenticated', 'error', 'Sign in required.');
  END IF;

  IF p_request_id IS NULL OR p_decision NOT IN ('approved', 'declined') THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_args', 'error', 'Valid request ID and decision (approved or declined) are required.');
  END IF;

  SELECT * INTO v_req
    FROM public.club_referral_agent_requests
   WHERE id = p_request_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'request_not_found', 'error', 'Agent request not found.');
  END IF;

  IF v_req.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'code', 'already_reviewed', 'error', 'This agent request has already been reviewed.', 'status', v_req.status);
  END IF;

  SELECT id, name, owner_id INTO v_club FROM public.clubs WHERE id = v_req.club_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'club_not_found', 'error', 'Club not found.');
  END IF;

  IF NOT (
    v_club.owner_id = v_uid
    OR EXISTS (
      SELECT 1 FROM public.club_members cm
       WHERE cm.club_id = v_req.club_id AND cm.user_id = v_uid
         AND cm.status IN ('active', 'approved', 'automatic')
         AND cm.role IN ('owner', 'co_owner', 'admin')
    )
  ) THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_authorized', 'error', 'Only club owners and admins can review agent requests.');
  END IF;

  IF p_decision = 'declined' THEN
    UPDATE public.club_referral_agent_requests
       SET status = 'declined',
           reviewed_by = v_uid,
           reviewed_at = now(),
           review_note = NULLIF(btrim(p_review_note), '')
     WHERE id = p_request_id;

    BEGIN
      INSERT INTO public.notifications (
        user_id, actor_id, type, title, message, action_url, link, data, read, is_read
      ) VALUES (
        v_req.user_id,
        v_uid,
        'agent_upgrade_declined',
        '40% Agent Request Update',
        'Your 40% Agent Request For ' || COALESCE(v_club.name, 'The Club') || ' Was Declined.'
          || CASE WHEN NULLIF(btrim(p_review_note), '') IS NOT NULL THEN ' Note: ' || btrim(p_review_note) ELSE '' END,
        '/hub/club-arena/clubs/' || v_req.club_id::text || '/promotions',
        '/hub/club-arena/clubs/' || v_req.club_id::text || '/promotions',
        jsonb_build_object('request_id', p_request_id, 'club_id', v_req.club_id, 'status', 'declined'),
        false,
        false
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'fn_review_club_referral_agent_request declined notify failed: %', SQLERRM;
    END;

    RETURN jsonb_build_object(
      'success', true,
      'request_id', p_request_id,
      'status', 'declined'
    );
  END IF;

  -- Approved path:
  -- 0) THE_PLAYER_PAGE_DECIDES_20261224: a role or a rate set on the player page
  -- (fn_club_set_member_role, fn_admin_update_agent) is never overwritten here.
  SELECT cm.role INTO v_role FROM public.club_members cm
   WHERE cm.club_id = v_req.club_id AND cm.user_id = v_req.user_id
     AND cm.status IN ('active', 'approved', 'automatic');
  SELECT a.status INTO v_agent_status FROM public.agents a
   WHERE a.club_id = v_req.club_id AND a.user_id = v_req.user_id;
  IF v_role IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_a_member', 'error', 'That Player Is Not An Active Member.');
  END IF;
  IF v_role IN ('owner', 'co_owner', 'admin') THEN
    RETURN jsonb_build_object('success', false, 'code', 'is_staff',
      'error', 'Club Staff Earn No Agent Commission. Change Their Role On The Player Page First.');
  END IF;
  IF v_role IN ('super_agent', 'agent', 'sub_agent') AND v_agent_status IS DISTINCT FROM 'active' THEN
    RETURN jsonb_build_object('success', false, 'code', 'agent_suspended',
      'error', 'That Agent Is Suspended. Activate Them In Agents First.');
  END IF;

  -- 1) Pre-promotion settlement so zero accrued 20% referral chips are stranded.
  v_settle_res := smarter_private.settle_one_club_referrer_rake(
    v_req.club_id, v_req.user_id, 'pre_promotion', v_uid
  );

  -- 2) Promote member to 40% Agent via canonical fn_create_agent (prepaid, 0 credit line).
  SELECT id INTO v_agent_id
    FROM public.agents
   WHERE club_id = v_req.club_id AND user_id = v_req.user_id;

  IF v_agent_id IS NULL THEN
    v_create_res := public.fn_create_agent(
      v_req.user_id,
      v_req.club_id,
      'agent',
      NULL,
      COALESCE(v_req.approved_commission_rate, v_req.requested_commission_rate),
      0.0000,
      0,
      true
    );
    IF NOT COALESCE((v_create_res ->> 'success')::boolean, false) THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'agent_create_failed',
        'error', COALESCE(v_create_res ->> 'error', 'Could not promote player to agent.')
      );
    END IF;
    SELECT id INTO v_agent_id
      FROM public.agents
     WHERE club_id = v_req.club_id AND user_id = v_req.user_id;
  ELSIF v_role NOT IN ('super_agent', 'agent', 'sub_agent') THEN
    -- They were an Agent once. The role door writes the role, the wallet row,
    -- the audit line and fresh terms together; their old terms do not return.
    v_create_res := public.fn_club_set_member_role(
      v_req.club_id, v_req.user_id, 'agent', NULL,
      COALESCE(v_req.approved_commission_rate, v_req.requested_commission_rate), 0.0000, true, 0
    );
    IF NOT COALESCE((v_create_res ->> 'success')::boolean, false) THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'agent_create_failed',
        'error', COALESCE(v_create_res ->> 'error', 'Could not promote player to agent.')
      );
    END IF;
  END IF;

  -- 3) Every referred player still under the owner, or under nobody, moves to
  -- the new Agent. APPROVAL_MOVES_THE_PLAYERS_20261224: a signup is placed under
  -- the club owner, so "agent_id IS NULL" matched nobody, and agent_id holds a
  -- user id, never agents.id. The one audited door for a move does it, in this
  -- transaction: if a player cannot move, nothing here happened.
  SELECT array_agg(cm.user_id ORDER BY cm.user_id) INTO v_players
    FROM public.club_members cm
   WHERE cm.club_id = v_req.club_id
     AND cm.invited_by = v_req.user_id
     AND cm.user_id <> v_req.user_id
     AND (cm.agent_id IS NULL OR cm.agent_id = v_club.owner_id)
     AND cm.role IN ('member', 'player')
     AND public.fn_cashier_member_is_active(cm.club_id, cm.user_id);
  IF cardinality(v_players) > 0 THEN
    v_attached_count := (public.fn_reassign_club_members(
      v_req.club_id, v_players, v_req.user_id, p_request_id, NULL) ->> 'moved')::integer;
  END IF;

  UPDATE public.club_referral_agent_requests
     SET status = 'approved',
         made_agent = (v_create_res IS NOT NULL),
         reviewed_by = v_uid,
         reviewed_at = now(),
         review_note = NULLIF(btrim(p_review_note), '')
   WHERE id = p_request_id;

  BEGIN
    INSERT INTO public.notifications (
      user_id, actor_id, type, title, message, action_url, link, data, read, is_read
    ) VALUES (
      v_req.user_id,
      v_uid,
      'agent_upgrade_approved',
      -- AN_AGENT_KNOWS_WHAT_CHANGES_20261224
      CASE WHEN v_create_res IS NULL THEN 'Your Referred Players Were Moved Under You' ELSE 'Welcome To Agent Status!' END,
      CASE WHEN v_create_res IS NULL THEN v_attached_count::text || ' Referred Players Now Report To You In ' || COALESCE(v_club.name, 'The Club') || '. Your Percentage Did Not Change.'
           ELSE 'You Are Now An Agent In ' || COALESCE(v_club.name, 'The Club') || ' At '
             || rtrim(to_char(COALESCE(v_req.approved_commission_rate, v_req.requested_commission_rate) * 100, 'FM990.##'), '.') || '% Commission, With '
             || v_attached_count::text || ' Referred Players Under You. Commission Replaces The 20% Referral Share And The 10 Chip Referral Reward.' END,
      '/hub/club-arena/clubs/' || v_req.club_id::text || '/agents',
      '/hub/club-arena/clubs/' || v_req.club_id::text || '/agents',
      jsonb_build_object(
        'request_id', p_request_id,
        'club_id', v_req.club_id,
        'agent_id', v_agent_id,
        'attached_players', v_attached_count,
        'commission_rate', COALESCE(v_req.approved_commission_rate, v_req.requested_commission_rate)
      ),
      false,
      false
    );
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'fn_review_club_referral_agent_request approved notify failed: %', SQLERRM;
  END;

  RETURN jsonb_build_object(
    'success', true,
    'request_id', p_request_id,
    'status', 'approved',
    'agent_id', v_agent_id,
    'attached_players', v_attached_count,
    'pre_promotion_settled', COALESCE((v_settle_res ->> 'success')::boolean, false),
    'pre_promotion_amount', COALESCE((v_settle_res ->> 'amount')::numeric, 0)
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_review_club_referral_agent_request(uuid,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_review_club_referral_agent_request(uuid,text,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_send_referral_verification_reminders(p_limit integer DEFAULT 100, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_hour integer := extract(hour FROM p_at AT TIME ZONE 'America/Chicago');
  v_club constant text := '/hub/club-arena/clubs/a41434bb-8d0c-400a-8f0d-e8b3d65afed4/promotions';
  v_friends integer := 0;
  v_referrers integer := 0;
  r record;
  v_owners jsonb;
BEGIN
  IF v_hour < 9 OR v_hour >= 23 THEN
    RETURN jsonb_build_object('waiting', 'daytime');
  END IF;

  FOR r IN
    WITH claimed AS (
      INSERT INTO smarter_private.referral_verification_reminders AS c (referee_id, step, referrer_id)
      SELECT x.referee_id, w.step, x.referrer_id
        FROM public.referrals x
        CROSS JOIN LATERAL (SELECT smarter_private.referral_waiting_on(x.referee_id) AS step) w
       WHERE x.status = 'pending' AND x.referrer_id <> x.referee_id
         AND x.created_at <= p_at - interval '15 minutes'
         AND w.step IN ('phone', 'email')
         AND NOT EXISTS (SELECT 1 FROM smarter_private.referral_verification_reminders d
                          WHERE d.referee_id = x.referee_id AND d.step = w.step)
         AND NOT EXISTS (SELECT 1 FROM public.club_invite_attributions a
                          WHERE a.user_id = x.referee_id AND a.inviter_id = x.referrer_id AND a.status = 'blocked')
         AND NOT public.fn_ca_is_fixture_account(x.referee_id)
       ORDER BY x.created_at, x.referee_id
       LIMIT greatest(1, least(COALESCE(p_limit, 100), 200))
      ON CONFLICT (referee_id, step) DO NOTHING
      RETURNING c.referee_id, c.step, c.referrer_id
    )
    SELECT c.referrer_id, c.step, array_agg(c.referee_id ORDER BY n.name, c.referee_id) AS ids,
           array_agg(n.name ORDER BY n.name, c.referee_id) AS names
      FROM claimed c
      CROSS JOIN LATERAL (SELECT COALESCE(public.fn_player_display_name(c.referee_id), 'Your Friend') AS name) n
     GROUP BY c.referrer_id, c.step
  LOOP
    INSERT INTO public.notifications(user_id, type, title, message, data, action_url)
    SELECT f.id, 'bonus', 'Complete Your Verification',
           CASE r.step WHEN 'phone' THEN 'Complete Your Verification By Verifying Your Phone Number.'
                       ELSE 'Complete Your Verification By Verifying Your Email.' END,
           jsonb_build_object('source', 'referral_verification', 'step', r.step),
           CASE r.step WHEN 'phone' THEN '/hub/verify-phone' ELSE v_club END
      FROM unnest(r.ids) AS f(id)
      -- The phone step already asked this friend for the email (20261222012853).
     WHERE NOT (r.step = 'email' AND EXISTS (
             SELECT 1 FROM public.notifications o WHERE o.user_id = f.id AND o.type = 'bonus'
                AND o.data ->> 'source' = 'midway_referral_email'));
    v_friends := v_friends + cardinality(r.ids);

    INSERT INTO public.notifications(user_id, type, title, message, data, action_url)
    VALUES (r.referrer_id, 'bonus', 'Your Referral Bonus Is Waiting',
      CASE WHEN cardinality(r.ids) = 1 THEN r.names[1] || ' Needs To Verify Their '
             || CASE r.step WHEN 'phone' THEN 'Phone Number' ELSE 'Email' END || ' Before You Get Your Bonus.'
           ELSE array_to_string(r.names[1:12], ', ')
             || CASE WHEN cardinality(r.ids) > 12 THEN ' And ' || (cardinality(r.ids) - 12)::text || ' More' ELSE '' END
             || ' Need To Verify Their '
             || CASE r.step WHEN 'phone' THEN 'Phone Numbers' ELSE 'Emails' END || ' Before You Get Your Bonuses.' END,
      jsonb_build_object('source', 'referral_verification_referrer', 'step', r.step, 'referee_ids', to_jsonb(r.ids)),
      v_club);
    v_referrers := v_referrers + 1;
  END LOOP;
  -- OWNERS_HEAR_WHO_IS_OWED_20261224: rides this hourly run. Its own block, so
  -- a failure here is reported and never takes a player's reminder back.
  BEGIN
    v_owners := to_jsonb(public.fn_tell_owners_about_owed_signup_chips());
  EXCEPTION WHEN OTHERS THEN
    v_owners := to_jsonb('failed: ' || SQLERRM);
    RAISE WARNING 'owed signup chips notice failed: %', SQLERRM;
  END;
  RETURN jsonb_build_object('friends', v_friends, 'referrers', v_referrers, 'owners', v_owners);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_send_referral_verification_reminders(integer,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_send_referral_verification_reminders(integer,timestamptz) TO service_role;

DO $postimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_review_club_referral_agent_request(uuid,text,text)', 'd7f0e1c9e2f4a8534763bcd3980fde09'),
    ('public.fn_send_referral_verification_reminders(integer,timestamptz)', '7b9720ba3ef6a0e269f070d26440289b')
  ) AS reviewed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'agent-approval-and-growth-20261224: post-image drift on %: got %',
        r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $postimage$;

-- @probe-for: public.fn_approve_referral_agent
-- @probe-for: public.fn_undo_referral_agent
-- @probe-for: public.fn_club_growth_overview
-- @probe-for: public.fn_tell_owners_about_owed_signup_chips
-- @probe-for: smarter_private.owed_signup_chips
DO $verify$
DECLARE n constant uuid := '00000000-0000-4000-8000-00000000dead'; v_open integer;
BEGIN
  BEGIN
    SELECT count(*) INTO v_open FROM smarter_private.owed_signup_chips(n);
    IF v_open <> 0 OR COALESCE((public.fn_club_growth_overview(n) ->> 'success')::boolean, true) THEN
      RAISE EXCEPTION 'verify: an unknown club was given an answer';
    END IF;
    BEGIN
      IF COALESCE((public.fn_approve_referral_agent(n, n, 0.4) ->> 'success')::boolean, true)
         OR COALESCE((public.fn_undo_referral_agent(n, n) ->> 'success')::boolean, true) THEN
        RAISE EXCEPTION 'verify: a signed out caller changed a role';
      END IF;
    EXCEPTION WHEN invalid_authorization_specification THEN NULL;
    END;
    BEGIN
      PERFORM public.fn_tell_owners_about_owed_signup_chips();
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    IF has_function_privilege('anon', 'public.fn_undo_referral_agent(uuid,uuid)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.fn_tell_owners_about_owed_signup_chips()', 'EXECUTE') THEN
      RAISE EXCEPTION 'verify: the wrong browser can run it';
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM IS DISTINCT FROM 'probe-unwind' THEN RAISE; END IF;
  END;
END $verify$;

COMMIT;
