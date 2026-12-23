/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  LAW - A REWARD BUDGET LINE SHOWS WHAT WAS SPENT
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * From October to December 2026 every line of diamond_reward_budgets read 0
 * spent. The spending was counted, one row per award, in
 * ca_diamond_engine_spend. The column beside the plan was a counter retired on
 * 2026-09-08 that kept its name, so it held 0 for every month opened since.
 *
 *   1. Nothing on the budget table is called spent. The opening figure is
 *      issued_before_ledger.
 *   2. The spending has one definition, fn_ca_diamond_engine_spent, and it adds
 *      the ledger.
 *   3. No later migration brings the old column back, or writes a figure beside
 *      the plan when an award is paid.
 *   4. A budget reports. It refuses nobody (docs/DIAMOND-RULINGS.md, ruling 21).
 *
 * scripts/ci/test-diamond-activity-cap-postgres.mjs pays awards through it on
 * PostgreSQL, over a plan of nothing and into a month with no line.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationNames, migrationText } from './helpers/migrationCorpus';

const NAME = '20261223071429_a_reward_budget_line_shows_what_was_spent.sql';
const MIG = migrationText(NAME);
const code = (s: string) =>
  s
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/\s+/g, ' ');
const sql = code(MIG);

describe('a reward budget line shows what was spent', () => {
  it('names the opening figure for what it is', () => {
    expect(sql).toContain(
      'ALTER TABLE public.diamond_reward_budgets RENAME COLUMN spent_diamonds TO issued_before_ledger'
    );
    const manifest = JSON.parse(
      readFileSync(resolve(__dirname, '../scripts/ci/supabase-columns-manifest.json'), 'utf8')
    );
    const columns = manifest.columns.diamond_reward_budgets;
    expect(columns).toContain('issued_before_ledger');
    expect(columns).not.toContain('spent_diamonds');
  });

  it('defines the spending once, over the ledger', () => {
    const body = sql.slice(
      sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_ca_diamond_engine_spent')
    );
    expect(body).toContain('SELECT b.issued_before_ledger FROM public.diamond_reward_budgets b');
    expect(body).toContain('SUM(s.amount) FROM public.ca_diamond_engine_spend s');
  });

  it('opens a month without writing a figure beside the plan', () => {
    expect(sql).toContain("'(period, engine, budget_diamonds, updated_at)'");
  });

  it('refuses nobody: no exception is raised for a line over its plan', () => {
    expect(sql).not.toMatch(/engine_over_budget|promotional issuance refused/);
  });

  it('is not undone by a later migration', () => {
    const offenders = migrationNames()
      .filter((name) => name > NAME)
      .filter((name) => {
        const text = code(migrationText(name));
        if (!/diamond_reward_budgets/.test(text)) return false;
        return (
          /diamond_reward_budgets[^;]*\bspent_diamonds\b/.test(text) ||
          /diamond_reward_budgets[^;]*SET issued_before_ledger/.test(text) ||
          /engine_over_budget/.test(text)
        );
      });
    expect(offenders).toEqual([]);
  });
});
