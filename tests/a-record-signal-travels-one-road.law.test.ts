import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/* On December 26, 2026 the database stored 319,000 "record changed" rows in an
   hour inside hand saves, beside a NOTIFY that already carried the same news. */
const ROOT = join(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');
const FROM = '20261227192352';

const later = () =>
  readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql') && f >= FROM)
    .map((f) => ({ f, sql: readFileSync(join(MIGRATIONS, f), 'utf8').replace(/--.*$/gm, '') }));

describe('LAW: a record signal travels one road', () => {
  it('no later migration turns the stored copy back on or sends one directly', () => {
    expect(later().length).toBeGreaterThan(0);
    for (const { f, sql } of later()) {
      expect(sql, `${f}: the stored copy stays off`).not.toMatch(/supabase_enabled\s*=\s*true/i);
      // A record_changed send is allowed only behind the dispatcher's switch.
      for (const m of sql.matchAll(/realtime\.send\([^;]*?'record_changed'/gi))
        expect(sql.slice(Math.max(0, m.index - 40), m.index), f).toMatch(
          /IF\s+paid\s+THEN\s+PERFORM\s+$/i
        );
    }
  });

  it('the database announces the change and stores nothing', () => {
    const run = spawnSync(
      'python3',
      ['-B', join(ROOT, 'scripts/ci/test-a-record-signal-travels-one-road.py')],
      { cwd: ROOT, encoding: 'utf8', timeout: 120_000 }
    );
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
    // Exit 0 also covers a machine that has no PostgreSQL; it then says so.
    expect(run.stdout).toMatch(/a-record-signal-travels-one-road-passed|^SKIP: /);
  }, 130_000);
});
