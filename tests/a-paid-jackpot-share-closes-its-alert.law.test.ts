/**
 * A PARKED JACKPOT SHARE'S ALERT HAS A WAY TO CLOSE (2026-12-25).
 *
 * Registry: docs/laws.d/tests-a-paid-jackpot-share-closes-its-alert.md
 *
 * Every source that says "this share is owed" must be read by the resolver that
 * can prove it was paid, and no later rewrite of that resolver may drop it. The
 * behaviour is proved on PostgreSQL in
 * tests/unit/aPaidJackpotShareClosesItsAlert.pg.test.ts.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const DIR = join(ROOT, 'supabase', 'migrations');
const files = readdirSync(DIR)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort();
const MIGRATION = files.find((f) => f.endsWith('_a_paid_jackpot_share_closes_its_alert.sql'))!;
const sql = readFileSync(join(DIR, MIGRATION), 'utf8');

describe('a parked jackpot share alert has a way to close', () => {
  it('reads both sources that raise one', () => {
    const engine = readFileSync(join(ROOT, 'server/src/services/supabase/bbj.ts'), 'utf8');
    expect(engine).toContain("'processBBJPayout.share_parked'");
    expect(sql).toContain("WHEN a.source='processBBJPayout.share_parked'");
    expect(sql).toContain("WHEN a.source='bbj_share_parked'");
    expect(sql).toContain("'processBBJPayout.share_parked','bbj_share_parked')");
  });

  it('closes only on a paid share and a recipient row of the same amount', () => {
    expect(sql).toContain('n.named>0 AND n.paid=n.named');
    expect(sql).toContain('u.paid_at IS NOT NULL');
    expect(sql.match(/r\.amount=u\.amount/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it('no later full rewrite of the resolver drops it', () => {
    for (const f of files.slice(files.indexOf(MIGRATION) + 1)) {
      const body = readFileSync(join(DIR, f), 'utf8');
      if (
        /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+smarter_private\.financial_alerts_proven_over\b/i.test(
          body
        )
      ) {
        expect(body, `${f} drops the parked-share branch`).toContain('bbj_share_paid');
      }
    }
  });
});
