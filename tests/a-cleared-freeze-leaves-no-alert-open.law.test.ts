/**
 * ===========================================================================
 *  LAW: A CLEARED EMERGENCY FREEZE LEAVES NO ALERT OPEN, AND A FREE SIGNUP
 *       GRANT IS NOT WRITTEN DOWN AS A VIP GRANT
 * ===========================================================================
 *
 * WHAT HAPPENED (2026-12-23 and 24).
 *
 * 1. The money tripwire opened emergency freeze 435ce88e at 17:46:00Z and it was
 *    cleared at 18:29:20Z. Opening files one critical alert and clearing files a
 *    second, and nothing resolved either, so their two drift incidents sat past
 *    their deadline and the next morning's summary reported "2 drift incidents
 *    are open past their deadline" for a freeze that had ended the day before.
 *    Every freeze, by an owner or by the tripwire, left the same two rows.
 *
 * 2. A December 2026 signup gets 25 free chips, and 25 more on the 1 USD VIP
 *    signup (20261223203314). Both grants were written with the VIP grant's
 *    note, so the daily promo rule check read three correctly paid players as
 *    "automated promo paid twice".
 *
 * THE FIX. 20261224144340: the clear resolves the alerts of the freeze it has
 * just cleared, in its own transaction, and the promo rule check counts the VIP
 * stack grant by its own key. 20261224162943: the free December grant carries
 * its own note (its own file, so it joins the signup proof chain in
 * scripts/ci/test-recorded-referral-placement.py). Run against production's rows in a transaction that was rolled
 * back, the standing-row statement resolved 2 alerts and closed both incidents.
 *
 * HOW IT IS PINNED. This file reads the migration, and every later migration
 * that redefines either function must keep the clause.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const OURS = '20261224144340_freeze_alerts_close_with_the_freeze_and_signup_chips_say_wha.sql';
const sql = readFileSync(resolve(DIR, OURS), 'utf8');
const NOTE = '20261224162943_free_december_signup_chips_say_what_they_are.sql';
const noteSql = readFileSync(resolve(DIR, NOTE), 'utf8');
const code = (s: string) => s.replace(/--[^\n]*/g, (m) => ' '.repeat(m.length));
const squash = (s: string) => s.replace(/\s+/g, ' ');
const body = (s: string, name: string): string[] => {
  const out: string[] = [];
  const re = new RegExp(
    `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:public\\.)?${name}\\s*\\(`,
    'gi'
  );
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const tag = /AS\s+(\$[A-Za-z_]*\$)/i.exec(s.slice(m.index));
    if (!tag) continue;
    const start = m.index + tag.index + tag[0].length;
    const end = s.indexOf(tag[1], start);
    out.push(s.slice(m.index, end < 0 ? s.length : end));
  }
  return out;
};
const later = () =>
  readdirSync(DIR)
    .filter((f) => /^\d{14}_.*\.sql$/.test(f) && f > NOTE)
    .sort();

describe('a cleared emergency freeze leaves no alert open', () => {
  const src = code(sql);
  const [clear] = body(src, 'fn_ca_emergency_money_freeze_clear');
  const b = squash(clear ?? '');

  it('is one transaction with short budgets and pins both bodies it replaces', () => {
    // It edits no signup function, so it is not a notification writer.
    expect(src).not.toContain('fn_ca_signup_bonus');
    expect(src.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(src.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(src).toMatch(/SET LOCAL lock_timeout = '2s';/);
    expect(src).toMatch(/SET LOCAL statement_timeout = '8s';/);
    expect(sql).toMatch(
      /^-- @replaces-md5: public\.fn_ca_emergency_money_freeze_clear\(text\)=d982fb6dff8edb8027add8ba3c8f106f$/m
    );
    expect(sql).toMatch(/^-- @probe-for: public\.fn_ca_emergency_money_freeze_clear$/m);
    expect(sql).toMatch(
      /^-- @replaces-md5: public\.fn_sp_digest_promo_chips\(date\)=59c6397ead61f89840c487a480b2af7d$/m
    );
    expect(sql).toMatch(/^-- @probe-for: public\.fn_sp_digest_promo_chips$/m);
  });

  it('declares what each function is after it, and checks it before commit', () => {
    const at = sql.indexOf('DO $post$');
    const post = sql.slice(at, sql.indexOf('END $post$;', at));
    expect(at).toBeGreaterThan(sql.indexOf('END $probe$;'));
    for (const pin of [
      "('public.fn_ca_emergency_money_freeze_clear(text)', '7ee1a71a983bdb6b67b31d979d54b4cf')",
      "('public.fn_sp_digest_promo_chips(date)', 'd110535d8815e3d236730620cb14d569')",
    ]) {
      expect(post).toContain(pin);
    }
    expect(post).toContain(
      'md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post'
    );
  });

  it('keeps who may clear, the reason rule, the second factor and the notice', () => {
    for (const clause of [
      'IF NOT public.fn_caller_session_is_live() THEN',
      'PERFORM public.fn_ca_require_second_factor();',
      'public.fn_ca_emergency_money_freeze_caller()',
      "'not_owner'",
      "'reason_too_short'",
      "'not_open'",
      "'critical', 'ca_emergency_money_freeze'",
      "'emergency-freeze-cleared:' || v_row.id::text",
      'WHERE cleared_at IS NULL RETURNING * INTO v_row;',
    ]) {
      expect(b).toContain(clause);
    }
    expect(b).toMatch(/SECURITY DEFINER SET search_path TO ''/);
    expect(src).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_emergency_money_freeze_clear(text) FROM PUBLIC, anon;'
    );
    expect(src).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_ca_emergency_money_freeze_clear(text) TO authenticated, service_role;'
    );
    expect(src).not.toMatch(
      /GRANT EXECUTE ON FUNCTION public\.fn_ca_emergency_money_freeze_clear\(text\) TO[^;]*\banon\b/
    );
  });

  it('resolves the alerts of the freeze it cleared, and only that freeze', () => {
    const at = b.indexOf("'emergency-freeze-cleared:' || v_row.id::text");
    const close = b.indexOf('UPDATE public.financial_alerts f');
    // The notice is filed first, so the one statement closes it with the OPENED alert.
    expect(at).toBeGreaterThan(-1);
    expect(close).toBeGreaterThan(at);
    const stmt = b.slice(close, b.indexOf(';', close));
    expect(stmt).toContain('SET resolved = true');
    expect(stmt).toContain('resolved_at = v_row.cleared_at');
    expect(stmt).toContain("WHERE f.source = 'ca_emergency_money_freeze'");
    expect(stmt).toContain('AND f.resolved IS NOT TRUE');
    expect(stmt).toContain("AND f.context ->> 'freeze_id' = v_row.id::text");
    // It runs only after a freeze was really cleared.
    expect(b.indexOf("'not_open'")).toBeLessThan(close);
  });

  it('moves no chip, seat or balance and never clears a freeze by itself', () => {
    expect(b).not.toMatch(
      /\b(wallets|chip_ledger|chip_transactions|table_seats|union_wallets|club_members)\b/
    );
    // The install probe uses a reason too short to clear anything.
    expect(src).toContain("public.fn_ca_emergency_money_freeze_clear('probe')");
    expect(src).not.toMatch(/fn_ca_emergency_money_freeze_clear\('(?!probe'\))/);
  });

  it('closes standing alerts only for a freeze that is already cleared', () => {
    const standing = squash(
      src.slice(
        src.indexOf('UPDATE public.financial_alerts f', src.indexOf('END $edit_promo_rule$;'))
      )
    );
    expect(standing).toContain('FROM public.ca_emergency_money_freeze z');
    expect(standing).toContain("AND z.id::text = f.context ->> 'freeze_id'");
    expect(standing).toContain('AND z.cleared_at IS NOT NULL');
  });

  it('every later migration that redefines the clear keeps closing the alerts', () => {
    for (const f of later()) {
      for (const lb of body(
        code(readFileSync(resolve(DIR, f), 'utf8')),
        'fn_ca_emergency_money_freeze_clear'
      )) {
        const s = squash(lb);
        expect(s, f).toContain('UPDATE public.financial_alerts f');
        expect(s, f).toContain("f.context ->> 'freeze_id' = v_row.id::text");
      }
    }
  });
});

describe('a free signup grant is not written down as a VIP grant', () => {
  const OLD =
    "format('VIP Signup - 25 promo chips from the Midway Union promo fund in %s', COALESCE(v_club_name, 'your club')),";

  it('is its own pinned, probed, single-transaction migration in the signup proof chain', () => {
    expect(noteSql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(noteSql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(noteSql).toMatch(
      /^-- @replaces-md5: public\.fn_ca_signup_bonus\(uuid\)=3f82e89ea6036e961a494e77c2e0b78f$/m
    );
    expect(noteSql).toMatch(/^-- @probe-for: public\.fn_ca_signup_bonus$/m);
    expect(noteSql).toContain(
      "('public.fn_ca_signup_bonus(uuid)', 'ce11c525a88d1ea98c695774d4b476b7')"
    );
    const chain = readFileSync(
      resolve(process.cwd(), 'scripts/ci/test-recorded-referral-placement.py'),
      'utf8'
    );
    expect(chain).toContain(`'${NOTE}',`);
  });

  it('rewrites exactly the one note, from the live body, and keeps the grants', () => {
    expect(noteSql).toContain(`v_old := $q$        ${OLD}$q$;`);
    expect(noteSql).toContain(
      "(length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1"
    );
    expect(noteSql).toContain('EXECUTE replace(v_def, v_old, v_new);');
    expect(noteSql).toContain('p.proacl IS NOT DISTINCT FROM v_acl');
  });

  it('names the free December grant and keeps the VIP note for everyone else', () => {
    const start = noteSql.indexOf('v_new := $q$');
    const next = noteSql.slice(start, noteSql.indexOf('$q$;', start));
    expect(next).toContain(
      "THEN 'December Signup - 25 free chips from the Midway Union promo fund in %s'"
    );
    expect(next).toContain(
      "ELSE 'VIP Signup - 25 promo chips from the Midway Union promo fund in %s' END"
    );
    // The same window 20261223203314 opened the free grant for.
    expect(next).toContain(
      "LEAST(v_profile.created_at, v_auth_created) >= '2026-12-23 06:00:00+00'::timestamptz"
    );
    expect(next).toContain(
      "LEAST(v_profile.created_at, v_auth_created) < '2027-01-01 06:00:00+00'::timestamptz"
    );
    // Amount, key and wallet are not part of the edit.
    expect(next).not.toMatch(/v_amount|v_op|md5\(|fn_promo_disburse/);
  });

  it('a later whole-body redefinition of fn_ca_signup_bonus keeps the two notes apart', () => {
    for (const f of later()) {
      for (const lb of body(code(readFileSync(resolve(DIR, f), 'utf8')), 'fn_ca_signup_bonus')) {
        expect(squash(lb), f).toContain('December Signup - 25 free chips');
      }
    }
  });
});

describe('the promo rule check counts the VIP stack grant on its own', () => {
  const KEY =
    "IS NOT DISTINCT FROM md5('vip-signup-challenge-chips:' || d.to_user_id::text)::uuid::text)";
  const start = sql.indexOf('DO $edit_promo_rule$');
  const block = sql.slice(start, sql.indexOf('END $edit_promo_rule$;', start));
  const at = block.indexOf('v_new := $q$');
  const next = block.slice(at, block.indexOf('$q$;', at));

  it('rewrites exactly the one clause, from the live body, and keeps the grants', () => {
    expect(start).toBeGreaterThan(-1);
    expect(block).toContain(
      "(length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1"
    );
    expect(block).toContain('EXECUTE replace(v_def, v_old, v_new);');
    expect(block).toContain('p.proacl IS NOT DISTINCT FROM v_acl');
  });

  it('groups by the stack key, so the two grants of the ruling are two groups', () => {
    expect(next).toContain(
      `GROUP BY d.to_user_id, d.club_id, d.notes,\n              (d.metadata ->> 'op_id' ${KEY}`
    );
    // The "paid this day" test asks about the same group, not the other grant.
    expect(next).toContain(
      "AND (t.metadata ->> 'op_id' IS NOT DISTINCT FROM md5('vip-signup-challenge-chips:' || t.to_user_id::text)::uuid::text)"
    );
    expect(next).toContain(`= (d.metadata ->> 'op_id' ${KEY}`);
  });

  it('still reports the same grant paid twice: nothing is filtered out', () => {
    expect(next).toContain('HAVING count(*) > 1');
    expect(next).not.toMatch(/IS DISTINCT FROM md5\('vip-signup-challenge-chips:'/);
    expect(next).not.toMatch(/\bAND\s+NOT\b|\bNOT IN\b|\bNOT EXISTS\b/);
  });

  it('a later whole-body redefinition of fn_sp_digest_promo_chips keeps the stack key', () => {
    for (const f of later()) {
      for (const lb of body(
        code(readFileSync(resolve(DIR, f), 'utf8')),
        'fn_sp_digest_promo_chips'
      )) {
        expect(squash(lb), f).toContain("md5('vip-signup-challenge-chips:' || d.to_user_id::text)");
      }
    }
  });
});
