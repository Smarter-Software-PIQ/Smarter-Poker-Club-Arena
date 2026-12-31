-- 20261231100142_the_mini_jackpot_names_its_bad_beat_holder_100142.sql
--
-- THE MINI JACKPOT NAMES ITS BAD BEAT HOLDER (2026-12-31, from #6738).
--
-- The Previous Winners list and the jackpot hand page showed every Mini Bad Beat
-- Jackpot with its two players swapped: the winner of the hand as the bad beat,
-- and the player who took the 50 percent share as the hand winner. The money was
-- always right. A main payout stores the jackpot's winner in winner_user_id; a
-- mini payout stores the hand's winner there, and both reads assumed the main
-- shape. Read on 2026-12-31: in each of the last eight minis (November 27 to
-- December 31) the larger share went to loser_user_id. The mini's hands were also
-- never named, although the payout has always recorded them in its metadata.
--
-- Two reads change. No payout, row or grant does.
--
-- @replaces-md5: public.fn_bbj_recent_hits(uuid,integer,timestamp with time zone,uuid,text)=a84922b69220bdcff9a58bee02c2edc4
-- @replaces-md5: public.fn_bbj_hand_detail(uuid)=9d04f50938f10831d50dcf4137430cfd
-- @live-proof: position('A MINI ROW IS STORED THE OTHER WAY ROUND' IN pg_get_functiondef('public.fn_bbj_recent_hits(uuid,integer,timestamp with time zone,uuid,text)'::regprocedure))>0 AND position('A MINI ROW IS STORED THE OTHER WAY ROUND' IN pg_get_functiondef('public.fn_bbj_hand_detail(uuid)'::regprocedure))>0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_bbj_recent_hits(uuid,integer,timestamp with time zone,uuid,text)'::regprocedure))
     <> 'a84922b69220bdcff9a58bee02c2edc4' THEN
    RAISE EXCEPTION 'PREIMAGE: fn_bbj_recent_hits changed since it was read';
  END IF;
  IF md5(pg_get_functiondef('public.fn_bbj_hand_detail(uuid)'::regprocedure))
     <> '9d04f50938f10831d50dcf4137430cfd' THEN
    RAISE EXCEPTION 'PREIMAGE: fn_bbj_hand_detail changed since it was read';
  END IF;
END
$preimage$;

CREATE OR REPLACE FUNCTION public.fn_bbj_recent_hits(p_pool_id uuid, p_limit integer DEFAULT 5, p_before timestamp with time zone DEFAULT NULL::timestamp with time zone, p_before_id uuid DEFAULT NULL::uuid, p_kind text DEFAULT NULL::text)
 RETURNS TABLE(payout_id uuid, awarded_at timestamp with time zone, hand_number bigint, total_payout numeric, bad_beat_user_id uuid, bad_beat_player_number text, bad_beat_avatar_url text, bad_beat_name text, bad_beat_hand text, bad_beat_amount numeric, bad_beat_cards jsonb, hand_winner_name text, hand_winner_hand text, hand_winner_amount numeric, hand_winner_cards jsonb, board jsonb, game_variant text, small_blind numeric, big_blind numeric, table_player_count integer, recipients jsonb, total_hits integer, kind text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH pool_total AS (
    SELECT count(*)::int AS n FROM public.bbj_payouts p
     WHERE p.pool_id = p_pool_id
       AND (p_kind IS NULL OR COALESCE(p.kind, 'main') = p_kind)
  ),
  top_payouts AS (
    -- A MINI ROW IS STORED THE OTHER WAY ROUND. In a main row "winner" is the
    -- winner of the jackpot, who lost the hand; fn_bbj_mini_payout writes the
    -- winner of the hand there. Turned round here, once, for everything below.
    SELECT (CASE WHEN p.kind = 'mini' THEN jsonb_populate_record(p, jsonb_build_object(
              'winner_user_id', p.loser_user_id, 'loser_user_id', p.winner_user_id)) ELSE p END).*
    FROM public.bbj_payouts p
    WHERE p.pool_id = p_pool_id
      AND (p_kind IS NULL OR COALESCE(p.kind, 'main') = p_kind)
      AND (
        p_before IS NULL
        OR (p_before_id IS NULL AND p.created_at < p_before)
        OR (p_before_id IS NOT NULL AND (p.created_at, p.id) < (p_before, p_before_id))
      )
    ORDER BY p.created_at DESC, p.id DESC
    LIMIT GREATEST(1, LEAST(p_limit, 25))
  ),
  hits AS (
    SELECT p.*,
           CASE WHEN p.kind = 'mini' THEN COALESCE(w.loser_hand, p.metadata->>'loser_hand') ELSE w.winner_hand END AS winner_hand,
           CASE WHEN p.kind = 'mini' THEN COALESCE(w.winner_hand, p.metadata->>'winner_hand') ELSE w.loser_hand END AS loser_hand,
           CASE WHEN p.kind = 'mini' THEN w.loser_display_name ELSE w.winner_display_name END AS winner_display_name,
           CASE WHEN p.kind = 'mini' THEN w.winner_display_name ELSE w.loser_display_name END AS loser_display_name,
           h.board AS raw_board, h.hole_cards, h.game_variant, h.small_blind, h.big_blind
    FROM top_payouts p
    LEFT JOIN public.bbj_winners w ON w.table_id = p.table_id AND w.hand_number = p.hand_number
    LEFT JOIN public.hand_history h ON h.table_id = p.table_id AND h.hand_number = p.hand_number
  )
  SELECT
    x.id,
    x.created_at,
    x.hand_number,
    x.total_amount,
    x.winner_user_id,
    bb.player_number::text,
    -- THE CLUB AVATAR. profiles.arena_avatar_url is Club Arena's own column
    -- (library art); profiles.avatar_url is the social media photo and is not
    -- ours to display. No fallback to it, exactly as the felt does it - an
    -- unset arena avatar draws the generated monogram client-side instead.
    NULLIF(bb.arena_avatar_url, ''),
    COALESCE(public.fn_arena_name(bb.alias, bb.username, bb.display_name, bb.first_name, bb.last_name, bb.full_name), CASE WHEN bb.id IS NOT NULL THEN x.winner_display_name END, 'Player'),
    x.winner_hand,
    (SELECT r.amount FROM public.bbj_payout_recipients r
      WHERE r.payout_id = x.id AND r.user_id = x.winner_user_id),
    x.hole_cards -> (x.winner_user_id::text),
    COALESCE(public.fn_arena_name(hw.alias, hw.username, hw.display_name, hw.first_name, hw.last_name, hw.full_name), CASE WHEN hw.id IS NOT NULL THEN x.loser_display_name END, 'Player'),
    x.loser_hand,
    (SELECT r.amount FROM public.bbj_payout_recipients r
      WHERE r.payout_id = x.id AND r.user_id = x.loser_user_id),
    x.hole_cards -> (x.loser_user_id::text),
    CASE
      WHEN jsonb_typeof(x.raw_board) = 'array' THEN (
        SELECT COALESCE(jsonb_agg(
                 jsonb_build_object(
                   'rank', regexp_replace(card, '(hearts|diamonds|clubs|spades)$', ''),
                   'suit', substring(card from '(hearts|diamonds|clubs|spades)$')
                 ) ORDER BY ord), '[]'::jsonb)
        FROM jsonb_array_elements_text(x.raw_board) WITH ORDINALITY AS arr(card, ord)
        WHERE substring(card from '(hearts|diamonds|clubs|spades)$') IS NOT NULL
      )
      ELSE '[]'::jsonb
    END,
    x.game_variant,
    x.small_blind,
    x.big_blind,
    x.table_player_count,
    COALESCE((
      SELECT jsonb_agg(
               jsonb_build_object(
                 'name', COALESCE(public.fn_arena_name(pr.alias, pr.username, pr.display_name, pr.first_name, pr.last_name, pr.full_name), pr.username, 'Player'),
                 'amount', r.amount,
                 'role', CASE
                           WHEN r.user_id = x.winner_user_id THEN 'bad_beat'
                           WHEN r.user_id = x.loser_user_id  THEN 'hand_winner'
                           ELSE 'table'
                         END
               ) ORDER BY r.amount DESC)
      FROM public.bbj_payout_recipients r
      LEFT JOIN public.profiles pr ON pr.id = r.user_id AND public.fn_ca_listed_player(r.user_id)
      WHERE r.payout_id = x.id
    ), '[]'::jsonb),
    (SELECT n FROM pool_total),
    COALESCE(x.kind, 'main')
  FROM hits x
  LEFT JOIN public.profiles bb ON bb.id = x.winner_user_id AND public.fn_ca_listed_player(x.winner_user_id)
  LEFT JOIN public.profiles hw ON hw.id = x.loser_user_id AND public.fn_ca_listed_player(x.loser_user_id)
  ORDER BY x.created_at DESC, x.id DESC;
$function$;

CREATE OR REPLACE FUNCTION public.fn_bbj_hand_detail(p_payout_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- A MINI ROW IS STORED THE OTHER WAY ROUND. In a main row "winner" is the
  -- winner of the jackpot, who lost the hand; fn_bbj_mini_payout writes the
  -- winner of the hand there. Turned round here, once, for everything below.
  WITH pay AS (
    SELECT (CASE WHEN p.kind = 'mini' THEN jsonb_populate_record(p, jsonb_build_object(
              'winner_user_id', p.loser_user_id, 'loser_user_id', p.winner_user_id)) ELSE p END).*
      FROM public.bbj_payouts p WHERE p.id = p_payout_id
  ),
  hh AS (
    SELECT h.* FROM public.hand_history h
    JOIN pay ON h.table_id = pay.table_id AND h.hand_number = pay.hand_number
    ORDER BY h.created_at DESC LIMIT 1
  ),
  win AS (
    SELECT w.pool_amount_at_hit,
           CASE WHEN pay.kind = 'mini' THEN COALESCE(w.loser_hand, pay.metadata->>'loser_hand') ELSE w.winner_hand END AS winner_hand,
           CASE WHEN pay.kind = 'mini' THEN COALESCE(w.winner_hand, pay.metadata->>'winner_hand') ELSE w.loser_hand END AS loser_hand,
           CASE WHEN pay.kind = 'mini' THEN w.loser_display_name ELSE w.winner_display_name END AS winner_display_name,
           CASE WHEN pay.kind = 'mini' THEN w.winner_display_name ELSE w.loser_display_name END AS loser_display_name
    FROM public.bbj_winners w
    JOIN pay ON w.table_id = pay.table_id AND w.hand_number = pay.hand_number
    LIMIT 1
  ),
  seats AS (
    SELECT e.value AS p FROM hh, LATERAL jsonb_array_elements(COALESCE(hh.players, '[]'::jsonb)) e
  ),
  players_out AS (
    SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
          'userId',       s.p->>'userId',
          'username',     COALESCE(public.fn_arena_name(pr.alias, pr.username, pr.display_name, pr.first_name, pr.last_name, pr.full_name), pr.username, s.p->>'username', 'Player'),
          'playerNumber', pr.player_number::text,
          -- The CLUB avatar. profiles.avatar_url is the social media photo and
          -- is not Club Arena's to display.
          'avatarUrl',    NULLIF(pr.arena_avatar_url, ''),
          'seat',         NULLIF(s.p->>'seat', '')::int,
          'stack',        NULLIF(s.p->>'stack', '')::numeric,
          'cards',        COALESCE((SELECT hh.hole_cards -> (s.p->>'userId') FROM hh), 'null'::jsonb)
        ) ORDER BY NULLIF(s.p->>'seat', '')::int), '[]'::jsonb) AS v
    FROM seats s LEFT JOIN public.profiles pr ON pr.id::text = s.p->>'userId'
  ),
  board_out AS (
    SELECT CASE
      WHEN (SELECT community_cards FROM hh) IS NULL THEN '[]'::jsonb
      ELSE COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
                 'rank', regexp_replace(c, '(hearts|diamonds|clubs|spades)$', ''),
                 'suit', substring(c from '(hearts|diamonds|clubs|spades)$')) ORDER BY ord)
        FROM unnest((SELECT community_cards FROM hh)) WITH ORDINALITY AS t(c, ord)
        WHERE substring(c from '(hearts|diamonds|clubs|spades)$') IS NOT NULL
      ), '[]'::jsonb)
    END AS v
  ),
  extra_boards AS (
    SELECT COALESCE(jsonb_agg(b ORDER BY ord), '[]'::jsonb) AS v
    FROM (
      SELECT e.value AS b, e.ordinality AS ord
      FROM hh, LATERAL jsonb_array_elements(COALESCE(hh.rit_boards, '[]'::jsonb))
                       WITH ORDINALITY e(value, ordinality)
      UNION ALL
      SELECT to_jsonb(hh.community_cards2), 1000
      FROM hh WHERE hh.community_cards2 IS NOT NULL
                AND array_length(hh.community_cards2, 1) > 0
    ) t
  ),
  recips AS (
    SELECT COALESCE(jsonb_agg(
             jsonb_build_object(
               'userId', r.user_id,
               'name',   COALESCE(public.fn_arena_name(pr.alias, pr.username, pr.display_name, pr.first_name, pr.last_name, pr.full_name), pr.username, 'Player'),
               -- The summary card has no seat roster to look a number up in,
               -- so it travels with the recipient.
               'playerNumber', pr.player_number::text,
               'amount', r.amount,
               'role',   CASE
                           WHEN r.user_id = (SELECT winner_user_id FROM pay) THEN 'bad_beat'
                           WHEN r.user_id = (SELECT loser_user_id  FROM pay) THEN 'hand_winner'
                           ELSE 'table'
                         END) ORDER BY r.amount DESC), '[]'::jsonb) AS v
    FROM public.bbj_payout_recipients r
    LEFT JOIN public.profiles pr ON pr.id = r.user_id
    WHERE r.payout_id = p_payout_id
  ),
  jackpot AS (
    SELECT jsonb_build_object(
             'payoutId',         p_payout_id,
             -- 2026-09-11: which jackpot this was. A mini hand opened looking
             -- exactly like a main one; the row always knew.
             'kind',             COALESCE((SELECT kind FROM pay), 'main'),
             'total',            (SELECT total_amount FROM pay),
             'badBeatUserId',    (SELECT winner_user_id FROM pay),
             'handWinnerUserId', (SELECT loser_user_id FROM pay),
             'recipients',       (SELECT v FROM recips)) AS v
  )
  SELECT CASE
    -- No such payout. A genuine nothing, and still a NULL.
    WHEN (SELECT count(*) FROM pay) = 0 THEN NULL

    -- THE HAND IS GONE. Everything the payout ledger knows, and an honest flag
    -- saying the street-by-street part is not coming.
    WHEN (SELECT count(*) FROM hh) = 0 THEN jsonb_build_object(
      'handAvailable', false,
      'kind',          COALESCE((SELECT kind FROM pay), 'main'),
      'handNumber',    (SELECT hand_number FROM pay),
      'playedAt',      (SELECT created_at FROM pay),
      'gameVariant',   NULL,
      'tablePlayerCount', (SELECT table_player_count FROM pay),
      -- bbj_winners names the two hands. Note the deliberate inversion the
      -- rest of this feature lives with: in bbj_winners, "winner" is the
      -- winner OF THE JACKPOT (the bad-beat holder, who LOST the hand).
      'badBeatName',   (SELECT COALESCE(NULLIF(winner_display_name,''), 'Player') FROM win),
      'badBeatHand',   (SELECT NULLIF(winner_hand, 'Unknown') FROM win),
      'handWinnerName',(SELECT COALESCE(NULLIF(loser_display_name,''), 'Player') FROM win),
      'handWinnerHand',(SELECT NULLIF(loser_hand, 'Unknown') FROM win),
      'poolAtHit',     (SELECT pool_amount_at_hit FROM win),
      'jackpot',       (SELECT v FROM jackpot)
    )

    ELSE jsonb_build_object(
      'handAvailable', true,
      'kind',        COALESCE((SELECT kind FROM pay), 'main'),
      'handNumber',  (SELECT hand_number FROM hh),
      'playedAt',    COALESCE((SELECT started_at FROM hh), (SELECT created_at FROM hh)),
      'gameVariant', (SELECT game_variant FROM hh),
      'smallBlind',  (SELECT small_blind FROM hh),
      'bigBlind',    (SELECT big_blind FROM hh),
      'potSize',     (SELECT pot_size FROM hh),
      'rakeAmount',  (SELECT rake_amount FROM hh),
      'bbjAmount',   (SELECT bbj_amount FROM hh),
      'buttonSeat',  (SELECT button_seat FROM hh),
      'board',       (SELECT v FROM board_out),
      'extraBoards', (SELECT v FROM extra_boards),
      'players',     (SELECT v FROM players_out),
      'actions',     COALESCE((SELECT jsonb_agg(a ORDER BY ord)
                        FROM jsonb_array_elements((SELECT COALESCE(actions, '[]'::jsonb) FROM hh))
                             WITH ORDINALITY AS t(a, ord)
                        WHERE COALESCE(a->>'userId', '') <> 'system'), '[]'::jsonb),
      'winners',     (SELECT COALESCE(winners, '[]'::jsonb) FROM hh),
      'showdown',    (SELECT COALESCE(showdown, '[]'::jsonb) FROM hh),
      'pots',        (SELECT COALESCE(pots, '[]'::jsonb) FROM hh),
      'jackpot',     (SELECT v FROM jackpot)
    )
  END;
$function$;

REVOKE ALL ON FUNCTION public.fn_bbj_recent_hits(uuid,integer,timestamp with time zone,uuid,text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_bbj_hand_detail(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_bbj_recent_hits(uuid,integer,timestamp with time zone,uuid,text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_bbj_hand_detail(uuid) TO authenticated, service_role;

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_bbj_recent_hits(uuid,integer,timestamp with time zone,uuid,text)'::regprocedure))
     <> '71bb6e24c5d05aa5a2099817efb819c0' THEN
    RAISE EXCEPTION 'POSTIMAGE: fn_bbj_recent_hits is not the qualified body';
  END IF;
  IF md5(pg_get_functiondef('public.fn_bbj_hand_detail(uuid)'::regprocedure))
     <> '711943beeeb886c0aa3eb8e56a66c700' THEN
    RAISE EXCEPTION 'POSTIMAGE: fn_bbj_hand_detail is not the qualified body';
  END IF;
END
$postimage$;

-- @probe-for: public.fn_bbj_recent_hits, public.fn_bbj_hand_detail
DO $probe$
DECLARE
  m record;
BEGIN
  SELECT p.id, p.pool_id, p.loser_user_id INTO m
    FROM public.bbj_payouts p WHERE p.kind = 'mini' ORDER BY p.created_at DESC LIMIT 1;
  IF FOUND THEN
    IF NOT EXISTS (SELECT 1 FROM public.fn_bbj_recent_hits(m.pool_id, 25, NULL, NULL, 'mini') h
                    WHERE h.payout_id = m.id AND h.bad_beat_user_id = m.loser_user_id) THEN
      RAISE EXCEPTION 'PROBE: the newest mini does not name its bad beat holder';
    END IF;
    IF public.fn_bbj_hand_detail(m.id) #>> '{jackpot,badBeatUserId}' IS DISTINCT FROM m.loser_user_id::text THEN
      RAISE EXCEPTION 'PROBE: the mini hand page does not name its bad beat holder';
    END IF;
  END IF;
  IF public.fn_bbj_hand_detail(gen_random_uuid()) IS NOT NULL THEN
    RAISE EXCEPTION 'PROBE: an unknown payout has a page';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

COMMIT;
