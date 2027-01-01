-- 20261224172057_a_horse_top_up_is_paid_in_bounded_batches.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- @live-proof: to_regclass('smarter_private.horse_top_up_runs') IS NOT NULL AND to_regclass('smarter_private.horse_top_up_items') IS NOT NULL AND position('fn_horse_top_up_batch' in pg_get_functiondef('public.fn_seed_horses_to_floor(uuid, numeric)'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated', 'public.fn_horse_top_up_tick()', 'EXECUTE') AND NOT has_table_privilege('authenticated', 'smarter_private.horse_top_up_items', 'SELECT') AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-horse-top-up-batches' AND active)
-- @replaces-md5: public.fn_seed_horses_to_floor(uuid, numeric)=350264cd47e54e801d1cafa8a01f754c
--
-- WHAT THIS CHANGES, AND WHY:
--   On 2026-12-23 one operator call to fn_seed_horses_to_floor per club paid
--   329 horses 1,226,616.12 chips at 17:43:00 UTC and 331 horses 1,128,543.58
--   at 17:44:36. Each call funded a whole roster in one transaction: it locked
--   the club bank and every horse wallet at once, and the two together crossed
--   the money tripwire's freeze line and stopped every chip on the platform
--   for 43 minutes. Nothing was scheduled; the function had no way to do less.
--
--   The same call now writes down who is owed what, pays the first batch, and
--   leaves the rest to one batch every five minutes:
--     * each horse is paid exactly the amount the call found it short, once.
--       The amount is fixed when the call is made, as it always was;
--     * a batch is at most 50 horses and 75,000 chips, and all batches together
--       stay within 900,000 chips in any 60 minutes, under the tripwire's
--       1,000,000 alert line;
--     * a batch is one transaction. A crash loses that batch and nothing else:
--       its horses are still marked owed and the next run pays them;
--     * a second call while a club's top-up is open plans nothing new;
--     * a club bank that runs short waits, with the reason written on the run.
--   The money move itself is unchanged: club treasury to the horse's club
--   wallet, one declared horse_funding leg and one receipt per horse.
--
-- WHY NOT THE WINDOW: two new private tables, two new functions, one replaced
-- service-only function. No lock on a hot table.
--
-- periodic-work: the five-minute job IS the payment schedule. It pays amounts an
-- operator asked for and does nothing when none are owed; it repairs nothing.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

CREATE TABLE smarter_private.horse_top_up_runs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id        uuid NOT NULL,
  floor          numeric(20,2) NOT NULL CHECK (floor > 0),
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'expired')),
  horses_planned integer NOT NULL CHECK (horses_planned > 0),
  chips_planned  numeric(20,2) NOT NULL CHECK (chips_planned > 0),
  waiting_for    text,
  requested_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_at      timestamptz,
  CHECK ((status = 'open') = (closed_at IS NULL))
);
CREATE UNIQUE INDEX horse_top_up_runs_one_open_per_club ON smarter_private.horse_top_up_runs (club_id) WHERE status = 'open';

CREATE TABLE smarter_private.horse_top_up_items (
  run_id    uuid NOT NULL REFERENCES smarter_private.horse_top_up_runs (id),
  user_id   uuid NOT NULL,
  amount    numeric(20,2) NOT NULL CHECK (amount > 0),
  status    text NOT NULL DEFAULT 'owed' CHECK (status IN ('owed', 'paid', 'left_club')),
  settled_at timestamptz,
  PRIMARY KEY (run_id, user_id),
  CHECK ((status = 'owed') = (settled_at IS NULL))
);
CREATE INDEX horse_top_up_items_paid_at ON smarter_private.horse_top_up_items (settled_at) WHERE status = 'paid';

ALTER TABLE smarter_private.horse_top_up_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.horse_top_up_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.horse_top_up_runs, smarter_private.horse_top_up_items FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE smarter_private.horse_top_up_runs, smarter_private.horse_top_up_items TO service_role;

COMMENT ON TABLE smarter_private.horse_top_up_runs IS
  'One operator request to bring a club''s horses up to a bankroll floor. Paid in batches by fn_horse_top_up_batch.';
COMMENT ON TABLE smarter_private.horse_top_up_items IS
  'What one top-up run owes each horse. The amount never changes; a horse is paid at most once per run.';

-- The function below moves chips, so it is on the money function register before
-- it exists (fn_ca_money_rpc_registry_guard refuses it otherwise).
INSERT INTO public.ca_money_rpc_registry (proname, status, notes) VALUES
  ('fn_horse_top_up_batch', 'approved',
   'Horse top-up batch. Service authority only. Pays amounts already written on smarter_private.horse_top_up_items, club treasury to the horse''s club wallet in the same club, each at most once; at most 50 horses and 75,000 chips a call and 900,000 chips in 60 minutes. One declared horse_funding leg and one receipt per horse, all in one transaction, so it cannot mint or destroy. Audited 2026-12-24.')
ON CONFLICT (proname) DO UPDATE SET status = EXCLUDED.status, notes = EXCLUDED.notes;

CREATE OR REPLACE FUNCTION public.fn_horse_top_up_batch(p_run_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_batch_horses constant integer := 50;
  c_batch_chips  constant numeric := 75000;
  c_hour_chips   constant numeric := 900000;
  v_run    smarter_private.horse_top_up_runs%ROWTYPE;
  v_ids    uuid[];
  v_hour   numeric;
  v_need   numeric;
  v_before numeric;
  v_after  numeric;
  v_n      integer;
  v_left   integer;
  v_wait   text;
  v_saved  jsonb;
BEGIN
  -- One batch at a time across every club: the hourly limit is one limit.
  PERFORM pg_advisory_xact_lock(hashtext('ca-horse-top-up'));
  SELECT * INTO v_run FROM smarter_private.horse_top_up_runs WHERE id = p_run_id;
  IF NOT FOUND OR v_run.status <> 'open' THEN
    RETURN jsonb_build_object('horses', 0, 'chips', 0, 'state', coalesce(v_run.status, 'unknown_run'));
  END IF;
  IF v_run.requested_at < clock_timestamp() - interval '24 hours' THEN
    UPDATE smarter_private.horse_top_up_runs SET status = 'expired', closed_at = clock_timestamp() WHERE id = p_run_id;
    PERFORM public.fn_record_operational_alert('horse-top-up', 'expired:' || p_run_id::text, 'HorseTopUpExpired', 'firing', 'warning',
      jsonb_build_object('summary', format('A horse top-up was closed after 24 hours with horses still owed (waiting for: %s).',
        coalesce(v_run.waiting_for, 'its next batch')), 'run_id', p_run_id, 'club_id', v_run.club_id,
        'runbook', 'docs/security/MONEY-TRIPWIRE.md', 'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
    RETURN jsonb_build_object('horses', 0, 'chips', 0, 'state', 'expired');
  END IF;

  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    v_wait := 'the platform break or freeze to end';
  ELSE
    -- The club row, then the wallets in one order: the order the one-shot
    -- version took them in (2026-10-15), so the two halves read one snapshot.
    SELECT coalesce(chip_treasury, 0) INTO v_before FROM public.clubs WHERE id = v_run.club_id FOR NO KEY UPDATE;
    SELECT coalesce(sum(amount), 0) INTO v_hour FROM smarter_private.horse_top_up_items
     WHERE status = 'paid' AND settled_at > clock_timestamp() - interval '60 minutes';
    -- A horse no longer in the club is owed nothing by it, and neither is an
    -- account that stopped being a Horse after the request was written.
    UPDATE smarter_private.horse_top_up_items i SET status = 'left_club', settled_at = clock_timestamp()
     WHERE i.run_id = p_run_id AND i.status = 'owed'
       AND NOT EXISTS (SELECT 1 FROM public.club_members cm JOIN public.profiles p ON p.id = cm.user_id AND p.is_horse
                        WHERE cm.club_id = v_run.club_id AND cm.user_id = i.user_id
                         AND coalesce(cm.membership_lifecycle_status, 'active') = 'active');
    -- The first horse is taken even above the batch size when nothing was paid
    -- this hour, or one large amount would wait for ever.
    SELECT array_agg(q.user_id ORDER BY q.user_id), sum(q.amount) INTO v_ids, v_need
      FROM (SELECT i.user_id, i.amount, row_number() OVER w AS rn, sum(i.amount) OVER w AS running
              FROM smarter_private.horse_top_up_items i
             WHERE i.run_id = p_run_id AND i.status = 'owed'
            WINDOW w AS (ORDER BY i.user_id)) q
     WHERE q.rn <= c_batch_horses
       AND (q.running <= least(c_batch_chips, c_hour_chips - v_hour)
            OR (q.rn = 1 AND (v_hour = 0 OR q.amount <= c_hour_chips - v_hour)));
    IF v_ids IS NULL AND EXISTS (SELECT 1 FROM smarter_private.horse_top_up_items WHERE run_id = p_run_id AND status = 'owed') THEN
      v_wait := 'the hourly limit';
    ELSIF v_ids IS NOT NULL AND v_before < v_need THEN
      v_wait := format('the club bank: it holds %s and the next batch needs %s', v_before, v_need);
    END IF;
  END IF;
  IF v_wait IS NOT NULL THEN
    UPDATE smarter_private.horse_top_up_runs SET waiting_for = v_wait WHERE id = p_run_id;
    RETURN jsonb_build_object('horses', 0, 'chips', 0, 'state', 'waiting', 'waiting_for', v_wait);
  END IF;

  IF v_ids IS NOT NULL THEN
    PERFORM 1 FROM public.club_members cm WHERE cm.club_id = v_run.club_id AND cm.user_id = ANY (v_ids)
      ORDER BY cm.user_id FOR NO KEY UPDATE;

    INSERT INTO public.chip_transactions
        (club_id, from_user_id, to_user_id, amount, transaction_type, notes, balance_after)
    SELECT v_run.club_id, NULL, i.user_id, i.amount, 'horse_treasury_funding',
           'Topped up to the club bankroll floor so the horse can buy into any table',
           cm.chip_balance + i.amount
      FROM smarter_private.horse_top_up_items i
      JOIN public.club_members cm ON cm.club_id = v_run.club_id AND cm.user_id = i.user_id
     WHERE i.run_id = p_run_id AND i.user_id = ANY (v_ids);

    /* THE TREASURY FUNDS THE HORSE, BY NAME (2026-10-02, 20261002140203).
       Each horse's leg is club treasury -> its wallet, exactly the leg a
       human funded from the same treasury gets; the treasury debit below is
       the other side of those legs, so its own journal stands down. */
    v_saved := public.fn_ca_ledger_declaration_save(ARRAY['clubs']);
    PERFORM public.fn_ca_declare_ledger('horse_funding', 'club_treasury', v_run.club_id, NULL, NULL, ARRAY['clubs']);
    UPDATE public.club_members cm SET chip_balance = cm.chip_balance + i.amount
      FROM smarter_private.horse_top_up_items i
     WHERE i.run_id = p_run_id AND i.user_id = ANY (v_ids)
       AND cm.club_id = v_run.club_id AND cm.user_id = i.user_id;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    UPDATE public.clubs SET chip_treasury = chip_treasury - v_need WHERE id = v_run.club_id
    RETURNING chip_treasury INTO v_after;
    PERFORM public.fn_ca_ledger_declaration_restore(v_saved);

    IF v_n <> cardinality(v_ids) THEN
      RAISE EXCEPTION 'HORSE_TOP_UP_COUNT: % wallets credited for % horses', v_n, cardinality(v_ids);
    END IF;
    IF v_after < 0 OR v_before - v_after <> v_need THEN
      RAISE EXCEPTION 'HORSE_TOP_UP_CONSERVATION: the bank moved % and the horses received %', v_before - v_after, v_need;
    END IF;
    UPDATE smarter_private.horse_top_up_items SET status = 'paid', settled_at = clock_timestamp()
     WHERE run_id = p_run_id AND user_id = ANY (v_ids) AND status = 'owed';
  END IF;

  SELECT count(*) INTO v_left FROM smarter_private.horse_top_up_items WHERE run_id = p_run_id AND status = 'owed';
  UPDATE smarter_private.horse_top_up_runs
     SET waiting_for = NULL, status = CASE WHEN v_left = 0 THEN 'done' ELSE 'open' END,
         closed_at = CASE WHEN v_left = 0 THEN clock_timestamp() END
   WHERE id = p_run_id;
  IF v_left = 0 THEN
    -- The club's Horses are paid, so an earlier top-up that ran out of time is settled.
    UPDATE public.operational_alert_events e SET status = 'resolved', last_received_at = clock_timestamp(),
       payload = e.payload || jsonb_build_object('resolved_at', clock_timestamp(), 'resolution', 'a later top-up for the club finished')
     WHERE e.source = 'horse-top-up' AND e.status = 'firing' AND e.payload ->> 'club_id' = v_run.club_id::text;
  END IF;
  RETURN jsonb_build_object('horses', coalesce(cardinality(v_ids), 0), 'chips', coalesce(v_need, 0),
    'treasury_after', coalesce(v_after, v_before), 'horses_still_owed', v_left,
    'state', CASE WHEN v_left = 0 THEN 'done' ELSE 'open' END);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_seed_horses_to_floor(p_club_id uuid, p_floor numeric)
RETURNS TABLE(horses_funded integer, chips_moved numeric, treasury_after numeric)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_needed numeric;
    v_count  integer;
    v_bank   numeric;
    v_run    uuid;
    v_batch  jsonb;
BEGIN
    IF p_floor IS NULL OR p_floor <= 0 OR p_floor <> round(p_floor, 2) THEN
        RAISE EXCEPTION 'floor must be positive whole cents, got %', p_floor;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('ca-horse-top-up'));

    -- ONE SNAPSHOT (2026-10-15): the club, then every horse wallet this call
    -- reads, locked before the first read.
    PERFORM 1 FROM public.clubs WHERE id = p_club_id FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'club % not found', p_club_id;
    END IF;
    SELECT r.id INTO v_run FROM smarter_private.horse_top_up_runs r WHERE r.club_id = p_club_id AND r.status = 'open';

    IF v_run IS NULL THEN
        PERFORM 1 FROM public.club_members cm JOIN public.profiles p ON p.id = cm.user_id
         WHERE cm.club_id = p_club_id AND p.is_horse
         ORDER BY cm.user_id
           FOR NO KEY UPDATE OF cm;
        SELECT coalesce(chip_treasury, 0) INTO v_bank FROM public.clubs WHERE id = p_club_id;
        SELECT count(*), coalesce(sum(p_floor - cm.chip_balance), 0) INTO v_count, v_needed
          FROM public.club_members cm JOIN public.profiles p ON p.id = cm.user_id
         WHERE cm.club_id = p_club_id AND p.is_horse AND cm.chip_balance < p_floor
           AND coalesce(cm.membership_lifecycle_status, 'active') = 'active';
        IF v_count = 0 THEN
            UPDATE public.operational_alert_events e SET status = 'resolved', last_received_at = clock_timestamp(),
               payload = e.payload || jsonb_build_object('resolved_at', clock_timestamp(), 'resolution', 'no horse in the club is short')
             WHERE e.source = 'horse-top-up' AND e.status = 'firing' AND e.payload ->> 'club_id' = p_club_id::text;
            RETURN QUERY SELECT 0, 0::numeric, v_bank;
            RETURN;
        END IF;
        -- The bank covers the whole request or none of it is planned.
        IF v_bank < v_needed THEN
            RAISE EXCEPTION 'treasury % cannot cover % for % horses (floor %) - mint first', v_bank, v_needed, v_count, p_floor;
        END IF;
        INSERT INTO smarter_private.horse_top_up_runs (club_id, floor, horses_planned, chips_planned)
        VALUES (p_club_id, p_floor, v_count, v_needed) RETURNING id INTO v_run;
        INSERT INTO smarter_private.horse_top_up_items (run_id, user_id, amount)
        SELECT v_run, cm.user_id, p_floor - cm.chip_balance
          FROM public.club_members cm JOIN public.profiles p ON p.id = cm.user_id
         WHERE cm.club_id = p_club_id AND p.is_horse AND cm.chip_balance < p_floor
           AND coalesce(cm.membership_lifecycle_status, 'active') = 'active';
    END IF;

    v_batch := public.fn_horse_top_up_batch(v_run);
    RAISE NOTICE 'horse top-up run %: %', v_run, v_batch;
    -- What THIS call moved. The rest of the run is paid every five minutes.
    RETURN QUERY SELECT (v_batch ->> 'horses')::integer, (v_batch ->> 'chips')::numeric,
                        (SELECT c.chip_treasury FROM public.clubs c WHERE c.id = p_club_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_horse_top_up_tick()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_run   uuid;
  v_batch jsonb := jsonb_build_object('state', 'nothing_owed');
BEGIN
  IF COALESCE(auth.role(), '') NOT IN ('', 'service_role') THEN
    RAISE EXCEPTION 'fn_horse_top_up_tick is service-only' USING ERRCODE = '42501';
  END IF;
  -- One paid batch per run. A club that is waiting does not hold up the next.
  FOR v_run IN SELECT id FROM smarter_private.horse_top_up_runs WHERE status = 'open' ORDER BY requested_at, id LOOP
    -- One club that cannot be paid never holds up the others: its batch is
    -- undone, the reason is written on its run, and the next club is tried.
    BEGIN
      v_batch := public.fn_horse_top_up_batch(v_run) || jsonb_build_object('run_id', v_run);
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014') THEN RAISE; END IF;
      UPDATE smarter_private.horse_top_up_runs SET waiting_for = left('an error: ' || SQLERRM, 300) WHERE id = v_run;
      v_batch := jsonb_build_object('horses', 0, 'chips', 0, 'state', 'error', 'waiting_for', left(SQLERRM, 300), 'run_id', v_run);
    END;
    EXIT WHEN (v_batch ->> 'horses')::integer > 0;
  END LOOP;
  RETURN v_batch;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_horse_top_up_batch(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_horse_top_up_batch(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_seed_horses_to_floor(uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_seed_horses_to_floor(uuid, numeric) TO service_role;
REVOKE ALL ON FUNCTION public.fn_horse_top_up_tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_horse_top_up_tick() TO service_role;

-- The alert this job can raise has a class, never the 'unclassified' fallback.
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, 'horse-top-up', '%', '%', 'horse_fleet_throughput', 'warning', false, true,
       'fn_horse_top_up_batch: a top-up closed after 24 hours with horses still owed (20261224172057)'
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'horse-top-up' AND alertname_pattern = '%' AND severity_pattern = '%');

SELECT cron.schedule('ca-horse-top-up-batches', '3-59/5 * * * *',
  $cron$SET statement_timeout = '15s'; SET lock_timeout = '3s'; SELECT (public.fn_horse_top_up_tick())::text;$cron$);

-- @probe-for: public.fn_seed_horses_to_floor
-- @probe-for: public.fn_horse_top_up_tick
-- @probe-for: public.fn_horse_top_up_batch
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  -- Nothing is owed at install, so each door answers and no chip moves.
  v_res := public.fn_horse_top_up_tick();
  IF v_res ->> 'state' <> 'nothing_owed' THEN
    RAISE EXCEPTION 'horse top-up tick probe: %', v_res;
  END IF;
  v_res := public.fn_horse_top_up_batch(gen_random_uuid());
  IF v_res ->> 'state' <> 'unknown_run' THEN
    RAISE EXCEPTION 'horse top-up batch probe: %', v_res;
  END IF;
  BEGIN
    PERFORM * FROM public.fn_seed_horses_to_floor(gen_random_uuid(), 1);
    RAISE EXCEPTION 'horse top-up request probe: an unknown club was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'club % not found' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
