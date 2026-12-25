/**
 * LAW: WITH horseHoldsOneMemoryOfAnOpponent ON, A HORSE NEVER DECIDES ON FEWER HANDS OF AN OPPONENT THAN IT HAS HELD
 * (default OFF; PLO lead-24 worker membug25, 2026-12-22; owner order: "THIS CAN NEVER HAPPEN").
 *
 * WHY. docs/horse-root-causes.d/a-horses-opponent-count-falls-inside-a-boot.md. PINNED, through the observer read view a
 * live decision runs in, with the runtime invariant STRICT (it throws on a fall inside one memory):
 *   A  a table dealt six-, five-, two- and six-handed, a tournament, another variant, 30 idle minutes, a completion
 *      learned after the snapshot: the count held on the opponent never falls, and the option off falls on the same
 *      hands (the defect);
 *   B  the same on every worker and across a boot: a second store that got the hands in another order, as mirror and
 *      seed deliver them, answers the same; a hand delivered twice counts once;
 *   C  the hand in flight is observed into a detached copy: no memory and no view learns it before it completes;
 *   D  every hand counts once and in full, whatever the table size, format or variant of the card family; another
 *      family is another memory; only hands the Horse was dealt into count; the opponent's label is never read;
 *   E  off is exactly before: nothing is filed, read or laid;
 *   F  cost: the option adds at most a tenth of a decision's own cost (measured against decisions on the same machine)
 *      and the store fits its bound.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { HorseMind, readScopeOf } from '../HorseMind.js';
import { captureHorseHandJournalContext } from '../HorseDecisionHandBinding.js';
import { HorseObserverReads } from './observerReads.js';
import { OpponentMemoryContinuity } from './opponentMemoryContinuity.js';
import { opponentRecordSizesBySeat } from './opponentRecordSizes.js';
import { HorseOneOpponentMemory, layOneMemory, type OneMemoryHand } from './oneOpponentMemory.js';
import { measureRelativeCost } from '../../testing/relativeCost.js';
import { oopAsk, oopDeal } from '../HorseOopReraiseRangeHolds.test-support.js';
import type { FastHorseDecisionRequest, ObserveCompletedHandRequest } from './protocol.js';

const table = '10000000-0000-4000-8000-000000000001';
const lease = '50000000-0000-4000-8000-000000000001';
const seats = [1, 2, 3, 4, 5, 6].map((seat) => ({
  seat,
  user_id: `30000000-0000-4000-8000-00000000000${seat}`,
}));
const horse = seats[0]!.user_id;
const villain = seats[1]!.user_id;
/** the learners accept only the platform's own hand numbers (HorseMindHandIdentity) */
const no = (hand: number): number => 1_000_000 + hand;
type Spot = { dealt: number; variant?: string; format?: string };

function actionsOf(hand: number, dealt: number) {
  const at = hand * 10_000;
  return seats.slice(0, dealt).map((s, i) => ({
    userId: s.user_id,
    seat: s.seat,
    // the opponent raises, the Horse calls, the rest fold
    action: s.user_id === villain ? 'raise' : s.user_id === horse ? 'call' : 'fold',
    amount: s.user_id === villain ? 6 : 0,
    stage: 'preflop',
    timestamp: at + i,
    origin: 'player',
  }));
}
function completed(hand: number, spot: Spot): OneMemoryHand {
  const variant = spot.variant ?? 'nlh';
  return {
    handKey: `${table}:${no(hand)}`,
    actions: actionsOf(hand, spot.dealt) as never,
    bigBlind: 2,
    scope: readScopeOf(variant, spot.dealt),
    riverCallContext: { variant },
    mode: (spot.format ?? 'cash') === 'cash' ? 'cash' : 'tournament',
    showdown: null,
  };
}
function request(hand: number, spot: Spot, on: boolean, at: number): FastHorseDecisionRequest {
  const players = seats.slice(0, spot.dealt);
  const format = spot.format ?? 'cash';
  return {
    type: 'DECIDE_FAST',
    requestId: hand,
    generation: 7,
    fence: `${table}:${no(hand)}:1:${lease}:7`,
    decisionKey: '',
    decisionTimeMs: at,
    handJournalContext: captureHorseHandJournalContext([]),
    player: { user_id: horse, seat: 1 },
    opts: { horseHoldsOneMemoryOfAnOpponent: on },
    gameState: {
      gameVariant: spot.variant ?? 'nlh',
      format,
      gameMode: format === 'cash' ? 'cash' : 'tournament',
      ...(format === 'cash' ? {} : { tournament: { contextStatus: 'complete' } }),
      dealtSeatIds: players.map((p) => p.seat),
      players,
    },
  } as never;
}
function observed(hand: number, spot: Spot): ObserveCompletedHandRequest {
  return {
    type: 'OBSERVE_COMPLETED_HAND',
    requestId: 100_000 + hand,
    generation: no(hand),
    fence: `${table}:${no(hand)}:${lease}:observe`,
    ...completed(hand, spot),
    committedHandId: `40000000-0000-4000-8000-${String(hand).padStart(12, '0')}`,
    results: [],
  } as never;
}
const learnInView = (hand: number, spot: Spot) => {
  const h = completed(hand, spot);
  HorseMind.observe(h.actions as never, [], { version: 1, tableId: table, handNumber: no(hand) });
};
const script: Spot[] = [
  ...Array.from({ length: 20 }, () => ({ dealt: 6 })),
  { dealt: 5 },
  { dealt: 5 },
  { dealt: 6 },
  { dealt: 2 },
  { dealt: 6, format: 'mtt' },
  { dealt: 6 },
  { dealt: 3 },
  { dealt: 6 },
];
/** Plays the script; returns the count of the opponent every decision read. */
function play(on: boolean): number[] {
  let now = 0;
  const memory = new HorseOneOpponentMemory();
  const bank = new HorseObserverReads(64, 64, () => now).useOneMemory(memory);
  const invariant = new OpponentMemoryContinuity(on);
  const counts: number[] = [];
  script.forEach((spot, i) => {
    const hand = i + 1;
    // hand 23 comes after 30 idle minutes
    now += hand === 23 ? 30 * 60_000 : 60_000;
    // hand 26's snapshot is older than the last completed hand the worker learned
    const r = request(hand, spot, on, hand === 26 ? now - 60_001 : now);
    // the counts as the worker reads them: every dealt opponent who has not folded (the invariant asks for each)
    let own: Array<[number, number]> = [];
    bank.run(r, () => (own = opponentRecordSizesBySeat(r)));
    const records = bank.heldRecords(r) ?? own;
    const mine = records.filter(([seat]) => seat === 2);
    invariant.check(r, records, bank.viewNote(r), bank.receipt(r)?.context?.observerId ?? null);
    counts.push(mine[0]![1]);
    now += 1000;
    if (on) memory.learn(completed(hand, spot));
    bank.complete(observed(hand, spot), () => learnInView(hand, spot));
  });
  return counts;
}

afterEach(() => HorseMind.reset());

describe('a Horse never decides on fewer hands of an opponent than it has held', () => {
  it('A: the count never falls over table sizes, formats, an idle spell and a late completion', () => {
    const on = play(true);
    on.forEach((n, i) => expect(n).toBe(i));
    const off = play(false);
    expect(off.some((n, i) => i > 0 && n < off[i - 1]!)).toBe(true);
    expect(off[20]).toBe(0); // the first five-handed hand: the measured defect
  });

  it('B: every worker holds the same, whatever the order the hands came in; a hand counts once', () => {
    const a = new HorseOneOpponentMemory();
    const b = new HorseOneOpponentMemory();
    const hands = script.map((spot, i) => completed(i + 1, spot));
    b.read(horse, [villain], 'nlh'); // a memory built before the hands came, and one built after
    for (const h of hands) expect(a.learn(h)).toBe(true);
    for (const h of [...hands].reverse()) expect(b.learn(h, true)).toBe(true);
    for (const h of hands) expect(b.learn(h)).toBe(false);
    const x = a.read(horse, [villain], 'nlh').get(villain)!;
    expect(x.held).toBe(hands.length);
    expect(b.read(horse, [villain], 'nlh').get(villain)).toEqual(x);
    // a player the Horse was never dealt in with is not in his memory
    expect(a.read(horse, ['someone-else'], 'nlh').get('someone-else')).toEqual({
      held: 0,
      counters: null,
    });
  });

  it('C: the hand in flight never enters a memory or a view before it completes', () => {
    const memory = new HorseOneOpponentMemory();
    for (let hand = 1; hand <= 10; hand++) memory.learn(completed(hand, { dealt: 6 }));
    const bank = new HorseObserverReads(64, 64, () => 1_000_000).useOneMemory(memory);
    for (let step = 0; step < 3; step++) {
      const r = request(11, { dealt: 6 }, true, 1_000_000 + step);
      bank.run(r, () => {
        expect(HorseMind.getStats(villain)!.hands).toBeCloseTo(10, 9);
        learnInView(11, { dealt: 6 });
        expect(HorseMind.getStats(villain)!.hands).toBeCloseTo(11, 9);
      });
      expect(bank.heldRecords(r)!.find(([s]) => s === 2)![1]).toBe(10);
    }
    const off = request(11, { dealt: 6 }, false, 1_000_010);
    bank.run(off, () => expect(HorseMind.getStats(villain)).toBeUndefined());
  });

  it('D: every hand of the card family counts once and in full; another family and unseen hands do not', () => {
    const memory = new HorseOneOpponentMemory();
    const spots: Spot[] = [
      { dealt: 6 },
      { dealt: 3 },
      { dealt: 2, format: 'mtt' },
      { dealt: 6, variant: 'plo5' },
      { dealt: 4, variant: 'plo4', format: 'mtt' },
    ];
    spots.forEach((spot, i) => memory.learn(completed(i + 1, spot)));
    const holdem = memory.read(horse, [villain], 'nlh').get(villain)!;
    expect(holdem.held).toBe(3);
    // hands, vpip, pfr: three hands, a raise in each
    expect([...holdem.counters!.slice(0, 3)]).toEqual([3, 3, 3]);
    expect(memory.read(horse, [villain], 'plo6').get(villain)!.held).toBe(2);
    // seat 6 was dealt into one Hold'em hand with the opponent
    expect(memory.read(seats[5]!.user_id, [villain], 'nlh').get(villain)!.held).toBe(1);
    const src = readFileSync(new URL('./oneOpponentMemory.ts', import.meta.url), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(code).not.toMatch(/is_?horse|isHuman|has_?human|username/i);
  });

  it('E: off, nothing is laid and the record reads the view as before', () => {
    const memory = new HorseOneOpponentMemory();
    for (let hand = 1; hand <= 10; hand++) memory.learn(completed(hand, { dealt: 6 }));
    const bank = new HorseObserverReads(64, 64, () => 5000).useOneMemory(memory);
    const r = request(11, { dealt: 6 }, false, 5000);
    bank.run(r, () => expect(HorseMind.getStats(villain)).toBeUndefined());
    expect(bank.heldRecords(r)).toBeNull();
    expect(bank.viewNote(r)!.d).toBe('independent');
    memory.seeding = true;
    const s = request(12, { dealt: 6 }, true, 5001);
    bank.run(s, () => expect(HorseMind.getStats(villain)).toBeUndefined());
    expect(bank.heldRecords(s)).toBeNull();
  });

  it('E2: the store awaits nothing, reads no database and sets no timer', () => {
    const code = readFileSync(new URL('./oneOpponentMemory.ts', import.meta.url), 'utf8').replace(
      /\/\*[\s\S]*?\*\/|\/\/.*$/gm,
      ''
    );
    expect(code).not.toMatch(
      /\bawait\b|\basync\b|\bPromise\b|setTimeout|setInterval|supabase|\bfetch\(/i
    );
  });

  it('F: a decision with horseHoldsOneMemoryOfAnOpponent on costs at most 1.10 of one with it off, and the store fits', () => {
    const memory = new HorseOneOpponentMemory();
    for (let hand = 1; hand <= 3000; hand++)
      memory.learn(completed(hand, { dealt: 2 + (hand % 5), format: hand % 3 ? 'cash' : 'mtt' }));
    // 200,000 hands (the cap) stay under 160 MB a worker
    expect((memory.approxBytes() / memory.stats().hands) * 200_000).toBeLessThan(160e6);
    const fixture = JSON.parse(
      readFileSync(new URL('../HorseOopReraiseRangeHolds.fixture.json', import.meta.url), 'utf8')
    ) as { opts: Record<string, unknown> };
    const base = { ...fixture.opts, telemetry: false, observeMind: false };
    const ON = { ...base, horseHoldsOneMemoryOfAnOpponent: true };
    const OFF = { ...base, horseHoldsOneMemoryOfAnOpponent: false };
    const spots = Array.from({ length: 24 }, (_, i) => {
      const game = (['plo4', 'plo5', 'nlh'] as const)[i % 3]!;
      const depthBB = [100, 300, 800][i % 3]!;
      return {
        spec: { game, pos: 'bb_co' as const, depthBB, hole: oopDeal(game, i), threeTo: null },
        seed: 1000 + i,
      };
    });
    const ids = seats.map((s) => s.user_id);
    const view = HorseMind.createSandbox();
    HorseMind.runInSandbox(view, () => learnInView(1, { dealt: 6 }));
    // the option's whole added work on a decision: the read of the table and the state laid with it
    const work = measureRelativeCost(
      () => {
        for (let k = 0; k < spots.length; k++)
          layOneMemory(view, ids, 'holdem:full', memory.read(horse, ids, 'nlh'));
      },
      () => {
        for (const s of spots) oopAsk(s.spec as never, OFF, [], s.seed);
      },
      { warmupRounds: 3, rounds: 9 }
    );
    console.info(
      `[one memory] adds ${((1000 * work.subjectMs) / spots.length).toFixed(0)} us to a decision of ` +
        `${((1000 * work.referenceMs) / spots.length).toFixed(0)} us, ratio ${(1 + work.ratio).toFixed(3)} (limit 1.10)`
    );
    expect(1 + work.ratio).toBeLessThan(1.1);
    // the decision itself reads the option only for its receipts: with no memory laid it answers alike on and off
    for (const s of spots.slice(0, 6)) {
      const on = oopAsk(s.spec as never, ON, [], s.seed) as { kind: string; amount: number };
      const off = oopAsk(s.spec as never, OFF, [], s.seed) as { kind: string; amount: number };
      expect([on.kind, on.amount]).toEqual([off.kind, off.amount]);
    }
  });
});
