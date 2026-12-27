-- 20261227192352_a_record_signal_travels_one_road.sql
--
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.ca_private_record_transport_state WHERE supabase_enabled) AND (NOT EXISTS (SELECT 1 FROM public.ca_private_record_transport_state WHERE singleton) OR public.fn_private_record_transport_ready())
--
-- A RECORD SIGNAL TRAVELS ONE ROAD (2026-12-27).
--
-- "This player's record changed" has gone out twice since 20261019152515: as a
-- NOTIFY that the engine and the record gateway pass to open pages, and as a
-- stored Supabase Broadcast row kept until the first road was proven. Both are
-- written inside the hand save. Measured on production December 27: the row
-- costs 1.31 ms and the NOTIFY 0.013 ms, and nine seated players mean 33 of
-- them, about 31 ms of a save that averages 140 ms. At 8 PM on December 26,
-- when hands started late, 319,000 rows were written in the hour.
--
-- The first road is proven: its listener has held one connection since
-- December 26 through every engine swap, open pages made 1.26 million access
-- checks on it in two weeks, and a page re-reads once whenever it reconnects.
-- The pages themselves re-read at most every 180 seconds. No other product
-- reads the stored rows.
--
-- This turns the switch that file made for it. No function, grant, trigger or
-- money changes. Balance messages (wallet_changed, account_changed) are other
-- messages and keep their road.
-- To undo: the same UPDATE with true.
BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $one_road$
BEGIN
  -- A schema copy has no row here, or an invented one that names no function: no switch to turn.
  IF NOT EXISTS (SELECT 1 FROM public.ca_private_record_transport_state
                  WHERE singleton AND source_fingerprints ? 'public.fn_dispatch_private_record_signal(text,jsonb)') THEN
    RETURN;
  END IF;
  IF NOT public.fn_private_record_transport_ready() THEN
    RAISE EXCEPTION 'record-signal: the engine road is not ready, so the stored one stays on'
      USING ERRCODE = '55000';
  END IF;
  UPDATE public.ca_private_record_transport_state SET supabase_enabled = false WHERE singleton;
  IF NOT public.fn_private_record_transport_ready() THEN
    RAISE EXCEPTION 'record-signal: the engine road is not ready after the change'
      USING ERRCODE = '55000';
  END IF;
END $one_road$;

COMMIT;
