/**
 * LAW: the guard's replay holds what a live floored Omaha decision read (PLO lead-26 worker replay33, 2026-12-25;
 * docs/horse-root-causes.d/the-replay-never-had-the-floor-limp-mark-or-the-decision-time.md).
 *
 * The option guard's replay did not reproduce its own live arm in Omaha (Dec 20-25, 14,993 PLO cash decisions with a
 * person). Four inputs a live decision read and the replay did not hold as live:
 *   A  the floor-limp mark (gameState.ownVpipFloorLimpThisHand): remembered by the table engine and the Lightning hand
 *      host in memory only, in no stored node and no record. It is now the record-only `fl: 1` of `ov`, and the pin
 *      gives it back, so the Horse's next preflop decision of the hand folds to the raise in the replay as it did live
 *   B  an own-VPIP read with no figure yet (`ov: { h: 0, v: null }`) reached the replay as `{ h: 0 }` because the guard's
 *      pull stripped every null inside a kept value; the pin refuses it and the node replayed as a table with no own
 *      figure. The pull copies each field whole, and a record whose `ov` the pin refuses is labelled `unreadable`,
 *      never `none_recorded`
 *   C  the decision's own time: every live decision carries decisionTimeMs; the replay handed none, so the mood was the
 *      hour the replay RAN in and the recency clock was 0. The node's recorded time is handed over. And the chip fields
 *      of a live snapshot the stored node leaves out (pots, contestablePot, variantRules) are rebuilt from the node's own
 *      seats by the engine's own functions
 *   D  record only: the mark is read where `ov` is read (after the decision key is built); the brain, its memory and
 *      the worker protocol never name the record field
 *   E  a Lightning early look (a fold decided before the seat's turn, landed at its turn) says so in its record (`el`:
 *      the actions its snapshot held); the replay prints what the decision saw beside what the replayed node holds
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import FIXTURE from '../engine/horseComplaints/plo5-set-raises-a-pot-turn-lead-on-the-straight-card.fixture.json';
import type { ComplaintAction, ExtractedHand } from '../engine/HorseComplaintReplay.js';
import {
  horseDecisionEarlyLookActionsOf,
  horseDecisionOwnVpipGameState,
  horseDecisionOwnVpipOf,
  horseDecisionRecordEntry,
} from '../engine/HorseDecisionRecord.js';
import { HorseLogic, vpipFloorLimpFacesARaise } from '../engine/HorseLogic.js';
import { HorseMind } from '../engine/HorseMind.js';
import { AsOfOpponentMemory } from './ReplayOpponentMemory.js';
import { AsOfBetRead, replayJob, type ReplayLine } from './MemoryOnRealNodeReplay.js';
import { withLiveChipState } from './ReplayLiveDecisionInputs.js';
import { calculateContestablePot, calculatePots } from '../engine/PokerEngine.js';
import { horseVariantRulesFor } from '../engine/VariantRules.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const FX = FIXTURE as unknown as {
  variant: string;
  hole: Record<string, ExtractedHand['horseHoleCards'][string]>;
  actions: ComplaintAction[];
};
const T = Date.parse('2026-12-01T12:00:00Z');
const ids = ['', 'h1', 'h2', 'h3', 'h4', 'h5', 'person-6'];
const extracted: ExtractedHand = {
  handId: '00000000-0000-4000-8000-000000000933',
  variant: FX.variant,
  bigBlind: 2,
  smallBlind: 1,
  players: [1, 2, 3, 4, 5, 6].map((seat) => ({ seat, userId: ids[seat]!, isHorse: seat !== 6 })),
  horseHoleCards: { h4: FX.hole['4']! },
  actions: FX.actions.map(
    (a) => ({ ...a, userId: ids[a.seat], timestamp: T + a.ord }) as ComplaintAction
  ),
};
const NODE = { seat: 4, street: 'turn', ord: 19 };

function run(record?: Record<string, unknown>) {
  const lines: ReplayLine[] = [];
  replayJob(
    { hands: [{ hand: extracted, nodes: [{ ...NODE, ...(record ? { record } : {}) }] }] },
    [],
    {
      seeds: [1, 7],
      memory: { history: new AsOfOpponentMemory([]), betRead: new AsOfBetRead([]), hud: null },
      onLine: (l) => lines.push(l),
    }
  );
  return lines[0]!;
}

describe('LAW: the replay holds what the live floored decision read', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    HorseMind.reset();
  });

  it('A: the floor-limp mark is in the record (ov.fl) on both forms and alone, and the pin gives it back', () => {
    const table = { vpipFloor: 40, ownVpip: { hands: 30, vpip: 46.7 } };
    expect(horseDecisionOwnVpipOf({ ...table, ownVpipFloorLimpThisHand: true })).toEqual({
      h: 30,
      v: 46.7,
      fl: 1,
    });
    // absent, false or any other value: no mark (the record of every other decision is unchanged)
    expect(horseDecisionOwnVpipOf(table)).toEqual({ h: 30, v: 46.7 });
    expect(horseDecisionOwnVpipOf({ ...table, ownVpipFloorLimpThisHand: false })).toEqual({
      h: 30,
      v: 46.7,
    });
    const pool = {
      lightningVpipFloor: { floor: 25, windowHands: 10, own: { hands: 9, vpipHands: 1 } },
    };
    expect(horseDecisionOwnVpipOf({ ...pool, ownVpipFloorLimpThisHand: true })).toEqual({
      f: 25,
      w: 10,
      h: 9,
      vh: 1,
      fl: 1,
    });
    // a mark with no figure to carry it is still kept (alone), and nothing is invented for a table without one
    expect(horseDecisionOwnVpipOf({ vpipFloor: 40, ownVpipFloorLimpThisHand: true })).toEqual({
      fl: 1,
    });
    expect(horseDecisionOwnVpipOf({ vpipFloor: 40 })).toBeUndefined();
    // the stored entry keeps it; a value that is not exactly 1 is not a mark
    const node = { seat: 2, actionOrdinal: 5, executed: 'fold' };
    expect(
      horseDecisionRecordEntry({ r: 'reference' }, { ...node, ownVpip: { h: 30, v: 46.7, fl: 1 } })
        ?.ov
    ).toEqual({ h: 30, v: 46.7, fl: 1 });
    expect(
      horseDecisionRecordEntry({ r: 'reference' }, { ...node, ownVpip: { h: 30, v: 46.7, fl: 2 } })
        ?.ov
    ).toEqual({ h: 30, v: 46.7 });
    expect(
      horseDecisionRecordEntry({ r: 'reference' }, { ...node, ownVpip: { fl: 1 } })?.ov
    ).toEqual({ fl: 1 });
    expect(
      horseDecisionRecordEntry({ r: 'reference' }, { ...node, ownVpip: { fl: 0 } })
    ).not.toHaveProperty('ov');
    // the inverse: the state a replay pins is the state the decision read
    expect(horseDecisionOwnVpipGameState({ h: 30, v: 46.7, fl: 1 })).toEqual({
      ownVpip: { hands: 30, vpip: 46.7 },
      ownVpipFloorLimpThisHand: true,
    });
    expect(horseDecisionOwnVpipGameState({ h: 30, v: 46.7 })).toEqual({
      ownVpip: { hands: 30, vpip: 46.7 },
    });
    expect(horseDecisionOwnVpipGameState({ f: 25, w: 10, h: 9, vh: 1, fl: 1 })).toEqual({
      lightningVpipFloor: { floor: 25, windowHands: 10, own: { hands: 9, vpipHands: 1 } },
      ownVpipFloorLimpThisHand: true,
    });
    expect(horseDecisionOwnVpipGameState({ fl: 1 })).toEqual({ ownVpipFloorLimpThisHand: true });
    // THE BEHAVIOUR IT RESTORES: the Horse limped for the floor, was raised, and decides again. The rule that folds
    // that limp (vpipFloorLimpFoldsToARaise) asks this question of the state; the replayed state answers as live did
    // only with the mark pinned from the record.
    const raised = {
      stage: 'preflop',
      currentBet: 7,
      actionHistory: [
        { stage: 'preflop', seat: 4, action: 'call', isFullRaise: false },
        { stage: 'preflop', seat: 6, action: 'raise', isFullRaise: true },
      ],
    };
    const hero = { seat: 4, bet: 2 };
    const live = { ...raised, ...table, ownVpipFloorLimpThisHand: true };
    const replayed = (ov: unknown) => ({
      ...raised,
      vpipFloor: 40,
      ...horseDecisionOwnVpipGameState(ov),
    });
    expect(vpipFloorLimpFacesARaise(hero, live)).toBe(true);
    expect(vpipFloorLimpFacesARaise(hero, replayed(horseDecisionOwnVpipOf(live)) as never)).toBe(
      true
    );
    // what the replay held before (the figure alone): the rule did not see its own limp
    expect(vpipFloorLimpFacesARaise(hero, replayed({ h: 30, v: 46.7 }) as never)).toBe(false);
  });

  it('B: an own-VPIP read with no figure is pinned whole; one the job altered is unreadable, never "none recorded"', () => {
    expect(horseDecisionOwnVpipGameState({ h: 0, v: null })).toEqual({
      ownVpip: { hands: 0, vpip: null },
    });
    // what jsonb_strip_nulls left of it: refused by the pin (a count without its figure is not a read)
    expect(horseDecisionOwnVpipGameState({ h: 0 })).toBeNull();
    expect(run({ a: 'call', ov: { h: 0, v: null } }).ownVpip).toBe('recorded');
    expect(run({ a: 'call', ov: { h: 0 } }).ownVpip).toBe('unreadable');
    expect(run({ a: 'call' }).ownVpip).toBe('none_recorded');
    expect(run().ownVpip).toBe('no_record');
    // the guard's pull copies each kept record field whole: no null inside a value is removed on the way
    const sh = read('scripts/ops/horse-option-guard-replay.sh');
    const pull = sh.slice(sh.indexOf('# 3b. the live decision records'), sh.indexOf('# 3c.'));
    expect(pull).toContain('from ca_horse_decision_records r');
    expect(pull.replace(/^#.*$/gm, '')).not.toContain('jsonb_strip_nulls');
    expect(pull).toContain('jsonb_object_agg(kv.key, kv.value) from jsonb_each(e) kv');
    // and the guard names both cases apart from a floored table without a read
    const py = read('scripts/ops/horse-option-guard-replay.py');
    expect(py).toContain("if r.get('ownVpip') == 'unreadable': v = OWN_VPIP_UNREADABLE_LABEL");
    expect(py).toContain("elif floored == 'prefield': v = OWN_VPIP_PREFIELD_LABEL");
  });

  it("C: every replayed decision is handed the node's own recorded time and the live snapshot's chip fields", () => {
    const times = new Set<unknown>();
    const states: Array<Record<string, unknown>> = [];
    const real = HorseLogic.decide.bind(HorseLogic);
    vi.spyOn(HorseLogic, 'decide').mockImplementation(((...args: Parameters<typeof real>) => {
      times.add((args[4] as { decisionTimeMs?: unknown } | undefined)?.decisionTimeMs);
      states.push(args[1] as unknown as Record<string, unknown>);
      return real(...args);
    }) as never);
    const line = run({ a: 'call' });
    expect(line.error).toBeUndefined();
    expect([...times]).toEqual([T + NODE.ord]);
    // pots, contestablePot and variantRules as the table engine hands them (HandController.computeLivePots /
    // getContestablePotForCall, horseVariantRulesFor), rebuilt from the node's own seats by the same functions
    expect(states.length).toBeGreaterThan(0);
    for (const gs of states) {
      const players = gs.players as Parameters<typeof calculatePots>[0];
      expect(gs.pots).toEqual(calculatePots(players));
      expect(gs.contestablePot).toBe(calculateContestablePot(players, 'h4', Number(gs.toCall)));
      expect(gs.variantRules).toEqual(horseVariantRulesFor('plo5'));
    }
    // why it matters: a short stack cannot win the side pot, and the brain's fallback without the field counts it
    const seat = (n: number, stack: number, total: number, bet: number) =>
      ({
        seat: n,
        user_id: `u${n}`,
        username: `u${n}`,
        stack,
        bet,
        totalInvested: total,
        deadInvested: 0,
        individualAnteInvested: 0,
        cards: [],
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
      }) as never;
    const short = withLiveChipState({
      hero: { user_id: 'u1' },
      gs: {
        gameVariant: 'plo4',
        toCall: 40,
        players: [seat(1, 10, 10, 0), seat(2, 100, 50, 40), seat(3, 100, 50, 40)],
      },
    });
    const g = short.gs as unknown as { contestablePot: number; pots: unknown[] };
    expect(g.contestablePot).toBe(50); // 20 from each of three seats, less the Horse's own 10 still to call
    expect(g.pots.length).toBe(2);
  });

  it('E: an early look says so in its record (el), and the replay says when its state is not the one decided on', () => {
    // the count is the action list of the snapshot the early look was asked on
    expect(horseDecisionEarlyLookActionsOf({ actionHistory: [{}, {}, {}] })).toBe(3);
    expect(horseDecisionEarlyLookActionsOf({ actionHistory: [] })).toBe(0);
    expect(horseDecisionEarlyLookActionsOf({})).toBeUndefined();
    expect(horseDecisionEarlyLookActionsOf(null)).toBeUndefined();
    const node = { seat: 2, actionOrdinal: 5, executed: 'fold' };
    expect(horseDecisionRecordEntry({ r: 'reference' }, { ...node, earlyLookActions: 3 })?.el).toBe(
      3
    );
    expect(horseDecisionRecordEntry({ r: 'reference' }, { ...node, earlyLookActions: 0 })?.el).toBe(
      0
    );
    for (const bad of [-1, 1.5, 100_000, '3', null])
      expect(
        horseDecisionRecordEntry({ r: 'reference' }, { ...node, earlyLookActions: bad })
      ).not.toHaveProperty('el');
    expect(horseDecisionRecordEntry({ r: 'reference' }, node)).not.toHaveProperty('el');
    // only an early look carries it, and only its landed fold hands it to the record
    const horse = read('server/src/lightning/LightningHorse.ts');
    expect(horse).toContain('...(turn.earlyLook === true');
    expect(horse).toContain(
      'earlyLookActions: horseDecisionEarlyLookActionsOf(snapshot.gameState)'
    );
    expect(
      read('server/src/lightning/LightningHandHost.ts').split('decision.earlyLookActions').length -
        1
    ).toBe(1);
    // the replay: the recorded decision saw 2 actions; the node's stored state holds more, and the line says both
    const line = run({ a: 'fold', el: 2 });
    expect(line.earlyLook?.saw).toBe(2);
    expect(line.earlyLook!.replayed).toBeGreaterThan(2);
    expect(run({ a: 'fold' }).earlyLook).toBeUndefined();
    const py = read('scripts/ops/horse-option-guard-replay.py');
    expect(py).toContain("if isinstance(el, dict) and el.get('saw') != el.get('replayed')");
  });

  it('D: record only: read where ov is read, after the decision key; the brain and the protocol never name it', () => {
    const turns = read('server/src/engine/ServerTableEngineTurns.ts');
    const key = turns.indexOf(
      'decisionSnapshot.decisionKey = buildHorseDecisionKey(decisionSnapshot);'
    );
    expect(key).toBeGreaterThan(0);
    expect(turns.indexOf('pendingOwnVpip = horseDecisionOwnVpipOf(gameState);')).toBeGreaterThan(
      key
    );
    for (const f of [
      'server/src/engine/HorseLogic.ts',
      'server/src/engine/HorseMind.ts',
      'server/src/engine/horseDecision/protocol.ts',
      'server/src/engine/horseDecision/workerRuntime.ts',
    ])
      expect(read(f), f).not.toMatch(
        /horseDecisionOwnVpip|pendingOwnVpip|\bov\.fl\b|earlyLookActions|horseDecisionEarlyLook/
      );
  });
});
