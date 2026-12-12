-- 20261212014124_live_session_gate_on_club_staff_two_factor_rpcs.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- LIVE-SESSION GATE ON CLUB STAFF TWO-FACTOR RPCS (Wave O, 2026-12-12)
--
-- WHAT WAS WRONG:
--   Migration 20261211234043 (PR #13237) added two browser-callable
--   SECURITY DEFINER RPCs for per-club staff two-factor readiness and rule
--   management, landing after 20261211015845 and 20261211232145 without the
--   estate live-session guard (public.fn_caller_session_is_live()):
--     1. public.fn_ca_club_staff_second_factor_readiness(uuid)
--        Owner-only read of club staff 2FA enrolment counts. Without the gate,
--        a signed-out club owner's revoked 7-day JWT can still read club staff
--        2FA readiness.
--     2. public.fn_ca_set_club_staff_second_factor_rule(uuid,boolean)
--        Owner-only security-policy write that turns staff 2FA enforcement ON
--        or OFF and logs to public.audit_trail. It unconditionally checks
--        public.fn_caller_has_aal2(), which inspects only the JWT's aal claim
--        (not auth.sessions), so a stolen or signed-out 7-day aal2 JWT could
--        disable a club's staff 2FA requirement after sign-out.
--   (The two internal helpers in 20261211234043 -
--   fn_ca_club_staff_second_factor_counts and fn_ca_caller_owns_club - are
--   revoked from PUBLIC, anon and authenticated and granted only to
--   service_role. fn_ca_second_factor_required() is a pure boolean guard
--   predicate called by fn_ca_require_second_factor() and
--   fn_ca_my_second_factor_status(), matching 20261211030036.)
--
-- WHAT THIS CHANGES:
--   Following the exact anchored in-place rewrite pattern of 20261211015845
--   and 20261211232145:
--     - Inserts the estate live-session refusal as the very first statement
--       after the top-level BEGIN of both functions:
--         IF NOT public.fn_caller_session_is_live() THEN
--           RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
--         END IF;
--     - Preserves 100% of every body, owner, ACL, SECURITY DEFINER attribute,
--       SET search_path and volatility, asserting each unchanged per function.
--     - Proves both functions refuse a signed-out session (even with aal2)
--       with SQLSTATE 28000 inside self-unwinding -- @probe-for blocks before
--       COMMIT.
--
-- WHY NOT THE WINDOW: two CREATE OR REPLACE FUNCTION statements in one
-- transaction (one schema-cache reload), no table altered, no table lock.
-- periodic-work: none added.
--
-- @live-proof: (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('fn_ca_club_staff_second_factor_readiness', 'fn_ca_set_club_staff_second_factor_rule') AND strpos(p.prosrc, 'IF NOT public.fn_caller_session_is_live() THEN') > 0) = 2

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE TEMP TABLE pg_temp.ca_club_staff_2fa_live_session_doors (
  sig text PRIMARY KEY
) ON COMMIT DROP;

INSERT INTO pg_temp.ca_club_staff_2fa_live_session_doors (sig) VALUES
  ('public.fn_ca_club_staff_second_factor_readiness(uuid)'),
  ('public.fn_ca_set_club_staff_second_factor_rule(uuid,boolean)');

DO $gate$
DECLARE
  c_header      constant text := E'\nAS $function$\n';
  c_live_guard  constant text := E'\n  -- A dead session moves no money and changes no role (20261212014124).\n'
    || E'  IF NOT public.fn_caller_session_is_live() THEN\n'
    || E'    RAISE EXCEPTION ''SESSION_REVOKED: this session is signed out - sign in again'' USING ERRCODE = ''28000'';\n'
    || E'  END IF;';
  r        record;
  v_oid    oid;
  v_lang   name;
  v_strict boolean;
  v_def    text;
  v_head   integer;
  v_body   text;
  v_prefix text;
  v_at     integer;
  v_new    text;
  v_before record;
  v_after  record;
  v_gated  integer := 0;
  v_skip   integer := 0;
  v_absent text[] := ARRAY[]::text[];
BEGIN
  FOR r IN SELECT sig FROM pg_temp.ca_club_staff_2fa_live_session_doors ORDER BY sig LOOP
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
    IF strpos(v_def, 'fn_caller_session_is_live()') > 0 THEN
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

    v_new := left(v_def, v_at) || c_live_guard || substr(v_def, v_at + 1);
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
    RAISE NOTICE 'club-staff 2fa live-session gate: not present, skipped: %', array_to_string(v_absent, ', ');
  END IF;
  RAISE NOTICE 'club-staff 2fa live-session gate: % doors gated, % already asked, % not present', v_gated, v_skip, cardinality(v_absent);
END
$gate$;

-- Probes: prove each door refuses a revoked browser session (even aal2) with
-- SQLSTATE 28000 before reading or writing any table, inside self-unwinding
-- subtransactions.

-- @probe-for: public.fn_ca_club_staff_second_factor_readiness
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid(), 'session_id', gen_random_uuid(), 'aal', 'aal2')::text, true);
  IF public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'live-session probe: a session that does not exist reads as live';
  END IF;
  IF to_regprocedure('public.fn_ca_club_staff_second_factor_readiness(uuid)') IS NOT NULL THEN
    BEGIN
      PERFORM public.fn_ca_club_staff_second_factor_readiness(NULL::uuid);
      RAISE EXCEPTION 'live-session probe: public.fn_ca_club_staff_second_factor_readiness answered a signed-out session' USING ERRCODE = 'P0D01';
    EXCEPTION WHEN SQLSTATE '28000' THEN
      NULL;
    END;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_set_club_staff_second_factor_rule
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid(), 'session_id', gen_random_uuid(), 'aal', 'aal2')::text, true);
  IF public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'live-session probe: a session that does not exist reads as live';
  END IF;
  IF to_regprocedure('public.fn_ca_set_club_staff_second_factor_rule(uuid,boolean)') IS NOT NULL THEN
    BEGIN
      PERFORM public.fn_ca_set_club_staff_second_factor_rule(NULL::uuid, NULL::boolean);
      RAISE EXCEPTION 'live-session probe: public.fn_ca_set_club_staff_second_factor_rule answered a signed-out session' USING ERRCODE = 'P0D01';
    EXCEPTION WHEN SQLSTATE '28000' THEN
      NULL;
    END;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
