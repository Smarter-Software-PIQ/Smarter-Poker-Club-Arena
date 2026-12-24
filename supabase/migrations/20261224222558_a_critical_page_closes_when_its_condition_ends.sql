-- 20261224222558_a_critical_page_closes_when_its_condition_ends.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A CRITICAL PAGE NEVER CLOSED. fn_sp_critical_scan raises ten kinds of page and
-- closed two of them. On 2026-12-24 two "Midway Free Buy is not on the board"
-- pages of 2026-11-07, for starts of Nov 7 and Nov 8, and one chip supply page
-- of 2026-10-16 were still firing. The same fault as the freeze alerts
-- (20261224144340): the raise had a writer and the end had none.
--
-- The scan now asks each open condition again where it lives: the Midway watch,
-- the newest chip supply read, Diamond Spins funding, the Midway promo wallet
-- and the Stripe event. One that still holds or cannot be read stays firing.
-- Ledger findings and payment disputes are left for a person. Read-only on
-- production the step closes exactly those three rows, in 60 ms. The other
-- rules, the raise and the two existing closers are unchanged; no money row is
-- read for update or written.
--
-- @replaces-md5: public.fn_sp_critical_scan()=62c3860707b2293cea9a06182b84ddbb
-- @live-proof: position('A PAGE CLOSES WHEN ITS CONDITION ENDS (20261224)' in pg_get_functiondef('public.fn_sp_critical_scan()'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_sp_critical_scan()'::regprocedure);
  v_old constant text := $o$  v_resolved := v_resolved + v_vip_resolved;
$o$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '62c3860707b2293cea9a06182b84ddbb' THEN
    RAISE EXCEPTION 'page-closes-20261224: pre-image drift: got %', md5(v_def);
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'page-closes-20261224: the anchor is not unique';
  END IF;
  EXECUTE replace(v_def, v_old, $n$  v_resolved := v_resolved + v_vip_resolved;

  -- A PAGE CLOSES WHEN ITS CONDITION ENDS (20261224). The two steps above close
  -- two rules; every other page stayed firing for ever: two "not on the board"
  -- pages of 2026-11-07 for starts long past, and a chip supply page of
  -- 2026-10-16, were open on 2026-12-24. Each condition is asked again where it
  -- lives. One that still holds, or that cannot be read, stays firing. A ledger
  -- finding and a payment dispute are facts for a person and are not closed here.
  WITH open_pages AS MATERIALIZED (
    SELECT e.id, e.event_key, e.received_at, split_part(e.event_key, ':', 1) AS kind
      FROM public.operational_alert_events e
     WHERE e.source = 'sp-critical-pager' AND e.status = 'firing'
       AND split_part(e.event_key, ':', 1) IN ('midway_watch', 'supply', 'spins', 'midway_promo_floor', 'stripe')
  ), ended AS (
    SELECT o.id, CASE o.kind
      WHEN 'midway_watch' THEN (SELECT 'the Midway watch no longer reports it' WHERE NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(public.fn_sp_midway_free_buy_watch()) AS w(x)
         WHERE 'midway_watch:' || (w.x ->> 'key') = o.event_key))
      WHEN 'supply' THEN (SELECT 'the chip supply read at ' || s.taken_at || ' has ' || round(s.unexplained, 2) || ' unexplained chips'
        FROM (SELECT taken_at, unexplained FROM public.ca_supply_snapshots ORDER BY taken_at DESC LIMIT 1) s
        WHERE s.taken_at > o.received_at AND abs(s.unexplained) < public.fn_sp_setting('supply_page_threshold_chips', 100))
      WHEN 'spins' THEN (SELECT 'every enabled host is funded at the floor or above' WHERE NOT EXISTS (
          SELECT 1 FROM public.wheel_configs WHERE enabled AND exposure_allowance_chips < public.fn_diamond_spins_allowance_floor())
        AND NOT EXISTS (
          SELECT 1 FROM public.diamond_game_configs WHERE enabled AND exposure_allowance_chips < public.fn_diamond_spins_allowance_floor()))
      WHEN 'midway_promo_floor' THEN (SELECT 'the promo wallet holds ' || round(uw.promo_wallet, 2) || ' chips'
        FROM public.union_wallets uw WHERE uw.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
         AND uw.promo_wallet >= public.fn_sp_setting('midway_promo_floor_chips', 2500))
      WHEN 'stripe' THEN (SELECT 'the webhook event is now ' || s.processing_status
        FROM public.stripe_webhook_events s WHERE 'stripe:' || s.event_id = o.event_key
         AND s.processing_status = 'done')
      END AS why
      FROM open_pages o
  )
  UPDATE public.operational_alert_events e
     SET status = 'resolved',
         last_received_at = clock_timestamp(),
         payload = e.payload || jsonb_build_object('resolved_at', clock_timestamp(), 'resolution', x.why, 'resolved_by', 'fn_sp_critical_scan')
    FROM ended x
   WHERE e.id = x.id AND e.status = 'firing' AND x.why IS NOT NULL;
  GET DIAGNOSTICS v_vip_resolved = ROW_COUNT;
  v_resolved := v_resolved + v_vip_resolved;
$n$);
END $edit$;

-- @probe-for: public.fn_sp_critical_scan
DO $probe$
DECLARE v_res jsonb;
BEGIN
  -- The real scan, undone below: nothing it raises or closes here is kept.
  BEGIN
    v_res := public.fn_sp_critical_scan();
    IF jsonb_typeof(v_res -> 'pending') IS DISTINCT FROM 'array' OR (v_res ->> 'resolved') IS NULL THEN
      RAISE EXCEPTION 'page-closes-20261224: the scan returned %', v_res;
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'probe-unwind' THEN
      RAISE;
    END IF;
  END;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_sp_critical_scan()', 'fbccc4cec29b1cfd043dd1868196130f')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'page-closes-20261224: post-image mismatch on %: %', r.signature,
        md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
