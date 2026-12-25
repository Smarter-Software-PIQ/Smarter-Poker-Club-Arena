/**
 * LAW: A WORKFLOW STEP A TEST RUNS GETS THE GNU `date` ITS RUNNER HAS (2026-12-18).
 *
 * The applier's queue loop computes a run's age with `date -d "$created" +%s`.
 * On the Ops Mac's BSD date that expands to nothing, the age test takes the
 * other branch, and tests/a-finished-install-is-not-ahead.law.test.ts failed
 * on every local run while CI (Ubuntu) passed. tests/helpers/gnuDate.ts links
 * gdate as `date` in the test's stub directory.
 *
 * This proves the helper gives GNU semantics on this machine, and scans every
 * test that slices a workflow's bash between two indexOf anchors: when the
 * slice it runs contains GNU `date -d`, the test must call provideGnuDate.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { provideGnuDate } from './helpers/gnuDate';

const ROOT = resolve(__dirname, '..');
const GNU_DATE = /\bdate\s+(?:-u\s+)?-d\b/;

function testFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'fixtures' || name === '_archive') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) testFiles(path, out);
    else if (/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

const workflows = readdirSync(join(ROOT, '.github/workflows'))
  .filter((f) => /\.ya?ml$/.test(f))
  .map((f) => ({ name: f, text: readFileSync(join(ROOT, '.github/workflows', f), 'utf8') }))
  .filter((w) => GNU_DATE.test(w.text));

/**
 * Does this test run a slice of a workflow that holds GNU `date -d`? A slice is
 * two indexOf anchors on adjacent lines followed closely by a `.slice(`, the
 * shape every step-extracting test here uses.
 */
function runsGnuDateSlice(source: string): boolean {
  if (!/spawnSync\(\s*['"]bash['"]/.test(source)) return false;
  const lines = source.split('\n');
  const anchors: { text: string; line: number }[] = [];
  lines.forEach((l, line) => {
    for (const m of l.matchAll(/indexOf\(\s*'((?:[^'\\]|\\.)+)'/g))
      anchors.push({ text: m[1].replace(/\\(.)/g, '$1'), line });
  });
  for (const w of workflows) {
    if (!source.includes(w.name)) continue;
    for (let i = 0; i + 1 < anchors.length; i++) {
      const [a, b] = [anchors[i], anchors[i + 1]];
      if (b.line - a.line > 3) continue;
      if (!/\.slice\(/.test(lines.slice(b.line, b.line + 6).join('\n'))) continue;
      const from = w.text.indexOf(a.text);
      const to = from < 0 ? -1 : w.text.indexOf(b.text, from);
      if (from >= 0 && to > from && GNU_DATE.test(w.text.slice(from, to))) return true;
    }
  }
  return false;
}

describe('a workflow step under test gets GNU date', () => {
  it('provideGnuDate makes `date -d` parse an ISO time on this machine', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gnu-date-law-'));
    try {
      provideGnuDate(dir);
      const r = spawnSync('bash', ['-c', 'date -u -d "1970-01-01T00:01:00Z" +%s'], {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
      });
      expect(r.stdout.trim(), r.stderr).toBe('60');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the scan finds the queue loop the applier test runs', () => {
    const source = readFileSync(
      join(ROOT, 'tests/a-finished-install-is-not-ahead.law.test.ts'),
      'utf8'
    );
    expect(runsGnuDateSlice(source)).toBe(true);
  });

  it('every test that runs a GNU-date workflow slice provides GNU date', () => {
    const offenders = testFiles(join(ROOT, 'tests'))
      .map((f) => ({ f, s: readFileSync(f, 'utf8') }))
      .filter(({ s }) => runsGnuDateSlice(s) && !/provideGnuDate\(|\bgdate\b/.test(s))
      .map(({ f }) => relative(ROOT, f));
    expect(offenders).toEqual([]);
  });
});
