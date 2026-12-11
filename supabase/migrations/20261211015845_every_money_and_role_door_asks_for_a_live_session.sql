-- 20261211015845_every_money_and_role_door_asks_for_a_live_session.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- EVERY MONEY AND ROLE DOOR ASKS FOR A LIVE SESSION
-- (2026-12-10, security swarm lane W2-A: signed-in sessions)
--
-- THE HOLE. This project issues SEVEN-DAY access tokens. Measured read-only on
-- production on 2026-12-10 without reading any token: of 7,301 sessions
-- created in the last 30 days, the median first refresh came 615,015 s after
-- the session was created (p25 254,376 s, p75 756,365 s), and only 12
-- sessions refreshed at all in the last three days while 2,514 were created.
-- A one-hour token would refresh about every 3,500 s. PostgREST verifies a
-- JWT by signature and exp only, so a token whose session was signed out
-- (this device, another device, an admin, a password change) stays a valid
-- credential at the database for up to a week.
--
-- 20260903213000 (a dead session moves no money) added
-- public.fn_caller_session_is_live() and asked it at the three cash buy-in
-- doors; later work asked it at the tournament register/unregister doors,
-- the cash join, send_wallet_diamond_transfer and the Diamond staff desk (47
-- functions on 2026-12-10). The doors below still took a signed-out token:
-- cashier sends and claim-backs, agent/club/owner/promo/union wallet moves,
-- cash-out request/approve/release, chip requests and credit reviews and
-- payments, diamond purchases and diamond games (crash, plinko, choice,
-- bonus, wheel), tickets, the shop, stream gifts, chip minting from diamonds,
-- and every role, membership, agent tree, rakeback-terms, club ownership,
-- union expulsion and game-config writer.
--
-- THE FIX. Each door listed below gets ONE statement as the first statement
-- of its top-level block, the same refusal atomic_table_buyin gives:
--
--   IF NOT public.fn_caller_session_is_live() THEN
--     RAISE EXCEPTION 'SESSION_REVOKED: ...' USING ERRCODE = '28000';
--   END IF;
--
-- Nothing else in any body changes. The engine, pg_cron, migrations and
-- every service_role caller pass (fn_caller_is_engine() inside
-- fn_caller_session_is_live), so horses, settlement and server routes are
-- untouched; only a browser token whose session row is gone is refused.
-- SQLSTATE 28000 is the estate's "sign in again" code: the Club Arena
-- client hands it to lib/sessionRevoked from the one REST fetch wrapper
-- (src/lib/supabase.ts, same pull request).
--
-- HOW. The body text is not copied into this file. For each door the
-- installer reads pg_get_functiondef, finds the top-level BEGIN (the first
-- BEGIN keyword after the AS $function$ line, which must start its own line
-- and follow only a DECLARE section with no block comment), inserts the
-- statement right after it and re-executes the definition. CREATE OR REPLACE
-- keeps the owner, the ACL, SECURITY DEFINER and SET search_path; each of
-- those is asserted unchanged per door. A door whose structure does not match
-- refuses the whole install by name. A door that already asks is skipped. A
-- door that no longer exists is skipped with a NOTICE (a rename landing first
-- cannot fail this install). The four LANGUAGE sql wrappers
-- (fn_cashout_request_v2, fn_cashout_approve_v2, fn_cashout_release_v2 and the
-- five-argument ca_promo_vault_grant) are covered through the function each
-- one calls, fn_cashier_cashout_transition and the six-argument
-- ca_promo_vault_grant, which are listed.
--
-- NOT HERE, on purpose:
--   fn_promo_disburse: lane W1 money-races redefines it (20261211012506).
--   fn_ca_commerce_refund, fn_ca_union_promo_reverse_duplicate,
--   fn_cashier_promo_ticket_send, fn_claim_rakeback, fn_execute_union_rakeback,
--   fn_issue_tournament_ticket_agent, fn_pay_credit_invoice_from_wallet,
--   fn_run_pending_rakeback_settlement, fn_union_apply_presettlements,
--   fn_union_issue_credit_note: 20261211013933 takes browser EXECUTE away
--   from them (nothing in a browser calls them).
--
-- PROOF BEFORE COMMIT. After the rewrite, the probe at the end calls every
-- door with a browser claim set whose session_id names no session (role
-- authenticated, a fresh random uuid) and all-NULL arguments, each in its own
-- subtransaction. Every door must refuse with SQLSTATE 28000 (the guard says
-- SESSION_REVOKED) before reading a single argument; a door that answers, or
-- refuses with any other SQLSTATE, aborts the install. The guard is
-- the first statement, so nothing is read or written before it refuses, and
-- the subtransaction would undo it if it were.
--
-- COST: 82 CREATE OR REPLACE FUNCTION statements in one transaction (one
-- PostgREST schema reload), no table lock, 82 immediate refusals.
-- Native proof: tests/sql/sessions-2026-12-10/run.sh (PostgreSQL 16).
-- Pinned by tests/every-money-and-role-door-asks-for-a-live-session.law.test.ts.
--
-- ROLLBACK: re-run each door's previous definition (pg_get_functiondef
-- without the inserted four lines); the probe makes it obvious which lines.
--
-- @live-proof: (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('fn_cashier_player_wallet_send', 'fn_club_set_member_role', 'fn_mint_chips_from_diamonds', 'transfer_club_ownership', 'fn_cashier_cashout_transition', 'fn_crash_start') AND strpos(p.prosrc, 'IF NOT public.fn_caller_session_is_live() THEN') > 0) = 6

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE TEMP TABLE pg_temp.ca_live_session_doors (sig text PRIMARY KEY) ON COMMIT DROP;
INSERT INTO pg_temp.ca_live_session_doors (sig) VALUES
  ('public.atomic_chip_transfer(uuid,uuid,numeric,text,text,uuid,uuid)'),
  ('public.ca_promo_vault_buy(uuid,text,integer)'),
  ('public.ca_promo_vault_grant(uuid,text,uuid,integer,text,uuid)'),
  ('public.fn_admin_remove_player_chips(uuid,uuid,numeric,text,uuid)'),
  ('public.fn_agent_claim_commission(uuid,uuid,integer)'),
  ('public.fn_agent_wallet_claim_back(uuid,uuid,numeric,text,uuid)'),
  ('public.fn_agent_wallet_self_stake(uuid,numeric,text,uuid)'),
  ('public.fn_agent_wallet_send(uuid,uuid,numeric,text,text,uuid)'),
  ('public.fn_apply_credit_payment(uuid,numeric,text)'),
  ('public.fn_ca_commerce_purchase(uuid,text,text)'),
  ('public.fn_ca_commerce_refund_decide(uuid,boolean,integer,text)'),
  ('public.fn_ca_commerce_set_renewal(uuid,boolean,integer,text,integer)'),
  ('public.fn_ca_daily_bonus_claim(integer,uuid,uuid,date,jsonb)'),
  ('public.fn_ca_daily_bonus_claim_all(date,uuid,jsonb)'),
  ('public.fn_cancel_tournament_ticket(uuid)'),
  ('public.fn_cashier_agent_ticket_batch(uuid,text,jsonb,uuid)'),
  ('public.fn_cashier_batch_transfer(uuid,text,jsonb,uuid)'),
  ('public.fn_cashier_cashout_transition(text,uuid,uuid,numeric,uuid,uuid,text)'),
  ('public.fn_cashier_player_wallet_send(uuid,uuid,numeric,text,text,uuid)'),
  ('public.fn_cashier_promo_ticket_batch(uuid,jsonb,uuid)'),
  ('public.fn_cashout_approve(uuid,text,uuid)'),
  ('public.fn_cashout_escalate_v2(uuid,uuid,uuid,uuid)'),
  ('public.fn_cashout_release(uuid,text,uuid)'),
  ('public.fn_cashout_request(uuid,numeric,text,uuid)'),
  ('public.fn_choice_start(uuid,text,text,bigint,uuid,text,integer)'),
  ('public.fn_claim_referral_milestone(integer)'),
  ('public.fn_club_bank_claim_back(uuid,uuid,numeric,text,text,uuid)'),
  ('public.fn_club_bank_send(uuid,uuid,numeric,text,text,uuid)'),
  ('public.fn_club_promo_wallet_send(uuid,uuid,numeric,text,text,uuid)'),
  ('public.fn_club_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid)'),
  ('public.fn_crash_cashout(uuid,integer)'),
  ('public.fn_crash_start(uuid,uuid,text,bigint,integer)'),
  ('public.fn_diamond_bonus_start(uuid,text,integer,boolean,uuid,text,text,integer,integer,integer,integer)'),
  ('public.fn_diamond_game_fund_promo(uuid,numeric,text)'),
  ('public.fn_idempotent_wallet_transfer(text,uuid,uuid,numeric,text,text,text,uuid)'),
  ('public.fn_member_leave_to_treasury(uuid,uuid)'),
  ('public.fn_mint_chips_from_diamonds(uuid,numeric,uuid)'),
  ('public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid)'),
  ('public.fn_plinko_drop(uuid,uuid,text,integer,integer)'),
  ('public.fn_process_credit_invoice_payment(uuid,numeric,text,uuid,text)'),
  ('public.fn_promo_wallet_send(uuid,uuid,numeric,text,text,uuid)'),
  ('public.fn_purchase_feature(uuid,text,integer)'),
  ('public.fn_purchase_feature_v2(uuid,text,uuid)'),
  ('public.fn_purchase_time_banks_v2(integer,uuid)'),
  ('public.fn_redeem_shop_item(uuid)'),
  ('public.fn_redeem_tournament_ticket(uuid)'),
  ('public.fn_reduce_agent_credit_v1(uuid,uuid,uuid,uuid,uuid,numeric,numeric,numeric,boolean,bigint,text)'),
  ('public.fn_register_for_tournament_with_ticket(uuid,uuid)'),
  ('public.fn_respond_chip_request(uuid,text)'),
  ('public.fn_review_credit_request(uuid,text,numeric,text,uuid)'),
  ('public.fn_staff_correct_rabbit_hunt_charge(uuid,uuid,bigint,uuid,text)'),
  ('public.fn_union_clawback_from_club(uuid,uuid,numeric,text,uuid)'),
  ('public.fn_union_clawback_promo_from_club(uuid,uuid,numeric,text,uuid)'),
  ('public.fn_union_deposit_from_wallet(uuid,numeric,text,uuid)'),
  ('public.fn_union_send_to_member(uuid,uuid,text,numeric,text,text,text)'),
  ('public.fn_wallet_type_transfer(uuid,text,text,numeric,text)'),
  ('public.fn_wheel_claim_chip_prize(uuid,text)'),
  ('public.fn_wheel_daily_bonus_spin(uuid,uuid,text,uuid)'),
  ('public.fn_wheel_diamond_cards_pick(uuid,smallint)'),
  ('public.fn_wheel_spin(uuid,uuid,text)'),
  ('public.fn_wheel_welcome_spin(uuid,uuid,text)'),
  ('public.send_stream_gift(uuid,integer,text,text)'),
  ('public.fn_admin_update_agent(uuid,text,text,numeric,numeric,numeric,uuid,text,boolean)'),
  ('public.fn_agent_attach_player(uuid,uuid,uuid)'),
  ('public.fn_agent_set_player_rakeback(uuid,numeric)'),
  ('public.fn_assign_agent_to_super_agent(uuid,uuid,uuid)'),
  ('public.fn_assign_player_to_agent(uuid,uuid,uuid)'),
  ('public.fn_club_set_member_role(uuid,uuid,text,uuid,numeric,numeric,boolean,numeric)'),
  ('public.fn_club_set_member_status(uuid,uuid,text,text)'),
  ('public.fn_create_agent(uuid,uuid,text,uuid,numeric,numeric,numeric,boolean)'),
  ('public.fn_member_rakeback_terms(uuid,uuid,text,numeric,numeric)'),
  ('public.fn_reassign_club_members(uuid,uuid[],uuid,uuid,uuid)'),
  ('public.fn_remove_settled_club_member(uuid,uuid)'),
  ('public.fn_retire_settled_club(uuid,text,text)'),
  ('public.fn_review_join_request(uuid,uuid,boolean)'),
  ('public.transfer_club_ownership(uuid,uuid)'),
  ('public.fn_union_expel_club(uuid,uuid,text,boolean)'),
  ('public.fn_diamond_game_set_config(uuid,text,jsonb)'),
  ('public.fn_wheel_set_config(uuid,jsonb)'),
  ('public.fn_wheel_set_welcome_spin(uuid,jsonb)'),
  ('public.fn_player_hud_staff_set_beta(uuid,boolean)'),
  ('public.fn_player_hud_staff_set_revoked(uuid,boolean,text)');

DO $gate$
DECLARE
  c_header constant text := E'\nAS $function$\n';
  c_guard  constant text := E'\n  -- A dead session moves no money and changes no role (20261211015845).\n'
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
  FOR r IN SELECT sig FROM pg_temp.ca_live_session_doors ORDER BY sig LOOP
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
    -- A STRICT door never runs its body for the probe's NULL arguments, so
    -- its guard could not be proven below.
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
    -- Everything before the first BEGIN keyword (any case).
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

    v_new := left(v_def, v_at) || c_guard || substr(v_def, v_at + 1);
    EXECUTE v_new;

    SELECT p.proowner, p.proacl::text AS acl, p.prosecdef, p.proconfig::text AS cfg, p.provolatile
      INTO v_after FROM pg_proc p WHERE p.oid = v_oid;
    IF v_after IS DISTINCT FROM v_before THEN
      RAISE EXCEPTION 'live-session gate: % changed owner, ACL, security or settings', r.sig;
    END IF;
    -- Exactly the text executed, so a release contract can pin md5 of the
    -- rewritten body ahead of time (scripts/verification-harness/
    -- cashier-release-contract.sql, session_gate_successor_hash).
    IF pg_get_functiondef(v_oid) IS DISTINCT FROM v_new THEN
      RAISE EXCEPTION 'live-session gate: % does not read back as the rewritten text', r.sig;
    END IF;
    v_gated := v_gated + 1;
  END LOOP;

  IF cardinality(v_absent) > 0 THEN
    RAISE NOTICE 'live-session gate: not present, skipped: %', array_to_string(v_absent, ', ');
  END IF;
  RAISE NOTICE 'live-session gate: % doors gated, % already asked, % not present', v_gated, v_skip, cardinality(v_absent);
END
$gate$;

-- Proof: a browser token whose session is gone is refused at every door,
-- first, by name. Every call is undone by its own subtransaction.
DO $probe$
DECLARE
  r        record;
  v_call   text;
  v_probed integer := 0;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid(), 'session_id', gen_random_uuid())::text, true);
  IF public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'live-session probe: a session that does not exist reads as live';
  END IF;

  FOR r IN
    SELECT d.sig, p.oid, n.nspname, p.proname, p.proargtypes
      FROM pg_temp.ca_live_session_doors d
      JOIN pg_proc p ON p.oid = to_regprocedure(d.sig)
      JOIN pg_namespace n ON n.oid = p.pronamespace
     ORDER BY d.sig
  LOOP
    SELECT format('SELECT %I.%I(%s)', r.nspname, r.proname,
                  coalesce(string_agg('NULL::' || format_type(t.typ, NULL), ', ' ORDER BY t.ord), ''))
      INTO v_call
      FROM unnest(r.proargtypes::oid[]) WITH ORDINALITY AS t(typ, ord);
    BEGIN
      EXECUTE v_call;
      RAISE EXCEPTION 'live-session probe: % answered a signed-out session', r.sig USING ERRCODE = 'P0D01';
    EXCEPTION WHEN SQLSTATE '28000' THEN
      -- The estate's "sign in again" code. A door this file gated says
      -- SESSION_REVOKED; a door that already asked keeps its own wording
      -- (role_session_required, diamond_staff_session_required, ...).
      -- Any other SQLSTATE is not caught here and aborts the install.
      NULL;
    END;
    v_probed := v_probed + 1;
  END LOOP;

  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  RAISE NOTICE 'live-session probe: % doors refused a signed-out session', v_probed;
END
$probe$;

COMMIT;
