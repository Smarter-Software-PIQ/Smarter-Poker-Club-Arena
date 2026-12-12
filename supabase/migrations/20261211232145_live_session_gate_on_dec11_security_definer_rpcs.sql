-- 20261211232145_live_session_gate_on_dec11_security_definer_rpcs.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- LIVE-SESSION GATE ON SEVEN DEC 11 SECURITY DEFINER RPCS (Wave N, 2026-12-11)
--
-- WHAT WAS WRONG:
--   Migration 20261211015845 gated 82 money and role doors with
--   public.fn_caller_session_is_live() so revoked 7-day JWTs cannot move chips
--   or alter privileges after sign-out. Seven SECURITY DEFINER RPCs added or
--   redefined on 2026-12-11 were either intentionally left to their owning
--   migrations or landed after 20261211015845 without that gate:
--     1. public.fn_promo_disburse(text,uuid,text,uuid,numeric,text,uuid,uuid)
--     2. public.fn_ca_emergency_money_freeze_open(text)
--     3. public.fn_ca_emergency_money_freeze_clear(text)
--     4. public.fn_cashier_set_ticket_send_limit(uuid,numeric)
--     5. public.redeem_referral_code(uuid,text)
--     6. public.fn_ca_integrity_review_queue(uuid,text,integer,integer)
--     7. public.fn_ca_integrity_escalate_pair(uuid,text,uuid,uuid,text,text)
--   Additionally, the two owner emergency-freeze controls
--   (fn_ca_emergency_money_freeze_open and fn_ca_emergency_money_freeze_clear)
--   did not yet call public.fn_ca_require_second_factor().
--
-- WHAT THIS CHANGES:
--   Following the exact anchored in-place rewrite pattern of 20261211015845 and
--   20261211030036:
--     - Inserts the estate live-session refusal as the very first statement
--       after the top-level BEGIN of all seven functions:
--         IF NOT public.fn_caller_session_is_live() THEN
--           RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
--         END IF;
--     - On fn_ca_emergency_money_freeze_open(text) and
--       fn_ca_emergency_money_freeze_clear(text), also inserts
--       PERFORM public.fn_ca_require_second_factor(); immediately after the
--       live-session guard (so a revoked session fails with SQLSTATE 28000
--       first, and a live staff session then checks the second-factor policy).
--     - Preserves 100% of every body, owner, ACL, SECURITY DEFINER attribute,
--       SET search_path and volatility, asserting each unchanged per function.
--     - Proves every function refuses a signed-out session with SQLSTATE 28000
--       inside self-unwinding -- @probe-for blocks before COMMIT.
--
-- WHY NOT THE WINDOW: seven CREATE OR REPLACE FUNCTION statements in one
-- transaction (one schema-cache reload), no table altered, no table lock.
-- periodic-work: none added.
--
-- @live-proof: (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('fn_promo_disburse', 'fn_ca_emergency_money_freeze_open', 'fn_ca_emergency_money_freeze_clear', 'fn_cashier_set_ticket_send_limit', 'redeem_referral_code', 'fn_ca_integrity_review_queue', 'fn_ca_integrity_escalate_pair') AND strpos(p.prosrc, 'IF NOT public.fn_caller_session_is_live() THEN') > 0) = 7 AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('fn_ca_emergency_money_freeze_open', 'fn_ca_emergency_money_freeze_clear') AND strpos(p.prosrc, 'PERFORM public.fn_ca_require_second_factor();') > 0) = 2

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE TEMP TABLE pg_temp.ca_dec11_live_session_doors (
  sig text PRIMARY KEY,
  require_second_factor boolean NOT NULL DEFAULT false
) ON COMMIT DROP;

INSERT INTO pg_temp.ca_dec11_live_session_doors (sig, require_second_factor) VALUES
  ('public.fn_promo_disburse(text,uuid,text,uuid,numeric,text,uuid,uuid)', false),
  ('public.fn_ca_emergency_money_freeze_open(text)', true),
  ('public.fn_ca_emergency_money_freeze_clear(text)', true),
  ('public.fn_cashier_set_ticket_send_limit(uuid,numeric)', false),
  ('public.redeem_referral_code(uuid,text)', false),
  ('public.fn_ca_integrity_review_queue(uuid,text,integer,integer)', false),
  ('public.fn_ca_integrity_escalate_pair(uuid,text,uuid,uuid,text,text)', false);

DO $gate$
DECLARE
  c_header      constant text := E'\nAS $function$\n';
  c_live_guard  constant text := E'\n  -- A dead session moves no money and changes no role (20261211232145).\n'
    || E'  IF NOT public.fn_caller_session_is_live() THEN\n'
    || E'    RAISE EXCEPTION ''SESSION_REVOKED: this session is signed out - sign in again'' USING ERRCODE = ''28000'';\n'
    || E'  END IF;';
  c_2fa_guard   constant text := E'\n  -- Staff action: second factor when its policy row says so (20261211232145).\n'
    || E'  PERFORM public.fn_ca_require_second_factor();';
  r        record;
  v_oid    oid;
  v_lang   name;
  v_strict boolean;
  v_def    text;
  v_head   integer;
  v_body   text;
  v_prefix text;
  v_at     integer;
  v_insert text;
  v_new    text;
  v_before record;
  v_after  record;
  v_gated  integer := 0;
  v_skip   integer := 0;
  v_absent text[] := ARRAY[]::text[];
BEGIN
  FOR r IN SELECT sig, require_second_factor FROM pg_temp.ca_dec11_live_session_doors ORDER BY sig LOOP
    v_oid := to_regprocedure(r.sig);
    IF v_oid IS NULL THEN
      v_absent := v_absent || r.sig;
      CONTINUE;
    END IF;

    SELECT l.lanname, p.proisstrict INTO v_lang, v_strict
      FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang WHERE p.oid = v_oid;
    IF v_lang <> 'plpgsql' THEN
      RAISE EXCEPTION 'live-session gate: % is %, not plpgsql', r.sig, v_lang;
    END IF;
    IF v_strict THEN
      RAISE EXCEPTION 'live-session gate: % is STRICT; its guard cannot be proven', r.sig;
    END IF;

    v_def := pg_get_functiondef(v_oid);
    v_insert := '';
    IF strpos(v_def, 'fn_caller_session_is_live()') = 0 THEN
      v_insert := v_insert || c_live_guard;
    END IF;
    IF r.require_second_factor AND strpos(v_def, 'PERFORM public.fn_ca_require_second_factor();') = 0 THEN
      v_insert := v_insert || c_2fa_guard;
    END IF;

    IF v_insert = '' THEN
      v_skip := v_skip + 1;
      CONTINUE;
    END IF;

    v_head := strpos(v_def, c_header);
    IF v_head = 0 THEN
      RAISE EXCEPTION 'live-session gate: % is not quoted with $function$', r.sig;
    END IF;
    v_head := v_head + length(c_header) - 1;
    v_body := substr(v_def, v_head + 1);
    v_prefix := regexp_replace(v_body, '\mbegin\M[\s\S]*$', '', 'i');
    IF v_prefix = v_body
       OR v_prefix !~* '^\s*(declare\M[\s\S]*)?$'
       OR v_prefix !~ '(^|\n)[ \t]*$'
       OR strpos(v_prefix, '/*') > 0 THEN
      RAISE EXCEPTION 'live-session gate: cannot place the guard in % (top-level BEGIN not found where expected)', r.sig;
    END IF;
    v_at := v_head + length(v_prefix) + length('BEGIN');

    SELECT p.proowner, p.proacl::text AS acl, p.prosecdef, p.proconfig::text AS cfg, p.provolatile
      INTO v_before FROM pg_proc p WHERE p.oid = v_oid;

    v_new := left(v_def, v_at) || v_insert || substr(v_def, v_at + 1);
    EXECUTE v_new;

    SELECT p.proowner, p.proacl::text AS acl, p.prosecdef, p.proconfig::text AS cfg, p.provolatile
      INTO v_after FROM pg_proc p WHERE p.oid = v_oid;
    IF v_after IS DISTINCT FROM v_before THEN
      RAISE EXCEPTION 'live-session gate: % changed owner, ACL, security or settings', r.sig;
    END IF;
    IF pg_get_functiondef(v_oid) IS DISTINCT FROM v_new THEN
      RAISE EXCEPTION 'live-session gate: % does not read back as the rewritten text', r.sig;
    END IF;
    v_gated := v_gated + 1;
  END LOOP;

  IF cardinality(v_absent) > 0 THEN
    RAISE NOTICE 'dec11 live-session gate: not present, skipped: %', array_to_string(v_absent, ', ');
  END IF;
  RAISE NOTICE 'dec11 live-session gate: % doors gated, % already asked, % not present', v_gated, v_skip, cardinality(v_absent);
END
$gate$;

-- Probes: prove each door refuses a revoked browser session with SQLSTATE 28000
-- before reading or writing any table, inside self-unwinding subtransactions.

-- @probe-for: public.fn_promo_disburse
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid(), 'session_id', gen_random_uuid())::text, true);
  IF public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'live-session probe: a session that does not exist reads as live';
  END IF;
  IF to_regprocedure('public.fn_promo_disburse(text,uuid,text,uuid,numeric,text,uuid,uuid)') IS NOT NULL THEN
    BEGIN
      PERFORM public.fn_promo_disburse(NULL::text, NULL::uuid, NULL::text, NULL::uuid, NULL::numeric, NULL::text, NULL::uuid, NULL::uuid);
      RAISE EXCEPTION 'live-session probe: public.fn_promo_disburse answered a signed-out session' USING ERRCODE = 'P0D01';
    EXCEPTION WHEN SQLSTATE '28000' THEN
      NULL;
    END;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_emergency_money_freeze_open
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid(), 'session_id', gen_random_uuid())::text, true);
  IF public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'live-session probe: a session that does not exist reads as live';
  END IF;
  IF to_regprocedure('public.fn_ca_emergency_money_freeze_open(text)') IS NOT NULL THEN
    BEGIN
      PERFORM public.fn_ca_emergency_money_freeze_open(NULL::text);
      RAISE EXCEPTION 'live-session probe: public.fn_ca_emergency_money_freeze_open answered a signed-out session' USING ERRCODE = 'P0D01';
    EXCEPTION WHEN SQLSTATE '28000' THEN
      NULL;
    END;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_emergency_money_freeze_clear
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid(), 'session_id', gen_random_uuid())::text, true);
  IF public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'live-session probe: a session that does not exist reads as live';
  END IF;
  IF to_regprocedure('public.fn_ca_emergency_money_freeze_clear(text)') IS NOT NULL THEN
    BEGIN
      PERFORM public.fn_ca_emergency_money_freeze_clear(NULL::text);
      RAISE EXCEPTION 'live-session probe: public.fn_ca_emergency_money_freeze_clear answered a signed-out session' USING ERRCODE = 'P0D01';
    EXCEPTION WHEN SQLSTATE '28000' THEN
      NULL;
    END;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cashier_set_ticket_send_limit
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid(), 'session_id', gen_random_uuid())::text, true);
  IF public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'live-session probe: a session that does not exist reads as live';
  END IF;
  IF to_regprocedure('public.fn_cashier_set_ticket_send_limit(uuid,numeric)') IS NOT NULL THEN
    BEGIN
      PERFORM public.fn_cashier_set_ticket_send_limit(NULL::uuid, NULL::numeric);
      RAISE EXCEPTION 'live-session probe: public.fn_cashier_set_ticket_send_limit answered a signed-out session' USING ERRCODE = 'P0D01';
    EXCEPTION WHEN SQLSTATE '28000' THEN
      NULL;
    END;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.redeem_referral_code
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid(), 'session_id', gen_random_uuid())::text, true);
  IF public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'live-session probe: a session that does not exist reads as live';
  END IF;
  IF to_regprocedure('public.redeem_referral_code(uuid,text)') IS NOT NULL THEN
    BEGIN
      PERFORM public.redeem_referral_code(NULL::uuid, NULL::text);
      RAISE EXCEPTION 'live-session probe: public.redeem_referral_code answered a signed-out session' USING ERRCODE = 'P0D01';
    EXCEPTION WHEN SQLSTATE '28000' THEN
      NULL;
    END;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_integrity_review_queue
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid(), 'session_id', gen_random_uuid())::text, true);
  IF public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'live-session probe: a session that does not exist reads as live';
  END IF;
  IF to_regprocedure('public.fn_ca_integrity_review_queue(uuid,text,integer,integer)') IS NOT NULL THEN
    BEGIN
      PERFORM public.fn_ca_integrity_review_queue(NULL::uuid, NULL::text, NULL::integer, NULL::integer);
      RAISE EXCEPTION 'live-session probe: public.fn_ca_integrity_review_queue answered a signed-out session' USING ERRCODE = 'P0D01';
    EXCEPTION WHEN SQLSTATE '28000' THEN
      NULL;
    END;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_integrity_escalate_pair
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid(), 'session_id', gen_random_uuid())::text, true);
  IF public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'live-session probe: a session that does not exist reads as live';
  END IF;
  IF to_regprocedure('public.fn_ca_integrity_escalate_pair(uuid,text,uuid,uuid,text,text)') IS NOT NULL THEN
    BEGIN
      PERFORM public.fn_ca_integrity_escalate_pair(NULL::uuid, NULL::text, NULL::uuid, NULL::uuid, NULL::text, NULL::text);
      RAISE EXCEPTION 'live-session probe: public.fn_ca_integrity_escalate_pair answered a signed-out session' USING ERRCODE = 'P0D01';
    EXCEPTION WHEN SQLSTATE '28000' THEN
      NULL;
    END;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
