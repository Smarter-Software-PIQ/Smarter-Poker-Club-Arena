-- A PRICE CHANGE NEVER STRANDS A SATELLITE TICKET (owner order, 2027-01-01).
--
-- WHAT WAS WRONG. A satellite winner who could not take a seat holds a ticket good
-- for an entry of exactly the same price. When the 100 chip Mystery Bounty became
-- 25 chips, 91 tickets were left with no scheduled event to enter. It had happened
-- before, unseen: three 75 chip tickets from the Sunday Funday High Roller PKO have
-- had nowhere to go since that event was switched off.
--
-- CAUSE. Nothing connected a schedule's price to the tickets sold against it, and
-- the payment door of 20270101192732 recognised one event by its name.
--
-- FIX.
-- 1. fn_ca_value_ticket_price_is_retired now states the rule instead of a name: a
--    ticket from a union-run event whose price no active scheduled event of that
--    union charges. An event already posted at the old price does not count: it
--    would take the ticket today and strand it tomorrow, so the payment door no
--    longer waits for it to close. Spins and heads-up games are not scheduled, and
--    no satellite ticket has ever entered one.
-- 2. A schedule whose price changes, that is switched off or that is deleted is
--    refused at commit while it would leave such a ticket unpaid. The change can
--    pay them itself, in the same transaction, through
--    fn_ca_pay_retired_value_ticket_in_chips.
-- 3. The tickets already stranded are paid here, 100 and 75 chips each.
--
-- While an event still charges the price, its tickets stay reusable and are never
-- paid in chips (owner, 2026-10-29).
--
-- @already-made-whole-guard: a ticket is paid only while still issued, and the door refuses one whose escrow already has any redemption leg.
-- periodic-work: none added.
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.tournament_schedules'::regclass AND tgname = 'zz_a_price_change_never_strands_a_ticket' AND tgdeferrable)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '11s';

CREATE OR REPLACE FUNCTION public.fn_ca_value_ticket_price_is_retired(p_ticket_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.tournament_tickets tk
      JOIN public.tournaments t ON t.id = tk.source_tournament_id
     WHERE tk.id = p_ticket_id
       AND t.club_id = t.union_id  -- run by the union itself, never one club's own event
       AND NOT EXISTS (
         SELECT 1 FROM public.tournament_schedules s
          WHERE s.union_id = t.union_id AND s.active
            AND s.config->>'buyIn' ~ '^[0-9]+(\.[0-9]+)?$'
            AND (s.config->>'buyIn')::numeric = tk.value));
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_value_ticket_price_is_retired(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_value_ticket_price_is_retired(uuid) TO service_role;

-- The door and the ticket guard stop waiting for the old event to close.
DO $patch$
DECLARE
  v_fn regprocedure;
  v_cut text;
  v_src text;
  v_meta text;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'public.fn_ca_pay_retired_value_ticket_in_chips(uuid,text)'::regprocedure,
    'public.fn_ca_satellite_entry_ticket_is_guarded()'::regprocedure]
  LOOP
    v_cut := CASE WHEN v_fn = 'public.fn_ca_satellite_entry_ticket_is_guarded()'::regprocedure THEN
$a$         AND public.fn_ca_value_ticket_price_is_retired(OLD.id)
         AND public.fn_ca_satellite_ticket_target_is_closed(OLD.source_tournament_id)
$a$ ELSE
$b$  IF NOT public.fn_ca_satellite_ticket_target_is_closed(v_tk.source_tournament_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'target_still_admits', 'ticket_id', v_tk.id);
  END IF;
$b$ END;
    SELECT p.prosrc, format('%s|%s|%s|%s|%s', p.proowner::regrole, p.proacl, p.proconfig, p.prosecdef, p.provolatile)
      INTO v_src, v_meta FROM pg_proc p WHERE p.oid = v_fn;
    IF (length(v_src) - length(replace(v_src, v_cut, ''))) / length(v_cut) <> 1 THEN
      RAISE EXCEPTION 'RETIRED_TICKET_ANCHOR_CHANGED: %', v_fn;
    END IF;
    v_src := replace(v_src, v_cut, CASE WHEN v_fn = 'public.fn_ca_satellite_entry_ticket_is_guarded()'::regprocedure
      THEN '         AND public.fn_ca_value_ticket_price_is_retired(OLD.id)' || chr(10) ELSE '' END);
    EXECUTE replace(pg_get_functiondef(v_fn), (SELECT p.prosrc FROM pg_proc p WHERE p.oid = v_fn), v_src);
    IF NOT EXISTS (
      SELECT 1 FROM pg_proc p WHERE p.oid = v_fn AND p.prosrc = v_src
         AND format('%s|%s|%s|%s|%s', p.proowner::regrole, p.proacl, p.proconfig, p.prosecdef, p.provolatile) = v_meta
    ) THEN
      RAISE EXCEPTION 'RETIRED_TICKET_PATCH_DID_NOT_LAND: %', v_fn;
    END IF;
  END LOOP;
END
$patch$;

CREATE FUNCTION smarter_private.fn_ca_a_price_change_never_strands_a_ticket()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_price numeric;
  v_tickets integer;
BEGIN
  IF OLD.active IS NOT TRUE
     OR COALESCE(OLD.config->>'buyIn', '') !~ '^[0-9]+(\.[0-9]+)?$' THEN
    RETURN NULL;
  END IF;
  v_price := (OLD.config->>'buyIn')::numeric;
  SELECT count(*) INTO v_tickets
    FROM public.tournament_tickets tk
    JOIN public.tournaments t ON t.id = tk.source_tournament_id
   WHERE tk.status = 'issued' AND tk.redemption_mode = 'tournament_entry_only'
     AND tk.value = v_price AND t.union_id = OLD.union_id
     AND public.fn_ca_satellite_value_ticket_marked(tk.id)
     AND public.fn_ca_value_ticket_price_is_retired(tk.id);
  IF v_tickets > 0 THEN
    RAISE EXCEPTION 'TICKETS_WOULD_HAVE_NO_EVENT: % unused tickets at % have no other event to enter', v_tickets, v_price
      USING ERRCODE = '23514',
            HINT = 'Pay them in this same transaction with fn_ca_pay_retired_value_ticket_in_chips, or keep an event at that price.';
  END IF;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_a_price_change_never_strands_a_ticket() FROM PUBLIC, anon, authenticated;

CREATE CONSTRAINT TRIGGER zz_a_price_change_never_strands_a_ticket
  AFTER UPDATE OR DELETE ON public.tournament_schedules
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION smarter_private.fn_ca_a_price_change_never_strands_a_ticket();

-- Fires the guard once on a scratch copy of the table, then undoes it: a price that
-- a live schedule still charges strands nobody and passes.
-- @probe-for: smarter_private.fn_ca_a_price_change_never_strands_a_ticket
DO $probe$
BEGIN
  CREATE TEMP TABLE price_change_probe ON COMMIT DROP AS
    SELECT id, union_id, club_id, name, active, config FROM public.tournament_schedules WHERE false;
  CREATE TRIGGER probe AFTER UPDATE OR DELETE ON price_change_probe
    FOR EACH ROW EXECUTE FUNCTION smarter_private.fn_ca_a_price_change_never_strands_a_ticket();
  INSERT INTO price_change_probe (id, union_id, club_id, name, active, config)
    SELECT gen_random_uuid(), x.u, x.u, 'probe', true,
           jsonb_build_object('buyIn', COALESCE((SELECT min((s.config->>'buyIn')::numeric)
             FROM public.tournament_schedules s WHERE s.active AND s.union_id = x.u
              AND s.config->>'buyIn' ~ '^[1-9][0-9]*$'), 1))
      FROM (SELECT COALESCE((SELECT s.union_id FROM public.tournament_schedules s
             WHERE s.active AND s.union_id IS NOT NULL LIMIT 1), gen_random_uuid()) AS u) x;
  UPDATE price_change_probe SET active = false WHERE true;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $pay$
DECLARE
  v_id uuid;
  v_result jsonb;
  v_paid integer := 0;
  v_amount numeric := 0;
BEGIN
  FOR v_id IN
    SELECT k.id FROM public.tournament_tickets k
     WHERE k.status = 'issued' AND k.redemption_mode = 'tournament_entry_only'
       AND public.fn_ca_value_ticket_price_is_retired(k.id)
       AND public.fn_ca_satellite_value_ticket_marked(k.id)
     ORDER BY k.club_id, k.holder_id, k.id
  LOOP
    v_result := public.fn_ca_pay_retired_value_ticket_in_chips(v_id, 'owner order 2027-01-01');
    IF v_result->>'ok' IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'RETIRED_TICKET_REFUSED: %', v_result;
    END IF;
    v_paid := v_paid + 1;
    v_amount := v_amount + (v_result->>'amount')::numeric;
  END LOOP;
  IF v_paid > 60 OR v_amount > 6000 THEN
    RAISE EXCEPTION 'RETIRED_TICKETS_ARE_MORE_THAN_EXPECTED: %, % chips', v_paid, v_amount;
  END IF;
  RAISE NOTICE 'Paid % tickets, % chips', v_paid, v_amount;
END
$pay$;

COMMIT;
