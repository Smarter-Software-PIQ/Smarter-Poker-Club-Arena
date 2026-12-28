import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/* The API's 40 connections grow until they are renewed. On December 24, 2026 the
   renewal was switched off from 19:45 to 22:30; on December 26 at 21:31 the
   database had no memory left and stood still for 37 seconds. */
const ROOT = join(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');
const FROM = '20261227194152';

describe('LAW: the API pool is renewed in prime time too', () => {
  it('no later migration makes the renewal wait for an hour of the day, or stops its job', () => {
    const later = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql') && f >= FROM);
    expect(later.length).toBeGreaterThan(0);
    for (const file of later) {
      const sql = readFileSync(join(MIGRATIONS, file), 'utf8').replace(/--.*$/gm, '');
      for (const m of sql.matchAll(
        /FUNCTION\s+smarter_private\.fn_renew_postgrest_pool\s*\([\s\S]*?AS\s+(\$\w*\$)([\s\S]*?)\1/gi
      )) {
        expect(m[2], `${file}: no hour of the day`).not.toMatch(/AT TIME ZONE|::time\b|prime/i);
        expect(m[2], `${file}: it still renews`).toMatch(/pg_notify\('pgrst', 'reload schema'\)/);
      }
      expect(sql, `${file}: the job stays`).not.toMatch(
        /cron\.(?:unschedule|alter_job)\([^;]*postgrest-pool-renew-10m/i
      );
    }
  });

  it('the database renews the pool at noon and at 21:00', () => {
    const run = spawnSync(
      'python3',
      ['-B', join(ROOT, 'scripts/ci/test-the-api-pool-is-renewed-in-prime-time.py')],
      { cwd: ROOT, encoding: 'utf8', timeout: 120_000 }
    );
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
    // Exit 0 also covers a machine that has no PostgreSQL; it then says so.
    expect(run.stdout).toMatch(/the-api-pool-is-renewed-in-prime-time-passed|^SKIP: /);
  }, 130_000);
});
