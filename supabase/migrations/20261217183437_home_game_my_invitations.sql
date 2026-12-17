-- ═══════════════════════════════════════════════════════════════════════
-- 20261217183437_home_game_my_invitations.sql
-- ═══════════════════════════════════════════════════════════════════════
-- TIER:        2 (replaces one read-only RPC; no table, no data change)
-- AUTHOR:      Home Games UI lane
-- AFFECTS:     public.hg_my_nights(boolean)
-- IRREVERSIBLE: no
--
-- WHY:
--   An invited player had no single place to see what was waiting for them.
--   A standby seat offer showed only as a "queue" flag on one game card, and
--   a seat swap request was visible only inside that game's lineup, so a
--   player who opened My Poker Nights from an alert could not answer it.
--
-- HOW:
--   hg_my_nights gains an 'invitations' array (full read only, not compact):
--   open seat offers (hg_seat_queue state 'offered' before offered_until) and
--   pending seat swap requests (hg_exchange to the viewer's reservation, within
--   the 10 minute window hg_command enforces), plus one-time invitations once
--   hg_invitations carries an addressee. Every branch is keyed on auth.uid();
--   no other user's invitation can be returned. The rest of the function is
--   the production definition verbatim (preimage checked below).
-- ═══════════════════════════════════════════════════════════════════════
--
-- ROLLBACK: re-apply the hg_my_nights definition from 20261217031100_home_game_floor.sql
-- (production preimage md5 4bfaca94e8854bf13098601bde8c8323).
-- @live-proof: position('''invitations''' IN pg_get_functiondef('public.hg_my_nights(boolean)'::regprocedure)) > 0
-- @live-proof: md5(pg_get_functiondef('public.hg_my_nights(boolean)'::regprocedure)) = 'b6c04868eed7d06c2fcbe3a523229403'
BEGIN;
SET LOCAL lock_timeout='3s';
DO $pre$
BEGIN
 IF md5(pg_get_functiondef('public.hg_my_nights(boolean)'::regprocedure)) IS DISTINCT FROM '4bfaca94e8854bf13098601bde8c8323'
 THEN RAISE EXCEPTION 'hg_my_nights preimage drift'; END IF;
END $pre$;
CREATE OR REPLACE FUNCTION public.hg_my_nights(p_compact boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE viewer uuid:=auth.uid(); result jsonb;
BEGIN
 IF viewer IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
 WITH mine AS (
   SELECT e.id,e.group_id,e.title,coalesce(e.host_id,h.owner_id) AS host_id,e.scheduled_date,e.start_time,e.end_time,e.status,e.game_type,e.stakes,
     coalesce(nullif(e.timezone,''),nullif(h.timezone,''),'America/Chicago') timezone,
     h.name,h.club_code,v.response AS my_rsvp,v.is_confirmed AS my_confirmed,
     v.checked_in_at IS NOT NULL AS arrived,q.state AS queue,q.offered_until AS deadline,
     e.status='completed' AS past
   FROM public.commander_home_groups h JOIN public.commander_home_games e ON e.group_id=h.id
   LEFT JOIN public.commander_home_rsvps v ON v.game_id=e.id AND v.user_id=viewer
   LEFT JOIN public.hg_seat_queue q ON q.game_id=e.id AND q.user_id=viewer AND (q.state='waiting' OR (q.state='offered' AND q.offered_until>now()))
   WHERE h.is_active AND (h.owner_id=viewer OR EXISTS(SELECT 1 FROM public.commander_home_members m
     WHERE m.group_id=h.id AND m.user_id=viewer AND m.status='approved' AND m.banned_at IS NULL))
   AND NOT EXISTS(SELECT 1 FROM public.commander_home_members m WHERE m.group_id=h.id AND m.user_id=viewer
       AND (m.status IN ('declined','banned') OR m.banned_at IS NOT NULL))
   AND (e.status='in_progress' OR (e.status IN ('scheduled','confirmed') AND
     e.scheduled_date>=(now() AT TIME ZONE coalesce(nullif(e.timezone,''),nullif(h.timezone,''),'America/Chicago'))::date)
     OR (NOT p_compact AND e.status='completed' AND (v.response='yes' OR v.checked_in_at IS NOT NULL)))
   AND (NOT p_compact OR v.response='yes' OR q.state='offered')
 ), ranked AS (
   SELECT mine.*,row_number() OVER (PARTITION BY past ORDER BY coalesce(queue='offered',false) DESC,
     (status='in_progress') DESC,CASE WHEN past THEN scheduled_date END DESC,
     (scheduled_date+start_time) AT TIME ZONE timezone,id) AS pos FROM mine
 )
 SELECT coalesce(jsonb_agg(to_jsonb(g)||jsonb_build_object(
   'commander_home_groups',jsonb_build_object('name',g.name,'timezone',g.timezone),
   'coming',(SELECT count(*) FROM public.commander_home_rsvps v WHERE v.game_id=g.id AND v.response='yes'),
   'friends',CASE WHEN NOT g.past THEN (SELECT count(DISTINCT r.user_id)
     FROM public.commander_home_seat_reservations r JOIN public.commander_home_game_tables t ON t.id=r.table_id
     WHERE t.game_id=g.id AND t.status IN ('running','open_for_rsvp') AND r.status IN ('reserved','seated')
       AND NOT r.is_guest AND EXISTS(SELECT 1 FROM public.friendships f WHERE f.status='accepted'
           AND ((f.user_id=viewer AND f.friend_id=r.user_id) OR (f.friend_id=viewer AND f.user_id=r.user_id)))) END,
   'spot',(SELECT jsonb_build_object('table',t.table_number,'seat',r.seat_number,'status',r.status)
     FROM public.commander_home_seat_reservations r JOIN public.commander_home_game_tables t ON t.id=r.table_id
     WHERE t.game_id=g.id AND t.status IN ('running','open_for_rsvp') AND r.user_id=viewer
       AND NOT r.is_guest AND r.status IN ('reserved','seated') LIMIT 1),
   'playing',CASE WHEN NOT p_compact AND NOT g.past THEN (
     SELECT count(*) FROM public.commander_home_seat_reservations r JOIN public.commander_home_game_tables t ON t.id=r.table_id
       LEFT JOIN public.hg_ticket k ON k.reservation=r.id
     WHERE t.game_id=g.id AND t.status='running' AND r.status='seated' AND k.away_since IS NULL) END,
   'open',CASE WHEN NOT p_compact AND NOT g.past THEN (SELECT coalesce(sum(greatest(0,t.max_seats-
      (SELECT count(*) FROM public.commander_home_seat_reservations r WHERE r.table_id=t.id AND r.status IN ('reserved','seated'))-
      (SELECT count(*) FROM public.hg_seat_queue q WHERE q.table_id=t.id AND q.state='offered'))),0)
     FROM public.commander_home_game_tables t WHERE t.game_id=g.id AND t.status='open_for_rsvp') END
 ) ORDER BY g.past,g.pos),'[]'::jsonb) INTO result FROM ranked g WHERE g.pos<=CASE WHEN p_compact THEN 1 WHEN g.past THEN 20 ELSE 100 END;
 RETURN jsonb_build_object('events',result,'rooms',CASE WHEN NOT p_compact THEN (
   SELECT coalesce(jsonb_agg(jsonb_build_object('id',h.id,'name',h.name,'code',CASE WHEN h.owner_id=viewer OR m.status='approved' THEN h.club_code END,
       'pending',CASE WHEN h.owner_id=viewer THEN false ELSE m.status='pending' END) ORDER BY h.name,h.id),'[]'::jsonb)
   FROM public.commander_home_groups h LEFT JOIN public.commander_home_members m ON m.group_id=h.id AND m.user_id=viewer
   WHERE h.is_active AND m.banned_at IS NULL AND coalesce(m.status,'') NOT IN ('banned','declined')
     AND (h.owner_id=viewer OR m.status IN ('approved','pending'))
 ) END,
 -- Invitations addressed to the viewer and still open (2026-12-17). Every
 -- branch filters on the viewer's own id, so another user's invitation can
 -- never appear. Seat offers and swap requests are answered through
 -- hg_lineup_action ('accept'/'decline', 'cmd_accept_swap'/'cmd_decline_swap').
 'invitations',CASE WHEN NOT p_compact THEN (SELECT coalesce(jsonb_agg(i ORDER BY i->>'until',i->>'id'),'[]'::jsonb) FROM (
   SELECT jsonb_build_object('kind','seat_offer','id',q.offer_id,'game',e.id,'group',h.id,'name',h.name,'title',e.title,
       'date',e.scheduled_date,'time',e.start_time,'zone',coalesce(nullif(e.timezone,''),nullif(h.timezone,''),'America/Chicago'),
       'table',t.table_number,'seat',q.seat_number,'until',q.offered_until) i
     FROM public.hg_seat_queue q JOIN public.commander_home_games e ON e.id=q.game_id
     JOIN public.commander_home_groups h ON h.id=e.group_id
     LEFT JOIN public.commander_home_game_tables t ON t.id=q.table_id
    WHERE q.user_id=viewer AND q.state='offered' AND q.offer_id IS NOT NULL AND q.offered_until>now()
      AND h.is_active AND e.status IN ('scheduled','confirmed','in_progress')
      AND (h.owner_id=viewer OR EXISTS(SELECT 1 FROM public.commander_home_members m WHERE m.group_id=h.id
        AND m.user_id=viewer AND m.status='approved' AND m.banned_at IS NULL))
   UNION ALL
   SELECT jsonb_build_object('kind','seat_swap','id',x.id,'game',e.id,'group',h.id,'name',h.name,'title',e.title,
       'date',e.scheduled_date,'time',e.start_time,'zone',coalesce(nullif(e.timezone,''),nullif(h.timezone,''),'America/Chicago'),
       'table',t.table_number,'seat',x.old_seat,'until',x.created_at+interval '10 minutes')
     FROM public.hg_exchange x JOIN public.commander_home_seat_reservations r ON r.id=x.recipient
     JOIN public.commander_home_games e ON e.id=x.game_id JOIN public.commander_home_groups h ON h.id=e.group_id
     LEFT JOIN public.commander_home_game_tables t ON t.id=x.old_table
    WHERE r.user_id=viewer AND r.status='reserved' AND NOT r.is_guest AND x.state='pending'
      AND x.created_at>now()-interval '10 minutes'
      AND h.is_active AND e.status IN ('scheduled','confirmed','in_progress')
      AND (h.owner_id=viewer OR EXISTS(SELECT 1 FROM public.commander_home_members m WHERE m.group_id=h.id
        AND m.user_id=viewer AND m.status='approved' AND m.banned_at IS NULL))
   UNION ALL
   -- One-time invitations carry no addressee today. Read as jsonb so an
   -- addressee column ('invitee') added by the trust lane is honoured without
   -- this function changing; until then this branch returns nothing.
   SELECT jsonb_build_object('kind','one_time','id',v.id,'group',h.id,'name',h.name,'until',v.expires_at)
     FROM public.hg_invitations v JOIN public.commander_home_groups h ON h.id=v.group_id
    WHERE (to_jsonb(v)->>'invitee')=viewer::text AND NOT v.revoked AND NOT v.redeemed AND v.expires_at>now() AND h.is_active
      AND NOT EXISTS(SELECT 1 FROM public.commander_home_members m WHERE m.group_id=h.id AND m.user_id=viewer
        AND (m.status IN ('approved','declined','banned') OR m.banned_at IS NOT NULL))
 ) z(i)) END);
END $function$;
REVOKE ALL ON FUNCTION public.hg_my_nights(boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hg_my_nights(boolean) TO authenticated;
COMMENT ON FUNCTION public.hg_my_nights(boolean) IS
 'The signed-in player''s Home Game schedule, rooms and open invitations addressed to them (seat offers, swap requests, addressed one-time invitations).';
-- Function probes (Club Arena law a-migration-proves-its-functions-before-commit):
-- each runs the new body once as the first account found (or none), accepts the
-- function's own refusals for the made-up ids it is given, and is always undone.
-- @probe-for: public.hg_my_nights
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.hg_my_nights(false);
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
