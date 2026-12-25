/**
 * ===========================================================================
 *  LAW: EVERY HORSE DECISION KEEPS ITS RECORD, AND THE RECORD CHANGES NOTHING (2026-12-13, lead-20 evidence20)
 * ===========================================================================
 *
 * Each accepted Horse decision keeps a compact record (HorseDecisionRecord.ts): the accepted action's ordinal, the
 * seat, the executed and decided action words, the deciding route and its trail, the option receipts, and the EV of
 * the chosen action and the best priced alternative where the engine priced them. This law pins:
 *
 *  A. RECORD ONLY. The engine's priced sites return exactly what they returned, draw exactly the same randomness,
 *     and the decision is not touched by building its record; the table notes the record after the action was
 *     accepted by one synchronous call whose result is not read; the decision path (HorseLogic) does not know it.
 *  B. NO CARD, EVER, AND NEVER A PERSON. Whatever a decision carries, a card cannot reach a stored row (a test that
 *     fails if one does); a person's decision is never kept (the roster decides; an unknown roster keeps nothing);
 *     no player id reaches a row.
 *  C. TOTAL AND BOUNDED. Garbage in never throws; lists are bounded.
 *  D. ITS OWN TABLE AND WRITER, AFTER THE COMMIT. The hand save and the Lightning host call the writer with `void`,
 *     after the hand's own commit; the writer never rejects (services/HorseDecisionRecords.test.ts).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  HORSE_DECISION_RECORDS_PER_HAND_MAX,
  buildHorseDecisionRecordCore,
  horseDecisionEvEntry,
  horseDecisionRecordEntry,
  horseDecisionRecordLabel,
  horseDecisionRecordRow,
  horseDecisionTextHasCard,
  noteHorseDecisionRecord,
  type PendingHorseDecisionRecord,
  type HorseDecisionRecordEntry,
} from './HorseDecisionRecord.js';
import {
  decisionEvSitesSoFar,
  disarmBrainTelemetryForTest,
  enableBrainTelemetry,
  noteDecisionRuleReceipt,
  noteDecisionSource,
  withBrainTelemetrySuspended,
  withDecisionFireScope,
  withSecondLookFireCapture,
} from './BrainTelemetry.js';
import { evaluateSpot, riverCallVerdict, type EvSpot } from './HorseEvEngine.js';
import type { HorseDecision } from '../types.js';

const SRC = resolve(__dirname, '..');
const code = (p: string) => readFileSync(resolve(SRC, p), 'utf8');
const HAND = '9b2e0f3c-0b5d-4c8e-9a1f-2b3c4d5e6f71';
const HORSE = 'horse-0001';
const HORSE2 = 'horse-0002';
const PERSON = 'person-0001';
const ROSTER = [
  { userId: HORSE, isHorse: true },
  { userId: HORSE2, isHorse: true },
  { userId: PERSON, isHorse: false },
];
const META = {
  playedAt: '2026-12-13T21:00:00.000Z',
  hasHuman: true,
  tournament: true,
  gameVariant: 'nlh',
  bigBlind: 200,
};
/** Every card a person could hold in these tests, as text: none may ever appear in a row. */
const PERSON_CARDS = ['As', 'Kd', 'Qh', 'Jc', 'Th', '9s'];
const CARD_ANYWHERE = /(^|[^A-Za-z0-9])(?:[2-9TJQKA][shdc])+(?=$|[^A-Za-z0-9])/;

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function spot(rand: () => number): EvSpot {
  return {
    equity: 0.46,
    pot: 1200,
    toCall: 400,
    stack: 5000,
    effectiveStack: 5000,
    street: 'turn',
    inPosition: true,
    opponents: 1,
    realization: 0.9,
    rand,
  } as EvSpot;
}

afterEach(() => disarmBrainTelemetryForTest());

describe('every Horse decision keeps its record, and the record changes nothing', () => {
  it('A. a priced site returns the same verdict and draws the same randomness with the record open or not', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const r1 = seededRand(seed);
      const plain = evaluateSpot(spot(r1));
      const plainNext = r1();
      enableBrainTelemetry();
      const r2 = seededRand(seed);
      const scoped = withDecisionFireScope(() => {
        const v = evaluateSpot(spot(r2));
        return { v, sites: decisionEvSitesSoFar() };
      });
      const scopedNext = r2();
      disarmBrainTelemetryForTest();
      expect(JSON.stringify(scoped.value.v)).toBe(JSON.stringify(plain));
      expect(scopedNext).toBe(plainNext);
      expect(scoped.value.sites?.[0]?.site).toBe('ev_spot_turn');
      expect(scoped.value.sites?.[0]?.candidates.length).toBeGreaterThan(0);
    }
    const river = { equity: 0.3, pot: 1000, toCall: 300, stack: 4000, rand: seededRand(7) };
    expect(riverCallVerdict({ ...river, rand: seededRand(7) })).toEqual(
      (() => {
        enableBrainTelemetry();
        const v = withDecisionFireScope(() => riverCallVerdict({ ...river, rand: seededRand(7) }));
        disarmBrainTelemetryForTest();
        return v.value;
      })()
    );
  });

  it('A. a suspended (shadow) evaluation and a closed scope record no site; a second look keeps its own', () => {
    enableBrainTelemetry();
    const shadow = withDecisionFireScope(() => {
      withBrainTelemetrySuspended(() => evaluateSpot(spot(seededRand(3))));
      return decisionEvSitesSoFar();
    });
    expect(shadow.value).toBeUndefined();
    expect(decisionEvSitesSoFar()).toBeUndefined();
    const fast = withDecisionFireScope(() => {
      const deep = withSecondLookFireCapture(() => evaluateSpot(spot(seededRand(4))));
      expect(deep.evSites.length).toBe(1);
      return decisionEvSitesSoFar();
    });
    expect(fast.value).toBeUndefined();
  });

  it('A. building the record never touches the decision', () => {
    const decision = deepFreeze({
      action: 'raise',
      amount: 600,
      thinkTime: 1200,
      policyGraph: {
        version: 'horse-policy-order-v3',
        transitions: [
          {
            node: 'reference',
            before: null,
            after: { action: 'call', amount: null },
            changed: true,
            elapsedMs: 1,
          },
          {
            node: 'corrective_policy',
            before: { action: 'call', amount: null },
            after: { action: 'raise', amount: 600 },
            changed: true,
            elapsedMs: 1,
          },
        ],
        finalAction: { action: 'raise', amount: 600 },
      },
    }) as unknown as HorseDecision;
    const before = JSON.stringify(decision);
    const core = buildHorseDecisionRecordCore(decision, {
      evSites: [
        {
          site: 'ev_spot_turn',
          candidates: [
            { action: 'fold', amount: null, ev: 0 },
            { action: 'call', amount: null, ev: 12.345 },
            { action: 'raise', amount: 600, ev: 20.5 },
            { action: 'raise', amount: 900, ev: 25 },
          ],
        },
      ],
    });
    expect(JSON.stringify(decision)).toBe(before);
    expect(core.r).toBe('node:corrective_policy');
    expect(core.ev).toEqual([{ k: 'ev_spot_turn', u: 'chips', c: 20.5, b: 25, ba: 'raise' }]);
  });

  it('A. the table notes the record after acceptance, by a statement whose result is not read', () => {
    const turns = code('engine/ServerTableEngineTurns.ts');
    const at = turns.indexOf('noteHorseDecisionRecord(\n');
    expect(at).toBeGreaterThan(0);
    expect(turns.indexOf('noteHorseDecisionRecord(')).toBe(
      turns.lastIndexOf('noteHorseDecisionRecord(')
    );
    // after the accepted action is resolved, guarded by `applied`, never assigned or awaited
    expect(turns.lastIndexOf('if (applied && acceptedActions.length === 1) {', at)).toBeGreaterThan(
      0
    );
    expect(turns.slice(at - 40, at)).toMatch(/if \(applied\)\s*$/);
    expect(turns.slice(at - 40, at)).not.toMatch(/=\s*$|await\s*$|return\s*$/);
    // the ordinal is a length read taken before the action is attempted
    expect(turns).toContain('const recordOrdinal = this.currentHandActions.length;');
    // the decision path never knows the record exists
    for (const f of ['engine/HorseLogic.ts', 'engine/HorseMind.ts', 'engine/HorsePreflop.ts'])
      expect(code(f)).not.toMatch(
        /HorseDecisionRecord\b|HorseDecisionRecord\.js|\bdecisionRecord\b|noteDecisionEvSite|decisionEvSitesSoFar/
      );
    // the worker builds it from the final decision; nothing in the worker reads it back
    const worker = code('engine/horseDecision/workerRuntime.ts');
    expect(worker.match(/buildHorseDecisionRecordCore\(/g)).toHaveLength(2);
    expect(worker).not.toMatch(/decisionRecord\.(r|rt|ev)\b/);
  });

  it('B. no card can reach a stored row, whatever the decision carries (fails if one does)', () => {
    enableBrainTelemetry();
    const planted = withDecisionFireScope(() => {
      noteDecisionRuleReceipt('As', { action: 'call' }, { action: 'fold' });
      noteDecisionRuleReceipt('omahaFacingBetEv', { action: 'call' }, { action: 'fold' });
      noteDecisionSource('KdQh');
      noteDecisionSource('v57_barrel_intent_roll');
      const d = {
        action: 'fold',
        thinkTime: 900,
        preflopAuthority: {
          version: 1,
          scope: 'reference_preflop',
          events: [{ branch: 'Jc Th' }],
          context: {},
          intent: { a: 'fold', receipt: '9s' },
          referenceAction: 'fold',
        },
        // a person's unshown cards planted everywhere a string can go
        holeCards: PERSON_CARDS,
        opponentCards: { [PERSON]: ['As', 'Kd'] },
        omahaMathCore: {
          applied: false,
          core: {
            evs: [
              { action: 'AsKd', amount: null, ev: 1 },
              { action: 'fold', ev: 0 },
            ],
          },
        },
      } as unknown as HorseDecision;
      return buildHorseDecisionRecordCore(d, {
        ruleReceipts: [
          {
            receipt: 'As',
            before: { action: 'call', amount: null },
            after: { action: 'fold', amount: null },
          },
          {
            receipt: 'omahaFacingBetEv',
            before: { action: 'call', amount: null },
            after: { action: 'fold', amount: null },
          },
        ],
        tournamentNote: {
          sources: ['KdQh', 'v57_barrel_intent_roll'],
          bubbleFactor: null,
          bubbleRiskChips: null,
        },
        evSites: [{ site: 'Qh', candidates: [{ action: 'fold', amount: null, ev: 0 }] }],
      });
    }).value;
    const list: PendingHorseDecisionRecord[] = [];
    noteHorseDecisionRecord(list, HORSE, planted, {
      seat: 2,
      actionOrdinal: 9,
      executed: 'fold',
      decided: 'fold',
      optionReceipts: [
        { option: 'AsKd', before: 'call', after: 'fold' },
        { option: 'omahaFacingBetEv', before: 'call', after: 'fold' },
      ],
    });
    // a forged entry straight into the hand's list (a defective caller) is rebuilt and cleaned too
    list.push({
      userId: HORSE2,
      entry: {
        o: 11,
        s: 4,
        a: 'call',
        r: 'As',
        rt: ['pf_branch:Kd', 'Qh', ...PERSON_CARDS],
        op: ['Jc:call>fold'],
        ev: [{ k: 'Th', u: 'chips', c: 1, b: 2, ba: 'fold' }],
      } as never,
    });
    const row = horseDecisionRecordRow(HAND, META, list, ROSTER);
    expect(row).not.toBeNull();
    const text = JSON.stringify(row);
    expect(CARD_ANYWHERE.test(text)).toBe(false);
    for (const card of PERSON_CARDS) expect(text).not.toContain(`"${card}`);
    expect(horseDecisionTextHasCard(text)).toBe(false);
    // the planted values really were cards (the check above can fail)
    expect(horseDecisionTextHasCard(JSON.stringify(PERSON_CARDS))).toBe(true);
    expect(horseDecisionTextHasCard('pf_branch:Jc Th')).toBe(true);
    // what survives is the honest part of the record
    expect((row!.decisions[0] as HorseDecisionRecordEntry).r).toBe('rule:omahaFacingBetEv');
    expect((row!.decisions[0] as HorseDecisionRecordEntry).op).toEqual([
      'omahaFacingBetEv:call>fold',
    ]);
    expect((row!.decisions[1] as HorseDecisionRecordEntry).r).toBe('unrecorded');
    expect((row!.decisions[1] as HorseDecisionRecordEntry).rt).toBeUndefined();
    expect(text).not.toContain(HORSE);
    expect(text).not.toContain(PERSON);
  });

  it('B. a person is never recorded; an unknown roster keeps nothing', () => {
    const list: PendingHorseDecisionRecord[] = [];
    noteHorseDecisionRecord(
      list,
      PERSON,
      { r: 'reference' },
      { seat: 1, actionOrdinal: 4, executed: 'call' }
    );
    noteHorseDecisionRecord(
      list,
      HORSE,
      { r: 'reference' },
      { seat: 2, actionOrdinal: 5, executed: 'fold' }
    );
    const row = horseDecisionRecordRow(HAND, META, list, ROSTER);
    expect(row!.decisions).toEqual([{ o: 5, s: 2, a: 'fold', r: 'reference' }]);
    expect(horseDecisionRecordRow(HAND, META, list, undefined)).toBeNull();
    expect(
      horseDecisionRecordRow(HAND, META, list, [{ userId: HORSE, isHorse: false }])
    ).toBeNull();
    // only a person's decision: no row at all
    expect(horseDecisionRecordRow(HAND, META, [list[0]], ROSTER)).toBeNull();
  });

  it('B. labels come from a closed alphabet and never read as cards', () => {
    expect(horseDecisionRecordLabel('rule:omahaFacingBetEv')).toBe('rule:omahaFacingBetEv');
    expect(horseDecisionRecordLabel('t6:chart_open_jam:chart_return')).toBe(
      't6:chart_open_jam:chart_return'
    );
    for (const bad of [
      'As',
      'AsKd',
      'x:Kd',
      'pf_branch:9s',
      'a b',
      'Rule',
      '',
      'x'.repeat(200),
      'x"y',
    ])
      expect(horseDecisionRecordLabel(bad)).toBeNull();
  });

  it('C. garbage never throws, the hand list is bounded, a replayed ordinal is kept once', () => {
    const list: PendingHorseDecisionRecord[] = [];
    for (const junk of [
      null,
      undefined,
      1,
      'x',
      [],
      { r: 5 },
      { r: 'ok', ev: 'no', rt: [1, null] },
    ])
      expect(() =>
        noteHorseDecisionRecord(list, HORSE, junk, { seat: 1, actionOrdinal: 1, executed: 'call' })
      ).not.toThrow();
    expect(() => noteHorseDecisionRecord(null as never, HORSE, {}, {} as never)).not.toThrow();
    expect(
      horseDecisionRecordEntry({ r: 'reference' }, { seat: 99, actionOrdinal: 1, executed: 'call' })
    ).toBeNull();
    expect(
      horseDecisionRecordEntry({ r: 'reference' }, { seat: 1, actionOrdinal: -1, executed: 'call' })
    ).toBeNull();
    expect(
      horseDecisionRecordEntry({ r: 'reference' }, { seat: 1, actionOrdinal: 1, executed: 'muck' })
    ).toBeNull();
    const big: PendingHorseDecisionRecord[] = [];
    for (let i = 0; i < HORSE_DECISION_RECORDS_PER_HAND_MAX + 50; i++)
      noteHorseDecisionRecord(
        big,
        HORSE,
        { r: 'reference' },
        { seat: 1, actionOrdinal: i, executed: 'fold' }
      );
    expect(big.length).toBe(HORSE_DECISION_RECORDS_PER_HAND_MAX);
    const twice = horseDecisionRecordRow(HAND, META, [...list, ...list], ROSTER);
    expect(new Set(twice!.decisions.map((d) => (d as HorseDecisionRecordEntry).o)).size).toBe(
      twice!.decisions.length
    );
    expect(buildHorseDecisionRecordCore(null as never)).toEqual({ r: 'unrecorded' });
  });

  it('C. the EV entry prices the chosen action and the best other one', () => {
    expect(
      horseDecisionEvEntry(
        'river_call',
        'chips',
        [
          { action: 'fold', ev: 0 },
          { action: 'call', ev: -3.456 },
        ],
        { action: 'call' }
      )
    ).toEqual({ k: 'river_call', u: 'chips', c: -3.46, b: 0, ba: 'fold' });
    // an all-in priced as the largest wager
    expect(
      horseDecisionEvEntry(
        'ev_spot_flop',
        'chips',
        [
          { action: 'check', ev: 1 },
          { action: 'bet', amount: 300, ev: 4 },
          { action: 'bet', amount: 5000, ev: 6 },
        ],
        { action: 'all_in', amount: 5000 }
      )
    ).toEqual({ k: 'ev_spot_flop', u: 'chips', c: 6, b: 4, ba: 'bet' });
    // a site that did not price the chosen action says so (c null) and still names the best priced one
    expect(
      horseDecisionEvEntry('ev_spot_flop', 'chips', [{ action: 'check', ev: 1 }], {
        action: 'fold',
      })
    ).toEqual({ k: 'ev_spot_flop', u: 'chips', c: null, b: 1, ba: 'check' });
  });

  it('E. the fold that ends the hand keeps its record (the hand list is handed over, never copied at settlement)', () => {
    // The table settles a hand-ending fold inside the accepting call, before the turn loop notes that decision.
    // 2026-12-16: 145 of 152 hand-ending postflop Horse folds in cash hands with a person had no record, because
    // settlement copied the list before the note. The list itself must travel to the writer.
    const settle = code('engine/ServerTableEngineSettlement.ts');
    expect(settle).toContain('horseDecisionRecords: this.currentHandHorseDecisionRecords,');
    expect(settle.match(/this\.currentHandHorseDecisionRecords\b/g)).toHaveLength(1);
    expect(settle).not.toMatch(/\[\.\.\.this\.currentHandHorseDecisionRecords\]/);
    expect(settle).not.toMatch(/currentHandHorseDecisionRecords\.(slice|map|concat|filter)\(/);
    expect(settle).toContain('horseDecisionRecords: snap.horseDecisionRecords,');
    // the next deal starts a NEW list (never clears the old one in place), so a settled hand's list is its own
    const deal = code('engine/ServerTableEngineDealing.ts');
    expect(deal).toContain('this.currentHandHorseDecisionRecords = [];');
    expect(deal).not.toMatch(/currentHandHorseDecisionRecords\.(length\s*=|splice\()/);
    // the writer is reached, and the list's length read, only after the hand's commit
    const save = code('services/supabase/handHistory.ts');
    expect(save).toContain('inserted.settlementCommitted && params.horseDecisionRecords?.length');
    // behaviour: a record noted after settlement took the list is in what the writer is given
    const list: PendingHorseDecisionRecord[] = [];
    const snap = { horseDecisionRecords: Array.isArray(list) ? list : undefined };
    noteHorseDecisionRecord(list, 'horse-1', undefined, {
      seat: 2,
      actionOrdinal: 13,
      executed: 'fold',
      decided: 'fold',
      fallback: false,
    });
    expect(snap.horseDecisionRecords).toHaveLength(1);
    const nextHand: PendingHorseDecisionRecord[] = [];
    expect(nextHand).not.toBe(snap.horseDecisionRecords);
  });

  it('D. written after the commit, never awaited, by its own writer', () => {
    const save = code('services/supabase/handHistory.ts');
    const call = save.indexOf('void writeHorseDecisionRecords(');
    expect(call).toBeGreaterThan(0);
    expect(save.slice(call - 160, call)).toContain('inserted.settlementCommitted');
    expect(save).not.toMatch(/await\s+writeHorseDecisionRecords/);
    const lightning = code('lightning/LightningHandHost.ts');
    expect(lightning).toContain('void writeHorseDecisionRecords(');
    expect(lightning).not.toMatch(/await\s+writeHorseDecisionRecords/);
    expect(lightning.indexOf('void writeHorseDecisionRecords(')).toBeGreaterThan(
      lightning.indexOf('void writeHorseHandReceiptPointers(')
    );
  });
});

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object') {
    Object.freeze(o);
    for (const v of Object.values(o as Record<string, unknown>)) deepFreeze(v);
  }
  return o;
}
