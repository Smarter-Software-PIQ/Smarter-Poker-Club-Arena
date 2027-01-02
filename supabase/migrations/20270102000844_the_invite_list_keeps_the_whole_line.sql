-- 20270102000844_the_invite_list_keeps_the_whole_line.sql
--
-- THE INVITE LIST KEEPS THE WHOLE LINE (2027-01-01)
--
-- Owner: "it should also be a 'share with player' where you can share with a
-- upline or downline".
--
-- Read on production minutes after 20270101224157 installed, before any client
-- used it: a club owner with 4,508 friends was answered 997 friends and 3 of his
-- 800 downline. The list stopped at 1,000 rows and sorted the word "friend"
-- ahead of "downline". It also took 1.4 seconds, asking about each friend alone.
--
-- 1. The upline and downline are counted apart and never give way to friends.
-- 2. At most 500 others come with them, online and lately invited first. `more`
--    says the list was cut, and p_search looks through everybody.
-- 3. Who the game is open to is read once, by the same rule as before.
--
-- Nothing is stored or changed. Nothing here reads is_horse.
-- Regression: tests/unit/gameInvitesReachAGroup.pg.test.ts.
--
-- @live-proof: to_regprocedure('public.fn_game_invite_contacts(text,uuid,uuid,uuid,uuid,boolean,text)') IS NOT NULL

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

-- One more argument is another function, and two would make the call ambiguous.
DROP FUNCTION public.fn_game_invite_contacts(text, uuid, uuid, uuid, uuid, boolean);

CREATE FUNCTION public.fn_game_invite_contacts(p_kind text, p_club_id uuid DEFAULT NULL::uuid, p_table_id uuid DEFAULT NULL::uuid, p_tournament_id uuid DEFAULT NULL::uuid, p_cluster_id uuid DEFAULT NULL::uuid, p_held boolean DEFAULT false, p_search text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid   uuid := auth.uid();
  g       record;
  v_club  uuid;
  v_owner uuid;
  v_rank  integer;
  v_key   text;
  v_scope uuid[];
  v_open  boolean;
  v_find  text := lower(NULLIF(btrim(COALESCE(p_search, '')), ''));
  v_more  boolean;
  v_out   jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'sign_in_required');
  END IF;
  SELECT * INTO g FROM smarter_private.game_invite_target(
    lower(btrim(COALESCE(p_kind, ''))), p_table_id, p_tournament_id, p_cluster_id, COALESCE(p_held, false));
  IF g.target IS NULL
     OR (g.scope_id IS NOT NULL AND NOT COALESCE(public.fn_poker_can_read_games(g.scope_id), false)) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;
  v_key := g.target || ':' || g.target_id::text;
  v_scope := public.fn_club_scope_ids(g.scope_id);
  -- The rule of smarter_private.game_invite_may_reach, asked once for the game
  -- instead of once for each friend: an owner has thousands.
  v_open := g.scope_id IS NULL
    OR EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = g.scope_id AND c.asset = 'diamonds');

  -- The line and the clubmates are those of the club the sender is inside, and
  -- only while the sender is an active member of it and it runs this game.
  SELECT m.club_id, public.fn_club_role_rank(m.role), c.owner_id INTO v_club, v_rank, v_owner
    FROM public.club_members m JOIN public.clubs c ON c.id = m.club_id
   WHERE m.club_id = p_club_id AND m.user_id = v_uid
     AND m.club_id = ANY (v_scope)
     AND lower(COALESCE(m.status, 'active')) IN ('active', 'approved')
     AND COALESCE(m.membership_lifecycle_status, 'active') = 'active';

  WITH RECURSIVE members AS MATERIALIZED (
    SELECT m.user_id, NULLIF(m.agent_id, m.user_id) AS agent_id, m.role, m.last_active_at
      FROM public.club_members m
     WHERE m.club_id = v_club
       AND lower(COALESCE(m.status, 'active')) IN ('active', 'approved')
       AND COALESCE(m.membership_lifecycle_status, 'active') = 'active'
  ), up(uid, depth, path) AS (
    SELECT m.agent_id, 1, ARRAY[v_uid, m.agent_id] FROM members m
     WHERE m.user_id = v_uid AND m.agent_id IS NOT NULL
    UNION ALL
    SELECT m.agent_id, u.depth + 1, u.path || m.agent_id
      FROM up u JOIN members m ON m.user_id = u.uid
     WHERE m.agent_id IS NOT NULL AND u.depth < 20 AND NOT m.agent_id = ANY (u.path)
  ), down(uid, depth) AS (
    SELECT m.user_id, 1 FROM members m WHERE v_rank BETWEEN 20 AND 79 AND m.agent_id = v_uid
    UNION
    SELECT m.user_id, d.depth + 1 FROM down d JOIN members m ON m.agent_id = d.uid WHERE d.depth < 20
  ), found(uid, source, depth) AS (
    SELECT uid, 'upline', depth FROM up
    UNION ALL
    -- No agent: the player sits directly under the club's owner.
    SELECT v_owner, 'upline', 1 WHERE v_club IS NOT NULL AND NOT EXISTS (SELECT 1 FROM up)
    UNION ALL
    SELECT uid, 'downline', depth FROM down
    UNION ALL
    -- Owners and admins stand above everybody in the club.
    SELECT m.user_id, 'downline', 1 FROM members m WHERE v_rank >= 80
    UNION ALL
    SELECT f.friend, 'friend', 0
      FROM (SELECT friend_id AS friend FROM public.friendships WHERE user_id = v_uid AND status = 'accepted'
            UNION
            SELECT user_id FROM public.friendships WHERE friend_id = v_uid AND status = 'accepted') f
     WHERE v_open OR f.friend IN (
       SELECT m.user_id FROM public.club_members m
        WHERE m.club_id = ANY (v_scope)
          AND lower(COALESCE(m.status, 'active')) IN ('active', 'approved')
          AND COALESCE(m.membership_lifecycle_status, 'active') = 'active')
    UNION ALL
    (SELECT m.user_id, 'clubmate', 0 FROM members m ORDER BY m.last_active_at DESC NULLS LAST LIMIT CASE WHEN v_find IS NULL THEN 200 END)
  ), one AS (
    SELECT DISTINCT ON (f.uid) f.uid, f.source, f.depth,
           bool_or(f.source = 'friend') OVER (PARTITION BY f.uid) AS is_friend
      FROM found f
     WHERE f.uid IS NOT NULL AND f.uid <> v_uid
     ORDER BY f.uid, array_position(ARRAY['upline', 'downline', 'friend', 'clubmate'], f.source), f.depth
  ), past AS (
    SELECT s.recipient_id, count(*) AS times, max(s.sent_at) AS last_at,
           max(s.sent_at) FILTER (WHERE s.target_key = v_key) AS here_at
      FROM smarter_private.ca_game_invite_sends s
     WHERE s.sender_id = v_uid AND s.sent_at > now() - interval '90 days'
     GROUP BY s.recipient_id
  ), online AS (
    SELECT o.user_id FROM public.fn_profile_presence(ARRAY(SELECT uid FROM one)) o WHERE o.is_online
  ), listed AS (
    SELECT o.uid, o.source, o.depth, o.is_friend, past.times, past.last_at, past.here_at,
           online.user_id IS NOT NULL AS is_online, p.username, p.alias, p.display_name,
           p.display_name_preference, p.use_real_name, p.arena_avatar_url, p.level, p.is_vip, p.vip_tier,
           p.vip_expires_at,
           -- The line is never cut to make room for friends.
           row_number() OVER (PARTITION BY o.source IN ('upline', 'downline')
             ORDER BY online.user_id IS NULL, past.last_at DESC NULLS LAST, o.uid) AS place
      FROM one o
      JOIN public.ca_listed_profiles p ON p.id = o.uid
      LEFT JOIN past ON past.recipient_id = o.uid
      LEFT JOIN online ON online.user_id = o.uid
     WHERE v_find IS NULL
        OR position(v_find IN lower(concat_ws(' ', p.username, p.alias))) > 0
  ), kept AS (
    SELECT l.*,
           CASE WHEN smarter_private.game_invite_is_playing(l.uid, g.tournament_id, g.table_id, g.cluster_id)
                  THEN 'playing'
                WHEN l.here_at IS NULL THEN NULL
                WHEN EXISTS (SELECT 1 FROM smarter_private.ca_game_invite_sends s
                               JOIN public.notifications n ON n.id = s.notification_id
                              WHERE s.sender_id = v_uid AND s.recipient_id = l.uid AND s.target_key = v_key
                                AND n.read AND NOT COALESCE(n.data, '{}'::jsonb) ? 'turned_off') THEN 'seen'
                ELSE 'sent' END AS here
      FROM listed l
     WHERE l.place <= CASE WHEN l.source IN ('upline', 'downline') THEN 3000 ELSE 500 END
  )
  SELECT COALESCE(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
           'id', l.uid, 'source', l.source, 'depth', NULLIF(l.depth, 0), 'friend', NULLIF(l.is_friend, false),
           'online', l.is_online, 'times_invited', l.times, 'last_invited_at', l.last_at, 'here', l.here,
           'username', l.username, 'alias', l.alias, 'display_name', l.display_name,
           'display_name_preference', l.display_name_preference, 'use_real_name', l.use_real_name,
           'avatar_url', l.arena_avatar_url, 'level', l.level, 'is_vip', l.is_vip, 'vip_tier', l.vip_tier,
           'vip_expires_at', l.vip_expires_at)) ORDER BY l.is_online DESC, l.last_at DESC NULLS LAST, l.uid),
           '[]'::jsonb),
         count(*) < (SELECT count(*) FROM listed)
    INTO v_out, v_more FROM kept l;

  RETURN jsonb_build_object('ok', true, 'contacts', v_out, 'more', v_more);
END $function$;

REVOKE ALL ON FUNCTION public.fn_game_invite_contacts(text, uuid, uuid, uuid, uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_game_invite_contacts(text, uuid, uuid, uuid, uuid, boolean, text) TO authenticated, service_role;

-- @probe-for: public.fn_game_invite_contacts
DO $probe$
DECLARE
  v_none constant uuid := gen_random_uuid();
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_none, 'role', 'authenticated')::text, true);
  PERFORM public.fn_game_invite_contacts('tournament', v_none, p_tournament_id => v_none, p_search => 'a');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
