/**
 * LAW: a receipt names the decision it changed (2026-12-11, PLO lead-18 worker guard-v2).
 * Migration 20261211153116 creates public.ca_horse_hand_receipt_decisions: one row per (hand, accepted Horse
 * decision, option receipt), street, seat, ordinal and OFF action kind. This law pins that the table is a new empty
 * companion (no ALTER of ca_horse_hand_receipts, no foreign key to hand_history, no trigger, function or index), one
 * transaction, closed CHECKs (no card, amount or person), service-role insert and read only, one writer and one reader
 * (the option guard v2, read-only). docs/laws.d/tests-a-receipt-names-the-decision-it-changed.md
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const MIG = readFileSync(
  resolve(ROOT, 'supabase/migrations/20261211153116_a_receipt_names_the_decision_it_changed.sql'),
  'utf8'
);
const code = MIG.split('\n')
  .filter((l) => !l.trimStart().startsWith('--'))
  .join('\n');
const TABLE = 'ca_horse_hand_receipt_decisions';

describe('a receipt names the decision it changed: the table', () => {
  it('is one transaction that creates one new table and touches nothing else', () => {
    expect(code.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(code.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(code).toContain("SET LOCAL lock_timeout = '1s';");
    expect(code).toMatch(/CREATE TABLE public\.ca_horse_hand_receipt_decisions \(/);
    expect(code).not.toMatch(/ALTER TABLE public\.(?!ca_horse_hand_receipt_decisions )/);
    expect(code).not.toMatch(
      /\bREFERENCES\b|CREATE (UNIQUE )?INDEX|CREATE (OR REPLACE )?FUNCTION|CREATE TRIGGER/i
    );
    expect(code).not.toMatch(/ca_horse_hand_receipts\b/);
    expect(MIG).toMatch(/^-- @live-proof: .*ca_horse_hand_receipt_decisions/m);
  });
  it('can hold no card, amount or person', () => {
    const cols = /CREATE TABLE public\.ca_horse_hand_receipt_decisions \(([\s\S]*?)\n\);/.exec(
      code
    )![1];
    const names = cols
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /^[a-z_]+\s+(uuid|smallint|text)/.test(l))
      .map((l) => l.split(/\s+/)[0]);
    expect(names).toEqual(['hand_id', 'action_ordinal', 'receipt', 'street', 'seat', 'off_action']);
    expect(cols).toContain(
      "receipt ~ '^[A-Za-z][A-Za-z0-9]{0,63}:(none|fold|check|call|bet|raise|all_in)>(fold|check|call|bet|raise|all_in)$'"
    );
    expect(cols).toContain("street IN ('preflop', 'flop', 'turn', 'river')");
    expect(cols).toContain('seat BETWEEN 0 AND 15');
    expect(cols).toContain(
      "off_action IS NULL OR off_action IN ('fold', 'check', 'call', 'bet', 'raise', 'all_in')"
    );
    expect(cols).toContain('PRIMARY KEY (hand_id, action_ordinal, receipt)');
  });
  it('is service-role insert and read only, with RLS and no policy', () => {
    expect(code).toContain(`ALTER TABLE public.${TABLE} ENABLE ROW LEVEL SECURITY;`);
    expect(code).toContain(
      `REVOKE ALL ON TABLE public.${TABLE} FROM PUBLIC, anon, authenticated, service_role;`
    );
    expect(code).toContain(`GRANT SELECT, INSERT ON TABLE public.${TABLE} TO service_role;`);
    expect(code).not.toMatch(/CREATE POLICY/);
  });
  it('has one writer and one reader', () => {
    const r = spawnSync(
      'git',
      ['grep', '-l', '-F', TABLE, '--', 'src', 'supabase/functions', 'server/src', 'scripts/ops'],
      {
        cwd: ROOT,
        encoding: 'utf8',
      }
    );
    const files = r.stdout
      .split('\n')
      .filter(Boolean)
      .filter((f) => !/\.test\.ts$/.test(f))
      .sort();
    expect(files).toEqual([
      // the option guard v2: a read-only SELECT of the pointers of a record hand
      'scripts/ops/horse-option-guard-v2-lib.mjs',
      // the definition (comment only)
      'server/src/engine/HorseHandOptionReceipts.ts',
      // the one writer
      'server/src/services/HorseHandReceiptDecisions.ts',
      // the hand save that calls the writer (comment only)
      'server/src/services/supabase/handHistory.ts',
    ]);
    expect(
      readFileSync(resolve(ROOT, 'scripts/ops/horse-option-guard-v2-lib.mjs'), 'utf8')
    ).not.toMatch(/\b(insert|update|delete)\b[^;]*ca_horse_hand_receipt_decisions/i);
  });
});
