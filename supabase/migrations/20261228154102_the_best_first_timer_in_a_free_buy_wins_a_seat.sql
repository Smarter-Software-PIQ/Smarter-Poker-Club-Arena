-- The best finish by a Mystery Bounty first-timer in each daytime Free Buy wins
-- a seat in that night's guaranteed Mystery Bounty (owner, December 28, 2026:
-- "FULLY BUILD, FIX AND ENHANCE ALL OF THESE", the list saying "offer one or
-- two Mystery Bounty seats a night as Free Buy prizes").
--
-- WHY: on December 28, 151 of the 230 people who played a tournament in 60 days
-- held less than 15 chips. The event costs 25 since January 1, 2027 (20270101165646).
-- The Free Buy is the one game they can enter, and nothing led from it to the
-- Mystery Bounty.
--
-- WHO: of a Free Buy that started between 11 AM and 6 PM Chicago and is
-- finished, the highest finisher who has never played a guaranteed Mystery
-- Bounty and is not already in tonight's. A Horse finishing there wins it on
-- the same terms. Once ever for each player, and never an excluded, cooling
-- off, test or chip-dumping account, or a second account on a winner's device.
-- WHAT: a ticket bound to that one event (tournament_ticket_entry_targets, the
-- cashier's Send Ticket shape), so the event's own Register button uses it and
-- it cannot be turned into chips first. If the event closes with it unused the
-- existing closing rule pays its value.
-- MONEY: at most two a night, each the event's own price (25 since January 1), from the Midway
-- Union promo wallet, refused below the promo reserve. Wallet, escrow, ticket
-- and receipts move in one transaction, once for each Free Buy (primary key).
-- PLAY-THROUGH: a promo ticket carries it (owner, November 15, 2026). The grant
-- is made when the ticket is used and THIS TICKET pays the whole entry, as a
-- promo wallet's ticket has since 20261220060846: otherwise the winner's own
-- chips would pay and the seat's price of his balance would become promo chips.
-- TOGETHER: two runs at one moment wait on one lock, and the Free Buy, the player and the ticket are unique.
-- MESSAGES: the winner's own ticket notice and nothing else.
-- LOCKS: no existing table is altered. Reads: 0.7 s on production, December 28.
--
-- @replaces-md5: public.fn_ca_use_cashier_entry_ticket(uuid,uuid,uuid)=55f6da4fdfcf969770019086ca6c969e
-- @replaces-md5: public.fn_ca_union_promo_ticket_play_through()=6ff0ed9a3f9bbc5bcbb7d2750f6c4551
-- @live-proof: SELECT to_regclass('smarter_private.mystery_bounty_seats_won') IS NOT NULL AND md5(pg_get_functiondef('public.fn_ca_use_cashier_entry_ticket(uuid,uuid,uuid)'::regprocedure)) = 'af1dcf21ed3f39e81a3adaeff0208b61' AND md5(pg_get_functiondef('public.fn_ca_union_promo_ticket_play_through()'::regprocedure)) = '16d4eeed0cf2b51a1cca3e8545a5d67c' AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'mystery-bounty-first-timer-seat' AND active)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE TABLE smarter_private.mystery_bounty_seats_won (
  free_buy_id uuid PRIMARY KEY,
  user_id uuid NOT NULL UNIQUE,
  event_id uuid NOT NULL,
  ticket_id uuid NOT NULL UNIQUE,
  club_id uuid NOT NULL,
  union_id uuid NOT NULL,
  place integer NOT NULL,
  value numeric NOT NULL CHECK (value > 0),
  won_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE smarter_private.mystery_bounty_seats_won ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.mystery_bounty_seats_won FROM PUBLIC, anon, authenticated;

-- Every guaranteed Mystery Bounty started before the moment named. Read once and
-- matched on (tournament_id, user_id): 0.7 s for a whole field on production,
-- where reading each player's history took 10.5 s.
CREATE OR REPLACE FUNCTION smarter_private.mystery_bounty_events(p_before timestamptz)
 RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT COALESCE(array_agg(t.id), '{}') FROM public.tournaments t
   WHERE t.is_mystery_bounty AND t.free_buy IS NOT TRUE AND t.guaranteed_prize > 0
     AND t.status <> 'CANCELLED' AND t.start_time < p_before
$function$;

REVOKE ALL ON FUNCTION smarter_private.mystery_bounty_events(timestamptz) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION smarter_private.award_mystery_bounty_seats(p_now timestamptz DEFAULT now())
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_actor constant uuid := '2d1cd6c3-5700-4af9-a271-d4863fdab20d';
  v_today date := (p_now AT TIME ZONE 'America/Chicago')::date;
  v_event record;
  v_state jsonb;
  v_price numeric;
  v_played uuid[];
  v_free record;
  v_winner record;
  v_found boolean;
  v_ticket uuid;
  v_after numeric;
  v_context jsonb;
  v_setting text;
  v_won integer := 0;
  v_tonight integer;
BEGIN
  -- After the Midday one, and after the Afternoon one at each hour the event still takes entries.
  IF extract(hour FROM p_now AT TIME ZONE 'America/Chicago') NOT IN (15, 19, 20, 21) THEN RETURN 0; END IF;
  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN RETURN 0; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('mystery-bounty-seats', 0));

  SELECT t.id, t.union_id, regexp_replace(t.name, '\s*\([^)]*\)\s*$', '') AS name,
         trim(to_char(t.start_time AT TIME ZONE 'America/Chicago', 'FMHH12:MI AM')) AS at
    INTO v_event
    FROM public.tournaments t
   WHERE t.is_mystery_bounty AND t.free_buy IS NOT TRUE AND t.guaranteed_prize > 0 AND t.union_id IS NOT NULL
     AND t.start_time > p_now - interval '7 hours' AND t.start_time < p_now + interval '7 hours'
     AND (t.start_time AT TIME ZONE 'America/Chicago')::date = v_today
     AND t.status IN ('ANNOUNCED', 'REGISTERING', 'RUNNING')
   ORDER BY t.guaranteed_prize DESC, t.start_time LIMIT 1;
  IF NOT FOUND THEN RETURN 0; END IF;
  v_state := public.fn_ca_cashier_ticket_target_state(v_event.id);
  IF (v_state ->> 'ok') IS DISTINCT FROM 'true' THEN RETURN 0; END IF;
  v_price := (v_state ->> 'price')::numeric;
  v_played := smarter_private.mystery_bounty_events(p_now) || v_event.id;
  -- Counted after the lock above, so a second run started at the same moment sees the first one's seats.
  SELECT count(*) INTO v_tonight FROM smarter_private.mystery_bounty_seats_won w WHERE w.event_id = v_event.id;

  FOR v_free IN
    SELECT f.id, regexp_replace(f.name, '\s*\([^)]*\)\s*$', '') AS name
      FROM public.tournaments f
     WHERE f.free_buy AND f.status = 'COMPLETED' AND f.union_id = v_event.union_id
       AND f.start_time > p_now - interval '12 hours' AND f.start_time < p_now
       AND (f.start_time AT TIME ZONE 'America/Chicago')::date = v_today
       AND extract(hour FROM f.start_time AT TIME ZONE 'America/Chicago') BETWEEN 11 AND 17
       AND NOT EXISTS (SELECT 1 FROM smarter_private.mystery_bounty_seats_won w WHERE w.free_buy_id = f.id)
     ORDER BY f.start_time
  LOOP
    EXIT WHEN v_tonight + v_won >= 2; -- two a night, however many daytime Free Buys ran
    -- The first-timers, best finish first: 10 to 14 in a field of 400. The
    -- account checks run on one at a time, and stop at the winner: asked of the
    -- whole field at once they took 13 s for four Free Buys on production.
    v_found := false;
    FOR v_winner IN
      SELECT tp.user_id, tp.club_id, tp.position AS place
        FROM public.tournament_players tp
       WHERE tp.tournament_id = v_free.id AND tp.position > 0 AND tp.club_id IS NOT NULL AND tp.user_id <> v_actor
         AND NOT EXISTS (SELECT 1 FROM public.tournament_players a
                          WHERE a.user_id = tp.user_id AND a.tournament_id = ANY (v_played))
         AND NOT EXISTS (SELECT 1 FROM smarter_private.mystery_bounty_seats_won w WHERE w.user_id = tp.user_id)
       ORDER BY tp.position
    LOOP
      v_found := NOT EXISTS (SELECT 1 FROM public.anti_cheat_device_sightings mine
                               JOIN public.anti_cheat_device_sightings other
                                 ON other.device_id = mine.device_id AND other.user_id <> mine.user_id
                               JOIN smarter_private.mystery_bounty_seats_won w ON w.user_id = other.user_id
                              WHERE mine.user_id = v_winner.user_id)
        AND NOT EXISTS (SELECT 1 FROM public.responsible_gaming_limits x WHERE x.user_id = v_winner.user_id
                          AND (x.self_excluded_until > p_now OR x.cooling_off_until > p_now))
        AND NOT public.fn_ca_is_cert_account(v_winner.user_id) AND NOT public.fn_ca_is_fixture_account(v_winner.user_id)
        AND NOT smarter_private.bankroll_challenge_has_chip_dumping(v_winner.user_id)
        AND EXISTS (SELECT 1 FROM public.club_members m WHERE m.user_id = v_winner.user_id AND m.club_id = v_winner.club_id
                      AND m.status IN ('active', 'approved') AND COALESCE(m.is_active, true))
        AND public.fn_ca_cashier_ticket_target_in_club(v_event.id, v_winner.club_id)
        AND public.fn_tournament_club_for_user(v_winner.user_id, v_event.id, v_winner.club_id) IS NOT DISTINCT FROM v_winner.club_id;
      EXIT WHEN v_found;
    END LOOP;
    CONTINUE WHEN NOT v_found;

    v_ticket := gen_random_uuid();
    PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:' || v_winner.club_id::text, 0));
    PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || v_winner.club_id::text, 0));
    INSERT INTO smarter_private.mystery_bounty_seats_won
      (free_buy_id, user_id, event_id, ticket_id, club_id, union_id, place, value)
    VALUES (v_free.id, v_winner.user_id, v_event.id, v_ticket, v_winner.club_id, v_event.union_id, v_winner.place, v_price);

    SELECT jsonb_object_agg(k, COALESCE(current_setting(k, true), '')) INTO v_context
      FROM unnest(ARRAY['app.ledger_category', 'app.ledger_counterparty', 'app.ledger_counterparty_entity',
        'app.ledger_counterparty_label', 'app.ledger_tournament', 'app.ledger_autoledger_club_id',
        'app.ledger_autoskip_union_wallets']) settings(k);
    PERFORM set_config('app.ledger_tournament', '', true);
    PERFORM set_config('app.ledger_category', 'ticket_issue', true);
    PERFORM set_config('app.ledger_counterparty', 'escrow', true);
    PERFORM set_config('app.ledger_counterparty_entity', v_ticket::text, true);
    PERFORM set_config('app.ledger_counterparty_label', '', true);
    PERFORM set_config('app.ledger_autoledger_club_id', v_winner.club_id::text, true);
    PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);
    UPDATE public.union_wallets
       SET promo_wallet = promo_wallet - v_price, updated_at = now()
     WHERE union_id = v_event.union_id
       AND promo_wallet - v_price >= GREATEST(0, COALESCE(public.fn_sp_setting('kings_club_ad_offer_min_promo_wallet', 5000), 5000))
     RETURNING round(promo_wallet, 2) INTO v_after;
    FOR v_setting IN SELECT jsonb_object_keys(v_context) LOOP
      PERFORM set_config(v_setting, v_context ->> v_setting, true);
    END LOOP;
    IF v_after IS NULL THEN
      RAISE EXCEPTION 'the promo wallet cannot fund a Mystery Bounty seat of % above its reserve', v_price;
    END IF;

    -- Stored first under the ticket notice's own id, so the ticket's generic
    -- "Sent You A 100 Chip Ticket" is not written on top of it.
    INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
    VALUES (smarter_private.notification_producer_id('ticket-received', v_ticket::text), v_winner.user_id, 'ticket_received',
      'You Won A Seat In Tonight''s Mystery Bounty',
      'The Best First-Timer Finish In The ' || v_free.name || ' Was Yours. Your Seat In The ' || v_event.name || ' At '
        || v_event.at || ' CT Is Paid For. Tap To Register.',
      '/hub/club-arena/tournaments/' || v_event.id, '/hub/club-arena/tournaments/' || v_event.id,
      jsonb_build_object('ticket_id', v_ticket, 'club_id', v_winner.club_id, 'value', v_price,
                         'tournament_id', v_event.id, 'source', 'mystery_bounty_seat'));

    INSERT INTO public.tournament_tickets (id, club_id, issued_by, holder_id, value, note, redemption_mode)
    VALUES (v_ticket, v_winner.club_id, v_actor, v_winner.user_id, v_price,
            left('Entry Ticket: ' || v_event.name || ' (Best First-Timer, ' || v_free.name || ')', 300), 'wallet_chips');
    INSERT INTO public.tournament_ticket_entry_targets
      (ticket_id, tournament_id, club_id, issued_by, holder_id, value, entry_prize, entry_bounty, entry_fee, idempotency_key)
    VALUES (v_ticket, v_event.id, v_winner.club_id, v_actor, v_winner.user_id, v_price,
            (v_state ->> 'entry_prize')::numeric, (v_state ->> 'entry_bounty')::numeric, (v_state ->> 'entry_fee')::numeric,
            'mystery-bounty-seat:' || v_free.id);
    INSERT INTO public.chip_transactions (club_id, from_user_id, to_user_id, amount, transaction_type, notes, metadata)
    VALUES (v_winner.club_id, v_actor, v_winner.user_id, v_price, 'tournament_ticket_issue',
            'Mystery Bounty Seat Won In The ' || v_free.name,
            jsonb_build_object('op_id', v_free.id, 'idempotency_key', 'mystery-bounty-seat:' || v_free.id,
              'funding_source', 'union_promo_wallet', 'source_kind', 'union', 'source_id', v_event.union_id,
              'destination', 'tournament_ticket', 'ticket_id', v_ticket, 'escrow_entity_id', v_ticket,
              'target_tournament_id', v_event.id, 'free_buy_id', v_free.id,
              'play_through_subject', true, 'promo_chip_play', true, 'source_after', v_after));
    INSERT INTO public.union_wallet_transactions (union_id, club_id, wallet, direction, amount, balance_after, tx_type, notes, created_by)
    VALUES (v_event.union_id, v_winner.club_id, 'promo_wallet', 'debit', v_price, v_after, 'promo_ticket_disbursement',
            'Mystery Bounty Seat Won In The ' || v_free.name || ' (' || v_ticket || ')', NULL);
    v_won := v_won + 1;
  END LOOP;
  RETURN v_won;
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.award_mystery_bounty_seats(timestamptz) FROM PUBLIC, anon, authenticated;

DO $patch$
DECLARE d text;
BEGIN
  -- The grant, whichever way the ticket is spent: on its entry or at the close.
  d := pg_get_functiondef('public.fn_ca_union_promo_ticket_play_through()'::regprocedure);
  IF md5(d) <> '6ff0ed9a3f9bbc5bcbb7d2750f6c4551' THEN RAISE EXCEPTION 'unexpected fn_ca_union_promo_ticket_play_through preimage'; END IF;
  d := replace(d, $old$     LIMIT 1;

    IF v_union_id IS NOT NULL THEN$old$, $new$     LIMIT 1;
    -- 20261228154102: a Mystery Bounty seat won in a Free Buy.
    IF v_union_id IS NULL THEN
      SELECT w.union_id INTO v_union_id FROM smarter_private.mystery_bounty_seats_won w WHERE w.ticket_id = NEW.id;
      v_seat := v_union_id IS NOT NULL;
    END IF;

    IF v_union_id IS NOT NULL THEN$new$);
  d := replace(d, $old$  v_redeem_ledger_id uuid;
BEGIN$old$, $new$  v_redeem_ledger_id uuid;
  v_seat boolean := false;
BEGIN$new$);
  d := replace(d, $old$        'union_promo_ticket_redeem:' || NEW.id::text,$old$,
    $new$        CASE WHEN v_seat THEN 'promo_ticket_redeem:' ELSE 'union_promo_ticket_redeem:' END || NEW.id::text,$new$);
  EXECUTE d;
  IF md5(pg_get_functiondef('public.fn_ca_union_promo_ticket_play_through()'::regprocedure)) IS DISTINCT FROM '16d4eeed0cf2b51a1cca3e8545a5d67c' THEN
    RAISE EXCEPTION 'unexpected fn_ca_union_promo_ticket_play_through postimage';
  END IF;

  -- The entry is paid by that grant, not by the holder's own chips.
  d := pg_get_functiondef('public.fn_ca_use_cashier_entry_ticket(uuid,uuid,uuid)'::regprocedure);
  IF md5(d) <> '55f6da4fdfcf969770019086ca6c969e' THEN RAISE EXCEPTION 'unexpected fn_ca_use_cashier_entry_ticket preimage'; END IF;
  d := replace(d, $old$  v_grant uuid;
$old$, $new$  v_grant uuid;
  v_seat_won boolean := EXISTS (SELECT 1 FROM smarter_private.mystery_bounty_seats_won w WHERE w.ticket_id = p_ticket_id);
$new$);
  d := replace(d, $old$        'promo_chip_buy_in',v_issue.id IS NOT NULL,
        'ticket_issue_transaction_id'$old$, $new$        'promo_chip_buy_in',v_issue.id IS NOT NULL OR v_seat_won,
        'ticket_issue_transaction_id'$new$);
  d := replace(d, $old$    -- The receipt identifies this one grant during the synchronous ledger debit.$old$,
    $new$    -- 20261228154102: a seat won in a Free Buy. Its grant was made as the ticket was redeemed.
    IF v_seat_won THEN
      SELECT g.id INTO v_grant FROM public.ca_promo_play_through_grants g
       WHERE g.source_ref = 'promo_ticket_redeem:'||v_tk.id::text AND g.amount = v_tk.value AND g.user_id = v_uid;
      IF v_grant IS NULL THEN RAISE EXCEPTION 'missing_promo_ticket_grant'; END IF;
    END IF;

    -- The receipt identifies this one grant during the synchronous ledger debit.$new$);
  d := replace(d, $old$    'promo_chip_buy_in',v_issue.id IS NOT NULL,
    'wallet_chips_credited',0);$old$, $new$    'promo_chip_buy_in',v_issue.id IS NOT NULL OR v_seat_won,
    'wallet_chips_credited',0);$new$);
  EXECUTE d;
  IF md5(pg_get_functiondef('public.fn_ca_use_cashier_entry_ticket(uuid,uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'af1dcf21ed3f39e81a3adaeff0208b61' THEN
    RAISE EXCEPTION 'unexpected fn_ca_use_cashier_entry_ticket postimage';
  END IF;
END $patch$;

-- @probe-for: smarter_private.award_mystery_bounty_seats
DO $probe$
BEGIN
  -- 6 PM in Chicago: the clock check alone answers, and nothing moves.
  IF smarter_private.award_mystery_bounty_seats('2026-12-29 00:00+00') <> 0 THEN
    RAISE EXCEPTION 'a seat was awarded outside its hour';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_use_cashier_entry_ticket
DO $probe$
BEGIN
  -- No such event: its own answer, with the new seat lookup read on the way in.
  BEGIN
    IF (public.fn_ca_use_cashier_entry_ticket(gen_random_uuid(), gen_random_uuid(), gen_random_uuid()) ->> 'ok') <> 'false' THEN
      RAISE EXCEPTION 'an unknown event was entered';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- A schema-only copy holds no admission contract row; production does.
    IF SQLERRM <> 'MTT_ADMISSION_CONTRACT_MISSING_OR_UNKNOWN' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-exempt: public.fn_ca_union_promo_ticket_play_through a trigger that runs only as a funded ticket is redeemed; played on PostgreSQL in tests/a-free-buy-first-timer-wins-one-seat.pg.law.test.ts

-- periodic-work: the clock is the product: a prize drawn from the day's Free Buy results at 3:40 PM and 7:40 PM Chicago (8:40 and 9:40 PM when the Afternoon one runs long); nothing upstream failed or is being caught up.
DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule(
      'mystery-bounty-first-timer-seat',
      '40 0-3,20,21 * * *',
      $job$SET statement_timeout = '15s'; SET lock_timeout = '1s'; SELECT smarter_private.award_mystery_bounty_seats();$job$
    );
  END IF;
END
$cron$;

COMMIT;
