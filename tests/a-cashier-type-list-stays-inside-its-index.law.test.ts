/**
 * A CASHIER TYPE LIST STAYS INSIDE ITS INDEX (2026-12-17).
 *
 * The cashier reads (roster sort keys, history page/totals/feed/summary) filter
 * public.chip_transactions by club and by a literal list of transaction types.
 * They are fast only while the planner can PROVE each list from the predicate
 * of the partial index idx_chip_tx_club_cashier_activity: x = ANY(list) implies
 * x = ANY(predicate) only when list is a subset of predicate.
 *
 * On 2026-12-17 fn_cashier_roster_sort_keys took 13.99 s cold for KINGS CLUB
 * because its list had gained five cashout_* types that the older partial index
 * idx_chip_tx_club_transfer_created never carried, so it read all 1,076,313
 * club rows to find 16,710. Nothing failed; it just got slow. This law makes the
 * next list change fail CI instead: add the type to the index predicate (a new
 * CONCURRENTLY-built index) in the same change.
 *
 * migration 20261217154010_a_guard_declaration_settles_at_commit.sql
 */
import { describe, it, expect } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';

const INDEX = 'idx_chip_tx_club_cashier_activity';
const CASHIER_READS = [
  'fn_cashier_roster_sort_keys',
  'fn_cashier_history_feed',
  'fn_cashier_history_summary',
  'fn_cashier_history_search_summary',
  'fn_cashier_history_totals',
  'fn_cashier_history_page',
];

const parseList = (body: string): string[] =>
  body
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

/** The newest CREATE OR REPLACE FUNCTION text of `fn`, cut at the next function. */
const newestBody = (fn: string): { file: string; body: string } | null => {
  const files = migrationCorpus().filter((m) => m.sql.includes(`FUNCTION public.${fn}(`));
  const last = files.at(-1);
  if (!last) return null;
  const start = last.sql.lastIndexOf(`CREATE OR REPLACE FUNCTION public.${fn}(`);
  if (start < 0) return null;
  const rest = last.sql.slice(start + 10);
  const end = rest.search(/CREATE OR REPLACE FUNCTION/);
  return { file: last.name, body: end < 0 ? rest : rest.slice(0, end) };
};

const indexPredicate = (): string[] => {
  const files = migrationCorpus().filter((m) =>
    m.sql.includes(`INDEX CONCURRENTLY IF NOT EXISTS ${INDEX}`)
  );
  const sql = files.at(-1)?.sql ?? '';
  const at = sql.indexOf(`INDEX CONCURRENTLY IF NOT EXISTS ${INDEX}`);
  const m = /transaction_type\s*=\s*ANY\s*\(\s*'\{([^}']+)\}'/.exec(sql.slice(at));
  return m ? parseList(m[1]) : [];
};

describe('a cashier type list stays inside its index', () => {
  it('the cashier activity index exists in the corpus with a non-trivial predicate', () => {
    expect(indexPredicate().length).toBeGreaterThanOrEqual(39);
  });

  it.each(CASHIER_READS)('every chip type list in %s is a subset of the index predicate', (fn) => {
    const pred = new Set(indexPredicate());
    const found = newestBody(fn);
    expect(found, `${fn} must be defined in some migration`).not.toBeNull();
    const lists = [
      ...found!.body.matchAll(/'\{([a-z0-9_,]+)\}'::text\[\]|ANY\s*\(\s*'\{([a-z0-9_,]+)\}'/g),
    ]
      .map((m) => parseList(m[1] ?? m[2]))
      .filter((l) => l.some((t) => t.startsWith('agent_wallet') || t.startsWith('cashout_')));
    expect(
      lists.length,
      `${fn} (${found!.file}) should carry at least one chip type list`
    ).toBeGreaterThan(0);
    const missing = [...new Set(lists.flat().filter((t) => !pred.has(t)))];
    expect(
      missing,
      `${fn} filters chip_transactions on types the partial index ${INDEX} does not carry; ` +
        'the planner can no longer use it and the cashier reads the whole club. Rebuild the index with them.'
    ).toEqual([]);
  });
});
