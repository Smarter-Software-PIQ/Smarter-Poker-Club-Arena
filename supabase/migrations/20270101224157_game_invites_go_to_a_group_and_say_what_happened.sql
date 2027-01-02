-- 20270101224157_game_invites_go_to_a_group_and_say_what_happened.sql
--
-- GAME INVITES GO TO A GROUP AND SAY WHAT HAPPENED (2027-01-01)
--
-- Owner: "FULLY BUILD, FIX AND ENHANCE ALL OF THESE", over a list that began
-- with "it should also be a 'share with player' where you can share with a
-- upline or downline".
--
-- Measured the same day: since December 23, 75 of 83 invite alerts never
-- reached a phone (no device enrolled), and the sender was told "Invited"
-- every time. One door sent one invite a tap, 30 in ten minutes, so nobody
-- could bring a table's worth of players; and nothing recorded who came.
--
-- 1. smarter_private.game_invite_target names the game an invite is for, and
--    smarter_private.game_invite_deliver sends it to one player or many. Both
--    public doors call it, so they cannot disagree.
-- 2. public.fn_send_game_invite keeps its arguments and answers. New: a player
--    already in the game is not invited to it, and a finished game is refused.
-- 3. public.fn_send_game_invites sends to at most 100 players at once and
--    answers for each, with how many of them may not see it until they return.
--    Limits: 200 invites a sender in ten minutes; a player receives at most
--    six game invites in ten minutes from everybody together.
-- 4. public.fn_game_invite_contacts is the invite list in one read: the whole
--    upline, the downline, friends and clubmates, with who is online, who was
--    invited lately and what became of their invite to this game.
-- 5. public.fn_game_invite_results is the sender's own record: sent, seen,
--    joined, and the hands those players played in the games they joined.
--
-- Every player is treated alike: nothing here reads is_horse.
-- No stored row is changed or removed, except that a sender's invite log is now
-- kept 90 days instead of 7.
--
-- Regression: tests/unit/gameInvitesReachAGroup.pg.test.ts.
--
-- @replaces-md5: public.fn_send_game_invite(uuid,text,uuid,uuid,uuid,text,text)=bb47e8c1ae02b642cb14e3b1662401d7
-- @notification-audience: table_invite=club
-- @live-proof: to_regprocedure('public.fn_send_game_invites(uuid[],text,uuid,uuid,uuid,text,text)') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid WHERE i.relnamespace = 'smarter_private'::regnamespace AND i.relname = 'ca_game_invite_sends_recipient_sent_idx' AND x.indisvalid AND x.indisready AND x.indislive)

CREATE INDEX CONCURRENTLY IF NOT EXISTS ca_game_invite_sends_recipient_sent_idx
  ON smarter_private.ca_game_invite_sends (recipient_id, sent_at DESC);

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_index x
       JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
      WHERE i.relnamespace = 'smarter_private'::regnamespace AND i.relname = 'ca_game_invite_sends_recipient_sent_idx'
        AND x.indisvalid AND x.indisready AND x.indislive) THEN
    RAISE EXCEPTION 'ca_game_invite_sends_recipient_sent_idx is missing or invalid';
  END IF;
  IF md5(pg_get_functiondef('public.fn_send_game_invite(uuid,text,uuid,uuid,uuid,text,text)'::regprocedure))
     <> 'bb47e8c1ae02b642cb14e3b1662401d7' THEN
    RAISE EXCEPTION 'fn_send_game_invite is not the reviewed definition';
  END IF;
END $pre$;

ALTER TABLE smarter_private.ca_game_invite_sends
  ADD COLUMN IF NOT EXISTS scope_id uuid,
  ADD COLUMN IF NOT EXISTS tournament_id uuid,
  ADD COLUMN IF NOT EXISTS table_id uuid,
  ADD COLUMN IF NOT EXISTS cluster_id uuid;

-- The game an invite names, from its own row. target is NULL when there is no
-- such game, or it is over.
CREATE OR REPLACE FUNCTION smarter_private.game_invite_target(
  p_kind text, p_table_id uuid, p_tournament_id uuid, p_cluster_id uuid, p_held boolean,
  OUT target text, OUT target_id uuid, OUT scope_id uuid, OUT name text,
  OUT tournament_id uuid, OUT table_id uuid, OUT cluster_id uuid)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_club uuid;
  v_union uuid;
  v_status text;
  v_row_cluster uuid;
BEGIN
  IF p_kind = 'lightning' THEN
    SELECT g.club_id, g.union_id, g.name INTO v_club, v_union, name
      FROM public.cash_games g WHERE g.id = p_cluster_id;
    IF NOT FOUND THEN RETURN; END IF;
    target := 'lightning'; target_id := p_cluster_id; cluster_id := p_cluster_id;
  ELSIF p_kind = 'tournament' THEN
    tournament_id := p_tournament_id;
    IF p_table_id IS NOT NULL AND (p_held OR tournament_id IS NULL) THEN
      SELECT t.tournament_id INTO tournament_id FROM public.tables t WHERE t.id = p_table_id;
    END IF;
    SELECT tr.club_id, tr.union_id, tr.name, upper(tr.status) INTO v_club, v_union, name, v_status
      FROM public.tournaments tr WHERE tr.id = game_invite_target.tournament_id;
    IF NOT FOUND OR v_status IN ('COMPLETED', 'FINISHED', 'CANCELLED', 'CANCELED') THEN
      tournament_id := NULL; name := NULL; RETURN;
    END IF;
    IF p_held AND p_table_id IS NOT NULL THEN
      -- A seat held for a named player: that table, with its token.
      target := 'table'; target_id := p_table_id; table_id := p_table_id;
    ELSE
      -- Every other tournament invite names the tournament, never the chair.
      target := 'tournament'; target_id := tournament_id;
    END IF;
  ELSIF p_kind = 'cash' THEN
    SELECT t.club_id, t.union_id, t.name, t.cluster_id INTO v_club, v_union, name, v_row_cluster
      FROM public.tables t WHERE t.id = p_table_id;
    IF NOT FOUND THEN RETURN; END IF;
    target := 'table'; target_id := p_table_id; table_id := p_table_id;
    -- The cash game travels only when it is the table's own.
    IF p_cluster_id = v_row_cluster THEN cluster_id := p_cluster_id; END IF;
  ELSE
    RETURN;
  END IF;
  scope_id := COALESCE(v_union, v_club);
END $function$;

REVOKE ALL ON FUNCTION smarter_private.game_invite_target(text, uuid, uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;

-- Whether this player is in the game already, so an invite would be noise.
CREATE OR REPLACE FUNCTION smarter_private.game_invite_is_playing(
  p_user uuid, p_tournament uuid, p_table uuid, p_cluster uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT CASE
    WHEN p_tournament IS NOT NULL THEN EXISTS (
      SELECT 1 FROM public.tournament_players tp
       WHERE tp.tournament_id = p_tournament AND tp.user_id = p_user
         AND tp.status IN ('registered', 'playing'))
    ELSE EXISTS (
      SELECT 1 FROM public.table_seats s JOIN public.tables t ON t.id = s.table_id
       WHERE s.user_id = p_user AND s.left_at IS NULL
         AND (t.id = p_table OR t.cluster_id = p_cluster))
  END
$function$;

REVOKE ALL ON FUNCTION smarter_private.game_invite_is_playing(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION smarter_private.game_invite_deliver(
  p_recipients uuid[], p_kind text, p_table_id uuid, p_tournament_id uuid, p_cluster_id uuid,
  p_invite_code text, p_invite_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_repeat_window   constant interval := interval '60 seconds';
  c_rate_window     constant interval := interval '10 minutes';
  c_sender_limit    constant integer  := 200;
  c_recipient_limit constant integer  := 6;
  c_group_limit     constant integer  := 100;
  v_uid          uuid := auth.uid();
  v_kind         text := lower(btrim(COALESCE(p_kind, '')));
  v_code         text := upper(btrim(COALESCE(p_invite_code, '')));
  v_token        text := NULLIF(btrim(COALESCE(p_invite_token, '')), '');
  v_people       uuid[];
  v_person       uuid;
  g              record;
  v_key          text;
  v_query        text;
  v_path         text;
  v_url          text;
  v_sender       text;
  v_title        text;
  v_message      text;
  v_prior_id     uuid;
  v_prior_at     timestamptz;
  v_used         integer;
  v_oldest       timestamptz;
  v_notification uuid;
  v_status       text;
  v_retry        integer;
  v_results      jsonb := '[]'::jsonb;
  v_sent         uuid[] := '{}';
  v_later        integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'sign_in_required');
  END IF;
  SELECT array_agg(x.id ORDER BY x.n) INTO v_people
    FROM (SELECT u.id, min(u.n) AS n FROM unnest(p_recipients) WITH ORDINALITY u(id, n)
           WHERE u.id IS NOT NULL GROUP BY u.id) x;
  IF v_people IS NULL OR v_kind NOT IN ('cash', 'tournament', 'lightning') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_target');
  END IF;
  IF cardinality(v_people) > c_group_limit THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'too_many_players', 'limit', c_group_limit);
  END IF;
  IF v_token IS NOT NULL AND v_token !~ '^[A-Za-z0-9_-]{4,128}$' THEN
    v_token := NULL;
  END IF;
  IF (v_kind = 'lightning' AND p_cluster_id IS NULL) OR (v_kind = 'cash' AND p_table_id IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_target');
  END IF;

  -- 1. The game, from its own row, and the sender can see it.
  SELECT * INTO g FROM smarter_private.game_invite_target(
    v_kind, p_table_id, p_tournament_id, p_cluster_id, v_token IS NOT NULL);
  IF g.target IS NULL
     OR (g.scope_id IS NOT NULL AND NOT COALESCE(public.fn_poker_can_read_games(g.scope_id), false)) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;

  -- 2. The link, spelled as every shared link spells it.
  IF v_code !~ '^[A-HJ-NP-Z2-9]{7}$' OR NOT EXISTS (
       SELECT 1 FROM public.club_invite_links l WHERE l.code = v_code AND l.inviter_id = v_uid) THEN
    v_code := NULL;
  END IF;
  v_query := concat_ws('&',
    CASE WHEN v_code IS NOT NULL THEN 'i=' || v_code END,
    CASE WHEN g.target = 'table' AND g.cluster_id IS NOT NULL THEN 'cluster=' || g.cluster_id::text END,
    CASE WHEN v_token IS NOT NULL THEN 'invite=' || v_token END);
  v_path := CASE g.target
              WHEN 'tournament' THEN '/tournaments/'
              WHEN 'lightning' THEN '/lightning/'
              ELSE '/table/'
            END || g.target_id::text
            || CASE WHEN v_query <> '' THEN '?' || v_query ELSE '' END;
  v_url := '/hub/club-arena' || v_path;
  v_key := g.target || ':' || g.target_id::text;

  SELECT COALESCE(NULLIF(btrim(p.alias), ''), NULLIF(btrim(p.username), '')) INTO v_sender
    FROM public.profiles p WHERE p.id = v_uid;
  v_sender := COALESCE(v_sender, 'A Friend');
  g.name := COALESCE(NULLIF(btrim(g.name), ''),
              CASE v_kind WHEN 'tournament' THEN 'This Tournament'
                          WHEN 'lightning' THEN 'This Lightning Pool'
                          ELSE 'This Table' END);
  v_title := CASE v_kind WHEN 'tournament' THEN 'Tournament Invite'
                         WHEN 'lightning' THEN 'Lightning Table Invite'
                         ELSE 'Table Invite' END;
  v_message := left(v_sender || ' Invited You To Join ' || g.name, 300);

  -- 3. One sender at a time, so the limits below are counted once.
  PERFORM pg_advisory_xact_lock(hashtextextended('ca_game_invite:' || v_uid::text, 0));
  SELECT count(*), min(s.sent_at) INTO v_used, v_oldest
    FROM smarter_private.ca_game_invite_sends s
   WHERE s.sender_id = v_uid AND s.sent_at > now() - c_rate_window;

  FOREACH v_person IN ARRAY v_people LOOP
    v_notification := NULL;
    v_retry := NULL;
    v_prior_id := NULL;
    IF v_person = v_uid THEN
      v_status := 'self';
    ELSIF NOT smarter_private.game_invite_may_reach(v_uid, g.scope_id, v_person) THEN
      -- The recipient plays in the game's club, or in a club of its union.
      v_status := CASE WHEN g.scope_id IS NULL THEN 'not_allowed' ELSE 'not_a_member' END;
    ELSIF smarter_private.game_invite_is_playing(v_person, g.tournament_id, g.table_id, g.cluster_id) THEN
      v_status := 'already_playing';
    ELSE
      SELECT s.notification_id, s.sent_at INTO v_prior_id, v_prior_at
        FROM smarter_private.ca_game_invite_sends s
       WHERE s.sender_id = v_uid AND s.recipient_id = v_person AND s.target_key = v_key
         AND s.sent_at > now() - c_repeat_window
       ORDER BY s.sent_at DESC LIMIT 1;
      IF FOUND THEN
        v_status := 'already_sent';
        v_notification := v_prior_id;
        v_retry := GREATEST(1, ceil(extract(epoch FROM (v_prior_at + c_repeat_window - now())))::integer);
      ELSIF v_used >= c_sender_limit THEN
        v_status := 'rate_limited';
        v_retry := GREATEST(1, ceil(extract(epoch FROM (v_oldest + c_rate_window - now())))::integer);
      ELSIF (SELECT count(*) FROM smarter_private.ca_game_invite_sends s
              WHERE s.recipient_id = v_person AND s.sent_at > now() - c_rate_window) >= c_recipient_limit THEN
        v_status := 'recipient_busy';
      ELSE
        INSERT INTO public.notifications (user_id, type, title, message, link, action_url, data, read)
        VALUES (
          v_person, 'table_invite', v_title, v_message, v_url, v_url,
          jsonb_build_object(
            'kind', v_kind,
            'table_id', g.table_id, 'tableId', g.table_id,
            'tournament_id', g.tournament_id, 'tournamentId', g.tournament_id,
            'cluster_id', g.cluster_id, 'clusterId', g.cluster_id,
            'table_name', g.name, 'tableName', g.name,
            'invite_code', v_code, 'inviteCode', v_code,
            'invite_token', v_token, 'inviteToken', v_token,
            'from_user_id', v_uid, 'fromUserId', v_uid,
            'from_name', v_sender, 'fromName', v_sender,
            'action_url', v_url),
          false)
        RETURNING id INTO v_notification;
        IF v_notification IS NULL THEN
          v_status := 'not_delivered';
        ELSE
          INSERT INTO smarter_private.ca_game_invite_sends
            (sender_id, recipient_id, target_key, notification_id, scope_id, tournament_id, table_id, cluster_id)
          VALUES (v_uid, v_person, v_key, v_notification, g.scope_id, g.tournament_id, g.table_id, g.cluster_id);
          v_status := 'sent';
          v_used := v_used + 1;
          v_oldest := COALESCE(v_oldest, now());
          v_sent := v_sent || v_person;
        END IF;
      END IF;
    END IF;
    v_results := v_results || jsonb_strip_nulls(jsonb_build_object(
      'user_id', v_person, 'status', v_status, 'notification_id', v_notification,
      'retry_after_seconds', v_retry));
  END LOOP;

  DELETE FROM smarter_private.ca_game_invite_sends s
   WHERE s.sender_id = v_uid AND s.sent_at < now() - interval '90 days';

  -- Neither in the app now nor on an enrolled device: they see it on return.
  IF cardinality(v_sent) > 0 THEN
    SELECT count(*) INTO v_later
      FROM unnest(v_sent) u(id)
     WHERE NOT EXISTS (SELECT 1 FROM public.fn_profile_presence(v_sent) o
                        WHERE o.user_id = u.id AND o.is_online)
       AND NOT EXISTS (SELECT 1 FROM public.push_subscriptions ps
                        WHERE ps.user_id = u.id AND ps.is_active);
  END IF;

  RETURN jsonb_build_object(
    'ok', true, 'target', g.target, 'target_id', g.target_id, 'path', v_path, 'action_url', v_url,
    'sent', cardinality(v_sent), 'seen_later', v_later, 'results', v_results);
END $function$;

REVOKE ALL ON FUNCTION smarter_private.game_invite_deliver(uuid[], text, uuid, uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_send_game_invites(p_recipient_ids uuid[], p_kind text, p_table_id uuid DEFAULT NULL::uuid, p_tournament_id uuid DEFAULT NULL::uuid, p_cluster_id uuid DEFAULT NULL::uuid, p_invite_code text DEFAULT NULL::text, p_invite_token text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT smarter_private.game_invite_deliver(
    p_recipient_ids, p_kind, p_table_id, p_tournament_id, p_cluster_id, p_invite_code, p_invite_token)
$function$;

REVOKE ALL ON FUNCTION public.fn_send_game_invites(uuid[], text, uuid, uuid, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_send_game_invites(uuid[], text, uuid, uuid, uuid, text, text) TO authenticated, service_role;

-- One player. Same arguments and same answers as before, through the same code.
CREATE OR REPLACE FUNCTION public.fn_send_game_invite(p_recipient_id uuid, p_kind text, p_table_id uuid DEFAULT NULL::uuid, p_tournament_id uuid DEFAULT NULL::uuid, p_cluster_id uuid DEFAULT NULL::uuid, p_invite_code text DEFAULT NULL::text, p_invite_token text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_answer jsonb := smarter_private.game_invite_deliver(
    ARRAY[p_recipient_id], p_kind, p_table_id, p_tournament_id, p_cluster_id, p_invite_code, p_invite_token);
  v_one    jsonb := v_answer -> 'results' -> 0;
  v_status text := v_one ->> 'status';
BEGIN
  IF v_status IN ('sent', 'already_sent') THEN
    RETURN (v_answer - 'results' - 'sent') || (v_one - 'user_id' - 'status')
           || jsonb_build_object('duplicate', v_status = 'already_sent');
  ELSIF v_status IS NOT NULL THEN
    RETURN (v_one - 'user_id' - 'status') || jsonb_build_object('ok', false, 'reason', v_status);
  END IF;
  RETURN v_answer;
END $function$;

REVOKE ALL ON FUNCTION public.fn_send_game_invite(uuid, text, uuid, uuid, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_send_game_invite(uuid, text, uuid, uuid, uuid, text, text) TO authenticated, service_role;

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_send_game_invite(uuid,text,uuid,uuid,uuid,text,text)'::regprocedure))
     <> '3c53ef442b68ca5de6dcca7e87ed0089' THEN
    RAISE EXCEPTION 'fn_send_game_invite was not left as reviewed';
  END IF;
END $postimage$;

-- Who the sender can bring to this game, in one read.
CREATE OR REPLACE FUNCTION public.fn_game_invite_contacts(p_kind text, p_club_id uuid DEFAULT NULL::uuid, p_table_id uuid DEFAULT NULL::uuid, p_tournament_id uuid DEFAULT NULL::uuid, p_cluster_id uuid DEFAULT NULL::uuid, p_held boolean DEFAULT false)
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

  -- The line and the clubmates are those of the club the sender is inside, and
  -- only while the sender is an active member of it and it runs this game.
  SELECT m.club_id, public.fn_club_role_rank(m.role), c.owner_id INTO v_club, v_rank, v_owner
    FROM public.club_members m JOIN public.clubs c ON c.id = m.club_id
   WHERE m.club_id = p_club_id AND m.user_id = v_uid
     AND m.club_id = ANY (public.fn_club_scope_ids(g.scope_id))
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
     WHERE smarter_private.game_invite_may_reach(v_uid, g.scope_id, f.friend)
    UNION ALL
    (SELECT m.user_id, 'clubmate', 0 FROM members m ORDER BY m.last_active_at DESC NULLS LAST LIMIT 200)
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
    SELECT o.uid, o.source, o.depth, o.is_friend, past.times, past.last_at,
           online.user_id IS NOT NULL AS is_online, p.username, p.alias, p.display_name,
           p.display_name_preference, p.use_real_name, p.arena_avatar_url, p.level, p.is_vip, p.vip_tier,
           p.vip_expires_at,
           CASE WHEN smarter_private.game_invite_is_playing(o.uid, g.tournament_id, g.table_id, g.cluster_id)
                  THEN 'playing'
                WHEN past.here_at IS NULL THEN NULL
                WHEN EXISTS (SELECT 1 FROM smarter_private.ca_game_invite_sends s
                               JOIN public.notifications n ON n.id = s.notification_id
                              WHERE s.sender_id = v_uid AND s.recipient_id = o.uid AND s.target_key = v_key
                                AND n.read AND NOT COALESCE(n.data, '{}'::jsonb) ? 'turned_off') THEN 'seen'
                ELSE 'sent' END AS here
      FROM one o
      JOIN public.ca_listed_profiles p ON p.id = o.uid
      LEFT JOIN past ON past.recipient_id = o.uid
      LEFT JOIN online ON online.user_id = o.uid
     ORDER BY is_online DESC, past.last_at DESC NULLS LAST, o.source DESC, o.uid
     LIMIT 1000
  )
  SELECT COALESCE(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
           'id', l.uid, 'source', l.source, 'depth', NULLIF(l.depth, 0), 'friend', NULLIF(l.is_friend, false),
           'online', l.is_online, 'times_invited', l.times, 'last_invited_at', l.last_at, 'here', l.here,
           'username', l.username, 'alias', l.alias, 'display_name', l.display_name,
           'display_name_preference', l.display_name_preference, 'use_real_name', l.use_real_name,
           'avatar_url', l.arena_avatar_url, 'level', l.level, 'is_vip', l.is_vip, 'vip_tier', l.vip_tier,
           'vip_expires_at', l.vip_expires_at))), '[]'::jsonb)
    INTO v_out FROM listed l;

  RETURN jsonb_build_object('ok', true, 'contacts', v_out);
END $function$;

REVOKE ALL ON FUNCTION public.fn_game_invite_contacts(text, uuid, uuid, uuid, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_game_invite_contacts(text, uuid, uuid, uuid, uuid, boolean) TO authenticated, service_role;

-- What became of the sender's own invites in one club's games.
CREATE OR REPLACE FUNCTION public.fn_game_invite_results(p_club_id uuid, p_days integer DEFAULT 30)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid  uuid := auth.uid();
  v_days integer := LEAST(GREATEST(COALESCE(p_days, 30), 1), 90);
  v_out  jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'sign_in_required');
  END IF;
  WITH mine AS (
    -- The first invite to each player for each game; a repeat is not another.
    SELECT DISTINCT ON (s.recipient_id, s.target_key) s.recipient_id, s.sent_at, s.notification_id,
           s.tournament_id, s.table_id, s.cluster_id
      FROM smarter_private.ca_game_invite_sends s
     WHERE s.sender_id = v_uid AND s.sent_at > now() - make_interval(days => v_days)
       AND EXISTS (SELECT 1 FROM public.club_members m
                    WHERE m.club_id = p_club_id AND m.user_id = s.recipient_id)
       AND p_club_id = ANY (public.fn_club_scope_ids(s.scope_id))
     ORDER BY s.recipient_id, s.target_key, s.sent_at
  ), played AS (
    SELECT m.*, h.hands,
           COALESCE((SELECT n.read AND NOT COALESCE(n.data, '{}'::jsonb) ? 'turned_off'
                       FROM public.notifications n WHERE n.id = m.notification_id), false) AS seen,
           CASE WHEN m.tournament_id IS NOT NULL THEN EXISTS (
                  SELECT 1 FROM public.tournament_players tp
                   WHERE tp.tournament_id = m.tournament_id AND tp.user_id = m.recipient_id
                     AND tp.registered_at >= m.sent_at)
                ELSE h.hands > 0 END AS joined
      FROM mine m
      CROSS JOIN LATERAL (
        SELECT COALESCE(sum(d.hands_played), 0)::bigint AS hands
          FROM public.club_member_daily_stats d JOIN public.tables t ON t.id = d.table_id
         WHERE d.user_id = m.recipient_id
           AND d.stat_date BETWEEN (m.sent_at AT TIME ZONE 'UTC')::date - 1 AND (m.sent_at AT TIME ZONE 'UTC')::date + 1
           AND d.updated_at >= m.sent_at
           AND (t.tournament_id = m.tournament_id
                OR (m.tournament_id IS NULL AND (t.id = m.table_id OR t.cluster_id = m.cluster_id)))
      ) h
  ), people AS (
    SELECT p.recipient_id, count(*) AS sent, count(*) FILTER (WHERE p.seen OR p.joined) AS seen,
           count(*) FILTER (WHERE p.joined) AS joined,
           COALESCE(sum(p.hands) FILTER (WHERE p.joined), 0)::bigint AS hands, max(p.sent_at) AS last_at
      FROM played p GROUP BY p.recipient_id
  )
  SELECT jsonb_build_object(
           'ok', true, 'days', v_days,
           'sent', COALESCE(sum(x.sent), 0), 'seen', COALESCE(sum(x.seen), 0),
           'joined', COALESCE(sum(x.joined), 0), 'hands', COALESCE(sum(x.hands), 0),
           'players', COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.joined DESC, r.hands DESC, r.sent DESC)
              FROM (SELECT q.recipient_id AS user_id,
                           public.fn_arena_name(c.alias, c.username, c.display_name, NULL, NULL, NULL) AS name,
                           q.sent, q.seen, q.joined, q.hands, q.last_at
                      FROM people q JOIN public.ca_listed_profiles c ON c.id = q.recipient_id
                     ORDER BY q.joined DESC, q.hands DESC, q.sent DESC LIMIT 100) r), '[]'::jsonb))
    INTO v_out FROM people x;
  RETURN v_out;
END $function$;

REVOKE ALL ON FUNCTION public.fn_game_invite_results(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_game_invite_results(uuid, integer) TO authenticated, service_role;

-- @probe-for: smarter_private.game_invite_deliver
-- @probe-for: public.fn_send_game_invites
-- @probe-for: public.fn_send_game_invite
-- @probe-for: public.fn_game_invite_contacts
-- @probe-for: public.fn_game_invite_results
DO $probe$
DECLARE
  v_none constant uuid := gen_random_uuid();
  v_answer jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_none, 'role', 'authenticated')::text, true);
  v_answer := smarter_private.game_invite_deliver(ARRAY[v_none], 'tournament', NULL, v_none, NULL, NULL, NULL);
  IF v_answer ->> 'reason' IS DISTINCT FROM 'not_found' THEN RAISE EXCEPTION 'deliver answered %', v_answer; END IF;
  PERFORM public.fn_send_game_invites(ARRAY[v_none], 'cash', v_none);
  PERFORM public.fn_send_game_invite(v_none, 'lightning', p_cluster_id => v_none);
  PERFORM public.fn_game_invite_contacts('tournament', v_none, p_tournament_id => v_none);
  v_answer := public.fn_game_invite_results(v_none, 30);
  IF v_answer ->> 'sent' IS DISTINCT FROM '0' THEN RAISE EXCEPTION 'results answered %', v_answer; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
