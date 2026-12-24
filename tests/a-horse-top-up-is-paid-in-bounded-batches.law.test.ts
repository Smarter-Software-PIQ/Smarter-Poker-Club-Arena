import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * LAW: A HORSE TOP-UP IS PAID IN BOUNDED BATCHES (2026-12-24).
 *
 * On 2026-12-23 two operator calls to fn_seed_horses_to_floor paid 660 Horses 2,355,159.70 chips in
 * under two minutes, each call one transaction over a whole roster. The call now records what each
 * Horse is owed and pays at most 50 Horses and 75,000 chips at a time, 900,000 chips an hour across
 * every club, which is under the money tripwire's 1,000,000 alert line.
 *
 * Proven under the real production money guards by scripts/ci/test-horse-top-up-batches-postgres.py.
 */
const files = readdirSync('supabase/migrations')
  .filter((name) => name.endsWith('.sql') && name >= '20261224172057')
  .sort()
  .map((name) => readFileSync(`supabase/migrations/${name}`, 'utf8'));
/** The body Postgres runs: the last migration to create the function wrote it. */
const newest = (fn: string) => {
  const create = `CREATE OR REPLACE FUNCTION ${fn}(`;
  const sql = files.filter((text) => text.includes(create)).pop()!;
  const start = sql.lastIndexOf(create);
  return sql.slice(start, sql.indexOf('$function$;', start));
};
const limit = (body: string, name: string) =>
  Number(new RegExp(`${name}\\s+constant \\w+ := (\\d+);`).exec(body)?.[1]);

describe('a horse top-up is paid in bounded batches', () => {
  const batch = newest('smarter_private.fn_horse_top_up_batch');
  const request = newest('public.fn_seed_horses_to_floor');

  it('keeps a batch small and an hour under the tripwire alert line', () => {
    expect(limit(batch, 'c_batch_horses')).toBeLessThanOrEqual(50);
    expect(limit(batch, 'c_batch_chips')).toBeLessThanOrEqual(75_000);
    expect(limit(batch, 'c_hour_chips')).toBeLessThan(1_000_000);
  });

  it('the request itself moves no chip: only the batch does', () => {
    expect(request).toContain('smarter_private.fn_horse_top_up_batch(v_run)');
    expect(request).not.toMatch(/UPDATE public\.(club_members|clubs)|INSERT INTO public\.chip_/);
  });

  it('a batch counts its Horses and balances its bank or rolls back', () => {
    expect(batch).toContain("RAISE EXCEPTION 'HORSE_TOP_UP_COUNT");
    expect(batch).toContain("RAISE EXCEPTION 'HORSE_TOP_UP_CONSERVATION");
    expect(batch).toContain("fn_ca_declare_ledger('horse_funding', 'club_treasury'");
  });

  it('its proof runs in CI when the function, the proof or its world changes', () => {
    const workflow = readFileSync(
      '.github/workflows/horse-top-ups-are-paid-in-batches.yml',
      'utf8'
    );
    expect(workflow).toContain('scripts/ci/test-horse-top-up-batches-postgres.py --pg-bin');
    expect(workflow).toContain('- supabase/migrations/*horse*.sql');
  });
});
