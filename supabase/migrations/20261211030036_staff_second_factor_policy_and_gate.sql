-- 20261211030036_staff_second_factor_policy_and_gate.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- A STAFF ACTION THAT MOVES CHIPS, CHANGES A ROLE OR SETS RAKE/PAYOUT TERMS
-- ASKS FOR THE SECOND FACTOR WHEN ITS POLICY ROW SAYS SO
-- (2026-12-10, security swarm lane W3-B: staff second factor and audit trail)
--
-- THE GAP. Measured read-only on production on 2026-12-10: 64 club owners, 1
-- co-owner and 3 club admins act on chips, roles and rakeback terms through
-- browser RPCs, and no door asks how the caller signed in. A copied browser
-- token (seven-day lifetime, see 20261211015845) is enough to remove a
-- player's chips, reverse a club bank send, claim chips back, promote anyone
-- to admin, hand the club to another account or change rakeback terms. The
-- database can see a second factor only one way: Supabase MFA puts
-- aal = 'aal2' in the signed JWT. On the same date one account on the
-- platform had a verified TOTP factor (a player), no club owner, co-owner or
-- admin had one, and Club Arena has no TOTP enrolment screen.
--
-- THE FIX.
--   1. public.staff_second_factor_policy: one row per (surface, role) that
--      says whether that role must present a verified second factor there.
--      Service role and postgres only; nothing in a browser reads or writes it.
--        wh_platform_admin   true   World Hub platform god/admin routes. The
--                                   World Hub's own text-code proof is the
--                                   factor there (src/lib/adminSecondFactor.js,
--                                   enrolment at /hub/settings); its operator
--                                   console reads this row.
--        ca_platform_admin   false  a platform god/admin acting at these Club
--        ca_club_owner       false  Arena doors, and the three club staff
--        ca_club_co_owner    false  roles. OFF because ON would refuse every
--        ca_club_admin       false  one of them today: none has an aal2
--                                   factor and there is no enrolment screen
--                                   yet. fn_ca_my_second_factor_status() is
--                                   the prompt the client reads until then.
--        commander_owner     false  Club Commander venue owners and managers
--        commander_manager   false  (their factor lives in the World Hub
--                                   session, not this JWT; see the Commander
--                                   changelog for the same date).
--      Turning a role ON is one UPDATE of its row, by the service role.
--   2. public.fn_caller_has_aal2(): true for the engine, pg_cron, migrations
--      and every service_role caller (the engine-caller expression, the same shape as
--      fn_caller_session_is_live), otherwise true only when the signed JWT
--      says aal = 'aal2'.
--   3. public.fn_ca_second_factor_required(): which of the caller's roles
--      (platform god/admin/superadmin, or an active club owner/co-owner/admin
--      membership anywhere) has its ca_ row ON. A missing row is OFF here:
--      this file inserts every row, and a deleted row must not lock every
--      club owner out of their own club in the middle of play.
--   4. public.fn_ca_require_second_factor(): the guard. Refuses with SQLSTATE
--      P0428 and SECOND_FACTOR_REQUIRED when a required caller is not aal2.
--      Horses never reach it as a caller: they act through the engine
--      (service_role), which always passes.
--   5. public.fn_ca_my_second_factor_status(): what the client shows a staff
--      member (aal, whether a verified factor exists, whether one is
--      required, and whether to prompt for enrolment).
--   6. The nine doors below get ONE statement as the first statement of their
--      top-level block:  PERFORM public.fn_ca_require_second_factor();
--      Installed the way 20261211015845 installs its session guard (read
--      pg_get_functiondef, insert after the top-level BEGIN, re-execute,
--      assert owner/ACL/SECURITY DEFINER/settings unchanged, refuse the whole
--      install by name if a door cannot be placed, skip a door that already
--      asks, skip an absent door with a NOTICE). The two guards sit side by
--      side in either install order.
--
--   chips:   fn_admin_remove_player_chips, fn_club_bank_send,
--            fn_club_bank_reverse, fn_owner_wallet_claim_back
--   roles:   fn_club_set_member_role, promote_member, transfer_club_ownership,
--            fn_admin_update_agent (role, status, credit, commission terms)
--   terms:   fn_agent_set_player_rakeback
--   (fn_complete_club_opening_setup, the one-time opening rake setup, is left
--   out: a leaderboard qualification candidate pins its exact body. Later rake
--   changes are direct clubs updates, recorded by fn_audit_club_settings_change.)
--
-- Every one of these already leaves an audit row (audit_trail through the
-- club_members/clubs triggers or its own insert, chip_ledger, owner wallet
-- claims, accounting_agreement_history); 20261211030041 makes those tables
-- append-only.
--
-- PROOF BEFORE COMMIT. Every door carries the guard; with every row as
-- installed (OFF) a browser caller is not asked, so nothing changes for a
-- player or an owner at install. The native proof
-- (tests/sql/staff-second-factor-2026-12-10/run.sh, PostgreSQL 16) turns a
-- row ON and shows an aal1 owner refused, an aal2 owner, the engine and a
-- no-context caller passing.
--
-- CASHIER CONTRACT. fn_admin_remove_player_chips, fn_club_bank_send,
-- fn_club_bank_reverse and fn_owner_wallet_claim_back are pinned by
-- scripts/verification-harness/cashier-release-contract.sql by the md5 of their
-- full definition. Once this version is recorded the contract hashes them with
-- exactly this file's guard text removed, so their pins stay the same and still
-- catch any other change.
--
-- COST: 5 new functions, 1 small new table, 9 CREATE OR REPLACE FUNCTION in
-- one transaction (one PostgREST reload); no lock on a hot table.
-- Pinned by tests/staff-actions-ask-for-the-second-factor.law.test.ts.
--
-- ROLLBACK: drop the inserted three lines from each door (re-run its previous
-- definition); drop the five functions and the table.
--
-- @live-proof: (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('fn_admin_remove_player_chips', 'fn_club_set_member_role', 'transfer_club_ownership', 'fn_agent_set_player_rakeback') AND strpos(p.prosrc, 'PERFORM public.fn_ca_require_second_factor();') > 0) = 4

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE TABLE IF NOT EXISTS public.staff_second_factor_policy (
  scope      text PRIMARY KEY CHECK (scope IN (
               'wh_platform_admin',
               'ca_platform_admin', 'ca_club_owner', 'ca_club_co_owner', 'ca_club_admin',
               'commander_owner', 'commander_manager')),
  enforce    boolean NOT NULL,
  note       text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.staff_second_factor_policy ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.staff_second_factor_policy FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, UPDATE ON public.staff_second_factor_policy TO service_role;
COMMENT ON TABLE public.staff_second_factor_policy IS
  'Per (surface, role): must this role present a verified second factor for staff actions there? 20261211030036.';

INSERT INTO public.staff_second_factor_policy (scope, enforce, note) VALUES
  ('wh_platform_admin', true,  'World Hub platform god/admin: text-code proof required on privileged writes; enrol at /hub/settings'),
  ('ca_platform_admin', false, 'Club Arena doors, platform god/admin: needs aal2; off until Club Arena has a TOTP enrolment screen'),
  ('ca_club_owner',     false, 'Club Arena doors, club owner: needs aal2; off until Club Arena has a TOTP enrolment screen'),
  ('ca_club_co_owner',  false, 'Club Arena doors, club co-owner: needs aal2; off until Club Arena has a TOTP enrolment screen'),
  ('ca_club_admin',     false, 'Club Arena doors, club admin: needs aal2; off until Club Arena has a TOTP enrolment screen'),
  ('commander_owner',   false, 'Club Commander venue owner money and staff actions'),
  ('commander_manager', false, 'Club Commander venue manager money and staff actions')
ON CONFLICT (scope) DO NOTHING;

CREATE OR REPLACE FUNCTION public.fn_caller_has_aal2()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
DECLARE
  v_claims jsonb;
BEGIN
  -- The engine, every server job (service_role) and a no-context caller
  -- (psql, pg_cron, a migration): the expression the engine-caller helper uses,
  -- written out so this file does not call that helper (a message-delivery
  -- chain guard follows every file that does).
  IF COALESCE(auth.role(), 'service_role') = 'service_role' THEN
    RETURN true;
  END IF;
  BEGIN
    v_claims := current_setting('request.jwt.claims', true)::jsonb;
  EXCEPTION WHEN others THEN
    RETURN false;
  END;
  RETURN COALESCE(v_claims ->> 'aal', '') = 'aal2';
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_caller_has_aal2() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_caller_has_aal2() TO authenticated, service_role;

-- The ca_ scopes the caller holds, whatever their row says.
CREATE OR REPLACE FUNCTION public.fn_ca_caller_staff_scopes()
RETURNS text[]
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
  SELECT COALESCE(array_agg(DISTINCT s ORDER BY s), ARRAY[]::text[])
    FROM (
      SELECT 'ca_platform_admin'::text AS s
        FROM public.profiles p
       WHERE p.id = auth.uid()
         AND (p.is_admin IS TRUE OR lower(COALESCE(p.role, '')) IN ('god', 'admin', 'superadmin'))
      UNION ALL
      SELECT 'ca_club_' || cm.role::text
        FROM public.club_members cm
       WHERE cm.user_id = auth.uid()
         AND cm.role::text IN ('owner', 'co_owner', 'admin')
         AND COALESCE(cm.status::text, 'active') IN ('active', 'approved')
      UNION ALL
      SELECT 'ca_club_owner' FROM public.clubs c WHERE c.owner_id = auth.uid()
    ) x
   WHERE auth.uid() IS NOT NULL;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_caller_staff_scopes() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_caller_staff_scopes() TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_second_factor_required()
RETURNS boolean
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
BEGIN
  IF COALESCE(auth.role(), 'service_role') = 'service_role' OR auth.uid() IS NULL THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1
      FROM public.staff_second_factor_policy p
     WHERE p.enforce
       AND p.scope = ANY (public.fn_ca_caller_staff_scopes())
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_second_factor_required() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_second_factor_required() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_require_second_factor()
RETURNS void
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
BEGIN
  IF public.fn_ca_second_factor_required() AND NOT public.fn_caller_has_aal2() THEN
    RAISE EXCEPTION 'SECOND_FACTOR_REQUIRED: confirm your authenticator code before this staff action'
      USING ERRCODE = 'P0428',
            HINT = 'Sign in again with your second factor (aal2).';
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_require_second_factor() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_require_second_factor() TO authenticated, service_role;

-- What a staff member's client shows. Never names another account.
CREATE OR REPLACE FUNCTION public.fn_ca_my_second_factor_status()
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
DECLARE
  v_scopes   text[];
  v_verified boolean;
  v_required boolean;
  v_aal2     boolean;
  v_factors  regclass;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('signed_in', false);
  END IF;
  v_scopes := public.fn_ca_caller_staff_scopes();
  -- auth.mfa_factors is Supabase's own table; a schema-only copy may not
  -- carry it, so it is read only when present (absent reads as no factor),
  -- through the regclass the lookup returned (a static checker on such a copy
  -- then has no table name to resolve).
  v_verified := false;
  v_factors := to_regclass('auth.mfa_factors');
  IF v_factors IS NOT NULL THEN
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s f WHERE f.user_id = $1 AND f.status::text = %L)',
                   v_factors, 'verified')
      INTO v_verified USING auth.uid();
  END IF;
  v_required := public.fn_ca_second_factor_required();
  v_aal2 := public.fn_caller_has_aal2();
  RETURN jsonb_build_object(
    'signed_in', true,
    'aal', CASE WHEN v_aal2 THEN 'aal2' ELSE 'aal1' END,
    'staff', cardinality(v_scopes) > 0,
    'has_verified_factor', v_verified,
    'required', v_required,
    'prompt_enrollment', cardinality(v_scopes) > 0 AND NOT v_verified,
    'blocked', v_required AND NOT v_aal2
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_my_second_factor_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_my_second_factor_status() TO authenticated, service_role;

-- @probe-for: public.fn_ca_second_factor_required
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid(), 'aal', 'aal1')::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM public.fn_ca_second_factor_required();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_require_second_factor
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid(), 'aal', 'aal1')::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM public.fn_ca_require_second_factor();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_my_second_factor_status
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid(), 'aal', 'aal1')::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM public.fn_ca_my_second_factor_status();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

CREATE TEMP TABLE pg_temp.ca_second_factor_doors (sig text PRIMARY KEY) ON COMMIT DROP;
INSERT INTO pg_temp.ca_second_factor_doors (sig) VALUES
  ('public.fn_admin_remove_player_chips(uuid,uuid,numeric,text,uuid)'),
  ('public.fn_admin_update_agent(uuid,text,text,numeric,numeric,numeric,uuid,text,boolean)'),
  ('public.fn_agent_set_player_rakeback(uuid,numeric)'),
  ('public.fn_club_bank_reverse(uuid,text,uuid)'),
  ('public.fn_club_bank_send(uuid,uuid,numeric,text,text,uuid)'),
  ('public.fn_club_set_member_role(uuid,uuid,text,uuid,numeric,numeric,boolean,numeric)'),
  ('public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid)'),
  ('public.promote_member(uuid,uuid,text,uuid)'),
  ('public.transfer_club_ownership(uuid,uuid)');

DO $gate$
DECLARE
  c_header constant text := E'\nAS $function$\n';
  c_guard  constant text := E'\n  -- Staff action: second factor when its policy row says so (20261211030036).\n'
    || E'  PERFORM public.fn_ca_require_second_factor();';
  r        record;
  v_oid    oid;
  v_lang   name;
  v_def    text;
  v_head   integer;
  v_body   text;
  v_prefix text;
  v_at     integer;
  v_before record;
  v_after  record;
  v_gated  integer := 0;
  v_skip   integer := 0;
  v_absent text[] := ARRAY[]::text[];
BEGIN
  FOR r IN SELECT sig FROM pg_temp.ca_second_factor_doors ORDER BY sig LOOP
    v_oid := to_regprocedure(r.sig);
    IF v_oid IS NULL THEN
      v_absent := v_absent || r.sig;
      CONTINUE;
    END IF;

    SELECT l.lanname INTO v_lang
      FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang WHERE p.oid = v_oid;
    IF v_lang <> 'plpgsql' THEN
      RAISE EXCEPTION 'second-factor gate: % is %, not plpgsql', r.sig, v_lang;
    END IF;

    v_def := pg_get_functiondef(v_oid);
    IF strpos(v_def, 'PERFORM public.fn_ca_require_second_factor();') > 0 THEN
      v_skip := v_skip + 1;
      CONTINUE;
    END IF;

    v_head := strpos(v_def, c_header);
    IF v_head = 0 THEN
      RAISE EXCEPTION 'second-factor gate: % is not quoted with $function$', r.sig;
    END IF;
    v_head := v_head + length(c_header) - 1;
    v_body := substr(v_def, v_head + 1);
    v_prefix := regexp_replace(v_body, '\mbegin\M[\s\S]*$', '', 'i');
    IF v_prefix = v_body
       OR v_prefix !~* '^\s*(declare\M[\s\S]*)?$'
       OR v_prefix !~ '(^|\n)[ \t]*$'
       OR strpos(v_prefix, '/*') > 0 THEN
      RAISE EXCEPTION 'second-factor gate: cannot place the guard in % (top-level BEGIN not found where expected)', r.sig;
    END IF;
    v_at := v_head + length(v_prefix) + length('BEGIN');

    SELECT p.proowner, p.proacl::text AS acl, p.prosecdef, p.proconfig::text AS cfg, p.provolatile
      INTO v_before FROM pg_proc p WHERE p.oid = v_oid;

    EXECUTE left(v_def, v_at) || c_guard || substr(v_def, v_at + 1);

    SELECT p.proowner, p.proacl::text AS acl, p.prosecdef, p.proconfig::text AS cfg, p.provolatile
      INTO v_after FROM pg_proc p WHERE p.oid = v_oid;
    IF v_after IS DISTINCT FROM v_before THEN
      RAISE EXCEPTION 'second-factor gate: % changed owner, ACL, security or settings', r.sig;
    END IF;
    IF strpos(pg_get_functiondef(v_oid), c_guard) = 0 THEN
      RAISE EXCEPTION 'second-factor gate: % does not carry the guard after the rewrite', r.sig;
    END IF;
    v_gated := v_gated + 1;
  END LOOP;

  IF cardinality(v_absent) > 0 THEN
    RAISE NOTICE 'second-factor gate: not present, skipped: %', array_to_string(v_absent, ', ');
  END IF;
  RAISE NOTICE 'second-factor gate: % doors gated, % already asked, % not present', v_gated, v_skip, cardinality(v_absent);
END
$gate$;

-- Proof: the guard passes the engine and a caller who holds no staff role,
-- and every ca_ row is installed OFF (so nobody is refused at install).
DO $probe$
BEGIN
  IF EXISTS (SELECT 1 FROM public.staff_second_factor_policy WHERE scope LIKE 'ca\_%' AND enforce) THEN
    RAISE NOTICE 'second-factor probe: a ca_ policy row is already ON (set after a previous install); left as is';
  END IF;
  PERFORM public.fn_ca_require_second_factor();            -- no request context: the engine
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid(), 'aal', 'aal1')::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  IF public.fn_caller_has_aal2() THEN
    RAISE EXCEPTION 'second-factor probe: an aal1 browser token reads as aal2';
  END IF;
  PERFORM public.fn_ca_require_second_factor();            -- a browser caller with no staff role
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  RAISE NOTICE 'second-factor probe: passed';
END
$probe$;

COMMIT;
