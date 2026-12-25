/**
 * The weekly read of Horses' all-in decisions near the money in prize value (shortcalls24, 2026-12-21;
 * scripts/ops/horse-tournament-prize-by-decision.mjs). It exists so a leak like the all-in call price (an option that was ON
 * and priced, yet lost prize value near the money for a month) is seen from live play without an audit.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  KINDS,
  clustered,
  decisionsOf,
  eventsSql,
  handsSql,
  prizeCurve,
  prizeReport,
  stageOf,
  verdictOf,
} from '../../scripts/ops/horse-tournament-prize-by-decision-lib.mjs';
import { parseArgs, readFrom, run } from '../../scripts/ops/horse-tournament-prize-by-decision.mjs';

/** exact Malmuth-Harville, by recursion */
function exact(stacks: number[], pay: number[], hero: number): number {
  const rec = (alive: number[], place: number): number => {
    const total = alive.reduce((a, i) => a + stacks[i], 0);
    return alive.reduce(
      (v, i) =>
        v +
        (stacks[i] / total) *
          (i === hero
            ? (pay[place] ?? 0)
            : rec(
                alive.filter((x) => x !== i),
                place + 1
              )),
      0
    );
  };
  return rec(
    stacks.map((_, i) => i),
    0
  );
}

/** Four left, three paid: an all in by `a` (1,000), the Horse `h` calls with 1,000, `b` holds 5,000 and `c` 3,000 elsewhere. */
const users = ['a', 'h', 'b', 'c'];
const event = {
  id: 'e',
  ent: [
    ['b', true, 1, 50, null],
    ['c', true, 2, 30, null],
    ['a', true, 3, 20, null],
    ['h', true, 4, 0, '2026-12-10T00:05:00Z'],
  ],
};
const hand = (over: Record<string, unknown> = {}) => ({
  id: 'x',
  t: '2026-12-10T00:04:00Z',
  bb: 100,
  pl: [
    [1, 'a', 2150],
    [2, 'h', 0],
    [3, 'b', 5000],
    [4, 'c', 2850],
  ],
  acts: [
    [3, 'sb', 50, true],
    [4, 'bb', 100, true],
    [1, 'all_in', 1000, false],
    [2, 'call', 1000, false],
    [3, 'fold', 0, false],
    [4, 'fold', 0, false],
  ],
  st: [
    4,
    3,
    40,
    [
      [1, 1000, 0, 0],
      [2, 1000, 0, 0],
      [3, 5000, 50, 50],
      [4, 2900, 100, 100],
    ],
    false,
    50,
    0,
    'none',
  ],
  facts: {
    a: [1000, 'preflop', 0.6],
    h: [1000, 'preflop', 0.4],
    b: [50, null, null],
    c: [100, null, null],
  },
  ...over,
});

describe('the prize value of decisions near the money', () => {
  it('values a stack as the exact recursion does', () => {
    for (const [stacks, pay] of [
      [
        [10, 40, 25, 60, 5],
        [50, 30, 20],
      ],
      [
        [100, 3, 3],
        [70, 30],
      ],
    ] as Array<[number[], number[]]>)
      stacks.forEach((s, i) => {
        const others = stacks.filter((_, k) => k !== i);
        const v = prizeCurve(
          others,
          pay,
          stacks.reduce((a, b) => a + b)
        )(s);
        expect(Math.abs(v - exact(stacks, pay, i))).toBeLessThan(0.02);
      });
    expect(prizeCurve([10, 20], [50, 30, 20], 30)(0)).toBe(20);
  });

  it('a cold call on the bubble is valued against folding by hand', () => {
    const rows = decisionsOf(event, [hand()]);
    const call = rows.find((r) => r.player === 'h')!;
    expect([call.kind, call.stage, call.depth]).toEqual([KINDS[2], 'bubble', '<=15 bb']);
    const pay = [5000, 3000, 2000];
    const v = (s: number[]) =>
      s[0] > 0
        ? exact(
            s.filter((x) => x > 0),
            pay,
            0
          )
        : 0;
    // pot 2,150: the blinds of b and c are dead
    const real = 0.4 * v([2150, 0, 4950 + 50, 2800 + 100]) + 0.6 * 0;
    // folding: a takes the blinds, less 14% of what an orbit (150) costs
    const at = (mine: number) => v([mine, 1150, 5000, 2900]);
    const fold = at(1000) - 0.14 * (at(1000) - at(850));
    expect(call.value).toBeGreaterThan(real - fold - 60);
    expect(call.value).toBeLessThan(real - fold + 60);
    expect(call.value).toBeLessThan(-200);
  });

  it('reads the all in itself too, and only near the money with entry closed', () => {
    expect(decisionsOf(event, [hand()]).map((r) => r.kind)).toEqual([KINDS[0], KINDS[2]]);
    const st = hand().st as unknown[];
    expect(decisionsOf(event, [hand({ st: [3, ...st.slice(1)] })])).toEqual([]); // paid already
    expect(decisionsOf(event, [hand({ st: [...st.slice(0, 4), true, ...st.slice(5)] })])).toEqual(
      []
    ); // entry open
    expect(stageOf(4, 3, 40)).toBe('bubble');
    expect(stageOf(103, 100, 700)).toBe('within 2%');
    expect(stageOf(130, 100, 700)).toBe('within 5%');
    expect(stageOf(200, 100, 700)).toBeNull();
    // a person's decisions are not in the read
    const person = {
      ...event,
      ent: event.ent.map((e) => (e[0] === 'h' ? ['h', false, ...e.slice(2)] : e)),
    };
    expect(decisionsOf(person, [hand()]).map((r) => r.player)).toEqual(['a']);
  });

  it('counts each player once in its error and names a leak, a watch and a thin cell', () => {
    const rows = (n: number, value: number, players: number) =>
      Array.from({ length: n }, (_, i) => ({
        player: `p${i % players}`,
        kind: KINDS[2],
        stage: 'bubble',
        depth: '<=15 bb',
        value: value + (i % 2 ? 1 : -1),
      }));
    expect(clustered(rows(100, -5, 100)).players).toBe(100);
    expect(clustered(rows(100, -5, 2)).se).toBeGreaterThan(clustered(rows(100, -5, 100)).se!);
    expect(verdictOf(clustered(rows(120, -5, 120)))).toBe('LEAK');
    expect(verdictOf(clustered(rows(60, -5, 60)))).toBe('WATCH');
    expect(verdictOf(clustered(rows(60, 5, 60)))).toBe('OK');
    expect(verdictOf(clustered(rows(10, -5, 10)))).toBe('TOO FEW');
    expect(prizeReport(rows(120, -5, 120)).act).toBe(true);
  });

  it('exits by the ops-report codes and never reads production from a saved bundle', () => {
    const dir = mkdtempSync(join(resolve(process.env.TMPDIR ?? '/tmp'), 'prize-'));
    const file = (b: unknown) => {
      const f = join(dir, `${Math.random()}.json`);
      writeFileSync(f, JSON.stringify(b));
      return f;
    };
    const out: string[] = [];
    const io = { stdout: (s: string) => void out.push(s), stderr: () => undefined };
    const b = { from: 'a', to: 'b', errors: [] };
    const many = Array.from({ length: 130 }, (_, i) => ({
      ...event,
      id: `e${i}`,
      ent: event.ent.map((e) => (e[0] === 'h' ? [`h${i}`, ...e.slice(1)] : e)),
      hands: [
        JSON.parse(JSON.stringify(hand()).replaceAll('"h"', `"h${i}"`)) as ReturnType<typeof hand>,
      ],
    }));
    expect(run(['--from-json', file({ ...b, events: many })], io)).toBe(11);
    expect(out.join('\n')).toContain('LEAK');
    expect(run(['--from-json', file({ ...b, events: many.slice(0, 3) })], io)).toBe(14);
    expect(run(['--from-json', file({ ...b, errors: ['x'], events: many.slice(0, 3) })], io)).toBe(
      12
    );
    expect(run(['--nope'], io)).toBe(64);
    expect(
      run([], {
        ...io,
        query: () => {
          throw new Error('down');
        },
      })
    ).toBe(70);
    expect(() => parseArgs(['--days', '0'])).toThrow();
  });

  it('its reads are SELECT-only, take no hole card, and start each event before the money', () => {
    for (const sql of [eventsSql('2026-12-14', '2026-12-21'), handsSql("a'b", '2026-12-14')]) {
      expect(sql.trimStart().toLowerCase().startsWith('select')).toBe(true);
      expect(sql).not.toMatch(/hole_cards|'cards'|->>'cards'/);
      expect(sql).not.toMatch(/\b(insert|update|delete|drop|alter|truncate|grant)\b/i);
    }
    expect(handsSql("a'b", 'x')).toContain("a''b");
    const ent = Array.from({ length: 40 }, (_, i) => [
      `${i}`,
      true,
      40 - i,
      i >= 34 ? 10 : 0,
      `2026-12-10T00:${String(i).padStart(2, '0')}:00Z`,
    ]);
    expect(readFrom({ ent })).toBe('2026-12-10T00:29:00Z');
    expect(readFrom({ ent: [] })).toBeNull();
    expect(users.length).toBe(4);
  });
});
