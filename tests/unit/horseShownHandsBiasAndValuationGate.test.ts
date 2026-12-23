/** The shown-hands bias tool reads Horse-only hands, and the valuation gate refuses a fold priced on shown hands without it. */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const OPS = join(__dirname, '..', '..', 'scripts', 'ops');
let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'vgate-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

const MODEL = 'def p(): return 1\n';
const BARS = 'bars\n';
const row = (n: number, bias: number, se: number) => ({ n, bettors: 50, bias, se });
const REPORT = JSON.stringify({
  schema: 'horse-shown-hands-bias/v1',
  cells: {
    'cash|t|bet_big|top15|fold': row(150, 0.2, 0.03),
    'tournament|r|bet_big|all|fold': row(41, 0.1, 0.07),
  },
});
function gate(foldToCall: unknown) {
  writeFileSync(join(dir, 'model.py'), MODEL);
  writeFileSync(join(dir, 'bars.md'), BARS);
  writeFileSync(join(dir, 'bias.json'), REPORT);
  const c = (dimension: string) => ({ dimension, class: 'a', n: 500, diff: 0, se: 0.01 });
  writeFileSync(
    join(dir, 'check.json'),
    JSON.stringify({
      model: 't',
      files: { 'model.py': sha(MODEL) },
      requiredDimensions: ['size', 'role'],
      minN: 300,
      tolerance: { abs: 0.02, se: 2 },
      knownLimits: [],
      barsSha256: sha(BARS),
      checks: [c('size'), c('role')],
      ...(foldToCall === undefined ? {} : { foldToCall }),
    })
  );
  const r = spawnSync(
    'python3',
    [join(OPS, 'horse-valuation-gate.py'), join(dir, 'check.json'), join(dir, 'bars.md')],
    { encoding: 'utf8' }
  );
  return { rc: r.status, out: r.stdout + r.stderr };
}
const shown = (cell: string, applied?: number, digest = sha(REPORT)) => ({
  valued: true,
  opponentCards: 'shown',
  shownBias: { report: 'bias.json', sha256: digest, cells: [{ cell, applied }] },
});

describe('the valuation gate and a fold valued as a call', () => {
  it('passes when no fold is valued as a call, or on actual cards or public answers', () => {
    expect(gate({ valued: false }).rc).toBe(0);
    expect(gate({ valued: true, opponentCards: 'actual' }).rc).toBe(0);
    expect(gate({ valued: true, opponentCards: 'public' }).rc).toBe(0);
  });
  it('refuses a check that does not say, or that prices on shown hands with no bias report', () => {
    expect(gate(undefined).out).toMatch(/FAIL[\s\S]*foldToCall not declared/);
    expect(gate({ valued: true }).rc).toBe(2);
    expect(gate({ valued: true, opponentCards: 'shown' }).out).toMatch(
      /no shown-hands bias report/
    );
  });
  it('refuses an uncorrected, a thin, an unknown and a changed cell; passes the corrected one', () => {
    expect(gate(shown('cash|t|bet_big|top15', 0)).out).toMatch(/overstates calling by \+0\.200/);
    expect(gate(shown('cash|t|bet_big|top15')).out).toMatch(/no applied correction/);
    expect(gate(shown('tournament|r|bet_big|all', 0.1)).out).toMatch(/not measured well enough/);
    expect(gate(shown('cash|f|raise_big|all', 0)).out).toMatch(/not measured well enough/);
    expect(gate(shown('cash|t|bet_big|top15', 0.2, 'x')).out).toMatch(/changed after the check/);
    expect(gate(shown('cash|t|bet_big|top15', 0.2)).rc).toBe(0);
  });
});

describe('the shown-hands bias tool', () => {
  const walk = (patch: string) =>
    JSON.parse(
      execFileSync(
        'python3',
        [
          '-c',
          `
import importlib.util, json, sys
s = importlib.util.spec_from_file_location('b', sys.argv[1]); b = importlib.util.module_from_spec(s); s.loader.exec_module(b)
h = dict(id='h', hh=False, bb=2, board=['2c', '7d', '9h', 'Jc', 'Kd'], shown=['a'],
  pl=[[1, 'a', True], [2, 'b', True]], own={'a': 'AsAd', 'b': 'KsKc'},
  n0=dict(ded=None, seats=[[1, 100, 0, 0, 0, 0, 0], [2, 100, 0, 0, 0, 0, 0]]),
  act=[[1, 'raise', 6, 'p'], [2, 'call', 6, 'p'], [1, 'bet', 3, 'f'], [2, 'raise', 24, 'f'], [1, 'call', 21, 'f'],
       [1, 'check', 0, 't'], [2, 'check', 0, 't'], [1, 'bet', 60, 'r'], [2, 'fold', 0, 'r']])
${patch}
print(json.dumps([[k, d['st'], d['t'], d['act'], d['shown'], d.get('C'), d.get('F')] for k, d in b.decisions(h, {})]))`,
          join(OPS, 'horse-shown-hands-bias.py'),
        ],
        { encoding: 'utf8' }
      )
    );
  it('walks bets, raises and the answers to them on every street, by size', () => {
    expect(walk('')).toEqual([
      ['B', 'f', 'bet_small', 'raise', true, null, null],
      ['B', 'f', 'raise_big', 'raise', false, null, null],
      ['R', 'f', 'bet_small', 'raise', false, 1.5, 9],
      ['R', 'f', 'raise_big', 'call', true, 10.5, 30],
      ['B', 'r', 'bet_big', 'raise', true, null, null],
      ['R', 'r', 'bet_big', 'fold', false, 30, 90],
    ]);
  });
  it('drops a hand with a person in it, by the flag or by any seat', () => {
    expect(walk("h['hh'] = True")).toEqual([]);
    expect(walk("h['hh'] = None")).toEqual([]);
    expect(walk("h['pl'][0][2] = False")).toEqual([]);
  });
  it('its SELECT takes Horse cards from Horse-only hands, for a plain mode and day only', () => {
    const sql = (...a: string[]) =>
      spawnSync('python3', [join(OPS, 'horse-shown-hands-bias.py'), '--print-sql', ...a], {
        encoding: 'utf8',
      });
    const out = sql('tournament', '2026-12-20').stdout;
    expect(out).toContain('h.has_human is false');
    expect(out).toContain('hp.is_horse is true');
    expect(out).not.toContain('went_to_showdown');
    expect(sql('cash', "2026-12-20'; --").status).not.toBe(0);
  });
});
