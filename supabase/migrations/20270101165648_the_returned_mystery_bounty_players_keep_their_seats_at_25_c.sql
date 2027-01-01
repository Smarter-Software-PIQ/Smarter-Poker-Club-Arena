-- 20270101165648_the_returned_mystery_bounty_players_keep_their_seats_at_25_c
--
-- Second half of 20270101165647. The players that file paid 100 chips back to are
-- entered in tonight's 25 chip Mystery Bounty (a13891c5) for 25, so each ends 75
-- chips up with the seat they held (owner, 2027-01-01 10:43 Chicago).
--
-- WHO. Exactly the refund lines on the cancellation receipt, read from the row.
--
-- THE DOOR. A horse enters through its own registration core, one step inside
-- fn_register_horse_for_tournament. That outer step holds two rules about a horse
-- CHOOSING to buy early: paid entries one hour ahead, and at most four open
-- promises. These players already held a seat in this event, sold through its
-- satellites; the owner's order keeps it at the new price. Charge, pools, fee,
-- escrow and receipts are all the core's own.
--
-- A person's wallet is never charged without that person. None was registered when
-- this was written; one who was by the time it ran keeps the full 100 returned and
-- can enter at 25. The notice at the end counts them.
--
-- periodic-work: none added.
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.tournament_cancellation_receipts r CROSS JOIN LATERAL jsonb_array_elements(r.receipt->'refunds') f JOIN public.profiles h ON h.id = (f->>'user_id')::uuid AND h.is_horse WHERE r.tournament_id = 'e007ae00-47f1-4e01-8ad0-041d9654889a' AND NOT EXISTS (SELECT 1 FROM public.tournament_players p WHERE p.tournament_id = 'a13891c5-ab84-4e9d-b6bb-8538afc9b9c5' AND p.user_id = h.id))

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '11s';

DO $seats$
DECLARE
  v_old constant uuid := 'e007ae00-47f1-4e01-8ad0-041d9654889a';
  v_new constant uuid := 'a13891c5-ab84-4e9d-b6bb-8538afc9b9c5';
  v_receipt jsonb;
  v_result jsonb;
  v_entered integer := 0;
  v_people integer := 0;
  r record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.tournaments WHERE id = v_old) THEN RETURN; END IF;
  SELECT c.receipt INTO v_receipt FROM public.tournament_cancellation_receipts c WHERE c.tournament_id = v_old;
  IF v_receipt IS NULL OR v_receipt->>'fully_settled' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'MYSTERY_100_WAS_NOT_RETURNED_FIRST';
  END IF;

  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  FOR r IN
    SELECT (f->>'user_id')::uuid AS user_id, sum((f->>'amount_paid_now')::numeric) AS returned,
           coalesce(bool_or(h.is_horse), false) AS is_horse
      FROM jsonb_array_elements(v_receipt->'refunds') f
      LEFT JOIN public.profiles h ON h.id = (f->>'user_id')::uuid
     GROUP BY 1 ORDER BY 1
  LOOP
    IF r.returned IS DISTINCT FROM 100 THEN
      RAISE EXCEPTION 'MYSTERY_100_REFUND_LINE_IS_NOT_100: % %', r.user_id, r.returned;
    END IF;
    IF NOT r.is_horse THEN
      v_people := v_people + 1;
      CONTINUE;
    END IF;
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.tournament_players p
                           WHERE p.tournament_id = v_new AND p.user_id = r.user_id);
    v_result := public.fn_register_horse_for_tournament_before_terminal_gate(v_new, r.user_id, true);
    IF v_result->>'ok' IS DISTINCT FROM 'true' OR (v_result->>'cost')::numeric IS DISTINCT FROM 25 THEN
      RAISE EXCEPTION 'MYSTERY_25_ENTRY_REFUSED: % %', r.user_id, v_result;
    END IF;
    v_entered := v_entered + 1;
  END LOOP;
  PERFORM set_config('request.jwt.claim.role', '', true);
  RAISE NOTICE 'Entered % at 25 chips; % people keep the full 100', v_entered, v_people;
END
$seats$;

COMMIT;
