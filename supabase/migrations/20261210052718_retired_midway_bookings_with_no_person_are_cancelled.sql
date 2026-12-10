-- RETIRED MIDWAY BOOKINGS WITH NO PERSON ARE CANCELLED (2026-12-10).
--
-- 20261208074455 retired 131 Midway series and removed 10 weekday starts but
-- deliberately left every already-posted tournament in place. The scheduler
-- posts three days ahead, so retired series kept dealing horse-only paid MTTs
-- and satellites through Dec 10 (and the Sunday 200 Deep Stack, 25K GTD, Dec 13).
--
-- Every candidate is a future, not-started Midway union tournament that is not
-- a Free Buy, whose series is retired or whose weekday was removed. Each one is
-- routed through public.fn_ca_tournament_demand_gate_resolve, which takes the
-- cancellation lane, locks the row, refuses if any person is registered or any
-- active ticket targets it, and otherwise refunds through
-- public.atomic_cancel_tournament. Free Buys are never candidates.
--
-- periodic-work: none added.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '170s';

CREATE TABLE IF NOT EXISTS smarter_private.retired_booking_cancellations_20261210 (
  tournament_id uuid PRIMARY KEY,
  name text NOT NULL,
  start_time timestamptz NOT NULL,
  result jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON smarter_private.retired_booking_cancellations_20261210 FROM PUBLIC, anon, authenticated;

DO $cancel$
DECLARE
  r record;
  v_res jsonb;
BEGIN
  FOR r IN
    SELECT t.id, t.name, t.start_time
      FROM public.tournaments t
      JOIN public.tournament_schedules s ON s.id = t.schedule_id
     WHERE t.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
       AND t.start_time > now() + interval '10 minutes'
       AND t.status NOT IN ('CANCELLED','COMPLETED','RUNNING','FINISHED')
       AND t.started_at IS NULL
       AND coalesce(t.free_buy, false) = false
       AND (s.active = false
            OR NOT (extract(dow FROM t.start_time AT TIME ZONE 'America/Chicago')::int = ANY (s.days_of_week)))
     ORDER BY (t.satellite_target_id IS NULL), t.start_time   -- feeders before their targets
  LOOP
    BEGIN
      v_res := public.fn_ca_tournament_demand_gate_resolve(r.id, NULL);
    EXCEPTION WHEN OTHERS THEN
      v_res := jsonb_build_object('cancelled', false, 'error', SQLSTATE || ': ' || SQLERRM);
    END;
    INSERT INTO smarter_private.retired_booking_cancellations_20261210(tournament_id, name, start_time, result)
    VALUES (r.id, r.name, r.start_time, v_res)
    ON CONFLICT (tournament_id) DO UPDATE SET result = EXCLUDED.result, recorded_at = now();
  END LOOP;
END $cancel$;

COMMIT;