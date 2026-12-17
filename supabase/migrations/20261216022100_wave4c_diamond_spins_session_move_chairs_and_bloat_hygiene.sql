-- 20261216022100_wave4c_diamond_spins_session_move_chairs_and_bloat_hygiene
--
-- WAVE 4C: HORSE DIAMOND SPINS SESSION GATE, LATE-REG / MOVE CHAIR RESERVATIONS,
-- AND HIGH-CHURN TOURNAMENT/PROMO AUTOVACUUM HYGIENE (2026-12-16).
--
-- Root causes measured on production Postgres 2XL (kuklfnapbkmacvwxktbh):
--
--   1. public.fn_horse_diamond_spins(uuid, text, jsonb) (~30x/hr SESSION_REVOKED):
--      Impersonated the horse by setting request.jwt.claims = {"sub": p_horse_id,
--      "role": "authenticated"} and request.jwt.claim.role = 'authenticated' with
--      no session_id. After 20261211015845 gated money/wheel doors with
--      public.fn_caller_session_is_live(), every horse spin/bonus call failed with
--      SQLSTATE 28000 (SESSION_REVOKED).
--      Fix (matching 20261212010840 settle_due_owner_wallet_claims): bind only
--      request.jwt.claims = jsonb_build_object('sub', p_horse_id)::text and
--      request.jwt.claim.role = '' (after verifying fn_caller_is_engine() and
--      profiles.is_horse IS TRUE). Thus auth.uid() = p_horse_id, auth.role() IS
--      NULL -> fn_caller_is_engine() = true -> fn_caller_session_is_live() = true,
--      while request.jwt.claims->>'role' is NOT 'service_role' so zz_freeze_guard
--      still enforces fn_platform_frozen().
--
--   2. public.fn_seat_late_registrant_before_maintenance_gate(uuid, uuid)
--      (~23x/hr TournamentSeatMoveRefusedError: destination seat is occupied):
--      Both table capacity filtering (v_table selection) and chair selection
--      (v_seat selection) only checked public.table_seats (left_at IS NULL) and
--      ignored chairs already promised to active unlanded smarter_private.f06_attempts
--      (a.destination_table_id = tb.id AND a.destination_seat_number = g.n AND
--      a.state = 'active') or pending public.tournament_players rows
--      (tp.tournament_id = p_tournament_id AND tp.status IN ('registered', 'playing')
--      AND tp.table_id = tb.id AND tp.seat_number = g.n). Late registrants
--      therefore stole chairs promised to in-flight tournament moves/breaks.
--      Fix: require at least one chair g.n in 1..COALESCE(tb.max_players, 9) free
--      across table_seats, tournament_players, and active f06_attempts when picking
--      v_table (and rank fuller tables by distinct committed chairs without double
--      counting), and apply the exact same three-source exclusion when picking
--      v_seat ORDER BY g.n LIMIT 1.
--
--   3. High-churn tournament/promo table autovacuum hygiene:
--      Apply tighter autovacuum thresholds (autovacuum_vacuum_scale_factor = 0.05,
--      autovacuum_analyze_scale_factor = 0.02; SHARE UPDATE EXCLUSIVE only,
--      non-blocking) to tournament_rake_settlements, tournament_payouts,
--      tournament_bounty_awards, accounting_tournament_fee_recognitions, and
--      ca_promo_profit_head_components.
--
--   Note on ca_hand_facts redundant indexes (ca_hand_facts_cash_member_time_idx
--   and idx_ca_hand_facts_user_class): NOT dropped here because BOTH are pinned
--   in tests/phase14-reindex-workflow-and-cutover-runbook.law.test.ts (lines 64
--   and 66) and scripts/ci/reindex-concurrently-bloat-lib.mjs (plus
--   ca_hand_facts_cash_member_time_idx in scripts/ci/contract-index-recovery.mjs),
--   and DROP INDEX on public.ca_hand_facts acquires ACCESS EXCLUSIVE on a per-hand
--   write table, which requires a dedicated daily-maintenance window migration
--   (CLAUDE.md section 2 rule 10, matching 20261205150336).
--
-- @replaces-md5: public.fn_horse_diamond_spins(uuid,text,jsonb)=8f12c14072e848f1069b33e10ae5f072
-- @replaces-md5: public.fn_seat_late_registrant_before_maintenance_gate(uuid,uuid)=69ff6b0accb043230f2af8602b34252b
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_horse_diamond_spins(uuid,text,jsonb)'::regprocedure)) = '1990b9ed604cf7779f53f8ccba2ee849' AND md5(pg_get_functiondef('public.fn_seat_late_registrant_before_maintenance_gate(uuid,uuid)'::regprocedure)) = '61bad4e45f856ef983a4eb1693d4ec0c' AND NOT has_function_privilege('anon', 'public.fn_horse_diamond_spins(uuid,text,jsonb)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_horse_diamond_spins(uuid,text,jsonb)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_horse_diamond_spins(uuid,text,jsonb)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_seat_late_registrant_before_maintenance_gate(uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_seat_late_registrant_before_maintenance_gate(uuid,uuid)', 'EXECUTE') AND (SELECT count(*) = 5 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname IN ('tournament_rake_settlements', 'tournament_payouts', 'tournament_bounty_awards', 'accounting_tournament_fee_recognitions', 'ca_promo_profit_head_components') AND 'autovacuum_vacuum_scale_factor=0.05' = ANY(coalesce(c.reloptions, ARRAY[]::text[])) AND 'autovacuum_analyze_scale_factor=0.02' = ANY(coalesce(c.reloptions, ARRAY[]::text[]))))

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- 1. Patch public.fn_horse_diamond_spins(uuid, text, jsonb) so horse spins pass
--    fn_caller_session_is_live() without a browser session_id while preserving
--    auth.uid() = p_horse_id, zz_freeze_guard enforcement, and exact ACLs.
DO $edit_horse_diamond_spins$
DECLARE
  v_sig constant regprocedure :=
    'public.fn_horse_diamond_spins(uuid,text,jsonb)'::regprocedure;
  v_def text := pg_get_functiondef('public.fn_horse_diamond_spins(uuid,text,jsonb)'::regprocedure);
  v_acl text;
  v_old constant text := $o1$  PERFORM set_config('request.jwt.claims',
                     jsonb_build_object('sub', p_horse_id, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', p_horse_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);$o1$;
  v_new constant text := $n1$  PERFORM set_config('request.jwt.claims',
                     jsonb_build_object('sub', p_horse_id)::text, true);
  PERFORM set_config('request.jwt.claim.sub', p_horse_id::text, true);
  PERFORM set_config('request.jwt.claim.role', '', true);$n1$;
  v_hits integer;
BEGIN
  SELECT p.proacl::text
    INTO v_acl
    FROM pg_catalog.pg_proc p
   WHERE p.oid = v_sig;

  IF md5(v_def) = '1990b9ed604cf7779f53f8ccba2ee849' THEN
    RETURN; -- already installed
  END IF;
  IF md5(v_def) IS DISTINCT FROM '8f12c14072e848f1069b33e10ae5f072' THEN
    RAISE EXCEPTION 'preimage of fn_horse_diamond_spins changed: got %', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  v_hits := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
  IF v_hits <> 1 THEN
    RAISE EXCEPTION 'fn_horse_diamond_spins claims anchor found %, expected 1', v_hits
      USING ERRCODE = '55000';
  END IF;

  EXECUTE replace(v_def, v_old, v_new);

  IF (SELECT p.proacl::text FROM pg_catalog.pg_proc p WHERE p.oid = v_sig) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'fn_horse_diamond_spins acl changed' USING ERRCODE = '55000';
  END IF;
END $edit_horse_diamond_spins$;

-- 2. Patch public.fn_seat_late_registrant_before_maintenance_gate(uuid, uuid) so
--    both v_table capacity filtering and v_seat selection exclude chairs occupied
--    or reserved by public.table_seats, public.tournament_players, and active
--    smarter_private.f06_attempts while keeping ORDER BY g.n LIMIT 1.
DO $edit_late_reg_seat_chooser$
DECLARE
  v_sig constant regprocedure :=
    'public.fn_seat_late_registrant_before_maintenance_gate(uuid,uuid)'::regprocedure;
  v_def text := pg_get_functiondef('public.fn_seat_late_registrant_before_maintenance_gate(uuid,uuid)'::regprocedure);
  v_acl text;
  v_old_tbl constant text := $o2a$     AND (
       SELECT count(*) FROM public.table_seats s
        WHERE s.table_id = tb.id AND s.left_at IS NULL
     ) < COALESCE(tb.max_players, 9)
   ORDER BY (
       SELECT count(*) FROM public.table_seats s
        WHERE s.table_id = tb.id AND s.left_at IS NULL
     ) DESC, tb.created_at ASC$o2a$;
  v_new_tbl constant text := $n2a$     AND EXISTS (
       SELECT 1
         FROM generate_series(1, COALESCE(tb.max_players, 9)) AS g(n)
        WHERE NOT EXISTS (
          SELECT 1 FROM public.table_seats s
           WHERE s.table_id = tb.id AND s.seat_number = g.n AND s.left_at IS NULL
        )
          AND NOT EXISTS (
            SELECT 1 FROM public.tournament_players tp
             WHERE tp.tournament_id = p_tournament_id
               AND tp.status IN ('registered', 'playing')
               AND tp.table_id = tb.id
               AND tp.seat_number = g.n
          )
          AND NOT EXISTS (
            SELECT 1 FROM smarter_private.f06_attempts a
             WHERE a.destination_table_id = tb.id
               AND a.destination_seat_number = g.n
               AND a.state = 'active'
          )
     )
   ORDER BY (
       SELECT count(*)
         FROM generate_series(1, COALESCE(tb.max_players, 9)) AS g(n)
        WHERE EXISTS (
          SELECT 1 FROM public.table_seats s
           WHERE s.table_id = tb.id AND s.seat_number = g.n AND s.left_at IS NULL
        )
           OR EXISTS (
             SELECT 1 FROM public.tournament_players tp
              WHERE tp.tournament_id = p_tournament_id
                AND tp.status IN ('registered', 'playing')
                AND tp.table_id = tb.id
                AND tp.seat_number = g.n
           )
           OR EXISTS (
             SELECT 1 FROM smarter_private.f06_attempts a
              WHERE a.destination_table_id = tb.id
                AND a.destination_seat_number = g.n
                AND a.state = 'active'
           )
     ) DESC, tb.created_at ASC$n2a$;
  v_old_seat constant text := $o2b$  SELECT g.n INTO v_seat
    FROM generate_series(1, v_cap) AS g(n)
   WHERE NOT EXISTS (
     SELECT 1 FROM public.table_seats s
      WHERE s.table_id = v_table AND s.seat_number = g.n AND s.left_at IS NULL
   )
   ORDER BY g.n LIMIT 1;$o2b$;
  v_new_seat constant text := $n2b$  SELECT g.n INTO v_seat
    FROM generate_series(1, v_cap) AS g(n)
   WHERE NOT EXISTS (
     SELECT 1 FROM public.table_seats s
      WHERE s.table_id = v_table AND s.seat_number = g.n AND s.left_at IS NULL
   )
     AND NOT EXISTS (
       SELECT 1 FROM public.tournament_players tp
        WHERE tp.tournament_id = p_tournament_id
          AND tp.status IN ('registered', 'playing')
          AND tp.table_id = v_table
          AND tp.seat_number = g.n
     )
     AND NOT EXISTS (
       SELECT 1 FROM smarter_private.f06_attempts a
        WHERE a.destination_table_id = v_table
          AND a.destination_seat_number = g.n
          AND a.state = 'active'
     )
   ORDER BY g.n LIMIT 1;$n2b$;
  v_hits_tbl integer;
  v_hits_seat integer;
BEGIN
  SELECT p.proacl::text
    INTO v_acl
    FROM pg_catalog.pg_proc p
   WHERE p.oid = v_sig;

  IF md5(v_def) = '61bad4e45f856ef983a4eb1693d4ec0c' THEN
    RETURN; -- already installed
  END IF;
  IF md5(v_def) IS DISTINCT FROM '69ff6b0accb043230f2af8602b34252b' THEN
    RAISE EXCEPTION 'preimage of fn_seat_late_registrant_before_maintenance_gate changed: got %', md5(v_def)
      USING ERRCODE = '55000';
  END IF;

  v_hits_tbl := (length(v_def) - length(replace(v_def, v_old_tbl, ''))) / length(v_old_tbl);
  IF v_hits_tbl <> 1 THEN
    RAISE EXCEPTION 'fn_seat_late_registrant table anchor found %, expected 1', v_hits_tbl
      USING ERRCODE = '55000';
  END IF;
  v_hits_seat := (length(v_def) - length(replace(v_def, v_old_seat, ''))) / length(v_old_seat);
  IF v_hits_seat <> 1 THEN
    RAISE EXCEPTION 'fn_seat_late_registrant seat anchor found %, expected 1', v_hits_seat
      USING ERRCODE = '55000';
  END IF;

  v_def := replace(v_def, v_old_tbl, v_new_tbl);
  v_def := replace(v_def, v_old_seat, v_new_seat);
  EXECUTE v_def;

  IF (SELECT p.proacl::text FROM pg_catalog.pg_proc p WHERE p.oid = v_sig) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'fn_seat_late_registrant_before_maintenance_gate acl changed'
      USING ERRCODE = '55000';
  END IF;
END $edit_late_reg_seat_chooser$;

-- 3. Tighten autovacuum thresholds on high-churn tournament/promo tables
--    (SHARE UPDATE EXCLUSIVE lock only; non-blocking to concurrent reads/writes).
ALTER TABLE public.tournament_rake_settlements
  SET (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.02);

ALTER TABLE public.tournament_payouts
  SET (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.02);

ALTER TABLE public.tournament_bounty_awards
  SET (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.02);

ALTER TABLE public.accounting_tournament_fee_recognitions
  SET (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.02);

ALTER TABLE public.ca_promo_profit_head_components
  SET (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.02);

-- 4. Declare and assert the exact post-image MD5s and preserved privileges.
DO $post$
DECLARE
  v_spins text := md5(pg_get_functiondef(
    'public.fn_horse_diamond_spins(uuid,text,jsonb)'::regprocedure
  ));
  v_seat text := md5(pg_get_functiondef(
    'public.fn_seat_late_registrant_before_maintenance_gate(uuid,uuid)'::regprocedure
  ));
BEGIN
  IF v_spins IS DISTINCT FROM '1990b9ed604cf7779f53f8ccba2ee849' THEN
    RAISE EXCEPTION 'postimage of fn_horse_diamond_spins drifted: got %', v_spins
      USING ERRCODE = '55000';
  END IF;
  IF v_seat IS DISTINCT FROM '61bad4e45f856ef983a4eb1693d4ec0c' THEN
    RAISE EXCEPTION 'postimage of fn_seat_late_registrant_before_maintenance_gate drifted: got %', v_seat
      USING ERRCODE = '55000';
  END IF;
  IF has_function_privilege('anon', 'public.fn_horse_diamond_spins(uuid,text,jsonb)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_horse_diamond_spins(uuid,text,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.fn_horse_diamond_spins(uuid,text,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_horse_diamond_spins privilege drift' USING ERRCODE = '55000';
  END IF;
  IF has_function_privilege('anon', 'public.fn_seat_late_registrant_before_maintenance_gate(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_seat_late_registrant_before_maintenance_gate(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_seat_late_registrant_before_maintenance_gate privilege drift' USING ERRCODE = '55000';
  END IF;
END $post$;

-- 5. Execute both patched functions before COMMIT in unwound subtransactions
--    to prove the rewritten bodies compile, resolve every schema/column, and
--    enforce their caller boundaries cleanly.
-- @probe-for: public.fn_horse_diamond_spins
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims',
                     jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid())::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  BEGIN
    PERFORM public.fn_horse_diamond_spins(gen_random_uuid(), 'wheel_state', '{}'::jsonb);
    RAISE EXCEPTION 'fn_horse_diamond_spins accepted an authenticated caller';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  v_res := public.fn_horse_diamond_spins(gen_random_uuid(), 'wheel_state', '{}'::jsonb);
  IF COALESCE((v_res->>'ok')::boolean, true) IS NOT FALSE THEN
    RAISE EXCEPTION 'fn_horse_diamond_spins probe unexpected result: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_seat_late_registrant_before_maintenance_gate
DO $probe$
DECLARE
  v_res jsonb;
  v_probe_tourn uuid := gen_random_uuid();
  v_probe_tbl uuid := gen_random_uuid();
  v_probe_seat integer;
BEGIN
  v_res := public.fn_seat_late_registrant_before_maintenance_gate(v_probe_tourn, gen_random_uuid());
  IF v_res->>'reason' IS DISTINCT FROM 'not_running' THEN
    RAISE EXCEPTION 'fn_seat_late_registrant probe unexpected result: %', v_res;
  END IF;

  -- Also execute the exact three-source chair exclusion predicate against the live
  -- tables so catalog/column resolution on table_seats, tournament_players, and
  -- smarter_private.f06_attempts is proved before COMMIT.
  SELECT g.n INTO v_probe_seat
    FROM generate_series(1, 9) AS g(n)
   WHERE NOT EXISTS (
     SELECT 1 FROM public.table_seats s
      WHERE s.table_id = v_probe_tbl AND s.seat_number = g.n AND s.left_at IS NULL
   )
     AND NOT EXISTS (
       SELECT 1 FROM public.tournament_players tp
        WHERE tp.tournament_id = v_probe_tourn
          AND tp.status IN ('registered', 'playing')
          AND tp.table_id = v_probe_tbl
          AND tp.seat_number = g.n
     )
     AND NOT EXISTS (
       SELECT 1 FROM smarter_private.f06_attempts a
        WHERE a.destination_table_id = v_probe_tbl
          AND a.destination_seat_number = g.n
          AND a.state = 'active'
     )
   ORDER BY g.n LIMIT 1;
  IF v_probe_seat IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'late-reg seat exclusion probe expected chair 1, got %', v_probe_seat;
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
