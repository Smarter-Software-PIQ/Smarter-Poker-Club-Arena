import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PromoStory } from './helpers/promoStory';

/**
 * A SCRATCH DATABASE NEVER COMPILES A QUERY (2026-12-31).
 *
 * Production runs with `jit = off`. The servers these tests start used
 * PostgreSQL's default, `on`. A scratch table has no statistics, so a statement
 * over ten rows can look costly enough to compile, and the first one also loads
 * the 120 MB LLVM library inside its own time limit. The client publication of
 * 7eb0aede8 stopped on conservationSweepReads.pg.test.ts: a statement that takes
 * about 10 ms without compiling met its migration's 8 s limit.
 */
const ROOT = join(__dirname, '..');
// Estimated far above jit_above_cost, and answers at once.
const LOOKS_COSTLY =
  'create temp table t(a int); explain (analyze) select count(*) from t a, t b, t c where a.a < b.a and b.a < c.a;';

let s: PromoStory;
beforeAll(() => {
  s = PromoStory.empty();
});
afterAll(() => s?.stop());

describe('a scratch database never compiles a query', () => {
  it('starts with compiling off, as production does', () => {
    expect(s.play('show jit')).toBe('off');
  });

  it('does not compile a statement the planner takes for a costly one', () => {
    const plan = s.play(LOOKS_COSTLY);
    const cost = Number(/cost=[\d.]+\.\.([\d.]+)/.exec(plan)?.[1]);
    expect(cost).toBeGreaterThan(Number(s.play('show jit_above_cost')));
    expect(plan).not.toMatch(/^JIT:/m);
  });

  it('no test turns compiling back on', () => {
    const files = execFileSync(
      'git',
      ['grep', '-l', '-i', 'jit', '--', 'tests/*.ts', 'tests/*.mjs'],
      {
        cwd: ROOT,
        encoding: 'utf8',
      }
    )
      .split('\n')
      .filter(Boolean);
    const on = files.filter((f) =>
      /\bjit\s*(=|to)\s*'?(on|true|1)\b/i.test(readFileSync(join(ROOT, f), 'utf8'))
    );
    expect(on).toEqual([]);
  });
});
