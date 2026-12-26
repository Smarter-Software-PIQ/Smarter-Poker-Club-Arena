/**
 * LAW: A FOLD TO A JAM IS PRICED ON THE JAMMER'S OWN SHOWN JAMS (option
 * holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams, default OFF; PLO/NLH lane worker rejam38, 2026-12-25;
 * docs/horse-root-causes.d/a-wide-re-jammer-was-priced-like-everyone-else.md).
 *
 * A Horse that opened and was re-jammed on, or 3-bet and was jammed on, priced the jammer on one stored table for
 * every player, and folded hands that are calls against players whose own shown jams are far wider than that table.
 *
 * What holds:
 *   1. the read: 8 shown jams or nothing; the tier weights are the stated shrink (32 pseudo-jams at the stored cell);
 *      a record of another shape, or under the gate, is no read;
 *   2. the price equals an independent calculation (the stored cell reweighted by tier, the Horse's exact equity, the
 *      engine's own all-in call price), and a record that matches the stored cell prices as the stored cell does;
 *   3. the decision: against a jammer whose record is wide the standing fold becomes the call (RED without the
 *      option, RED without his record, RED under the gate, RED when his record is as the stored cell expects); a
 *      hand under the price still folds; a third player, a jam that is not all in, a caller's seat, an
 *      All-In-Or-Fold table, a satellite and every later street decide exactly as before; off, absent and a truthy
 *      non-boolean are the same;
 *   4. it only ever turns a fold into a call (every class, both roles), it reads nobody's identity, a 20 bb+ stack
 *      still calls an all-in under 3 bb, and prize pressure raises the equity the call needs;
 *   5. receipts name the changed decision.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { disarmBrainTelemetryForTest, drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { HOLDEM_CLASSES, holdemClassComboCount } from './HorseHoldemTournamentAllInCall.js';
import { holdemExactHeadsUpEquity } from './HorseHoldemPreflopExactEquity.js';
import { HOLDEM_TOURNAMENT_JAM_BY_ROLE_CELLS } from './HorseHoldemTournamentJamByRole.data.js';
import {
  BASE_DECISION_TIME_MS,
  BASE_MODS,
  BASE_STYLE,
  buildSpot,
  type Act,
} from './AHoldemTournamentAllInCallIsPriced.fixtures.js';
import {
  HOLDEM_TOURNAMENT_JAMMERS_SHOWN_JAMS_OPTION,
  JAMMERS_SHOWN_JAMS_GATE,
  JAMMERS_SHOWN_JAMS_SHRINK,
  jammersShownJamsPrice,
  jammersShownJamsRead,
} from './HorseHoldemTournamentJammersShownJams.js';
import {
  clearDecisionShownJams,
  decisionShownJamsOf,
  installDecisionShownJams,
} from './opponentHud/ShownJamDecision.js';
import { SHOWN_JAM_FIELDS, SHOWN_JAM_TIERS, shownJamIndex } from './opponentHud/ShownJamRecord.js';
import type { Card, SeatPlayer } from '../types.js';

const SEEDS = [1, 7, 42];
type Arm = 'absent' | false | true | 'yes' | 1;
const SUITS: Record<string, Card['suit']> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const hand = (text: string): Card[] =>
  [text.slice(0, 2), text.slice(2, 4)].map((c) => ({ rank: c[0], suit: SUITS[c[1]] }) as Card);
const cardsOfClass = (cls: string): string =>
  cls.length === 2
    ? `${cls[0]}d${cls[1]}c`
    : cls.endsWith('s')
      ? `${cls[0]}d${cls[1]}d`
      : `${cls[0]}d${cls[1]}c`;
/** A record with these tier counts in one cell (role 0 re-jam, 1 over-3-bet; depth band 0..2). */
const record = (tiers: readonly number[], role = 0, band = 1): number[] => {
  const r = new Array<number>(SHOWN_JAM_FIELDS).fill(0);
  tiers.forEach((n, t) => (r[shownJamIndex(role, band, t)] = n));
  return r;
};
/** 24 shown jams, 20 of them in the weak third of the stored cell: a wide re-jammer. */
const WIDE = record([2, 2, 20]);
/** 24 shown jams spread as the stored cell expects. */
const AS_STORED = record([8, 8, 8]);
/** One shown jam short of the gate, all weak. */
const UNDER_GATE = record([0, 0, 7]);

describe('the read', () => {
  it('needs 8 shown jams; the weights are the stated shrink; another shape is no read', () => {
    expect(HOLDEM_TOURNAMENT_JAMMERS_SHOWN_JAMS_OPTION).toBe(
      'holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams'
    );
    expect(JAMMERS_SHOWN_JAMS_GATE).toBe(8);
    expect(JAMMERS_SHOWN_JAMS_SHRINK).toBe(32);
    expect(jammersShownJamsRead(UNDER_GATE)).toBeNull();
    expect(jammersShownJamsRead(record([0, 0, 8]))).not.toBeNull();
    for (const other of [
      undefined,
      null,
      [1, 2, 3],
      { v: 2 },
      new Array(18).fill(0.5),
      new Array(24).fill(1),
    ])
      expect(jammersShownJamsRead(other)).toBeNull();
    // both roles and every depth band count toward the gate and the tiers
    const mixed = record([1, 0, 3], 0, 0).map((x, i) => x + record([0, 1, 3], 1, 2)[i]!);
    const read = jammersShownJamsRead(mixed)!;
    expect(read.n).toBe(8);
    expect(read.tiers).toEqual([1, 1, 6]);
    const m0 = SHOWN_JAM_TIERS['rejam|0']!.mass;
    const m1 = SHOWN_JAM_TIERS['over3|2']!.mass;
    for (let t = 0; t < 3; t++) {
      const e = 4 * m0[t]! + 4 * m1[t]!;
      expect(read.expected[t]).toBeCloseTo(e, 12);
      expect(read.rho[t]).toBeCloseTo((read.tiers[t]! + (32 * e) / 8) / (e + (32 * e) / 8), 12);
    }
    // more shown jams move the weights further; a record as the stored cell expects leaves them near 1
    const few = jammersShownJamsRead(record([1, 1, 10]))!;
    const many = jammersShownJamsRead(record([10, 10, 100]))!;
    expect(many.rho[2]!).toBeGreaterThan(few.rho[2]!);
    expect(many.rho[0]!).toBeLessThan(few.rho[0]!);
    for (const x of jammersShownJamsRead(AS_STORED)!.rho)
      expect(Math.abs(x - 1)).toBeLessThan(0.02);
  });
});

describe('the price', () => {
  const independent = (cards: string, role: 'rejam' | 'over3', band: number, rec: number[]) => {
    const cell = HOLDEM_TOURNAMENT_JAM_BY_ROLE_CELLS[`${role}|${band}`]!;
    const tiers = SHOWN_JAM_TIERS[`${role}|${band}`]!.tiers;
    const read = jammersShownJamsRead(rec)!;
    const range = new Float64Array(169);
    for (let c = 0; c < 169; c++)
      range[c] =
        (cell.shares[c]! * read.rho[Number(tiers[c])]!) / holdemClassComboCount(HOLDEM_CLASSES[c]!);
    return holdemExactHeadsUpEquity(hand(cards), range) as number;
  };
  it('equals an independent calculation, for both roles and every depth band', () => {
    for (const role of ['rejam', 'over3'] as const)
      for (const [band, depthBB] of [
        [0, 8],
        [1, 13],
        [2, 22],
      ] as const)
        for (const cls of ['66', 'AJo', 'KQs', 'A6o', '72o', 'JJ']) {
          const cards = cardsOfClass(cls);
          const got = jammersShownJamsPrice({
            hero: hand(cards),
            role,
            depthBB,
            record: WIDE,
            call: 1780,
            winnable: 2370,
            bubbleFactor: 1,
          })!;
          expect(got.band).toBe(band);
          const eq = independent(cards, role, band, WIDE);
          expect(got.equity).toBeCloseTo(eq, 12);
          const needed = 1780 / (1780 + 2370);
          expect(got.price.requiredEquity).toBeCloseTo(needed, 12);
          expect(got.calls).toBe(eq > needed);
          // against a wide jammer every hand is worth more than against the stored cell
          expect(got.equity).toBeGreaterThan(got.storedEquity);
          // the stored cell read here is the stored table (its own equity leaves card removal out: a point or two)
          const stored =
            HOLDEM_TOURNAMENT_JAM_BY_ROLE_CELLS[`${role}|${band}`]!.eq[
              HOLDEM_CLASSES.indexOf(cls)
            ]!;
          expect(Math.abs(got.storedEquity - stored)).toBeLessThan(0.03);
        }
  });
  it('a record as the stored cell expects prices as the stored cell; no read, no price', () => {
    const at = (rec: unknown, bubbleFactor = 1, call = 1780) =>
      jammersShownJamsPrice({
        hero: hand('3d3c'),
        role: 'rejam',
        depthBB: 13,
        record: rec,
        call,
        winnable: 2370,
        bubbleFactor,
      });
    const flat = at(AS_STORED)!;
    expect(Math.abs(flat.equity - flat.storedEquity)).toBeLessThan(0.005);
    expect(flat.calls).toBe(flat.storedPrice.verdict === 'call');
    expect(at(UNDER_GATE)).toBeNull();
    expect(at(undefined)).toBeNull();
    expect(at([1, 2, 3])).toBeNull();
    // prize pressure raises the equity the call needs; a worse price lowers the margin
    expect(at(WIDE, 1.6)!.price.requiredEquity).toBeGreaterThan(at(WIDE)!.price.requiredEquity);
    expect(at(WIDE, 1.6)!.price.margin).toBeLessThan(at(WIDE)!.price.margin);
    expect(at(WIDE, 1, 2300)!.price.margin).toBeLessThan(at(WIDE)!.price.margin);
    // a jammer shown to be TIGHT lowers the equity: the option then never adds a call the stored cell would not
    const tight = at(record([20, 2, 2]))!;
    expect(tight.equity).toBeLessThan(tight.storedEquity);
  });
});

// ------------------------------------------------------------------------------------------------ the decision
interface Spot {
  gs: HorseGameStateV2;
  player: SeatPlayer;
  jammer: string;
}
/** The live action history marks every full raise (isFullRaise); the preflop reference counts raises by it. */
function fullRaises(gs: { actionHistory?: unknown }): void {
  for (const a of (gs.actionHistory ?? []) as Array<Record<string, unknown>>)
    a.isFullRaise = a.action === 'raise' || a.action === 'all_in';
}
const REJAM: readonly Act[] = [
  [5, 'raise', 220],
  [6, 'all_in', 0],
  [1, 'fold', 0],
  [2, 'fold', 0],
  [3, 'fold', 0],
  [4, 'fold', 0],
];
const OVER3: readonly Act[] = [
  [4, 'raise', 220],
  [5, 'raise', 700],
  [6, 'fold', 0],
  [1, 'fold', 0],
  [2, 'fold', 0],
  [3, 'fold', 0],
  [4, 'all_in', 0],
];
/**
 * Six dealt, 100 chip big blind, equal stacks of `bbs` big blinds. The Horse is seat 5. REJAM: it raises first in to
 * 220 and seat 6 moves all in. OVER3: seat 4 opens, the Horse re-raises to 700 and seat 4 moves all in.
 */
function spot(
  heroCards: string,
  bbs: number,
  line: readonly Act[] = REJAM,
  jamSeat = line === OVER3 ? 4 : 6,
  extra: object = {}
): Spot {
  const bb = 100;
  const seats = [1, 2, 3, 4, 5, 6];
  const stacks: Record<number, number> = {};
  for (const s of seats) stacks[s] = bbs * bb;
  const { gs, player } = buildSpot({
    bb,
    seats,
    dealer: 1,
    hero: 5,
    heroCards,
    stacks,
    streets: { preflop: line },
    playersLeft: 60,
    spotsPaid: 9,
    ...extra,
  });
  Object.assign(gs.tournament as unknown as Record<string, unknown>, {
    nearBubble: false,
    inMoney: false,
  });
  fullRaises(gs);
  return { gs, player, jammer: gs.players.find((p) => p.seat === jamSeat)!.user_id };
}
/** One decision; `rec` is the record the decision carries for the jammer (null: it carries none). */
function ask(
  s: Spot,
  arm: Arm,
  seed: number,
  rec: number[] | null = WIDE
): { action: string; amount: number | null } {
  HorseMind.reset();
  seedFastRandom(seed);
  installDecisionShownJams(rec ? { [s.jammer]: rec } : undefined);
  try {
    const d = HorseLogic.decide(
      structuredClone(s.player),
      structuredClone(s.gs),
      BASE_STYLE as never,
      BASE_MODS as never,
      {
        decisionTimeMs: BASE_DECISION_TIME_MS,
        telemetry: true,
        holdemTournamentAllInCallIsPriced: true,
        ...(arm === 'absent' ? {} : { [HOLDEM_TOURNAMENT_JAMMERS_SHOWN_JAMS_OPTION]: arm }),
      } as never
    ) as unknown as { action: string; amount?: number };
    return { action: d.action, amount: typeof d.amount === 'number' ? d.amount : null };
  } finally {
    clearDecisionShownJams();
  }
}
const all = (s: Spot, arm: Arm, rec: number[] | null = WIDE) =>
  SEEDS.map((seed) => ask(s, arm, seed, rec));
const calls = (a: string) => a === 'call' || a === 'all_in';
const same = (s: Spot, arm: Arm = true, rec: number[] | null = WIDE) => {
  for (const seed of SEEDS) expect(ask(s, arm, seed, rec)).toEqual(ask(s, 'absent', seed, rec));
};

afterEach(() => {
  HorseMind.reset();
  clearDecisionShownJams();
});

describe('the decision', () => {
  it('RED then GREEN: the opener folds 33, ATo and KQs to a 20 bb re-jam, and calls a jammer whose shown jams are wide', () => {
    for (const cards of ['3d3c', 'AdTc', 'KdQd']) {
      const s = spot(cards, 20);
      for (const r of all(s, 'absent')) expect(r.action, cards).toBe('fold');
      for (const r of all(s, true)) expect(calls(r.action), cards).toBe(true);
      // RED: the same spot without his record, under the gate, and against a record as the stored cell expects
      for (const r of all(s, true, null)) expect(r.action, cards).toBe('fold');
      for (const r of all(s, true, UNDER_GATE)) expect(r.action, cards).toBe('fold');
      for (const r of all(s, true, AS_STORED)) expect(r.action, cards).toBe('fold');
      // a record of another player at the table is not his
      installDecisionShownJams({ 'somebody-else': WIDE });
      expect(decisionShownJamsOf(s.jammer)).toBeNull();
    }
  });

  it('RED then GREEN: the 3-bettor folds A6o to a 20 bb jam over its 3-bet, and calls the wide jammer', () => {
    const s = spot('Ad6c', 20, OVER3);
    const wide = record([2, 2, 20], 1, 2);
    for (const r of all(s, 'absent', wide)) expect(r.action).toBe('fold');
    for (const r of all(s, true, wide)) expect(calls(r.action)).toBe(true);
    for (const r of all(s, true, record([8, 8, 8], 1, 2))) expect(r.action).toBe('fold');
    for (const r of all(s, true, null)) expect(r.action).toBe('fold');
  });

  it('a hand under the price still folds, and a hand that already calls is not touched', () => {
    for (const r of all(spot('7d2c', 20), true)) expect(r.action).toBe('fold');
    same(spot('7d2c', 20));
    same(spot('AdAc', 20));
    for (const r of all(spot('AdAc', 20), true)) expect(calls(r.action)).toBe(true);
  });

  it('outside the node nothing moves: a third player, a raise that is not all in, a caller`s seat, All-In-Or-Fold, a satellite, a later street', () => {
    // a third player is still in: the big blind called the re-jam
    same(
      spot('3d3c', 20, [
        [5, 'raise', 220],
        [6, 'all_in', 0],
        [1, 'fold', 0],
        [2, 'fold', 0],
        [3, 'call', 0],
        [4, 'fold', 0],
      ])
    );
    // the re-raise is not all in
    same(
      spot('3d3c', 40, [
        [5, 'raise', 220],
        [6, 'raise', 700],
        [1, 'fold', 0],
        [2, 'fold', 0],
        [3, 'fold', 0],
        [4, 'fold', 0],
      ])
    );
    // the Horse only called the open: the jam is over somebody else's raise
    same(
      spot(
        '3d3c',
        20,
        [
          [4, 'raise', 220],
          [5, 'call', 0],
          [6, 'all_in', 0],
          [1, 'fold', 0],
          [2, 'fold', 0],
          [3, 'fold', 0],
          [4, 'fold', 0],
        ],
        6
      )
    );
    // a first-in jam (the Horse has not raised)
    same(spot('3d3c', 20, [[4, 'all_in', 0]], 4));
    // an All-In-Or-Fold table
    same(spot('3d3c', 20, REJAM, 6, { aof: true }));
    // a satellite
    const sat = spot('3d3c', 20);
    Object.assign(sat.gs.tournament as unknown as Record<string, unknown>, { satellite: true });
    same(sat);
  });

  it('off, absent and a truthy non-boolean are the same decision on every spot of this law', () => {
    for (const s of [spot('3d3c', 20), spot('AdTc', 20), spot('KdQd', 20), spot('Ad6c', 20, OVER3)])
      for (const arm of [false, 'yes', 1] as const) same(s, arm);
  });

  it('it only ever turns a fold into a call: every class, both roles, three depths', () => {
    let changed = 0;
    for (const cls of HOLDEM_CLASSES)
      for (const [line, bbs, rec] of [
        [REJAM, 12, WIDE],
        [REJAM, 20, WIDE],
        [REJAM, 45, record([2, 2, 20], 0, 2)],
        [OVER3, 30, record([2, 2, 20], 1, 2)],
      ] as const) {
        const s = spot(cardsOfClass(cls), bbs, line);
        const off = ask(s, 'absent', 1, rec);
        const on = ask(s, true, 1, rec);
        if (on.action === off.action && on.amount === off.amount) continue;
        changed += 1;
        expect(off.action, `${cls} ${bbs}`).toBe('fold');
        expect(calls(on.action), `${cls} ${bbs}`).toBe(true);
      }
    expect(changed).toBeGreaterThan(20);
  }, 600_000);

  it('nobody is read: the same public spot and the same record decide the same whoever the all-in player is', () => {
    const s = spot('3d3c', 20);
    const other = structuredClone(s);
    const id = '11111111-2222-4333-8444-555555555555';
    for (const p of other.gs.players)
      if (p.seat === 6) Object.assign(p, { is_horse: false, user_id: id, username: 'somebody' });
    for (const a of other.gs.actionHistory ?? [])
      if (a.seat === 6) (a as unknown as { userId: string }).userId = id;
    other.jammer = id;
    for (const seed of SEEDS) {
      expect(ask(other, true, seed)).toEqual(ask(s, true, seed));
      expect(ask(other, 'absent', seed)).toEqual(ask(s, 'absent', seed));
    }
    // and the option's own sources name no identity
    for (const f of [
      './HorseHoldemTournamentJammersShownJams.ts',
      './opponentHud/ShownJamDecision.ts',
    ]) {
      const code = readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      expect(code, f).not.toMatch(/is_?horse|isHuman|is_?bot|account|signup|username|created_at/i);
    }
  });

  it('a 20 bb+ stack still calls an all-in under 3 bb, with the option on as without it', () => {
    const stacks = { 1: 3000, 2: 3000, 3: 3000, 4: 250, 5: 3000, 6: 3000 };
    const { gs, player } = buildSpot({
      bb: 100,
      seats: [1, 2, 3, 4, 5, 6],
      dealer: 1,
      hero: 3,
      heroCards: 'Kd7c',
      stacks,
      streets: {
        preflop: [
          [4, 'all_in', 0],
          [5, 'fold', 0],
          [6, 'fold', 0],
          [1, 'fold', 0],
          [2, 'fold', 0],
        ],
      },
      playersLeft: 60,
      spotsPaid: 9,
    });
    fullRaises(gs);
    const s = { gs, player, jammer: gs.players.find((p) => p.seat === 4)!.user_id };
    same(s);
    for (const r of all(s, true)) expect(calls(r.action)).toBe(true);
  });

  it('receipts: the price is seen, a changed decision is named fold -> call, and off leaves nothing', () => {
    enableBrainTelemetry();
    try {
      drainFires();
      ask(spot('3d3c', 20), true, 1);
      const fired = new Map(drainFires().map((r) => [r.feature, r.fires]));
      expect(fired.get('holdem_tournament_jammers_shown_jams_seen')).toBe(1);
      expect(fired.get('holdem_tournament_jammers_shown_jams_call')).toBe(1);
      ask(spot('3d3c', 20), 'absent', 1);
      const off = drainFires().map((r) => r.feature);
      expect(off.some((f) => f.startsWith('holdem_tournament_jammers_shown_jams'))).toBe(false);
      // priced and left a fold: seen, no call receipt
      ask(spot('7d2c', 20), true, 1);
      const under = new Map(drainFires().map((r) => [r.feature, r.fires]));
      expect(under.get('holdem_tournament_jammers_shown_jams_seen')).toBe(1);
      expect(under.has('holdem_tournament_jammers_shown_jams_call')).toBe(false);
      // no record: nothing at all
      ask(spot('3d3c', 20), true, 1, null);
      const none = drainFires().map((r) => r.feature);
      expect(none.some((f) => f.startsWith('holdem_tournament_jammers_shown_jams'))).toBe(false);
    } finally {
      drainFires();
      disarmBrainTelemetryForTest();
    }
  });
});
