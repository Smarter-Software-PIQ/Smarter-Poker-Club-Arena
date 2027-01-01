-- An owner can empty the club's own bank, so a club on its own can join a union.
--
-- WHY. A club must hold no chips to join a union, and every new club opens with 100,000 from the
-- Mint: most in its bank, a little in its jackpot and its Spins pool. The owner had no way to give
-- them up except by closing the club, so no fresh club could ever join one.
-- WHAT. fn_club_empties_its_bank(club, its name typed back, the total the page showed, a request id).
-- Owner only, for a club in no union, once nobody else holds or is owed anything there: the questions of
-- closing the club, everything a union join counts, rakeback and commission not paid yet, and any week
-- with rake whose close has not run. It refuses while the club's accounting is being closed.
-- It gives back exactly the total the owner read: if one chip came or went since, it refuses and says the
-- new total. The same request again is answered from its receipt and moves nothing.
-- The Spins pool, the jackpot and insurance come home to the main bank, and the bank goes back to the
-- Mint. Promo goes back from the promo wallet itself. fn_club_bank_emptying_state is what the page shows
-- first: each amount, and what is still in the way. The union refusal now names the page.
-- WHAT IT IS NOT. It pays nobody: the chips are gone for good, and Diamonds turned into chips do not
-- come back. It touches no player, agent or union.
-- ORDER. After 20270101082219 and 20270101082220, and refuses without them.
-- @standalone-clubs: this is a door only a club in no union has. It is how such a club enters one. A club in a union cannot use it, because its bank is funded by the union.
-- One line is added to ca_money_rpc_registry. No balance is written by this file.
-- @replaces-md5: public.fn_club_union_join_blockers(uuid)=70b3ab26af3a9617c39d3d25ad62b5a6
-- @live-proof: md5(pg_get_functiondef('public.fn_club_union_join_blockers(uuid)'::regprocedure)) = 'd3b9d54d022324532d4ea856425cdc36'
-- @live-proof: md5(pg_get_functiondef('smarter_private.club_bank_emptying_reason(uuid)'::regprocedure)) = '1eb71ce926578a105203c4c9ff5ff7f0'
-- @live-proof: NOT has_function_privilege('authenticated','smarter_private.club_bank_emptying_reason(uuid)','EXECUTE') AND NOT has_table_privilege('authenticated','smarter_private.club_bank_emptying_receipts','SELECT,INSERT,UPDATE,DELETE') AND (SELECT relrowsecurity FROM pg_class WHERE oid='smarter_private.club_bank_emptying_receipts'::regclass)
-- @live-proof: md5(pg_get_functiondef('public.fn_club_bank_emptying_state(uuid)'::regprocedure)) = 'dd4e01ced49213ee0c379d5925b30840'
-- @live-proof: md5(pg_get_functiondef('public.fn_club_empties_its_bank(uuid,text,numeric,uuid)'::regprocedure)) = '0f815cda2bd4745385853f68ad2c2f0d'
-- @live-proof: NOT has_function_privilege('anon','public.fn_club_bank_emptying_state(uuid)','EXECUTE') AND has_function_privilege('authenticated','public.fn_club_bank_emptying_state(uuid)','EXECUTE')
-- @live-proof: NOT has_function_privilege('anon','public.fn_club_empties_its_bank(uuid,text,numeric,uuid)','EXECUTE') AND has_function_privilege('authenticated','public.fn_club_empties_its_bank(uuid,text,numeric,uuid)','EXECUTE')
-- @live-proof: NOT has_function_privilege('anon','public.fn_club_union_join_blockers(uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_club_union_join_blockers(uuid)','EXECUTE') AND has_function_privilege('service_role','public.fn_club_union_join_blockers(uuid)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $order$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
                   AND p.proname = 'fn_spin_deactivate' AND p.prosrc ~ 'winnings_returned') THEN
    RAISE EXCEPTION 'INSTALL_20270101082219_AND_20270101082220_FIRST';
  END IF;
END
$order$;

DO $before$
BEGIN
  IF md5(pg_get_functiondef('public.fn_club_union_join_blockers(uuid)'::regprocedure))
     IS DISTINCT FROM '70b3ab26af3a9617c39d3d25ad62b5a6' THEN
    RAISE EXCEPTION 'CLUB_BANK_PREIMAGE_MISMATCH: public.fn_club_union_join_blockers(uuid)';
  END IF;
END
$before$;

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

  v_total := v_treasury + v_club_promo + v_people + v_agents + v_felt + v_bbj
           + v_spins + v_waiting + v_tickets + v_insurance + v_other + v_prizes + v_addons;

  -- What to do, in the order that works: players first, the club's own money last.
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
    'is_empty',        (v_total = 0 AND v_hands = 0),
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
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_club_union_join_blockers(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_club_union_join_blockers(uuid) TO service_role;

-- Why this bank cannot be emptied now, in the owner's words, or nothing. The page and the door both ask it.
CREATE OR REPLACE FUNCTION smarter_private.club_bank_emptying_reason(p_club_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_reason text;
  b jsonb;
  v_others numeric;
  v_rakeback numeric;
  v_commission numeric;
BEGIN
  IF public.fn_club_settlement_frozen(p_club_id) THEN
    RETURN 'This Week''s Accounting Is Being Closed. Try Again When It Is Done.';
  END IF;
  -- Nobody else may hold or be owed anything here: the same questions as closing the club.
  v_reason := smarter_private.played_club_close_reason(p_club_id);
  IF v_reason IS NOT NULL THEN
    RETURN v_reason;
  END IF;
  -- And everything a union join counts that is not the club's own.
  b := public.fn_club_union_join_blockers(p_club_id);
  v_others := (b->>'total')::numeric - (b->>'club_treasury')::numeric - (b->>'club_promo')::numeric
            - (b->>'bbj_pool')::numeric - (b->>'spins_pool')::numeric - (b->>'insurance_bank')::numeric
            + (b->>'old_wallet_insurance')::numeric;
  IF (b->>'hands_settling')::int > 0 OR v_others <> (b->>'other_stores')::numeric + (b->>'old_wallet_insurance')::numeric THEN
    RETURN b->'steps'->>0;
  END IF;
  IF v_others <> 0 THEN
    RETURN format('%s Chips Are In An Old Club Wallet That This Page Cannot Empty. Ask Support To Move Them First.',
                  to_char(v_others, 'FM999,999,999,990.00'));
  END IF;
  -- What the club owes and has not paid. It is paid from this bank, so an empty bank could never pay it.
  SELECT COALESCE(sum(r.rakeback_amount), 0) INTO v_rakeback
    FROM public.rakeback_periods r
   WHERE r.club_id = p_club_id AND COALESCE(r.status, 'pending') NOT IN ('paid', 'closed') AND r.rakeback_amount > 0;
  SELECT COALESCE(sum(a.amount), 0) INTO v_commission
    FROM public.agent_commissions_unsettled a WHERE a.club_id = p_club_id;
  IF v_rakeback > 0 OR v_commission > 0 THEN
    RETURN format('You Still Owe %s. They Are Paid After The Week Closes On Monday. Empty The Bank After That.',
      concat_ws(' And ',
        CASE WHEN v_rakeback > 0 THEN to_char(v_rakeback, 'FM999,999,999,990.00') || ' Chips In Rakeback To Your Players' END,
        CASE WHEN v_commission > 0 THEN to_char(v_commission, 'FM999,999,999,990.00') || ' Chips In Commission To Your Agents' END));
  END IF;
  -- A week with rake in it is not over until its own close has run, whatever it turns out to owe.
  IF EXISTS (
    SELECT 1 FROM (
      SELECT s.earned_at AS at FROM public.accounting_cash_rake_sources s
       WHERE s.club_id = p_club_id AND s.coordinator_union_id IS NULL
      UNION ALL
      SELECT r.recognized_at FROM public.accounting_tournament_fee_sources s
        JOIN public.accounting_tournament_recognized_sources r ON r.source_id = s.id AND r.disposition = 'earned'
       WHERE s.club_id = p_club_id AND s.coordinator_union_id IS NULL
    ) rake
     WHERE public.fn_ca_launch_accounting_accepts(p_club_id, rake.at)
       AND NOT EXISTS (SELECT 1 FROM public.accounting_routed_settlement_runs w
                        WHERE w.standalone_club_id = p_club_id AND w.completed_at IS NOT NULL
                          AND rake.at >= w.period_start AND rake.at < w.period_end)) THEN
    RETURN 'This Club Took Rake In A Week That Is Not Paid Out Yet. It Closes On Monday. Empty The Bank After That.';
  END IF;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.club_bank_emptying_reason(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_club_bank_emptying_state(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c public.clubs%ROWTYPE;
  b jsonb;
BEGIN
  SELECT * INTO c FROM public.clubs WHERE id = p_club_id;
  IF NOT FOUND OR auth.uid() IS NULL OR c.owner_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Only The Club Owner Can See This' USING ERRCODE = '42501';
  END IF;
  IF c.union_id IS NOT NULL OR COALESCE(c.is_union, false)
     OR EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id = c.id) THEN
    RETURN jsonb_build_object('applies', false);
  END IF;
  b := public.fn_club_union_join_blockers(c.id);
  RETURN jsonb_build_object(
    'applies', true,
    'reason', smarter_private.club_bank_emptying_reason(c.id),
    'club_name', c.name,
    'bank', b->'club_treasury', 'spins', b->'spins_pool', 'jackpot', b->'bbj_pool',
    'promo', b->'club_promo',
    'insurance', (b->>'insurance_bank')::numeric - (b->>'old_wallet_insurance')::numeric,
    'total', (b->>'club_treasury')::numeric + (b->>'spins_pool')::numeric + (b->>'bbj_pool')::numeric
           + (b->>'club_promo')::numeric + (b->>'insurance_bank')::numeric - (b->>'old_wallet_insurance')::numeric);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_club_bank_emptying_state(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_bank_emptying_state(uuid) TO authenticated, service_role;

-- What each request did. Asked again, it is answered from here and moves nothing.
CREATE TABLE smarter_private.club_bank_emptying_receipts (
  actor_id uuid NOT NULL,
  request_id uuid NOT NULL,
  club_id uuid NOT NULL,
  total numeric NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (actor_id, request_id)
);
ALTER TABLE smarter_private.club_bank_emptying_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.club_bank_emptying_receipts FROM PUBLIC, anon, authenticated, service_role;

-- Registered before it exists: production refuses a money function nobody has named.
INSERT INTO public.ca_money_rpc_registry (proname, status, notes)
VALUES ('fn_club_empties_its_bank', 'approved',
        'Owner only, by name. Retires the own chips of a club outside every union (bank, promo, insurance, jackpot, Spins) after everybody else in it holds nothing. The club stays open.')
ON CONFLICT (proname) DO NOTHING;

CREATE OR REPLACE FUNCTION public.fn_club_empties_its_bank(p_club_id uuid, p_confirm_name text, p_total numeric, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_me uuid := auth.uid();
  c public.clubs%ROWTYPE;
  v_reason text;
  v_op text;
  v_spin jsonb;
  v_pool public.bbj_pools%ROWTYPE;
  v_jackpot numeric := 0;
  v_receipt smarter_private.club_bank_emptying_receipts%ROWTYPE;
  v_total numeric;
  v_retired numeric := 0;
  v_part text;
  v_amount numeric;
  v_after numeric;
  v_supply numeric;
  v_leg uuid;
  v_saved jsonb;
  b jsonb;
  v_answer jsonb;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_me IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication Required');
  END IF;
  PERFORM public.fn_ca_require_second_factor();
  IF p_club_id IS NULL OR NULLIF(btrim(COALESCE(p_confirm_name, '')), '') IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Confirm The Club Name');
  END IF;
  IF p_total IS NULL OR p_request_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Open Club Settings Again And Read The Total First');
  END IF;

  -- The same request again is the same answer, and a second press waits here for the first.
  PERFORM pg_advisory_xact_lock(hashtextextended('club-bank-emptying:' || v_me::text || ':' || p_request_id::text, 0));
  SELECT * INTO v_receipt FROM smarter_private.club_bank_emptying_receipts
   WHERE actor_id = v_me AND request_id = p_request_id;
  IF FOUND THEN
    IF v_receipt.club_id IS DISTINCT FROM p_club_id OR v_receipt.total IS DISTINCT FROM p_total THEN
      RETURN jsonb_build_object('success', false, 'error', 'This Request Was Already Used. Open Club Settings Again');
    END IF;
    RETURN v_receipt.response || jsonb_build_object('replayed', true);
  END IF;
  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('success', false, 'error', 'The Platform Is On A Short Break. Try Again In A Few Minutes.');
  END IF;

  -- The order every club-wide money door takes: lane, cashier, club.
  PERFORM public.fn_ca_lock_settlement_lane_for_club(p_club_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || p_club_id::text, 0));
  -- @lifecycle-exclusive-lock: nobody may be paid into or out of this club while its own money leaves.
  SELECT * INTO c FROM public.clubs WHERE id = p_club_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Club Not Found');
  END IF;
  IF c.owner_id IS DISTINCT FROM v_me THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only The Club Owner Can Empty The Club Bank');
  END IF;
  IF btrim(p_confirm_name) IS DISTINCT FROM btrim(c.name) THEN
    RETURN jsonb_build_object('success', false, 'error', 'The Club Name Confirmation Does Not Match');
  END IF;
  IF c.union_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id = c.id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'This Club Is In A Union. Its Bank Belongs To The Union''s Games.');
  END IF;
  v_reason := smarter_private.club_bank_emptying_reason(c.id);
  IF v_reason IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', v_reason);
  END IF;

  -- ONLY WHAT THE OWNER SAW. The club, its pools and its lane are held, so this total cannot move now.
  PERFORM 1 FROM public.spin_bonus_pools WHERE club_id = c.id FOR UPDATE;
  PERFORM 1 FROM public.bbj_pools WHERE club_id = c.id AND union_id IS NULL FOR UPDATE;
  v_total := (public.fn_club_union_join_blockers(c.id)->>'total')::numeric;
  IF v_total IS DISTINCT FROM p_total THEN
    RETURN jsonb_build_object('success', false, 'total_changed', true, 'total', v_total,
      'error', format('The Total Is Now %s Chips, Not %s. Nothing Was Given Back. Read It Again Before You Confirm.',
                      to_char(v_total, 'FM999,999,999,990.00'), to_char(p_total, 'FM999,999,999,990.00')));
  END IF;
  IF v_total = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'This Club Bank Is Already Empty');
  END IF;

  v_op := 'club-bank-emptied:' || p_request_id;

  -- 1. The Spins pool comes home.
  IF EXISTS (SELECT 1 FROM public.spin_bonus_pools s WHERE s.club_id = c.id) THEN
    v_spin := public.fn_spin_deactivate(c.id, v_me);
    IF (v_spin->>'balance')::numeric <> 0 THEN
      RAISE EXCEPTION 'A Spin Is Still Running. Try Again When It Ends.' USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- 2. So does the jackpot, unless somebody has won a share that waits for them.
  SELECT * INTO v_pool FROM public.bbj_pools WHERE club_id = c.id AND union_id IS NULL FOR UPDATE;
  IF v_pool.id IS NOT NULL THEN
    IF public.fn_bbj_parked_reserve(v_pool.id, 'main') + public.fn_bbj_parked_reserve(v_pool.id, 'backup') > 0 THEN
      RAISE EXCEPTION 'A Player Has Won A Jackpot Share That Is Not Paid Yet. Pay It First.' USING ERRCODE = 'check_violation';
    END IF;
    v_jackpot := COALESCE(v_pool.main_balance, 0) + COALESCE(v_pool.backup_balance, 0) + COALESCE(v_pool.promo_balance, 0);
    IF v_jackpot > 0 THEN
      v_saved := public.fn_ca_ledger_declaration_save(ARRAY['bbj_pools']);
      PERFORM public.fn_ca_declare_ledger('treasury_transfer', 'bbj_pool', v_pool.id, NULL, NULL, ARRAY['bbj_pools']);
      PERFORM set_config('app.ledger_counterparty_label', 'bbj_pools.main_balance', true);
      v_after := public.fn_spin_move_owner_wallet(c.id, 'club', 'chip_treasury', v_jackpot);
      IF v_after IS NULL THEN
        RAISE EXCEPTION 'CLUB_BANK_EMPTIED: the jackpot did not return to the bank' USING ERRCODE = '55000';
      END IF;
      INSERT INTO public.chip_transactions (id, club_id, amount, transaction_type, notes, balance_after, metadata)
      VALUES (gen_random_uuid(), c.id, v_jackpot, 'bbj_promo_sweep',
              'Jackpot returned to the club bank before its owner emptied it', v_after,
              jsonb_build_object('reason', 'club_bank_emptied', 'operation_id', v_op, 'pool_id', v_pool.id));
      UPDATE public.bbj_pools SET main_balance = 0, backup_balance = 0, promo_balance = 0, updated_at = now()
       WHERE id = v_pool.id;
      PERFORM public.fn_ca_ledger_declaration_restore(v_saved);
    END IF;
  END IF;

  -- 3. Insurance joins the main bank.
  SELECT COALESCE(insurance_balance, 0) INTO v_amount FROM public.clubs WHERE id = c.id;
  IF v_amount > 0 THEN
    v_saved := public.fn_ca_ledger_declaration_save(ARRAY['clubs']);
    PERFORM public.fn_ca_declare_ledger('treasury_transfer', 'club_treasury', c.id);
    UPDATE public.clubs SET insurance_balance = 0 WHERE id = c.id;
    PERFORM set_config('app.ledger_autoskip_clubs', '1', true);
    UPDATE public.clubs SET chip_treasury = COALESCE(chip_treasury, 0) + v_amount WHERE id = c.id;
    PERFORM public.fn_ca_ledger_declaration_restore(v_saved);
  END IF;

  -- 4. Promo, then the bank, go back to the Mint from where they are, as fn_ca_burn retires chips: one
  --    leg and one line in the register each. Promo never passes through the bank: the journal refuses it
  --    (Promo Chips Must Return To A Promo Wallet).
  PERFORM pg_advisory_xact_lock(hashtext('ca_mint_ledger:chips'));
  FOREACH v_part IN ARRAY ARRAY['promo', 'bank'] LOOP
    SELECT COALESCE(CASE v_part WHEN 'promo' THEN promo_balance ELSE chip_treasury END, 0)
      INTO v_amount FROM public.clubs WHERE id = c.id;
    CONTINUE WHEN v_amount <= 0;
    v_saved := public.fn_ca_ledger_declaration_save(ARRAY[]::text[]);
    PERFORM public.fn_ca_declare_ledger('burn', 'chip_retirement', NULL, NULL, 'burn:' || v_op || ':' || v_part, NULL);
    IF v_part = 'promo' THEN
      UPDATE public.clubs SET promo_balance = 0, updated_at = now() WHERE id = c.id;
    ELSE
      UPDATE public.clubs SET chip_treasury = chip_treasury - v_amount, updated_at = now() WHERE id = c.id;
    END IF;
    PERFORM public.fn_ca_ledger_declaration_restore(v_saved);
    PERFORM set_config('app.ledger_idempotency_key', '', true);
    SELECT id INTO v_leg FROM public.chip_ledger WHERE idempotency_key = 'burn:' || v_op || ':' || v_part;
    IF v_leg IS NULL THEN
      RAISE EXCEPTION 'CLUB_BANK_EMPTIED: the % moved and its journal leg was not written', v_part USING ERRCODE = '55000';
    END IF;
    INSERT INTO public.chip_transactions (club_id, from_user_id, to_user_id, amount, transaction_type, notes, balance_after)
    VALUES (c.id, v_me, NULL, v_amount, 'treasury_burn',
            format('The Mint (retired): the owner emptied the club %s', CASE v_part WHEN 'promo' THEN 'promo wallet' ELSE 'bank' END), 0);
    SELECT COALESCE(SUM(CASE WHEN action = 'mint' THEN amount ELSE -amount END), 0) - v_amount
      INTO v_supply FROM public.ca_mint_ledger WHERE asset = 'chips';
    INSERT INTO public.ca_mint_ledger
      (op_id, action, asset, holder_type, holder_id, holder_label, amount,
       balance_before, balance_after, supply_after, reason, performed_by, performed_by_label, chip_ledger_id)
    VALUES
      (v_op || ':' || v_part, 'burn', 'chips', 'club', c.id, c.name, v_amount, v_amount, 0, v_supply,
       'The club owner emptied the club bank before joining a union', v_me,
       (SELECT COALESCE(NULLIF(btrim(p.username), ''), p.full_name, p.id::text) FROM public.profiles p WHERE p.id = v_me), v_leg);
    v_retired := v_retired + v_amount;
  END LOOP;

  b := public.fn_club_union_join_blockers(c.id);
  IF NOT (b->>'is_empty')::boolean OR v_retired IS DISTINCT FROM v_total THEN
    RAISE EXCEPTION 'CLUB_BANK_EMPTIED: % was shown, % retired, left: %', v_total, v_retired, b USING ERRCODE = '55000';
  END IF;
  v_answer := jsonb_build_object('success', true, 'club_id', c.id, 'chips_retired', v_retired,
    'spins_returned', COALESCE((v_spin->>'seed_returned')::numeric, 0) + COALESCE((v_spin->>'winnings_returned')::numeric, 0),
    'jackpot_returned', v_jackpot);
  INSERT INTO smarter_private.club_bank_emptying_receipts (actor_id, request_id, club_id, total, response)
  VALUES (v_me, p_request_id, c.id, v_total, v_answer);
  RETURN v_answer;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_club_empties_its_bank(uuid,text,numeric,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_empties_its_bank(uuid,text,numeric,uuid) TO authenticated, service_role;

DO $after$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.club_bank_emptying_reason(uuid)'::regprocedure))
     IS DISTINCT FROM '1eb71ce926578a105203c4c9ff5ff7f0' THEN
    RAISE EXCEPTION 'CLUB_BANK_POSTIMAGE_MISMATCH: smarter_private.club_bank_emptying_reason(uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_club_union_join_blockers(uuid)'::regprocedure))
     IS DISTINCT FROM 'd3b9d54d022324532d4ea856425cdc36' THEN
    RAISE EXCEPTION 'CLUB_BANK_POSTIMAGE_MISMATCH: public.fn_club_union_join_blockers(uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_club_bank_emptying_state(uuid)'::regprocedure))
     IS DISTINCT FROM 'dd4e01ced49213ee0c379d5925b30840' THEN
    RAISE EXCEPTION 'CLUB_BANK_POSTIMAGE_MISMATCH: public.fn_club_bank_emptying_state(uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_club_empties_its_bank(uuid,text,numeric,uuid)'::regprocedure))
     IS DISTINCT FROM '0f815cda2bd4745385853f68ad2c2f0d' THEN
    RAISE EXCEPTION 'CLUB_BANK_POSTIMAGE_MISMATCH: public.fn_club_empties_its_bank(uuid,text,numeric,uuid)';
  END IF;
END
$after$;

-- @probe-for: public.fn_club_union_join_blockers
-- @probe-for: smarter_private.club_bank_emptying_reason
-- @probe-for: public.fn_club_bank_emptying_state
-- @probe-for: public.fn_club_empties_its_bank
-- A caller nobody signed in as is answered and moves nothing.
DO $probe$
DECLARE
  r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  r := public.fn_club_empties_its_bank(gen_random_uuid(), 'Nobody', 1, gen_random_uuid());
  IF r->>'error' IS DISTINCT FROM 'Authentication Required' THEN
    RAISE EXCEPTION 'CLUB_BANK_PROBE: %', r;
  END IF;
  IF smarter_private.club_bank_emptying_reason(gen_random_uuid()) IS NULL THEN
    RAISE EXCEPTION 'CLUB_BANK_PROBE_NO_REASON_FOR_NO_CLUB';
  END IF;
  BEGIN
    PERFORM public.fn_club_bank_emptying_state(gen_random_uuid());
    RAISE EXCEPTION 'CLUB_BANK_PROBE_ANSWERED_A_STRANGER';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF public.fn_club_union_join_blockers(gen_random_uuid())->'steps' IS NULL THEN
    RAISE EXCEPTION 'CLUB_BANK_PROBE_NO_STEPS';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
