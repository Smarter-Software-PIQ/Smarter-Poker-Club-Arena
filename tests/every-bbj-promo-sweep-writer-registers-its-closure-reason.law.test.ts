/**
 * LAW: EVERY MULTI-BUCKET bbj_promo_sweep CLOSURE WRITER REGISTERS ITS REASON IN
 * smarter_private.bbj_promo_part_of_sweep AND STAMPS bbj_main/bbj_backup/bbj_promo (2027-01-01).
 *
 * Root cause (2027-01-01 #15685 + drift incident 43ff9849-9727-47f9-a011-7a5c593f09dd):
 * 1. Standalone club jackpot closures return main + backup + promo in one
 *    `chip_transactions` row (`transaction_type = 'bbj_promo_sweep'`).
 * 2. When #15685 added `fn_club_empties_its_bank` with `reason = 'club_bank_emptied'`,
 *    it omitted `bbj_main`/`bbj_backup`/`bbj_promo` in metadata and did not register
 *    `'club_bank_emptied'` in `smarter_private.bbj_promo_part_of_sweep`, which would
 *    have immediately re-triggered `fn_bbj_promo_bank_check` drift on the first club
 *    owner bank-emptying operation.
 *
 * Registry: docs/laws.d/tests-every-bbj-promo-sweep-writer-registers-its-closure-reason.md
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const MIG_DIR = join(ROOT, 'supabase', 'migrations');

const REGISTERED_CLOSURE_REASONS = [
  'union_join',
  'welcome_package_reset',
  'abandoned_club_closed',
  'played_club_closed',
  'club_bank_emptied',
];

function extractRegisteredReasonsFromMigrations(): Set<string> {
  const files = readdirSync(MIG_DIR)
    .filter((f) => /^\d{14}_.+\.sql$/.test(f) && f >= '20270101170739')
    .sort();
  const reasons = new Set<string>();
  for (const f of files) {
    const body = readFileSync(join(MIG_DIR, f), 'utf8');
    if (!body.includes('bbj_promo_part_of_sweep')) continue;
    for (const reason of REGISTERED_CLOSURE_REASONS) {
      if (body.includes(`'${reason}'`)) reasons.add(reason);
    }
  }
  return reasons;
}

describe('every bbj_promo_sweep closure writer registers its reason and stamps bucket split', () => {
  it('registers every closure reason in smarter_private.bbj_promo_part_of_sweep', () => {
    const registered = extractRegisteredReasonsFromMigrations();
    for (const reason of REGISTERED_CLOSURE_REASONS) {
      expect(
        registered.has(reason),
        `closure reason '${reason}' must be registered in smarter_private.bbj_promo_part_of_sweep`
      ).toBe(true);
    }
  });

  it('every migration >= 20261001 inserting a bbj_promo_sweep row with a reason uses a registered reason', () => {
    const registered = extractRegisteredReasonsFromMigrations();
    const files = readdirSync(MIG_DIR)
      .filter((f) => /^\d{14}_.+\.sql$/.test(f) && f >= '20261001')
      .sort();
    const unregistered: string[] = [];
    const insertRe =
      /INSERT\s+INTO\s+(?:public\.)?chip_transactions[\s\S]{0,900}?'bbj_promo_sweep'[\s\S]{0,900}?'reason'\s*,\s*'([a-z0-9_]+)'/gi;

    for (const f of files) {
      const body = readFileSync(join(MIG_DIR, f), 'utf8');
      if (!body.includes('bbj_promo_sweep')) continue;
      for (const m of body.matchAll(insertRe)) {
        const reason = m[1];
        if (!registered.has(reason)) {
          unregistered.push(`${f}: reason='${reason}'`);
        }
      }
    }
    expect(unregistered).toEqual([]);
  });

  it('fn_club_empties_its_bank stamps bbj_main, bbj_backup, and bbj_promo in its latest migration', () => {
    const files = readdirSync(MIG_DIR)
      .filter((f) => /^\d{14}_.+\.sql$/.test(f) && f >= '20270101091458')
      .sort()
      .reverse();
    const latest = files.find((f) =>
      readFileSync(join(MIG_DIR, f), 'utf8').includes('fn_club_empties_its_bank')
    );
    expect(latest).toBeTruthy();
    const sql = readFileSync(join(MIG_DIR, latest!), 'utf8');
    expect(sql).toContain("'club_bank_emptied'");
    expect(sql).toContain("'bbj_main', COALESCE(v_pool.main_balance, 0)");
    expect(sql).toContain("'bbj_backup', COALESCE(v_pool.backup_balance, 0)");
    expect(sql).toContain("'bbj_promo', COALESCE(v_pool.promo_balance, 0)");
  });
});
