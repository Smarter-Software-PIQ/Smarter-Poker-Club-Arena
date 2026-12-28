import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { classifyEntry, isHarnessFault } from '../scripts/ci/classify-live-entry-checks.mjs';
import { TOO_FEW_SEATED, cashTableThinned } from './e2e/support/cashTableThinned';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const workflow = read('.github/workflows/post-deploy-e2e.yml');

/** December 24, 2026: every full Post-Deploy E2E run was red, none for a defect a player met. */
describe('a release change is not a failed verification', () => {
  it('takes src with the specs in every job, because the harness reads the Terms revision from src', () => {
    const taken = [...workflow.matchAll(/git checkout "\$LIVE" -- ([^\n]+)/g)].map((m) => m[1]);
    expect(taken.length).toBeGreaterThanOrEqual(4);
    for (const paths of taken)
      expect(paths.split(' ')).toEqual(expect.arrayContaining(['tests/e2e', 'src', 'public']));
    expect(read('tests/e2e/support/ensureAcceptedTerms.ts')).toMatch(
      /from '\.\.\/\.\.\/\.\.\/src\//
    );
  });

  it('judges a live-table failure across a publish at the release now served, and only that', () => {
    const at = workflow.indexOf('id: continuity\n');
    const step = workflow.slice(at, workflow.indexOf('\n      - name:', at));
    expect(step).toContain('EXPECTED_LIVE_SHA: ${{ steps.live.outputs.sha }}');
    expect(step).toContain(
      'recheck-superseded-failures.mjs --report e2e-report/live-table-realtime.json'
    );
    expect(step).toContain('if [ "$RECHECK" -ne 3 ]; then exit "$STATUS"; fi');
  });

  it('never tells the publisher that newer terms are players refused at the door', () => {
    const verdict = (message: string) => {
      const dir = mkdtempSync(join(tmpdir(), 'entry-terms-'));
      try {
        for (const name of ['lobby.json', 'stats.json', 'club-members.json'])
          writeFileSync(join(dir, name), JSON.stringify({ errors: [{ message }], suites: [] }));
        return classifyEntry(dir)['sign-in'].result;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    expect(
      verdict(
        'Error: PRODUCTION_ADVANCED_DURING_PROOF: production serves terms b; these checks were built with a.'
      )
    ).not.toBe('failure');
    expect(
      verdict('Error: Production acceptance did not confirm the exact reviewed Terms revision.')
    ).toBe('failure');
  });

  it('never holds every publish because newer Terms arrived during the first-run check', () => {
    // December 28: one such message held publishing for an hour.
    const dir = mkdtempSync(join(tmpdir(), 'entry-first-run-'));
    try {
      const report = (message: string) =>
        writeFileSync(
          join(dir, 'lobby.json'),
          JSON.stringify({ errors: [{ message }], suites: [] })
        );
      report('PRODUCTION_ADVANCED_DURING_PROOF: production serves terms b');
      expect(isHarnessFault('Error: PRODUCTION_ADVANCED_DURING_PROOF: production serves b')).toBe(
        true
      );
      expect(classifyEntry(dir)['sign-in'].result).not.toBe('failure');
      expect(isHarnessFault('Terms Of Service acceptance failed in production (500)')).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('moves on from a table its players left only when the engine agrees', () => {
    const short = new Error(`${TOO_FEW_SEATED}\n\nExpected: >= 2\nReceived:    1`);
    expect(cashTableThinned(short, 1)).toBe(true);
    expect(cashTableThinned(short, undefined)).toBe(true);
    expect(cashTableThinned(short, 2)).toBe(false);
    expect(cashTableThinned(new Error('320px live mobile table containment'), 0)).toBe(false);
  });
});

/**
 * Migration 20261224141921 kept the promo exit guard and only respaced it; the
 * production Cashier contract compared raw text and called it drift. This reads
 * the newest whole definition, so a rewrite that really drops the guard is
 * refused in its own pull request.
 */
describe('the promo exit guard is compared by what it says, not how it is spaced', () => {
  const contract = read('scripts/verification-harness/cashier-release-contract.sql');
  const check = contract.slice(
    contract.lastIndexOf('SELECT', contract.indexOf('INTO v_promo_exit_source')),
    contract.indexOf("RAISE EXCEPTION 'promo play-through exit lock guard drift'")
  );
  const patterns = [
    ...check.matchAll(/position\('((?:[^']|'')*)' in v_promo_exit_source\) (> 0|= 0)/g),
  ].map(([, text, bad]) => ({ text: text.replace(/''/g, "'"), forbidden: bad === '> 0' }));
  const drift = (body: string) => {
    const seen = check.includes("regexp_replace(prosrc, '\\s+', '', 'g')")
      ? body.replace(/\s+/g, '')
      : body;
    return patterns.some(({ text, forbidden }) => seen.includes(text) === forbidden);
  };
  const defines = 'FUNCTION public.fn_ca_promo_play_through_on_exit()';
  const newest = readdirSync(join(ROOT, 'supabase/migrations'))
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => read(`supabase/migrations/${name}`))
    .filter((sql) =>
      new RegExp(`CREATE OR REPLACE ${defines.replace(/[().]/g, '\\$&')}`, 'i').test(sql)
    )
    .at(-1)!;
  const start = newest.search(
    new RegExp(`CREATE OR REPLACE ${defines.replace(/[().]/g, '\\$&')}`, 'i')
  );
  const quote = newest.slice(start).match(/AS\s+(\$[a-z_]*\$)/i)![1];
  const open = newest.indexOf(quote, start) + quote.length;
  const body = newest.slice(open, newest.indexOf(quote, open));

  it('accepts the installed body and still refuses the two real drifts, however spaced', () => {
    expect(patterns).toHaveLength(2);
    expect(drift(body)).toBe(false);
    expect(drift(body.replace(/NEW\.to_entity_id\s*=\s*NEW\.club_id/g, 'true'))).toBe(true);
    expect(drift(`${body} IN ('club_treasury', 'promo_wallet', 'union_wallet')`)).toBe(true);
  });
});
