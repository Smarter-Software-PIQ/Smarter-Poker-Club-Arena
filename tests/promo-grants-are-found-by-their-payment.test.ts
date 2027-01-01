import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// Without this index one weekly promo check reads every grant for every credit and is
// cancelled at two minutes, so the Sunday preview and the Monday summary never send.
it('the index that finds a grant by its payment is created and never dropped', () => {
  const files = readdirSync('supabase/migrations')
    .filter((f) => f.endsWith('.sql') && f >= '20270101')
    .map((f) => readFileSync(`supabase/migrations/${f}`, 'utf8'));
  expect(
    files.some((sql) =>
      /CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_promo_grants_source_ledger\s+ON public\.ca_promo_play_through_grants \(source_ledger_id\)/.test(
        sql
      )
    )
  ).toBe(true);
  expect(files.some((sql) => /DROP INDEX[^;]*idx_ca_promo_grants_source_ledger/i.test(sql))).toBe(
    false
  );
});
