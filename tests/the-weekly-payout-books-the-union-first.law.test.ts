/**
 * LAW: THE WEEKLY PAYOUT BOOKS THE UNION FIRST, IN A RUN OF ITS OWN
 *
 * One run pays one unit a tick, round by round over every book in it. Standalone
 * clubs booked with the union put two ticks each in front of the union's players
 * and could hold its booking for 45 minutes. The behaviour is proved through the
 * real runner by scripts/ci/test-rakeback-cascade-real-runner-postgres.py
 * (fixtures/rakeback-cascade-real-runner/union-first.py).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationTransactionShape } from '../scripts/ci/migration-transaction-shape.mjs';
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';

const ROOT = resolve(__dirname, '..');
const DIR = resolve(ROOT, 'supabase/migrations');
const files = readdirSync(DIR).filter((f) => f.endsWith('.sql'));
const NAME = files.find((f) => f.includes('_the_weekly_payout_books_the_union_first'))!;
const SQL = readFileSync(resolve(DIR, NAME), 'utf8');
const RULE = `IF n<due+interval '45 minutes' AND plan @> '[{"kind":"union"}]'::jsonb THEN`;

describe('the weekly payout books the union first', () => {
  it('ships in one transaction on the pinned live runner, probed, and refuses to install on payout day', () => {
    expect(migrationTransactionShape(NAME, SQL).ok).toBe(true);
    expect(missingProbes(SQL)).toEqual([]);
    expect(SQL).toContain('28641b9af424d7d35e306c6adae1a64a');
    expect(SQL).toContain('2417757715091d3ce72d9bfe364999cf');
    expect(SQL).toContain('UNION_FIRST_ON_PAYOUT_DAY');
    expect(SQL).toContain(RULE);
  });

  it('a later whole replacement of the runner keeps the rule', () => {
    for (const file of files.filter((f) => f > NAME)) {
      const later = readFileSync(resolve(DIR, file), 'utf8');
      if (!/CREATE OR REPLACE FUNCTION smarter_private\.weekly_payout_next_round\(/i.test(later))
        continue;
      expect(later, `${file} replaces the payout runner`).toContain(RULE);
    }
  });

  it('is run through the real runner in CI', () => {
    const cases = readFileSync(
      resolve(ROOT, 'scripts/ci/fixtures/rakeback-cascade-real-runner/cases.py'),
      'utf8'
    );
    expect(cases).toContain("exec((F/'union-first.py').read_text())");
  });
});
