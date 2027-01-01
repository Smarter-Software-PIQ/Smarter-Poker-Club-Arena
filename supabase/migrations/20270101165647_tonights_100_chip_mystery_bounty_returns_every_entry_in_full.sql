-- 20270101165647_tonights_100_chip_mystery_bounty_returns_every_entry_in_full
--
-- Owner, 2027-01-01 10:43 Chicago: today's 100 chip mystery bounty becomes a 25
-- chip event and "all the players that are currently registered, credit there
-- accounts with 75 chip refunds".
--
-- HOW 75 REACHES EACH PLAYER. A sold entry's terms are immutable
-- (fn_satellite_target_contract_is_immutable, tournament_refund_entitlements), so
-- the 100 chip event is not repriced under its entrants. It is cancelled through
-- the platform's own authority, atomic_cancel_tournament, which pays every entry
-- back in full: 100 chips to the club wallet on its receipt. 20270101165648 then
-- enters the same players in tonight's 25 chip event (a13891c5) for 25.
-- 100 back, 25 in: 75 more in the wallet and the seat kept.
--
-- Two files because one install has twelve seconds: in the rolled-back production
-- proof the cancellation took 4.9 s and the 47 entries 6.2 s.
--
-- PROVED 2027-01-01 10:54 Chicago in one self-aborting DO block (CLAUDE.md 11.5):
-- 47 players, all 47 satellite seats worth 100, 4,700 returned, 47 of 47 entered,
-- every wallet exactly +75.00. All 47 were horses, and a horse is refunded as a
-- person is.
--
-- Satellites already sold into this event keep their terms. Their winners are paid
-- the 100 chip seat in cash, which is what a satellite does when its target takes
-- no more entries (fn_ca_settle_satellite_cohort, 2026-10-12).
--
-- periodic-work: none added.
-- @live-proof: EXISTS (SELECT 1 FROM public.tournaments t JOIN public.tournament_cancellation_receipts r ON r.tournament_id = t.id WHERE t.id = 'e007ae00-47f1-4e01-8ad0-041d9654889a' AND t.status = 'CANCELLED' AND r.total_refunded = 100 * r.refunded_count)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $refund$
DECLARE
  v_old constant uuid := 'e007ae00-47f1-4e01-8ad0-041d9654889a';
  v_new constant uuid := 'a13891c5-ab84-4e9d-b6bb-8538afc9b9c5';
  v_event public.tournaments%ROWTYPE;
  v_players integer;
  v_receipt jsonb;
  v_rows integer;
BEGIN
  SELECT * INTO v_event FROM public.tournaments WHERE id = v_old;
  IF NOT FOUND THEN RETURN; END IF;  -- a schema-only copy has no event
  IF v_event.name IS DISTINCT FROM '100 Chip Mystery Bounty (NLH)'
     OR v_event.status IS DISTINCT FROM 'REGISTERING' OR v_event.started_at IS NOT NULL
     OR v_event.start_time IS DISTINCT FROM '2027-01-02 03:00:00+00'::timestamptz
     OR v_event.buy_in_amount + v_event.buy_in_fee IS DISTINCT FROM 100 THEN
    RAISE EXCEPTION 'MYSTERY_100_PREIMAGE_CHANGED: status=%, started=%', v_event.status, v_event.started_at;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tournaments t
                  WHERE t.id = v_new AND t.status = 'REGISTERING' AND t.start_time = v_event.start_time
                    AND t.name = '25 Chip Mystery Bounty (NLH)' AND t.buy_in_amount + t.buy_in_fee = 25
                    AND t.guaranteed_prize = 10000) THEN
    RAISE EXCEPTION 'MYSTERY_25_IS_NOT_POSTED';
  END IF;
  SELECT count(*) INTO v_players FROM public.tournament_players WHERE tournament_id = v_old;

  -- The cancellation authority answers to the platform's service identity.
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  v_receipt := public.atomic_cancel_tournament(v_old, NULL);
  PERFORM set_config('request.jwt.claim.role', '', true);

  IF v_receipt->>'fully_settled' IS DISTINCT FROM 'true'
     OR (v_receipt->>'refunded_count')::integer IS DISTINCT FROM v_players
     OR (v_receipt->>'total_refunded')::numeric IS DISTINCT FROM 100 * v_players::numeric THEN
    RAISE EXCEPTION 'MYSTERY_100_REFUND_IS_NOT_EXACT: players=%, refunded=%, chips=%',
      v_players, v_receipt->>'refunded_count', v_receipt->>'total_refunded';
  END IF;

  -- Tonight's 9:00 PM date belongs to the 25 chip event, so nothing posts a third.
  UPDATE public.tournament_schedule_spawns SET tournament_id = v_new
   WHERE spawn_key = 'a70c1028-2100-4000-9000-000000000001:2027-01-01:21:00' AND tournament_id = v_old;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'MYSTERY_DATE_CLAIM_CHANGED: %', v_rows;
  END IF;
  RAISE NOTICE 'Returned % chips to % players', v_receipt->>'total_refunded', v_players;
END
$refund$;

COMMIT;
