-- Borrowed Horses play Sit & Gos, Heads Up, Spins and tournaments in a club outside every union (owner order, Dan, 2027-01-02).
--
-- WHY. A person alone in a club of their own could be given Horses at a cash table and at nothing else. Their Sit & Go waited
-- for players who were never coming, and their tournament was refunded for being short.
-- WHAT. A second switch, off until the owner turns it on, under the first: the same Horses, the same two limits, the same
-- club bank. A visit is now for a table OR for one event. The bank lends the whole entry and the Horse is registered with it
-- through the door every Horse uses, in one transaction, or neither happens.
-- WHERE. Only an event a real person has entered. A Sit & Go, Heads Up or Spin: its empty places, one at a time, at a
-- person's pace. A tournament: only what it is short of its minimum, in the last minutes, and only when the owner's limits
-- cover everybody it is short of, so nobody is lent to an event that will be refunded. Not satellites, free or multi-day
-- events, events with a code, an invitation or the owner's approval, and never a Diamond event.
-- THE LIMIT. An entry counts in full until the event is over for that Horse; then its result counts, as a cash visit's does.
-- HOME. What an event pays a Horse goes to the bank in the transaction that paid it: prize, bounty, refund, deal, correction.
-- A busy bank never delays or refuses a payment: the chips wait in the Horse's wallet and the next look takes them home. So
-- its wallet is empty while it plays, and a rebuy, an add-on or a re-entry, which are paid from a wallet, cannot be bought.
-- OFF. Turning Horses off, turning events off, closing the club, asking to join a union, the emergency switch: every Horse
-- in an event that has not started is unregistered through the ordinary door in that transaction, refund and all. One that
-- has started is played to its end, because people paid for that field. When the last person leaves, the next look does it.
-- NO LOCK ON A LIVE TABLE. An active member's credit had no way home. fn_ca_deleted_wallet_credit already runs on every
-- wallet credit, so it asks one indexed question more, and club_members needs no new trigger.
-- THE STAGE. events_stage starts at 'certification' beside the cash stage. The lead moves it after the live pass.
-- @club-horses-db
-- @standalone-clubs: this is the standalone club's own feature; a union club's Horses are run as before.
-- @replaces-md5: public.fn_ca_deleted_wallet_credit()=4acb7a0bd725dd2b8704872d4843ab5a
-- @replaces-md5: public.fn_ca_reject_automated_user_club_row()=14c68bbf04efe0b99679595217a6a8a1
-- @replaces-md5: smarter_private.club_horse_bank(uuid,uuid)=4a06a3724157ee136c90ab43de6b60f0
-- @replaces-md5: smarter_private.club_horses_stop(uuid,text)=428eef638750f1a8538d9c61d1747482
-- @replaces-md5: smarter_private.club_horses_state(uuid)=2a90004dafd16fa16083b996d8a0cb12
-- @live-proof: PLACEHOLDER
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $before$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_deleted_wallet_credit()', '4acb7a0bd725dd2b8704872d4843ab5a'),
    ('public.fn_ca_reject_automated_user_club_row()', '14c68bbf04efe0b99679595217a6a8a1'),
    ('smarter_private.club_horse_bank(uuid,uuid)', '4a06a3724157ee136c90ab43de6b60f0'),
    ('smarter_private.club_horse_lend(uuid,uuid,uuid,numeric)', 'ca412b06f6f596a486721c16f5b9a0c9'),
    ('smarter_private.club_horses_stop(uuid,text)', '428eef638750f1a8538d9c61d1747482'),
    ('smarter_private.club_horses_state(uuid)', '2a90004dafd16fa16083b996d8a0cb12')) x(sig, was)
  LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.was THEN
      RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: %', r.sig;
    END IF;
  END LOOP;
END
$before$;

ALTER TABLE smarter_private.club_horse_stage
  ADD COLUMN events_stage text NOT NULL DEFAULT 'certification' CHECK (events_stage IN ('certification', 'every_club'));
COMMENT ON COLUMN smarter_private.club_horse_stage.events_stage IS
  'Which clubs may have Horses in Sit & Gos and tournaments, inside the clubs stage allows. Moving it back unregisters them from every event that has not started, in that transaction.';
ALTER TABLE smarter_private.club_horse_settings
  ADD COLUMN events_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN events_waiting_for text CHECK (events_waiting_for IN ('limit', 'bank', 'horse')),
  ADD COLUMN events_waiting_at timestamptz;
-- A visit is for a cash table or for one event.
ALTER TABLE smarter_private.club_horse_visits
  ALTER COLUMN table_id DROP NOT NULL,
  ADD COLUMN tournament_id uuid,
  ADD CONSTRAINT club_horse_visits_one_place CHECK ((table_id IS NULL) <> (tournament_id IS NULL));
CREATE INDEX club_horse_visits_open_event ON smarter_private.club_horse_visits (tournament_id) WHERE status = 'open' AND tournament_id IS NOT NULL;

INSERT INTO public.ca_money_rpc_registry (proname, status, notes) VALUES
  ('fn_club_horses_arrive_at_events', 'approved', 'Service-only: lends one Horse the whole entry and registers it through fn_register_horse_for_tournament or fn_seat_horse_in_seat_first_game in one transaction (owner 2027-01-02).'),
  ('club_horses_leave_events', 'approved', 'Unregisters lent Horses from events that have not started through fn_ca_unregister_tournament_player_exact; the refund goes home through club_horse_bank.'),
  ('club_horse_credited', 'approved', 'What an event pays a lent Horse goes to the bank that lent it, through club_horse_bank.')
ON CONFLICT (proname) DO NOTHING;

-- Is this Horse on loan to this club for this event?
CREATE FUNCTION smarter_private.club_horse_lent_for(p_club uuid, p_horse uuid, p_event uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v
                  WHERE v.horse_id = p_horse AND v.club_id = p_club AND v.tournament_id = p_event AND v.status = 'open')
$function$;

-- Can it still be left for a refund? Before its clock, before its launch and before its first hand.
CREATE FUNCTION smarter_private.club_horse_event_unstarted(p_event uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.tournaments t
                  WHERE t.id = p_event AND upper(coalesce(t.status, '')) IN ('ANNOUNCED', 'REGISTERING') AND t.started_at IS NULL
                    AND (t.format_contract IN ('sng-v1', 'spin-v1') OR t.start_time > now())
                    AND NOT EXISTS (SELECT 1 FROM public.tournament_launch_receipts r WHERE r.tournament_id = t.id))
$function$;

-- Is the event over for this Horse? It is out, it is not registered, or the event has ended.
CREATE FUNCTION smarter_private.club_horse_event_over(p_event uuid, p_horse uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT NOT EXISTS (SELECT 1 FROM public.tournament_players p JOIN public.tournaments t ON t.id = p.tournament_id
                      WHERE p.tournament_id = p_event AND p.user_id = p_horse AND p.status IN ('registered', 'playing')
                        AND upper(coalesce(t.status, '')) NOT IN ('COMPLETED', 'CANCELLED'))
$function$;

-- Does the events stage include this club? Never more clubs than the stage for Horses themselves.
CREATE FUNCTION smarter_private.club_horse_events_stage_includes(p_club uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT smarter_private.club_horses_stage_includes(p_club) AND coalesce((SELECT s.events_stage = 'every_club'
      OR public.fn_ca_reserved_certification_identity((SELECT c.owner_id FROM public.clubs c WHERE c.id = p_club))
    FROM smarter_private.club_horse_stage s), false)
$function$;

-- LEND. As before; the last argument names an event where there is no table.
DROP FUNCTION smarter_private.club_horse_lend(uuid, uuid, uuid, numeric);
CREATE FUNCTION smarter_private.club_horse_lend(p_club uuid, p_horse uuid, p_table uuid, p_amount numeric, p_event uuid DEFAULT NULL)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_owner uuid;
  v_bank numeric;
  v_after numeric;
  v_wallet numeric;
  v_status text;
  v_saved jsonb;
  v_source text := coalesce(current_setting('app.club_membership_source', true), '');
  v_life text := coalesce(current_setting('app.club_membership_lifecycle_write', true), '');
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount <> round(p_amount, 2) THEN
    RAISE EXCEPTION 'CLUB_HORSE_AMOUNT: %', p_amount USING ERRCODE = '22023';
  END IF;
  IF NOT smarter_private.club_horse_may_borrow(p_club, p_amount) THEN
    RAISE EXCEPTION 'CLUB_HORSE_LIMIT' USING ERRCODE = 'P0001';
  END IF;
  SELECT c.owner_id, coalesce(c.chip_treasury, 0) INTO v_owner, v_bank
    FROM public.clubs c WHERE c.id = p_club FOR NO KEY UPDATE;
  IF v_bank < p_amount THEN
    RAISE EXCEPTION 'CLUB_HORSE_BANK' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO smarter_private.club_horse_visits (club_id, horse_id, table_id, tournament_id, lent)
  VALUES (p_club, p_horse, p_table, p_event, p_amount);

  PERFORM set_config('app.club_membership_source', 'club_horse_visit', true);
  INSERT INTO public.club_members (club_id, user_id, role, status, tier, rank_level, orange_ball_status, chip_balance, agent_id)
  VALUES (p_club, p_horse, 'player', 'active', 'bronze', 0, 'cold', 0, v_owner)
  ON CONFLICT (club_id, user_id) DO NOTHING;
  SELECT m.membership_lifecycle_status INTO v_status FROM public.club_members m
   WHERE m.club_id = p_club AND m.user_id = p_horse FOR NO KEY UPDATE;
  IF v_status = 'departed' THEN
    PERFORM set_config('app.club_membership_lifecycle_write', 'rejoin', true);
    UPDATE public.club_members SET membership_lifecycle_status = 'active', status = 'active', is_active = true,
           departed_at = NULL, departed_by = NULL, departure_reason = NULL, updated_at = clock_timestamp()
     WHERE club_id = p_club AND user_id = p_horse;
    PERFORM set_config('app.club_membership_lifecycle_write', v_life, true);
  END IF;
  PERFORM set_config('app.club_membership_source', v_source, true);

  -- The loan itself is not a credit to take home (club_horse_credited).
  PERFORM set_config('app.club_horse_lending', p_horse::text, true);
  v_saved := public.fn_ca_ledger_declaration_save(ARRAY['clubs', 'club_members']);
  PERFORM set_config('app.ledger_autoskip_club_members', '', true);
  PERFORM public.fn_ca_declare_ledger('horse_funding', 'club_treasury', p_club, NULL, NULL, ARRAY['clubs']);
  UPDATE public.club_members SET chip_balance = coalesce(chip_balance, 0) + p_amount, updated_at = now()
   WHERE club_id = p_club AND user_id = p_horse RETURNING chip_balance INTO v_wallet;
  UPDATE public.clubs SET chip_treasury = coalesce(chip_treasury, 0) - p_amount, updated_at = now()
   WHERE id = p_club RETURNING chip_treasury INTO v_after;
  PERFORM public.fn_ca_ledger_declaration_restore(v_saved);
  PERFORM set_config('app.club_horse_lending', '', true);
  IF v_wallet IS NULL OR v_after IS DISTINCT FROM v_bank - p_amount OR v_after < 0 THEN
    RAISE EXCEPTION 'CLUB_HORSE_CONSERVATION: bank % to %, lent %', v_bank, v_after, p_amount USING ERRCODE = '23514';
  END IF;
  INSERT INTO public.chip_transactions (club_id, from_user_id, to_user_id, amount, transaction_type, notes, balance_after)
  VALUES (p_club, NULL, p_horse, p_amount, 'horse_treasury_funding',
          'Lent by the club bank to a Horse for one visit', v_after);
END
$function$;

-- HOME. As before for a cash visit. An event visit stays open while the Horse is still in the event.
CREATE OR REPLACE FUNCTION smarter_private.club_horse_bank(p_club uuid, p_horse uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_keys constant text[] := ARRAY['app.ledger_category', 'app.ledger_counterparty', 'app.ledger_counterparty_entity',
    'app.ledger_counterparty_label', 'app.ledger_settlement', 'app.ledger_idempotency_key', 'app.ledger_correlation',
    'app.ledger_autoskip_clubs', 'app.ledger_autoskip_club_members', 'app.club_membership_lifecycle_write',
    'app.ledger_tournament', 'app.ledger_tournament_id', 'app.ca_promo_refund_entitlement'];
  v_saved text[] := ARRAY[]::text[];
  v_visit uuid;
  v_open boolean;
  v_event uuid;
  m public.club_members%ROWTYPE;
  v_chips numeric;
  v_promo numeric;
  v_bank numeric;
  v_bank_after numeric;
  v_left numeric;
  v_key uuid := gen_random_uuid();
  i integer;
BEGIN
  SELECT * INTO m FROM public.club_members WHERE club_id = p_club AND user_id = p_horse FOR NO KEY UPDATE NOWAIT;
  IF m.user_id IS NULL THEN RETURN 0; END IF;
  SELECT v.id, v.status = 'open', v.tournament_id INTO v_visit, v_open, v_event FROM smarter_private.club_horse_visits v
   WHERE v.club_id = p_club AND v.horse_id = p_horse ORDER BY (v.status = 'open') DESC, v.opened_at DESC LIMIT 1;
  -- At a cash table its wallet is its own until it gives the chair up. In an event it needs none: its chair holds
  -- tournament chips, and whatever it is paid on the way goes home at once.
  IF v_visit IS NULL OR EXISTS (SELECT 1 FROM public.table_seats s JOIN public.tables t ON t.id = s.table_id
              WHERE s.user_id = p_horse AND s.left_at IS NULL AND t.club_id = p_club AND t.tournament_id IS NULL) THEN RETURN 0; END IF;
  v_chips := greatest(coalesce(m.chip_balance, 0), 0);
  -- Promo chips go back to the promo bank. A record that has been closed can receive none.
  v_promo := CASE WHEN m.membership_lifecycle_status = 'departed' THEN 0 ELSE greatest(coalesce(m.promo_balance, 0), 0) END;

  IF v_chips > 0 OR v_promo > 0 THEN
    FOR i IN 1 .. array_length(c_keys, 1) LOOP
      v_saved := v_saved || coalesce(current_setting(c_keys[i], true), '');
    END LOOP;
    PERFORM set_config('app.ledger_autoskip_club_members', '', true);
    PERFORM set_config('app.ledger_settlement', '', true);
    -- Called while an event pays: this leg is the club's own and is not the event's.
    PERFORM set_config('app.ledger_tournament', '', true);
    PERFORM set_config('app.ledger_tournament_id', '', true);
    PERFORM set_config('app.ca_promo_refund_entitlement', '', true);
    -- The record of a Horse that has gone home is closed to everybody but the doors that say so.
    PERFORM set_config('app.club_membership_lifecycle_write', 'depart', true);
    SELECT coalesce(c.chip_treasury, 0) INTO v_bank FROM public.clubs c WHERE c.id = p_club FOR NO KEY UPDATE NOWAIT;
    IF v_bank IS NULL THEN RAISE EXCEPTION 'CLUB_HORSE_CLUB_MISSING: %', p_club USING ERRCODE = '55000'; END IF;
    IF v_chips > 0 THEN
      PERFORM public.fn_ca_declare_ledger('club_bank_claim', 'club_treasury', p_club, NULL,
        'club_bank_claim:' || v_key::text, ARRAY['clubs']);
      PERFORM set_config('app.ledger_correlation', v_key::text, true);
      UPDATE public.club_members SET chip_balance = chip_balance - v_chips, updated_at = now()
       WHERE club_id = p_club AND user_id = p_horse RETURNING chip_balance INTO v_left;
      UPDATE public.clubs SET chip_treasury = coalesce(chip_treasury, 0) + v_chips, updated_at = now()
       WHERE id = p_club RETURNING chip_treasury INTO v_bank_after;
      IF v_left IS DISTINCT FROM 0 OR v_bank_after IS DISTINCT FROM v_bank + v_chips THEN
        RAISE EXCEPTION 'CLUB_HORSE_CONSERVATION: wallet left %, bank % to %, returned %', v_left, v_bank, v_bank_after, v_chips
          USING ERRCODE = '23514';
      END IF;
      INSERT INTO public.chip_transactions (club_id, from_user_id, to_user_id, amount, transaction_type, notes, metadata, balance_after)
      VALUES (p_club, p_horse, NULL, v_chips, 'club_bank_claim',
              CASE WHEN v_open THEN 'A Horse Went Home And Brought Its Chips Back To The Club Bank'
                   ELSE 'A Horse Brought A Late Credit Back To The Club Bank' END,
              jsonb_build_object('op_id', v_key, 'operation', 'club-horse-visit', 'visit_id', v_visit, 'source', 'player_wallet',
                'destination', 'club_bank', 'bank_before', v_bank, 'bank_after', v_bank_after,
                'holder_balance_before', v_chips, 'holder_balance_after', v_left), v_bank_after);
      IF NOT v_open THEN
        UPDATE smarter_private.club_horse_visits SET late_returned = late_returned + v_chips WHERE id = v_visit;
        -- The weekly rakeback close reads this record to know that the credit it just paid has already moved on.
        INSERT INTO public.ca_horse_club_split_late_returns (club_id, horse_id, amount, op_id, bank_before, bank_after)
        VALUES (p_club, p_horse, v_chips, v_key, v_bank, v_bank_after);
      END IF;
    END IF;
    IF v_promo > 0 THEN
      PERFORM public.fn_ca_declare_ledger('promo', 'promo_wallet', p_club, NULL, '', ARRAY['clubs']);
      PERFORM set_config('app.ledger_counterparty_label', 'clubs.promo_balance', true);
      UPDATE public.club_members SET promo_balance = promo_balance - v_promo, updated_at = now()
       WHERE club_id = p_club AND user_id = p_horse;
      UPDATE public.clubs SET promo_balance = coalesce(promo_balance, 0) + v_promo, updated_at = now() WHERE id = p_club;
    END IF;
    FOR i IN 1 .. array_length(c_keys, 1) LOOP
      PERFORM set_config(c_keys[i], v_saved[i], true);
    END LOOP;
  END IF;
  IF v_open AND v_event IS NOT NULL AND NOT smarter_private.club_horse_event_over(v_event, p_horse) THEN
    UPDATE smarter_private.club_horse_visits SET returned = returned + v_chips WHERE id = v_visit AND v_chips > 0;
  ELSIF v_open THEN
    UPDATE smarter_private.club_horse_visits SET status = 'closed', closed_at = clock_timestamp(), returned = returned + v_chips WHERE id = v_visit;
  END IF;
  RETURN v_chips;
END
$function$;

-- A WALLET WAS CREDITED. Asked on every credit, so the first look is one indexed read. It waits for nobody and refuses
-- nobody: whatever stops it is undone and said, the chips stay in the Horse's wallet, and the next look takes them home.
-- The weekly rakeback close counts its own credits first, so it is left alone here.
CREATE FUNCTION smarter_private.club_horse_credited(p_club uuid, p_horse uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_event uuid;
BEGIN
  SELECT v.tournament_id INTO v_event FROM smarter_private.club_horse_visits v
   WHERE v.club_id = p_club AND v.horse_id = p_horse ORDER BY (v.status = 'open') DESC, v.opened_at DESC LIMIT 1;
  IF v_event IS NULL OR current_setting('app.club_horse_lending', true) = p_horse::text
     OR coalesce(current_setting('app.accounting_routing_context', true), '') <> '' THEN RETURN; END IF;
  -- A record that is closed has its own way home (fn_ca_horse_split_return_late_credit).
  IF NOT EXISTS (SELECT 1 FROM public.club_members m WHERE m.club_id = p_club AND m.user_id = p_horse
                  AND m.membership_lifecycle_status = 'active') THEN RETURN; END IF;
  PERFORM smarter_private.club_horse_goes_home(p_club, p_horse, NULL);
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'a credit to borrowed Horse % in club % waits for the next look: % %', p_horse, p_club, SQLSTATE, SQLERRM;
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_deleted_wallet_credit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF TG_TABLE_NAME NOT IN ('club_members','agents') THEN
  RAISE EXCEPTION 'fn_ca_deleted_wallet_credit_wrong_table: %', TG_TABLE_NAME USING ERRCODE='55000';
 END IF;
 -- Only the trusted owning stage may hold a pass-through credit until its
 -- original transfer and final net-balance assertions have completed. Each
 -- stage flushes these exact pinned recipients before returning success.
 -- A browser-set GUC or an unrelated row never defers. Since 20261022 weekly
 -- commission is credited to agent wallets, so the commission stage's pinned
 -- agent-wallet recipients defer exactly as its member wallets did.
 IF TG_TABLE_NAME='agents' AND public.fn_caller_is_engine() IS TRUE
  AND nullif(current_setting('app.accounting_routing_context',true),'') IS NOT NULL
  AND current_setting('app.deleted_wallet_routing_stage',true)='commission'
  AND to_regclass('pg_temp._routed_nodes') IS NOT NULL THEN
  IF EXISTS(SELECT FROM pg_temp._routed_nodes n WHERE n.club_id=NEW.club_id AND n.user_id=NEW.user_id) THEN RETURN NEW; END IF;
 END IF;
 IF TG_TABLE_NAME='club_members' AND public.fn_caller_is_engine() IS TRUE
  AND nullif(current_setting('app.accounting_routing_context',true),'') IS NOT NULL THEN
  IF current_setting('app.deleted_wallet_routing_stage',true)='commission'
   AND to_regclass('pg_temp._routed_nodes') IS NOT NULL THEN
   IF EXISTS(SELECT FROM pg_temp._routed_nodes n WHERE n.club_id=NEW.club_id AND n.user_id=NEW.user_id) THEN RETURN NEW; END IF;
  ELSIF current_setting('app.deleted_wallet_routing_stage',true)='rakeback'
   AND to_regclass('pg_temp._routed_player_wallets') IS NOT NULL THEN
   IF EXISTS(SELECT FROM pg_temp._routed_player_wallets w WHERE w.club_id=NEW.club_id AND w.user_id=NEW.user_id) THEN RETURN NEW; END IF;
  END IF;
 END IF;
 IF EXISTS (SELECT 1 FROM public.profiles WHERE id=NEW.user_id AND status='deleted') THEN
  -- A HAND NEVER WAITS ON THE CLUB BANK (20261118161644): the bank row is
  -- taken NOWAIT; inside a hand a busy bank stores the return for the table's
  -- own post-commit continuation (fn_ca_bank_pending_wallet_returns).
  PERFORM public.fn_ca_deleted_wallet_return_or_defer(NEW.club_id,NEW.user_id,CASE WHEN TG_TABLE_NAME='agents' THEN 'agent_wallet' ELSE 'player_wallet' END);
 END IF;
 -- A HORSE IN AN EVENT HOLDS NOTHING (owner order, 2027-01-02): a prize, bounty or refund goes to the bank that lent it.
 IF TG_TABLE_NAME='club_members' THEN PERFORM smarter_private.club_horse_credited(NEW.club_id,NEW.user_id); END IF;
 RETURN NEW;
END;
$function$;

-- THE GUARD on an entry and on a chair. A Horse lent for an event may enter that event and sit at its tables, whoever
-- seats, moves or re-seats it. One lent for a table may not enter an event, and the other way round.
CREATE OR REPLACE FUNCTION public.fn_ca_reject_automated_user_club_row()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_club_id uuid;
  v_user_id uuid;
  v_automated boolean := false;
  v_is_horse boolean := false;
  v_refusal text;
  v_tournament_seat boolean := false;
  v_event uuid;
BEGIN
  IF TG_TABLE_NAME = 'club_members' THEN
    v_club_id := NEW.club_id;
    v_user_id := NEW.user_id;
    v_automated := COALESCE(NEW.is_bot, false);
  ELSIF TG_TABLE_NAME = 'agents' THEN
    v_club_id := NEW.club_id;
    v_user_id := NEW.user_id;
  ELSIF TG_TABLE_NAME = 'table_seats' THEN
    -- A historical/departed seat remains immutable evidence. Only a live seat
    -- can put an automated player back onto a user-created club table.
    IF NEW.left_at IS NOT NULL THEN RETURN NEW; END IF;
    SELECT t.club_id, t.tournament_id IS NOT NULL, t.tournament_id INTO v_club_id, v_tournament_seat, v_event FROM public.tables t WHERE t.id = NEW.table_id;
    v_user_id := NEW.user_id;
  ELSIF TG_TABLE_NAME = 'tournament_players' THEN
    SELECT t.club_id INTO v_club_id
      FROM public.tournaments t WHERE t.id = NEW.tournament_id;
    v_user_id := NEW.user_id;
    v_event := NEW.tournament_id;
  ELSE
    RAISE EXCEPTION 'Unsupported Automated-Club Guard Table: %', TG_TABLE_NAME;
  END IF;

  v_is_horse := COALESCE(
    (SELECT p.is_horse FROM public.profiles p WHERE p.id = v_user_id), false
  );
  v_automated := v_automated OR v_is_horse;

  -- A Horse this club has borrowed (owner order, 2027-01-01) may hold its membership and the one place it was lent for: a
  -- cash chair, or its entry and its chairs in one event (2027-01-02). Nothing else, and no agent record. Asked only
  -- where the answer was always no.
  IF v_automated AND NOT public.fn_ca_house_board_allows_automation(v_club_id) THEN
    IF v_is_horse AND TG_TABLE_NAME IN ('club_members', 'table_seats') AND NOT v_tournament_seat THEN
      v_automated := NOT smarter_private.club_horse_lent(v_club_id, v_user_id);
    END IF;
    IF v_is_horse AND v_event IS NOT NULL THEN
      v_automated := NOT smarter_private.club_horse_lent_for(v_club_id, v_user_id, v_event);
    END IF;
  ELSE
    v_automated := false;
  END IF;
  IF v_automated THEN
    RAISE EXCEPTION 'AUTOMATED_PLAYER_HOUSE_BOARD_ONLY: Automated Players Cannot Enter A User-Created Club'
      USING ERRCODE = '42501';
  END IF;

  -- HORSES BELONG TO ONE ASSIGNED CLUB (20261102141229). Agents rows follow
  -- their membership; a departed membership update (lifecycle) is judged by
  -- fn_guard_membership_lifecycle_write instead.
  -- A tournament seat belongs to an entry that was admitted when it was made;
  -- the event seats, moves and re-seats it in any phase (20261102191900).
  IF v_is_horse AND TG_TABLE_NAME <> 'agents' AND NOT v_tournament_seat THEN
    v_refusal := public.fn_ca_horse_club_refusal(
      v_user_id, v_club_id,
      CASE WHEN TG_TABLE_NAME = 'tournament_players' THEN NEW.club_id END,
      TG_TABLE_NAME = 'club_members');
    IF v_refusal IS NOT NULL THEN
      RAISE EXCEPTION '%', v_refusal USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

-- LEAVE WHAT HAS NOT STARTED, newest first, through the door everybody leaves by. The refund goes home as it lands. An event
-- somebody is changing at this moment is left to them and asked again within seconds. Returns how many left.
CREATE FUNCTION smarter_private.club_horses_leave_events(p_club uuid, p_event uuid, p_count integer)
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' SET lock_timeout TO '250ms'
AS $function$
DECLARE
  r record;
  v_answer jsonb;
  v_n integer := 0;
BEGIN
  FOR r IN
    SELECT q.tournament_id, q.horse_id FROM (
      SELECT v.tournament_id, v.horse_id FROM smarter_private.club_horse_visits v
       WHERE v.club_id = p_club AND v.status = 'open' AND v.tournament_id IS NOT NULL
         AND (p_event IS NULL OR v.tournament_id = p_event) AND smarter_private.club_horse_event_unstarted(v.tournament_id)
       ORDER BY v.opened_at DESC LIMIT p_count) q
     ORDER BY q.tournament_id, q.horse_id
  LOOP
    BEGIN
      v_answer := public.fn_ca_unregister_tournament_player_exact(r.tournament_id, r.horse_id, NULL,
        'Tournament unregistration refund', gen_random_uuid());
      IF v_answer ->> 'ok' = 'true' THEN
        PERFORM smarter_private.club_horse_goes_home(p_club, r.horse_id, NULL);
        v_n := v_n + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Horse % is still in event %: % %', r.horse_id, r.tournament_id, SQLSTATE, SQLERRM;
    END;
  END LOOP;
  RETURN v_n;
END
$function$;

CREATE OR REPLACE FUNCTION smarter_private.club_horses_stop(p_club uuid, p_reason text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_left integer;
  -- The floor only says 'club': it knows a club may not have them, not why.
  v_reason text := CASE WHEN p_reason IS DISTINCT FROM 'club' THEN p_reason
    WHEN NOT smarter_private.club_horses_stage_includes(p_club) THEN 'platform'
    ELSE coalesce(CASE WHEN smarter_private.club_horses_club_refusal(p_club) IS NULL
                    THEN smarter_private.club_horses_word_broken(p_club) END, 'club') END;
BEGIN
  UPDATE smarter_private.club_horse_settings SET enabled = false, stopped_at = clock_timestamp(), stopped_reason = v_reason,
         waiting_for = NULL, waiting_at = NULL, updated_at = clock_timestamp()
   WHERE club_id = p_club AND enabled;
  BEGIN
    PERFORM smarter_private.club_horses_send_home(p_club, NULL, 1000);
    -- An event that has not started is left now, for its refund. One that has is played to its end: people paid for that field.
    PERFORM smarter_private.club_horses_leave_events(p_club, NULL, 1000);
    PERFORM smarter_private.club_horses_end_memberships(p_club);
  EXCEPTION WHEN SQLSTATE '55006' THEN
    NULL; -- The platform is on its break. The setting is off; the arrival door asks again when play resumes.
  END;
  SELECT count(*) INTO v_left FROM smarter_private.club_horse_visits v WHERE v.club_id = p_club AND v.status = 'open';
  RETURN v_left;
END
$function$;

CREATE OR REPLACE FUNCTION smarter_private.club_horses_state(p_club uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'success', true,
    'available', (smarter_private.club_horses_stage_includes(p_club) OR s.club_id IS NOT NULL) AND c.union_id IS NULL,
    'refusal', smarter_private.club_horses_club_refusal(p_club),
    'enabled', coalesce(s.enabled, false) AND w.broken IS NULL, 'max_horses', s.max_horses, 'max_chips', s.max_chips,
    'enabled_at', s.enabled_at, 'stopped_at', s.stopped_at, 'stopped_reason', coalesce(w.broken, s.stopped_reason),
    'playing', f.playing, 'chips_out', f.chips_out, 'at_risk', f.at_risk,
    'lost_7_days', f.at_risk - f.chips_out, 'limit_days', 7, 'owner_max_chips', s.owner_max_chips,
    'may_raise', s.owner_max_chips IS NULL OR coalesce(public.fn_club_bank_role(c.id) = 'owner', false),
    -- Finished visits, and what the Horses still playing are up or down right now.
    'result', f.settled + coalesce((
        SELECT sum(coalesce(st.stack, 0) + coalesce(m.chip_balance, 0) - v.lent) FROM smarter_private.club_horse_visits v
          LEFT JOIN public.club_members m ON m.club_id = v.club_id AND m.user_id = v.horse_id
          LEFT JOIN LATERAL (SELECT sum(ts.stack) AS stack FROM public.table_seats ts JOIN public.tables t ON t.id = ts.table_id
                              WHERE ts.user_id = v.horse_id AND ts.left_at IS NULL AND t.club_id = v.club_id AND t.tournament_id IS NULL) st ON true
         -- An entry has no result until its event is over.
         WHERE v.club_id = p_club AND v.status = 'open' AND v.tournament_id IS NULL), 0),
    'bank', coalesce(c.chip_treasury, 0),
    'waiting_for', CASE WHEN s.enabled AND w.broken IS NULL AND s.waiting_at > now() - interval '5 minutes' THEN s.waiting_for END,
    'events_available', smarter_private.club_horse_events_stage_includes(p_club) AND c.union_id IS NULL,
    'events_enabled', coalesce(s.enabled AND s.events_enabled, false) AND w.broken IS NULL,
    'events_waiting', e.waiting, 'events_finishing', e.finishing,
    'events_waiting_for', CASE WHEN s.enabled AND s.events_enabled AND w.broken IS NULL AND s.events_waiting_at > now() - interval '5 minutes'
                            THEN s.events_waiting_for END)
  FROM public.clubs c
  CROSS JOIN LATERAL smarter_private.club_horse_figures(c.id) f
  CROSS JOIN LATERAL (SELECT smarter_private.club_horses_word_broken(c.id) AS broken) w
  CROSS JOIN LATERAL (
    SELECT (count(*) FILTER (WHERE smarter_private.club_horse_event_unstarted(v.tournament_id)))::integer AS waiting,
           (count(*) FILTER (WHERE NOT smarter_private.club_horse_event_unstarted(v.tournament_id)))::integer AS finishing
      FROM smarter_private.club_horse_visits v WHERE v.club_id = c.id AND v.status = 'open' AND v.tournament_id IS NOT NULL) e
  LEFT JOIN smarter_private.club_horse_settings s ON s.club_id = c.id
  WHERE c.id = p_club
$function$;

-- A NEW OWNER STARTS WITH EVENTS OFF: what the last one chose was about his bank.
CREATE FUNCTION smarter_private.club_horse_events_follow_owner()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  IF NEW.owner_when_set IS DISTINCT FROM OLD.owner_when_set THEN NEW.events_enabled := false; END IF;
  RETURN NEW;
END
$function$;
CREATE TRIGGER club_horse_events_follow_owner BEFORE UPDATE OF owner_when_set ON smarter_private.club_horse_settings
  FOR EACH ROW EXECUTE FUNCTION smarter_private.club_horse_events_follow_owner();

-- THE SWITCH FOR EVENTS ALONE. Moving the stage itself stops everything (club_horse_stage_moved), events included.
CREATE FUNCTION smarter_private.club_horse_events_stage_moved()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT s.club_id FROM smarter_private.club_horse_settings s
            WHERE (s.events_enabled OR EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v
                     WHERE v.club_id = s.club_id AND v.status = 'open' AND v.tournament_id IS NOT NULL))
              AND NOT smarter_private.club_horse_events_stage_includes(s.club_id)
            ORDER BY s.club_id
  LOOP
    BEGIN
      UPDATE smarter_private.club_horse_settings SET events_enabled = false, events_waiting_for = NULL, events_waiting_at = NULL,
             updated_at = clock_timestamp() WHERE club_id = r.club_id;
      PERFORM smarter_private.club_horses_leave_events(r.club_id, NULL, 1000);
      PERFORM smarter_private.club_horses_end_memberships(r.club_id);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'events in club % are stopped by the next look instead: % %', r.club_id, SQLSTATE, SQLERRM;
    END;
  END LOOP;
  RETURN NULL;
END
$function$;
CREATE TRIGGER club_horse_events_stage_moved AFTER UPDATE OF events_stage ON smarter_private.club_horse_stage
  FOR EACH ROW EXECUTE FUNCTION smarter_private.club_horse_events_stage_moved();

-- THE OWNER'S SWITCH. Off always works.
CREATE FUNCTION public.fn_club_horses_set_events(p_club_id uuid, p_enabled boolean)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_me uuid := auth.uid();
  o smarter_private.club_horse_settings%ROWTYPE;
  v_refusal text;
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_me IS NULL OR coalesce(public.fn_club_bank_role(p_club_id), '') NOT IN ('owner', 'co_owner') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only The Owner Or A Co-Owner Can Change This');
  END IF;
  IF p_enabled IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Choose On Or Off'); END IF;
  SELECT * INTO o FROM smarter_private.club_horse_settings WHERE club_id = p_club_id FOR UPDATE;
  IF p_enabled THEN
    v_refusal := smarter_private.club_horses_refusal(p_club_id);
    IF v_refusal IS NOT NULL THEN RETURN jsonb_build_object('success', false, 'error', v_refusal); END IF;
    IF NOT smarter_private.club_horse_events_stage_includes(p_club_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Horses In Events Are Not Open To This Club Yet.');
    END IF;
    IF NOT coalesce(o.enabled, false) THEN RETURN jsonb_build_object('success', false, 'error', 'Turn On Horses First'); END IF;
  END IF;
  IF o.club_id IS NOT NULL AND o.events_enabled IS DISTINCT FROM p_enabled THEN
    UPDATE smarter_private.club_horse_settings SET events_enabled = p_enabled, events_waiting_for = NULL, events_waiting_at = NULL,
           updated_at = clock_timestamp() WHERE club_id = p_club_id;
    INSERT INTO public.audit_trail (actor_id, actor_role, action, target_type, target_id, club_id, before_state, after_state)
    VALUES (v_me, public.fn_audit_actor_role(p_club_id, v_me), 'update_club_settings', 'club', p_club_id, p_club_id,
      jsonb_build_object('horses_in_events', o.events_enabled), jsonb_build_object('horses_in_events', p_enabled));
  END IF;
  IF NOT p_enabled AND o.club_id IS NOT NULL THEN
    PERFORM smarter_private.club_horses_leave_events(p_club_id, NULL, 1000);
    PERFORM smarter_private.club_horses_end_memberships(p_club_id);
  END IF;
  RETURN smarter_private.club_horses_state(p_club_id);
END
$function$;

-- ARRIVALS AT EVENTS, asked for by the engine every few seconds. One Horse per club per call. The same call takes home what a
-- busy bank left behind, and leaves an event whose people have gone. It shares one lock with the arrivals at cash tables,
-- so the two together never pass the owner's number. p_candidates as there: on duty, not playing, in the engine's order.
CREATE FUNCTION public.fn_club_horses_arrive_at_events(p_candidates uuid[] DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' SET lock_timeout TO '250ms'
AS $function$
DECLARE
  v_start timestamptz := clock_timestamp();
  s record;
  t record;
  h record;
  v_open integer;
  v_need integer;
  v_last timestamptz;
  v_before numeric;
  v_seat_first boolean;
  v_answer jsonb;
  v_waiting text;
  v_done boolean;
  v_err text;
  v_joined jsonb := '[]'::jsonb;
  v_left jsonb := '[]'::jsonb;
  v_refused jsonb := '[]'::jsonb;
BEGIN
  IF public.fn_caller_is_engine() IS NOT TRUE THEN
    RAISE EXCEPTION 'fn_club_horses_arrive_at_events is service-only' USING ERRCODE = '42501';
  END IF;
  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen()
     OR NOT pg_try_advisory_xact_lock(hashtextextended('club-horses-arrive', 0)) THEN
    RETURN jsonb_build_object('joined', v_joined, 'left', v_left, 'refused', v_refused, 'held', true);
  END IF;

  FOR s IN SELECT x.club_id, x.max_horses, (x.enabled AND x.events_enabled AND smarter_private.club_horses_refusal(x.club_id) IS NULL
                    AND smarter_private.club_horse_events_stage_includes(x.club_id)) AS wanted
             FROM smarter_private.club_horse_settings x
            WHERE (x.enabled AND x.events_enabled) OR EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v
                   WHERE v.club_id = x.club_id AND v.status = 'open' AND v.tournament_id IS NOT NULL)
            ORDER BY random()
  LOOP
    EXIT WHEN clock_timestamp() > v_start + interval '600 milliseconds';
    BEGIN
      -- Off, or nobody there any more, or more Horses out than the owner now wants: what has not started is left.
      FOR t IN SELECT v.tournament_id AS id, count(*)::integer AS horses FROM smarter_private.club_horse_visits v
                WHERE v.club_id = s.club_id AND v.status = 'open' AND v.tournament_id IS NOT NULL
                  AND (NOT s.wanted OR NOT EXISTS (SELECT 1 FROM public.tournament_players p LEFT JOIN public.profiles f ON f.id = p.user_id
                         WHERE p.tournament_id = v.tournament_id AND p.status IN ('registered', 'playing') AND f.is_horse IS DISTINCT FROM true))
                  AND smarter_private.club_horse_event_unstarted(v.tournament_id)
                GROUP BY 1 ORDER BY 1 LOOP
        v_need := smarter_private.club_horses_leave_events(s.club_id, t.id, 1000);
        v_left := v_left || jsonb_build_object('club_id', s.club_id, 'tournament_id', t.id, 'horses', v_need);
      END LOOP;
      SELECT count(*) INTO v_open FROM smarter_private.club_horse_visits v WHERE v.club_id = s.club_id AND v.status = 'open';
      IF v_open > s.max_horses THEN PERFORM smarter_private.club_horses_leave_events(s.club_id, NULL, v_open - s.max_horses); END IF;
      PERFORM smarter_private.club_horses_end_memberships(s.club_id);
    EXCEPTION WHEN OTHERS THEN
      v_refused := v_refused || jsonb_build_object('club_id', s.club_id, 'error', left(SQLERRM, 200));
      CONTINUE;
    END;
    CONTINUE WHEN NOT s.wanted;
    v_done := false;
    v_waiting := NULL;
    FOR t IN
      SELECT e.id, e.format_contract, e.start_time, e.min_players, e.max_players, q.taken, q.first_at, x.charge
        FROM public.tournaments e
        CROSS JOIN LATERAL (
          SELECT count(*)::integer AS taken, min(p.registered_at) FILTER (WHERE f.is_horse IS DISTINCT FROM true) AS first_at
            FROM public.tournament_players p LEFT JOIN public.profiles f ON f.id = p.user_id
           WHERE p.tournament_id = e.id AND p.status IN ('registered', 'playing')) q
        CROSS JOIN LATERAL public.fn_tournament_entry_split(e.buy_in_amount, e.buy_in_fee, e.bounty_amount,
          coalesce(e.is_bounty, false) OR coalesce(e.is_pko, false) OR coalesce(e.is_mystery_bounty, false)) x
       WHERE e.club_id = s.club_id AND e.union_id IS NULL AND upper(e.status) IN ('ANNOUNCED', 'REGISTERING') AND e.started_at IS NULL
         AND NOT coalesce(e.prize_pool_finalized, false) AND e.format_contract IN ('sng-v1', 'spin-v1', 'mtt-v1', 'mtt-v2')
         AND e.satellite_target_id IS NULL AND e.satellite_target IS NULL AND NOT coalesce(e.is_multi_day, false)
         AND NOT coalesce(e.free_buy, false) AND NOT coalesce(e.is_private, false) AND NOT coalesce(e.authorized_to_register, false)
         AND NOT EXISTS (SELECT 1 FROM smarter_private.mtt_entry_keys k WHERE k.tournament_id = e.id)
         AND NOT EXISTS (SELECT 1 FROM public.private_game_holds g WHERE g.tournament_id = e.id AND g.status = 'holding')
         AND smarter_private.club_horse_event_unstarted(e.id)
         AND q.first_at IS NOT NULL AND x.charge > 0
       ORDER BY (e.format_contract IN ('mtt-v1', 'mtt-v2')) DESC, e.start_time, e.id
    LOOP
      EXIT WHEN v_done;
      SELECT count(*) INTO v_open FROM smarter_private.club_horse_visits v WHERE v.club_id = s.club_id AND v.status = 'open';
      EXIT WHEN v_open >= s.max_horses;
      SELECT max(v.opened_at) INTO v_last FROM smarter_private.club_horse_visits v WHERE v.tournament_id = t.id;
      IF t.format_contract IN ('sng-v1', 'spin-v1') THEN
        -- PACE. The first Horse 20 to 45 seconds after the person, each next one 8 to 25 seconds after the last.
        CONTINUE WHEN t.taken >= coalesce(t.max_players, 0);
        CONTINUE WHEN t.first_at > clock_timestamp() - make_interval(secs => 20 + (hashtextextended(t.id::text, 11) & 2147483647) % 26);
        CONTINUE WHEN v_last > clock_timestamp() - make_interval(secs => 8 + (hashtextextended(t.id::text || v_last::text, 11) & 2147483647) % 18);
        v_need := 1;
      ELSE
        -- A TOURNAMENT GETS ITS MINIMUM OR NOTHING. They come in the last minutes, half a minute each, all in with 90 seconds
        -- to go, when the field is prepared.
        v_need := coalesce(nullif(t.min_players, 0), 3) - t.taken;
        CONTINUE WHEN v_need <= 0 OR v_need > s.max_horses - v_open
          OR t.start_time > clock_timestamp() + make_interval(secs => 90 + 30 * v_need);
        CONTINUE WHEN t.start_time > clock_timestamp() + interval '2 minutes'
          AND v_last > clock_timestamp() - make_interval(secs => 8 + (hashtextextended(t.id::text || v_last::text, 11) & 2147483647) % 18);
      END IF;
      CONTINUE WHEN public.fn_daily_window_entry_refusal(t.id) IS NOT NULL;
      IF NOT smarter_private.club_horse_may_borrow(s.club_id, t.charge * v_need) THEN v_waiting := 'limit'; CONTINUE; END IF;
      IF (SELECT coalesce(c.chip_treasury, 0) FROM public.clubs c WHERE c.id = s.club_id) < t.charge * v_need THEN v_waiting := 'bank'; CONTINUE; END IF;
      v_seat_first := public.fn_ca_tournament_recorded_seat_first(t.id, false);
      v_waiting := 'horse';
      FOR h IN
        SELECT r.horse_id FROM public.ca_horse_active_roster r
          JOIN public.profiles p ON p.id = r.horse_id AND p.is_horse AND coalesce(p.status, 'active') = 'active'
           AND coalesce(p.horse_status, 'available') <> 'disabled'
          JOIN public.ca_horse_fleet_register f ON f.horse_id = r.horse_id AND f.retired_at IS NULL
         WHERE (p_candidates IS NULL OR r.horse_id = ANY (p_candidates))
           AND NOT EXISTS (SELECT 1 FROM public.table_seats x WHERE x.user_id = r.horse_id AND x.left_at IS NULL)
           AND NOT EXISTS (SELECT 1 FROM public.tournament_players tp JOIN public.tournaments tr ON tr.id = tp.tournament_id
                            WHERE tp.user_id = r.horse_id AND tp.status IN ('registered', 'playing')
                              AND upper(coalesce(tr.status::text, '')) NOT IN ('COMPLETING', 'COMPLETED', 'CANCELLED'))
           AND NOT EXISTS (SELECT 1 FROM public.tournament_players tp WHERE tp.user_id = r.horse_id AND tp.tournament_id = t.id)
           AND NOT EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v WHERE v.horse_id = r.horse_id AND v.status = 'open')
         ORDER BY EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v WHERE v.horse_id = r.horse_id AND v.club_id = s.club_id) DESC,
                  array_position(p_candidates, r.horse_id),
                  md5(r.horse_id::text || s.club_id::text || current_date::text)
         LIMIT 3
      LOOP
        -- LENT AND REGISTERED TOGETHER, OR NOT AT ALL.
        BEGIN
          -- The event first, so the bank is never held while somebody else's turn at the event is waited for.
          PERFORM public.fn_ca_lock_settlement_lane_for_tournament(t.id, NULL);
          IF NOT EXISTS (SELECT 1 FROM public.tournament_players p LEFT JOIN public.profiles f ON f.id = p.user_id
                          WHERE p.tournament_id = t.id AND p.status IN ('registered', 'playing') AND f.is_horse IS DISTINCT FROM true) THEN
            RAISE EXCEPTION 'CLUB_HORSE_NEEDS_A_PERSON: nobody is in this event' USING ERRCODE = '42501';
          END IF;
          v_before := coalesce((SELECT m.chip_balance FROM public.club_members m WHERE m.club_id = s.club_id AND m.user_id = h.horse_id), 0);
          PERFORM smarter_private.club_horse_lend(s.club_id, h.horse_id, NULL, t.charge, t.id);
          v_answer := CASE WHEN v_seat_first THEN public.fn_seat_horse_in_seat_first_game(t.id, h.horse_id)
                           ELSE public.fn_register_horse_for_tournament(t.id, h.horse_id, true) END;
          IF v_answer ->> 'ok' IS DISTINCT FROM 'true' THEN
            RAISE EXCEPTION 'CLUB_HORSE_EVENT: %', coalesce(v_answer ->> 'reason', 'refused') USING ERRCODE = 'P0001';
          END IF;
          -- The loan paid the entry, all of it. A Horse that came in on a ticket of its own is not this bank's to send.
          IF (SELECT m.chip_balance FROM public.club_members m WHERE m.club_id = s.club_id AND m.user_id = h.horse_id) IS DISTINCT FROM v_before THEN
            RAISE EXCEPTION 'CLUB_HORSE_EVENT: the entry was not paid by the loan' USING ERRCODE = '23514';
          END IF;
          v_done := true;
          v_waiting := NULL;
          v_joined := v_joined || jsonb_build_object('club_id', s.club_id, 'tournament_id', t.id, 'horse_id', h.horse_id, 'entry', t.charge);
          EXIT;
        EXCEPTION WHEN OTHERS THEN
          v_err := SQLERRM;
          v_refused := v_refused || jsonb_build_object('club_id', s.club_id, 'tournament_id', t.id, 'horse_id', h.horse_id, 'error', left(v_err, 200));
          IF v_err ~ 'Reserved For Open Game Rounds' THEN v_waiting := 'bank'; EXIT; END IF;
          -- Only what is about this one Horse is worth asking another about.
          IF v_err !~ 'FOUR TABLE LIMIT|horse_tournament_reservation_budget|horse_already_has_a_way_in|not paid by the loan|HORSE_' THEN v_waiting := NULL; EXIT; END IF;
        END;
      END LOOP;
    END LOOP;
    IF v_done OR v_waiting IS NOT NULL THEN
      UPDATE smarter_private.club_horse_settings SET events_waiting_for = v_waiting, events_waiting_at = CASE WHEN v_waiting IS NOT NULL THEN clock_timestamp() END
       WHERE club_id = s.club_id AND (events_waiting_for IS DISTINCT FROM v_waiting OR v_waiting IS NOT NULL);
    END IF;
  END LOOP;
  RETURN jsonb_build_object('joined', v_joined, 'left', v_left, 'refused', v_refused);
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.club_horse_lent_for(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horse_event_unstarted(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horse_event_over(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horse_events_stage_includes(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horse_lend(uuid, uuid, uuid, numeric, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horse_bank(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horse_credited(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horses_leave_events(uuid, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horses_stop(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horses_state(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horse_events_follow_owner() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horse_events_stage_moved() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_club_horses_set_events(uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_club_horses_set_events(uuid, boolean) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_club_horses_arrive_at_events(uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_club_horses_arrive_at_events(uuid[]) TO service_role;

-- probes
COMMIT;
