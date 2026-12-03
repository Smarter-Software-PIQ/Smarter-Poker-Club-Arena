-- 20261203061556_anonymous_table_jackpot_and_nemesis_reads_name_the_seat.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- @live-proof: (SELECT position('fn_ca_hand_is_anonymous' IN pg_get_functiondef('public.fn_bbj_recent_hits(uuid,integer,timestamptz,uuid,text)'::regprocedure)) > 0 AND position('fn_ca_hand_is_anonymous' IN pg_get_functiondef('public.fn_bbj_hand_detail(uuid)'::regprocedure)) > 0 AND position('fn_ca_hand_is_anonymous' IN pg_get_functiondef('public.fn_poker_diamond_jackpot_hand_detail(uuid)'::regprocedure)) > 0 AND position('anon_tables' IN pg_get_functiondef('public.ca_player_nemesis(uuid,integer,integer,integer,text)'::regprocedure)) > 0 AND position('anon_tables' IN pg_get_functiondef('public.ca_player_nemesis_by_club(uuid,integer,integer,integer,text,uuid)'::regprocedure)) > 0 AND position('fn_ca_anonymous_table_seat_name' IN pg_get_functiondef('public.bbj_atomic_payout_v2(uuid,uuid,bigint,numeric,uuid,uuid,uuid[],uuid[],jsonb)'::regprocedure)) > 0 AND position('fn_ca_anonymous_table_seat_name' IN pg_get_functiondef('public.fn_bbj_mini_payout(uuid,uuid,bigint,text,uuid,uuid,uuid[],uuid[],jsonb)'::regprocedure)) > 0)
--
-- WHAT THIS CHANGES, AND WHY:
--
-- At an anonymous table (tables.is_anonymous) every seat is "Player <seat>"
-- with no avatar, live and afterwards. The engine scrubs the live table and,
-- since 2026-12-02, stores the hand that way (hand_history.players[].username
-- is the seat name and each entry carries "anonymous": true). The jackpot and
-- Nemesis reads still resolved names from user ids through profiles, and the
-- jackpot payouts still wrote real names into bbj_winners (a table members can
-- read and subscribe to). There are no anonymous tables in production today;
-- this closes the gap before the first one exists.
--
-- A hand is anonymous when its stored roster carries the stamp OR its table
-- is anonymous (fn_ca_hand_is_anonymous). For such a hand:
--
--   fn_bbj_recent_hits, fn_bbj_hand_detail, fn_poker_diamond_jackpot_hand_detail
--     every name becomes "Player <seat>" from the hand's stored roster
--     (fn_ca_anonymous_seat_name; "Player" when the seat is unknown), and every
--     avatar and player number is NULL. The hand-unavailable branch of the two
--     detail reads names nobody ("Player"). Everything else is unchanged.
--
--   ca_player_nemesis, ca_player_nemesis_by_club
--     hands dealt at an anonymous table are left out of the per-opponent flows
--     and the hands-together count entirely: a running total per opponent id
--     identifies the opponent however it is labelled. The test is the table's
--     flag (ca_hand_transfers.table_id, ca_hand_facts.table_id); a per-hand
--     stamp probe would need a hand_history lookup per hand on the stats path,
--     and hand_history has no index on players.
--
--   bbj_atomic_payout_v2, fn_bbj_mini_payout (MONEY PATHS)
--     rewritten from their LIVE text by one anchored replacement each: the two
--     display-name values in the bbj_winners INSERT become
--     COALESCE(fn_ca_anonymous_table_seat_name(...), <the name it wrote>), so
--     an anonymous hand stores the seat name and an ordinary one stores exactly
--     what it stored before. Nothing else in either body can change: the
--     needle must occur once, and undoing the replacement must give back the
--     live definition byte for byte, or this file rolls back. Amounts, keys,
--     idempotency, locks, ledger and recipient credits are untouched.
--     fn_ca_anonymous_table_seat_name never raises (any error returns NULL,
--     which keeps the name the payout already had), so a display name can
--     never stop a jackpot paying.
--
-- User ids are never touched. Every player is treated the same: nothing here
-- reads whether a seat is a horse (CLAUDE.md 10.5).
--
-- Functions only: no table DDL, no index, no lock on a hot table. One
-- transaction (CLAUDE.md section 2, production DDL policy).

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

-- ───────────────────────────────────────────────────────────────────────────
-- 1. The helpers: one definition of an anonymous hand and of a seat's name
-- ───────────────────────────────────────────────────────────────────────────

/* The seat name for one player of a stored hand roster: "Player <seat>",
   exactly the engine's anonymousSeatName (server/src/engine/presentation/
   anonymousSeat.ts). "Player" when the player or the seat is not there. */
CREATE OR REPLACE FUNCTION public.fn_ca_anonymous_seat_name(p_players jsonb, p_user_id text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE((
    SELECT 'Player ' || ((e.value->>'seat')::integer)::text
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_players) = 'array' THEN p_players ELSE '[]'::jsonb END) e
     WHERE jsonb_typeof(e.value) = 'object'
       AND e.value->>'userId' = p_user_id
       AND COALESCE(e.value->>'seat', '') ~ '^[1-9][0-9]{0,5}$'
     LIMIT 1), 'Player');
$function$;

/* A hand is anonymous when its stored roster carries the stamp the engine
   writes (anonymousHandRoster: every entry "anonymous": true) or its table is
   anonymous. The stamp survives the table being deleted or switched back. */
CREATE OR REPLACE FUNCTION public.fn_ca_hand_is_anonymous(p_players jsonb, p_table_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(jsonb_typeof(p_players) = 'array' AND p_players @> '[{"anonymous": true}]'::jsonb, false)
      OR COALESCE((SELECT t.is_anonymous FROM public.tables t WHERE t.id = p_table_id), false);
$function$;

/* For the jackpot payouts: the name bbj_winners stores for one player of an
   anonymous hand, or NULL when the hand is not anonymous (the caller then
   keeps the name it already had). The seat comes from the hand's stored
   roster (written before the payout), else the player's live seat at the
   table, else "Player". It NEVER raises: a display name must not stop a
   jackpot paying, so any error returns NULL. */
CREATE OR REPLACE FUNCTION public.fn_ca_anonymous_table_seat_name(p_table_id uuid, p_hand_number bigint, p_user_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_players jsonb;
  v_seat integer;
BEGIN
  SELECT h.players INTO v_players
    FROM public.hand_history h
   WHERE h.table_id = p_table_id AND h.hand_number = p_hand_number
   ORDER BY h.created_at DESC
   LIMIT 1;
  IF NOT public.fn_ca_hand_is_anonymous(v_players, p_table_id) THEN
    RETURN NULL;
  END IF;
  IF public.fn_ca_anonymous_seat_name(v_players, p_user_id::text) <> 'Player' THEN
    RETURN public.fn_ca_anonymous_seat_name(v_players, p_user_id::text);
  END IF;
  SELECT s.seat_number INTO v_seat
    FROM public.table_seats s
   WHERE s.table_id = p_table_id AND s.user_id = p_user_id AND s.left_at IS NULL
   ORDER BY s.joined_at DESC NULLS LAST
   LIMIT 1;
  RETURN CASE WHEN v_seat IS NOT NULL AND v_seat > 0 THEN 'Player ' || v_seat::text ELSE 'Player' END;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_anonymous_seat_name(jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_hand_is_anonymous(jsonb, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_anonymous_table_seat_name(uuid, bigint, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_anonymous_seat_name(jsonb, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_hand_is_anonymous(jsonb, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_anonymous_table_seat_name(uuid, bigint, uuid) TO service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- 2. The jackpot winners list (newest definition: 20260911133927)
-- ───────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_bbj_recent_hits(
  p_pool_id uuid,
  p_limit integer DEFAULT 5,
  p_before timestamptz DEFAULT NULL,
  p_before_id uuid DEFAULT NULL,
  p_kind text DEFAULT NULL
)
RETURNS TABLE(
  payout_id uuid, awarded_at timestamptz, hand_number bigint, total_payout numeric,
  bad_beat_user_id uuid, bad_beat_player_number text, bad_beat_avatar_url text,
  bad_beat_name text, bad_beat_hand text, bad_beat_amount numeric, bad_beat_cards jsonb,
  hand_winner_name text, hand_winner_hand text, hand_winner_amount numeric,
  hand_winner_cards jsonb, board jsonb, game_variant text, small_blind numeric,
  big_blind numeric, table_player_count integer, recipients jsonb, total_hits integer,
  kind text
)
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
    SELECT p.* FROM public.bbj_payouts p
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
    SELECT p.*, w.winner_hand, w.loser_hand, w.winner_display_name, w.loser_display_name,
           h.board AS raw_board, h.hole_cards, h.game_variant, h.small_blind, h.big_blind,
           -- ANONYMOUS TABLE (2026-12-03): the hand's stamp or its table's flag.
           h.players AS ca_anon_players,
           public.fn_ca_hand_is_anonymous(h.players, p.table_id) AS ca_anon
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
    CASE WHEN x.ca_anon THEN NULL ELSE bb.player_number::text END,
    -- THE CLUB AVATAR. profiles.arena_avatar_url is Club Arena's own column
    -- (library art); profiles.avatar_url is the social media photo and is not
    -- ours to display. No fallback to it, exactly as the felt does it - an
    -- unset arena avatar draws the generated monogram client-side instead.
    CASE WHEN x.ca_anon THEN NULL ELSE NULLIF(bb.arena_avatar_url, '') END,
    CASE WHEN x.ca_anon THEN public.fn_ca_anonymous_seat_name(x.ca_anon_players, x.winner_user_id::text)
         ELSE COALESCE(public.fn_arena_name(bb.alias, bb.username, bb.display_name, bb.first_name, bb.last_name, bb.full_name), x.winner_display_name, 'Player') END,
    x.winner_hand,
    (SELECT r.amount FROM public.bbj_payout_recipients r
      WHERE r.payout_id = x.id AND r.user_id = x.winner_user_id),
    x.hole_cards -> (x.winner_user_id::text),
    CASE WHEN x.ca_anon THEN public.fn_ca_anonymous_seat_name(x.ca_anon_players, x.loser_user_id::text)
         ELSE COALESCE(public.fn_arena_name(hw.alias, hw.username, hw.display_name, hw.first_name, hw.last_name, hw.full_name), x.loser_display_name, 'Player') END,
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
                 'name', CASE WHEN x.ca_anon THEN public.fn_ca_anonymous_seat_name(x.ca_anon_players, r.user_id::text)
                              ELSE COALESCE(public.fn_arena_name(pr.alias, pr.username, pr.display_name, pr.first_name, pr.last_name, pr.full_name), pr.username, 'Player') END,
                 'amount', r.amount,
                 'role', CASE
                           WHEN r.user_id = x.winner_user_id THEN 'bad_beat'
                           WHEN r.user_id = x.loser_user_id  THEN 'hand_winner'
                           ELSE 'table'
                         END
               ) ORDER BY r.amount DESC)
      FROM public.bbj_payout_recipients r
      LEFT JOIN public.profiles pr ON pr.id = r.user_id
      WHERE r.payout_id = x.id
    ), '[]'::jsonb),
    (SELECT n FROM pool_total),
    COALESCE(x.kind, 'main')
  FROM hits x
  LEFT JOIN public.profiles bb ON bb.id = x.winner_user_id
  LEFT JOIN public.profiles hw ON hw.id = x.loser_user_id
  ORDER BY x.created_at DESC, x.id DESC;
$function$;

REVOKE ALL ON FUNCTION public.fn_bbj_recent_hits(uuid, integer, timestamptz, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_bbj_recent_hits(uuid, integer, timestamptz, uuid, text) TO authenticated, service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- 3. The jackpot hand drilldown (newest definition: 20260911133435)
-- ───────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_bbj_hand_detail(p_payout_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  WITH pay AS (SELECT * FROM public.bbj_payouts WHERE id = p_payout_id),
  hh AS (
    SELECT h.* FROM public.hand_history h
    JOIN pay ON h.table_id = pay.table_id AND h.hand_number = pay.hand_number
    ORDER BY h.created_at DESC LIMIT 1
  ),
  win AS (
    SELECT w.* FROM public.bbj_winners w
    JOIN pay ON w.table_id = pay.table_id AND w.hand_number = pay.hand_number
    LIMIT 1
  ),
  -- ANONYMOUS TABLE (2026-12-03): the hand's stamp or its table's flag. Seat
  -- names replace every name, and no avatar or player number is returned.
  anon AS (
    SELECT public.fn_ca_hand_is_anonymous((SELECT players FROM hh), (SELECT table_id FROM pay)) AS v
  ),
  seats AS (
    SELECT e.value AS p FROM hh, LATERAL jsonb_array_elements(COALESCE(hh.players, '[]'::jsonb)) e
  ),
  players_out AS (
    SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
          'userId',       s.p->>'userId',
          'username',     CASE WHEN (SELECT v FROM anon) THEN public.fn_ca_anonymous_seat_name((SELECT players FROM hh), s.p->>'userId')
                               ELSE COALESCE(public.fn_arena_name(pr.alias, pr.username, pr.display_name, pr.first_name, pr.last_name, pr.full_name), pr.username, s.p->>'username', 'Player') END,
          'playerNumber', CASE WHEN (SELECT v FROM anon) THEN NULL ELSE pr.player_number::text END,
          -- The CLUB avatar. profiles.avatar_url is the social media photo and
          -- is not Club Arena's to display.
          'avatarUrl',    CASE WHEN (SELECT v FROM anon) THEN NULL ELSE NULLIF(pr.arena_avatar_url, '') END,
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
               'name',   CASE WHEN (SELECT v FROM anon) THEN public.fn_ca_anonymous_seat_name((SELECT players FROM hh), r.user_id::text)
                              ELSE COALESCE(public.fn_arena_name(pr.alias, pr.username, pr.display_name, pr.first_name, pr.last_name, pr.full_name), pr.username, 'Player') END,
               -- The summary card has no seat roster to look a number up in,
               -- so it travels with the recipient.
               'playerNumber', CASE WHEN (SELECT v FROM anon) THEN NULL ELSE pr.player_number::text END,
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
      'anonymousTable', (SELECT v FROM anon),
      'kind',          COALESCE((SELECT kind FROM pay), 'main'),
      'handNumber',    (SELECT hand_number FROM pay),
      'playedAt',      (SELECT created_at FROM pay),
      'gameVariant',   NULL,
      'tablePlayerCount', (SELECT table_player_count FROM pay),
      -- bbj_winners names the two hands. Note the deliberate inversion the
      -- rest of this feature lives with: in bbj_winners, "winner" is the
      -- winner OF THE JACKPOT (the bad-beat holder, who LOST the hand).
      'badBeatName',   CASE WHEN (SELECT v FROM anon) THEN 'Player' ELSE (SELECT COALESCE(NULLIF(winner_display_name,''), 'Player') FROM win) END,
      'badBeatHand',   (SELECT NULLIF(winner_hand, 'Unknown') FROM win),
      'handWinnerName',CASE WHEN (SELECT v FROM anon) THEN 'Player' ELSE (SELECT COALESCE(NULLIF(loser_display_name,''), 'Player') FROM win) END,
      'handWinnerHand',(SELECT NULLIF(loser_hand, 'Unknown') FROM win),
      'poolAtHit',     (SELECT pool_amount_at_hit FROM win),
      'jackpot',       (SELECT v FROM jackpot)
    )

    ELSE jsonb_build_object(
      'handAvailable', true,
      'anonymousTable', (SELECT v FROM anon),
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

REVOKE ALL ON FUNCTION public.fn_bbj_hand_detail(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_bbj_hand_detail(uuid) TO authenticated, service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- 4. The diamond jackpot hand drilldown (newest definition: 20261012191143)
-- ───────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_poker_diamond_jackpot_hand_detail(p_payout_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH pay AS (
    SELECT j.id,j.table_id,j.hand_number,j.hand_id,j.kind,j.created_at,
      (j.receipt->>'total')::numeric AS total_amount,
      (j.verdict->>'loser_user_id')::uuid AS winner_user_id,
      (j.verdict->>'winner_user_id')::uuid AS loser_user_id,
      (j.verdict->>'dealt')::integer AS table_player_count,
      j.verdict,j.receipt
    FROM public.poker_diamond_jackpot_hits j
    WHERE j.id=p_payout_id AND j.paid AND auth.uid() IS NOT NULL),
  hh AS (
    SELECT h.* FROM public.hand_history h
    JOIN pay ON h.table_id = pay.table_id AND h.hand_number = pay.hand_number
    ORDER BY h.created_at DESC LIMIT 1
  ),
  win AS (
    SELECT COALESCE(l.username,'Player') AS winner_display_name,
      COALESCE(w.username,'Player') AS loser_display_name,
      p.verdict->>'loser_hand' AS winner_hand,p.verdict->>'winner_hand' AS loser_hand,
      (p.receipt#>>'{payment,main_before}')::numeric AS pool_amount_at_hit
    FROM pay p LEFT JOIN public.profiles l ON l.id=p.winner_user_id
      LEFT JOIN public.profiles w ON w.id=p.loser_user_id),
  -- ANONYMOUS TABLE (2026-12-03): the hand's stamp or its table's flag. Seat
  -- names replace every name, and no avatar or player number is returned.
  anon AS (
    SELECT public.fn_ca_hand_is_anonymous((SELECT players FROM hh), (SELECT table_id FROM pay)) AS v
  ),
  seats AS (
    SELECT e.value AS p FROM hh, LATERAL jsonb_array_elements(COALESCE(hh.players, '[]'::jsonb)) e
  ),
  players_out AS (
    SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
          'userId',       s.p->>'userId',
          'username',     CASE WHEN (SELECT v FROM anon) THEN public.fn_ca_anonymous_seat_name((SELECT players FROM hh), s.p->>'userId')
                               ELSE COALESCE(public.fn_arena_name(pr.alias, pr.username, pr.display_name, pr.first_name, pr.last_name, pr.full_name), pr.username, s.p->>'username', 'Player') END,
          'playerNumber', CASE WHEN (SELECT v FROM anon) THEN NULL ELSE pr.player_number::text END,
          -- The CLUB avatar. profiles.avatar_url is the social media photo and
          -- is not Club Arena's to display.
          'avatarUrl',    CASE WHEN (SELECT v FROM anon) THEN NULL ELSE NULLIF(pr.arena_avatar_url, '') END,
          'seat',         NULLIF(s.p->>'seat', '')::int,
          'stack',        NULLIF(s.p->>'stack', '')::numeric,
          'cards', CASE WHEN EXISTS (SELECT 1 FROM hh,
             LATERAL jsonb_array_elements(COALESCE(hh.showdown,'[]'::jsonb)) shown
             WHERE shown->>'user_id'=s.p->>'userId' AND shown->'mucked'='false'::jsonb)
             THEN COALESCE((SELECT hh.hole_cards -> (s.p->>'userId') FROM hh),'null'::jsonb)
             ELSE 'null'::jsonb END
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
               'name',   CASE WHEN (SELECT v FROM anon) THEN public.fn_ca_anonymous_seat_name((SELECT players FROM hh), r.user_id::text)
                              ELSE COALESCE(public.fn_arena_name(pr.alias, pr.username, pr.display_name, pr.first_name, pr.last_name, pr.full_name), pr.username, 'Player') END,
               -- The summary card has no seat roster to look a number up in,
               -- so it travels with the recipient.
               'playerNumber', CASE WHEN (SELECT v FROM anon) THEN NULL ELSE pr.player_number::text END,
               'amount', r.amount,
               'role',   CASE
                           WHEN r.user_id = (SELECT winner_user_id FROM pay) THEN 'bad_beat'
                           WHEN r.user_id = (SELECT loser_user_id  FROM pay) THEN 'hand_winner'
                           ELSE 'table'
                         END) ORDER BY r.amount DESC), '[]'::jsonb) AS v
    FROM (SELECT l.recipient_user_id AS user_id,(-l.amount)::numeric AS amount
      FROM public.poker_diamond_jackpot_ledger l JOIN pay p ON p.table_id=l.table_id
        AND p.hand_number=l.hand_number
      WHERE l.kind='payout' AND l.wallet_journal_id IS NOT NULL) r
    LEFT JOIN public.profiles pr ON pr.id = r.user_id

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
      'anonymousTable', (SELECT v FROM anon),
      'kind',          COALESCE((SELECT kind FROM pay), 'main'),
      'handNumber',    (SELECT hand_number FROM pay),
      'playedAt',      (SELECT created_at FROM pay),
      'gameVariant',   NULL,
      'tablePlayerCount', (SELECT table_player_count FROM pay),
      -- bbj_winners names the two hands. Note the deliberate inversion the
      -- rest of this feature lives with: in bbj_winners, "winner" is the
      -- winner OF THE JACKPOT (the bad-beat holder, who LOST the hand).
      'badBeatName',   CASE WHEN (SELECT v FROM anon) THEN 'Player' ELSE (SELECT COALESCE(NULLIF(winner_display_name,''), 'Player') FROM win) END,
      'badBeatHand',   (SELECT NULLIF(winner_hand, 'Unknown') FROM win),
      'handWinnerName',CASE WHEN (SELECT v FROM anon) THEN 'Player' ELSE (SELECT COALESCE(NULLIF(loser_display_name,''), 'Player') FROM win) END,
      'handWinnerHand',(SELECT NULLIF(loser_hand, 'Unknown') FROM win),
      'poolAtHit',     (SELECT pool_amount_at_hit FROM win),
      'jackpot',       (SELECT v FROM jackpot)
    )

    ELSE jsonb_build_object(
      'handAvailable', true,
      'anonymousTable', (SELECT v FROM anon),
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
      'showdown',    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
         'user_id',shown->>'user_id','seat',shown->'seat','mucked',shown->'mucked',
         'reveal_order',shown->'reveal_order','hand_name',CASE WHEN shown->'mucked'='false'::jsonb
            THEN shown->>'hand_name' ELSE NULL END)), '[]'::jsonb)
         FROM hh,LATERAL jsonb_array_elements(COALESCE(hh.showdown,'[]'::jsonb)) shown),
      'pots',        (SELECT COALESCE(pots, '[]'::jsonb) FROM hh),
      'jackpot',     (SELECT v FROM jackpot)
    )
  END;
$function$;

REVOKE ALL ON FUNCTION public.fn_poker_diamond_jackpot_hand_detail(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.fn_poker_diamond_jackpot_hand_detail(uuid) TO authenticated,service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- 5. Nemesis (newest definitions: 20261031161532 and 20261119184500)
-- ───────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ca_player_nemesis(p_user uuid, p_days integer DEFAULT NULL::integer, p_min_hands integer DEFAULT 25, p_limit integer DEFAULT 10, p_asset text DEFAULT 'chips'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_result jsonb;
BEGIN
  PERFORM public.ca_assert_self(p_user);
  IF p_asset IS NULL OR p_asset NOT IN ('chips', 'diamonds') THEN
    RAISE EXCEPTION 'unknown stats asset: %', p_asset USING ERRCODE = '22023';
  END IF;

  -- ANONYMOUS TABLE (2026-12-03): a per-opponent total over hands dealt at an
  -- anonymous table identifies the opponent however it is labelled, so those
  -- hands are left out of both the flows and the hands-together count.
  WITH anon_tables AS MATERIALIZED (
    SELECT anon_t.id FROM public.tables anon_t WHERE anon_t.is_anonymous
  ),
  flows AS MATERIALIZED (
    SELECT t.loser_id  AS opponent_id,  t.amount AS delta
    FROM public.ca_hand_transfers t
    WHERE EXISTS (SELECT 1 FROM public.ca_hand_facts cf WHERE cf.hand_id=t.hand_id AND cf.user_id=p_user AND cf.tournament_id IS NULL) AND t.winner_id = p_user
      AND coalesce(t.club_id IN (SELECT c.id FROM public.clubs c WHERE c.asset = 'diamonds'), false) = (p_asset = 'diamonds')
      AND (p_days IS NULL OR t.played_at >= now() - make_interval(days => p_days))
      AND NOT EXISTS (SELECT 1 FROM anon_tables a WHERE a.id = t.table_id)
    UNION ALL
    SELECT t.winner_id AS opponent_id, -t.amount AS delta
    FROM public.ca_hand_transfers t
    WHERE EXISTS (SELECT 1 FROM public.ca_hand_facts cf WHERE cf.hand_id=t.hand_id AND cf.user_id=p_user AND cf.tournament_id IS NULL) AND t.loser_id = p_user
      AND coalesce(t.club_id IN (SELECT c.id FROM public.clubs c WHERE c.asset = 'diamonds'), false) = (p_asset = 'diamonds')
      AND (p_days IS NULL OR t.played_at >= now() - make_interval(days => p_days))
      AND NOT EXISTS (SELECT 1 FROM anon_tables a WHERE a.id = t.table_id)
  ),
  netted AS MATERIALIZED (
    SELECT opponent_id, sum(delta) AS net_chips
    FROM flows
    GROUP BY opponent_id
  ),
  shared AS MATERIALIZED (
    SELECT o.opponent_id, count(*) AS hands_together, max(f.played_at) AS last_played_at
    FROM public.ca_hand_facts f
    CROSS JOIN LATERAL unnest(coalesce(f.opponent_ids, '{}'::uuid[])) AS o(opponent_id)
    WHERE f.user_id = p_user AND f.tournament_id IS NULL
      AND coalesce(f.club_id IN (SELECT c.id FROM public.clubs c WHERE c.asset = 'diamonds'), false) = (p_asset = 'diamonds')
      AND (p_days IS NULL OR f.played_at >= now() - make_interval(days => p_days))
      AND NOT EXISTS (SELECT 1 FROM anon_tables a WHERE a.id = f.table_id)
    GROUP BY o.opponent_id
  ),
  joined AS MATERIALIZED (
    SELECT
      n.opponent_id,
      n.net_chips,
      coalesce(s.hands_together, 0) AS hands_together,
      s.last_played_at,
      pr.username,
      pr.avatar_url
    FROM netted n
    LEFT JOIN shared s   ON s.opponent_id = n.opponent_id
    LEFT JOIN public.profiles pr ON pr.id = n.opponent_id
    WHERE coalesce(s.hands_together, 0) >= p_min_hands
  )
  SELECT jsonb_build_object(
    'nemesis', (
      SELECT jsonb_build_object(
        'opponent_id', opponent_id, 'username', username, 'avatar_url', avatar_url,
        'net_chips', round(net_chips, 2), 'hands_together', hands_together,
        'last_played_at', last_played_at)
      FROM joined WHERE net_chips < 0 ORDER BY net_chips ASC LIMIT 1
    ),
    'target', (
      SELECT jsonb_build_object(
        'opponent_id', opponent_id, 'username', username, 'avatar_url', avatar_url,
        'net_chips', round(net_chips, 2), 'hands_together', hands_together,
        'last_played_at', last_played_at)
      FROM joined WHERE net_chips > 0 ORDER BY net_chips DESC LIMIT 1
    ),
    'worst', coalesce((
      SELECT jsonb_agg(x) FROM (
        SELECT opponent_id, username, avatar_url, round(net_chips, 2) AS net_chips,
               hands_together, last_played_at
        FROM joined WHERE net_chips < 0 ORDER BY net_chips ASC LIMIT p_limit
      ) x), '[]'::jsonb),
    'best', coalesce((
      SELECT jsonb_agg(x) FROM (
        SELECT opponent_id, username, avatar_url, round(net_chips, 2) AS net_chips,
               hands_together, last_played_at
        FROM joined WHERE net_chips > 0 ORDER BY net_chips DESC LIMIT p_limit
      ) x), '[]'::jsonb),
    'min_hands', p_min_hands,
    'opponents_qualified', (SELECT count(*) FROM joined),
    'generated_at', now()
  ) INTO v_result;

  RETURN v_result;
END $function$;

REVOKE ALL ON FUNCTION public.ca_player_nemesis(uuid,integer,integer,integer,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ca_player_nemesis(uuid,integer,integer,integer,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.ca_player_nemesis_by_club(p_user uuid, p_days integer DEFAULT NULL::integer, p_min_hands integer DEFAULT 25, p_limit integer DEFAULT 10, p_asset text DEFAULT 'chips'::text, p_club_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET statement_timeout TO '20s'
 SET work_mem TO '64MB'
 SET enable_indexscan TO 'off'
 SET search_path TO 'public'
AS $function$
BEGIN
  -- funded_stats_scope: historical funding, original caller gates.
  PERFORM public.ca_assert_player_stats_club(p_user,p_club_id,p_asset);
  -- ANONYMOUS TABLE (2026-12-03): hands dealt at an anonymous table are left
  -- out of the flows and the hands-together count (a per-opponent total over
  -- them identifies the opponent however it is labelled).
  RETURN (WITH anon_tables AS MATERIALIZED (SELECT anon_t.id FROM public.tables anon_t WHERE anon_t.is_anonymous),
  funded_stats_scope AS MATERIALIZED (SELECT hand_id,user_id,played_at,opponent_ids,funded_club,table_id FROM (
 WITH receipts AS MATERIALIZED (
  SELECT DISTINCT ON(a.table_id,a.account_entity_id,a.seat_joined_at)
   a.table_id,a.account_entity_id,a.seat_joined_at,a.funding_club_id
  FROM (
   SELECT table_id,account_entity_id,seat_joined_at,funding_club_id,recorded_at AS seq_at,id AS seq_id
   FROM public.cash_participant_funding_receipts
   WHERE account_entity_id=p_user AND operation_kind='buyin'
   UNION ALL
   SELECT to_table_id AS table_id,player_id AS account_entity_id,created_at AS seat_joined_at,club_id AS funding_club_id,created_at AS seq_at,move_id AS seq_id
   FROM public.cash_seat_move_receipts
   WHERE player_id=p_user
  ) a
  ORDER BY a.table_id,a.account_entity_id,a.seat_joined_at,a.seq_at DESC,a.seq_id DESC
 ), funding AS MATERIALIZED (
  SELECT *,lead(seat_joined_at) OVER(PARTITION BY table_id,account_entity_id ORDER BY seat_joined_at) until_at
  FROM receipts
 )
 SELECT fact.*,coalesce(x.funding_club_id,tp.club_id,ra.club_id,fact.club_id) funded_club
 FROM public.ca_hand_facts fact
 LEFT JOIN funding x ON fact.tournament_id IS NULL AND x.table_id=fact.table_id
  AND fact.played_at>=x.seat_joined_at AND (x.until_at IS NULL OR fact.played_at<x.until_at)
 LEFT JOIN public.tournament_players tp ON tp.tournament_id=fact.tournament_id AND tp.user_id=fact.user_id
 LEFT JOIN public.rake_attributions ra ON x.funding_club_id IS NULL AND tp.club_id IS NULL
  AND ra.hand_id=fact.hand_id AND ra.player_id=fact.user_id
 WHERE fact.user_id=p_user AND fact.tournament_id IS NULL
 ) resolved), flows AS (
    SELECT loser_id opponent_id,amount delta FROM public.ca_hand_transfers ht LEFT JOIN funded_stats_scope hf ON hf.hand_id=ht.hand_id
      WHERE EXISTS (SELECT 1 FROM public.ca_hand_facts cf WHERE cf.hand_id=ht.hand_id AND cf.user_id=p_user AND cf.tournament_id IS NULL) AND winner_id=p_user AND coalesce(hf.funded_club,ht.club_id)=p_club_id AND (p_days IS NULL OR ht.played_at>=now()-make_interval(days=>least(greatest(p_days,1),3650)))
      AND NOT EXISTS (SELECT 1 FROM anon_tables a WHERE a.id=ht.table_id)
    UNION ALL SELECT winner_id,-amount FROM public.ca_hand_transfers ht LEFT JOIN funded_stats_scope hf ON hf.hand_id=ht.hand_id
      WHERE EXISTS (SELECT 1 FROM public.ca_hand_facts cf WHERE cf.hand_id=ht.hand_id AND cf.user_id=p_user AND cf.tournament_id IS NULL) AND loser_id=p_user AND coalesce(hf.funded_club,ht.club_id)=p_club_id AND (p_days IS NULL OR ht.played_at>=now()-make_interval(days=>least(greatest(p_days,1),3650)))
      AND NOT EXISTS (SELECT 1 FROM anon_tables a WHERE a.id=ht.table_id)
  ), netted AS (SELECT opponent_id,sum(delta) net_chips FROM flows GROUP BY opponent_id),
  shared AS (SELECT o.opponent_id,count(*) hands_together,max(f.played_at) last_played_at
    FROM funded_stats_scope f CROSS JOIN LATERAL unnest(coalesce(f.opponent_ids,'{}'::uuid[])) o(opponent_id)
    WHERE f.user_id=p_user AND f.funded_club=p_club_id
      AND (p_days IS NULL OR f.played_at>=now()-make_interval(days=>least(greatest(p_days,1),3650)))
      AND NOT EXISTS (SELECT 1 FROM anon_tables a WHERE a.id=f.table_id) GROUP BY o.opponent_id),
  j AS (SELECT n.opponent_id,n.net_chips,s.hands_together,s.last_played_at,p.username,p.avatar_url
    FROM netted n JOIN shared s USING(opponent_id) LEFT JOIN public.profiles p ON p.id=n.opponent_id
    WHERE s.hands_together>=p_min_hands)
  SELECT jsonb_build_object('contract_version',2,
    'scope',jsonb_build_object('target_user_id',p_user,'club_id',p_club_id,'asset',p_asset,
      'range_days',CASE WHEN p_days IS NULL THEN NULL ELSE least(greatest(p_days,1),3650) END,'visibility','owner'),
    'nemesis',(SELECT to_jsonb(x) FROM (SELECT * FROM j WHERE net_chips<0 ORDER BY net_chips LIMIT 1)x),
    'target',(SELECT to_jsonb(x) FROM (SELECT * FROM j WHERE net_chips>0 ORDER BY net_chips DESC LIMIT 1)x),
    'worst',coalesce((SELECT jsonb_agg(x) FROM (SELECT * FROM j WHERE net_chips<0 ORDER BY net_chips LIMIT p_limit)x),'[]'::jsonb),
    'best',coalesce((SELECT jsonb_agg(x) FROM (SELECT * FROM j WHERE net_chips>0 ORDER BY net_chips DESC LIMIT p_limit)x),'[]'::jsonb),
    'min_hands',p_min_hands,'opponents_qualified',(SELECT count(*) FROM j),'generated_at',now()));
END;$function$;

REVOKE ALL ON FUNCTION public.ca_player_nemesis_by_club(uuid,integer,integer,integer,text,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ca_player_nemesis_by_club(uuid,integer,integer,integer,text,uuid) TO authenticated, service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- 6. The jackpot payouts store the seat name (anchored, display names only)
-- ───────────────────────────────────────────────────────────────────────────
DO $main_payout$
DECLARE
  v_old text := pg_get_functiondef('public.bbj_atomic_payout_v2(uuid,uuid,bigint,numeric,uuid,uuid,uuid[],uuid[],jsonb)'::regprocedure);
  v_needle constant text := 'VALUES (p_pool_id, v_club_id, p_loser_user_id, p_winner_user_id, v_winner_name, v_loser_name,';
  v_with constant text := 'VALUES (p_pool_id, v_club_id, p_loser_user_id, p_winner_user_id, COALESCE(public.fn_ca_anonymous_table_seat_name(p_table_id, p_hand_number, p_loser_user_id), v_winner_name), COALESCE(public.fn_ca_anonymous_table_seat_name(p_table_id, p_hand_number, p_winner_user_id), v_loser_name),';
  v_new text;
BEGIN
  IF (length(v_old) - length(replace(v_old, v_needle, ''))) / length(v_needle) <> 1 THEN
    RAISE EXCEPTION 'public.bbj_atomic_payout_v2(uuid,uuid,bigint,numeric,uuid,uuid,uuid[],uuid[],jsonb): the bbj_winners display-name needle must occur exactly once in the live definition';
  END IF;
  IF position('fn_ca_anonymous_table_seat_name' IN v_old) > 0 THEN
    RAISE EXCEPTION 'public.bbj_atomic_payout_v2(uuid,uuid,bigint,numeric,uuid,uuid,uuid[],uuid[],jsonb): already carries the anonymous seat name';
  END IF;
  EXECUTE replace(v_old, v_needle, v_with);
  v_new := pg_get_functiondef('public.bbj_atomic_payout_v2(uuid,uuid,bigint,numeric,uuid,uuid,uuid[],uuid[],jsonb)'::regprocedure);
  -- The only change is the two display-name expressions: undoing that one
  -- replacement must give back the live definition byte for byte.
  IF replace(v_new, v_with, v_needle) IS DISTINCT FROM v_old THEN
    RAISE EXCEPTION 'public.bbj_atomic_payout_v2(uuid,uuid,bigint,numeric,uuid,uuid,uuid[],uuid[],jsonb): the rewrite changed more than the display-name expressions';
  END IF;
END $main_payout$;

DO $mini_payout$
DECLARE
  v_old text := pg_get_functiondef('public.fn_bbj_mini_payout(uuid,uuid,bigint,text,uuid,uuid,uuid[],uuid[],jsonb)'::regprocedure);
  v_needle constant text := 'p_table_id, p_hand_number, now(), v_winner_name, v_loser_name, ''mini'')';
  v_with constant text := 'p_table_id, p_hand_number, now(), COALESCE(public.fn_ca_anonymous_table_seat_name(p_table_id, p_hand_number, p_winner_user_id), v_winner_name), COALESCE(public.fn_ca_anonymous_table_seat_name(p_table_id, p_hand_number, p_loser_user_id), v_loser_name), ''mini'')';
  v_new text;
BEGIN
  IF (length(v_old) - length(replace(v_old, v_needle, ''))) / length(v_needle) <> 1 THEN
    RAISE EXCEPTION 'public.fn_bbj_mini_payout(uuid,uuid,bigint,text,uuid,uuid,uuid[],uuid[],jsonb): the bbj_winners display-name needle must occur exactly once in the live definition';
  END IF;
  IF position('fn_ca_anonymous_table_seat_name' IN v_old) > 0 THEN
    RAISE EXCEPTION 'public.fn_bbj_mini_payout(uuid,uuid,bigint,text,uuid,uuid,uuid[],uuid[],jsonb): already carries the anonymous seat name';
  END IF;
  EXECUTE replace(v_old, v_needle, v_with);
  v_new := pg_get_functiondef('public.fn_bbj_mini_payout(uuid,uuid,bigint,text,uuid,uuid,uuid[],uuid[],jsonb)'::regprocedure);
  -- The only change is the two display-name expressions: undoing that one
  -- replacement must give back the live definition byte for byte.
  IF replace(v_new, v_with, v_needle) IS DISTINCT FROM v_old THEN
    RAISE EXCEPTION 'public.fn_bbj_mini_payout(uuid,uuid,bigint,text,uuid,uuid,uuid[],uuid[],jsonb): the rewrite changed more than the display-name expressions';
  END IF;
END $mini_payout$;

-- ───────────────────────────────────────────────────────────────────────────
-- 7. Every redefined SECURITY DEFINER PL/pgSQL function runs before COMMIT
--    (scripts/ci/migration-function-probes.mjs). Each probe unwinds.
-- ───────────────────────────────────────────────────────────────────────────
-- @probe-for: public.ca_player_nemesis
DO $probe$
DECLARE v_uid uuid;
BEGIN
  SELECT p.id INTO v_uid FROM public.profiles p LIMIT 1;
  IF v_uid IS NOT NULL THEN
    PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
    PERFORM public.ca_player_nemesis(v_uid, 1, 1, 1, 'chips');
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.ca_player_nemesis_by_club
DO $probe$
DECLARE v_uid uuid; v_club uuid;
BEGIN
  IF to_regclass('public.clubs') IS NOT NULL AND to_regclass('public.club_members') IS NOT NULL THEN
    SELECT m.user_id, m.club_id INTO v_uid, v_club
    FROM public.club_members m
    JOIN public.clubs c ON c.id = m.club_id
    WHERE m.status IN ('active', 'approved')
      AND coalesce(c.lifecycle_status, 'active') <> 'retired'
      AND coalesce(c.asset, 'chips') = 'chips'
    LIMIT 1;
    IF v_uid IS NOT NULL THEN
      PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
      PERFORM public.ca_player_nemesis_by_club(v_uid, 1, 1, 1, 'chips', v_club);
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- The payout probes name a pool that does not exist: the mini answers
-- pool_not_found and the main answers an empty main bank, both before any
-- write. An open payout freeze (ca_payout_freeze, P0404) refuses before that,
-- which is the function working, so the probe accepts it too.
-- @probe-for: public.bbj_atomic_payout_v2
DO $probe$
BEGIN
  BEGIN
    PERFORM public.bbj_atomic_payout_v2(gen_random_uuid(), gen_random_uuid(), 1::bigint, 100::numeric,
      gen_random_uuid(), gen_random_uuid(), ARRAY[]::uuid[], ARRAY[]::uuid[], '{"probe": true}'::jsonb);
  EXCEPTION WHEN SQLSTATE 'P0404' THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_bbj_mini_payout
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_bbj_mini_payout(gen_random_uuid(), gen_random_uuid(), 1::bigint, 'probe',
      gen_random_uuid(), gen_random_uuid(), ARRAY[]::uuid[], ARRAY[]::uuid[], '{"probe": true}'::jsonb);
  EXCEPTION WHEN SQLSTATE 'P0404' THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
