-- 20270102171935_tonights_20_chip_bounty_returns_every_entry
--
-- TONIGHT'S 6:30 PM 20 CHIP BOUNTY IS REMOVED AND EVERY ENTRY COMES BACK.
--
-- Owner, 2027-01-02 11:14 to 11:15 Chicago. The calendar change is 20270102171755; this
-- file returns the entries already sold into tonight's event, which cannot be repriced
-- under its entrants (a sold entry's terms are immutable).
--
-- atomic_cancel_tournament pays every entry back in full, 20 chips each, to the club
-- wallet it was paid from, on the event's own immutable receipt. An entry won in a
-- satellite would come back as chips too; this event has none. Read from production
-- 2027-01-02 11:16 Chicago: four entrants, all horses, 20 chips each. A horse
-- is refunded as a person is. Whoever has entered by the time this installs is refunded
-- the same way: the file checks the count and the chips, not a list of names.
--
-- PROVED on production in one self-aborting DO block before it was written (CLAUDE.md 11.5).
--
-- periodic-work: none added.
-- @live-proof: EXISTS (SELECT 1 FROM public.tournaments t JOIN public.tournament_cancellation_receipts r ON r.tournament_id = t.id WHERE t.id = 'fa3411e2-2209-41af-9d25-0af0c13dcaf5' AND t.status = 'CANCELLED' AND r.total_refunded = 20 * r.refunded_count)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $refund$
DECLARE
  v_id constant uuid := 'fa3411e2-2209-41af-9d25-0af0c13dcaf5';
  v_event public.tournaments%ROWTYPE;
  v_players integer;
  v_receipt jsonb;
BEGIN
  SELECT * INTO v_event FROM public.tournaments WHERE id = v_id;
  IF NOT FOUND THEN RETURN; END IF;  -- a schema-only copy has no event
  IF v_event.name IS DISTINCT FROM '20 Chip Bounty (NLH)'
     OR v_event.status IS DISTINCT FROM 'REGISTERING' OR v_event.started_at IS NOT NULL
     OR v_event.start_time IS DISTINCT FROM '2027-01-03 00:30:00+00'::timestamptz
     OR v_event.buy_in_amount + v_event.buy_in_fee IS DISTINCT FROM 20 THEN
    RAISE EXCEPTION 'EVENING_EVENT_PREIMAGE_CHANGED: status=%, started=%', v_event.status, v_event.started_at;
  END IF;
  -- The calendar moved first, so the engine posts tonight's new event and not this one again.
  IF NOT EXISTS (SELECT 1 FROM public.tournament_schedules
                  WHERE id = '5f0c7a1e-3b64-4d0a-9c15-7e2d5a90c415' AND active AND start_times_utc = ARRAY['19:15']) THEN
    RAISE EXCEPTION 'EVENING_CALENDAR_IS_NOT_INSTALLED';
  END IF;
  SELECT count(*) INTO v_players FROM public.tournament_players WHERE tournament_id = v_id;

  -- The cancellation authority answers to the platform's service identity.
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  v_receipt := public.atomic_cancel_tournament(v_id, NULL);
  PERFORM set_config('request.jwt.claim.role', '', true);

  IF v_receipt->>'fully_settled' IS DISTINCT FROM 'true'
     OR (v_receipt->>'refunded_count')::integer IS DISTINCT FROM v_players
     OR (v_receipt->>'total_refunded')::numeric IS DISTINCT FROM 20 * v_players::numeric THEN
    RAISE EXCEPTION 'EVENING_REFUND_IS_NOT_EXACT: players=%, refunded=%, chips=%',
      v_players, v_receipt->>'refunded_count', v_receipt->>'total_refunded';
  END IF;
  RAISE NOTICE 'Returned % chips to % players', v_receipt->>'total_refunded', v_players;
END
$refund$;

COMMIT;
