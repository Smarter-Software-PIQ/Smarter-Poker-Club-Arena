/**
 * A MET SMALLER THAN WHAT ITS INSTRUMENT CAN HIDE IS NOT SHOWN (scripts/ops/horse-hidable-bias.py, 2026-12-25). The cases
 * were written and hashed before the check: each reads both ways (shown, not shown), and a window nobody graded is refused.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const TOOL = join(__dirname, '..', '..', 'scripts', 'ops', 'horse-hidable-bias.py');
let root: string;
let k = 0;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'hidable-'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** n numbers with this mean and this standard error of the mean, every one its own cluster */
const xs = (n: number, mean: number, se: number) =>
  Array.from({ length: n }, (_, i) => mean + (i % 2 ? 1 : -1) * se * Math.sqrt(n - 1));
type Opt = Partial<{
  n: number;
  se: number;
  game: string;
  cls: string;
  change: string;
  est: string[];
}>;
const dec = (mean: number, o: Opt = {}) =>
  xs(o.n ?? 40, mean, o.se ?? 0.5).map((value, i) => ({
    hand: `h${i}`,
    who: `p${i}`,
    game: o.game ?? 'plo4',
    street: 'preflop',
    change: o.change ?? 'call>raise',
    cls: o.cls ?? 'strong',
    value,
    estimated: o.est ?? ['raise'],
  }));
const ground = (mean: number, se: number, o: Opt & { line?: string } = {}) =>
  xs(o.n ?? 40, mean, se).map((err, i) => ({
    hand: `g${i}`,
    game: o.game ?? 'plo4',
    street: 'preflop',
    line: o.line ?? 'raise',
    cls: o.cls ?? 'strong',
    err,
  }));

function run(
  decisions: unknown[] | null,
  rows: unknown[] = [],
  {
    verdict = 'VERDICT: MET\n',
    mark = true,
    sha = '',
    groundFit = 'forward' as string | undefined,
  } = {}
) {
  const dir = join(root, String(k++));
  mkdirSync(join(dir, 'grade'), { recursive: true });
  if (mark) writeFileSync(join(dir, 'grade', 'STARTED'), 'now\n');
  if (verdict) writeFileSync(join(dir, 'grade', 'RESULT.txt'), verdict);
  const resultSha256 = sha || createHash('sha256').update(verdict).digest('hex');
  if (decisions)
    writeFileSync(
      join(dir, 'hidable-input.json'),
      JSON.stringify({
        schema: 'horse-hidable-input/v1',
        option: 'x',
        instrument: 't',
        groundFit,
        resultSha256,
        decisions,
        ground: rows,
      })
    );
  const out = join(dir, 'out.json');
  const r = spawnSync('python3', [TOOL, 'check', dir, '--json', out], { encoding: 'utf8' });
  let j = null;
  try {
    j = JSON.parse(readFileSync(out, 'utf8'));
  } catch {
    /* refused or no input: nothing written */
  }
  return { rc: r.status, out: r.stdout + r.stderr, j };
}

describe('the hidable-bias check of a finished grade', () => {
  it('1, 2, 3: an effect above the bias is shown; under a wide or a one-sided error it is not', () => {
    const a = run(dec(10), ground(0, 1));
    expect(a.rc).toBe(0);
    expect(a.j.overall.hidable).toBeCloseTo(2, 6);
    expect(a.out).toContain('HIDABLE BIAS: SHOWN');
    const b = run(dec(10), ground(0, 6));
    expect(b.rc).toBe(1);
    expect(b.j.overall.hidable).toBeCloseTo(12, 6);
    expect(b.out).toContain('watch-only at most');
    const c = run(dec(3), ground(4, 0.5));
    expect(c.rc).toBe(1);
    expect(c.j.overall.hidable).toBeCloseTo(5, 6);
  });
  it('4: nothing estimated, nothing to hide', () => {
    const r = run(dec(2, { est: [], change: 'call>fold' }));
    expect(r.rc).toBe(0);
    expect(r.j.overall.hidable).toBe(0);
  });
  it('5, 6: two estimated lines are read by the DIFFERENCE of their errors', () => {
    const d = dec(5, { est: ['raise', 'call'] });
    expect(run(d, [...ground(8, 0.5), ...ground(8, 0.5, { line: 'call' })]).rc).toBe(0);
    const r = run(d, [...ground(8, 0.5), ...ground(-8, 0.5, { line: 'call' })]);
    expect(r.rc).toBe(1);
    expect(r.j.overall.hidable).toBeGreaterThan(16);
  });
  it('7: a strong class does not vouch for the weak one', () => {
    const r = run(
      [...dec(6), ...dec(6, { cls: 'weak' })],
      [...ground(0, 0.5, { n: 200 }), ...ground(-14, 0.5, { cls: 'weak' })]
    );
    const cell = (c: string) => r.j.cells.find((x: { cls: string }) => x.cls === c);
    expect(cell('strong').shown).toBe(true);
    expect(cell('weak').shown).toBe(false);
    expect(r.j.state).toBe('SHOWN IN PART');
    expect(r.rc).toBe(1);
  });
  it('8, 9: under 30 rows, or known ground of another game only, is no known ground', () => {
    expect(run(dec(10), ground(0, 1, { n: 29 })).j.overall.hidable).toBeNull();
    expect(run(dec(10), ground(0, 1, { n: 30 })).rc).toBe(0);
    const r = run(dec(10, { game: 'plo6' }), ground(0, 1, { game: 'plo5', n: 400 }));
    expect(r.rc).toBe(1);
    expect(r.out).toContain('known ground n 0');
  });
  it('known ground whose halves corrected each other, or that names no fit, is not known ground', () => {
    for (const groundFit of ['crossfit', undefined]) {
      const dir = run(dec(10), ground(0, 0.1), { groundFit: groundFit ?? '' });
      expect(dir.rc).toBe(1);
      expect(dir.j.overall.hidable).toBeNull();
      expect(dir.out).toContain('KNOWN GROUND NOT USED');
    }
    expect(run(dec(10), ground(0, 0.1), { groundFit: 'none' }).rc).toBe(0);
    // nothing estimated needs no known ground at all
    expect(run(dec(2, { est: [] }), [], { groundFit: '' }).rc).toBe(0);
  });
  it('one person in most of the decisions, or a handful of them, shows nothing', () => {
    // 190 of 200 decisions are one person's: clustered by person alone the SE is close to 0
    const one = dec(5, { est: [], n: 200, se: 6 }).map((d, i) => ({
      ...d,
      who: i < 190 ? 'x' : d.who,
    }));
    const r = run(one);
    expect(r.rc).toBe(1);
    expect(r.j.overall.se).toBeCloseTo(6, 1);
    const few = run(dec(30, { est: [], n: 19 }));
    expect(few.rc).toBe(1);
    expect(few.out).toContain('19 decisions from 19 people, under 20 from 8');
    const three = dec(30, { est: [] }).map((d, i) => ({ ...d, who: `p${i % 3}` }));
    expect(run(three).rc).toBe(1);
  });
  it("takes the guard's own figure for a decision when the job gives it", () => {
    const withHides = (h: number) => dec(5).map((d) => ({ ...d, hides: h }));
    expect(run(withHides(3), []).rc).toBe(0);
    expect(run(withHides(7), []).rc).toBe(1);
  });
  it('10, 11: a loss, or an effect inside its own noise, is never shown', () => {
    const loss = run(dec(-10), ground(0, 0.1));
    expect(loss.rc).toBe(1);
    expect(loss.j.overall).toMatchObject({ shown: false, loss: true });
    expect(run(dec(-10), ground(0, 9)).j.overall).toMatchObject({ shown: false, loss: false });
    const r = run(dec(3, { se: 2 }), ground(0, 0.1));
    expect(r.rc).toBe(1);
    expect(r.out).toContain('within 2 SE of 0');
  });
  it('12: a window nobody has graded is refused before a value is read', () => {
    const d = dec(10);
    const g = ground(0, 1);
    for (const o of [
      { mark: false },
      { verdict: '' },
      { verdict: 'VERDICT: NOT YET (S2)\n' },
      { verdict: 'VERDICT: NOT JUDGEABLE (S1)\n' },
      { sha: 'f'.repeat(64) },
    ]) {
      const r = run(d, g, o);
      expect(r.rc).toBe(64);
      expect(r.out).toContain('REFUSED');
      expect(r.out).not.toContain('effect');
    }
  });
  it('13, 14: a MET with no known ground is not shown; a NOT MET is never turned into a pass', () => {
    const none = run(null);
    expect(none.rc).toBe(1);
    expect(none.out).toContain('no hidable-input.json');
    const r = run(dec(10), ground(0, 1), { verdict: 'VERDICT: NOT MET (S5)\n' });
    expect(r.rc).toBe(1);
    expect(r.j.state).toBe('SHOWN');
    expect(r.out).toContain('NOT MET and stays so');
  });
});

describe('a new grade job names the check', () => {
  it('lists a launcher whose job does not, and is quiet when it does', () => {
    const lane = mkdtempSync(join(root, 'lane-'));
    mkdirSync(join(lane, 'w', 'opt'), { recursive: true });
    writeFileSync(join(lane, 'w', 'opt', 'RUN-GRADE.sh'), '#!/bin/bash\n');
    const cites = () =>
      spawnSync('python3', [TOOL, 'cites', lane, '--since', '2020-01-01'], { encoding: 'utf8' });
    expect(cites().status).toBe(10);
    expect(cites().stdout).toContain('NOT CITED');
    writeFileSync(join(lane, 'w', 'opt', 'BARS.md'), 'a MET is read by horse-hidable-bias.py\n');
    expect(cites().status).toBe(0);
  });
});
