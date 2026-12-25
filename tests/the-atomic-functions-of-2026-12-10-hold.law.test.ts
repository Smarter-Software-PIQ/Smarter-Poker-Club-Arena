/**
 * ===========================================================================
 *  LAW: A READ-THEN-WRITE THAT MOVES A COUNT, A DESK VALUE, A PAYOUT OR A
 *       MINT HAPPENS IN ONE TRANSACTION, AND A READER ASKS WHO IS CALLING
 * ===========================================================================
 *
 * WHAT HAPPENED. Continuing the 2026-12-08 security review, on 2026-12-10:
 *
 *   - the World Hub promo routes inserted a redemption row and moved
 *     promo_codes.times_used in separate requests, so a route that stopped
 *     between them left a row with no use taken (or the reverse);
 *   - about eighteen Commander routes read the whole desk_customization value,
 *     changed one key and wrote the whole value back, so two saves at once
 *     erased each other (a marker issued, a fill signed, a raised device
 *     credential version);
 *   - Commander's payout route read the recorded total, compared it with the
 *     prize pool and wrote, in three requests, so two saves at once could
 *     together record more than the pool;
 *   - fn_ca_fund_club met ca_mint_policy only at commit and took no lock, so
 *     two issuances committing together could pass the rolling ceiling;
 *   - fn_nit_check told any signed-in account any player's VPIP, and the five
 *     mystery bounty readers answered for any tournament, table or award;
 *   - the admin second-factor proof had no per-account counter to void it.
 *
 * THE FIX, which this pins. Six migrations of 2026-12-10, all ordinary:
 *   20261210071226  fn_promo_code_claim / fn_promo_code_release
 *   20261210071232  fn_commander_desk_patch
 *   20261210071238  fn_commander_record_tournament_payouts
 *   20261210071250  fn_nit_check and the five mystery readers ask the caller
 *   20261210071256  user_mfa_factors.proof_epoch
 *   20261210073440  fn_ca_fund_club takes the mint lock and asks the policy
 *
 * HOW IT IS PINNED. Each statement must carry its lock or its caller check,
 * and EVERY LATER migration that redefines one of these functions must keep
 * it, and none may grant a server-only one to a browser role. Behaviour,
 * including the four races with two real sessions, is proved on a real
 * PostgreSQL by tests/sql/atomic-functions-2026-12-10/run.sh.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const PROMO = '20261210071226_promo_code_redemption_claims_a_use_in_one_transaction.sql';
const DESK = '20261210071232_commander_desk_value_is_patched_by_key_under_a_row_lock.sql';
const PAYOUT = '20261210071238_commander_tournament_payouts_recheck_the_total_under_a_lock.sql';
const READERS = '20261210071250_nit_check_and_mystery_bounty_readers_ask_who_is_calling.sql';
const MFA = '20261210071256_admin_second_factor_proof_epoch.sql';
const FUND = '20261210073440_club_funding_asks_the_mint_policy_before_it_mints.sql';
const OURS = [PROMO, DESK, PAYOUT, READERS, MFA, FUND];

const read = (f: string) => readFileSync(resolve(DIR, f), 'utf8');
/** Line comments out, dollar-quoted bodies kept: the checks live in bodies. */
const code = (sql: string) => sql.replace(/--[^\n]*/g, (m) => ' '.repeat(m.length));
const squash = (s: string) => s.replace(/\s+/g, ' ');

const ALL = readdirSync(DIR)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();
const laterThan = (f: string) => ALL.filter((x) => x > f);

/** The text of `CREATE [OR REPLACE] FUNCTION public.<name>(` up to its closing dollar tag. */
function functionBodies(sql: string, name: string): string[] {
  const out: string[] = [];
  const re = new RegExp(
    `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:public\\.)?${name}\\s*\\(`,
    'gi'
  );
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql))) {
    const tag = /AS\s+(\$[A-Za-z_]*\$)/i.exec(sql.slice(m.index));
    if (!tag) continue;
    const start = m.index + tag.index + tag[0].length;
    const end = sql.indexOf(tag[1], start);
    out.push(sql.slice(m.index, end < 0 ? sql.length : end));
  }
  return out;
}

const SERVER_ONLY = [
  ['fn_promo_code_claim', '(text, uuid)', PROMO],
  ['fn_promo_code_release', '(uuid, uuid)', PROMO],
  ['fn_commander_desk_patch', '(bigint, text[], jsonb, timestamptz, uuid)', DESK],
  ['fn_commander_record_tournament_payouts', '(uuid, jsonb, numeric)', PAYOUT],
] as const;

const MYSTERY_READERS = [
  'fn_mystery_bounty_awards',
  'fn_mystery_bounty_inventory',
  'fn_mystery_bounty_leaderboard',
  'fn_mystery_bounty_offer',
  'fn_mystery_bounty_table_state',
];

describe('the atomic functions of 2026-12-10 hold', () => {
  it('every migration is one ordinary transaction with a short lock timeout', () => {
    for (const f of OURS) {
      const sql = read(f);
      expect((sql.match(/^BEGIN;/gm) || []).length, f).toBe(1);
      expect((sql.match(/^COMMIT;/gm) || []).length, f).toBe(1);
      expect(sql.trim().endsWith('COMMIT;'), f).toBe(true);
      expect(sql, f).toMatch(/SET LOCAL lock_timeout\s*=\s*'2s'/);
      expect(sql, f).not.toMatch(/@install-window/);
      expect(code(sql), f).not.toMatch(/pg_sleep|\bLOCK\s+TABLE\b/i);
      expect(sql, f).not.toMatch(/[–—]/);
    }
  });

  it('the four new functions are definer, ask for the server, and are granted to it alone', () => {
    for (const [name, args, file] of SERVER_ONLY) {
      const sql = code(read(file));
      const [fn] = functionBodies(sql, name);
      expect(fn, name).toBeTruthy();
      expect(squash(fn)).toContain('SECURITY DEFINER');
      expect(squash(fn)).toContain('IF NOT public.fn_caller_is_engine() THEN');
      expect(squash(sql)).toContain(
        `REVOKE ALL ON FUNCTION public.${name}${args} FROM PUBLIC, anon, authenticated;`
      );
      expect(squash(sql)).toContain(
        `GRANT EXECUTE ON FUNCTION public.${name}${args} TO service_role;`
      );
    }
  });

  it('no later migration hands a server-only function to a browser role or drops its caller check', () => {
    for (const [name] of SERVER_ONLY) {
      const grant = new RegExp(
        `GRANT\\s+(?:EXECUTE|ALL)[^;]*\\bFUNCTION\\b[^;]*\\b(?:public\\.)?${name}\\s*\\([^;]*\\bTO\\b[^;]*\\b(anon|authenticated|PUBLIC)\\b`,
        'i'
      );
      for (const f of laterThan(PROMO)) {
        const sql = code(read(f));
        expect(grant.test(sql), `${f} grants ${name} to a browser role`).toBe(false);
        for (const body of functionBodies(sql, name)) {
          expect(body, `${f} redefines ${name}`).toMatch(/fn_caller_is_engine\(\)/);
        }
      }
    }
  });
});

describe('a promo redemption claims its use in one transaction', () => {
  it('locks the code row, checks every rule, then inserts and counts', () => {
    const fn = squash(functionBodies(code(read(PROMO)), 'fn_promo_code_claim')[0]);
    expect(fn).toContain('FROM public.promo_codes WHERE code = v_code FOR UPDATE;');
    expect(fn).toContain('v_promo.is_active IS NOT TRUE');
    expect(fn).toContain('v_promo.expires_at < now()');
    expect(fn).toContain('v_promo.times_used >= v_promo.max_uses');
    const insert = fn.indexOf('INSERT INTO public.promo_code_redemptions');
    const count = fn.indexOf('SET times_used = times_used + 1');
    expect(insert).toBeGreaterThan(0);
    expect(count).toBeGreaterThan(insert);
    // It grants nothing: the reward stays in the route.
    expect(fn).not.toMatch(/diamonds|vip_until|profiles/i);
  });

  it('a use is given back only while no reward is recorded on it', () => {
    const fn = squash(functionBodies(code(read(PROMO)), 'fn_promo_code_release')[0]);
    expect(fn).toContain('reward_already_recorded');
    expect(fn).toContain('FROM public.promo_codes WHERE id = p_promo_code_id FOR UPDATE;');
  });
});

describe('the Commander desk value is patched by key under the row lock', () => {
  it('locks the room row and changes one or two levels of one key', () => {
    const fn = squash(functionBodies(code(read(DESK)), 'fn_commander_desk_patch')[0]);
    expect(fn).toContain(
      'FROM public.commander_venue_settings WHERE venue_id = p_venue_id FOR UPDATE;'
    );
    expect(fn).toContain('v_depth NOT BETWEEN 1 AND 2');
    expect(fn).toContain("'desk_changed'");
    expect(fn).toMatch(/updated_at = v_stamp/);
  });

  it('no later migration redefines it without the row lock', () => {
    for (const f of laterThan(DESK)) {
      for (const body of functionBodies(code(read(f)), 'fn_commander_desk_patch')) {
        expect(squash(body), f).toMatch(/WHERE venue_id = p_venue_id FOR UPDATE/);
      }
    }
  });
});

describe('tournament payouts re-check the recorded total under a lock', () => {
  it('takes the per-tournament advisory lock before it reads the total, and refuses over the ceiling', () => {
    const fn = squash(
      functionBodies(code(read(PAYOUT)), 'fn_commander_record_tournament_payouts')[0]
    );
    const lock = fn.indexOf(
      "PERFORM pg_advisory_xact_lock(hashtextextended('commander-tournament-payouts:' || p_tournament_id::text, 0));"
    );
    const total = fn.indexOf('INTO v_before, v_after');
    expect(lock).toBeGreaterThan(0);
    expect(total).toBeGreaterThan(lock);
    expect(fn).toContain("'payouts_exceed_prize_pool'");
    expect(fn).toContain('IF v_after > v_before + c_epsilon THEN');
    // Never a row lock on the tournament: update_tournament_stats takes it after the entry.
    expect(fn).not.toMatch(/FROM public\.commander_tournaments[^;]*FOR (NO KEY )?UPDATE/);
  });

  it('no later migration redefines it without the lock', () => {
    for (const f of laterThan(PAYOUT)) {
      for (const body of functionBodies(code(read(f)), 'fn_commander_record_tournament_payouts')) {
        expect(body, f).toMatch(
          /pg_advisory_xact_lock\(hashtextextended\('commander-tournament-payouts:'/
        );
      }
    }
  });
});

describe('fn_nit_check and the mystery bounty readers ask who is calling', () => {
  it('pins every preimage it replaces', () => {
    const sql = read(READERS);
    for (const name of ['fn_nit_check', ...MYSTERY_READERS]) {
      expect(sql, name).toMatch(new RegExp(`\\('public\\.${name}\\([^)]*\\)', '[0-9a-f]{32}'\\)`));
    }
    expect(sql).toMatch(/ACCESS_RULES_PREIMAGE_CHANGED/);
  });

  it('a browser asks fn_nit_check about its own seat only', () => {
    const fn = squash(functionBodies(code(read(READERS)), 'fn_nit_check')[0]);
    expect(fn).toContain(
      'IF NOT public.fn_caller_is_engine() AND p_user_id IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION'
    );
  });

  it('each reader filters by fn_ca_can_read_tournament_roster', () => {
    const sql = code(read(READERS));
    for (const name of MYSTERY_READERS) {
      const [fn] = functionBodies(sql, name);
      expect(fn, name).toBeTruthy();
      expect(fn, name).toMatch(/public\.fn_ca_can_read_tournament_roster\(/);
    }
  });

  it('no later migration redefines one of them without the caller check, or opens it to anon', () => {
    for (const f of laterThan(READERS)) {
      const sql = code(read(f));
      for (const body of functionBodies(sql, 'fn_nit_check')) {
        expect(body, f).toMatch(/p_user_id IS DISTINCT FROM auth\.uid\(\)/);
      }
      for (const name of MYSTERY_READERS) {
        for (const body of functionBodies(sql, name)) {
          expect(body, `${f} redefines ${name}`).toMatch(/fn_ca_can_read_tournament_roster/);
        }
        expect(
          new RegExp(`GRANT[^;]*FUNCTION[^;]*${name}\\s*\\([^;]*\\bTO\\b[^;]*\\banon\\b`, 'i').test(
            sql
          ),
          `${f} grants ${name} to anon`
        ).toBe(false);
      }
    }
  });
});

describe('the second-factor proof epoch is a server column', () => {
  it('adds a nullable integer defaulting to 0 and grants nothing', () => {
    const sql = squash(code(read(MFA)));
    expect(sql).toContain(
      'ALTER TABLE public.user_mfa_factors ADD COLUMN IF NOT EXISTS proof_epoch integer DEFAULT 0;'
    );
    expect(code(read(MFA))).not.toMatch(
      /^\s*(GRANT|REVOKE|CREATE\s+POLICY|ALTER\s+POLICY|DROP\s+POLICY)\b/im
    );
  });

  it('no later migration lets a browser role read it', () => {
    for (const f of laterThan(MFA)) {
      const sql = code(read(f));
      expect(
        /GRANT\s+[^;]*\bON\s+(?:TABLE\s+)?public\.user_mfa_factors\b[^;]*\bTO\b[^;]*\b(anon|authenticated|PUBLIC)\b/i.test(
          sql
        ) && !/GRANT\s+SELECT\s*\((?![^)]*proof_epoch)[^)]*\)\s+ON/i.test(sql),
        `${f} grants user_mfa_factors (or its proof_epoch) to a browser role`
      ).toBe(false);
    }
  });
});

describe('club funding meets the mint policy before it writes', () => {
  it('is an anchored edit of the pinned definition', () => {
    const sql = read(FUND);
    expect(sql).toMatch(
      /'public\.fn_ca_fund_club\(uuid,numeric,text,text\)'::regprocedure\)\)\s+IS DISTINCT FROM 'd5ba21370956aeef876a130f26ff08f8'/
    );
    expect(sql).toMatch(/each anchor must appear exactly once/);
  });

  it('takes the mint lock before the club row, and checks both ceilings before the treasury moves', () => {
    const sql = squash(read(FUND));
    const lock = sql.indexOf("PERFORM pg_advisory_xact_lock(hashtext('ca_mint_ledger:chips'));");
    const club = sql.indexOf(
      'SELECT * INTO v_club FROM public.clubs WHERE id = p_club_id FOR NO KEY UPDATE;$r$'
    );
    expect(lock).toBeGreaterThan(0);
    expect(club).toBeGreaterThan(lock);
    expect(sql).toContain(
      'IF p_amount > (SELECT pol.per_operation_cap_chips FROM public.ca_mint_policy pol WHERE pol.id = 1) THEN'
    );
    expect(sql).toContain(
      "IF public.fn_ca_mint_issued_24h('chips') + p_amount > (SELECT pol.rolling_24h_cap_chips FROM public.ca_mint_policy pol WHERE pol.id = 1) THEN"
    );
    expect(sql).toContain("USING ERRCODE = 'P0403';");
  });

  it('no later migration redefines fn_ca_fund_club without the lock and the policy', () => {
    for (const f of laterThan(FUND)) {
      for (const body of functionBodies(code(read(f)), 'fn_ca_fund_club')) {
        expect(body, f).toMatch(/ca_mint_ledger:chips/);
        expect(body, f).toMatch(/ca_mint_policy/);
      }
    }
  });
});
