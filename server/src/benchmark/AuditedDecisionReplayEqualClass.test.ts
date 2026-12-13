/**
 * The equal class of the audited decision replay scorer (2026-12-11, proposal; opt-in, off by default).
 * Synthetic, anonymized placed nodes (hand ids 9106xx) in the real `--placed` format with HVH-TRN2-style prices
 * (tol in bb; one-street and two-street EVs of fold / call; a raise grid whose last point is the all-in).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  equalClassLine,
  parsePlacedPrices,
  parseReplayJsonl,
  placedDecisions,
  placedEqualWithinTol,
  replayBarLine,
  replayBarRows,
  scoreReplay,
  type PlacedPrices,
} from './AuditedDecisionReplay.js';

const SERVER_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const pr = (
  tol: number,
  one: Record<string, number>,
  raise?: [number, number][],
  two?: Record<string, number>
) => ({
  tol,
  oneStreet: one,
  twoStreet: two ?? one,
  ...(raise ? { raise: raise.map(([a, v]) => [a, v, v]) } : {}),
});
const node = (
  hand: string,
  cls: 'ok' | 'bad',
  action: string,
  prices?: unknown,
  extra: Record<string, unknown> = {}
) =>
  JSON.stringify({
    hand,
    seat: 3,
    street: 'preflop',
    k: 0,
    recorded: { action, amount: action === 'call' ? 1 : 0 },
    verdict: cls === 'bad' ? 'MISTAKE' : 'CORRECT',
    cls,
    ...(prices ? { prices } : {}),
    ...extra,
  });
const NODES = [
  // CORRECT call; the arm's all-in is the best priced action (1.2 vs call 1.0, tol 0.5): equal
  node('910601', 'ok', 'call', pr(0.5, { fold: 0, call: 1.0 }, [[25, 1.2]])),
  // CORRECT call; the arm's fold is 2.0 below the best (call): newly wrong under either reading
  node('910602', 'ok', 'call', pr(0.5, { fold: 0, call: 2.0 }, [[25, 0.5]])),
  // CORRECT fold (the call is priced within tol above it); the arm's call is the best: equal
  node('910603', 'ok', 'fold', pr(0.5, { fold: 0, call: 0.4 }, [[25, -3]])),
  // CORRECT call, no prices: newly wrong under either reading
  node('910604', 'ok', 'call'),
  // MISTAKE fold, better call; the arm calls: fixed under either reading
  node('910605', 'bad', 'fold', pr(0.5, { fold: 0, call: 3 }), { better: ['call'] }),
  // CORRECT call; the arm raises to 9 bb, outside the grid [12, 25]: unpriced, newly wrong under either reading
  node(
    '910606',
    'ok',
    'call',
    pr(0.5, { fold: 0, call: 1.0 }, [
      [12, 1.1],
      [25, 1.2],
    ])
  ),
  // CORRECT call; the arm's all-in is within tol of the best one-street but not two-street: newly wrong (every model)
  node(
    '910607',
    'ok',
    'call',
    pr(0.5, { fold: 0, call: 1.0 }, [[25, 1.2]], { fold: 0, call: 2.0 })
  ),
  // CORRECT call; the audit prices the all-in as the call (equivalent): ok to ok under either reading
  node('910608', 'ok', 'call', pr(0.5, { fold: 0, call: 1.0 }, [[25, 1.0]]), {
    equivalent: ['all_in'],
  }),
].join('\n');
const row = (hand: string, off: [string, number], on: [string, number]) =>
  JSON.stringify({
    hand,
    seat: 3,
    street: 'preflop',
    k: 0,
    arms: { off: { action: off[0], amount: off[1] }, on: { action: on[0], amount: on[1] } },
  });
const REPLAY = [
  row('910601', ['call', 1], ['all_in', 25]),
  row('910602', ['call', 1], ['fold', 0]),
  row('910603', ['fold', 0], ['call', 1]),
  row('910604', ['call', 1], ['fold', 0]),
  row('910605', ['fold', 0], ['call', 1]),
  row('910606', ['call', 1], ['raise', 9]),
  row('910607', ['call', 1], ['all_in', 25]),
  row('910608', ['call', 1], ['all_in', 25]),
].join('\n');
const placed = placedDecisions(NODES);
const replay = parseReplayJsonl(REPLAY);
const audits = [{ source: 'placed' as const, decisions: placed.decisions }];
const armOf = (r: ReturnType<typeof scoreReplay>) => r.sources[0].arms.find((a) => a.arm === 'on')!;

describe('audited decision replay: the equal class (opt-in, 2026-12-11 proposal)', () => {
  it('off (the default) is the committed scorer: no equal field anywhere, the same report with {} and with false', () => {
    const dflt = scoreReplay(audits, replay);
    expect(JSON.stringify(scoreReplay(audits, replay, 'off', {}))).toBe(JSON.stringify(dflt));
    expect(JSON.stringify(scoreReplay(audits, replay, 'off', { equalWithinTol: false }))).toBe(
      JSON.stringify(dflt)
    );
    expect(JSON.stringify(dflt)).not.toMatch(/"equal/);
    const a = armOf(dflt);
    // verdict-only: 6 changes away from CORRECT actions = newly wrong, 1 fixed, 1 ok to ok (equivalent kind)
    expect([a.changed, a.fixed, a.newlyWrong, a.okToOk, a.stillWrong]).toEqual([8, 1, 6, 1, 0]);
    expect(a.newlyWrongNodes.map((k) => k.slice(0, 6))).toEqual([
      '910601',
      '910602',
      '910603',
      '910604',
      '910606',
      '910607',
    ]);
  });

  it('on: only changes away from CORRECT to an action priced within tol of the best priced action move to equal', () => {
    const dflt = armOf(scoreReplay(audits, replay));
    const rep = scoreReplay(audits, replay, 'off', { equalWithinTol: true });
    expect(rep.equalClass).toBe('within-tol');
    const a = armOf(rep);
    expect([a.changed, a.fixed, a.newlyWrong, a.equal, a.okToOk]).toEqual([8, 1, 4, 2, 1]);
    expect(a.equalNodes!.map((k) => k.slice(0, 6))).toEqual(['910601', '910603']);
    expect(a.newlyWrongNodes.map((k) => k.slice(0, 6))).toEqual([
      '910602',
      '910604',
      '910606',
      '910607',
    ]);
    // nothing else moves: every other count and the fixed nodes are the default's
    const strip = (x: Record<string, unknown>) => {
      const {
        newlyWrong: _n,
        equal: _e,
        newlyWrongNodes: _nn,
        equalNodes: _en,
        perReceipt: _p,
        ...rest
      } = x;
      return rest;
    };
    expect(strip(a as unknown as Record<string, unknown>)).toEqual(
      strip(dflt as unknown as Record<string, unknown>)
    );
    expect(a.newlyWrong + a.equal!).toBe(dflt.newlyWrong);
    expect(a.priced).toEqual(dflt.priced);
  });

  it('a pack without prices scores exactly as today with the option on (equal 0)', () => {
    const bare = [
      { source: 'placed' as const, decisions: placed.decisions.map(({ prices: _p, ...d }) => d) },
    ];
    const off = armOf(scoreReplay(bare, replay));
    const on = armOf(scoreReplay(bare, replay, 'off', { equalWithinTol: true }));
    expect(on.equal).toBe(0);
    expect(on.equalNodes).toEqual([]);
    const { equal: _e, equalNodes: _en, perReceipt: pOn, ...restOn } = on;
    const { perReceipt: pOff, ...restOff } = off;
    expect(restOn).toEqual(restOff);
    expect(Object.keys(pOn)).toEqual(Object.keys(pOff));
  });

  it('placedEqualWithinTol: best over fold/check/call and every grid point, every model, null when unpriced', () => {
    const p = parsePlacedPrices(
      pr(0.5, { fold: 0, call: 1.0 }, [
        [12, 1.1],
        [25, 1.6],
      ])
    ) as PlacedPrices;
    expect(placedEqualWithinTol(p, 'all_in', 25)).toBe(true);
    expect(placedEqualWithinTol(p, 'call', null)).toBe(false); // 1.0 < 1.6 - 0.5
    expect(placedEqualWithinTol(p, 'raise', 12)).toBe(true); // 1.1 = 1.6 - 0.5 (the boundary is CORRECT)
    expect(placedEqualWithinTol(p, 'raise', 9)).toBeNull();
    expect(placedEqualWithinTol(p, 'check', null)).toBeNull();
    const two = parsePlacedPrices(
      pr(0.5, { fold: 0, call: 1.0 }, [[25, 1.2]], { fold: 0, call: 2.0 })
    ) as PlacedPrices;
    expect(placedEqualWithinTol(two, 'all_in', 25)).toBe(false);
  });

  it('a report scored with the equal class never yields an authority line or Replay row; the default still does', () => {
    const on = scoreReplay(audits, replay, 'off', { equalWithinTol: true });
    // 2026-12-13: the refusal of #13169 stays for the two-count line and row; the three-count row has its own
    // explicit path (EqualClassReplayRow.test.ts).
    expect(() => replayBarRows(on, 'on', { set: 'SYN', scorer: 'abcdef1' })).toThrow(
      /writes no two-count authority line or row/
    );
    expect(() => replayBarLine(on, 'on')).toThrow(/writes no two-count authority line or row/);
    expect(equalClassLine(on, 'on')).toContain('fixed 1; newlyWrong 4; equal 2; changed 8');
    const off = scoreReplay(audits, replay);
    expect(replayBarRows(off, 'on', { set: 'SYN', scorer: 'abcdef1' })[0]).toContain(
      'fixed 1; newlyWrong 6; changed 8;'
    );
    expect(() => equalClassLine(off, 'on')).toThrow(/not scored with the equal class/);
  });

  it('the CLI: --equal-within-tol prints the equal reading and refuses --row; without it the output has no equal line', () => {
    const dir = mkdtempSync(join(tmpdir(), 'audited-replay-equal-'));
    try {
      writeFileSync(join(dir, 'nodes.jsonl'), NODES + '\n');
      writeFileSync(join(dir, 'replay.jsonl'), REPLAY + '\n');
      const run = (extra: string[]) =>
        spawnSync(
          process.execPath,
          [
            '--import',
            'tsx',
            'scripts/audited-decision-replay.ts',
            '--placed',
            join(dir, 'nodes.jsonl'),
            '--replay',
            join(dir, 'replay.jsonl'),
            ...extra,
          ],
          { cwd: SERVER_DIR, encoding: 'utf8', timeout: 240_000 }
        );
      const plain = run([]);
      expect(plain.stdout).toContain('fixed 1 newly wrong 6');
      expect(plain.stdout).not.toContain('equal class');
      expect(plain.stdout).not.toContain('Equal-class reading');
      const eq = run(['--equal-within-tol', '--equal-line', 'on']);
      expect(eq.stdout).toContain('fixed 1 newly wrong 4');
      expect(eq.stdout).toContain('equal class (proposal): equal 2');
      expect(eq.stdout).toContain('fixed 1; newlyWrong 4; equal 2; changed 8');
      const refused = run([
        '--equal-within-tol',
        '--row',
        'on',
        '--set',
        'SYN',
        '--scorer-commit',
        'abcdef1',
      ]);
      expect(refused.status).toBe(2);
      expect(refused.stderr).toContain(
        'REFUSED: --equal-within-tol leaves the equal moves out of newlyWrong'
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 240_000);
});
