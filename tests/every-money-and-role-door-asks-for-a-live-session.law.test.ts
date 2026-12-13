/**
 * LAW: EVERY MONEY AND ROLE DOOR ASKS FOR A LIVE SESSION (2026-12-10).
 *
 * This project issues seven-day access tokens and PostgREST checks only a
 * token's signature and expiry, so a token whose session was signed out keeps
 * working at the database for up to a week. Only a door that asks
 * public.fn_caller_session_is_live() can tell. Migration 20261211015845 made
 * the first statement of 82 more money and role doors ask it (cashier, agent,
 * club, owner, promo and union wallet moves, cash-outs, chip requests and
 * credit, diamond purchases and games, tickets, the shop, stream gifts,
 * minting, and every role, membership, agent tree, rakeback-terms, ownership,
 * expulsion and game-config writer). These pins keep it that way:
 *
 *   1. the migration lists exactly these doors, inserts the guard as the first
 *      statement of each one, and proves every door refuses a signed-out
 *      session before it commits;
 *   2. it leaves alone the doors other work owns (fn_promo_disburse, and the
 *      ten 20261211013933 takes away from the browser);
 *   3. no later migration may redefine one of these doors without the guard:
 *      a CREATE OR REPLACE that drops it reopens the hole silently.
 *
 * The native proof is tests/sql/sessions-2026-12-10/run.sh (PostgreSQL 16).
 * The client half (any refused door hands a dead session to sign-in) is
 * tests/unit/everyRefusedDoorHandsADeadSessionToSignIn.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const FILE = '20261211015845_every_money_and_role_door_asks_for_a_live_session.sql';
const DEC11_FILE = '20261211232145_live_session_gate_on_dec11_security_definer_rpcs.sql';
const CLUB_2FA_FILE = '20261212014124_live_session_gate_on_club_staff_two_factor_rpcs.sql';
const ALL = readdirSync(DIR)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();
const read = (f: string) => readFileSync(resolve(DIR, f), 'utf8');
const code = (sql: string) => sql.replace(/--[^\n]*/g, (m) => ' '.repeat(m.length));

const CLUB_2FA_DOORS = [
  'fn_ca_club_staff_second_factor_readiness(uuid)',
  'fn_ca_set_club_staff_second_factor_rule(uuid,boolean)',
];
const CLUB_2FA_NAMES = [...new Set(CLUB_2FA_DOORS.map((d) => d.slice(0, d.indexOf('('))))];

const DEC11_DOORS = [
  'fn_promo_disburse(text,uuid,text,uuid,numeric,text,uuid,uuid)',
  'fn_ca_emergency_money_freeze_open(text)',
  'fn_ca_emergency_money_freeze_clear(text)',
  'fn_cashier_set_ticket_send_limit(uuid,numeric)',
  'redeem_referral_code(uuid,text)',
  'fn_ca_integrity_review_queue(uuid,text,integer,integer)',
  'fn_ca_integrity_escalate_pair(uuid,text,uuid,uuid,text,text)',
];
const DEC11_NAMES = [...new Set(DEC11_DOORS.map((d) => d.slice(0, d.indexOf('('))))];
const DEC11_2FA_DOORS = [
  'fn_ca_emergency_money_freeze_open(text)',
  'fn_ca_emergency_money_freeze_clear(text)',
];

const DOORS = [
  'atomic_chip_transfer(uuid,uuid,numeric,text,text,uuid,uuid)',
  'ca_promo_vault_buy(uuid,text,integer)',
  'ca_promo_vault_grant(uuid,text,uuid,integer,text,uuid)',
  'fn_admin_remove_player_chips(uuid,uuid,numeric,text,uuid)',
  'fn_agent_claim_commission(uuid,uuid,integer)',
  'fn_agent_wallet_claim_back(uuid,uuid,numeric,text,uuid)',
  'fn_agent_wallet_self_stake(uuid,numeric,text,uuid)',
  'fn_agent_wallet_send(uuid,uuid,numeric,text,text,uuid)',
  'fn_apply_credit_payment(uuid,numeric,text)',
  'fn_ca_commerce_purchase(uuid,text,text)',
  'fn_ca_commerce_refund_decide(uuid,boolean,integer,text)',
  'fn_ca_commerce_set_renewal(uuid,boolean,integer,text,integer)',
  'fn_ca_daily_bonus_claim(integer,uuid,uuid,date,jsonb)',
  'fn_ca_daily_bonus_claim_all(date,uuid,jsonb)',
  'fn_cancel_tournament_ticket(uuid)',
  'fn_cashier_agent_ticket_batch(uuid,text,jsonb,uuid)',
  'fn_cashier_batch_transfer(uuid,text,jsonb,uuid)',
  'fn_cashier_cashout_transition(text,uuid,uuid,numeric,uuid,uuid,text)',
  'fn_cashier_player_wallet_send(uuid,uuid,numeric,text,text,uuid)',
  'fn_cashier_promo_ticket_batch(uuid,jsonb,uuid)',
  'fn_cashout_approve(uuid,text,uuid)',
  'fn_cashout_escalate_v2(uuid,uuid,uuid,uuid)',
  'fn_cashout_release(uuid,text,uuid)',
  'fn_cashout_request(uuid,numeric,text,uuid)',
  'fn_choice_start(uuid,text,text,bigint,uuid,text,integer)',
  'fn_claim_referral_milestone(integer)',
  'fn_club_bank_claim_back(uuid,uuid,numeric,text,text,uuid)',
  'fn_club_bank_send(uuid,uuid,numeric,text,text,uuid)',
  'fn_club_promo_wallet_send(uuid,uuid,numeric,text,text,uuid)',
  'fn_club_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid)',
  'fn_crash_cashout(uuid,integer)',
  'fn_crash_start(uuid,uuid,text,bigint,integer)',
  'fn_diamond_bonus_start(uuid,text,integer,boolean,uuid,text,text,integer,integer,integer,integer)',
  'fn_diamond_game_fund_promo(uuid,numeric,text)',
  'fn_idempotent_wallet_transfer(text,uuid,uuid,numeric,text,text,text,uuid)',
  'fn_member_leave_to_treasury(uuid,uuid)',
  'fn_mint_chips_from_diamonds(uuid,numeric,uuid)',
  'fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid)',
  'fn_plinko_drop(uuid,uuid,text,integer,integer)',
  'fn_process_credit_invoice_payment(uuid,numeric,text,uuid,text)',
  'fn_promo_wallet_send(uuid,uuid,numeric,text,text,uuid)',
  'fn_purchase_feature(uuid,text,integer)',
  'fn_purchase_feature_v2(uuid,text,uuid)',
  'fn_purchase_time_banks_v2(integer,uuid)',
  'fn_redeem_shop_item(uuid)',
  'fn_redeem_tournament_ticket(uuid)',
  'fn_reduce_agent_credit_v1(uuid,uuid,uuid,uuid,uuid,numeric,numeric,numeric,boolean,bigint,text)',
  'fn_register_for_tournament_with_ticket(uuid,uuid)',
  'fn_respond_chip_request(uuid,text)',
  'fn_review_credit_request(uuid,text,numeric,text,uuid)',
  'fn_staff_correct_rabbit_hunt_charge(uuid,uuid,bigint,uuid,text)',
  'fn_union_clawback_from_club(uuid,uuid,numeric,text,uuid)',
  'fn_union_clawback_promo_from_club(uuid,uuid,numeric,text,uuid)',
  'fn_union_deposit_from_wallet(uuid,numeric,text,uuid)',
  'fn_union_send_to_member(uuid,uuid,text,numeric,text,text,text)',
  'fn_wallet_type_transfer(uuid,text,text,numeric,text)',
  'fn_wheel_claim_chip_prize(uuid,text)',
  'fn_wheel_daily_bonus_spin(uuid,uuid,text,uuid)',
  'fn_wheel_diamond_cards_pick(uuid,smallint)',
  'fn_wheel_spin(uuid,uuid,text)',
  'fn_wheel_welcome_spin(uuid,uuid,text)',
  'send_stream_gift(uuid,integer,text,text)',
  'fn_admin_update_agent(uuid,text,text,numeric,numeric,numeric,uuid,text,boolean)',
  'fn_agent_attach_player(uuid,uuid,uuid)',
  'fn_agent_set_player_rakeback(uuid,numeric)',
  'fn_assign_agent_to_super_agent(uuid,uuid,uuid)',
  'fn_assign_player_to_agent(uuid,uuid,uuid)',
  'fn_club_set_member_role(uuid,uuid,text,uuid,numeric,numeric,boolean,numeric)',
  'fn_club_set_member_status(uuid,uuid,text,text)',
  'fn_create_agent(uuid,uuid,text,uuid,numeric,numeric,numeric,boolean)',
  'fn_member_rakeback_terms(uuid,uuid,text,numeric,numeric)',
  'fn_reassign_club_members(uuid,uuid[],uuid,uuid,uuid)',
  'fn_remove_settled_club_member(uuid,uuid)',
  'fn_retire_settled_club(uuid,text,text)',
  'fn_review_join_request(uuid,uuid,boolean)',
  'transfer_club_ownership(uuid,uuid)',
  'fn_union_expel_club(uuid,uuid,text,boolean)',
  'fn_diamond_game_set_config(uuid,text,jsonb)',
  'fn_wheel_set_config(uuid,jsonb)',
  'fn_wheel_set_welcome_spin(uuid,jsonb)',
  'fn_player_hud_staff_set_beta(uuid,boolean)',
  'fn_player_hud_staff_set_revoked(uuid,boolean,text)',
];
const NAMES = [...new Set(DOORS.map((d) => d.slice(0, d.indexOf('('))))];

const OWNED_ELSEWHERE = [
  'fn_promo_disburse',
  'fn_ca_commerce_refund',
  'fn_ca_union_promo_reverse_duplicate',
  'fn_cashier_promo_ticket_send',
  'fn_claim_rakeback',
  'fn_execute_union_rakeback',
  'fn_issue_tournament_ticket_agent',
  'fn_pay_credit_invoice_from_wallet',
  'fn_run_pending_rakeback_settlement',
  'fn_union_apply_presettlements',
  'fn_union_issue_credit_note',
];

describe('every money and role door asks for a live session', () => {
  const sql = existsSync(resolve(DIR, FILE)) ? read(FILE) : '';
  const body = code(sql);

  it('the migration exists and is one transaction', () => {
    expect(sql).not.toBe('');
    expect(body.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(body.match(/^COMMIT;$/gm)).toHaveLength(1);
  });

  it('it lists exactly these doors', () => {
    const listed = [...body.matchAll(/\('public\.([a-z0-9_]+\([^)]*\))'\)/g)].map((m) => m[1]);
    expect([...listed].sort()).toEqual([...DOORS].sort());
  });

  it('the guard is the estate refusal and goes right after the top-level BEGIN', () => {
    expect(body).toContain('IF NOT public.fn_caller_session_is_live() THEN');
    expect(body).toContain(
      "RAISE EXCEPTION ''SESSION_REVOKED: this session is signed out - sign in again'' USING ERRCODE = ''28000'';"
    );
    expect(body).toContain("v_at := v_head + length(v_prefix) + length('BEGIN');");
    expect(body).toContain('v_new := left(v_def, v_at) || c_guard || substr(v_def, v_at + 1);');
    expect(body).toContain('IF pg_get_functiondef(v_oid) IS DISTINCT FROM v_new THEN');
    // A door whose shape is not understood refuses the install by name.
    expect(body).toMatch(/cannot place the guard in %/);
    expect(body).toMatch(/is STRICT; its guard cannot be proven/);
    // owner, ACL, SECURITY DEFINER and settings are asserted unchanged
    expect(body).toMatch(/changed owner, ACL, security or settings/);
  });

  it('it proves every door refuses a signed-out session before it commits', () => {
    const probe = body.slice(body.indexOf('DO $probe$'));
    expect(probe).toContain("'session_id', gen_random_uuid()");
    expect(probe).toContain("EXCEPTION WHEN SQLSTATE '28000' THEN");
    expect(probe).toMatch(/answered a signed-out session/);
    expect(probe.indexOf('DO $probe$')).toBeGreaterThanOrEqual(0);
    expect(body.indexOf('DO $probe$')).toBeGreaterThan(body.indexOf('DO $gate$'));
  });

  it('it leaves alone the doors other work owns', () => {
    for (const name of OWNED_ELSEWHERE) {
      expect(body).not.toMatch(new RegExp(`'public\\.${name}\\(`));
    }
  });

  const REDEFINES =
    /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?"?([a-z0-9_]+)"?\s*\(([\s\S]*?)\$(\w*)\$([\s\S]*?)\$\3\$/gi;
  const unguarded = (text: string) =>
    [...code(text).matchAll(REDEFINES)]
      .filter(
        (m) => NAMES.includes(m[1].toLowerCase()) && !m[4].includes('fn_caller_session_is_live')
      )
      .map((m) => m[1]);

  it('the redefinition check recognises a door that drops the guard', () => {
    const dropped =
      'CREATE OR REPLACE FUNCTION public.fn_club_bank_send(p uuid)\nRETURNS void LANGUAGE plpgsql AS $function$\nBEGIN\n  NULL;\nEND;\n$function$;';
    const kept = dropped.replace(
      'BEGIN\n',
      'BEGIN\n  IF NOT public.fn_caller_session_is_live() THEN RAISE; END IF;\n'
    );
    expect(unguarded(dropped)).toEqual(['fn_club_bank_send']);
    expect(unguarded(kept)).toEqual([]);
  });

  it('no later migration redefines a door without the guard', () => {
    const offenders: string[] = [];
    for (const f of ALL.filter((x) => x > FILE)) {
      for (const name of unguarded(read(f))) {
        offenders.push(`${f}: ${name} without fn_caller_session_is_live`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the native proof exists and installs this file', () => {
    const run = readFileSync(
      resolve(process.cwd(), 'tests/sql/sessions-2026-12-10/run.sh'),
      'utf8'
    );
    expect(run).toContain(FILE);
  });
});

describe('Dec 11 SECURITY DEFINER RPCs also enforce the live-session gate (20261211232145)', () => {
  const sql = existsSync(resolve(DIR, DEC11_FILE)) ? read(DEC11_FILE) : '';
  const body = code(sql);
  const REDEFINES =
    /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?"?([a-z0-9_]+)"?\s*\(([\s\S]*?)\$(\w*)\$([\s\S]*?)\$\3\$/gi;
  const unguardedDec11 = (text: string) =>
    [...code(text).matchAll(REDEFINES)]
      .filter(
        (m) =>
          DEC11_NAMES.includes(m[1].toLowerCase()) && !m[4].includes('fn_caller_session_is_live')
      )
      .map((m) => m[1]);

  it('the Dec 11 follow-up migration exists, is one ordinary transaction, and lists all seven RPCs', () => {
    expect(sql).not.toBe('');
    expect(sql).not.toMatch(/@install-window/);
    expect(body.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(body.match(/^COMMIT;$/gm)).toHaveLength(1);
    const listed = [...body.matchAll(/\('public\.([a-z0-9_]+\([^)]*\))',\s*(true|false)\)/g)].map(
      (m) => m[1]
    );
    expect([...listed].sort()).toEqual([...DEC11_DOORS].sort());
  });

  it('inserts the exact estate live-session guard and adds second-factor on emergency money freeze open/clear', () => {
    expect(body).toContain('IF NOT public.fn_caller_session_is_live() THEN');
    expect(body).toContain(
      "RAISE EXCEPTION ''SESSION_REVOKED: this session is signed out - sign in again'' USING ERRCODE = ''28000'';"
    );
    expect(body).toContain('PERFORM public.fn_ca_require_second_factor();');
    const twoFaListed = [...body.matchAll(/\('public\.([a-z0-9_]+\([^)]*\))',\s*true\)/g)].map(
      (m) => m[1]
    );
    expect([...twoFaListed].sort()).toEqual([...DEC11_2FA_DOORS].sort());
    expect(body).toContain("v_at := v_head + length(v_prefix) + length('BEGIN');");
    expect(body).toContain('IF pg_get_functiondef(v_oid) IS DISTINCT FROM v_new THEN');
    expect(body).toMatch(/changed owner, ACL, security or settings/);
  });

  it('carries a -- @probe-for block proving SQLSTATE 28000 on revoked session for all seven RPCs', () => {
    for (const name of DEC11_NAMES) {
      const marker = `-- @probe-for: public.${name}`;
      const at = sql.indexOf(marker);
      expect(at, marker).toBeGreaterThan(sql.indexOf('DO $gate$'));
      const block = sql.slice(at, sql.indexOf('END $probe$;', at) + 'END $probe$;'.length);
      expect(block, name).toContain(`PERFORM public.${name}(`);
      expect(block, name).toContain("EXCEPTION WHEN SQLSTATE '28000' THEN");
      expect(block, name).toContain("'probe-unwind'");
    }
  });

  it('no later migration redefines any of the seven Dec 11 doors without fn_caller_session_is_live', () => {
    const offenders: string[] = [];
    for (const f of ALL.filter((x) => x > DEC11_FILE)) {
      for (const name of unguardedDec11(read(f))) {
        offenders.push(`${f}: ${name} without fn_caller_session_is_live`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('cashier-release-contract.sql names 20261211232145 and strips its exact live-session guard', () => {
    const contract = readFileSync(
      resolve(process.cwd(), 'scripts/verification-harness/cashier-release-contract.sql'),
      'utf8'
    );
    expect(contract).toMatch(/^\s*WHERE version = '20261211232145'\s*$/m);
    expect(contract).toContain('c_dec11_session_gate_guard');
  });
});

describe('Club staff two-factor RPCs from #13237 also enforce the live-session gate (20261212014124)', () => {
  const sql = existsSync(resolve(DIR, CLUB_2FA_FILE)) ? read(CLUB_2FA_FILE) : '';
  const body = code(sql);
  const REDEFINES =
    /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?"?([a-z0-9_]+)"?\s*\(([\s\S]*?)\$(\w*)\$([\s\S]*?)\$\3\$/gi;
  const unguardedClub2fa = (text: string) =>
    [...code(text).matchAll(REDEFINES)]
      .filter(
        (m) =>
          CLUB_2FA_NAMES.includes(m[1].toLowerCase()) && !m[4].includes('fn_caller_session_is_live')
      )
      .map((m) => m[1]);

  it('exists, is one ordinary transaction, and lists both browser-callable club-staff 2FA RPCs', () => {
    expect(sql).not.toBe('');
    expect(sql).not.toMatch(/@install-window/);
    expect(body.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(body.match(/^COMMIT;$/gm)).toHaveLength(1);
    const seedBlock = body.slice(0, body.indexOf('DO $gate$'));
    const listed = [...seedBlock.matchAll(/\('public\.([a-z0-9_]+\([^)]*\))'\)/g)].map((m) => m[1]);
    expect([...listed].sort()).toEqual([...CLUB_2FA_DOORS].sort());
  });

  it('inserts the exact estate live-session guard at top-level BEGIN and preserves owner/ACL/settings', () => {
    expect(body).toContain('IF NOT public.fn_caller_session_is_live() THEN');
    expect(body).toContain(
      "RAISE EXCEPTION ''SESSION_REVOKED: this session is signed out - sign in again'' USING ERRCODE = ''28000'';"
    );
    expect(body).toContain("v_at := v_head + length(v_prefix) + length('BEGIN');");
    expect(body).toContain('IF pg_get_functiondef(v_oid) IS DISTINCT FROM v_new THEN');
    expect(body).toMatch(/changed owner, ACL, security or settings/);
  });

  it('carries -- @probe-for blocks proving SQLSTATE 28000 on revoked session (even with aal2) for both RPCs', () => {
    for (const name of CLUB_2FA_NAMES) {
      const marker = `-- @probe-for: public.${name}`;
      const at = sql.indexOf(marker);
      expect(at, marker).toBeGreaterThan(sql.indexOf('DO $gate$'));
      const block = sql.slice(at, sql.indexOf('END $probe$;', at) + 'END $probe$;'.length);
      expect(block, name).toContain(`PERFORM public.${name}(`);
      expect(block, name).toContain("'aal', 'aal2'");
      expect(block, name).toContain("EXCEPTION WHEN SQLSTATE '28000' THEN");
      expect(block, name).toContain("'probe-unwind'");
    }
  });

  it('no later migration redefines either club-staff 2FA RPC without fn_caller_session_is_live', () => {
    const offenders: string[] = [];
    for (const f of ALL.filter((x) => x > CLUB_2FA_FILE)) {
      for (const name of unguardedClub2fa(read(f))) {
        offenders.push(`${f}: ${name} without fn_caller_session_is_live`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
