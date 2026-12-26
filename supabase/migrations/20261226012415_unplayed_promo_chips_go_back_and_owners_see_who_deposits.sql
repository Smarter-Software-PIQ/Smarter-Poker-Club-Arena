-- PROMO CHIPS NOBODY PLAYS GO BACK, AND OWNERS SEE WHO DEPOSITS.
--
-- Dan, 2026-12-25: finish and build the whole promo improvement list.
--
-- WHY. 98 of 260 players who never deposited were given promo chips and never
-- played a hand, and nobody ever wrote to them: the first message a promo sends
-- is that it is about to expire. Their chips sat out of the fund for 30 days. A
-- player who sat down and stood up was counted as playing, so locked winnings
-- never went back. And the owner's report put depositors and free players in one
-- figure, so 14,583 in fees from 46 depositors hid 1,278 from 260 others.
--
-- WHAT IT DOES
-- 1. fn_ca_promo_last_play: play is a chip won or lost in a hand, or an entry to
--    an event. Sitting and leaving is not. The 30 idle days and their two
--    warnings count from it. Nobody can be due before late January.
-- 2. Promo chips a club, union or agent sends from December 28, 2026 go back
--    after 7 days if no hand or event was played since. The player hears two
--    days before they go back and when they have; the welcome messages already
--    say the chips are waiting.
-- 3. A free player hears once what a deposit changes: at his first unlock, and
--    when he is close to the 10x limit. Both count as his one promo message of
--    the day (fn_promo_message_claim).
-- 4. fn_ca_promo_who_deposits: depositors and free players apart, which promo
--    brought the depositors, and accounts that share a browser.
-- 5. Accepts the Terms revision that says so before any page asks for it.
--
-- @replaces-md5: public.fn_ca_promo_expire_principal(integer)=4629a4a9779abdf1d78742074ae650c8
-- @replaces-md5: public.fn_ca_promo_send_rule_notices(integer)=185b2b82ee69c4af2946022e8cbbf10e
-- @replaces-md5: public.fn_ca_promo_expire_inactive_profits(integer)=90e1b0f37ecdf424892379d98a15bae1
-- @replaces-md5: public.fn_ca_accept_terms_revision(uuid,text)=e97d6fd5fdbb6ee23efcb6ae30a6b40b
-- @live-proof: to_regprocedure('public.fn_ca_promo_who_deposits(text,uuid,integer)') IS NOT NULL AND position('fn_ca_promo_unplayed_due_at' in pg_get_functiondef('public.fn_ca_promo_expire_principal(integer)'::regprocedure)) > 0 AND position('fn_ca_promo_send_play_notices' in pg_get_functiondef('public.fn_ca_promo_send_rule_notices(integer)'::regprocedure)) > 0

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE public.ca_promo_only_policy
  ADD COLUMN promo_unplayed_return_days integer NOT NULL DEFAULT 7 CHECK (promo_unplayed_return_days >= 3),
  ADD COLUMN promo_unplayed_counts_from timestamptz NOT NULL DEFAULT ('2026-12-28 00:00'::timestamp AT TIME ZONE 'America/Chicago');

-- The new messages, beside the kinds already sent.
ALTER TABLE public.ca_promo_rule_notices DROP CONSTRAINT ca_promo_rule_notices_kind_check;
ALTER TABLE public.ca_promo_rule_notices ADD CONSTRAINT ca_promo_rule_notices_kind_check
  CHECK (kind IN ('idle_7d', 'idle_48h', 'can_cash_out', 'payout_due', 'weekly_report', 'follow_up',
                  'first_hand_2d', 'first_hand_back', 'first_unlock', 'cap_near')) NOT VALID;
ALTER TABLE public.ca_promo_rule_notices VALIDATE CONSTRAINT ca_promo_rule_notices_kind_check;

CREATE FUNCTION public.fn_ca_promo_last_play(p_club_id uuid, p_user_id uuid)
 RETURNS timestamptz
 LANGUAGE sql
 STABLE SECURITY DEFINER
 COST 1000
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- A chip won or lost in a hand, or an event entered. Sitting down and standing
  -- up moves chips too, and is not play.
  -- The ledger is read only after his last hand: for a regular that is a few rows,
  -- not his whole history (measured on production: 7.3 seconds for 688 promos, now 0.08).
  SELECT GREATEST(h.at,
    (SELECT l.created_at FROM public.chip_ledger l
      WHERE l.club_id = p_club_id AND l.from_entity_id = p_user_id AND l.from_type = 'player_wallet'
        AND l.to_type = 'prize_liability' AND l.created_at > COALESCE(h.at, '-infinity')
      ORDER BY l.created_at DESC LIMIT 1))
    FROM (SELECT GREATEST(
      (SELECT t.played_at FROM public.ca_hand_transfers t WHERE t.winner_id = p_user_id ORDER BY t.played_at DESC LIMIT 1),
      (SELECT t.played_at FROM public.ca_hand_transfers t WHERE t.loser_id = p_user_id ORDER BY t.played_at DESC LIMIT 1)) AS at
      OFFSET 0) h
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_last_play(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_last_play(uuid, uuid) TO service_role;

CREATE FUNCTION public.fn_ca_promo_unplayed_due_at(p_grant_id uuid)
 RETURNS timestamptz
 LANGUAGE sql
 STABLE SECURITY DEFINER
 COST 2000
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- When a sent promo goes back because its player has not played since. Null
  -- when it is not that kind, is touched, or he has played.
  SELECT g.granted_at + make_interval(days => s.promo_unplayed_return_days)
    FROM public.ca_promo_play_through_grants g CROSS JOIN public.ca_promo_only_policy s
   WHERE g.id = p_grant_id AND s.id AND g.closed_at IS NULL
     AND g.source_kind IN ('union_promo', 'club_promo', 'agent_promo')
     AND g.remaining = g.amount AND g.amount >= 1 AND g.granted_at >= s.promo_unplayed_counts_from
     -- All of it is still in the wallet it was sent to.
     AND (SELECT sum(c.amount) FROM public.ca_promo_principal_custody c
           WHERE c.grant_id = g.id AND c.kind = 'player_wallet') = g.amount
     AND COALESCE(public.fn_ca_promo_last_play(g.club_id, g.user_id), '-infinity') < g.granted_at
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_unplayed_due_at(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_unplayed_due_at(uuid) TO service_role;

-- Chips about to go back, chips gone back, first unlock and the limit.
CREATE FUNCTION public.fn_ca_promo_send_play_notices(p_limit integer DEFAULT 50)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  v_from timestamptz;
  v_days integer;
  v_lift numeric := public.fn_ca_promo_cap_lift_deposit();
  v_min numeric;
  v_id uuid;
  v_sent integer := 0;
  v_title text;
  v_body text;
  v_link text;
  v_claim jsonb;
  r record;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  SELECT s.promo_unplayed_counts_from, s.promo_unplayed_return_days, s.promo_only_min_deposit
    INTO v_from, v_days, v_min FROM public.ca_promo_only_policy s WHERE s.id;
  IF v_from IS NULL OR v_now < v_from THEN RETURN 0; END IF;

  FOR r IN
    WITH people AS NOT MATERIALIZED (
      SELECT p.id FROM public.profiles p
       WHERE NOT COALESCE(p.is_horse, false)
         -- Someone who asked for a break from playing is never asked to play.
         AND NOT EXISTS (SELECT 1 FROM public.responsible_gaming_limits x
                          WHERE x.user_id = p.id AND GREATEST(x.self_excluded_until, x.cooling_off_until) > v_now)
    ), waiting AS (
      SELECT g.club_id, g.user_id, d.due_at::date AS due_day, sum(g.amount) AS amount, min(d.due_at) AS due_at
        FROM public.ca_promo_play_through_grants g
        JOIN people p ON p.id = g.user_id
        CROSS JOIN LATERAL (SELECT public.fn_ca_promo_unplayed_due_at(g.id) AS due_at OFFSET 0) d
       WHERE g.closed_at IS NULL AND g.remaining = g.amount AND g.granted_at >= v_from
         AND g.source_kind IN ('union_promo', 'club_promo', 'agent_promo')
         AND d.due_at > v_now AND d.due_at <= v_now + interval '2 days'
       GROUP BY 1, 2, 3
    ), gone AS (
      SELECT g.club_id, g.user_id, g.closed_at::date AS due_day, sum(g.amount) AS amount, max(g.closed_at) AS due_at
        FROM public.ca_promo_play_through_grants g
        JOIN people p ON p.id = g.user_id
       WHERE g.closed_at > v_now - interval '1 day' AND g.close_reason = 'returned' AND g.close_note LIKE '%: unplayed:%'
       GROUP BY 1, 2, 3
    ), unlocked AS MATERIALIZED (
      SELECT g.club_id, g.user_id, sum(u.chips) AS amount
        FROM public.ca_promo_unlock_receipts u
        JOIN public.ca_promo_play_through_grants g ON g.id = u.grant_id
        JOIN people p ON p.id = g.user_id
       WHERE u.unlocked_at > v_now - interval '3 days' AND u.unlocked_at >= v_from
       GROUP BY 1, 2 HAVING sum(u.chips) >= 1
    ), granted AS MATERIALIZED (
      SELECT g.club_id, g.user_id, sum(g.amount) AS promo
        FROM public.ca_promo_play_through_grants g JOIN people p ON p.id = g.user_id
       GROUP BY 1, 2
    ), rich AS MATERIALIZED (
      -- MATERIALIZED, like the lists above: each deposit question reads a player's ledger, so it
      -- is asked only of the few this leaves, never of every player or every Horse.
      SELECT x.club_id, x.user_id, m.chip_balance
        FROM granted x
        JOIN public.club_members m ON m.club_id = x.club_id AND m.user_id = x.user_id AND m.chip_balance >= x.promo * 4
       WHERE v_lift > 0
    ), near AS (
      SELECT x.club_id, x.user_id, c.cap, GREATEST(c.cap - c.used, 0) AS amount
        FROM rich x
        CROSS JOIN LATERAL public.fn_ca_promo_cap_state(x.user_id) c
       WHERE public.fn_ca_promo_is_capped(x.club_id, x.user_id)
         AND c.cap > 0 AND x.chip_balance + c.used >= c.cap * 0.8
    ), said AS (
      SELECT 'first_hand_2d' AS kind,
             w.club_id || ':' || w.user_id || ':' || w.due_day AS subject, w.club_id, w.user_id, w.amount, w.due_at FROM waiting w
      UNION ALL
      SELECT 'first_hand_back', o.club_id || ':' || o.user_id || ':' || o.due_day, o.club_id, o.user_id, o.amount, o.due_at FROM gone o
      UNION ALL
      SELECT 'first_unlock', u.club_id || ':' || u.user_id, u.club_id, u.user_id, u.amount, NULL FROM unlocked u
       WHERE public.fn_ca_is_promo_only_player(u.club_id, u.user_id)
      UNION ALL
      SELECT 'cap_near', n.user_id::text, n.club_id, n.user_id, n.amount, NULL FROM near n
    )
    SELECT s.* FROM said s
     WHERE NOT EXISTS (SELECT 1 FROM public.ca_promo_rule_notices n WHERE n.kind = s.kind AND n.subject = s.subject)
     ORDER BY s.due_at NULLS LAST, s.subject LIMIT v_limit
  LOOP
    v_claim := NULL;
    IF r.kind IN ('first_unlock', 'cap_near') THEN
      -- One promotional message a player a day, whoever sends it. Told already
      -- today: he is asked about again on a later run. A deadline on chips he
      -- already holds, and that they went back, are never held up by it.
      v_claim := public.fn_promo_message_claim(r.user_id, r.kind, r.subject, 'push', true, r.club_id);
      CONTINUE WHEN (v_claim ->> 'ok')::boolean IS NOT TRUE;
    END IF;
    v_id := gen_random_uuid();
    INSERT INTO public.ca_promo_rule_notices (kind, subject, user_id, notification_id)
    VALUES (r.kind, r.subject, r.user_id, v_id) ON CONFLICT DO NOTHING;
    CONTINUE WHEN NOT FOUND;
    v_link := '/hub/club-arena/wallet?club=' || r.club_id;
    v_body := regexp_replace(to_char(r.amount, 'FM999999999990.00'), '\.00$', '');
    CASE r.kind
      WHEN 'first_hand_2d' THEN
        v_title := 'Your Free Chips Go Back Soon';
        v_body := v_body || ' Free Chips Go Back On ' || to_char(r.due_at AT TIME ZONE 'America/Chicago', 'FMMonth FMDD')
          || ' Unless You Play One Hand Or Event First.';
        v_link := '/hub/club-arena/clubs/' || r.club_id;
      WHEN 'first_hand_back' THEN
        v_title := 'Your Free Chips Went Back';
        v_body := v_body || ' Free Chips Went Back Because They Were Not Played Within ' || v_days || ' Days.';
      WHEN 'first_unlock' THEN
        v_title := 'Want To Play Any Stakes?';
        v_body := 'You Paid The Fees On ' || v_body || ' Free Chips. Deposit ' || trim(to_char(v_min, 'FM999999'))
          || ' Chips Through Your Agent And Your Own Chips Can Play Anything.';
      ELSE
        v_title := 'You Are Close To Your Cashout Limit';
        v_body := 'You Can Cash Out ' || v_body || ' More Chips From Free Play. Once You Have Deposited '
          || trim(to_char(v_lift, 'FM999999')) || ' Chips, That Limit Ends.';
    END CASE;
    INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
    VALUES (v_id, r.user_id, 'promo_play_through', v_title, v_body, v_link, v_link,
      jsonb_build_object('club_id', r.club_id, 'milestone', r.kind, 'amount', r.amount, 'expires_at', r.due_at));
    IF v_claim IS NOT NULL THEN
      PERFORM public.fn_promo_message_finish((v_claim ->> 'id')::uuid, 'push', 'sent');
    END IF;
    v_sent := v_sent + 1;
  END LOOP;
  RETURN v_sent;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_send_play_notices(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_send_play_notices(integer) TO service_role;

-- Who the promo money reaches, and who of them deposits.
CREATE FUNCTION public.fn_ca_promo_who_deposits(p_scope_type text, p_scope_id uuid, p_days integer DEFAULT 30)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_since timestamptz := clock_timestamp() - make_interval(days => LEAST(GREATEST(COALESCE(p_days, 30), 1), 365));
  v_clubs uuid[];
  v_out jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_scope_id IS NULL OR p_scope_type IS NULL OR p_scope_type NOT IN ('club', 'union') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_scope');
  END IF;
  IF (p_scope_type = 'club' AND public.fn_ca_is_club_staff(p_scope_id, v_uid) IS NOT TRUE)
     OR (p_scope_type = 'union' AND public.fn_is_union_operator(p_scope_id, v_uid) IS NOT TRUE) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;
  SELECT array_agg(c.id) INTO v_clubs FROM public.clubs c
   WHERE CASE p_scope_type WHEN 'club' THEN c.id = p_scope_id
         ELSE c.union_id = p_scope_id OR EXISTS (SELECT 1 FROM public.union_clubs uc
                WHERE uc.union_id = p_scope_id AND uc.club_id = c.id) END;

  WITH wallet AS MATERIALIZED (
    SELECT g.club_id, g.user_id, min(g.granted_at) AS first_at,
           COALESCE(sum(g.amount) FILTER (WHERE g.granted_at >= v_since), 0) AS given,
           (array_agg(CASE
              WHEN g.source_ref LIKE 'freeroll%' THEN 'freeroll'
              WHEN g.source_ref LIKE 'leaderboard%' THEN 'leaderboard'
              WHEN g.source_kind = 'wheel_prize' THEN 'wheel_arcade'
              WHEN g.source_kind IN ('promo_ticket_prize', 'promo_ticket_redeem') THEN 'promo_ticket'
              WHEN g.source_kind = 'agent_promo' THEN 'agent_promo'
              ELSE 'club_union_promo' END ORDER BY g.granted_at, g.id))[1] AS bucket
      FROM public.ca_promo_play_through_grants g
      JOIN public.profiles p ON p.id = g.user_id AND NOT COALESCE(p.is_horse, false)
     WHERE g.club_id = ANY (v_clubs)
     GROUP BY g.club_id, g.user_id
  ), active AS MATERIALIZED (
    SELECT * FROM wallet WHERE given > 0
  ), bought AS MATERIALIZED (
    -- The depositor rule is costly, so it runs only for wallets someone ever sold chips to.
    SELECT a.club_id, a.user_id FROM active a
     WHERE EXISTS (SELECT 1 FROM public.chip_ledger l
                    WHERE l.club_id = a.club_id AND l.to_entity_id = a.user_id
                      AND l.to_type IN ('player_wallet', 'agent_wallet') AND l.amount > 0
                      AND l.category IN ('agent_send', 'club_bank_send', 'deposit', 'buyin_deposit'))
  ), depositor AS MATERIALIZED (
    SELECT b.* FROM bought b WHERE NOT public.fn_ca_is_promo_only_player(b.club_id, b.user_id)
  ), person AS MATERIALIZED (
    SELECT a.*, d.user_id IS NOT NULL AS deposits,
           COALESCE((SELECT sum(u.rake_cents) FROM public.ca_club_rake_daily_user u
                      WHERE u.club_id = a.club_id AND u.user_id = a.user_id
                        AND u.day >= (v_since AT TIME ZONE 'America/Chicago')::date), 0)::numeric / 100 AS fees,
           d.user_id IS NULL AND public.fn_ca_promo_last_play(a.club_id, a.user_id) IS NULL AS never_played
      FROM active a LEFT JOIN depositor d USING (club_id, user_id)
  ), shared AS (
    SELECT DISTINCT ON (x.users) x.* FROM (
      SELECT array_agg(DISTINCT b.user_id ORDER BY b.user_id) AS users, max(b.last_seen) AS last_seen
        FROM public.ca_browser_bindings b
       WHERE b.user_id IN (SELECT a.user_id FROM active a)
         -- The test accounts, the platform account and the admins are never listed.
         AND NOT EXISTS (SELECT 1 FROM public.anti_cheat_exemptions e WHERE e.player_id = b.user_id AND e.flag_type = 'multi_account')
         AND NOT COALESCE(public.fn_anti_cheat_is_staff(b.user_id), false)
       GROUP BY b.browser_token HAVING count(DISTINCT b.user_id) > 1) x
     ORDER BY x.users, x.last_seen DESC
  )
  SELECT jsonb_build_object(
    'depositors', (SELECT jsonb_build_object('players', count(DISTINCT user_id), 'given', round(COALESCE(sum(given), 0), 2),
                     'fees', round(COALESCE(sum(fees), 0), 2)) FROM person WHERE deposits),
    'free_players', (SELECT jsonb_build_object('players', count(DISTINCT user_id), 'given', round(COALESCE(sum(given), 0), 2),
                     'fees', round(COALESCE(sum(fees), 0), 2), 'never_played', count(DISTINCT user_id) FILTER (WHERE never_played))
                     FROM person WHERE NOT deposits),
    'first_promos', (SELECT COALESCE(jsonb_agg(jsonb_build_object('bucket', f.bucket, 'players', f.players, 'depositors', f.depositors)
                     ORDER BY f.depositors DESC, f.players DESC, f.bucket), '[]'::jsonb)
                     FROM (SELECT bucket, count(DISTINCT user_id) AS players, count(DISTINCT user_id) FILTER (WHERE deposits) AS depositors
                             FROM person WHERE first_at >= v_since GROUP BY bucket) f),
    'shared_browsers', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                       'given', (SELECT round(sum(a.given), 2) FROM active a WHERE a.user_id = ANY (s.users)),
                       'players', (SELECT jsonb_agg(jsonb_build_object('user_id', u.id, 'name', public.fn_notify_display_name(u.id),
                                     'club_id', (SELECT a.club_id FROM active a WHERE a.user_id = u.id ORDER BY a.given DESC LIMIT 1)) ORDER BY u.id)
                                     FROM unnest(s.users) AS u(id))) ORDER BY s.last_seen DESC), '[]'::jsonb)
                     FROM (SELECT * FROM shared ORDER BY last_seen DESC LIMIT 50) s))
    INTO v_out;
  RETURN jsonb_build_object('ok', true, 'contract', 'promo_who_deposits.v1', 'scope_type', p_scope_type, 'scope_id', p_scope_id) || v_out;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_who_deposits(text, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_who_deposits(text, uuid, integer) TO authenticated, service_role;

-- A refusal here is what a player reads as "Terms have changed. Refresh Club
-- Arena", and what PlayersLockedOutByTerms counts. Every older revision stays.
CREATE OR REPLACE FUNCTION public.fn_ca_accept_terms_revision(p_user_id uuid, p_terms_revision text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_accepted CONSTANT text[] := ARRAY['2026-12-23-18f2aacce0a36ac0', '2026-12-24-8dec828dc0465029', '2026-12-25-b78e4875a8dde5a0', '2026-12-26-c88157f0fe748ea6', '2026-12-27-933ec00bf051248d'];
  accepted_at timestamptz;
  revision text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'terms_acceptance_service_role_required' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR p_terms_revision IS NULL OR array_position(c_accepted, p_terms_revision) IS NULL THEN
    RAISE EXCEPTION 'current_terms_revision_required' USING ERRCODE = '22023';
  END IF;
  SELECT p.club_arena_tos_accepted_at, p.club_arena_tos_revision
    INTO accepted_at, revision
    FROM public.profiles p
   WHERE p.id = p_user_id
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'terms_acceptance_profile_missing' USING ERRCODE = 'P0002';
  END IF;
  IF array_position(c_accepted, revision) > array_position(c_accepted, p_terms_revision) THEN
    RAISE EXCEPTION 'current_terms_revision_required' USING ERRCODE = '22023';
  END IF;
  IF revision IS DISTINCT FROM p_terms_revision OR accepted_at IS NULL OR NOT isfinite(accepted_at) THEN
    UPDATE public.profiles
       SET club_arena_tos_accepted_at = clock_timestamp(),
           club_arena_tos_revision = p_terms_revision
     WHERE id = p_user_id
     RETURNING club_arena_tos_accepted_at, club_arena_tos_revision INTO accepted_at, revision;
  END IF;
  RETURN jsonb_build_object('termsRevision', revision, 'acceptedAt', accepted_at);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_accept_terms_revision(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_accept_terms_revision(uuid, text) TO service_role;

-- The rules that change, edited from their exact live bodies. Owner, security,
-- settings and grants stay.
DO $migration$
DECLARE
  v_edit record; v_fn regprocedure; v_def text; v_before jsonb; v_after jsonb;
BEGIN
  FOR v_edit IN SELECT * FROM (VALUES
    (1, 'public.fn_ca_promo_expire_principal(integer)', '4629a4a9779abdf1d78742074ae650c8', 2,
     'AND (g.expires_at <= clock_timestamp()',
     $n$AND ((g.remaining = g.amount AND g.source_kind IN ('union_promo', 'club_promo', 'agent_promo')
             -- UNPLAYED_20261225: sent, and not one hand or event played since.
             AND public.fn_ca_promo_unplayed_due_at(g.id) <= clock_timestamp())
           OR g.expires_at <= clock_timestamp()$n$),
    (2, 'public.fn_ca_promo_expire_principal(integer)', NULL, 1,
     $o$CASE WHEN r.expired THEN 'expiry:' ELSE 'crumb:' END$o$,
     $n$CASE WHEN r.expired THEN 'expiry:' WHEN r.remaining > 1 THEN 'unplayed:' ELSE 'crumb:' END$n$),
    (3, 'public.fn_ca_promo_expire_inactive_profits(integer)', '90e1b0f37ecdf424892379d98a15bae1', 1,
     $o$       AND NOT EXISTS (
         SELECT 1 FROM public.chip_ledger l
          WHERE l.club_id = c.club_id AND l.from_entity_id = c.user_id
            AND l.from_type = 'player_wallet' AND l.created_at >= v_cut)
       AND NOT EXISTS (
         SELECT 1 FROM public.chip_ledger l
          WHERE l.club_id = c.club_id AND l.to_entity_id = c.user_id
            AND l.to_type = 'player_wallet' AND l.created_at >= v_cut)
$o$, $n$       -- Only play counts, never sitting down and standing up.
       AND COALESCE(public.fn_ca_promo_last_play(c.club_id, c.user_id), '-infinity') < v_cut
$n$),
    (4, 'public.fn_ca_promo_send_rule_notices(integer)', '185b2b82ee69c4af2946022e8cbbf10e', 1,
     'GREATEST(v_from, h.granted_at, spent.at, received.at,', 'GREATEST(v_from, h.granted_at, public.fn_ca_promo_last_play(h.club_id, h.user_id),'),
    (5, 'public.fn_ca_promo_send_rule_notices(integer)', NULL, 1,
     $o$          FROM held h
          LEFT JOIN LATERAL (
            SELECT l.created_at AS at FROM public.chip_ledger l
             WHERE l.club_id = h.club_id AND l.from_entity_id = h.user_id AND l.from_type = 'player_wallet'
             ORDER BY l.created_at DESC LIMIT 1) spent ON true
          LEFT JOIN LATERAL (
            SELECT l.created_at AS at FROM public.chip_ledger l
             WHERE l.club_id = h.club_id AND l.to_entity_id = h.user_id AND l.to_type = 'player_wallet'
             ORDER BY l.created_at DESC LIMIT 1) received ON true
$o$, $n$          FROM held h
$n$),
    (6, 'public.fn_ca_promo_send_rule_notices(integer)', NULL, 1,
     $o$  -- 4. The weekly promo report, Mondays from 9 AM.
$o$, $n$  -- First hand, chips gone back, first unlock and the limit.
  PERFORM public.fn_ca_promo_send_play_notices(v_limit);

  -- 4. The weekly promo report, Mondays from 9 AM.
$n$)
  ) e(step, fn, preimage, times, old_text, new_text) ORDER BY step LOOP
    v_fn := v_edit.fn::regprocedure;
    v_def := pg_get_functiondef(v_fn);
    SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
      INTO v_before FROM pg_proc p WHERE p.oid = v_fn;
    IF v_edit.preimage IS NOT NULL AND (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_fn) <> v_edit.preimage THEN
      RAISE EXCEPTION 'promo_play_preimage_refused: %', v_edit.fn;
    END IF;
    IF (length(v_def) - length(replace(v_def, v_edit.old_text, ''))) / length(v_edit.old_text) <> v_edit.times THEN
      RAISE EXCEPTION 'promo_play_anchor_refused: % step %', v_edit.fn, v_edit.step;
    END IF;
    EXECUTE replace(v_def, v_edit.old_text, v_edit.new_text);
    SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
      INTO v_after FROM pg_proc p WHERE p.oid = v_fn;
    IF v_after IS DISTINCT FROM v_before THEN
      RAISE EXCEPTION 'promo_play_identity_changed: %', v_edit.fn;
    END IF;
  END LOOP;
END
$migration$;

-- @probe-for: public.fn_ca_promo_last_play
-- @probe-for: public.fn_ca_promo_unplayed_due_at
-- @probe-for: public.fn_ca_promo_send_play_notices
-- @probe-for: public.fn_ca_promo_send_rule_notices
-- @probe-for: public.fn_ca_promo_who_deposits
-- @probe-exempt: public.fn_ca_promo_expire_principal running it returns real players' chips; tests/promo-chips-nobody-plays-go-back.law.test.ts plays it on PostgreSQL
-- @probe-exempt: public.fn_ca_promo_expire_inactive_profits running it returns real players' winnings; the same law plays it on PostgreSQL
-- @probe-exempt: public.fn_ca_accept_terms_revision it answers only to service_role and writes a player's acceptance; tests/legal-dates-move-with-the-words.law.test.tsx pins the revision
DO $probe$
BEGIN
  IF public.fn_ca_promo_last_play(gen_random_uuid(), gen_random_uuid()) IS NOT NULL
     OR public.fn_ca_promo_unplayed_due_at(gen_random_uuid()) IS NOT NULL THEN
    RAISE EXCEPTION 'probe_a_stranger_played';
  END IF;
  -- As it will run after December 28, not only as it returns today.
  UPDATE public.ca_promo_only_policy SET promo_unplayed_counts_from = now() - interval '1 day' WHERE id;
  PERFORM public.fn_ca_promo_send_play_notices(1);
  PERFORM public.fn_ca_promo_send_rule_notices(1);
  PERFORM public.fn_ca_promo_who_deposits('club', gen_random_uuid(), 7);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
