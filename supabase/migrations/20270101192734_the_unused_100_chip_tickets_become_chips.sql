-- 20270101192734_the_unused_100_chip_tickets_become_chips.sql
--
-- Owner, 2027-01-01 13:21 Chicago: "convert 100 chip tickets, into regular chips."
--
-- Every unused ticket of the 100 chip Mystery Bounty is paid to its holder, 100
-- chips each, in the club it was won in, from the ticket's own escrow. At 13:25
-- that was 86 tickets, 8,600 chips, in two clubs. Won between December 27 and
-- today; each holder won a satellite seat and could not use it there.
--
-- WHO. Read at install, not listed: a ticket spent on a 100 chip game before then
-- is already used, and a satellite that ends before then adds its winners. All or
-- nothing: one refusal rolls every payment back.
--
-- NOT COVERED. Satellites into tonight's cancelled 100 chip event still running
-- at install. Their winners are paid through the same door when they finish.
--
-- @already-made-whole-guard: a ticket is paid only while still issued, and the door refuses one whose escrow already has any redemption leg.
-- periodic-work: none added.
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.tournament_tickets k JOIN public.tournaments s ON s.id = k.source_satellite_id WHERE k.status = 'issued' AND k.value = 100 AND k.created_at < '2027-01-01 19:30:00+00' AND public.fn_ca_value_ticket_price_is_retired(k.id) AND public.fn_ca_satellite_value_ticket_marked(k.id))

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '11s';

DO $pay$
DECLARE
  v_id uuid;
  v_result jsonb;
  v_paid integer := 0;
  v_amount numeric := 0;
BEGIN
  FOR v_id IN
    SELECT k.id FROM public.tournament_tickets k
     WHERE k.status = 'issued' AND k.value = 100
       AND k.redemption_mode = 'tournament_entry_only'
       AND public.fn_ca_value_ticket_price_is_retired(k.id)
       AND public.fn_ca_satellite_value_ticket_marked(k.id)
     ORDER BY k.club_id, k.holder_id, k.id
  LOOP
    v_result := public.fn_ca_pay_retired_value_ticket_in_chips(v_id, 'owner order 2027-01-01');
    IF v_result->>'ok' IS DISTINCT FROM 'true' OR v_result->>'replayed' IS DISTINCT FROM 'false'
       OR (v_result->>'balance_after')::numeric - (v_result->>'balance_before')::numeric IS DISTINCT FROM 100 THEN
      RAISE EXCEPTION 'RETIRED_TICKET_REFUSED: %', v_result;
    END IF;
    v_paid := v_paid + 1;
    v_amount := v_amount + 100;
  END LOOP;
  IF v_paid > 150 THEN
    RAISE EXCEPTION 'RETIRED_TICKETS_ARE_MORE_THAN_EXPECTED: %', v_paid;
  END IF;
  RAISE NOTICE 'Paid % tickets, % chips', v_paid, v_amount;
END
$pay$;

COMMIT;
