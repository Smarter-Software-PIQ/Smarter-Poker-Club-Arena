import { describe, expect, it } from 'vitest';
import {
  LIGHTNING_HANDOFF_SPACING_MS,
  LightningPoolHandoff,
  LightningPrimeRuleRead,
  lightningHandoffVerdict,
  lightningPrimeTargetsOf,
  parseLightningPrimeRules,
  seatedByRuledGame,
  type LightningPrimeRules,
} from './HorseLightningHandoff.js';

const NLH = '563279fc-c09a-48a6-b487-c4f34f289095';
const PLO = '705270cd-03c2-40d9-8749-038f741a295c';
const OTHER = '11111111-1111-4111-8111-111111111111';
const RULES: LightningPrimeRules = new Map([
  [NLH, { target: 18, floor: 15 }],
  [PLO, { target: 18, floor: 15 }],
]);

describe('parseLightningPrimeRules (fn_lightning_prime_time_targets rows)', () => {
  it('reads target and floor, drops unusable rows', () => {
    const rules = parseLightningPrimeRules([
      { game_id: NLH, target_players: 18, min_players: 15 },
      { game_id: PLO, target_players: '18', min_players: null },
      { game_id: OTHER, target_players: 0, min_players: 15 },
      { game_id: 7, target_players: 18, min_players: 15 },
      null,
    ]);
    expect([...rules.entries()]).toEqual([
      [NLH, { target: 18, floor: 15 }],
      [PLO, { target: 18, floor: 0 }],
    ]);
    expect(parseLightningPrimeRules(null).size).toBe(0);
    expect(lightningPrimeTargetsOf(rules)).toEqual(
      new Map([
        [NLH, 18],
        [PLO, 18],
      ])
    );
  });
});

describe('lightningHandoffVerdict', () => {
  const base = { rule: RULES.get(PLO), lastExitAtMs: undefined, nowMs: 1_000_000, hard: false };
  it('an unruled game (window closed) is never held', () => {
    expect(lightningHandoffVerdict({ ...base, rule: undefined, seatedInPool: 3 })).toBe('leave');
  });
  it('holds at the floor: 15 seated would leave 14', () => {
    expect(lightningHandoffVerdict({ ...base, seatedInPool: 15 })).toBe('hold_floor');
    expect(lightningHandoffVerdict({ ...base, seatedInPool: 12 })).toBe('hold_floor');
    expect(lightningHandoffVerdict({ ...base, seatedInPool: 16 })).toBe('leave');
  });
  it('a hard limit always leaves, even below the floor', () => {
    expect(lightningHandoffVerdict({ ...base, seatedInPool: 15, hard: true })).toBe('leave');
  });
  it('one discretionary exit per spacing', () => {
    const v = (ago: number) =>
      lightningHandoffVerdict({ ...base, seatedInPool: 18, lastExitAtMs: base.nowMs - ago });
    expect(v(LIGHTNING_HANDOFF_SPACING_MS - 1)).toBe('hold_spacing');
    expect(v(LIGHTNING_HANDOFF_SPACING_MS)).toBe('leave');
  });
  it('a rule with no floor still spaces exits, never holds on the count', () => {
    const rule = { target: 18, floor: 0 };
    expect(lightningHandoffVerdict({ ...base, rule, seatedInPool: 1 })).toBe('leave');
  });
});

describe('LightningPoolHandoff (one cycle)', () => {
  it('a whole shift ending in one cycle leaves one Horse; the pool never drops below 15', () => {
    let now = 0;
    const last = new Map<string, number>();
    const cycle = (seated: number) =>
      new LightningPoolHandoff(RULES, new Map([[PLO, seated]]), last, () => now);
    const h = cycle(18);
    let left = 0;
    for (let i = 0; i < 6; i++) {
      if (h.mayLeave(PLO)) {
        h.noteLeft(PLO, true);
        left++;
      }
    }
    expect(left).toBe(1);
    expect(h.heldCounts()).toEqual({ floor: 0, spacing: 5 });
    // Ninety seconds on, still inside the spacing.
    now += 90_000;
    expect(cycle(17).mayLeave(PLO)).toBe(false);
    // Past the spacing, but the fleet has not replaced anyone yet: 15 seated holds.
    now += LIGHTNING_HANDOFF_SPACING_MS;
    expect(cycle(15).verdict(PLO, false)).toBe('hold_floor');
    // Replacement seated: 16, may go.
    expect(cycle(16).mayLeave(PLO)).toBe(true);
  });
  it('hard exits count against the pool but do not start the spacing', () => {
    const last = new Map<string, number>();
    const h = new LightningPoolHandoff(RULES, new Map([[NLH, 16]]), last, () => 5);
    expect(h.mayLeave(NLH, true)).toBe(true);
    h.noteLeft(NLH, false);
    expect(last.has(NLH)).toBe(false);
    expect(h.verdict(NLH, false)).toBe('hold_floor');
  });
  it('a game that left its window forgets its spacing; unruled games pass through', () => {
    const last = new Map<string, number>([[OTHER, 1]]);
    const h = new LightningPoolHandoff(RULES, new Map([[OTHER, 2]]), last, () => 2);
    expect(last.has(OTHER)).toBe(false);
    expect(h.mayLeave(OTHER)).toBe(true);
    expect(h.mayLeave(null)).toBe(true);
    expect(h.isRuled(PLO)).toBe(true);
  });
});

describe('seatedByRuledGame', () => {
  it('counts every seat not leaving at every table of a ruled game, persons included', () => {
    const seat = (game: string, leaving = false) => ({ tables: { cluster_id: game }, leaving });
    const counts = seatedByRuledGame(
      [
        ['t1', [seat(PLO), seat(PLO), seat(PLO, true)]],
        ['t2', [seat(PLO)]],
        ['t3', [seat(OTHER), seat(OTHER)]],
        ['t4', []],
      ],
      RULES,
      (s) => s.leaving === true
    );
    expect(counts).toEqual(new Map([[PLO, 3]]));
  });
});

describe('LightningPrimeRuleRead', () => {
  it('reads once a minute, keeps a failed read ten minutes, then holds nothing', async () => {
    let now = 1_000;
    let calls = 0;
    let fail = false;
    const read = new LightningPrimeRuleRead(
      async () => {
        calls++;
        if (fail) return { data: null, error: new Error('down') };
        return { data: [{ game_id: PLO, target_players: 18, min_players: 15 }], error: null };
      },
      () => now
    );
    expect((await read.read()).get(PLO)).toEqual({ target: 18, floor: 15 });
    now += 30_000;
    await read.read();
    expect(calls).toBe(1);
    fail = true;
    now += 60_000;
    expect((await read.read()).has(PLO)).toBe(true);
    now += 600_001;
    expect((await read.read()).size).toBe(0);
  });
  it('a throwing rpc is a failed read, never a throw', async () => {
    const read = new LightningPrimeRuleRead(() => {
      throw new Error('boom');
    });
    expect((await read.read()).size).toBe(0);
  });
});
