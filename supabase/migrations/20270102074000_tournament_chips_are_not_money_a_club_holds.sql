-- 20270102074000_tournament_chips_are_not_money_a_club_holds.sql
--
-- TOURNAMENT CHIPS ARE NOT MONEY A CLUB HOLDS (2027-01-02).
--
-- A club joins a union holding no chips, and fn_club_union_join_blockers is the list of what it
-- still holds. Chips On Your Tables added up every seat of the club, tournament seats included. A
-- tournament stack counts the game: one player who bought in for 5 sits behind 10,000. So a club
-- with an event running was told it held thousands of chips it never had, that figure went into the
-- total the union's owner reads, and the step told its owner to close tables he cannot close.
-- The count of what a borrowed Horse holds read its tournament seat the same way.
--
-- WHY. The sum was written in August for cash tables and joined tables to seats by club alone.
--
-- NOW. Only a cash seat is chips on a table. An event somebody is in has its own line, 1 Tournament
-- Has Players In, and the club still waits for it: a free event with players used to be stopped only by
-- those stacks. It is the rule the join's own trigger and the closing of a club already use, so the
-- list and the door agree. An event nobody has entered is still not in the way: the join cancels it.
-- What an event owes in chips is its escrow, which was counted before and is unchanged.
--
-- Read only. Nothing the poker engine reads or writes is altered.
--
-- @standalone-clubs: only a club outside every union is asked this, and its list becomes true.
-- @replaces-md5: public.fn_club_union_join_blockers(uuid)=bd081aa20964e11d39704bcc3d66eed5
-- @live-proof: md5(pg_get_functiondef('public.fn_club_union_join_blockers(uuid)'::regprocedure)) = 'a7a7555d3e192e88246a7fffb114099a'
-- @live-proof: NOT has_function_privilege('authenticated', 'public.fn_club_union_join_blockers(uuid)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_club_union_join_blockers(uuid)'::regprocedure)) IS DISTINCT FROM 'bd081aa20964e11d39704bcc3d66eed5' THEN
    RAISE EXCEPTION 'not the definition this was written against: public.fn_club_union_join_blockers(uuid)';
  END IF;
END $pre$;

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
  v_events      int     := 0;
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
  -- At a tournament table a stack counts the game, not money. What an event owes is its escrow, below.
  -- A horse's seat is excluded along with the rest of its bankroll.
  SELECT COALESCE(SUM(ts.stack), 0), COUNT(*)
    INTO v_felt, v_felt_n
    FROM table_seats ts
    JOIN tables t ON t.id = ts.table_id
    LEFT JOIN profiles p ON p.id = ts.user_id
   WHERE t.club_id = p_club_id
     AND t.tournament_id IS NULL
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

  -- An event somebody is in, by the rule the join and the closing of a club already use. One nobody has entered does
  -- not wait for anybody: the join cancels it.
  SELECT COUNT(*) INTO v_events
    FROM tournaments t
   WHERE t.club_id = p_club_id
     -- Every state that is not over, named, so the index on state answers and no ended event is read.
     AND t.status IN ('ANNOUNCED', 'REGISTERING', 'LATE_REG', 'RUNNING', 'COMPLETING', 'BAGGED')
     AND (t.started_at IS NOT NULL OR t.status IN ('RUNNING', 'COMPLETING', 'BAGGED')
       OR EXISTS (SELECT 1 FROM tournament_players p WHERE p.tournament_id = t.id));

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
                        WHERE t.club_id = p_club_id AND t.tournament_id IS NULL AND ts.user_id = v.horse_id AND ts.left_at IS NULL), 0)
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
  IF v_events > 0 THEN
    v_steps := v_steps || format('%s Players In. Let %s Finish, Or Cancel %s.',
      CASE WHEN v_events = 1 THEN '1 Tournament Has' ELSE to_char(v_events, 'FM999,999') || ' Tournaments Have' END,
      CASE WHEN v_events = 1 THEN 'It' ELSE 'Them' END, CASE WHEN v_events = 1 THEN 'It' ELSE 'Them' END);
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
    'is_empty',        (v_total = 0 AND v_hands = 0 AND v_events = 0 AND v_lent_n = 0),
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
    'events_unfinished', v_events,
    'addons_waiting',  v_addons,
    'rake_this_week',  smarter_private.club_rake_recorded(p_club_id, NULL, public.fn_union_week_start(now()), 'infinity'),
    'steps',           to_jsonb(v_steps)
  ) || CASE WHEN v_lent_n > 0 THEN jsonb_build_object('horses_out', v_lent, 'horses_out_count', v_lent_n) ELSE '{}'::jsonb END;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_club_union_join_blockers(uuid) FROM PUBLIC, anon, authenticated;

-- @probe-for: public.fn_club_union_join_blockers
DO $probe$
DECLARE
  v_club uuid;
  b jsonb;
BEGIN
  b := public.fn_club_union_join_blockers(gen_random_uuid());
  IF NOT (b ->> 'is_empty')::boolean OR (b ->> 'events_unfinished')::int <> 0 THEN
    RAISE EXCEPTION 'a club that does not exist holds something: %', b;
  END IF;
  SELECT c.id INTO v_club FROM public.clubs c WHERE c.union_id IS NULL AND NOT COALESCE(c.is_union, false) ORDER BY c.created_at DESC LIMIT 1;
  IF v_club IS NOT NULL AND (public.fn_club_union_join_blockers(v_club) ->> 'chips_on_felt') IS NULL THEN
    RAISE EXCEPTION 'the list does not say what is on the tables';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
