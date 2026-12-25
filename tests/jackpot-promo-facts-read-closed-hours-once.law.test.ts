/**
 * JACKPOT PROMO FACTS READ CLOSED HOURS ONCE (2026-12-17).
 *
 * fn_bbj_promo_facts (the Bad Beat Jackpot page, every load, every viewer)
 * summed promo_portion over every contribution the pool ever received, twice,
 * and did it even for a player who only gets NULLs back: 6,725 ms for the
 * Midway union pool (5,271,592 rows). The 2026-10-03 hourly rollup
 * (bbj_pool_contribution_hours) had been built for fn_bbj_pool_facts only and
 * carried no promo sums, so the promo read had nothing to read from.
 *
 * The rollup now carries promo_total and promo_base per closed UTC hour, one
 * filler (fn_bbj_pool_hours_fill) writes it, and both facts reads sum closed
 * hours plus the open tail. This law keeps it that way: no jackpot facts read
 * may aggregate bbj_contributions without bounding it to the open tail, and
 * the promo read answers a non-staff caller before it reads anything.
 *
 * migration 20261217192351_jackpot_promo_facts_read_closed_hours_once.sql
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

const MIGRATIONS = join(__dirname, '..', 'supabase', 'migrations');
const ALL = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const NAME = ALL.filter((f) => f.endsWith('_jackpot_promo_facts_read_closed_hours_once.sql')).at(-1);
if (!NAME) throw new Error('the jackpot promo facts migration is missing');
const code = (file: string): string =>
  readFileSync(join(MIGRATIONS, file), 'utf8')
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('--'))
    .join('\n');

/** Newest body of a function across the corpus (from NAME onward). */
const newest = (fn: string): { file: string; body: string } => {
  let found: { file: string; body: string } | null = null;
  const re = new RegExp(
    `CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+public\\.${fn}\\s*\\([\\s\\S]*?\\$function\\$([\\s\\S]*?)\\$function\\$`,
    'gi'
  );
  for (const file of ALL.slice(ALL.indexOf(NAME))) {
    for (const m of code(file).matchAll(re)) found = { file, body: m[1] };
  }
  if (!found) throw new Error(`${fn} is not defined from ${NAME} onward`);
  return found;
};

/** Every SELECT ... FROM public.bbj_contributions statement in a body. */
const contributionReads = (body: string): string[] =>
  body
    .split(';')
    .filter((s) => /FROM\s+public\.bbj_contributions\b/i.test(s) && /\b(sum|count)\s*\(/i.test(s));

describe('jackpot promo facts read closed hours once', () => {
  const SQL = code(NAME);

  it('is one short transaction that reads no contribution at install time', () => {
    expect(SQL).toMatch(/^BEGIN;/m);
    expect(SQL).toMatch(/^COMMIT;/m);
    // The applier's ordinary budget is 12 s; one pass over the contributions
    // is 7 s cold. Healing happens in the filler, bounded per call.
    expect(SQL).toMatch(/SET LOCAL statement_timeout = '10s';/);
    const outside = SQL.replace(/\$function\$[\s\S]*?\$function\$/g, '');
    expect(outside).not.toMatch(/bbj_contributions/);
  });

  it('buckets by UTC hour everywhere', () => {
    const all = SQL.match(/date_trunc\('hour',/g)?.length ?? 0;
    const utc =
      SQL.match(/date_trunc\('hour', (now\(\) - interval '15 minutes'|c\.created_at), 'UTC'\)/g)
        ?.length ?? 0;
    expect(all).toBeGreaterThan(0);
    expect(utc).toBe(all);
  });

  it.each(['fn_bbj_promo_facts', 'fn_bbj_pool_facts'])(
    '%s reads closed hours from the rollup and only the open tail from contributions',
    (fn) => {
      const { file, body } = newest(fn);
      expect(body, `${file}: ${fn} must fill through the one filler`).toMatch(
        /public\.fn_bbj_pool_hours_fill\(p_pool_id, v_cut\)/
      );
      expect(body, `${file}: ${fn} must read the rollup`).toMatch(
        /FROM public\.bbj_pool_contribution_hours h/
      );
      const reads = contributionReads(body);
      expect(reads.length, `${file}: ${fn} reads the open tail`).toBeGreaterThan(0);
      for (const s of reads) {
        // Either the open tail, or one not-yet-summed closed hour of rows.
        expect(s, `${file}: ${fn} aggregates bbj_contributions without the tail bound`).toMatch(
          /created_at >= v_cut|created_at < h\.hour_start \+ interval '1 hour'/
        );
      }
    }
  );

  it('the promo read answers a non-staff caller before reading anything', () => {
    const { body } = newest('fn_bbj_promo_facts');
    const gate = body.indexOf('IF NOT v_operator THEN');
    expect(gate).toBeGreaterThan(0);
    expect(body).toMatch(/auth\.uid\(\) IS NOT NULL/);
    expect(body.indexOf('fn_bbj_pool_hours_fill')).toBeGreaterThan(gate);
    expect(body.indexOf('bbj_contributions')).toBeGreaterThan(gate);
    expect(body.indexOf('union_wallet_transactions')).toBeGreaterThan(gate);
  });

  it('the rate stays observed from rows whose promo portion is recorded', () => {
    const { body } = newest('fn_bbj_promo_facts');
    expect(body).toMatch(/FILTER \(WHERE x\.promo_portion IS NOT NULL\)/);
    const fill = newest('fn_bbj_pool_hours_fill').body;
    expect(fill).toMatch(/FILTER \(WHERE c\.promo_portion IS NOT NULL\)/);
    expect(body).not.toMatch(/0\.25|BBJ_POOL_ALLOCATION/);
  });

  it('the filler is internal, shares the invalidation key and heals in bounded steps', () => {
    const fill = newest('fn_bbj_pool_hours_fill').body;
    expect(fill).toMatch(/ORDER BY hh\.hour_start\s+LIMIT 72\)/);
    expect(fill).toMatch(/c\.created_at < n\.hour_start \+ interval '1 hour'/);
    expect(fill).toContain("hashtextextended('bbj-facts-hours:' || p_pool_id::text, 0)");
    expect(SQL).toMatch(
      /REVOKE ALL ON FUNCTION public\.fn_bbj_pool_hours_fill\(uuid, timestamptz\) FROM PUBLIC, anon, authenticated;/
    );
  });

  it('keeps both facts reads callable by signed-in players only', () => {
    for (const fn of ['fn_bbj_promo_facts', 'fn_bbj_pool_facts']) {
      expect(SQL).toContain(`REVOKE ALL ON FUNCTION public.${fn}(uuid) FROM PUBLIC, anon;`);
      expect(SQL).toContain(`GRANT EXECUTE ON FUNCTION public.${fn}(uuid) TO authenticated, service_role;`);
    }
  });
});
