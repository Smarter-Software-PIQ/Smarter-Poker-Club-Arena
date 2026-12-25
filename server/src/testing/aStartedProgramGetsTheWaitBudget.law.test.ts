// ---------------------------------------------------------------------------
// LAW: a server test that starts a program does not give it a few seconds.
//
// Registry: docs/laws.d/a-started-program-gets-the-wait-budget.md
//
// 2026-12-24. "Server Engine shard 4/8" failed on PR #14344 (run 51679845528),
// which changes no server code: kernelCliLifecycle.test.ts gave `node --import
// tsx` 5,000 ms, and starting it took 5,070 and 5,110 ms on a busy runner. The
// limit is there to stop a hang. WAIT_BUDGET_MS is that limit for the suite.
// ---------------------------------------------------------------------------
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TEST_TIMEOUT_MS, WAIT_BUDGET_MS } from './waitBudget.js';

const SRC = join(__dirname, '..');

/** Under this, the limit measures how busy the runner is. */
const SHORTEST_LIMIT_MS = 15_000;

function testFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) testFiles(p, out);
    else if (/\.test\.(ts|mjs)$/.test(name)) out.push(p);
  }
  return out;
}

/** The literal limit of every program a source starts and waits for, with its line. */
export function programLimits(source: string): { line: number; limitMs: number }[] {
  const out: { line: number; limitMs: number }[] = [];
  for (const call of source.matchAll(/\b(?:spawnSync|execFileSync|execSync)\(/g)) {
    let depth = 0;
    let end = call.index + call[0].length - 1;
    for (; end < source.length; end++) {
      if (source[end] === '(') depth++;
      else if (source[end] === ')' && --depth === 0) break;
    }
    const limit = /\btimeout:\s*([\d_]+)\b/.exec(source.slice(call.index, end));
    if (!limit) continue;
    out.push({
      line: source.slice(0, call.index).split('\n').length,
      limitMs: Number(limit[1].replace(/_/g, '')),
    });
  }
  return out;
}

describe('a server test that starts a program gives it time to start', () => {
  it('no program is given less than the shortest limit', () => {
    const short = testFiles(SRC)
      .filter((p) => !p.endsWith('aStartedProgramGetsTheWaitBudget.law.test.ts'))
      .flatMap((p) =>
        programLimits(readFileSync(p, 'utf8'))
          .filter((c) => c.limitMs < SHORTEST_LIMIT_MS)
          .map((c) => `server/src/${relative(SRC, p)}:${c.line} ${c.limitMs} ms`)
      );
    expect(short, 'Use WAIT_BUDGET_MS from server/src/testing/waitBudget.ts.').toEqual([]);
  }, 300_000);

  it('the shared budget is long enough, and still ends before the test does', () => {
    expect(WAIT_BUDGET_MS).toBeGreaterThanOrEqual(SHORTEST_LIMIT_MS);
    expect(WAIT_BUDGET_MS).toBeLessThan(TEST_TIMEOUT_MS);
  });

  it('reads the form that failed, and not a limit outside the call', () => {
    expect(
      programLimits("x();\nspawnSync(process.execPath, [f('a')], { timeout: 5_000 });")
    ).toEqual([{ line: 2, limitMs: 5000 }]);
    expect(programLimits("spawnSync('a', []); wait({ timeout: 5000 });")).toEqual([]);
    expect(programLimits("spawnSync('a', [], { timeout: WAIT_BUDGET_MS });")).toEqual([]);
  });
});
