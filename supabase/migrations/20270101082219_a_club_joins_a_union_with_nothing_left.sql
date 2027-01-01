-- A club joins a union with nothing left in it, whichever way it joins.
--
-- WHY. An owner may turn Diamonds into chips in a club that is in no union, because those chips
-- cannot leave it (Ruling 27, rule 11). Three places were not looked at when such a club joined:
-- the Spins pool, which the join then paid into the club's main bank inside the union; a cashout
-- still waiting for an answer, which went back to the player's wallet inside the union when it was
-- refused; and an open chip ticket. The insurance bank was not counted either. And only a new
-- union_clubs row was checked: a row changed to name another club, or clubs.union_id written by
-- itself, was not.
-- WHAT. fn_club_union_join_blockers counts all of them (and the two empty stores club_wallets and
-- chip_pool) and says in plain words what to do, in order. The same check runs when a union_clubs
-- row is changed to name another club or union. clubs.union_id follows a membership: it cannot name
-- a union the club has no union_clubs row in.
-- The check also counts prize money an event still owes and waits for a hand that is still settling.
-- A join takes the club's settlement lane first, so its clean-up can cancel more than one waiting game.
-- WHO IS TOUCHED. No club in a union: a rate change, and the same pair written again, pass without
-- a check, and no row is written by this file. On 2027-01-01 no club that could join was refused
-- by this: every club with a Spins pool also held chips that were counted already.
-- WRITERS. The World Hub (manage-union add_club, union-application approve) upserts union_clubs,
-- whose trigger writes clubs.union_id, and then writes clubs.union_id itself. Both find the row.
-- Horses keep their chips (Dan, 2026-08-26): their wallets, cashouts and tickets never block.
-- @replaces-md5: public.fn_club_union_join_blockers(uuid)=1231e7223d37d07fa5f50d4501418acc
-- @replaces-md5: public.fn_enforce_club_enters_union_empty()=e9364155aefe5105d8e2ac9bcfecdd9b
-- @live-proof: md5(pg_get_functiondef('public.fn_club_union_join_blockers(uuid)'::regprocedure)) = '70b3ab26af3a9617c39d3d25ad62b5a6'
-- @live-proof: md5(pg_get_functiondef('public.fn_enforce_club_enters_union_empty()'::regprocedure)) = '4198827f6b92e241dbd88f4a54c0196e'
-- @live-proof: md5(pg_get_functiondef('public.fn_club_union_needs_its_membership()'::regprocedure)) = 'e113d8fdfe430ebda03f11cef58a1c94'
-- @live-proof: (SELECT count(*) FROM pg_trigger WHERE tgenabled = 'O' AND ((tgrelid = 'public.union_clubs'::regclass AND tgname = 'trg_club_enters_a_union_empty' AND tgtype = 23) OR (tgrelid = 'public.clubs'::regclass AND tgname = 'trg_club_union_needs_its_membership' AND tgtype = 23))) = 2
-- @live-proof: NOT has_function_privilege('anon','public.fn_club_union_join_blockers(uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_club_union_join_blockers(uuid)','EXECUTE') AND has_function_privilege('service_role','public.fn_club_union_join_blockers(uuid)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $before$
BEGIN
  IF md5(pg_get_functiondef('public.fn_club_union_join_blockers(uuid)'::regprocedure))
     IS DISTINCT FROM '1231e7223d37d07fa5f50d4501418acc' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: public.fn_club_union_join_blockers(uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_enforce_club_enters_union_empty()'::regprocedure))
     IS DISTINCT FROM 'e9364155aefe5105d8e2ac9bcfecdd9b' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: public.fn_enforce_club_enters_union_empty()';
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
    v_steps := v_steps || format('%s Chips Are The Club''s Own: Bank %s, Promo %s, Jackpot %s, Insurance %s. The Club Cannot Join While It Holds Them.',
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

CREATE OR REPLACE FUNCTION public.fn_enforce_club_enters_union_empty()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  b jsonb;
BEGIN
  IF NEW.club_id = NEW.union_id THEN
    RETURN NEW;
  END IF;

  -- A row that names the same club in the same union is a membership already accepted:
  -- a rate change, or the World Hub writing the same pair again after half a join.
  IF TG_OP = 'UPDATE' THEN
    IF NEW.club_id IS NOT DISTINCT FROM OLD.club_id AND NEW.union_id IS NOT DISTINCT FROM OLD.union_id THEN
      RETURN NEW;
    END IF;
  ELSE
    -- Held until this commits, so the membership cannot end while it is taken as read.
    PERFORM 1 FROM public.union_clubs uc
     WHERE uc.club_id = NEW.club_id AND uc.union_id = NEW.union_id FOR SHARE;
    IF FOUND THEN
      RETURN NEW;
    END IF;
  END IF;

  -- THE CLUB'S OWN LANE, BEFORE ANY ROW. The next step of a join cancels the games nobody has
  -- entered. Each cancellation took one event's lane and the second was refused inside the first
  -- (CANCELLATION_EVENT_AUTHORITY_INCOMPLETE), so a club with two waiting games could not join.
  PERFORM public.fn_ca_lock_settlement_lane_for_club(NEW.club_id);

  -- Match the mint's row lock before checking the balances the union receives.
  -- @lifecycle-exclusive-lock: nothing may reach the club's balances between this check and the join.
  PERFORM 1 FROM public.clubs WHERE id = NEW.club_id FOR UPDATE;

  -- ONE WEEK, ONE BOOK. The rakeback book holds one row per player per week and
  -- refuses a week whose rake was recorded under two books, and that refusal stops
  -- the union's whole close. A club that took rake on its own this week joins
  -- once the week has turned.
  IF smarter_private.club_rake_recorded(NEW.club_id, NULL, public.fn_union_week_start(now()), 'infinity') THEN
    RAISE EXCEPTION USING
      ERRCODE = 'check_violation',
      MESSAGE = 'This club has taken rake of its own this week and cannot join a union until the week turns.',
      HINT    = 'The accounting week turns Monday at 12:00 AM Pacific. Join after that, before the club deals a raked game.';
  END IF;

  b := public.fn_club_union_join_blockers(NEW.club_id);

  IF (b->>'is_empty')::boolean THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION USING
    ERRCODE = 'check_violation',
    MESSAGE = 'This Club Still Holds Chips And Cannot Join A Union Yet.',
    DETAIL  = format('It Must Hold None. It Holds %s.', to_char((b->>'total')::numeric, 'FM999,999,999,990.00')),
    HINT    = (SELECT string_agg(format('%s. %s', s.n, s.step), ' ' ORDER BY s.n)
                 FROM jsonb_array_elements_text(b->'steps') WITH ORDINALITY s(step, n));
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_club_union_needs_its_membership()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.union_id IS NULL OR NEW.union_id = NEW.id
     OR (TG_OP = 'UPDATE' AND NEW.union_id IS NOT DISTINCT FROM OLD.union_id) THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id = NEW.id AND uc.union_id = NEW.union_id) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION USING
    ERRCODE = 'check_violation',
    MESSAGE = 'This Club Is Not A Member Of That Union.',
    HINT    = 'A Club Enters A Union Through Its Membership, Which Checks That The Club Is Empty. The Club Record Follows It.';
END;
$function$;

-- BEFORE, by name, so it runs ahead of the step that removes the club's games.
CREATE OR REPLACE TRIGGER trg_club_enters_a_union_empty
  BEFORE INSERT OR UPDATE OF club_id, union_id ON public.union_clubs
  FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_club_enters_union_empty();
CREATE OR REPLACE TRIGGER trg_club_union_needs_its_membership
  BEFORE INSERT OR UPDATE OF union_id ON public.clubs
  FOR EACH ROW EXECUTE FUNCTION public.fn_club_union_needs_its_membership();

-- Who may call them is unchanged, and the new one is a trigger only.
REVOKE ALL ON FUNCTION public.fn_club_union_join_blockers(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_club_union_join_blockers(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_enforce_club_enters_union_empty() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_enforce_club_enters_union_empty() TO service_role;
REVOKE ALL ON FUNCTION public.fn_club_union_needs_its_membership() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_club_union_needs_its_membership() TO service_role;

DO $after$
BEGIN
  IF md5(pg_get_functiondef('public.fn_club_union_join_blockers(uuid)'::regprocedure))
     IS DISTINCT FROM '70b3ab26af3a9617c39d3d25ad62b5a6' THEN
    RAISE EXCEPTION 'FENCE_POSTIMAGE_MISMATCH: public.fn_club_union_join_blockers(uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_enforce_club_enters_union_empty()'::regprocedure))
     IS DISTINCT FROM '4198827f6b92e241dbd88f4a54c0196e' THEN
    RAISE EXCEPTION 'FENCE_POSTIMAGE_MISMATCH: public.fn_enforce_club_enters_union_empty()';
  END IF;
  IF md5(pg_get_functiondef('public.fn_club_union_needs_its_membership()'::regprocedure))
     IS DISTINCT FROM 'e113d8fdfe430ebda03f11cef58a1c94' THEN
    RAISE EXCEPTION 'FENCE_POSTIMAGE_MISMATCH: public.fn_club_union_needs_its_membership()';
  END IF;
END
$after$;

-- @probe-for: public.fn_club_union_join_blockers
-- @probe-for: public.fn_enforce_club_enters_union_empty
-- @probe-for: public.fn_club_union_needs_its_membership
-- One read and one refused write: the check answers for a club with a Spins pool, and a club
-- cannot name a union it is no member of.
DO $probe$
DECLARE
  b jsonb := public.fn_club_union_join_blockers(COALESCE(
    (SELECT s.club_id FROM public.spin_bonus_pools s JOIN public.clubs c ON c.id = s.club_id
      WHERE c.union_id IS NULL AND s.balance > 0 LIMIT 1), gen_random_uuid()));
  v_club uuid;
  v_refused boolean := false;
BEGIN
  IF b->'spins_pool' IS NULL OR b->'steps' IS NULL
     OR ((b->>'spins_pool')::numeric > 0 AND (b->>'is_empty')::boolean) THEN
    RAISE EXCEPTION 'FENCE_PROBE_BLOCKERS: %', b;
  END IF;
  SELECT c.id INTO v_club FROM public.clubs c
   WHERE c.union_id IS NULL AND NOT EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id = c.id)
     AND NOT COALESCE(c.is_union, false) LIMIT 1;
  IF v_club IS NOT NULL THEN
    BEGIN
      UPDATE public.clubs SET union_id = gen_random_uuid() WHERE id = v_club;
    EXCEPTION WHEN check_violation THEN v_refused := SQLERRM = 'This Club Is Not A Member Of That Union.';
    END;
    IF NOT v_refused THEN RAISE EXCEPTION 'FENCE_PROBE_CLUB_RECORD_OPEN'; END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
