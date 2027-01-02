-- 20270101212713_a_borrowed_horse_is_not_a_player_who_joined.sql
--
-- A BORROWED HORSE IS NOT A PLAYER WHO JOINED (2027-01-01).
--
-- Since 20270101202711 an owner alone in a club outside every union can turn on
-- Horses. Each is lent by the club's own bank for one visit and is a member while
-- it is there. Four reads took that membership for something else:
--
--   fn_ca_new_club_progress      counted it as the first player who joined, and its
--                                hands as the club's first game and second week, so a
--                                club nobody has come to looked like one that works.
--   fn_club_first_steps          ticked Invite Players for an owner who invited nobody.
--                                Start The First Game is unchanged: an owner who plays
--                                his first game with Horses has started a game.
--   fn_club_union_join_blockers  said nothing about the chips they hold, so the list an
--                                owner reads before joining a union could be empty while
--                                the door refused him. It now names them, counts them in
--                                the total, and is not empty while one is out.
--   empty_clubs_due              never sent an owner his one invite notice once he had
--                                turned Horses on. He is now due it like anybody else
--                                whose club nobody has joined. The notice asks the closing
--                                rule for its day, and that rule, unchanged, spares a club
--                                that has been played, so it names none.
--
-- HOW IT KNOWS. Only the lending record, smarter_private.club_horse_visits. None of
-- this asks whether an account is a Horse, and a Horse that is a member in any other
-- way (every union club) counts exactly as before. For a club that has never borrowed
-- one, all four answers are the same as yesterday's, to the byte.
--
-- Read only. Nothing the poker engine reads or writes is altered.
--
-- @standalone-clubs: only a club outside a union can borrow a Horse, so only its answers change, and they become true.
-- @replaces-md5: public.fn_ca_new_club_progress(integer)=bdaacbc279722151c4f1f0974041dc2c
-- @replaces-md5: public.fn_club_first_steps(uuid)=284935ca6226f69c9b0f60882c52f838
-- @replaces-md5: public.fn_club_union_join_blockers(uuid)=d3b9d54d022324532d4ea856425cdc36
-- @replaces-md5: smarter_private.empty_clubs_due(timestamp with time zone)=571daa85b1845c3adf8290aceb92ded2
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_new_club_progress(integer)'::regprocedure)) = '335a7d395ed4ed3cf0546062e71898af'
-- @live-proof: md5(pg_get_functiondef('public.fn_club_first_steps(uuid)'::regprocedure)) = 'a48f86b95da896003dcca52857266eed'
-- @live-proof: md5(pg_get_functiondef('public.fn_club_union_join_blockers(uuid)'::regprocedure)) = 'bd081aa20964e11d39704bcc3d66eed5'
-- @live-proof: md5(pg_get_functiondef('smarter_private.empty_clubs_due(timestamp with time zone)'::regprocedure)) = 'a318a7ce25f3edae671db7534dadc028'
-- @live-proof: NOT has_function_privilege('authenticated', 'public.fn_club_union_join_blockers(uuid)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF to_regclass('smarter_private.club_horse_visits') IS NULL THEN
    RAISE EXCEPTION '20270101202711 is not installed yet';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_new_club_progress(integer)'::regprocedure)) IS DISTINCT FROM 'bdaacbc279722151c4f1f0974041dc2c' THEN
    RAISE EXCEPTION 'not the definition this was written against: public.fn_ca_new_club_progress(integer)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_club_first_steps(uuid)'::regprocedure)) IS DISTINCT FROM '284935ca6226f69c9b0f60882c52f838' THEN
    RAISE EXCEPTION 'not the definition this was written against: public.fn_club_first_steps(uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_club_union_join_blockers(uuid)'::regprocedure)) IS DISTINCT FROM 'd3b9d54d022324532d4ea856425cdc36' THEN
    RAISE EXCEPTION 'not the definition this was written against: public.fn_club_union_join_blockers(uuid)';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.empty_clubs_due(timestamp with time zone)'::regprocedure)) IS DISTINCT FROM '571daa85b1845c3adf8290aceb92ded2' THEN
    RAISE EXCEPTION 'not the definition this was written against: smarter_private.empty_clubs_due(timestamp with time zone)';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_ca_new_club_progress(p_weeks integer DEFAULT 12)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_weeks integer := LEAST(GREATEST(COALESCE(p_weeks, 12), 1), 52);
  v_from timestamptz;
  v_answer jsonb;
BEGIN
  IF NOT smarter_private.ca_caller_is_platform_owner() THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_owner');
  END IF;
  v_from := (date_trunc('week', now() AT TIME ZONE 'America/Chicago') - make_interval(weeks => v_weeks - 1))
            AT TIME ZONE 'America/Chicago';
  WITH fresh AS MATERIALIZED (
    SELECT c.id, c.name, c.owner_id, c.union_id, c.created_at, c.lifecycle_status = 'active' AS open,
           date_trunc('week', c.created_at AT TIME ZONE 'America/Chicago')::date AS week,
           CASE WHEN c.union_id IS NULL THEN 'standalone' ELSE 'union' END AS kind
      FROM public.clubs c
     WHERE c.created_at >= v_from AND c.asset = 'chips'
       AND NOT COALESCE(c.is_union, false) AND NOT COALESCE(c.is_platform, false)
       AND NOT smarter_private.ca_is_test_club(c.id)
  ), reached AS (
    SELECT f.*, g.played, g.second_week,
           EXISTS (SELECT 1 FROM public.club_members m
                    WHERE m.club_id = f.id AND m.user_id <> f.owner_id
                      AND COALESCE(m.status, 'active') <> 'pending'
                      -- A Horse the club's bank lent itself did not join.
                      AND NOT EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v
                                       WHERE v.club_id = f.id AND v.horse_id = m.user_id)
                      AND NOT EXISTS (SELECT 1 FROM public.unions u
                                       WHERE u.id = f.union_id AND u.owner_id = m.user_id)) AS joined
      FROM fresh f
      CROSS JOIN LATERAL (
        SELECT COALESCE(bool_or(true), false) AS played,
               COALESCE(bool_or(d.played_on >= (f.created_at AT TIME ZONE 'UTC')::date + 7
                            AND d.played_on < (f.created_at AT TIME ZONE 'UTC')::date + 14), false) AS second_week
          FROM public.member_record_daily_facts d
         WHERE d.club_id = f.id AND d.user_id <> f.owner_id AND d.hands > 0
           AND NOT EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v
                                       WHERE v.club_id = f.id AND v.horse_id = d.user_id)) g
  ), placed AS (
    SELECT r.*,
           CASE WHEN r.second_week THEN 4 WHEN r.played THEN 3 WHEN r.joined THEN 2 ELSE 1 END AS step,
           NOT r.second_week AND r.open AND now() < r.created_at + interval '14 days' AS waiting
      FROM reached r
  )
  SELECT jsonb_build_object(
    'ok', true, 'read_at', now(), 'weeks_shown', v_weeks,
    'weeks', COALESCE((SELECT jsonb_agg(to_jsonb(w) ORDER BY w.week DESC, w.kind) FROM (
      SELECT p.week, p.kind, count(*) AS created,
             count(*) FILTER (WHERE p.step >= 2) AS joined,
             count(*) FILTER (WHERE p.step >= 3) AS played,
             count(*) FILTER (WHERE p.step >= 4) AS second_week,
             count(*) FILTER (WHERE p.waiting) AS second_week_waiting
        FROM placed p GROUP BY p.week, p.kind) w), '[]'::jsonb),
    'clubs', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.name, 'kind', p.kind, 'created_at', p.created_at,
        'open', p.open, 'step', p.step, 'waiting', p.waiting) ORDER BY p.created_at DESC)
      FROM placed p), '[]'::jsonb))
  INTO v_answer;
  RETURN v_answer;
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_club_first_steps(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_club public.clubs%ROWTYPE;
  v_sent boolean;
  v_invited boolean;
  v_played boolean;
BEGIN
  IF v_uid IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO v_club FROM public.clubs c
   WHERE c.id = p_club_id
     AND c.lifecycle_status = 'active'
     AND c.opening_checklist_started_at IS NOT NULL
     AND NOT COALESCE(c.is_union, false)
     AND NOT COALESCE(c.is_platform, false)
     AND (c.owner_id = v_uid OR EXISTS (
       SELECT 1 FROM public.club_members m
        WHERE m.club_id = c.id AND m.user_id = v_uid
          AND m.role = 'co_owner' AND m.status IN ('active', 'approved')));
  IF NOT FOUND THEN RETURN NULL; END IF;

  v_sent := EXISTS (
    SELECT 1 FROM public.chip_transactions t
     WHERE t.club_id = v_club.id
       AND t.transaction_type IN ('club_bank_send', 'agent_wallet_send', 'promo_wallet_send', 'club_promo_send')
       AND t.to_user_id <> v_club.owner_id
       AND t.to_user_id IS DISTINCT FROM t.from_user_id);

  v_invited := v_sent OR EXISTS (
    SELECT 1 FROM public.club_members m
     WHERE m.club_id = v_club.id
       AND m.user_id <> v_club.owner_id
       AND m.status IN ('active', 'approved')
       -- A Horse the club's bank lent itself was not invited by anybody.
       AND NOT EXISTS (
         SELECT 1 FROM smarter_private.club_horse_visits v
          WHERE v.club_id = v_club.id AND v.horse_id = m.user_id)
       AND NOT EXISTS (
         SELECT 1 FROM public.unions u
          WHERE u.owner_id = m.user_id
            AND (u.id = v_club.union_id
              OR u.id IN (SELECT uc.union_id FROM public.union_clubs uc WHERE uc.club_id = v_club.id))));

  v_played := EXISTS (
      SELECT 1 FROM public.player_stats p
       WHERE p.club_id = v_club.id AND p.hands_played > 0)
    OR EXISTS (
      SELECT 1 FROM public.rake_attributions r WHERE r.club_id = v_club.id)
    OR EXISTS (
      SELECT 1 FROM public.tournament_players p
        JOIN public.tournaments t ON t.id = p.tournament_id
       WHERE p.club_id = v_club.id
         AND t.started_at IS NOT NULL
         AND upper(t.status::text) IN ('RUNNING', 'BREAK', 'COMPLETING', 'COMPLETED'));

  RETURN jsonb_build_object(
    'clubId', v_club.id, 'invited', v_invited, 'chipsSent', v_sent, 'gamePlayed', v_played);
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_club_union_join_blockers(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_treasury    numeric := 0;
  v_club_promo  numeric := 0;
  v_people      numeric := 0;
  v_people_n    int     := 0;
  v_horses      numeric := 0;
  v_horses_n    int     := 0;
  v_agents      numeric := 0;
  v_agents_n    int     := 0;
  v_felt        numeric := 0;
  v_felt_n      int     := 0;
  v_bbj         numeric := 0;
  v_spins       numeric := 0;
  v_waiting     numeric := 0;
  v_waiting_n   int     := 0;
  v_tickets     numeric := 0;
  v_tickets_n   int     := 0;
  v_insurance   numeric := 0;
  v_other       numeric := 0;
  v_prizes      numeric := 0;
  v_hands       int     := 0;
  v_addons      numeric := 0;
  v_old_cover   numeric := 0;
  v_lent        numeric := 0;
  v_lent_n      int     := 0;
  v_total       numeric := 0;
  v_steps       text[]  := '{}';
BEGIN
  SELECT COALESCE(chip_treasury, 0), COALESCE(promo_balance, 0), COALESCE(insurance_balance, 0), COALESCE(chip_pool, 0)
    INTO v_treasury, v_club_promo, v_insurance, v_other
    FROM clubs WHERE id = p_club_id;
  v_other := COALESCE(v_other, 0) + COALESCE((SELECT SUM(w.chip_balance) FROM club_wallets w WHERE w.club_id = p_club_id), 0);
  v_old_cover := COALESCE((SELECT SUM(w.insurance_balance) FROM club_wallets w WHERE w.club_id = p_club_id), 0);
  v_insurance := COALESCE(v_insurance, 0) + v_old_cover;

  SELECT COALESCE(SUM(bal), 0), COUNT(*) FILTER (WHERE bal <> 0)
    INTO v_people, v_people_n
    FROM (
      SELECT COALESCE(cm.chip_balance,0) + COALESCE(cm.held_chips,0)
           + COALESCE(cm.locked_chips,0) + COALESCE(cm.promo_balance,0) AS bal
        FROM club_members cm
        LEFT JOIN profiles p ON p.id = cm.user_id
       WHERE cm.club_id = p_club_id
         AND NOT COALESCE(cm.is_bot, false)
         AND NOT COALESCE(p.is_horse, false)
    ) s;

  -- Reported, never blocking. Dan 2026-08-26: "horses keep all there chips."
  SELECT COALESCE(SUM(bal), 0), COUNT(*) FILTER (WHERE bal <> 0)
    INTO v_horses, v_horses_n
    FROM (
      SELECT COALESCE(cm.chip_balance,0) + COALESCE(cm.held_chips,0)
           + COALESCE(cm.locked_chips,0) + COALESCE(cm.promo_balance,0) AS bal
        FROM club_members cm
        LEFT JOIN profiles p ON p.id = cm.user_id
       WHERE cm.club_id = p_club_id
         AND (COALESCE(cm.is_bot, false) OR COALESCE(p.is_horse, false))
    ) s;

  SELECT COALESCE(SUM(bal), 0), COUNT(*) FILTER (WHERE bal <> 0)
    INTO v_agents, v_agents_n
    FROM (
      SELECT COALESCE(a.business_balance,0) + COALESCE(a.player_balance,0)
           + COALESCE(a.promo_balance,0) AS bal
        FROM agents a WHERE a.club_id = p_club_id
    ) s;

  -- Chips on the felt still block: a hand in progress is a player's money.
  -- A horse's seat is excluded along with the rest of its bankroll.
  SELECT COALESCE(SUM(ts.stack), 0), COUNT(*)
    INTO v_felt, v_felt_n
    FROM table_seats ts
    JOIN tables t ON t.id = ts.table_id
    LEFT JOIN profiles p ON p.id = ts.user_id
   WHERE t.club_id = p_club_id
     AND ts.left_at IS NULL
     AND COALESCE(ts.stack, 0) <> 0
     AND NOT COALESCE(p.is_horse, false);

  SELECT COALESCE(SUM(COALESCE(main_balance,0) + COALESCE(backup_balance,0)
                    + COALESCE(promo_balance,0)), 0)
    INTO v_bbj
    FROM bbj_pools WHERE club_id = p_club_id AND union_id IS NULL;

  -- v_horses is deliberately absent from this sum.
  -- The join pays this pool into the club's main bank, so it is the club's money.
  SELECT COALESCE(SUM(s.balance), 0) INTO v_spins
    FROM spin_bonus_pools s WHERE s.club_id = p_club_id;

  -- A cashout nobody answered left the wallet, and goes back to it if it is refused.
  SELECT COALESCE(SUM(w.amount), 0), COUNT(*) INTO v_waiting, v_waiting_n
    FROM (
      SELECT e.amount, e.player_id FROM chip_escrow e
        JOIN cashout_requests r ON r.id = e.cashout_request_id
       WHERE r.club_id = p_club_id AND e.released_at IS NULL
      UNION ALL
      SELECT h.amount, h.user_id FROM chip_escrow_holds h
       WHERE h.club_id = p_club_id AND h.status = 'held'
    ) w
    LEFT JOIN profiles p ON p.id = w.player_id
   WHERE NOT COALESCE(p.is_horse, false);

  SELECT COALESCE(SUM(k.value), 0), COUNT(*) INTO v_tickets, v_tickets_n
    FROM tournament_tickets k
    LEFT JOIN profiles p ON p.id = k.holder_id
   WHERE k.club_id = p_club_id AND k.status = 'issued' AND NOT COALESCE(p.is_horse, false);

  -- Chips a player has paid in at a table, for the next hand. They left the wallet and are on no stack.
  SELECT COALESCE(SUM(a.amount), 0) INTO v_addons
    FROM table_pending_addons a JOIN tables t ON t.id = a.table_id
    LEFT JOIN profiles p ON p.id = a.user_id
   WHERE t.club_id = p_club_id AND a.resolved_at IS NULL AND NOT COALESCE(p.is_horse, false);

  -- Prize money an event of this club still owes, and prize money the club set aside for a leaderboard.
  SELECT COALESCE(SUM(COALESCE(e.prize_balance, 0) + COALESCE(e.bounty_balance, 0) + COALESCE(e.fee_balance, 0)), 0)
    INTO v_prizes
    FROM tournament_escrow e JOIN tournaments t ON t.id = e.tournament_id
   WHERE t.club_id = p_club_id;
  v_prizes := v_prizes + COALESCE((SELECT SUM(o.leaderboard_seed_remaining) FROM club_opening_setups o WHERE o.club_id = p_club_id), 0);

  -- A hand whose money has not all landed. What it still moves is not a balance yet, so it is a count.
  SELECT (SELECT COUNT(*) FROM cash_rake_pending o JOIN tables t ON t.id = o.table_id WHERE t.club_id = p_club_id)
       + (SELECT COUNT(*) FROM hand_bank_obligation_pending o JOIN tables t ON t.id = o.table_id WHERE t.club_id = p_club_id)
       + (SELECT COUNT(*) FROM hand_wallet_return_pending w WHERE w.club_id = p_club_id)
    INTO v_hands;

  -- Horses this club's bank has out (club_horse_visits): what they hold is the club's and comes back to its bank.
  -- One with a visit still open counts even when it has nothing left. A club that never borrowed one reads no row.
  SELECT COALESCE(SUM(h.held), 0), COUNT(*) INTO v_lent, v_lent_n
    FROM (
      SELECT bool_or(v.status = 'open') AS out_now,
             COALESCE((SELECT COALESCE(m.chip_balance, 0) + COALESCE(m.held_chips, 0) + COALESCE(m.locked_chips, 0) + COALESCE(m.promo_balance, 0)
                         FROM club_members m WHERE m.club_id = p_club_id AND m.user_id = v.horse_id), 0)
           + COALESCE((SELECT SUM(ts.stack) FROM table_seats ts JOIN tables t ON t.id = ts.table_id
                        WHERE t.club_id = p_club_id AND ts.user_id = v.horse_id AND ts.left_at IS NULL), 0)
           + COALESCE((SELECT SUM(a.amount) FROM table_pending_addons a JOIN tables t ON t.id = a.table_id
                        WHERE t.club_id = p_club_id AND a.user_id = v.horse_id AND a.resolved_at IS NULL), 0) AS held
        FROM smarter_private.club_horse_visits v
       WHERE v.club_id = p_club_id
       GROUP BY v.horse_id
    ) h
   WHERE h.out_now OR h.held > 0;

  v_total := v_treasury + v_club_promo + v_people + v_agents + v_felt + v_bbj
           + v_spins + v_waiting + v_tickets + v_insurance + v_other + v_prizes + v_addons + v_lent;

  -- What to do, in the order that works: players first, the club's own money last.
  IF v_lent_n > 0 THEN
    v_steps := v_steps || format('%sTurn Horses Off In Club Settings. They Finish Their Hand And Bring Them Back To The Club Bank.',
      CASE WHEN v_lent = 0 THEN 'Your Horses Are Still At The Tables. '
           ELSE to_char(v_lent, 'FM999,999,999,990.00') || ' Chips Are Out With Your Horses. ' END);
  END IF;
  IF v_felt <> 0 THEN
    v_steps := v_steps || format('%s Chips Are On Your Tables. Ask Every Player To Leave, Then Close The Tables.', to_char(v_felt, 'FM999,999,999,990.00'));
  END IF;
  IF v_addons <> 0 THEN
    v_steps := v_steps || format('%s Chips Are Add Ons Waiting For The Next Hand. They Go Back To The Player When The Table Closes.', to_char(v_addons, 'FM999,999,999,990.00'));
  END IF;
  IF v_hands > 0 THEN
    v_steps := v_steps || 'The Last Hand Is Still Being Settled. Try Again In A Minute.'::text;
  END IF;
  IF v_prizes <> 0 THEN
    v_steps := v_steps || format('%s Chips Are Prize Money Not Paid Yet. Finish Or Cancel The Events That Owe It.', to_char(v_prizes, 'FM999,999,999,990.00'));
  END IF;
  IF v_waiting <> 0 THEN
    v_steps := v_steps || format('%s Chips Are In Cash Outs Waiting For An Answer. Approve Or Decline Each One.', to_char(v_waiting, 'FM999,999,999,990.00'));
  END IF;
  IF v_tickets <> 0 THEN
    v_steps := v_steps || format('%s Chips Are In Unused Tournament Tickets. Redeem Or Cancel Each One.', to_char(v_tickets, 'FM999,999,999,990.00'));
  END IF;
  IF v_people <> 0 THEN
    v_steps := v_steps || format('%s Chips Are In Player Wallets, Yours Included. Claim Them Back To The Club Bank.', to_char(v_people, 'FM999,999,999,990.00'));
  END IF;
  IF v_agents <> 0 THEN
    v_steps := v_steps || format('%s Chips Are In Agent Wallets. Claim Them Back To The Club Bank.', to_char(v_agents, 'FM999,999,999,990.00'));
  END IF;
  IF v_spins <> 0 THEN
    v_steps := v_steps || format('%s Chips Are In The Spins Wallet. Turn Spins Off When No Spin Is Running.', to_char(v_spins, 'FM999,999,999,990.00'));
  END IF;
  IF v_treasury + v_club_promo + v_bbj + v_insurance + v_other <> 0 THEN
    v_steps := v_steps || format('%s Chips Are The Club''s Own: Bank %s, Promo %s, Jackpot %s, Insurance %s. Last, Empty The Club Bank In Club Settings.',
      to_char(v_treasury + v_club_promo + v_bbj + v_insurance + v_other, 'FM999,999,999,990.00'),
      to_char(v_treasury + v_other, 'FM999,999,999,990.00'), to_char(v_club_promo, 'FM999,999,999,990.00'),
      to_char(v_bbj, 'FM999,999,999,990.00'), to_char(v_insurance, 'FM999,999,999,990.00'));
  END IF;

  RETURN jsonb_build_object(
    'club_id',         p_club_id,
    'is_empty',        (v_total = 0 AND v_hands = 0 AND v_lent_n = 0),
    'total',           v_total,
    'club_treasury',   v_treasury,
    'club_promo',      v_club_promo,
    'member_wallets',  v_people,
    'member_count',    v_people_n,
    'horse_wallets',   v_horses,
    'horse_count',     v_horses_n,
    'horses_block',    false,
    'agent_wallets',   v_agents,
    'agent_count',     v_agents_n,
    'chips_on_felt',   v_felt,
    'open_seats',      v_felt_n,
    'bbj_pool',        v_bbj,
    'spins_pool',      v_spins,
    'cashouts_waiting', v_waiting,
    'cashout_count',   v_waiting_n,
    'open_tickets',    v_tickets,
    'ticket_count',    v_tickets_n,
    'insurance_bank',  v_insurance,
    'old_wallet_insurance', v_old_cover,
    'other_stores',    v_other,
    'prizes_owed',     v_prizes,
    'hands_settling',  v_hands,
    'addons_waiting',  v_addons,
    'rake_this_week',  smarter_private.club_rake_recorded(p_club_id, NULL, public.fn_union_week_start(now()), 'infinity'),
    'steps',           to_jsonb(v_steps)
  ) || CASE WHEN v_lent_n > 0 THEN jsonb_build_object('horses_out', v_lent, 'horses_out_count', v_lent_n) ELSE '{}'::jsonb END;
END;
$function$;

CREATE OR REPLACE FUNCTION smarter_private.empty_clubs_due(p_at timestamp with time zone)
 RETURNS TABLE(club_id uuid, owner_id uuid, club_name text, unnamed boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT c.id, c.owner_id, c.name, c.name ~ '^Poker Club [0-9a-f]{8}$'
    FROM public.clubs c
    JOIN public.profiles p ON p.id = c.owner_id
   WHERE c.created_at <= p_at - interval '1 day'
     AND c.created_at > p_at - smarter_private.abandoned_club_age()
     AND c.lifecycle_status = 'active'
     AND COALESCE(c.status, 'active') = 'active'
     AND c.asset = 'chips'
     AND NOT COALESCE(c.is_union, false)
     AND NOT COALESCE(c.is_platform, false)
     AND p.status IS DISTINCT FROM 'deleted'
     -- A Horse has no bell: nobody would read it.
     AND NOT COALESCE(p.is_horse, false)
     AND NOT EXISTS (SELECT 1 FROM smarter_private.empty_club_nudges n WHERE n.club_id = c.id)
     -- Anybody at all, waiting or gone again. The union's own owner is put in every
     -- club of his union by rule and did not join it.
     AND NOT EXISTS (
       SELECT 1 FROM public.club_members m
        WHERE m.club_id = c.id AND m.user_id <> c.owner_id
          -- A Horse the club's bank lent itself is nobody who joined.
          AND NOT EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v
                           WHERE v.club_id = c.id AND v.horse_id = m.user_id)
          AND NOT EXISTS (SELECT 1 FROM public.unions u
                           WHERE u.id = c.union_id AND u.owner_id = m.user_id))
     AND NOT EXISTS (
       SELECT 1 FROM public.notification_preferences np
        WHERE np.user_id = c.owner_id
          AND (COALESCE(np.mute_all, false)
               OR public.fn_notification_pref_off(
                    np.push_type_prefs -> public.fn_notification_type_pref_key('club_empty_nudge'), p_at)))
     AND NOT EXISTS (
       SELECT 1 FROM public.user_notification_preferences up
        WHERE up.user_id = c.owner_id AND up.club_updates IS FALSE)
     AND NOT smarter_private.ca_is_test_club(c.id);
$function$;

-- The rights all four hold already.
REVOKE ALL ON FUNCTION public.fn_ca_new_club_progress(integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_club_first_steps(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_club_union_join_blockers(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.empty_clubs_due(timestamptz) FROM PUBLIC, anon, authenticated;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_new_club_progress(integer)'::regprocedure)) IS DISTINCT FROM '335a7d395ed4ed3cf0546062e71898af' THEN
    RAISE EXCEPTION 'not installed as this file writes it: public.fn_ca_new_club_progress(integer)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_club_first_steps(uuid)'::regprocedure)) IS DISTINCT FROM 'a48f86b95da896003dcca52857266eed' THEN
    RAISE EXCEPTION 'not installed as this file writes it: public.fn_club_first_steps(uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_club_union_join_blockers(uuid)'::regprocedure)) IS DISTINCT FROM 'bd081aa20964e11d39704bcc3d66eed5' THEN
    RAISE EXCEPTION 'not installed as this file writes it: public.fn_club_union_join_blockers(uuid)';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.empty_clubs_due(timestamp with time zone)'::regprocedure)) IS DISTINCT FROM 'a318a7ce25f3edae671db7534dadc028' THEN
    RAISE EXCEPTION 'not installed as this file writes it: smarter_private.empty_clubs_due(timestamp with time zone)';
  END IF;
END $post$;

-- Reads only.
-- @probe-for: public.fn_ca_new_club_progress
-- @probe-for: public.fn_club_first_steps
-- @probe-for: public.fn_club_union_join_blockers
-- @probe-for: smarter_private.empty_clubs_due
DO $probe$
DECLARE
  v_club uuid;
  v_owner uuid;
  v_answer jsonb;
BEGIN
  v_answer := public.fn_ca_new_club_progress(12);
  IF v_answer ->> 'reason' IS DISTINCT FROM 'not_owner' THEN
    RAISE EXCEPTION 'the count answered somebody signed out';
  END IF;
  v_answer := public.fn_club_first_steps(gen_random_uuid());
  IF jsonb_typeof(v_answer) = 'object' THEN
    RAISE EXCEPTION 'the first steps answered somebody signed out';
  END IF;
  v_answer := public.fn_club_union_join_blockers(gen_random_uuid());
  IF v_answer ? 'horses_out' THEN
    RAISE EXCEPTION 'a club that does not exist has Horses out: %', v_answer;
  END IF;
  PERFORM d.club_id FROM smarter_private.empty_clubs_due(now()) d;
  IF EXISTS (SELECT 1 FROM smarter_private.empty_clubs_due(now() - interval '100 years')) THEN
    RAISE EXCEPTION 'a club was due before there were any';
  END IF;
  SELECT r.user_id INTO v_owner FROM public.ca_incident_recipients r
   WHERE r.scope = 'platform' AND r.active AND r.user_id IS NOT NULL LIMIT 1;
  IF v_owner IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
    IF (public.fn_ca_new_club_progress(12) ->> 'ok')::boolean IS NOT TRUE THEN
      RAISE EXCEPTION 'the platform owner was refused';
    END IF;
  END IF;
  SELECT c.id, c.owner_id INTO v_club, v_owner FROM public.clubs c
   WHERE c.lifecycle_status = 'active' AND c.opening_checklist_started_at IS NOT NULL
     AND c.union_id IS NULL AND NOT COALESCE(c.is_union, false) AND NOT COALESCE(c.is_platform, false)
   ORDER BY c.created_at DESC LIMIT 1;
  IF v_club IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
    IF public.fn_club_first_steps(v_club) ->> 'clubId' IS DISTINCT FROM v_club::text THEN
      RAISE EXCEPTION 'the newest club''s owner was not answered';
    END IF;
    v_answer := public.fn_club_union_join_blockers(v_club);
    IF (v_answer ? 'horses_out') IS DISTINCT FROM EXISTS (
         SELECT 1 FROM smarter_private.club_horse_visits v LEFT JOIN public.club_members m ON m.club_id = v.club_id AND m.user_id = v.horse_id
          WHERE v.club_id = v_club AND (v.status = 'open' OR m.chip_balance > 0 OR m.promo_balance > 0)) THEN
      RAISE EXCEPTION 'the list and the door disagree: %', v_answer;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
