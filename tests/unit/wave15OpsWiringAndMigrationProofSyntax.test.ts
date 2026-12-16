import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '../..');

describe('Wave 15B: cron-health.yml ops probe wiring and -- @live-proof: syntax guard', () => {
  it('wires postgrest-embed-smoke.mjs and db-perf-health-check.mjs into cron-health.yml', () => {
    const wf = readFileSync(join(ROOT, '.github/workflows/cron-health.yml'), 'utf8');
    expect(wf).toContain('node scripts/ops/postgrest-embed-smoke.mjs');
    expect(wf).toContain("steps.embed_smoke.outputs.status != '0'");
    expect(wf).toContain('node scripts/ops/db-perf-health-check.mjs');
    expect(wf).toContain("cron: '40 1,7,13,19 * * *'");
  });

  it('forbids trailing semicolons on -- @live-proof: lines in migrations >= 20261216000000', () => {
    const dir = join(ROOT, 'supabase/migrations');
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.sql') && f >= '20261216000000')
      .sort();

    const violations: string[] = [];
    for (const file of files) {
      const sql = readFileSync(join(dir, file), 'utf8');
      for (const line of sql.split('\n')) {
        if (/^\s*--\s*@live-proof:/i.test(line) && /;\s*$/.test(line)) {
          violations.push(`${file}: ${line.trim()}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
