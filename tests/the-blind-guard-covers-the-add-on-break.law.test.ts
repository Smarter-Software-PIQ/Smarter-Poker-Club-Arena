/**
 * LAW - THE BLIND GUARD COVERS THE WHOLE ADD-ON BREAK (2026-12-22).
 *
 * Dan: "give it 90 seconds for the add on period, only for tournaments with a
 * 35 chip buy in or higher". The database refuses a level change for all of it.
 * docs/changelog/2026-12-22-ninety-seconds-to-add-on-from-35-chips.md
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const DIR = join(ROOT, 'supabase', 'migrations');
const NAME = '20261223050020_the_blind_guard_covers_the_whole_add_on_break.sql';

describe('the blind guard covers the whole add-on break', () => {
  it('no later migration writes the level publish again without the rule', () => {
    const define =
      /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?fn_publish_tournament_blind_level\s*\(/i;
    for (const file of readdirSync(DIR).filter((f) => /^\d{14}_.+\.sql$/.test(f) && f > NAME)) {
      const body = readFileSync(join(DIR, file), 'utf8');
      if (define.test(body)) expect(body, file).toContain('The break is the whole window');
    }
  });

  it('a level is refused for the whole break and published outside it, on PostgreSQL', () => {
    const res = spawnSync(
      'python3',
      ['-B', join(ROOT, 'scripts/ci/test-the-blind-guard-covers-the-add-on-break-postgres.py')],
      { encoding: 'utf8', timeout: 110_000 }
    );
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
    expect(res.stdout).toContain('add-on break guard: 10 named checks passed');
  }, 120_000);
});
