/**
 * LAW (PLO lead-27 worker coldcall30, 2026-12-26): IN A HOLD'EM TOURNAMENT THE FIRST CALL OF A LONE FIRST-IN ALL IN WITH
 * PLAYERS BEHIND HAS ONE PRICED OWNER BESIDE THE KNOCKOUT HEAD, WHATEVER THE FIRST-CALLER TABLE DRAWS
 * (holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead, default OFF; successor of
 * holdemTournamentColdCallPricesThePlayersBehind; wired in HorseLogic.ts: coldCallGivesWay, coldCallOwnsTheHeadChartCall,
 * holdemExactHeadChartCall and the three older chart-call prices).
 *
 * Why it exists: the predecessor's second grade (2026-12-26) was NOT MET on determinism, 9 of 45,589 decisions. The
 * first-caller table answers by a seeded draw; the chip price with the players behind was wired to the CALL the table
 * drew, and holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole (ON since 2026-12-24) to the FOLD it drew. Where
 * the chip price folds the call and the exact head calls the fold, the draw chose the answer
 * (docs/horse-root-causes.d/the-first-call-had-two-priced-owners-and-the-tables-draw-chose.md). Each option's own law ran
 * its option alone and saw nothing.
 *
 * So every decision test here runs HorseLogic.decide with the knockout option ON, over 16 seeds, and the same readings
 * are run on the predecessor inside this law: they must FIND the draw and the broken seeds there, or this law is blind.
 *
 * Inputs: the regular pool per final chip is computed by the producer (TournamentBrainContext.finalPoolPerChipOfRow)
 * from an event's terms, never typed; the bounty block is the repository's test support; the recorded decisions are the
 * repository's real nodes as recorded (a recorded stage carries no pool figure, so the knockout head stands aside on
 * them: the built first calls are where the two prices meet). The live context builder itself (deriveContext) reads the
 * database and cannot be called here.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
// @reads-docs: docs/horse-option-preemption.json
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { holdemColdCallBehindRead } from './HorseLogic.js';
import { NO_BOUNTY } from './AShortStackJamPricesThePayJump.test-support.js';
import { liveFileHolding } from './testing/knockoutHeadSwitchStates.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { OPTION_COST_LAWS } from './HorseOptionCostProof.js';
import {
  HAND_OPTION_RECEIPT_OPTIONS,
  HAND_OPTION_RULE_RECEIPTS,
} from './HorseHandOptionReceipts.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { pairViolationsPerSeed, type PairSeedRow } from '../testing/optionPairPerSeed.js';
import {
  PREEMPTION_RECORD,
  functionText,
  type PreemptionRecord,
} from '../testing/horseOptionDecisionChains.js';
import {
  HERE,
  REPO,
  OPT,
  OLD,
  KO,
  PRIZE,
  FOLD,
  HEAD_FOLD,
  PAIR_SEEDS,
  FIXED_NOW_MS,
  STATED,
  LIVE,
  BASE,
  loadBase,
  decide,
  POOL_PER_CHIP,
  built,
  JAMS,
  CLASSES,
  builtStates,
  type State,
} from './aHoldemTournamentColdCallHasOneOwnerWithTheKnockoutHead.test-support.js';

beforeAll(loadBase);

describe('LAW: the first call of a lone first-in all in has one priced owner beside the knockout head', () => {
  it('ships dark, with its two per-hand rule receipts and its cost law', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(OPT);
    const ruleReceipts = HAND_OPTION_RULE_RECEIPTS as Record<string, string>;
    expect(ruleReceipts[FOLD]).toBe(OPT);
    expect(ruleReceipts[HEAD_FOLD]).toBe(OPT);
    expect(OPTION_COST_LAWS[OPT]).toBe(
      'engine/aHoldemTournamentColdCallHasOneOwnerWithTheKnockoutHead.law.test.ts'
    );
    // the pool figure the built events carry is the producer's, and it is a real figure
    expect(POOL_PER_CHIP()).toBeGreaterThan(0);
  });

  it("B14L: det28's 18 decisions of 2026-12-23 read broken on #14025's code and whole on the successor (answers and notes only)", () => {
    // before: the graded tree of #14025 (22bdf46c695), both options on; after: this option in its place (lane coldcall30/dev18)
    const rows = JSON.parse(
      readFileSync(
        join(HERE, 'aHoldemTournamentColdCallHasOneOwnerWithTheKnockoutHead.fixture.json'),
        'utf8'
      )
    ) as { decision: string; before: PairSeedRow[]; after: PairSeedRow[] }[];
    expect(rows).toHaveLength(18);
    let brokenSeeds = 0;
    for (const d of rows) {
      expect(d.before.map((r) => r.seed)).toEqual([1, 7, 42]);
      expect(d.after.map((r) => r.seed)).toEqual([1, 7, 42]);
      const before = pairViolationsPerSeed(d.before);
      expect(before.length, d.decision).toBeGreaterThan(0);
      brokenSeeds += before.length;
      // every broken seed is the one mechanism: the table drew the fold and the exact head called what the price folds
      for (const v of before) {
        expect(v.firstPrices).toBe(true);
        expect(v.first[0]).toBe('fold');
        expect(v.both[0]).toBe('call');
      }
      // the answer followed the draw
      expect(new Set(d.before.map((r) => r.both[0])).size, d.decision).toBe(2);
      expect(pairViolationsPerSeed(d.after), d.decision).toEqual([]);
      expect(new Set(d.after.map((r) => r.both[0])), d.decision).toEqual(new Set(['fold']));
    }
    expect(brokenSeeds).toBe(28);
  });

  it('it only turns a call into the fold; the hand-off carries its own receipt and the exact head writes no change', () => {
    let handOffs = 0;
    let tableFolds = 0;
    for (const st of builtStates())
      for (const seed of PAIR_SEEDS) {
        const off = decide(st, { [KO]: true }, seed);
        const on = decide(st, { [KO]: true, [OPT]: true }, seed);
        if (on.answer.join(':') === off.answer.join(':')) {
          expect(on.fires).not.toContain(FOLD);
          expect(on.fires).not.toContain(HEAD_FOLD);
          continue;
        }
        expect(off.answer[0]).toBe('call');
        expect(on.answer[0]).toBe('fold');
        expect(on.coldChanged).toBe(true);
        const change = /^holdem_tournament_exact_head_call_/;
        if (on.coldAsked === 'head_call') {
          handOffs++;
          expect(on.fires).toContain(HEAD_FOLD);
          expect(on.fires).not.toContain(FOLD);
          // the exact head priced it and would have called; its change receipt is not written for a fold
          expect(on.headCalls).toBe(true);
          expect(off.fires.some((f) => change.test(f))).toBe(true);
          expect(on.fires.some((f) => change.test(f))).toBe(false);
        } else {
          tableFolds++;
          expect(on.coldAsked).toBe('table_call');
          expect(on.fires).toContain(FOLD);
          expect(on.fires).not.toContain(HEAD_FOLD);
        }
      }
    expect(handOffs).toBeGreaterThan(0);
    expect(tableFolds).toBeGreaterThan(0);
  }, 600_000);

  it('the prize price still owns a call it prices: there this option stands aside, at either site', () => {
    // no head to win, entry closed, far from the money: the prize price prices the call
    // (aHoldemTournamentAllInCallPairHasOneOwnerPerSeed); in a bounty event it stands aside and this option decides
    const plain = {
      ...NO_BOUNTY,
      bountyByUser: {},
      playersLeft: 60,
      lateRegistrationOpen: false,
      reentryOpen: false,
    };
    const ownedOf = (st: State) => {
      const s = structuredClone(st);
      return (
        holdemColdCallBehindRead(
          s.player as never,
          s.gs as never,
          {
            ...BASE,
            [OPT]: true,
            [PRIZE]: true,
          } as never
        )?.owned === true
      );
    };
    let stoodAside = 0;
    let checked = 0;
    for (const st of [...CLASSES.map((h) => built(h, 48_000, plain, 90_000)), ...builtStates()])
      for (const seed of PAIR_SEEDS) {
        const both = decide(st, { [KO]: true, [OPT]: true, [PRIZE]: true }, seed);
        checked++;
        if (!ownedOf(st)) continue;
        // owned: no fold of this option's, at the table's call or at a head price's call; the prize price's answer stands
        stoodAside++;
        expect(both.coldChanged).toBe(false);
        expect(both.fires).not.toContain(FOLD);
        expect(both.fires).not.toContain(HEAD_FOLD);
        expect(both.answer).toEqual(decide(st, { [KO]: true, [PRIZE]: true }, seed).answer);
      }
    expect(checked).toBeGreaterThan(0);
    expect(stoodAside).toBeGreaterThan(0);
  }, 600_000);

  it("the stated switch states are the law's own: the live file holding every head owner on or off changes nothing", () => {
    const sample = JAMS.map((jam) => built('T5s', jam));
    for (const state of [true, false]) {
      const base = {
        ...liveFileHolding(LIVE, state),
        telemetry: true,
        observeMind: false,
        decisionTimeMs: FIXED_NOW_MS,
        ...STATED,
      };
      for (const st of sample)
        for (const seed of PAIR_SEEDS)
          for (const arm of [{ [KO]: true }, { [KO]: true, [OPT]: true }, { [OPT]: true }])
            expect(decide(st, arm, seed, base).answer).toEqual(decide(st, arm, seed).answer);
    }
  }, 600_000);

  it('B9: costs at most 1.5x the option-off decision measured relative to it (src/testing/relativeCost.ts)', () => {
    // where the hand-off is asked: the exact head on in both arms, both blinds behind
    const states = CLASSES.map((h) => built(h, 48_000));
    const all = (opts: Record<string, unknown>) => () => {
      for (const st of states) decide(st, opts, 1);
    };
    const cost = measureRelativeCost(all({ [KO]: true, [OPT]: true }), all({ [KO]: true }), {
      warmupRounds: 3,
      rounds: 15,
    });
    console.info(`B9: cost ratio ${cost.ratio.toFixed(3)}`);
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 600_000);

  it('B10: the pre-emption record holds the pair, and its site is the line that asks the hand-off', () => {
    const record = JSON.parse(
      readFileSync(join(REPO, PREEMPTION_RECORD), 'utf8')
    ) as PreemptionRecord;
    const pair = record.preemptions.filter((p) => p.first === OPT && p.then === KO);
    expect(pair).toHaveLength(1);
    const p = pair[0]!;
    expect(p.how).toBe('defers');
    expect(p.measuredAt).toBe('2026-12-26');
    expect(p.evidence).toMatch(/-1\.272/);
    expect(p.site?.function).toBe('holdemExactHeadChartCall');
    const src = readFileSync(join(REPO, p.site!.file), 'utf8');
    const flat = (x: string) => x.replace(/\s+/g, ' ');
    // the exact head and its three predecessors' chart calls each ask the one hand-off before taking the decision
    for (const fn of [
      'holdemExactHeadChartCall',
      'holdemDueHeadChartCall',
      'holdemPoolHeadChartCall',
      'holdemBountyHeadChartCall',
    ]) {
      const body = flat(functionText(p.site!.file, src, fn) ?? '');
      const ask = body.indexOf(flat(p.site!.text));
      expect(ask, fn).toBeGreaterThan(0);
      expect(body.indexOf('holdemAllInCallVerdictPending = priced;'), fn).toBeGreaterThan(ask);
    }
    // the prize price keeps its record for this option, as for the predecessor
    expect(record.preemptions.filter((x) => x.first === PRIZE && x.then === OPT)).toHaveLength(1);
    expect(record.preemptions.filter((x) => x.first === PRIZE && x.then === OLD)).toHaveLength(1);
  });
});
