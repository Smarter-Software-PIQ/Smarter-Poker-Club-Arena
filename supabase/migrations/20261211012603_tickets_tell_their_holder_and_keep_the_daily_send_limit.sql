-- @install-window: daily-maintenance
-- @locks: public.tournament_tickets
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.tournament_tickets'::regclass AND tgname = 'zzb_ca_ticket_send_limit' AND NOT tgisinternal) AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.tournament_tickets'::regclass AND tgname = 'zzc_ca_ticket_tells_its_holder' AND NOT tgisinternal)
--
-- 20261211012603_tickets_tell_their_holder_and_keep_the_daily_send_limit.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- EVERY NEW TICKET TELLS ITS HOLDER, AND A CASHIER TICKET KEEPS THE OWNER'S
-- DAILY LIMIT (Dan, 2026-12-10). Second half of
-- 20261211012558_cashier_ticket_book_cancel_reason_and_daily_send_limit, which
-- must be installed first (it is an ordinary install and lands at merge); it
-- holds both trigger functions. This file only attaches them.
--
-- WHAT WAS WRONG: a ticket arrived in silence. TheRake held a 35.00 Cashier
-- Ticket for six hours on 2026-12-10 without knowing it was there. And no
-- limit stopped an agent sending tickets without end.
--
-- WHY A TRIGGER: tickets are issued by eight different functions (cashier
-- value tickets, agent tickets, event tickets, promo tickets, satellite
-- awards, returned entitlements). A trigger on the one table they all write
-- is the single place that cannot be missed by the next door someone adds.
--
-- WHY THE DAILY WINDOW: CREATE TRIGGER takes SHARE ROW EXCLUSIVE on
-- public.tournament_tickets, which every ticket send, redeem and tournament
-- registration with a ticket writes (CLAUDE.md section 2 rules 9 and 10).
--
-- WHAT A USER OR ROOM WILL NOTICE: a "Ticket Received" notification for every
-- new ticket, and, in a club whose owner set a daily ticket limit, a sender
-- past it is refused that one ticket. Nothing here moves a chip.
-- periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='5s';

DO $preimage$
BEGIN
  IF to_regprocedure('public.fn_ca_ticket_send_limit_guard()') IS NULL
     OR to_regprocedure('public.fn_ca_ticket_tells_its_holder()') IS NULL
     OR to_regclass('public.ca_club_ticket_send_limits') IS NULL THEN
    RAISE EXCEPTION 'TICKET_TRIGGERS_PRECONDITION: 20261211012558 is not installed';
  END IF;
END
$preimage$;

DROP TRIGGER IF EXISTS zzb_ca_ticket_send_limit ON public.tournament_tickets;
CREATE TRIGGER zzb_ca_ticket_send_limit
  BEFORE INSERT ON public.tournament_tickets
  FOR EACH ROW EXECUTE FUNCTION public.fn_ca_ticket_send_limit_guard();

DROP TRIGGER IF EXISTS zzc_ca_ticket_tells_its_holder ON public.tournament_tickets;
CREATE TRIGGER zzc_ca_ticket_tells_its_holder
  AFTER INSERT ON public.tournament_tickets
  FOR EACH ROW EXECUTE FUNCTION public.fn_ca_ticket_tells_its_holder();

COMMIT;
