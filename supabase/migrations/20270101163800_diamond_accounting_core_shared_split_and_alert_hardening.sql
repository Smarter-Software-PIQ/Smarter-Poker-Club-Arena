-- Diamond accounting core: shared fixture arena split, single-pass trial balance,
-- named health alerts, aligned :32/:35 watches, and DR13 daily supersession.
--
-- WHY.
-- 1. fn_ca_diamond_snapshot() and fn_ca_diamond_trial_balance() previously duplicated the
--    fixture arena custody sum inline, which allowed commit #8871 to add
--    fn_ca_diamond_value_ticket_float to fn_ca_arena_diamonds() and trial_balance while
--    omitting it from snapshot. Extracting fn_ca_arena_fixture_diamonds(uuid[]) gives both
--    books one authoritative formula.
-- 2. fn_ca_diamond_trial_balance() called fn_ca_is_fixture_account() across 6 separate
--    subqueries; adopting the single-pass holder_ids + account_classes CTE already proven in
--    fn_ca_diamond_snapshot() evaluates each distinct holder once.
-- 3. fn_ca_diamond_health() reported only "N account(s) do not reconcile." without naming
--    the broken account(s) or their delta, slowing triage on mobile alerts.
-- 4. fn_ca_diamond_trial_balance_watch() (:32) checked ('player_diamonds','diamond_house',
--    'register') while fn_ca_diamond_health() (:35) also checked 'total', producing
--    conflicting hourly readings.
-- 5. fn_ca_diamond_economy_watch() accumulated open daily DR13 warning rows indefinitely
--    instead of superseding yesterday's reading when today's lands.
--
-- Proof on PostgreSQL: tests/unit/diamondAccountingCoreHardening.pg.test.ts
-- Law: tests/diamond-fixture-arena-split-parity.law.test.ts
-- @replaces-md5: public.fn_ca_diamond_snapshot()=54e8e68a67468d40f42240d736f9f9fe
-- @replaces-md5: public.fn_ca_diamond_trial_balance(timestamp with time zone)=c6a2a21cc4760e56278acc314b83c510
-- @replaces-md5: public.fn_ca_diamond_health()=058c6f22103544a7ed6a390df00e11f2
-- @replaces-md5: public.fn_ca_diamond_trial_balance_watch()=755557357fa869e1af3d006fc48ddb55
-- @replaces-md5: public.fn_ca_diamond_economy_watch()=551a347ee0102f5a99d20ace854b0801
-- @live-proof: to_regprocedure('public.fn_ca_arena_fixture_diamonds(uuid[])') IS NOT NULL
-- @live-proof: NOT has_function_privilege('anon','public.fn_ca_arena_fixture_diamonds(uuid[])','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_ca_arena_fixture_diamonds(uuid[])','EXECUTE') AND has_function_privilege('service_role','public.fn_ca_arena_fixture_diamonds(uuid[])','EXECUTE')
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_diamond_snapshot()'::regprocedure)) = 'c700a9490d4da248581de40ed03fe2be'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_diamond_trial_balance(timestamp with time zone)'::regprocedure)) = 'b830371b1e3ddf66d080e2e2cab19158'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_diamond_health()'::regprocedure)) = '23242ad8ebd4f0024749d83026c3d6b3'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_diamond_trial_balance_watch()'::regprocedure)) = '29f9a0cbd9eb9fe0d7695f3bbeee8ae1'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_diamond_economy_watch()'::regprocedure)) = 'f766eadc229e43a37fc473870b6caeb2'
-- @live-proof: NOT has_function_privilege('anon','public.fn_ca_diamond_snapshot()','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_ca_diamond_snapshot()','EXECUTE') AND has_function_privilege('service_role','public.fn_ca_diamond_snapshot()','EXECUTE')
-- @live-proof: NOT has_function_privilege('anon','public.fn_ca_diamond_trial_balance(timestamp with time zone)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_ca_diamond_trial_balance(timestamp with time zone)','EXECUTE') AND has_function_privilege('service_role','public.fn_ca_diamond_trial_balance(timestamp with time zone)','EXECUTE')
-- @live-proof: NOT has_function_privilege('anon','public.fn_ca_diamond_health()','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_ca_diamond_health()','EXECUTE') AND has_function_privilege('service_role','public.fn_ca_diamond_health()','EXECUTE')
-- @live-proof: NOT has_function_privilege('anon','public.fn_ca_diamond_trial_balance_watch()','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_ca_diamond_trial_balance_watch()','EXECUTE')
-- @live-proof: NOT has_function_privilege('anon','public.fn_ca_diamond_economy_watch()','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_ca_diamond_economy_watch()','EXECUTE') AND has_function_privilege('service_role','public.fn_ca_diamond_economy_watch()','EXECUTE')
-- @probe-exempt: public.fn_ca_arena_fixture_diamonds is a read-only custody helper verified on PostgreSQL in tests/unit/diamondAccountingCoreHardening.pg.test.ts
-- @probe-exempt: public.fn_ca_diamond_snapshot scans the full Diamond register and writes an hourly snapshot; verified on PostgreSQL in tests/unit/diamondAccountingCoreHardening.pg.test.ts
-- @probe-exempt: public.fn_ca_diamond_trial_balance scans the full Diamond register; verified on PostgreSQL in tests/unit/diamondAccountingCoreHardening.pg.test.ts
-- @probe-exempt: public.fn_ca_diamond_health runs all fleet-wide diamond health sweeps; verified on PostgreSQL in tests/unit/diamondAccountingCoreHardening.pg.test.ts
-- @probe-exempt: public.fn_ca_diamond_trial_balance_watch files hourly Diamond findings and scans the full register; verified on PostgreSQL in tests/unit/diamondAccountingCoreHardening.pg.test.ts
-- @probe-exempt: public.fn_ca_diamond_economy_watch scans 30-day diamond transactions and files DR13 readings; verified on PostgreSQL in tests/unit/diamondAccountingCoreHardening.pg.test.ts
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_arena_fixture_diamonds(p_fixture_ids uuid[])
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE
    WHEN COALESCE(array_length(p_fixture_ids, 1), 0) = 0 THEN 0::numeric
    ELSE (SELECT COALESCE(sum(c.balance), 0)::numeric
            FROM public.poker_diamond_custody c
           WHERE c.user_id = ANY (p_fixture_ids))
       + (SELECT COALESCE(sum(d.pending_diamonds), 0)::numeric
            FROM public.diamond_spin_days d
           WHERE d.status = 'open'
             AND d.owner_id = ANY (p_fixture_ids))
       + (SELECT COALESCE(sum(public.fn_ca_diamond_value_ticket_float(f.id)), 0)::numeric
            FROM unnest(p_fixture_ids) AS f(id))
  END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_arena_fixture_diamonds(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_arena_fixture_diamonds(uuid[]) TO service_role;

DO $edit_snapshot$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_diamond_snapshot()'::regprocedure);
  c_old constant text := $t$         ((SELECT COALESCE(sum(balance),0) FROM public.poker_diamond_custody WHERE EXISTS(SELECT 1 FROM account_classes ac WHERE ac.id=user_id AND ac.fixture)) + (SELECT COALESCE(sum(pending_diamonds),0) FROM public.diamond_spin_days WHERE status='open' AND EXISTS(SELECT 1 FROM account_classes ac WHERE ac.id=owner_id AND ac.fixture)) + (SELECT COALESCE(sum(public.fn_ca_diamond_value_ticket_float(ac.id)),0) FROM account_classes ac WHERE ac.fixture)),
$t$;
  c_new constant text := $t$         public.fn_ca_arena_fixture_diamonds(ARRAY(SELECT ac.id FROM account_classes ac WHERE ac.fixture)),
$t$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '54e8e68a67468d40f42240d736f9f9fe' THEN
    RAISE EXCEPTION 'DIAMOND_SNAPSHOT_PREIMAGE_MISMATCH: %', md5(v_def);
  END IF;
  EXECUTE replace(v_def, c_old, c_new);
  IF md5(pg_get_functiondef('public.fn_ca_diamond_snapshot()'::regprocedure))
       IS DISTINCT FROM 'c700a9490d4da248581de40ed03fe2be' THEN
    RAISE EXCEPTION 'DIAMOND_SNAPSHOT_POSTIMAGE_MISMATCH: %',
      md5(pg_get_functiondef('public.fn_ca_diamond_snapshot()'::regprocedure));
  END IF;
  IF to_regprocedure('public.fn_ca_declare_guard_redefinition(text,text)') IS NOT NULL THEN
    PERFORM public.fn_ca_declare_guard_redefinition(
      'fn_ca_diamond_snapshot',
      'migration 20270101163800_diamond_accounting_core_shared_split_and_alert_hardening'
    );
  END IF;
END
$edit_snapshot$;

DO $edit_trial_balance$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_diamond_trial_balance(timestamp with time zone)'::regprocedure);
  c_old constant text := $t$  WITH reg AS MATERIALIZED (
    SELECT m.holder_type, m.holder_id,
           SUM(CASE WHEN m.action = 'mint' THEN m.amount ELSE -m.amount END) AS net
      FROM public.ca_mint_ledger m
     WHERE m.asset = 'diamonds' AND m.holder_type IN ('player', 'house')
     GROUP BY m.holder_type, m.holder_id)
  SELECT (SELECT COALESCE(SUM(COALESCE(p.diamonds, 0)), 0)::numeric FROM public.profiles p),
         (SELECT COALESCE(SUM(p.diamonds), 0) FROM public.profiles p WHERE public.fn_ca_is_fixture_account(p.id)),
         (SELECT count(*) FROM public.profiles p WHERE public.fn_ca_is_fixture_account(p.id)),
         (SELECT COALESCE(balance, 0) FROM public.ca_diamond_house WHERE id = 1),
         (SELECT COALESCE(SUM(g.net), 0) FROM reg g WHERE g.holder_type = 'player'),
         (SELECT COALESCE(SUM(g.net), 0) FROM reg g WHERE g.holder_type = 'player' AND public.fn_ca_is_fixture_account(g.holder_id)),
         (SELECT COALESCE(SUM(g.net), 0) FROM reg g WHERE g.holder_type = 'house'),
         public.fn_ca_mint_supply('diamonds'), public.fn_ca_arena_diamonds(),
         ((SELECT COALESCE(sum(balance),0) FROM public.poker_diamond_custody WHERE public.fn_ca_is_fixture_account(user_id)) + (SELECT COALESCE(sum(pending_diamonds),0) FROM public.diamond_spin_days WHERE status='open' AND public.fn_ca_is_fixture_account(owner_id)) + (SELECT coalesce(sum(public.fn_ca_diamond_value_ticket_float(p.id)),0) FROM public.profiles p WHERE public.fn_ca_is_fixture_account(p.id))),$t$;
  c_new constant text := $t$  WITH reg AS MATERIALIZED (
    SELECT m.holder_type, m.holder_id,
           SUM(CASE WHEN m.action = 'mint' THEN m.amount ELSE -m.amount END) AS net
      FROM public.ca_mint_ledger m
     WHERE m.asset = 'diamonds' AND m.holder_type IN ('player', 'house')
     GROUP BY m.holder_type, m.holder_id),
  holder_ids AS MATERIALIZED (
    SELECT id FROM public.profiles
    UNION SELECT holder_id FROM reg WHERE holder_type = 'player'
    UNION SELECT user_id FROM public.poker_diamond_custody
    UNION SELECT owner_id FROM public.diamond_spin_days WHERE status = 'open'
  ), account_classes AS MATERIALIZED (
    SELECT h.id, public.fn_ca_is_fixture_account(h.id) AS fixture
      FROM holder_ids h
  )
  SELECT (SELECT COALESCE(SUM(COALESCE(p.diamonds, 0)), 0)::numeric FROM public.profiles p),
         (SELECT COALESCE(SUM(p.diamonds), 0) FROM public.profiles p WHERE EXISTS (SELECT 1 FROM account_classes ac WHERE ac.id = p.id AND ac.fixture)),
         (SELECT count(*) FROM public.profiles p WHERE EXISTS (SELECT 1 FROM account_classes ac WHERE ac.id = p.id AND ac.fixture)),
         (SELECT COALESCE(balance, 0) FROM public.ca_diamond_house WHERE id = 1),
         (SELECT COALESCE(SUM(g.net), 0) FROM reg g WHERE g.holder_type = 'player'),
         (SELECT COALESCE(SUM(g.net), 0) FROM reg g WHERE g.holder_type = 'player' AND EXISTS (SELECT 1 FROM account_classes ac WHERE ac.id = g.holder_id AND ac.fixture)),
         (SELECT COALESCE(SUM(g.net), 0) FROM reg g WHERE g.holder_type = 'house'),
         public.fn_ca_mint_supply('diamonds'), public.fn_ca_arena_diamonds(),
         public.fn_ca_arena_fixture_diamonds(ARRAY(SELECT ac.id FROM account_classes ac WHERE ac.fixture)),$t$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'c6a2a21cc4760e56278acc314b83c510' THEN
    RAISE EXCEPTION 'DIAMOND_TRIAL_BALANCE_PREIMAGE_MISMATCH: %', md5(v_def);
  END IF;
  EXECUTE replace(v_def, c_old, c_new);
  IF md5(pg_get_functiondef('public.fn_ca_diamond_trial_balance(timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM 'b830371b1e3ddf66d080e2e2cab19158' THEN
    RAISE EXCEPTION 'DIAMOND_TRIAL_BALANCE_POSTIMAGE_MISMATCH: %',
      md5(pg_get_functiondef('public.fn_ca_diamond_trial_balance(timestamp with time zone)'::regprocedure));
  END IF;
END
$edit_trial_balance$;

DO $edit_health$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_diamond_health()'::regprocedure);
  c_old1 constant text := $t$           count(*) FILTER (WHERE x.account IN ('player_diamonds','fixture_accounts','diamond_house','register','total') AND x.difference IS NULL)
      INTO v_n, v_trial_rows, v_trial_accounts, v_trial_unknown$t$;
  c_new1 constant text := $t$           count(*) FILTER (WHERE x.account IN ('player_diamonds','fixture_accounts','diamond_house','register','total') AND x.difference IS NULL),
           string_agg(x.account || ' (' || CASE WHEN x.difference > 0 THEN '+' ELSE '' END || round(x.difference, 2)::text || ')', ', ' ORDER BY x.account) FILTER (WHERE x.difference IS NOT NULL AND abs(x.difference) > 0)
      INTO v_n, v_trial_rows, v_trial_accounts, v_trial_unknown, v_t$t$;
  c_old2 constant text := $t$      CASE WHEN v_n > 0 THEN v_n || ' account(s) do not reconcile.'$t$;
  c_new2 constant text := $t$      CASE WHEN v_n > 0 THEN v_n || ' account(s) do not reconcile: ' || COALESCE(v_t, 'unknown') || '.'$t$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '058c6f22103544a7ed6a390df00e11f2' THEN
    RAISE EXCEPTION 'DIAMOND_HEALTH_PREIMAGE_MISMATCH: %', md5(v_def);
  END IF;
  EXECUTE replace(replace(v_def, c_old1, c_new1), c_old2, c_new2);
  IF md5(pg_get_functiondef('public.fn_ca_diamond_health()'::regprocedure))
       IS DISTINCT FROM '23242ad8ebd4f0024749d83026c3d6b3' THEN
    RAISE EXCEPTION 'DIAMOND_HEALTH_POSTIMAGE_MISMATCH: %',
      md5(pg_get_functiondef('public.fn_ca_diamond_health()'::regprocedure));
  END IF;
END
$edit_health$;

DO $edit_tb_watch$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_diamond_trial_balance_watch()'::regprocedure);
  c_old constant text := $t$    IF r.account IN ('player_diamonds', 'diamond_house', 'register') AND r.difference IS NOT NULL AND abs(r.difference) > 0 THEN$t$;
  c_new constant text := $t$    IF r.account IN ('player_diamonds', 'diamond_house', 'register', 'total') AND r.difference IS NOT NULL AND abs(r.difference) > 0 THEN$t$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '755557357fa869e1af3d006fc48ddb55' THEN
    RAISE EXCEPTION 'DIAMOND_TB_WATCH_PREIMAGE_MISMATCH: %', md5(v_def);
  END IF;
  EXECUTE replace(v_def, c_old, c_new);
  IF md5(pg_get_functiondef('public.fn_ca_diamond_trial_balance_watch()'::regprocedure))
       IS DISTINCT FROM '29f9a0cbd9eb9fe0d7695f3bbeee8ae1' THEN
    RAISE EXCEPTION 'DIAMOND_TB_WATCH_POSTIMAGE_MISMATCH: %',
      md5(pg_get_functiondef('public.fn_ca_diamond_trial_balance_watch()'::regprocedure));
  END IF;
END
$edit_tb_watch$;

DO $edit_economy_watch$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_diamond_economy_watch()'::regprocedure);
  c_old1 constant text := $t$    PERFORM public.fn_ca_diamond_incident('DR13:concentration_or_velocity', v_sev, NULL, v_top,$t$;
  c_new1 constant text := $t$    UPDATE public.ca_diamond_incidents
       SET resolved_at = now(),
           resolution = 'auto: superseded by newer daily concentration reading at ' || now()::text
     WHERE rule = 'DR13:concentration_or_velocity'
       AND detail ->> 'kind' = 'concentration'
       AND resolved_at IS NULL;
    PERFORM public.fn_ca_diamond_incident('DR13:concentration_or_velocity', v_sev, NULL, v_top,$t$;
  c_old2 constant text := $t$    PERFORM public.fn_ca_diamond_incident('DR13:concentration_or_velocity', v_sev, NULL, v_faucet - v_player,$t$;
  c_new2 constant text := $t$    UPDATE public.ca_diamond_incidents
       SET resolved_at = now(),
           resolution = 'auto: superseded by newer daily velocity reading at ' || now()::text
     WHERE rule = 'DR13:concentration_or_velocity'
       AND detail ->> 'kind' = 'velocity'
       AND resolved_at IS NULL;
    PERFORM public.fn_ca_diamond_incident('DR13:concentration_or_velocity', v_sev, NULL, v_faucet - v_player,$t$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '551a347ee0102f5a99d20ace854b0801' THEN
    RAISE EXCEPTION 'DIAMOND_ECONOMY_WATCH_PREIMAGE_MISMATCH: %', md5(v_def);
  END IF;
  EXECUTE replace(replace(v_def, c_old1, c_new1), c_old2, c_new2);
  IF md5(pg_get_functiondef('public.fn_ca_diamond_economy_watch()'::regprocedure))
       IS DISTINCT FROM 'f766eadc229e43a37fc473870b6caeb2' THEN
    RAISE EXCEPTION 'DIAMOND_ECONOMY_WATCH_POSTIMAGE_MISMATCH: %',
      md5(pg_get_functiondef('public.fn_ca_diamond_economy_watch()'::regprocedure));
  END IF;
END
$edit_economy_watch$;

COMMIT;
