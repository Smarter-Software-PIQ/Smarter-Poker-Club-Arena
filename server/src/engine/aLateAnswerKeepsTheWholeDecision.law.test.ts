/**
 * LAW: AN OPTION THAT ANSWERS AFTER THE DECISION IS COMPLETE HANDS BACK THE WHOLE DECISION, AND THE LIVE CLIENT CAN TELL
 * A TRUE LATE ANSWER FROM A FALSE ONE (PLO/NLH lane worker huopen3 for lead-28, 2026-12-28;
 * docs/horse-root-causes.d/a-late-answer-lost-the-decisions-record.md).
 *
 * Some options answer after the policy graph has sealed the decision's record. They handed back a bare action, or the old
 * record with a new action; the live client refuses both and the seat folds or checks. Now HorseLateAnswer.ts is the one
 * way back, and horseDecision/lateAnswer.ts the one way in. What holds:
 *   1. on real decisions of every option on the list: everything the decision carried without the option is still there,
 *      the change is written down, and both live receipt checks accept it;
 *   2. the decision BEFORE the late answer is what the unchanged receipt checks read: a fault in it is refused by its old
 *      name, and a decision without a late answer reaches them as the same object;
 *   3. planted faults are refused, each by its name: an unknown option, an option that is off, a broken chain, an illegal
 *      action, a wrong shape, an action changed with no late answer written;
 *      For each option, at each of the three live checks (late answers, receipt, reference route) its own decision is
 *      admitted and a broken twin of it refused;
 *   4. the decision record and the accepted witness keep the late answers, so a hand can be explained afterwards.
 *   5. after the last live check the phase receipts follow the late answer: the table neither withdraws a phase for the
 *      late action nor puts the old action back when an authority lapsed (found by gate3, 2026-12-28);
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { HorseDecision, SeatPlayer } from '../types.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';
import {
  HORSE_LATE_ANSWER_OPTIONS,
  handBackLateAnswer,
  type HorseLateAnswer,
  type HorseLateAnswerOption,
} from './HorseLateAnswer.js';
import {
  decisionBeforeLateAnswers,
  lateAnswerOptionGate,
  phaseReceiptsFollowLateAnswer,
} from './horseDecision/lateAnswer.js';
import { recheckHorsePhase8GuardBeforeAcceptance } from './HorsePhase8GuardAcceptance.js';
import { recheckHorsePhase14BeforeAcceptance } from './HorsePhase14Acceptance.js';
import { horseDecisionReceiptRefusal } from './horseDecision/responseValidation.js';
import { horsePhase6AttributionMismatch } from './HorsePhase6Attribution.js';
import { buildHorseDecisionRecordCore } from './HorseDecisionRecord.js';
import {
  NO_BOUNTY,
  buildSpot,
  repositoryPayoutLadder,
  uid,
} from './AShortStackJamPricesThePayJump.test-support.js';
import { cashJamSpot, setPublicVpip } from './HorseHoldemCashPreflopAllInCall.test-support.js';
import {
  BASE_DECISION_TIME_MS,
  BASE_MODS,
  BASE_STYLE,
  buildRaiseDefenceSpot,
  productionDecideOpts,
  type Act,
} from './HorseHoldemTournamentRaiseDefence.spots.js';

const BB = 100;
const SIX = [1, 2, 3, 4, 5, 6];
const HANDS = [
  'AcQd',
  'KcQc',
  '8c8d',
  'Ac5c',
  'Jc9d',
  '7c2d',
  'AcTd',
  '6c5c',
  'KcTd',
  '3c3d',
  'Ac9d',
  'Ac7c',
];
type Spot = { gs: HorseGameStateV2; player: SeatPlayer };
const six = (
  hero: number,
  bb: number,
  preflop: Act[],
  heroCards: string,
  playersLeft = 8,
  spotsPaid = 7,
  over: Record<number, number> = {}
): Spot =>
  buildRaiseDefenceSpot({
    seats: SIX,
    dealer: 1,
    hero,
    stacks: Object.fromEntries(SIX.map((s) => [s, (over[s] ?? bb) * BB])),
    preflop,
    ante: 'bba',
    playersLeft,
    spotsPaid,
    bb: BB,
    heroCards,
  });
const F = (s: number): Act => [s, 'fold', 0];
/** 'AcQd' as the class 'AQo'. */
const classOf = (h: string) =>
  h[0] === h[2] ? h[0] + h[2] : `${h[0]}${h[2]}${h[1] === h[3] ? 's' : 'o'}`;
/** An all-in of 8 big blinds on the money bubble (14 left, 13 paid); the Horse on the button, or closing in the big blind
 *  (the fields of aHoldemTournamentAllInCallIsPricedOnPrizeAndOverCalls.law.test.ts). */
const CHIPS: Record<number, number> = {
  1: 74_000,
  2: 69_000,
  3: 310_000,
  4: 126_000,
  5: 124_000,
  6: 48_000,
  7: 60_000,
  8: 90_000,
  9: 160_000,
};
const REMOTE = [900_000, 30_000, 25_000, 41_000, 22_000];
const bubble = (stacks: Record<number, number>) => ({
  ...NO_BOUNTY,
  playersLeft: Object.keys(stacks).length + REMOTE.length,
  spotsPaid: 13,
  inMoney: false,
  finalTable: false,
  nearBubble: true,
  payoutPct: repositoryPayoutLadder(86),
  stacks: [...Object.values(stacks), ...REMOTE].sort((a, b) => b - a),
  stackByUser: Object.fromEntries([
    ...Object.entries(stacks).map(([s, v]) => [uid(Number(s)), v]),
    ...REMOTE.map((v, i) => [`remote-${i}`, v]),
  ]),
  contextStatus: 'complete',
});
const BUBBLE = [
  { stacks: CHIPS, hero: 7, jammer: 6, tournament: bubble(CHIPS) },
  {
    stacks: { ...CHIPS, 9: 60_000 },
    hero: 9,
    jammer: 6,
    foldedAfterJam: [7, 8],
    tournament: bubble({ ...CHIPS, 9: 60_000 }),
  },
];
/** Real nodes of each option, the Horse's cards swept over HANDS. */
const NODES: Record<HorseLateAnswerOption, (hand: string) => Spot[]> = {
  holdemTournamentReraisedOpenerAllInIsRobustlyPriced: (h) =>
    [18, 24].map((d) =>
      six(6, d, [F(4), F(5), [6, 'raise', 220], F(1), F(2), [3, 'raise', 600]], h, 60, 9)
    ),
  holdemTournamentReraisedOpenerAllInIsPricedOnItsOwnTables: (h) =>
    [18, 24].map((d) =>
      six(6, d, [F(4), F(5), [6, 'raise', 220], F(1), F(2), [3, 'raise', 600]], h, 60, 9)
    ),
  holdemTournamentShortStackReshoveIsPricedWithOverCalls: (h) =>
    [12, 18].map((d) => six(1, d, [F(4), F(5), [6, 'raise', 220]], h, 60, 9)),
  holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls: (h) =>
    BUBBLE.map((spec) => {
      const { gs, hero } = buildSpot({ ...spec, hand: classOf(h) } as never);
      // this spot is typed, not captured: it carries the provenance of another hand
      delete (gs.tournament as { contextProvenance?: unknown }).contextProvenance;
      return { gs, player: hero } as unknown as Spot;
    }),
  holdemTournamentAllInCallFoldHoldsForPeopleAndForHorses: (h) =>
    BUBBLE.map((spec) => {
      const { gs, hero } = buildSpot({ ...spec, hand: classOf(h) } as never);
      // this spot is typed, not captured: it carries the provenance of another hand
      delete (gs.tournament as { contextProvenance?: unknown }).contextProvenance;
      return { gs, player: hero } as unknown as Spot;
    }),
  holdemCashPreflopAllInCallIsPriced: (h) =>
    [40, 70].map((jamBB) => cashJamSpot({ role: 'rejam', hero: h, jamBB, heroBB: 200 }) as Spot),
  horseBetsWhenEveryOpponentIsSatOut: (h) => {
    const spot = six(2, 16, [F(4), F(5), F(6), F(1)], h, 60, 9);
    for (const p of spot.gs.players) if (p.seat === 3) p.is_sitting_out = true;
    return [spot];
  },
  horseAllInOrFoldJamsWhenEveryOpponentIsSatOut: (h) => {
    const spot = six(2, 16, [F(4), F(5), F(6), F(1)], h, 60, 9);
    for (const p of spot.gs.players) if (p.seat === 3) p.is_sitting_out = true;
    spot.gs.allInOrFold = true;
    spot.gs.legalActions = ['fold', 'all_in'];
    return [spot];
  },
};

let PROD: Record<string, unknown> = {};
beforeAll(async () => {
  PROD = await productionDecideOpts();
});
afterEach(() => HorseMind.reset());

function decide(spot: Spot, extra: Record<string, unknown>) {
  const { gs, player } = structuredClone(spot);
  const opts = {
    ...PROD,
    ...extra,
    observeMind: false,
    decisionTimeMs: BASE_DECISION_TIME_MS,
  };
  HorseMind.reset();
  // the cash price reads the all-in player's public record: a loose one
  if (gs.gameMode === 'cash') setPublicVpip([{ size: 'full', hands: 60, vpip: 0.6 }]);
  seedFastRandom(1);
  return withFrozenDecisionClock(() =>
    HorseLogic.decide(player, gs, BASE_STYLE as never, BASE_MODS as never, opts as never)
  );
}
/** What the live client answers: the late answers, then the unchanged checks on the decision before them. */
function live(d: HorseDecision, spot: Spot, on: readonly string[]): string | null {
  const late = decisionBeforeLateAnswers(d, {
    player: spot.player,
    gameState: spot.gs,
    optionMayBeOn: (o) => on.includes(o),
  });
  return (
    late.refusal ??
    horseDecisionReceiptRefusal(late.decision, spot.gs.gameVariant, {
      player: spot.player,
      gameState: spot.gs,
    } as never) ??
    horsePhase6AttributionMismatch(d, {
      player: spot.player,
      gameState: spot.gs,
      opts: { ...PROD, ...Object.fromEntries(on.map((o) => [o, true])) },
    } as never)
  );
}
const WITHOUT = new Set(['action', 'amount', 'thinkTime', 'lateAnswers']);
const carried = (d: HorseDecision) =>
  JSON.parse(
    JSON.stringify(d, (k, v) => (k === 'elapsedMs' || k === 'latencyMs' ? undefined : v))
  ) as Record<string, unknown>;

interface Changed {
  option: HorseLateAnswerOption;
  spot: Spot;
  off: HorseDecision;
  on: HorseDecision;
}
/** The first decisions of an option that differ from the one without it. */
function changedBy(option: HorseLateAnswerOption, max = 4): Changed[] {
  const out: Changed[] = [];
  for (const h of HANDS)
    for (const spot of NODES[option](h)) {
      if (out.length >= max) return out;
      const off = decide(spot, { [option]: false });
      const on = decide(spot, { [option]: true });
      if (on.action !== off.action || on.amount !== off.amount) out.push({ option, spot, off, on });
    }
  return out;
}

describe('LAW: a late answer keeps the whole decision', () => {
  it.each([...HORSE_LATE_ANSWER_OPTIONS])(
    '%s: real changed decisions keep their record and pass both live checks',
    (option) => {
      const changed = changedBy(option);
      expect(changed.length).toBeGreaterThan(0);
      for (const { spot, off, on } of changed) {
        const a = carried(off);
        const b = carried(on);
        for (const k of Object.keys(a)) if (!WITHOUT.has(k)) expect([k, b[k]]).toEqual([k, a[k]]);
        expect(on.lateAnswers).toEqual([
          {
            version: 'horse-late-answer-v1',
            option,
            before: { action: off.action, amount: off.amount ?? null },
            after: { action: on.action, amount: on.amount ?? null },
          },
        ]);
        expect(live(on, spot, [option])).toBeNull();
        expect(live(off, spot, [])).toBeNull();
        // off at the client: refused by name
        expect(live(on, spot, [])).toBe('late_answer_option_off');
      }
    },
    120_000
  );

  it('each option at each of the three live checks: its own decision admitted, a broken twin of it refused', () => {
    // the true receipt of ANOTHER hand: well formed, and wrong only about this one
    const receiptOf = (o: HorseLateAnswerOption) =>
      changedBy(o, 1)[0].on.tournamentPreflopAttribution;
    const table: string[] = [];
    for (const option of HORSE_LATE_ANSWER_OPTIONS) {
      const [{ spot, off, on }] = changedBy(option, 1);
      const context = { player: spot.player, gameState: spot.gs };
      const checks = {
        late: (d: HorseDecision) =>
          decisionBeforeLateAnswers(d, { ...context, optionMayBeOn: (o) => o === option }).refusal,
        receipt: (d: HorseDecision) =>
          horseDecisionReceiptRefusal(
            decisionBeforeLateAnswers(d, { ...context, optionMayBeOn: (o) => o === option })
              .decision,
            spot.gs.gameVariant,
            context as never
          ),
        phase6: (d: HorseDecision) =>
          horsePhase6AttributionMismatch(d, {
            ...context,
            opts: { ...PROD, [option]: true },
          } as never),
      };
      const answered = { action: off.action, amount: off.amount ?? null };
      const other = receiptOf(
        option === 'holdemTournamentShortStackReshoveIsPricedWithOverCalls'
          ? 'horseBetsWhenEveryOpponentIsSatOut'
          : 'holdemTournamentShortStackReshoveIsPricedWithOverCalls'
      );
      expect([option, other !== undefined]).toEqual([option, true]);
      const twins = {
        // the row says another answer than the one returned
        late: { ...on, lateAnswers: [{ ...on.lateAnswers![0], after: answered }] },
        // the changed action with the old record and no row: what two of the options used to hand back
        receipt: { ...on, lateAnswers: undefined },
        phase6: { ...on, tournamentPreflopAttribution: other },
      } as Record<keyof typeof checks, HorseDecision>;
      const told = (['late', 'receipt', 'phase6'] as const).map((k) => {
        expect([option, k, checks[k](on)]).toEqual([option, k, null]);
        const refused = checks[k](twins[k]);
        expect([option, k, refused === null]).toEqual([option, k, false]);
        return `${k}: admitted, twin ${refused}`;
      });
      const say = (d: HorseDecision) => `${d.action}${d.amount == null ? '' : ` ${d.amount}`}`;
      table.push(`${option} | ${say(off)} -> ${say(on)} | ${told.join(' | ')}`);
    }
    console.info(table.join('\n'));
  }, 300_000);

  describe('the phase receipts follow the late answer, so the table does not withdraw their phase', () => {
    const option = 'horseBetsWhenEveryOpponentIsSatOut' as const;
    /** A decision whose every phase receipt was selected and says check, and the late bet over it. */
    const late = (): HorseDecision => {
      const pack = () => ({
        selection: 'selected',
        applied: true,
        finalAction: 'check',
        finalAmount: null,
        baselineAction: 'check',
        baselineAmount: null,
      });
      const phase8 = () => ({
        ...pack(),
        candidateAction: 'check',
        candidateAmount: null,
        authority: null,
      });
      const handed = {
        action: 'check',
        thinkTime: 5,
        plo4Policy: pack(),
        omahaVariantPolicy: pack(),
        remainingVariantPolicy: pack(),
        jointPolicy: pack(),
        tournamentPostflop: phase8(),
        tournamentCatastropheGuard: phase8(),
        correctivePolicy: {
          applied: true,
          domain: 'none',
          baseline: { action: 'check' },
          selected: { action: 'check' },
        },
      } as unknown as HorseDecision;
      return handBackLateAnswer(option, handed, { ...handed, action: 'bet', amount: 300 });
    };
    /** The table's reading (ServerTableEngineTurns.ts): a SELECTED receipt whose action is not the executed one. */
    const withdrawn = (d: HorseDecision): string[] => {
      const all = d as unknown as Record<string, Record<string, unknown>>;
      const out: string[] = [];
      for (const k of [
        'plo4Policy',
        'omahaVariantPolicy',
        'remainingVariantPolicy',
        'jointPolicy',
      ]) {
        const r = all[k];
        const matched = r.finalAction === d.action && r.finalAmount === (d.amount ?? null);
        if (r.selection === 'selected' && !matched) out.push(k);
      }
      for (const k of ['tournamentPostflop', 'tournamentCatastropheGuard']) {
        const r = all[k];
        const matched = (r.applied ? r.candidateAction : r.baselineAction) === d.action;
        if (r.selection === 'selected' && !matched) out.push(k);
      }
      return out;
    };
    const postflop = { gameState: { gameMode: 'cash' }, player: {} } as never;

    it('left alone, all six would be withdrawn; after the receipts follow, none', () => {
      const d = late();
      expect(withdrawn(d)).toHaveLength(6);
      phaseReceiptsFollowLateAnswer(d);
      expect(withdrawn(d)).toEqual([]);
      expect([d.action, d.amount]).toEqual(['bet', 300]);
      expect(d.jointPolicy).toMatchObject({
        selection: 'shadow_change',
        applied: false,
        finalAction: 'bet',
        finalAmount: 300,
      });
    });

    it('an authority that lapsed at the last moment does not put the old action back', () => {
      // control: without the step both rechecks return the check
      expect(recheckHorsePhase8GuardBeforeAcceptance(late(), postflop).action).toBe('check');
      expect(recheckHorsePhase14BeforeAcceptance(late()).action).toBe('check');
      const d = late();
      phaseReceiptsFollowLateAnswer(d);
      expect(recheckHorsePhase8GuardBeforeAcceptance(d, postflop)).toBe(d);
      expect(recheckHorsePhase14BeforeAcceptance(d)).toBe(d);
      // the table's own rechecks of the other five ask `applied` first
      const table = readFileSync(new URL('./ServerTableEngineTurns.ts', import.meta.url), 'utf8');
      for (const ledger of ['postflop', 'plo4', 'omaha', 'remaining', 'joint'])
        expect(table).toContain(`if (${ledger}Ledger?.applied) {`);
    });

    it('a decision without a late answer is left exactly as it was', () => {
      const d = { ...late(), lateAnswers: undefined } as HorseDecision;
      const before = structuredClone(d);
      phaseReceiptsFollowLateAnswer(d);
      expect(d).toEqual(before);
    });

    it('the live client does it after its last check and right before the execution witness', () => {
      const client = readFileSync(new URL('./horseDecision/client.ts', import.meta.url), 'utf8');
      const at = client.indexOf('phaseReceiptsFollowLateAnswer(message.decision);');
      expect(at).toBeGreaterThan(client.indexOf('const phase7Mismatch = '));
      expect(client.slice(at)).toMatch(
        /^phaseReceiptsFollowLateAnswer\(message\.decision\);\s*const witness = createHorseExecutionWitness\(/
      );
      const accepted = client.slice(
        at,
        client.indexOf('message.decision.executionWitness = witness;', at)
      );
      expect(accepted).not.toContain('this.refuseDecision(');
    });
  });

  it('a decision without a late answer is the same object, and the option may not be read as on from nothing', () => {
    const spot = NODES.holdemTournamentShortStackReshoveIsPricedWithOverCalls('AcQd')[0];
    const d = decide(spot, {});
    const ctx = { player: spot.player, gameState: spot.gs, optionMayBeOn: () => false };
    expect(d.lateAnswers).toBeUndefined();
    expect(decisionBeforeLateAnswers(d, ctx)).toEqual({ decision: d, refusal: null });
    expect(decisionBeforeLateAnswers(d, ctx).decision).toBe(d);
    const name = HORSE_LATE_ANSWER_OPTIONS[0];
    expect(lateAnswerOptionGate(undefined, null)(name)).toBe(false);
    expect(lateAnswerOptionGate({ [name]: 'true' }, null)(name)).toBe(false);
    expect(lateAnswerOptionGate({ [name]: true }, null)(name)).toBe(true);
  });

  it('planted faults are refused, each by its name', () => {
    const option = 'horseBetsWhenEveryOpponentIsSatOut';
    const [{ spot, on }] = changedBy(option, 1);
    const row = on.lateAnswers![0];
    const plant = (over: Partial<HorseDecision>, on1: readonly string[] = [option]) =>
      live({ ...structuredClone(on), ...over }, spot, on1);
    const rows = (r: Partial<Record<keyof HorseLateAnswer, unknown>>) => ({
      lateAnswers: [{ ...row, ...r }] as HorseLateAnswer[],
    });
    expect(plant({})).toBeNull();
    // an option nobody listed, even where the switch says it is on
    expect(plant(rows({ option: 'someOtherOption' }), [option, 'someOtherOption'])).toBe(
      'late_answer_unknown_option'
    );
    // the chain: it does not end at the returned action, does not join up, changes nothing, or names one option twice
    expect(plant({ action: 'all_in', amount: undefined })).toBe('late_answer_chain');
    expect(plant(rows({ before: row.after }))).toBe('late_answer_chain');
    expect(plant({ lateAnswers: [row, row] })).toBe('late_answer_chain');
    // it does not start where the graph ended: the old check, by its old name
    expect(plant(rows({ before: { action: 'check', amount: null } }))).toBe('policy_graph');
    // an action the hand does not offer, and a size outside the limits
    const max = spot.gs.maxRaiseTo as number;
    const act = (action: HorseDecision['action'], amount: number | null) =>
      plant({ action, amount: amount ?? undefined, ...rows({ after: { action, amount } }) });
    expect(act('check', null)).toBe('late_answer_illegal');
    expect(act('raise', max + 1)).toBe('late_answer_illegal');
    expect(act('raise', null)).toBe('late_answer_illegal');
    expect(act('call', 1e9)).toBe('late_answer_illegal');
    expect(act('all_in', 1e9)).toBe('late_answer_illegal');
    // a part of a chip, inside the limits: the table would refuse it, so it is refused here by its own name
    const min = spot.gs.minRaiseTo as number;
    const sized = row.after.action;
    expect(max).toBeGreaterThan(min + 2);
    for (const part of [min + 0.5, min + 1.25, max - 0.01])
      expect(act(sized, part), String(part)).toBe('late_answer_part_chip');
    expect(act(sized, min + 1)).toBeNull();
    // a wrong shape
    for (const bad of [
      { lateAnswers: [] },
      { lateAnswers: {} as never },
      rows({ version: 'v0' }),
      rows({ after: { action: 'raise' } }),
      { lateAnswers: [{ ...row, note: 'x' } as never] },
    ])
      expect(plant(bad)).toBe('late_answer_shape');
    // an action changed and nothing written: refused as before this file existed
    expect(plant({ lateAnswers: undefined })).toBe('policy_graph');
    // a fault in the decision BEFORE the late answer is still found by the unchanged checks
    expect(plant({ tournamentPreflopAttribution: undefined })).toBe('attribution_missing');
    expect(plant({ thinkTime: -1 })).toBe('decision_shape');
  });

  it('two options in one decision chain, and an unchanged answer writes nothing', () => {
    const handed = { action: 'call', amount: 200, thinkTime: 5, vpipFloorLimp: true } as const;
    const folded = handBackLateAnswer('holdemCashPreflopAllInCallIsPriced', handed, {
      action: 'fold',
      thinkTime: 7,
    });
    expect(folded).toMatchObject({ action: 'fold', thinkTime: 7, vpipFloorLimp: true });
    expect('amount' in folded).toBe(false);
    const jam = handBackLateAnswer('horseAllInOrFoldJamsWhenEveryOpponentIsSatOut', folded, {
      action: 'all_in',
      thinkTime: 7,
    });
    expect(jam.lateAnswers!.map((r) => [r.before.action, r.after.action])).toEqual([
      ['call', 'fold'],
      ['fold', 'all_in'],
    ]);
    expect(folded.lateAnswers).toHaveLength(1);
    expect(
      handBackLateAnswer('holdemCashPreflopAllInCallIsPriced', handed, {
        action: 'call',
        amount: 200,
        thinkTime: 9,
      })
    ).toBe(handed);
  });

  it('the decision record names the late answer as what decided', () => {
    const option = 'horseBetsWhenEveryOpponentIsSatOut';
    const [{ on }] = changedBy(option, 1);
    const entry = JSON.stringify(buildHorseDecisionRecordCore(on, {}));
    expect(entry).toContain(`late:${option}`);
  });

  it('the live client reads late answers first and hands the checks the decision before them; the witness keeps them', () => {
    const src = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
    const client = src('./horseDecision/client.ts');
    const at = client.indexOf('decisionBeforeLateAnswers(message.decision,');
    expect(at).toBeGreaterThan(0);
    expect(client.slice(at)).toMatch(
      /if \(beforeLate\.refusal !== null\) \{[\s\S]{0,400}?return;\s*\}\s*const receiptRefusal = horseDecisionReceiptRefusalForGates\(\s*beforeLate\.decision,/
    );
    expect(src('./HorseExecutionWitness.ts')).toContain('lateAnswers: decision.lateAnswers.map(');
    // every listed option is a declared one, and nobody hands back a late answer under a name typed elsewhere
    for (const option of HORSE_LATE_ANSWER_OPTIONS)
      expect(() => src(`./horseOptions/declared/${option}.json`)).not.toThrow();
  });
});
