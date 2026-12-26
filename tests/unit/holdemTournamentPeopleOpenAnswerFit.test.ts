/**
 * People's answers to a first-in raise in a Hold'em tournament (scripts/ops/holdem-tournament-people-open-answer-fit.mjs),
 * and the clock's fold in the hand parser under it (scripts/ops/horse-hand-audit-holdem-lib.mjs). Lane worker pooled42,
 * 2026-12-25; docs/horse-root-causes.d/a-seat-the-clock-folded-stayed-in-the-hand.md. Synthetic hands.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  GATES,
  cellOf,
  fit,
  openAnswersOf,
  personCap,
} from '../../scripts/ops/holdem-tournament-people-open-answer-fit.mjs';
import { parseHand } from '../../scripts/ops/horse-hand-audit-holdem-lib.mjs';
import { REPO_ROOT } from '../../scripts/ops/horse-measured-table-fits.mjs';

type Act = [seat: number, action: string, origin: string, stage?: string];
const H = 'horse_policy';
let serial = 0;
/** Four dealt at 1,000 (seat 4 has 5,000), blinds 10 / 20, button seat 1: seat 4 acts first. */
function hand(acts: Act[], people: number[], over: Record<string, unknown> = {}) {
  const stack: Record<number, number> = { 1: 1000, 2: 1000, 3: 1000, 4: 5000 };
  const bet: Record<number, number> = { 1: 0, 2: 10, 3: 20, 4: 0 };
  let level = 20;
  let pot = 30;
  let street = 'preflop';
  const rows: unknown[] = [
    ['2', 'preflop', 'sb', 10, 'forced', null, null, null, null, null],
    ['3', 'preflop', 'bb', 20, 'forced', null, null, null, null, null],
  ];
  for (const [seat, action, origin, stage = 'preflop'] of acts) {
    if (stage !== street) {
      street = stage;
      level = 0;
      for (const s of [1, 2, 3, 4]) {
        stack[s]! -= bet[s]!;
        bet[s] = 0;
      }
    }
    const snap = [1, 2, 3, 4].map((s) => [s, stack[s]! - bet[s]!, bet[s], bet[s], 0, 0, 0]);
    const to = action === 'raise' ? 50 : action === 'call' ? level : bet[seat]!;
    const amount = action === 'raise' ? to : to - bet[seat]!;
    const toCall = level - bet[seat]!;
    rows.push([String(seat), stage, action, amount, origin, pot, toCall, level, snap, 'false']);
    pot += to - bet[seat]!;
    bet[seat] = to;
    level = Math.max(level, to);
  }
  return {
    id: `00000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`,
    bb: 20,
    sb: 10,
    btn: 1,
    ts: '2026-12-01T12:00:00+00:00',
    tt: 'MTT',
    tid: 'event-1',
    taof: false,
    pl: [1, 2, 3, 4].map((s): [number, string, string, number, boolean] => [
      s,
      `${people.includes(s) ? 'person' : 'horse'}-${s}`,
      'x',
      s === 4 ? 5000 : 1000,
      !people.includes(s),
    ]),
    acts: rows,
    ...over,
  };
}

describe("the clock's fold is played, and is nobody's decision", () => {
  it('a seat the clock folded is out of the hand for everybody after it', () => {
    const acts = (origin: string): Act[] => [
      [4, 'fold', origin],
      [1, 'raise', H],
      [2, 'fold', H],
      [3, 'call', 'player'],
    ];
    const clock = parseHand(hand(acts('forced'), [3, 4]))!.decisions;
    const own = parseHand(hand(acts('player'), [3, 4]))!.decisions;
    expect(own.map((d) => d.seat)).toEqual([4, 1, 2, 3]);
    expect(clock.map((d) => d.seat)).toEqual([1, 2, 3]);
    // the big blind plays the raiser alone either way (the parser before: two opponents, one of them away with 5,000)
    for (const d of [clock[2]!, own[3]!]) {
      expect(d.hu).toBe(true);
      expect(d.nLive).toBe(2);
      expect(d.opp.map((o: { seat: number }) => o.seat)).toEqual([1]);
    }
  });

  it('a check the clock made is a check: the next player is checked to', () => {
    const node = (origin: string) =>
      parseHand(
        hand(
          [
            [4, 'fold', H],
            [1, 'raise', H],
            [2, 'fold', H],
            [3, 'call', 'player'],
            [3, 'check', origin, 'flop'],
            [1, 'check', H, 'flop'],
          ],
          [3]
        )
      )!.decisions.at(-1)!.node;
    expect(node('forced')).toBe('checkedTo');
    expect(node('player')).toBe('checkedTo');
  });
});

describe("people's answers to an open", () => {
  it('reads each answer until somebody else puts chips in, and no answer of the clock', () => {
    const of = (acts: Act[], over = {}) =>
      openAnswersOf(parseHand(hand([[4, 'raise', H], ...acts], [1, 2, 3], over))!).map((x) => [
        x.uid,
        x.a,
        x.keys[3],
      ]);
    expect(
      of([
        [1, 'fold', 'player'],
        [2, 'call', 'pre_action'],
        [3, 'fold', 'player'],
      ])
    ).toEqual([
      ['person-1', 'fold', 'field|2|big'],
      ['person-2', 'call', 'sb|2|big'],
    ]);
    expect(
      of([
        [1, 'fold', 'forced'],
        [2, 'fold', 'player'],
        [3, 'fold', 'forced'],
      ])
    ).toEqual([['person-2', 'fold', 'sb|2|big']]);
    expect(of([[1, 'fold', 'player']], { taof: true })).toEqual([]);
    expect(of([[1, 'fold', 'player']], { stage: { satellite: true } })).toEqual([]);
  });

  it('no person carries a cell, and too few people make none', () => {
    const rows = (uid: string, n: number, a: string) =>
      Array.from({ length: n }, () => ({ uid, a, horse: false, keys: ['all'] }));
    const many = Array.from({ length: 9 }, (_, i) => rows(`p${i}`, 10, 'fold')).flat();
    const c = cellOf([...many, ...rows('whale', 900, 'call')]);
    expect(c.topWeight).toBeCloseTo(GATES.personShareMax, 6);
    expect(c.p!.call).toBeCloseTo(0.2, 6);
    expect(personCap([5, 5, 5, 5])).toBeNull();
    expect(personCap([5, 5, 5, 5, 5])).toBe(5);
    expect(cellOf(rows('a', 500, 'fold')).p).toBeNull();
  });

  it("a Horse's answer is in no cell, and a thin top cell makes no table", () => {
    const round = (origin: string): Act[] => [
      [4, 'raise', H],
      [1, 'fold', origin],
      [2, 'fold', origin],
      [3, 'call', origin],
    ];
    const people = Array.from({ length: 160 }, (_, i) => {
      const h = hand(round('player'), [1, 2, 3]);
      for (const k of [0, 1, 2]) h.pl[k]![1] = `person-${k}-${i % 16}`;
      return h;
    });
    const horses = Array.from({ length: 400 }, () => {
      const h = hand(round(H), []);
      h.acts[5] = [...(h.acts[5] as unknown[])];
      (h.acts[5] as unknown[])[2] = 'fold';
      return h;
    });
    const a = fit(people, 'x');
    const b = fit([...people, ...horses], 'x');
    expect(b.cells).toEqual(a.cells);
    expect(b.source.peopleAnswers).toBe(480);
    expect(() => fit(people.slice(0, 10), 'x')).toThrow('no table');
  });

  it("the stored table is the fit's own: gates kept, a thin cell reads its people parent", () => {
    const t = JSON.parse(
      readFileSync(
        join(REPO_ROOT, 'server/src/engine/HorseHoldemTournamentPeopleOpenAnswers.json'),
        'utf8'
      )
    );
    expect(t.gates).toEqual({ ...GATES });
    expect(t.source.to < '2026-12-22T06:00:00').toBe(true);
    for (const [k, c] of Object.entries(t.cells) as [string, Record<string, any>][]) {
      expect(c.value.fold + c.value.call + c.value.raise, k).toBeCloseTo(1, 3);
      const own = c.n >= GATES.minN && c.players >= GATES.minPeople && c.se <= GATES.seMax;
      expect(c.own, k).toBe(own);
      expect(c.topWeight, k).toBeLessThanOrEqual(GATES.personShareMax + 1e-4);
      if (!own) expect(c.value, k).toEqual(t.cells[k.slice(0, k.lastIndexOf('|'))].value);
    }
    expect(t.cells.bb.value.fold).toBeLessThan(0.5);
    expect(t.pools.map((x: { pooled: boolean }) => x.pooled)).toEqual([false, false, false]);
  });

  it('the command refuses an argument it does not know', () => {
    const f = join(REPO_ROOT, 'scripts/ops/holdem-tournament-people-open-answer-fit.mjs');
    const run = (...a: string[]) => spawnSync(process.execPath, [f, ...a]).status;
    expect(run('fit', '--in', 'x', '--out', 'y', '--version', 'z', '--horses', 'in')).toBe(64);
    expect(run('fit')).toBe(64);
  });
});
