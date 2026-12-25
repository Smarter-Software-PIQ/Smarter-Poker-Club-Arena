/**
 * LAW: A TEST THAT READS `node --test`'S COUNT NAMES THE REPORTER IT READS (2026-12-18).
 *
 * `node --test` picks its reporter by Node version: Node 22 (hosted CI) writes
 * TAP to a pipe ("# pass 8"), Node 24 (the Ops Mac) writes the spec reporter
 * ("ℹ pass 8") everywhere. Two vitest files asserted on "# pass N" without
 * naming a reporter, so they passed in CI and failed on every local run with
 * all their tests green:
 *   tests/certifiedCheckpointContract.test.ts ("# pass 8")
 *   tests/a-rehearsal-witness-whose-seat-left-is-not-a-failed-build.law.test.ts ("# pass 3")
 * tests/unit/mainFreezeStatus.test.ts already passed --test-reporter=tap.
 *
 * Any test file that starts `--test` and reads a TAP count must pass
 * --test-reporter=tap, so the text it reads is the same on every Node.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const SKIP = new Set(['fixtures', '_archive', 'node_modules']);

function testFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) testFiles(path, out);
    else if (/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

/** Reads node:test TAP output: a literal "# pass" / "# tests" in an assertion. */
const READS_TAP_COUNT = /#\s(?:pass|tests|fail)\b|\/#\s?\(?\??(?:pass|tests)/;
const STARTS_NODE_TEST = /['"]--test['"]/;

function readsUnnamedTap(source: string): boolean {
  return (
    STARTS_NODE_TEST.test(source) &&
    READS_TAP_COUNT.test(source) &&
    !/--test-reporter[= ]/.test(source)
  );
}

describe('a node --test count is read from a named reporter', () => {
  it('the scan recognises the shape that broke and the shape that holds', () => {
    expect(
      readsUnnamedTap(
        `spawnSync(process.execPath, ['--test', 'a.mjs']); expect(r.stdout).toContain('# pass 8');`
      )
    ).toBe(true);
    expect(
      readsUnnamedTap(
        `spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'a.mjs']); expect(r.stdout).toMatch(/# pass 3\\b/);`
      )
    ).toBe(false);
    expect(
      readsUnnamedTap(`spawnSync(process.execPath, ['--test', 'a.mjs']); expect(r.status).toBe(0);`)
    ).toBe(false);
  });

  it('no test file reads a TAP count without --test-reporter=tap', () => {
    const offenders = testFiles(join(ROOT, 'tests'))
      .filter((f) => !f.endsWith('a-node-test-count-is-read-from-a-named-reporter.law.test.ts'))
      .filter((f) => readsUnnamedTap(readFileSync(f, 'utf8')))
      .map((f) => relative(ROOT, f));
    expect(offenders).toEqual([]);
  });

  it('the reporter flag really yields the TAP count on this Node', () => {
    const r = spawnSync(
      process.execPath,
      [
        '--test',
        '--test-reporter=tap',
        join(ROOT, 'tests/operations/eed-checkpoint-helper-budget.test.mjs'),
      ],
      { encoding: 'utf8', timeout: 60_000 }
    );
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^# pass \d+$/m);
  }, 65_000);
});
