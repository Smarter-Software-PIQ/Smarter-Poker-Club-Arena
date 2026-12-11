-- 20261211150730_integrity_review_queue_for_operators.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- ============================================================================
-- AN INTEGRITY REVIEW QUEUE FOR OPERATORS (security lane Y1, 2026-12-11)
-- ============================================================================
--
-- WHAT EXISTED. Read from production and the repos on 2026-12-11:
--   * smarter-poker-workers collusion-scan writes public.collusion_tracking
--     (CHIP_DUMP from hand winners, SOFT_PLAY from checked-down pots, timing,
--     win rate); the Anti-Cheat page reads it through detect_collusion_pairs.
--   * fn_ca_collusion_scan (cron ca-collusion-daily) writes one-way hand flow
--     to public.ca_collusion_signals. Nothing in any repo reads that table.
--   * detect_multi_account_v3 matches accounts by IP and device platform-wide,
--     service_role only, with no notion of a club or of playing together.
--   * The engine's IntegrityFeed runs observe-only and only logs.
--
-- WHAT WAS MISSING, AND IS ADDED HERE, as on-demand reads for a club's
-- operators (no table, no cron, no repair, no automatic action; CLAUDE.md
-- 10.11/10.12: this is a product review queue, not a fix for anything):
--   1. chip_dump: a pair whose hand-to-hand chip flow runs one way far beyond
--      a fair game, read from ca_hand_transfers over the club's own hands,
--      with the giver's behaviour in those hands (folds, folds to a bet of a
--      third of the pot or less, showdowns with high card or one pair), and
--      cashier chains in chip_ledger: player A pays an agent wallet and that
--      agent pays player B within 24 hours within 5% of the same amount.
--      The existing detector never read the cashier side.
--   2. soft_play: a pair in heads-up postflop pots together who bet or raise
--      into each other far less often than each does against everyone else
--      in heads-up postflop pots (a one-sided binomial z of at least 3).
--      The existing SOFT_PLAY reads checkdowns only and has found nothing
--      since 2026-10-31.
--   3. multi_account: two accounts sharing a device fingerprint
--      (anti_cheat_device_sightings, user_devices), a verified signup phone
--      (ca_signup_promo_verified_phones and the phone claims) or a signup
--      device claim, who sat in the same hand or the same tournament in this
--      club in the window.
--
-- AN OPERATOR DECISION IS WRITTEN DOWN. fn_ca_integrity_escalate_pair opens an
-- anti_cheat_flags row per player (club_id set), which the existing flags
-- queue lists (fn_club_anti_cheat_flags) and fn_review_anti_cheat_flag closes.
-- Nothing is punished automatically.
--
-- HORSES ARE PLAYERS (CLAUDE.md 10.5, 10.8). No function here reads is_horse
-- to decide anything. Each finding carries the flag as data so an operator
-- can see a horse pair, which is a HorseBehavior defect they must see.
--
-- COST. Each read walks at most 10,000 of the club's most recent hands
-- (default 5,000) and joins ca_hand_transfers by its primary key. A club with
-- under 5,000 tables reads each table's newest hands; the union club (942,626
-- tables) walks idx_hand_history_time_identity. Measured read-only on
-- production 2026-12-11 with these bodies as pg_temp functions inside a
-- self-aborting DO block: union club chip_dump over 10,000 hands 1.5 s (54
-- pairs, almost all horse pairs, which is what 10.5 says an operator must
-- see), soft_play 2.4 s, multi_account 1.2 s; a 27-hand club 6 ms. 20,000
-- hands over 14 days took 9.0 s, so the cap is 10,000. One kind per call
-- keeps each request inside the 8 s authenticated statement timeout.
--
-- DDL: CREATE FUNCTION only. No table is created, altered or locked.
--
-- @live-proof: to_regprocedure('public.fn_ca_integrity_review_queue(uuid,text,integer,integer)') IS NOT NULL AND to_regprocedure('public.fn_ca_integrity_escalate_pair(uuid,text,uuid,uuid,text,text)') IS NOT NULL AND NOT has_function_privilege('anon', 'public.fn_ca_integrity_review_queue(uuid,text,integer,integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_integrity_chip_dump_pairs(uuid,timestamp with time zone,timestamp with time zone,integer,integer)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '10s';

-- ---------------------------------------------------------------------------
-- The club's most recent hands in a bounded window.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_integrity_window_hands(
  p_club_id   uuid,
  p_since     timestamptz,
  p_until     timestamptz,
  p_max_hands integer DEFAULT 5000
)
RETURNS TABLE (hand_id uuid, played_at timestamptz)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $fn$
  -- Two read shapes, one taken by a one-time filter. A club with a few
  -- thousand tables reads each table's newest hands by
  -- idx_hand_history_table_created; the union club (942,626 tables on
  -- 2026-12-11) walks the platform's newest hands by
  -- idx_hand_history_time_identity and keeps its own, which stops after
  -- p_max_hands of them because nearly every hand is its.
  WITH few AS (
    SELECT count(*) < 5000 AS few
      FROM (SELECT 1 FROM public.tables t WHERE t.club_id = p_club_id LIMIT 5000) c
  ),
  cap AS (
    SELECT greatest(1, least(coalesce(p_max_hands, 5000), 10000)) AS n
  )
  SELECT x.id, x.created_at
    FROM (
      SELECT h.id, h.created_at
        FROM public.tables t
        CROSS JOIN LATERAL (
          SELECT h.id, h.created_at
            FROM public.hand_history h
           WHERE h.table_id = t.id
             AND h.created_at > p_since
             AND h.created_at <= p_until
           ORDER BY h.created_at DESC
           LIMIT (SELECT n FROM cap)
        ) h
       WHERE t.club_id = p_club_id
         AND (SELECT few FROM few)
      UNION ALL
      SELECT h.id, h.created_at
        FROM public.hand_history h
        JOIN public.tables t ON t.id = h.table_id
       WHERE t.club_id = p_club_id
         AND h.created_at > p_since
         AND h.created_at <= p_until
         AND NOT (SELECT few FROM few)
    ) x
   ORDER BY x.created_at DESC
   LIMIT (SELECT n FROM cap);
$fn$;

-- ---------------------------------------------------------------------------
-- 1. Chip dumping: one-way hand flow plus cashier chains.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_integrity_chip_dump_pairs(
  p_club_id   uuid,
  p_since     timestamptz,
  p_until     timestamptz,
  p_max_hands integer DEFAULT 5000,
  p_min_hands integer DEFAULT 8
)
RETURNS TABLE (
  from_player          uuid,
  to_player            uuid,
  hands_together       integer,
  chips_one_way        numeric,
  chips_back           numeric,
  one_way_bb           numeric,
  direction_ratio      numeric,
  giver_fold_hands     integer,
  giver_small_bet_folds integer,
  giver_weak_showdowns integer,
  giver_hands_read     integer,
  cashier_chains       integer,
  cashier_chain_chips  numeric,
  score                integer,
  signals              text[],
  from_is_horse        boolean,
  to_is_horse          boolean,
  sample_hand_ids      uuid[]
)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $fn$
  WITH hands AS MATERIALIZED (
    SELECT w.hand_id
      FROM public.fn_ca_integrity_window_hands(p_club_id, p_since, p_until, p_max_hands) w
  ),
  tr AS MATERIALIZED (
    SELECT x.hand_id,
           x.loser_id  AS giver,
           x.winner_id AS taker,
           x.amount,
           x.amount / nullif(h.big_blind, 0) AS amount_bb
      FROM hands s
      JOIN public.hand_history h ON h.id = s.hand_id
      JOIN public.ca_hand_transfers x ON x.hand_id = s.hand_id
     WHERE x.loser_id IS NOT NULL
       AND x.winner_id IS NOT NULL
       AND x.loser_id <> x.winner_id
       AND x.amount > 0
  ),
  pair AS (
    SELECT least(giver, taker)    AS a,
           greatest(giver, taker) AS b,
           coalesce(sum(amount)    FILTER (WHERE giver < taker), 0) AS a_to_b,
           coalesce(sum(amount)    FILTER (WHERE giver > taker), 0) AS b_to_a,
           coalesce(sum(amount_bb) FILTER (WHERE giver < taker), 0) AS a_to_b_bb,
           coalesce(sum(amount_bb) FILTER (WHERE giver > taker), 0) AS b_to_a_bb,
           count(DISTINCT hand_id)::integer AS hands
      FROM tr
     GROUP BY 1, 2
  ),
  flow AS (
    SELECT CASE WHEN a_to_b >= b_to_a THEN a ELSE b END AS from_id,
           CASE WHEN a_to_b >= b_to_a THEN b ELSE a END AS to_id,
           greatest(a_to_b, b_to_a) AS one_way,
           least(a_to_b, b_to_a)    AS back,
           CASE WHEN a_to_b >= b_to_a THEN a_to_b_bb ELSE b_to_a_bb END
             - CASE WHEN a_to_b >= b_to_a THEN b_to_a_bb ELSE a_to_b_bb END AS one_way_bb,
           hands,
           greatest(a_to_b, b_to_a) / nullif(a_to_b + b_to_a, 0) AS ratio
      FROM pair
  ),
  qual_hand AS MATERIALIZED (
    SELECT *
      FROM flow
     WHERE hands >= greatest(coalesce(p_min_hands, 8), 2)
       AND ratio >= 0.85
       AND one_way_bb >= 40
     ORDER BY one_way_bb DESC
     LIMIT 100
  ),
  beh AS (
    SELECT q.from_id, q.to_id,
           count(DISTINCT t.hand_id) FILTER (WHERE la.act = 'fold')::integer AS folds,
           count(DISTINCT t.hand_id) FILTER (
             WHERE la.act = 'fold' AND la.pot > 0 AND la.to_call IS NOT NULL
               AND la.to_call <= la.pot / 3.0)::integer AS small_bet_folds,
           count(DISTINCT t.hand_id) FILTER (WHERE sd.weak)::integer AS weak_showdowns,
           count(DISTINCT t.hand_id)::integer AS read_hands,
           (array_agg(DISTINCT t.hand_id))[1:5] AS sample
      FROM qual_hand q
      CROSS JOIN LATERAL (
        -- The giver's behaviour is read from at most 40 of the pair's
        -- transfer hands, so one pair with thousands cannot spend the budget.
        SELECT DISTINCT t0.hand_id
          FROM tr t0
         WHERE t0.giver = q.from_id AND t0.taker = q.to_id
         LIMIT 40
      ) t
      JOIN public.hand_history h ON h.id = t.hand_id
      LEFT JOIN LATERAL (
        SELECT e.a ->> 'action' AS act,
               CASE WHEN (e.a -> 'publicNode' ->> 'toCall') ~ '^[0-9]+(\.[0-9]+)?$'
                    THEN (e.a -> 'publicNode' ->> 'toCall')::numeric END AS to_call,
               CASE WHEN (e.a -> 'publicNode' ->> 'pot') ~ '^[0-9]+(\.[0-9]+)?$'
                    THEN (e.a -> 'publicNode' ->> 'pot')::numeric END AS pot
          FROM jsonb_array_elements(
                 CASE WHEN jsonb_typeof(h.actions) = 'array' THEN h.actions ELSE '[]'::jsonb END
               ) WITH ORDINALITY AS e(a, n)
         WHERE e.a ->> 'userId' = q.from_id::text
         ORDER BY e.n DESC
         LIMIT 1
      ) la ON true
      LEFT JOIN LATERAL (
        SELECT bool_or(lower(coalesce(s.v ->> 'hand_name', '')) IN ('high card', 'pair', 'one pair')) AS weak
          FROM jsonb_array_elements(
                 CASE WHEN jsonb_typeof(h.showdown) = 'array' THEN h.showdown ELSE '[]'::jsonb END
               ) AS s(v)
         WHERE s.v ->> 'user_id' = q.from_id::text
           AND NOT coalesce((s.v ->> 'mucked')::boolean, false)
      ) sd ON true
     GROUP BY q.from_id, q.to_id
  ),
  legs AS MATERIALIZED (
    -- Two plain scans rather than one OR, so each direction reads the club's
    -- player-wallet legs by its (club_id, created_at) index.
    SELECT l.id, l.created_at, l.from_type, l.from_entity_id, l.to_entity_id, l.amount
      FROM public.chip_ledger l
     WHERE l.club_id = p_club_id
       AND l.created_at > p_since AND l.created_at <= p_until
       AND l.from_type = 'player_wallet' AND l.to_type = 'agent_wallet'
       AND l.status = 'posted' AND l.amount > 0
       AND l.from_entity_id IS NOT NULL AND l.to_entity_id IS NOT NULL
    UNION ALL
    SELECT l.id, l.created_at, l.from_type, l.from_entity_id, l.to_entity_id, l.amount
      FROM public.chip_ledger l
     WHERE l.club_id = p_club_id
       AND l.created_at > p_since AND l.created_at <= p_until
       AND l.from_type = 'agent_wallet' AND l.to_type = 'player_wallet'
       AND l.status = 'posted' AND l.amount > 0
       AND l.from_entity_id IS NOT NULL AND l.to_entity_id IS NOT NULL
  ),
  chain AS (
    SELECT DISTINCT ON (l1.id)
           l1.from_entity_id AS from_id,
           l2.to_entity_id   AS to_id,
           l1.amount
      FROM legs l1
      JOIN legs l2
        ON l2.from_type = 'agent_wallet'
       AND l2.from_entity_id = l1.to_entity_id
       AND l2.created_at >= l1.created_at
       AND l2.created_at <= l1.created_at + interval '24 hours'
       AND l2.amount BETWEEN l1.amount * 0.95 AND l1.amount * 1.05
       AND l2.to_entity_id <> l1.from_entity_id
     WHERE l1.from_type = 'player_wallet'
     ORDER BY l1.id, l2.created_at
  ),
  chain_pair AS (
    SELECT from_id, to_id, count(*)::integer AS n, sum(amount) AS chips
      FROM chain
     GROUP BY 1, 2
    HAVING count(*) >= 2
  ),
  merged AS (
    SELECT coalesce(q.from_id, c.from_id) AS from_id,
           coalesce(q.to_id, c.to_id)     AS to_id,
           q.hands, q.one_way, q.back, q.one_way_bb, q.ratio,
           b.folds, b.small_bet_folds, b.weak_showdowns, b.read_hands, b.sample,
           c.n AS chains, c.chips AS chain_chips
      FROM qual_hand q
      LEFT JOIN beh b ON b.from_id = q.from_id AND b.to_id = q.to_id
      FULL JOIN chain_pair c ON c.from_id = q.from_id AND c.to_id = q.to_id
  )
  SELECT m.from_id,
         m.to_id,
         coalesce(m.hands, 0),
         round(coalesce(m.one_way, 0), 2),
         round(coalesce(m.back, 0), 2),
         round(coalesce(m.one_way_bb, 0), 1),
         round(coalesce(m.ratio, 0), 3),
         coalesce(m.folds, 0),
         coalesce(m.small_bet_folds, 0),
         coalesce(m.weak_showdowns, 0),
         coalesce(m.read_hands, 0),
         coalesce(m.chains, 0),
         round(coalesce(m.chain_chips, 0), 2),
         least(100, (
             CASE WHEN m.hands IS NULL THEN 0
                  ELSE 40 + least(m.one_way_bb, 400) / 400.0 * 20
                       + least(1, (coalesce(m.small_bet_folds, 0) + coalesce(m.weak_showdowns, 0))::numeric
                         / greatest(m.read_hands, 1)) * 20 END
           + least(coalesce(m.chains, 0), 4) * 10))::integer,
         array_remove(ARRAY[
           CASE WHEN m.hands IS NOT NULL THEN 'one_way_hand_flow' END,
           CASE WHEN coalesce(m.small_bet_folds, 0) * 3 >= greatest(m.read_hands, 1) AND m.small_bet_folds > 0 THEN 'folds_to_small_bets' END,
           CASE WHEN coalesce(m.weak_showdowns, 0) * 3 >= greatest(m.read_hands, 1) AND m.weak_showdowns > 0 THEN 'weak_showdowns' END,
           CASE WHEN m.chains IS NOT NULL THEN 'cashier_chain' END
         ], NULL),
         coalesce(pf.is_horse, false),
         coalesce(pt.is_horse, false),
         coalesce(m.sample, '{}'::uuid[])
    FROM merged m
    LEFT JOIN public.profiles pf ON pf.id = m.from_id
    LEFT JOIN public.profiles pt ON pt.id = m.to_id
   ORDER BY 14 DESC, 6 DESC
   LIMIT 100;
$fn$;

-- ---------------------------------------------------------------------------
-- 2. Soft play: heads-up postflop aggression into each other vs everyone else.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_integrity_soft_play_pairs(
  p_club_id   uuid,
  p_since     timestamptz,
  p_until     timestamptz,
  p_max_hands integer DEFAULT 5000,
  p_min_hands integer DEFAULT 10
)
RETURNS TABLE (
  player_a              uuid,
  player_b              uuid,
  heads_up_pots         integer,
  a_aggression_vs_b     numeric,
  b_aggression_vs_a     numeric,
  aggression_vs_others  numeric,
  pots_vs_others        integer,
  z_score               numeric,
  score                 integer,
  a_is_horse            boolean,
  b_is_horse            boolean,
  sample_hand_ids       uuid[]
)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $fn$
  WITH hands AS MATERIALIZED (
    SELECT w.hand_id
      FROM public.fn_ca_integrity_window_hands(p_club_id, p_since, p_until, p_max_hands) w
  ),
  acts AS MATERIALIZED (
    SELECT s.hand_id,
           (a ->> 'userId')::uuid AS uid,
           lower(a ->> 'action')  AS act
      FROM hands s
      JOIN public.hand_history h ON h.id = s.hand_id
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(h.actions) = 'array' THEN h.actions ELSE '[]'::jsonb END) a
     WHERE a ->> 'stage' IN ('flop', 'turn', 'river')
       AND (a ->> 'userId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ),
  pp AS MATERIALIZED (
    SELECT hand_id, uid,
           bool_or(act IN ('bet', 'raise', 'all_in', 'allin', 'all-in')) AS agg
      FROM acts
     GROUP BY 1, 2
  ),
  hu AS MATERIALIZED (
    SELECT hand_id FROM pp GROUP BY 1 HAVING count(*) = 2
  ),
  hup AS MATERIALIZED (
    SELECT p.hand_id, p.uid, p.agg, o.uid AS partner
      FROM pp p
      JOIN hu USING (hand_id)
      JOIN pp o ON o.hand_id = p.hand_id AND o.uid <> p.uid
  ),
  base AS (
    SELECT uid, count(*) AS n, count(*) FILTER (WHERE agg) AS k FROM hup GROUP BY 1
  ),
  pairs AS (
    SELECT uid, partner, count(*) AS n, count(*) FILTER (WHERE agg) AS k,
           (array_agg(hand_id))[1:5] AS sample
      FROM hup GROUP BY 1, 2
  ),
  sym AS (
    SELECT pa.uid AS a, pa.partner AS b, pa.n AS n_pair, pa.k AS k_a, pb.k AS k_b,
           ba.n - pa.n AS n_a_other, ba.k - pa.k AS k_a_other,
           bb.n - pb.n AS n_b_other, bb.k - pb.k AS k_b_other,
           pa.sample
      FROM pairs pa
      JOIN pairs pb ON pb.uid = pa.partner AND pb.partner = pa.uid
      JOIN base ba ON ba.uid = pa.uid
      JOIN base bb ON bb.uid = pa.partner
     WHERE pa.uid < pa.partner
       AND pa.n >= greatest(coalesce(p_min_hands, 10), 2)
       AND ba.n - pa.n >= 20
       AND bb.n - pb.n >= 20
  ),
  rated AS (
    SELECT s.*,
           (k_a_other + k_b_other)::numeric / (n_a_other + n_b_other) AS p0,
           (k_a + k_b)::numeric / (2 * n_pair) AS p_obs
      FROM sym s
  ),
  z AS (
    SELECT r.*,
           (2 * n_pair * p0 - (k_a + k_b)) / sqrt(2 * n_pair * p0 * (1 - p0)) AS z
      FROM rated r
     WHERE p0 >= 0.2 AND p0 < 1
  )
  SELECT z.a, z.b, z.n_pair::integer,
         round(z.k_a::numeric / z.n_pair, 3),
         round(z.k_b::numeric / z.n_pair, 3),
         round(z.p0, 3),
         (z.n_a_other + z.n_b_other)::integer,
         round(z.z, 2),
         least(100, 50 + (z.z - 3) * 10)::integer,
         coalesce(pa.is_horse, false),
         coalesce(pb.is_horse, false),
         z.sample
    FROM z
    LEFT JOIN public.profiles pa ON pa.id = z.a
    LEFT JOIN public.profiles pb ON pb.id = z.b
   WHERE z.p_obs <= z.p0 / 2
     AND z.z >= 3
   ORDER BY z.z DESC
   LIMIT 100;
$fn$;

-- ---------------------------------------------------------------------------
-- 3. Multi-accounting: a shared identity and a shared game in this club.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_integrity_shared_identity_pairs(
  p_club_id   uuid,
  p_since     timestamptz,
  p_until     timestamptz,
  p_max_hands integer DEFAULT 5000
)
RETURNS TABLE (
  player_a             uuid,
  player_b             uuid,
  shared_identities    integer,
  identity_kinds       text[],
  accounts_on_identity integer,
  hands_together       integer,
  tournaments_together integer,
  exempt               boolean,
  score                integer,
  a_is_horse           boolean,
  b_is_horse           boolean
)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $fn$
  WITH hands AS MATERIALIZED (
    SELECT w.hand_id
      FROM public.fn_ca_integrity_window_hands(p_club_id, p_since, p_until, p_max_hands) w
  ),
  seated AS MATERIALIZED (
    SELECT DISTINCT s.hand_id, (p ->> 'userId')::uuid AS uid
      FROM hands s
      JOIN public.hand_history h ON h.id = s.hand_id
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(h.players) = 'array' THEN h.players ELSE '[]'::jsonb END) p
     WHERE (p ->> 'userId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ),
  entered AS MATERIALIZED (
    SELECT DISTINCT r.tournament_id, r.user_id AS uid
      FROM public.tournament_registrations r
      JOIN public.tournaments t ON t.id = r.tournament_id
     WHERE t.club_id = p_club_id
       AND coalesce(t.start_time, r.registered_at) > p_since
       AND coalesce(t.start_time, r.registered_at) <= p_until
  ),
  who AS MATERIALIZED (
    SELECT uid FROM seated UNION SELECT uid FROM entered
  ),
  ident AS MATERIALIZED (
    SELECT DISTINCT kind, key, uid FROM (
      SELECT 'device'::text AS kind, d.device_id AS key, d.user_id AS uid
        FROM public.anti_cheat_device_sightings d
       WHERE d.device_id IS NOT NULL AND btrim(d.device_id) <> ''
      UNION ALL
      SELECT 'device', u.device_id, u.user_id
        FROM public.user_devices u
       WHERE u.device_id IS NOT NULL AND btrim(u.device_id) <> ''
      UNION ALL
      SELECT 'phone', v.phone_hash, v.user_id
        FROM public.ca_signup_promo_verified_phones v
       WHERE v.phone_hash IS NOT NULL
      UNION ALL
      SELECT CASE c.identity_kind WHEN 'phone' THEN 'phone' ELSE 'signup_device' END,
             c.identity_hash, c.user_id
        FROM public.ca_signup_promo_identity_claims c
      UNION ALL
      SELECT CASE c.identity_kind WHEN 'phone' THEN 'phone' ELSE 'signup_device' END,
             c.identity_hash, c.user_id
        FROM public.ca_referral_reward_identity_claims c
    ) raw
    WHERE raw.uid IN (SELECT uid FROM who)
  ),
  links AS (
    SELECT a.uid AS ua, b.uid AS ub, a.kind, a.key
      FROM ident a
      JOIN ident b ON b.kind = a.kind AND b.key = a.key AND a.uid < b.uid
  ),
  key_size AS (
    SELECT kind, key, count(*)::integer AS accounts FROM ident GROUP BY 1, 2
  ),
  lp AS (
    SELECT l.ua, l.ub,
           count(DISTINCT (l.kind, l.key))::integer AS shared,
           array_agg(DISTINCT l.kind ORDER BY l.kind) AS kinds,
           max(k.accounts)::integer AS accounts
      FROM links l
      JOIN key_size k ON k.kind = l.kind AND k.key = l.key
     GROUP BY 1, 2
  ),
  th AS (
    SELECT lp.ua, lp.ub, count(*)::integer AS n
      FROM lp
      JOIN seated sa ON sa.uid = lp.ua
      JOIN seated sb ON sb.hand_id = sa.hand_id AND sb.uid = lp.ub
     GROUP BY 1, 2
  ),
  tt AS (
    SELECT lp.ua, lp.ub, count(*)::integer AS n
      FROM lp
      JOIN entered ea ON ea.uid = lp.ua
      JOIN entered eb ON eb.tournament_id = ea.tournament_id AND eb.uid = lp.ub
     GROUP BY 1, 2
  )
  SELECT lp.ua, lp.ub, lp.shared, lp.kinds, lp.accounts,
         coalesce(th.n, 0), coalesce(tt.n, 0),
         EXISTS (SELECT 1 FROM public.anti_cheat_exemptions x
                  WHERE x.player_id IN (lp.ua, lp.ub)
                    AND coalesce(x.flag_type, 'multi_account') = 'multi_account'),
         least(100, 40 + 20 * cardinality(lp.kinds)
                    + least(coalesce(th.n, 0), 50) * 0.4
                    + least(coalesce(tt.n, 0), 5) * 4)::integer,
         coalesce(pa.is_horse, false),
         coalesce(pb.is_horse, false)
    FROM lp
    LEFT JOIN th ON th.ua = lp.ua AND th.ub = lp.ub
    LEFT JOIN tt ON tt.ua = lp.ua AND tt.ub = lp.ub
    LEFT JOIN public.profiles pa ON pa.id = lp.ua
    LEFT JOIN public.profiles pb ON pb.id = lp.ub
   WHERE coalesce(th.n, 0) + coalesce(tt.n, 0) > 0
   ORDER BY 9 DESC, 6 DESC
   LIMIT 100;
$fn$;

-- ---------------------------------------------------------------------------
-- Who may read a club's queue: the club's integrity reviewers
-- (fn_ca_can_review_integrity: owner, co-owner, admin, platform admin) or an
-- overseer of a union the club belongs to.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_can_review_club_integrity_queue(p_club_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT p_club_id IS NOT NULL
     AND auth.uid() IS NOT NULL
     AND (
       coalesce(public.fn_ca_can_review_integrity(p_club_id), false)
       OR EXISTS (
         SELECT 1 FROM public.union_clubs uc
          WHERE uc.club_id = p_club_id
            AND coalesce(public.fn_is_union_overseer(uc.union_id, auth.uid()), false)
       )
     );
$fn$;

-- ---------------------------------------------------------------------------
-- The queue as JSON. The _for form trusts its caller (service_role: the World
-- Hub API after its own operator check); the public form checks authority.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_integrity_review_queue_for(
  p_club_id   uuid,
  p_kind      text,
  p_since     timestamptz,
  p_until     timestamptz,
  p_max_hands integer DEFAULT 5000
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_rows jsonb;
  v_max  integer := greatest(1, least(coalesce(p_max_hands, 5000), 10000));
BEGIN
  IF p_club_id IS NULL OR p_since IS NULL OR p_until IS NULL OR p_until <= p_since THEN
    RAISE EXCEPTION 'club and a window are required' USING ERRCODE = '22004';
  END IF;
  IF p_until - p_since > interval '14 days' THEN
    RAISE EXCEPTION 'the window is at most 14 days' USING ERRCODE = '22023';
  END IF;

  IF p_kind = 'chip_dump' THEN
    SELECT coalesce(jsonb_agg(to_jsonb(f)), '[]'::jsonb) INTO v_rows
      FROM public.fn_ca_integrity_chip_dump_pairs(p_club_id, p_since, p_until, v_max) f;
  ELSIF p_kind = 'soft_play' THEN
    SELECT coalesce(jsonb_agg(to_jsonb(f)), '[]'::jsonb) INTO v_rows
      FROM public.fn_ca_integrity_soft_play_pairs(p_club_id, p_since, p_until, v_max) f;
  ELSIF p_kind = 'multi_account' THEN
    SELECT coalesce(jsonb_agg(to_jsonb(f)), '[]'::jsonb) INTO v_rows
      FROM public.fn_ca_integrity_shared_identity_pairs(p_club_id, p_since, p_until, v_max) f;
  ELSE
    RAISE EXCEPTION 'kind must be chip_dump, soft_play or multi_account' USING ERRCODE = '22023';
  END IF;

  RETURN jsonb_build_object(
    'kind', p_kind,
    'club_id', p_club_id,
    'since', p_since,
    'until', p_until,
    'max_hands', v_max,
    'findings', v_rows,
    'generated_at', now());
END
$fn$;

CREATE OR REPLACE FUNCTION public.fn_ca_integrity_review_queue(
  p_club_id   uuid,
  p_kind      text,
  p_days      integer DEFAULT 7,
  p_max_hands integer DEFAULT 5000
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_until timestamptz := now();
  v_out   jsonb;
BEGIN
  IF NOT public.fn_ca_can_review_club_integrity_queue(p_club_id) THEN
    RAISE EXCEPTION 'not authorized for this club' USING ERRCODE = '42501';
  END IF;
  v_out := public.fn_ca_integrity_review_queue_for(
    p_club_id, p_kind,
    v_until - make_interval(days => least(greatest(coalesce(p_days, 7), 1), 14)),
    v_until, p_max_hands);
  -- A HORSE IS NAMED ONLY TO THOSE ENTITLED (tests/a-horse-is-named-only-to-
  -- those-entitled.law.test.ts): a reviewer fn_can_see_horse_flag does not
  -- admit (a union overseer of this club, say) gets a uniform false. The
  -- findings themselves are identical either way; only the label is masked.
  IF NOT coalesce(public.fn_can_see_horse_flag(p_club_id), false) THEN
    v_out := jsonb_set(v_out, '{findings}', coalesce((
      SELECT jsonb_agg((
        SELECT jsonb_object_agg(e.k, CASE WHEN e.k LIKE '%is_horse' THEN 'false'::jsonb ELSE e.v END)
          FROM jsonb_each(f.v) AS e(k, v)))
        FROM jsonb_array_elements(v_out -> 'findings') AS f(v)), '[]'::jsonb));
  END IF;
  RETURN v_out;
END
$fn$;

-- ---------------------------------------------------------------------------
-- An operator escalates a finding: one open anti_cheat_flags row per player,
-- in the club's existing flags queue. Idempotent per (player, kind, partner)
-- while a flag is open. No restriction, kick or money movement follows.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_integrity_escalate_pair_for(
  p_actor    uuid,
  p_club_id  uuid,
  p_kind     text,
  p_player_a uuid,
  p_player_b uuid,
  p_severity text DEFAULT 'medium',
  p_note     text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_flag_type text;
  v_label     text;
  v_severity  text := lower(coalesce(p_severity, 'medium'));
  v_note      text := left(nullif(btrim(coalesce(p_note, '')), ''), 500);
  v_opened    integer := 0;
  v_player    uuid;
  v_partner   uuid;
  v_tag       text;
BEGIN
  IF p_actor IS NULL OR p_club_id IS NULL OR p_player_a IS NULL OR p_player_b IS NULL THEN
    RAISE EXCEPTION 'actor, club and both players are required' USING ERRCODE = '22004';
  END IF;
  IF p_player_a = p_player_b THEN
    RAISE EXCEPTION 'a pair needs two different players' USING ERRCODE = '22023';
  END IF;
  IF v_severity NOT IN ('low', 'medium', 'high', 'critical') THEN
    RAISE EXCEPTION 'severity must be low, medium, high or critical' USING ERRCODE = '22023';
  END IF;
  v_flag_type := CASE p_kind WHEN 'chip_dump' THEN 'collusion'
                             WHEN 'soft_play' THEN 'collusion'
                             WHEN 'multi_account' THEN 'multi_account' END;
  v_label := CASE p_kind WHEN 'chip_dump' THEN 'Chip Dumping'
                         WHEN 'soft_play' THEN 'Soft Play'
                         WHEN 'multi_account' THEN 'Shared Identity' END;
  IF v_flag_type IS NULL THEN
    RAISE EXCEPTION 'kind must be chip_dump, soft_play or multi_account' USING ERRCODE = '22023';
  END IF;

  -- Both players must have played in this club: a hand at its tables in the
  -- last 30 days, a tournament it ran, or a membership. An operator cannot
  -- open a flag on a stranger through their own club.
  FOREACH v_player IN ARRAY ARRAY[p_player_a, p_player_b] LOOP
    IF NOT (
      EXISTS (SELECT 1 FROM public.club_members m
               WHERE m.club_id = p_club_id AND m.user_id = v_player)
      OR EXISTS (SELECT 1 FROM public.tournament_registrations r
                   JOIN public.tournaments t ON t.id = r.tournament_id
                  WHERE r.user_id = v_player AND t.club_id = p_club_id)
      OR EXISTS (SELECT 1 FROM public.hand_history h
                   JOIN public.tables t ON t.id = h.table_id
                  WHERE h.players @> jsonb_build_array(jsonb_build_object('userId', v_player::text))
                    AND t.club_id = p_club_id
                    AND h.created_at > now() - interval '30 days')
    ) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'player_did_not_play_here', 'player_id', v_player);
    END IF;
  END LOOP;

  FOREACH v_player IN ARRAY ARRAY[p_player_a, p_player_b] LOOP
    v_partner := CASE WHEN v_player = p_player_a THEN p_player_b ELSE p_player_a END;
    v_tag := format('[review-queue:%s:%s]', p_kind, v_partner);
    IF EXISTS (SELECT 1 FROM public.anti_cheat_flags f
                WHERE f.player_id = v_player
                  AND f.club_id = p_club_id
                  AND f.flag_type = v_flag_type
                  AND coalesce(f.status, 'open') = 'open'
                  AND position(v_tag IN coalesce(f.reason, '')) > 0) THEN
      CONTINUE;
    END IF;
    INSERT INTO public.anti_cheat_flags
      (player_id, club_id, flag_type, reason, severity, status, flagged_at, created_at)
    VALUES
      (v_player, p_club_id, v_flag_type,
       format('%s Review: Paired With %s, Opened By %s %s%s',
              v_label, v_partner, p_actor, v_tag,
              CASE WHEN v_note IS NULL THEN '' ELSE ' Note: ' || v_note END),
       v_severity, 'open', now(), now());
    v_opened := v_opened + 1;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'flags_opened', v_opened);
END
$fn$;

CREATE OR REPLACE FUNCTION public.fn_ca_integrity_escalate_pair(
  p_club_id  uuid,
  p_kind     text,
  p_player_a uuid,
  p_player_b uuid,
  p_severity text DEFAULT 'medium',
  p_note     text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF NOT public.fn_ca_can_review_club_integrity_queue(p_club_id) THEN
    RAISE EXCEPTION 'not authorized for this club' USING ERRCODE = '42501';
  END IF;
  RETURN public.fn_ca_integrity_escalate_pair_for(
    auth.uid(), p_club_id, p_kind, p_player_a, p_player_b, p_severity, p_note);
END
$fn$;


-- @probe-for: public.fn_ca_integrity_review_queue
DO $probe$
DECLARE
  v_club  uuid;
  v_owner uuid;
  v_out   jsonb;
BEGIN
  -- Run the body as a club's owner (a GUC set here is undone with the probe),
  -- on a club with no tables where one exists, so the read is a few rows.
  SELECT c.id, c.owner_id INTO v_club, v_owner
    FROM public.clubs c
   WHERE c.owner_id IS NOT NULL
   ORDER BY (EXISTS (SELECT 1 FROM public.tables t WHERE t.club_id = c.id)), c.id
   LIMIT 1;
  IF v_club IS NULL THEN
    -- A schema-only copy (the pre-merge rehearsal) has no club: run every
    -- detector through the trusted reader, then prove the public form
    -- refuses a caller with no authority.
    v_out := public.fn_ca_integrity_review_queue_for(gen_random_uuid(), 'chip_dump', now() - interval '1 day', now(), 100);
    v_out := public.fn_ca_integrity_review_queue_for(gen_random_uuid(), 'soft_play', now() - interval '1 day', now(), 100);
    v_out := public.fn_ca_integrity_review_queue_for(gen_random_uuid(), 'multi_account', now() - interval '1 day', now(), 100);
    BEGIN
      v_out := public.fn_ca_integrity_review_queue(gen_random_uuid(), 'chip_dump', 1, 100);
      RAISE EXCEPTION 'INTEGRITY_QUEUE_PROBE: a caller with no authority read the queue';
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
  ELSE
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
    v_out := public.fn_ca_integrity_review_queue(v_club, 'multi_account', 1, 100);
    IF jsonb_typeof(v_out -> 'findings') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'INTEGRITY_QUEUE_PROBE: findings is not an array: %', v_out;
    END IF;
    v_out := public.fn_ca_integrity_review_queue(v_club, 'chip_dump', 1, 100);
    v_out := public.fn_ca_integrity_review_queue(v_club, 'soft_play', 1, 100);
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_integrity_escalate_pair
DO $probe$
DECLARE
  v_club  uuid;
  v_owner uuid;
  v_a     uuid;
  v_b     uuid;
  v_out   jsonb;
BEGIN
  SELECT c.id, c.owner_id INTO v_club, v_owner
    FROM public.clubs c
   WHERE c.owner_id IS NOT NULL
     AND (SELECT count(*) FROM (SELECT 1 FROM public.club_members m WHERE m.club_id = c.id LIMIT 2) x) = 2
   ORDER BY c.id
   LIMIT 1;
  SELECT m.user_id INTO v_a FROM public.club_members m WHERE m.club_id = v_club ORDER BY m.user_id LIMIT 1;
  SELECT m.user_id INTO v_b FROM public.club_members m WHERE m.club_id = v_club AND m.user_id <> v_a ORDER BY m.user_id LIMIT 1;
  IF v_club IS NULL THEN
    -- Schema-only copy: no club, so prove the refusals the body reaches.
    v_out := public.fn_ca_integrity_escalate_pair_for(gen_random_uuid(), gen_random_uuid(), 'chip_dump',
                                                      gen_random_uuid(), gen_random_uuid());
    IF v_out ->> 'reason' IS DISTINCT FROM 'player_did_not_play_here' THEN
      RAISE EXCEPTION 'INTEGRITY_ESCALATE_PROBE: %', v_out;
    END IF;
    BEGIN
      v_out := public.fn_ca_integrity_escalate_pair(gen_random_uuid(), 'chip_dump', gen_random_uuid(), gen_random_uuid());
      RAISE EXCEPTION 'INTEGRITY_ESCALATE_PROBE: a caller with no authority escalated';
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
  ELSE
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
    -- Two members of the club: the escalation writes its two flags, and this
    -- block's unwind takes them back out with it.
    v_out := public.fn_ca_integrity_escalate_pair(v_club, 'chip_dump', v_a, v_b, 'low', 'migration probe');
    IF NOT coalesce((v_out ->> 'ok')::boolean, false) THEN
      RAISE EXCEPTION 'INTEGRITY_ESCALATE_PROBE: %', v_out;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- ---------------------------------------------------------------------------
-- Grants. The detectors and the _for forms trust their caller and are
-- service_role only; the two public forms check authority themselves.
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.fn_ca_integrity_window_hands(uuid, timestamptz, timestamptz, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_integrity_chip_dump_pairs(uuid, timestamptz, timestamptz, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_integrity_soft_play_pairs(uuid, timestamptz, timestamptz, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_integrity_shared_identity_pairs(uuid, timestamptz, timestamptz, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_integrity_review_queue_for(uuid, text, timestamptz, timestamptz, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_integrity_escalate_pair_for(uuid, uuid, text, uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_can_review_club_integrity_queue(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_ca_integrity_review_queue(uuid, text, integer, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_ca_integrity_escalate_pair(uuid, text, uuid, uuid, text, text) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.fn_ca_integrity_window_hands(uuid, timestamptz, timestamptz, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_integrity_chip_dump_pairs(uuid, timestamptz, timestamptz, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_integrity_soft_play_pairs(uuid, timestamptz, timestamptz, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_integrity_shared_identity_pairs(uuid, timestamptz, timestamptz, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_integrity_review_queue_for(uuid, text, timestamptz, timestamptz, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_integrity_escalate_pair_for(uuid, uuid, text, uuid, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_can_review_club_integrity_queue(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_integrity_review_queue(uuid, text, integer, integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_integrity_escalate_pair(uuid, text, uuid, uuid, text, text) TO authenticated, service_role;

COMMIT;
