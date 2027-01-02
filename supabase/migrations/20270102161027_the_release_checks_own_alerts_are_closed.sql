-- 20270102161027_the_release_checks_own_alerts_are_closed.sql
--
-- THE RELEASE CHECKS' OWN ALERTS ARE CLOSED (2027-01-02).
--
-- WHAT WAS THERE. 13 of the 15 money alerts open on January 2 were one event of the release checks, "Cert RH
-- Guaranteed". It is made to close registration short, so each run filed "the house posted 2.3 toward its 5
-- guarantee" about itself. The resolver leaves that source open on purpose, because the engine would raise it
-- again after a restart.
--
-- THE CAUSE IS FIXED FIRST. The engine no longer files it for a club of the release checks (pull request 15915,
-- HorseOverlayGuard). This file merges only after that engine serves: it looks back twelve hours when it starts,
-- so the older one would raise the newest of these again.
--
-- WHAT THIS DOES. Closes, with a note, each open alert of that one source whose event belongs to a club owned by a
-- release check account, and is over with its escrow closed at zero. An alert about a real club is never touched,
-- and neither is one of an event that is still open. No chips, seats, entries or events are written.
--
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.financial_alerts a JOIN public.tournaments t ON t.id::text = a.context->>'tournament_id' JOIN public.clubs c ON c.id = t.club_id WHERE a.source = 'Tournament.guarantee_closed_with_house_money' AND a.resolved IS NOT TRUE AND a.created_at < '2027-01-02 16:00:00+00' AND public.fn_ca_is_fixture_account(c.owner_id))

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $close$
DECLARE
  v_closed integer;
BEGIN
  UPDATE public.financial_alerts a
     SET resolved = true, resolved_at = now(),
         resolution = 'Not about a real club: this event of the release checks is made to close short. It is over, '
           || 'everybody in it was paid and its escrow closed at zero. The engine no longer files this for a club of '
           || 'the release checks (pull request 15915). Migration 20270102161027'
    FROM public.tournaments t
    JOIN public.clubs c ON c.id = t.club_id
    JOIN public.tournament_escrow e ON e.tournament_id = t.id
   WHERE a.source = 'Tournament.guarantee_closed_with_house_money'
     AND a.resolved IS NOT TRUE
     AND t.id::text = a.context->>'tournament_id'
     AND t.status IN ('COMPLETED', 'CANCELLED')
     AND e.terminal_closed_at IS NOT NULL
     AND e.prize_balance = 0 AND e.bounty_balance = 0 AND e.fee_balance = 0
     AND public.fn_ca_is_fixture_account(c.owner_id);
  GET DIAGNOSTICS v_closed = ROW_COUNT;
  RAISE NOTICE 'release check alerts closed: %', v_closed;
END
$close$;

COMMIT;
