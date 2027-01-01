-- 20261231235634_a_game_invite_stays_inside_its_club.sql
--
-- A GAME INVITE STAYS INSIDE ITS CLUB (2026-12-31)
--
-- Owner: "I just got a request to play a game inside of a club that I'm not a
-- member of. That should never happen ever."
--
-- fn_send_game_invite let a player invite anyone who was a clubmate OR a friend.
-- A friend who had never joined the club was therefore told to come and play a
-- game he could not enter. A game invite now reaches only people who already
-- play in the game's club, or in a club of the union that runs it. Inviting
-- somebody to join a club is another thing and is unchanged.
--
-- The Diamond Arena is open to every player and has no members, so there, and at
-- a game that belongs to no club, a friend may still be invited.
--
-- fn_game_invite_friends tells the invite list which of the caller's own friends
-- it may offer, by the same rule, so it never offers a name the server refuses.
--
-- No row changes.
--
-- Regression: tests/unit/aGameInviteStaysInsideItsClub.pg.test.ts.
--
-- @replaces-md5: public.fn_send_game_invite(uuid,text,uuid,uuid,uuid,text,text)=c2cb37cb892fe63121df627d9a7d1efe
-- @live-proof: position('game_invite_may_reach' in pg_get_functiondef('public.fn_send_game_invite(uuid,text,uuid,uuid,uuid,text,text)'::regprocedure)) > 0

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_send_game_invite(uuid,text,uuid,uuid,uuid,text,text)'::regprocedure))
     <> 'c2cb37cb892fe63121df627d9a7d1efe' THEN
    RAISE EXCEPTION 'fn_send_game_invite is not the reviewed definition';
  END IF;
END $pre$;

-- Whether a game of this club or union may be brought to this player.
CREATE OR REPLACE FUNCTION smarter_private.game_invite_may_reach(p_sender uuid, p_scope uuid, p_recipient uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
      SELECT 1 FROM public.club_members m
       WHERE m.user_id = p_recipient
         AND m.club_id = ANY (public.fn_club_scope_ids(p_scope))
         AND lower(COALESCE(m.status, 'active')) IN ('active', 'approved')
         AND COALESCE(m.membership_lifecycle_status::text, 'active') = 'active')
    OR ((p_scope IS NULL
         OR EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_scope AND c.asset = 'diamonds'))
        AND EXISTS (
          SELECT 1 FROM public.friendships f
           WHERE f.status = 'accepted'
             AND ((f.user_id = p_sender AND f.friend_id = p_recipient)
               OR (f.user_id = p_recipient AND f.friend_id = p_sender))))
$function$;

REVOKE ALL ON FUNCTION smarter_private.game_invite_may_reach(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_send_game_invite(p_recipient_id uuid, p_kind text, p_table_id uuid DEFAULT NULL::uuid, p_tournament_id uuid DEFAULT NULL::uuid, p_cluster_id uuid DEFAULT NULL::uuid, p_invite_code text DEFAULT NULL::text, p_invite_token text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_repeat_window constant interval := interval '60 seconds';
  c_rate_window   constant interval := interval '10 minutes';
  c_rate_limit    constant integer  := 30;
  v_uid           uuid := auth.uid();
  v_kind          text := lower(btrim(COALESCE(p_kind, '')));
  v_target        text;
  v_target_id     uuid;
  v_tournament_id uuid;
  v_table_id      uuid;
  v_cluster       uuid;
  v_club          uuid;
  v_union         uuid;
  v_scope         uuid;
  v_name          text;
  v_row_cluster   uuid;
  v_code          text := upper(btrim(COALESCE(p_invite_code, '')));
  v_token         text := NULLIF(btrim(COALESCE(p_invite_token, '')), '');
  v_key           text;
  v_query         text;
  v_path          text;
  v_url           text;
  v_sender        text;
  v_title         text;
  v_message       text;
  v_prior_id      uuid;
  v_prior_at      timestamptz;
  v_recent        integer;
  v_oldest        timestamptz;
  v_notification  uuid;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'sign_in_required');
  END IF;
  IF p_recipient_id IS NULL OR v_kind NOT IN ('cash', 'tournament', 'lightning') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_target');
  END IF;
  IF p_recipient_id = v_uid THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'self');
  END IF;
  IF v_token IS NOT NULL AND v_token !~ '^[A-Za-z0-9_-]{4,128}$' THEN
    v_token := NULL;
  END IF;

  -- 1. The game the invite names, from its own row.
  IF v_kind = 'lightning' THEN
    IF p_cluster_id IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_target');
    END IF;
    SELECT g.club_id, g.union_id, g.name INTO v_club, v_union, v_name
      FROM public.cash_games g WHERE g.id = p_cluster_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
    END IF;
    v_target := 'lightning';
    v_target_id := p_cluster_id;
  ELSIF v_kind = 'tournament' THEN
    IF p_table_id IS NOT NULL AND v_token IS NOT NULL THEN
      -- A Heads Up seat held for a named player: that table, with its token.
      SELECT t.club_id, t.union_id, t.tournament_id INTO v_club, v_union, v_tournament_id
        FROM public.tables t WHERE t.id = p_table_id;
      IF NOT FOUND OR v_tournament_id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
      END IF;
      SELECT tr.name INTO v_name FROM public.tournaments tr WHERE tr.id = v_tournament_id;
      v_target := 'table';
      v_target_id := p_table_id;
      v_table_id := p_table_id;
    ELSE
      -- Every other tournament invite names the tournament, never the chair.
      v_tournament_id := p_tournament_id;
      IF v_tournament_id IS NULL AND p_table_id IS NOT NULL THEN
        SELECT t.tournament_id INTO v_tournament_id FROM public.tables t WHERE t.id = p_table_id;
      END IF;
      IF v_tournament_id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
      END IF;
      SELECT tr.club_id, tr.union_id, tr.name INTO v_club, v_union, v_name
        FROM public.tournaments tr WHERE tr.id = v_tournament_id;
      IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
      END IF;
      v_target := 'tournament';
      v_target_id := v_tournament_id;
    END IF;
  ELSE
    IF p_table_id IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_target');
    END IF;
    SELECT t.club_id, t.union_id, t.name, t.cluster_id INTO v_club, v_union, v_name, v_row_cluster
      FROM public.tables t WHERE t.id = p_table_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
    END IF;
    v_target := 'table';
    v_target_id := p_table_id;
    v_table_id := p_table_id;
    -- The cash game travels only when it is the table's own.
    IF p_cluster_id IS NOT NULL AND p_cluster_id = v_row_cluster THEN
      v_cluster := p_cluster_id;
    END IF;
  END IF;

  -- 2. The sender can see the game (the RESTRICTIVE SELECT policies' rule).
  v_scope := COALESCE(v_union, v_club);
  IF v_scope IS NOT NULL AND NOT COALESCE(public.fn_poker_can_read_games(v_scope), false) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;

  -- 3. The recipient already plays in the game's club, or in a club of its
  --    union. Being the sender's friend is not enough (20261231235634).
  IF NOT smarter_private.game_invite_may_reach(v_uid, v_scope, p_recipient_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason',
      CASE WHEN v_scope IS NULL THEN 'not_allowed' ELSE 'not_a_member' END);
  END IF;

  -- 4. The link, spelled as every shared link spells it.
  IF v_code !~ '^[A-HJ-NP-Z2-9]{7}$' OR NOT EXISTS (
       SELECT 1 FROM public.club_invite_links l WHERE l.code = v_code AND l.inviter_id = v_uid) THEN
    v_code := NULL;
  END IF;
  v_query := concat_ws('&',
    CASE WHEN v_code IS NOT NULL THEN 'i=' || v_code END,
    CASE WHEN v_cluster IS NOT NULL THEN 'cluster=' || v_cluster::text END,
    CASE WHEN v_token IS NOT NULL THEN 'invite=' || v_token END);
  v_path := CASE v_target
              WHEN 'tournament' THEN '/tournaments/'
              WHEN 'lightning' THEN '/lightning/'
              ELSE '/table/'
            END || v_target_id::text
            || CASE WHEN v_query <> '' THEN '?' || v_query ELSE '' END;
  v_url := '/hub/club-arena' || v_path;

  -- 5 and 6. One invite per sender, recipient and game a minute; 30 in ten.
  PERFORM pg_advisory_xact_lock(hashtextextended('ca_game_invite:' || v_uid::text, 0));
  v_key := v_target || ':' || v_target_id::text;

  SELECT s.notification_id, s.sent_at INTO v_prior_id, v_prior_at
    FROM smarter_private.ca_game_invite_sends s
   WHERE s.sender_id = v_uid
     AND s.recipient_id = p_recipient_id
     AND s.target_key = v_key
     AND s.sent_at > now() - c_repeat_window
   ORDER BY s.sent_at DESC
   LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'ok', true, 'duplicate', true, 'notification_id', v_prior_id,
      'target', v_target, 'target_id', v_target_id, 'path', v_path, 'action_url', v_url,
      'retry_after_seconds', GREATEST(1, ceil(extract(epoch FROM (v_prior_at + c_repeat_window - now())))::integer));
  END IF;

  SELECT count(*), min(s.sent_at) INTO v_recent, v_oldest
    FROM smarter_private.ca_game_invite_sends s
   WHERE s.sender_id = v_uid AND s.sent_at > now() - c_rate_window;
  IF v_recent >= c_rate_limit THEN
    RETURN jsonb_build_object(
      'ok', false, 'reason', 'rate_limited',
      'retry_after_seconds', GREATEST(1, ceil(extract(epoch FROM (v_oldest + c_rate_window - now())))::integer));
  END IF;

  SELECT COALESCE(NULLIF(btrim(p.alias), ''), NULLIF(btrim(p.username), '')) INTO v_sender
    FROM public.profiles p WHERE p.id = v_uid;
  v_sender := COALESCE(v_sender, 'A Friend');
  v_name := COALESCE(NULLIF(btrim(v_name), ''),
              CASE v_kind WHEN 'tournament' THEN 'This Tournament'
                          WHEN 'lightning' THEN 'This Lightning Pool'
                          ELSE 'This Table' END);
  v_title := CASE v_kind WHEN 'tournament' THEN 'Tournament Invite'
                         WHEN 'lightning' THEN 'Lightning Table Invite'
                         ELSE 'Table Invite' END;
  v_message := left(v_sender || ' Invited You To Join ' || v_name, 300);

  INSERT INTO public.notifications (user_id, type, title, message, link, action_url, data, read)
  VALUES (
    p_recipient_id, 'table_invite', v_title, v_message, v_url, v_url,
    jsonb_build_object(
      'kind', v_kind,
      'table_id', v_table_id, 'tableId', v_table_id,
      'tournament_id', v_tournament_id, 'tournamentId', v_tournament_id,
      'cluster_id', COALESCE(v_cluster, CASE WHEN v_target = 'lightning' THEN v_target_id END),
      'clusterId', COALESCE(v_cluster, CASE WHEN v_target = 'lightning' THEN v_target_id END),
      'table_name', v_name, 'tableName', v_name,
      'invite_code', v_code, 'inviteCode', v_code,
      'invite_token', v_token, 'inviteToken', v_token,
      'from_user_id', v_uid, 'fromUserId', v_uid,
      'from_name', v_sender, 'fromName', v_sender,
      'action_url', v_url),
    false)
  RETURNING id INTO v_notification;

  IF v_notification IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_delivered');
  END IF;

  INSERT INTO smarter_private.ca_game_invite_sends (sender_id, recipient_id, target_key, notification_id)
  VALUES (v_uid, p_recipient_id, v_key, v_notification);
  DELETE FROM smarter_private.ca_game_invite_sends s
   WHERE s.sender_id = v_uid AND s.sent_at < now() - interval '7 days';

  RETURN jsonb_build_object(
    'ok', true, 'duplicate', false, 'notification_id', v_notification,
    'target', v_target, 'target_id', v_target_id, 'path', v_path, 'action_url', v_url);
END;
$function$;

-- The caller's own accepted friends who may be invited to this club's games.
CREATE OR REPLACE FUNCTION public.fn_game_invite_friends(p_club_id uuid)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT x.friend
    FROM (SELECT COALESCE(c.union_id, c.id) AS scope FROM public.clubs c WHERE c.id = p_club_id) s
    CROSS JOIN LATERAL (
      SELECT f.friend_id AS friend FROM public.friendships f
       WHERE f.user_id = auth.uid() AND f.status = 'accepted'
      UNION
      SELECT f.user_id FROM public.friendships f
       WHERE f.friend_id = auth.uid() AND f.status = 'accepted') x
   WHERE public.fn_poker_can_read_games(s.scope)
     AND smarter_private.game_invite_may_reach(auth.uid(), s.scope, x.friend)
$function$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_send_game_invite(uuid,text,uuid,uuid,uuid,text,text)'::regprocedure))
     <> 'bb47e8c1ae02b642cb14e3b1662401d7' THEN
    RAISE EXCEPTION 'installed: %', md5(pg_get_functiondef('public.fn_send_game_invite(uuid,text,uuid,uuid,uuid,text,text)'::regprocedure));
  END IF;
END $post$;

REVOKE ALL ON FUNCTION public.fn_send_game_invite(uuid,text,uuid,uuid,uuid,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_send_game_invite(uuid,text,uuid,uuid,uuid,text,text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_game_invite_friends(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_game_invite_friends(uuid) TO authenticated, service_role;

-- Reads only: a game that does not exist, and a caller with no friends.
-- @probe-for: public.fn_send_game_invite
-- @probe-for: public.fn_game_invite_friends
-- @probe-for: smarter_private.game_invite_may_reach
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  IF public.fn_send_game_invite(gen_random_uuid(), 'tournament', NULL, gen_random_uuid()) ->> 'reason'
       IS DISTINCT FROM 'not_found'
     OR smarter_private.game_invite_may_reach(gen_random_uuid(), gen_random_uuid(), gen_random_uuid())
     OR EXISTS (SELECT 1 FROM public.fn_game_invite_friends(gen_random_uuid())) THEN
    RAISE EXCEPTION 'a game invite is judged wrongly';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
