import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The cancel chain is proved on production's own schema, never on a retained
// catalog whose bodies drifted (2026-12-17: the catalog held
// atomic_cancel_tournament 1b55472c..., production c7172f9d...).
const root = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const harness = read('scripts/ci/test-cancel-chain-on-production-schema.py');
const pins = JSON.parse(read('scripts/ci/cancel-chain/production-identity.json')) as {
  functions: Record<string, string | string[]>;
  triggers: Record<string, [string, string]>;
};
const workflow = read('.github/workflows/cancel-chain-production-schema.yml');

describe('the cancel chain is proved on production own schema', () => {
  it('pins every authority the cancellation reaches, by production md5', () => {
    expect(pins.functions['atomic_cancel_tournament(uuid,uuid)']).toMatch(/^[0-9a-f]{32}$/);
    for (const sig of [
      'fn_settle_tournament_refund_exact(uuid,uuid,uuid,numeric,numeric,numeric,numeric,text,text)',
      'fn_ca_tournament_refund_plan(uuid,uuid)',
      'fn_ca_escrow_apply(uuid,text,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric)',
      'fn_ca_promo_return_refunded_principal(uuid)',
      'fn_poker_diamond_tournament_cancel(uuid,uuid)',
    ]) {
      expect(pins.functions[sig], sig).toMatch(/^[0-9a-f]{32}$/);
    }
    expect(Object.keys(pins.triggers).some((name) => name.startsWith('club_members.'))).toBe(true);
    expect(Object.keys(pins.triggers).some((name) => name.startsWith('chip_ledger.'))).toBe(true);
  });

  it('checks the identity before any fixture and answers COULD NOT TELL on a miss', () => {
    const identityAt = harness.indexOf('misses = identity(pg, "prod_template")');
    const firstScenarioAt = harness.indexOf('run_scenario(pg, "prod_template"');
    expect(identityAt).toBeGreaterThan(0);
    expect(firstScenarioAt).toBeGreaterThan(identityAt);
    expect(harness).toMatch(/if misses:[\s\S]{0,400}return 3/);
  });

  it('compares every table the run wrote, not a chosen list', () => {
    expect(harness).toContain("n.nspname IN ('public', 'smarter_private', 'auth')");
  });

  it('runs on PostgreSQL 16 and 17 from the newest capture, with no production credential', () => {
    expect(workflow).toContain("pg: ['16', '17']");
    expect(workflow).toContain('window-rehearsal-schema');
    expect(workflow).not.toMatch(/secrets\./);
    expect(workflow).not.toMatch(/schedule:/);
  });
});
