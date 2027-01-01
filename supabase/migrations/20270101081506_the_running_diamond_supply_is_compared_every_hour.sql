-- The running Diamond supply is compared with the register every hour.
--
-- WHY. The register's trigger keeps a running total in smarter_private.diamond_supply_parts
-- (20261213125848). The Mint, the burn and the journal stamp supply_after from it, and
-- nothing compared it with the register. Only a direct write by the database owner can part
-- the two: a session in replica mode, which skips the trigger, the trigger switched off, or
-- a hand edit. None has: on 2027-01-01 at 08:07Z both said 137,138,417.
-- WHAT.
--   1. The hourly Diamond trial balance compares them, in one statement and so in one
--      snapshot. A difference, a lost opening row or a comparison that failed is one warning
--      to the agents. It closes by itself when they agree. No player and no owner is told.
--   2. The register refuses a write or a TRUNCATE in replica mode, with the same always-on
--      guard chip_ledger and club_members have. Ordinary sessions are not touched.
--   3. The running total has one row for every connection number that ever wrote: 29,375 on
--      2027-01-01, for 80 open connections, and every stamp adds them all up. After an hour
--      that agreed, the rows of ended connections are added into the opening row, 10,000 at
--      most. It waits for no writer, and the next hour's comparison checks it.
-- No balance, movement or amount changes. One alert class is added. Proof on PostgreSQL 17, with writers running:
-- tests/unit/theRunningDiamondSupplyIsCompared.pg.test.ts
-- @replaces-md5: public.fn_ca_diamond_trial_balance_watch()=d7cf1014e8c135a676272e2f4e759715
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_diamond_trial_balance_watch()'::regprocedure)) = '755557357fa869e1af3d006fc48ddb55'
-- @live-proof: md5(pg_get_functiondef('smarter_private.fn_ca_diamond_running_supply_check()'::regprocedure)) = '065590c28e4e1432b76b9bee22320ce9'
-- @live-proof: md5(pg_get_functiondef('smarter_private.fn_ca_diamond_supply_fold(integer)'::regprocedure)) = '670c1e2675fbc68a724848c9d9842f6f'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_refuse_replica_money_write()'::regprocedure)) = '42ed613371ddac424b618f5ac767a733'
-- @live-proof: md5(pg_get_functiondef('smarter_private.capture_diamond_supply_delta()'::regprocedure)) = '8c09eb37aca3b6cf6c7c49093906f98c'
-- @live-proof: (SELECT count(*) = 2 AND bool_and(tgenabled = 'A' AND tgqual IS NULL AND tgtype = CASE tgname WHEN 'aaa_ca_refuse_replica_money_write' THEN 30 ELSE 34 END) FROM pg_catalog.pg_trigger WHERE tgrelid = 'public.ca_mint_ledger'::regclass AND tgfoid = 'public.fn_ca_refuse_replica_money_write()'::regprocedure)
-- @live-proof: EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE source_pattern = 'diamond-running-supply' AND NOT escalate_immediately)
-- @live-proof: NOT EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) r, unnest(ARRAY['smarter_private.fn_ca_diamond_running_supply_check()','smarter_private.fn_ca_diamond_supply_fold(integer)']) f WHERE has_function_privilege(r, f, 'EXECUTE'))
-- @live-proof: NOT has_function_privilege('anon','public.fn_ca_diamond_trial_balance_watch()','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_ca_diamond_trial_balance_watch()','EXECUTE') AND has_function_privilege('service_role','public.fn_ca_diamond_trial_balance_watch()','EXECUTE')
-- @probe-exempt: public.fn_ca_diamond_trial_balance_watch files the hour's Diamond findings and takes about 10 s; executed in tests/unit/theRunningDiamondSupplyIsCompared.pg.test.ts and every hour at :32
-- @probe-exempt: smarter_private.fn_ca_diamond_running_supply_check adds up the whole register; executed in tests/unit/theRunningDiamondSupplyIsCompared.pg.test.ts and every hour at :32
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $guard$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_refuse_replica_money_write()'::regprocedure))
       IS DISTINCT FROM '42ed613371ddac424b618f5ac767a733'
     OR md5(pg_get_functiondef('smarter_private.capture_diamond_supply_delta()'::regprocedure))
       IS DISTINCT FROM '8c09eb37aca3b6cf6c7c49093906f98c'
     OR (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.ca_mint_ledger'::regclass
           AND tgenabled = 'O' AND tgfoid = 'smarter_private.capture_diamond_supply_delta()'::regprocedure
           AND tgname IN ('ca_diamond_supply_delta', 'ca_diamond_supply_reset')) <> 2 THEN
    RAISE EXCEPTION 'DIAMOND_SUPPLY_CAPTURE_CHANGED';
  END IF;
END
$guard$;

CREATE TRIGGER aaa_ca_refuse_replica_money_write
  BEFORE INSERT OR UPDATE OR DELETE ON public.ca_mint_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION public.fn_ca_refuse_replica_money_write();
CREATE TRIGGER aaa_ca_refuse_replica_money_truncate
  BEFORE TRUNCATE ON public.ca_mint_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION public.fn_ca_refuse_replica_money_write();
ALTER TABLE public.ca_mint_ledger ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
ALTER TABLE public.ca_mint_ledger ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_truncate;

CREATE FUNCTION smarter_private.fn_ca_diamond_supply_fold(p_limit integer DEFAULT 10000)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_pids integer[];
BEGIN
  -- Only the rows of connections that have ended. A row somebody has locked is left for the
  -- next hour, so this waits for no writer.
  SELECT array_agg(x.writer_pid) INTO v_pids
    FROM (SELECT p.writer_pid
            FROM smarter_private.diamond_supply_parts p
           WHERE p.writer_pid > 0
             AND NOT EXISTS (SELECT 1 FROM pg_stat_activity a WHERE a.pid = p.writer_pid)
           ORDER BY p.writer_pid
           LIMIT p_limit
             FOR UPDATE OF p SKIP LOCKED) x;
  IF v_pids IS NULL THEN RETURN 0; END IF;
  PERFORM 1 FROM smarter_private.diamond_supply_parts WHERE writer_pid = 0 FOR UPDATE;
  IF NOT FOUND THEN RETURN 0; END IF;
  -- One statement: a reader sees the rows before it or the total after it, never a part.
  WITH gone AS (
    DELETE FROM smarter_private.diamond_supply_parts p WHERE p.writer_pid = ANY (v_pids) RETURNING p.net)
  UPDATE smarter_private.diamond_supply_parts o
     SET net = o.net + (SELECT sum(g.net) FROM gone g)
   WHERE o.writer_pid = 0;
  RETURN cardinality(v_pids);
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_diamond_supply_fold(integer) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION smarter_private.fn_ca_diamond_running_supply_check()
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_source constant text := 'diamond-running-supply';
  c_task   constant text := '01a09b86-5ba8-7290-8657-1041f13dd3ca';
  v_register numeric; v_running numeric; v_opening boolean;
  v_folded integer := 0; v_said text;
BEGIN
  BEGIN
    -- One statement, so one snapshot: a movement is in both totals or in neither.
    SELECT public.fn_ca_mint_supply('diamonds'), sum(p.net), bool_or(p.writer_pid = 0)
      INTO v_register, v_running, v_opening
      FROM smarter_private.diamond_supply_parts p;

    IF v_opening IS NOT TRUE OR v_running IS DISTINCT FROM v_register THEN
      v_said := CASE WHEN v_opening IS NOT TRUE
        THEN 'The running Diamond supply has lost its opening row, so every writer adds up the whole register again.'
        ELSE format('The running Diamond supply is %s and the register adds up to %s: %s apart.',
                    v_running, v_register, v_running - v_register) END;
      PERFORM public.fn_record_operational_alert(c_source, 'break', 'DiamondRunningSupplyBreak', 'firing', 'warning',
        jsonb_build_object('target_task_id', c_task, 'problem_key', 'break', 'summary', v_said,
          'running_supply', v_running, 'register_supply', v_register, 'difference', v_running - v_register,
          'opening_row', COALESCE(v_opening, false),
          'impact', 'supply_after is wrong on new register rows. No balance reads it.',
          'next_step', 'Somebody wrote to ca_mint_ledger or diamond_supply_parts past the trigger. Find that write first. The register is the truth: then set the opening row (writer_pid 0) so that the two agree.'));
      -- Nothing is folded while they disagree: the rows are the evidence.
      RETURN jsonb_build_object('ok', false, 'running', v_running, 'register', v_register, 'folded', 0);
    END IF;

    v_folded := smarter_private.fn_ca_diamond_supply_fold();
    PERFORM public.fn_record_operational_alert(c_source, e.payload->>'problem_key', e.alertname, 'resolved', 'warning',
              jsonb_build_object('target_task_id', c_task, 'problem_key', e.payload->>'problem_key', 'resolved_at', clock_timestamp(),
                'summary', format('The running Diamond supply equals the register again (%s).', v_register)))
       FROM public.operational_alert_events e
      WHERE e.source = c_source AND e.status = 'firing';
    RETURN jsonb_build_object('ok', true, 'running', v_running, 'register', v_register, 'folded', v_folded);
  EXCEPTION WHEN OTHERS THEN
    v_said := SQLSTATE || ': ' || SQLERRM;
  END;

  -- The trial balance this runs in keeps its own findings whatever happens here.
  BEGIN
    PERFORM public.fn_record_operational_alert(c_source, 'not-compared', 'DiamondRunningSupplyNotCompared', 'firing', 'warning',
      jsonb_build_object('target_task_id', c_task, 'problem_key', 'not-compared', 'error', left(v_said, 500),
        'summary', 'The running Diamond supply could not be compared with the register this hour.'));
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'the running Diamond supply was not compared (%), and that could not be recorded: %', v_said, SQLERRM;
  END;
  RETURN jsonb_build_object('ok', NULL, 'error', v_said);
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_diamond_running_supply_check() FROM PUBLIC, anon, authenticated, service_role;

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_diamond_trial_balance_watch()'::regprocedure);
  c_old constant text := $t$  UPDATE public.ca_diamond_incidents SET resolved_at = now()
   WHERE resolved_at IS NULL AND severity = 'info' AND occurred_at < now() - interval '7 days';
$t$;
  c_new constant text := $t$  -- THE RUNNING SUPPLY IS COMPARED WITH THE REGISTER (2027-01-01). The trigger on the register
  -- keeps a running total that the Mint and the journal stamp supply_after from, and nothing
  -- checked it. A difference is one warning to the agents, closed when they agree again.
  PERFORM smarter_private.fn_ca_diamond_running_supply_check();

  UPDATE public.ca_diamond_incidents SET resolved_at = now()
   WHERE resolved_at IS NULL AND severity = 'info' AND occurred_at < now() - interval '7 days';
$t$;
BEGIN
  -- 20261004224309 left the second text. 20261121154220 then gave every watch its time limits,
  -- which made the first, the one installed. The second would fail the check after the edit.
  IF md5(v_def) NOT IN ('d7cf1014e8c135a676272e2f4e759715', 'cc6abde0e69ff67e28147a113aa86575') THEN
    RAISE EXCEPTION 'DIAMOND_TRIAL_BALANCE_WATCH_PREIMAGE_MISMATCH';
  END IF;
  v_def := replace(v_def, c_old, c_new);
  EXECUTE v_def;
  IF md5(pg_get_functiondef('public.fn_ca_diamond_trial_balance_watch()'::regprocedure)) IS DISTINCT FROM '755557357fa869e1af3d006fc48ddb55' THEN
    RAISE EXCEPTION 'DIAMOND_TRIAL_BALANCE_WATCH_POSTIMAGE_MISMATCH';
  END IF;
END
$edit$;

-- The agents' board files it under money, as a warning. Nothing maps its names to the owner.
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class, default_severity, escalate_immediately, is_incident, note)
SELECT 100, 'diamond-running-supply', '%', '%', 'money_integrity', 'warning', false, true,
       'fn_ca_diamond_running_supply_check: the running Diamond supply and the register disagree, or were not compared'
 WHERE NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE source_pattern = 'diamond-running-supply');

-- @probe-for: smarter_private.fn_ca_diamond_supply_fold
-- Ten rows of ended connections are folded: the opening row must gain exactly what they
-- held. No table is locked, and all of it is undone.
DO $probe$
DECLARE
  v_folded integer; v_open0 numeric; v_open1 numeric; v_ended0 numeric; v_ended1 numeric;
BEGIN
  SELECT COALESCE(sum(net) FILTER (WHERE writer_pid = 0), 0), COALESCE(sum(net) FILTER (WHERE writer_pid > 0), 0)
    INTO v_open0, v_ended0 FROM smarter_private.diamond_supply_parts p
   WHERE NOT EXISTS (SELECT 1 FROM pg_stat_activity a WHERE a.pid = p.writer_pid);
  v_folded := smarter_private.fn_ca_diamond_supply_fold(10);
  SELECT COALESCE(sum(net) FILTER (WHERE writer_pid = 0), 0), COALESCE(sum(net) FILTER (WHERE writer_pid > 0), 0)
    INTO v_open1, v_ended1 FROM smarter_private.diamond_supply_parts p
   WHERE NOT EXISTS (SELECT 1 FROM pg_stat_activity a WHERE a.pid = p.writer_pid);
  IF v_folded NOT BETWEEN 0 AND 10 OR v_open1 - v_open0 IS DISTINCT FROM v_ended0 - v_ended1 THEN
    RAISE EXCEPTION 'DIAMOND_SUPPLY_FOLD_PROBE: % rows, opening % to %, ended % to %', v_folded, v_open0, v_open1, v_ended0, v_ended1;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

COMMIT;
