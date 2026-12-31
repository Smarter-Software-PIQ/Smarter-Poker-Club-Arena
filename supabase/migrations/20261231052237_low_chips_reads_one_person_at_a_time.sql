-- The low-chips notice reads one person at a time (2026-12-31, alert 466237).
--
-- WHAT BROKE. fn_low_chips_candidates builds the hourly list of players who are
-- out of chips, low, or holding idle free chips. At 03:17Z on December 31 it
-- passed the 8 second limit again, so nobody was told that hour. It was the
-- third time: #15080 and #15186 each made it faster and left it at 4.5 to 6.3
-- seconds, so any busy minute still broke it.
--
-- WHY. Four of its steps answer for a few hundred people by joining whole
-- history tables: every ledger row ever for the last play (33 million rows, no
-- date limit), every seat, every tournament entry, every chip transfer (over 3
-- million each). The cost grew with the platform, not with the list.
--
-- WHAT CHANGES. Those four steps look each person up through the existing
-- user indexes. Nothing else in the function changes, no index is added, and
-- grants are kept.
--
-- PROOF, on production, in one transaction that was rolled back, at 05:21Z:
-- 227 rows from each, identical and in the same order; 2.4 s for this version
-- run first, 6.8 s for the installed one run second on a warmer cache.
--
-- Regression: tests/low-chips-reads-one-person-at-a-time.law.test.ts.
--
-- @replaces-md5: public.fn_low_chips_candidates(uuid)=f05f07499c9dc2dbf05094ab6884cd5e
-- @live-proof: md5(pg_get_functiondef('public.fn_low_chips_candidates(uuid)'::regprocedure)) = '562643a0717dcca1bcb543906017cdc5'

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_low_chips_candidates(uuid)'::regprocedure)) <> 'f05f07499c9dc2dbf05094ab6884cd5e' THEN
    RAISE EXCEPTION 'fn_low_chips_candidates is not the definition this was proved against';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_low_chips_candidates(p_user uuid DEFAULT NULL::uuid)
 RETURNS TABLE(user_id uuid, club_id uuid, club_name text, username text, stage text, chips numeric, bust_key uuid, email text, phone text, sms_consent boolean, marketing_off boolean, timezone text, bonus_percent numeric, bonus_max numeric, host_kind text, reload_pushed boolean, promo jsonb, blocked text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH human_members AS MATERIALIZED (
    SELECT DISTINCT m.user_id
      FROM public.club_members m
      JOIN public.profiles p
        ON p.id = m.user_id
       AND p.is_horse IS NOT TRUE
     WHERE p_user IS NULL
  ), recent_human_ledger AS MATERIALIZED (
    SELECT hm.user_id
      FROM human_members hm
      CROSS JOIN LATERAL (
        SELECT 1
          FROM public.chip_ledger c
         WHERE c.from_entity_id = hm.user_id
           AND c.created_at > now() - interval '7 days'
           AND c.club_id IS NOT NULL
           AND c.from_type = 'player_wallet'
           AND c.to_type IN ('table_stack', 'prize_liability', 'agent_wallet', 'club_treasury', 'player_wallet', 'escrow')
           AND COALESCE(c.status, 'posted') = 'posted'
         LIMIT 1
      ) l
  ), open_human_promo AS MATERIALIZED (
    SELECT DISTINCT hm.user_id
      FROM human_members hm
      JOIN public.ca_promo_play_through_grants g
        ON g.user_id = hm.user_id
       AND g.closed_at IS NULL
  ), candidate_users AS MATERIALIZED (
    SELECT p.id AS user_id
      FROM public.profiles p
     WHERE p_user IS NOT NULL
       AND p.id = p_user
       AND p.is_horse IS NOT TRUE
    UNION
    SELECT r.user_id FROM recent_human_ledger r
    UNION
    SELECT o.user_id FROM open_human_promo o
  ), wallet AS MATERIALIZED (
    SELECT m.user_id, sum(COALESCE(m.chip_balance, 0)) AS chips
      FROM candidate_users cu
      JOIN public.club_members m ON m.user_id = cu.user_id
     GROUP BY m.user_id
  ), held AS MATERIALIZED (
    SELECT w.user_id, w.chips + COALESCE(s.stack, 0) AS total, COALESCE(s.seats, 0) > 0 AS seated
      FROM wallet w
      LEFT JOIN LATERAL (
        SELECT sum(t.stack) AS stack, count(*) AS seats
          FROM public.table_seats t
         WHERE t.user_id = w.user_id
           AND t.left_at IS NULL
      ) s ON true
  ), played AS MATERIALIZED (
    SELECT h.*, l.id AS play_id, l.club_id, l.created_at AS play_at
      FROM held h
      CROSS JOIN LATERAL (
        SELECT c.id, c.club_id, c.created_at, c.to_type
          FROM public.chip_ledger c
         WHERE c.from_entity_id = h.user_id
           AND c.from_type = 'player_wallet'
           AND c.to_type IN ('table_stack', 'prize_liability', 'agent_wallet', 'club_treasury', 'player_wallet', 'escrow')
           AND COALESCE(c.status, 'posted') = 'posted'
           AND c.created_at > now() - interval '7 days'
         ORDER BY c.created_at DESC, c.id
         LIMIT 1
      ) l
     WHERE l.to_type IN ('table_stack', 'prize_liability')
       AND l.club_id IS NOT NULL
  ), promo_grants AS MATERIALIZED (
    SELECT h.user_id, h.total, h.seated, g.club_id,
           md5(g.club_id::text || min(g.cycle_started_at)::text)::uuid AS spell,
           min(g.granted_at) AS granted_at
      FROM held h
      JOIN public.ca_promo_play_through_grants g
        ON g.user_id = h.user_id
       AND g.closed_at IS NULL
     WHERE h.total >= 5
       AND NOT h.seated
     GROUP BY h.user_id, h.total, h.seated, g.club_id
  ), promo_last_play AS MATERIALIZED (
    SELECT pu.user_id, l.created_at AS last_play
      FROM (SELECT DISTINCT pg.user_id FROM promo_grants pg) pu
      CROSS JOIN LATERAL (
        SELECT c.created_at
          FROM public.chip_ledger c
         WHERE c.from_entity_id = pu.user_id
           AND c.from_type = 'player_wallet'
           AND c.to_type IN ('table_stack', 'prize_liability')
         ORDER BY c.created_at DESC
         LIMIT 1
      ) l
  ), promo AS MATERIALIZED (
    SELECT pg.user_id, pg.total, pg.seated, pg.club_id, pg.spell, pg.granted_at, plp.last_play
      FROM promo_grants pg
      LEFT JOIN promo_last_play plp ON plp.user_id = pg.user_id
  ), base AS MATERIALIZED (
    SELECT p.user_id, p.total, p.seated, p.club_id, p.play_id AS spell, p.play_at AS at, false AS promo
      FROM played p
    UNION ALL
    SELECT p.user_id, p.total, p.seated, p.club_id, p.spell, COALESCE(p.last_play, p.granted_at), true
      FROM promo p
  ), base_users AS MATERIALIZED (
    SELECT DISTINCT b.user_id FROM base b
  ), seat_last_left AS MATERIALIZED (
    SELECT bu.user_id, s.max_left_at
      FROM base_users bu
      CROSS JOIN LATERAL (
        SELECT max(t.left_at) AS max_left_at
          FROM public.table_seats t
         WHERE t.user_id = bu.user_id
        OFFSET 0
      ) s
  ), tourney_last_elim AS MATERIALIZED (
    SELECT bu.user_id, e.max_eliminated_at
      FROM base_users bu
      CROSS JOIN LATERAL (
        SELECT max(t.eliminated_at) AS max_eliminated_at
          FROM public.tournament_players t
         WHERE t.user_id = bu.user_id
        OFFSET 0
      ) e
  ), latest_real_deposit AS MATERIALIZED (
    SELECT bu.user_id, d.amount
      FROM base_users bu
      CROSS JOIN LATERAL (
        SELECT t.amount
          FROM public.chip_transactions t
         WHERE t.to_user_id = bu.user_id
           AND t.transaction_type IN ('agent_wallet_send', 'club_bank_send')
           AND COALESCE(t.metadata ->> 'destination', 'player_wallet') = 'player_wallet'
           AND t.from_user_id IS DISTINCT FROM t.to_user_id
           AND t.is_reversed IS NOT TRUE
           AND t.clawed_back IS NOT TRUE
         ORDER BY t.created_at DESC
         LIMIT 1
      ) d
  ), levelled AS MATERIALIZED (
    SELECT p.*,
           GREATEST(p.at, sll.max_left_at, tle.max_eliminated_at) AS last_touch,
           CASE
             WHEN p.total < 0.01 THEN 'out'
             WHEN p.total < 5 OR p.total < 0.10 * lrd.amount THEN 'low'
           END AS level
      FROM base p
      LEFT JOIN seat_last_left sll ON sll.user_id = p.user_id
      LEFT JOIN tourney_last_elim tle ON tle.user_id = p.user_id
      LEFT JOIN latest_real_deposit lrd ON lrd.user_id = p.user_id
  ), idle AS MATERIALIZED (
    SELECT DISTINCT ON (l.user_id) l.*, f.s
      FROM (
        SELECT *
          FROM levelled x
         WHERE x.promo
           AND x.level IS NULL
           AND x.last_touch <= now() - interval '7 days'
      ) l
      CROSS JOIN LATERAL (
        SELECT jsonb_build_object(
                 'locked', st.v_locked,
                 'expired_locked', st.v_expired,
                 'open_grants', st.v_open,
                 'fee_target', eff.v_target,
                 'fee_progress', eff.v_progress,
                 'next_unlock_fees', GREATEST(eff.v_target - eff.v_progress, 0),
                 'next_unlock_chips', st.v_locked,
                 'next_expiry_at', st.v_next_expiry
               ) AS s
          FROM (
            SELECT COALESCE(sum(ps.remaining) FILTER (WHERE ps.state IN ('locked', 'expired_pending')), 0) AS v_locked,
                   COALESCE(max(ps.cum_target), 0) AS v_raw_target,
                   COALESCE(max(ps.cycle_fees), 0) AS v_fees,
                   count(*) FILTER (WHERE ps.state IN ('locked', 'expired_pending')) AS v_open,
                   COALESCE(sum(ps.remaining) FILTER (WHERE ps.state = 'expired_pending'), 0) AS v_expired,
                   min(ps.expires_at) FILTER (WHERE ps.state = 'locked') AS v_next_expiry
              FROM public.fn_ca_promo_play_through_state(l.club_id, l.user_id) ps
          ) st
          CROSS JOIN LATERAL (
            SELECT CASE WHEN st.v_raw_target = 0 THEN COALESCE(cb.t, 0) ELSE st.v_raw_target END AS v_target,
                   CASE WHEN st.v_raw_target = 0 THEN COALESCE(cb.p, 0) ELSE LEAST(st.v_fees, st.v_raw_target) END AS v_progress
              FROM (SELECT 1) one
              LEFT JOIN LATERAL (
                SELECT b.promo_received * 4 AS t,
                       b.promo_received * 4 - b.fees_left AS p
                  FROM public.fn_ca_promo_cashout_block(l.club_id, l.user_id) b
                 WHERE st.v_raw_target = 0
                   AND st.v_locked > st.v_expired
                 LIMIT 1
              ) cb ON true
          ) eff
         OFFSET 0
      ) f
     WHERE (f.s ->> 'next_unlock_fees')::numeric > 0
       AND (f.s ->> 'next_unlock_chips')::numeric > 0
       AND (f.s ->> 'locked')::numeric > COALESCE((f.s ->> 'expired_locked')::numeric, 0)
       AND COALESCE((f.s ->> 'next_expiry_at')::timestamptz > now(), true)
     ORDER BY l.user_id, (f.s ->> 'locked')::numeric DESC, l.club_id
  ), staged AS (
    SELECT l.user_id, l.total, l.seated, l.club_id, l.spell, l.last_touch, l.level AS stage, NULL::jsonb AS promo
      FROM levelled l
     WHERE NOT l.promo
       AND l.level IS NOT NULL
    UNION ALL
    SELECT i.user_id, i.total, i.seated, i.club_id, i.spell, i.last_touch, 'promo',
           jsonb_build_object(
             'locked', (i.s ->> 'locked')::numeric - COALESCE((i.s ->> 'expired_locked')::numeric, 0),
             'next_fees', i.s -> 'next_unlock_fees',
             'next_chips', i.s -> 'next_unlock_chips',
             'fee_target', i.s -> 'fee_target',
             'fee_progress', i.s -> 'fee_progress',
             'open_grants', i.s -> 'open_grants',
             'expires_at', i.s -> 'next_expiry_at'
           )
      FROM idle i
  ), judged AS MATERIALIZED (
    SELECT s.*, c.name AS club_name, pr.username, pr.phone, pr.phone_verified,
           n.quiet_hours_tz,
           n.marketing_enabled IS FALSE OR EXISTS (
             SELECT 1
               FROM public.email_preferences e
              WHERE e.user_id = s.user_id
                AND e.unsubscribed_at IS NOT NULL
           ) AS marketing_off,
           COALESCE(
             CASE
               WHEN s.stage = 'low' AND (s.seated OR s.last_touch > now() - interval '24 hours') THEN 'still_playing'
               WHEN s.stage = 'out' AND s.last_touch > now() - interval '1 hour' THEN 'still_playing'
             END,
             public.fn_chip_notice_block(s.user_id, s.club_id, s.stage, s.spell)
           ) AS blocked
      FROM staged s
      JOIN public.clubs c ON c.id = s.club_id
      JOIN public.profiles pr ON pr.id = s.user_id
      LEFT JOIN public.notification_preferences n ON n.user_id = s.user_id
  )
  SELECT j.user_id,
         j.club_id,
         j.club_name,
         j.username,
         j.stage,
         round(j.total, 2),
         j.spell,
         smarter_private.weekly_rakeback_email_destination(j.user_id, j.club_id, 'player'),
         CASE WHEN j.phone_verified IS TRUE THEN j.phone END,
         (public.fn_player_text_choice(j.user_id, 'low_chips') ->> 'opted_in')::boolean,
         j.marketing_off,
         j.quiet_hours_tz,
         b.match_percent,
         b.cap,
         CASE WHEN j.blocked IS NULL AND j.stage <> 'promo'
              THEN public.fn_low_chips_host(j.user_id, j.club_id) ->> 'kind'
         END,
         EXISTS (
           SELECT 1
             FROM public.notifications r
            WHERE r.user_id = j.user_id
              AND r.type = 'kings_club_reload_ready'
              AND r.created_at > now() - interval '7 days'
         ),
         j.promo,
         j.blocked
    FROM judged j
    LEFT JOIN LATERAL (
      SELECT c.match_percent, (v.verdict ->> 'max_bonus')::numeric AS cap
        FROM smarter_private.promo_campaigns c
        CROSS JOIN LATERAL (
          SELECT smarter_private.promo_campaign_verdict(c, j.user_id, j.club_id) AS verdict OFFSET 0
        ) v
       WHERE j.blocked IS NULL
         AND j.stage <> 'promo'
         AND c.kind = 'deposit_match'
         AND c.status = 'live'
         AND v.verdict ->> 'state' = 'deposit'
       ORDER BY c.match_percent DESC
       LIMIT 1
    ) b ON j.blocked IS NULL AND j.stage <> 'promo'
   ORDER BY j.last_touch DESC, j.user_id
$function$;

REVOKE ALL ON FUNCTION public.fn_low_chips_candidates(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_low_chips_candidates(uuid) TO service_role;

DO $check$
BEGIN
  IF md5(pg_get_functiondef('public.fn_low_chips_candidates(uuid)'::regprocedure)) <> '562643a0717dcca1bcb543906017cdc5' THEN
    RAISE EXCEPTION 'fn_low_chips_candidates is not the definition that was proved';
  END IF;
END $check$;

COMMIT;
