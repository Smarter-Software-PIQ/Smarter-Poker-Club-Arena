/**
 * LAW - A UNION PAIR IS TWO PEOPLE (2026-12-22).
 *
 * Dan: "there can never be collusion if its against a horse". The hourly union
 * check paired a person with a Horse, and read all of table_seats to do it.
 * docs/changelog/2026-12-22-a-union-pair-is-two-people.md
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const DIR = join(ROOT, 'supabase', 'migrations');
const NAME = '20261223021229_a_union_pair_is_two_people.sql';

describe('a union pair is two people', () => {
  it('no later migration writes the check again without the rule', () => {
    const define =
      /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?fn_union_integrity_sweep\s*\(/i;
    for (const file of readdirSync(DIR).filter((f) => /^\d{14}_.+\.sql$/.test(f) && f > NAME)) {
      const body = readFileSync(join(DIR, file), 'utf8');
      if (define.test(body)) expect(body, file).toContain('A PAIR IS TWO PEOPLE');
    }
  });

  it('no later migration makes the sweep walk every club again', () => {
    const define =
      /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?fn_union_integrity_sweep\s*\(/i;
    const own = '_the_union_sweep_reads_its_own_clubs.sql';
    const files = readdirSync(DIR).filter((f) => /^\d{14}_.+\.sql$/.test(f));
    const at = files.find((f) => f.endsWith(own));
    expect(at, own).toBeDefined();
    for (const file of files.filter((f) => f > at!)) {
      const body = readFileSync(join(DIR, file), 'utf8');
      if (define.test(body)) expect(body, file).toContain('ct.club_id = ANY (ARRAY(');
    }
  });

  it('only a pair of two people is raised or keeps a warning open, on PostgreSQL', () => {
    const res = spawnSync(
      'python3',
      ['-B', join(ROOT, 'scripts/ci/test-a-union-pair-is-two-people-postgres.py')],
      { encoding: 'utf8', timeout: 110_000 }
    );
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
    expect(res.stdout).toContain('union pair: 10 named checks passed');
  }, 120_000);
});
