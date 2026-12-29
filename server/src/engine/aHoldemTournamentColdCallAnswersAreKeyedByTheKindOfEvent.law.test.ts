/**
 * LAW (PLO lead-28 worker item13v2-28, 2026-12-27; bars lane item13b28/v2/BARS.md d9eedfe86aa9): THE COLD-CALL PRICE
 * READS WHAT THE PLAYERS BEHIND DO FROM THE TABLE OF THE EVENT'S KIND, AND IS OTHERWISE THE ONE-OWNER PRICE
 * (holdemTournamentColdCallAnswersAreKeyedByTheKindOfEvent, default OFF; the next version of
 * holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead; wired in HorseLogic.ts: coldCallGivesWay,
 * coldCallOwnsTheHeadChartCall, coldCallEventKind, holdemColdCallBehindPrice; the table is
 * HorseHoldemTournamentColdCallBehindByEventKind.data.ts).
 *
 * Why it exists: the one-owner option's table of how players behind answer a called all in has no key for the kind of
 * event. Since the knockout-head option went on Horses behind come in about 1.5 times as often as it says in bounty
 * events and as often as it says in other events (docs/horse-root-causes.d/the-cold-call-table-has-no-key-for-the-kind-of-event.md).
 *
 * What is held: off is off; on, it decides alike whatever the one-owner option, its scope and the predecessor say; the
 * table read is the one of the event's kind (the three public flags, nothing else); it only turns a call into the fold,
 * with its own receipts; one answer over 16 seeds wherever the option-off arm has one; the pair with the knockout option
 * has one owner on every seed (B14L, with this option in the one-owner option's place); its cost; its pre-emption record.
 * The companion law (aHoldemTournamentColdCallAnswersKeyedWithTheOldTableIsTheOneOwnerPrice) holds that with the old table
 * in both kinds it IS the one-owner price, so every difference from it is the table's.
 *
 * Inputs: see the test support beside this file (recorded real nodes; the one-owner law's builder). On the code before
 * this option nothing reads it: the first test and every "not vacuous" count below fail there.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
// @reads-docs: docs/horse-option-preemption.json
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  holdemColdCallBehindPrice,
  holdemColdCallBehindRead,
  holdemExactHeadOfLastDecision,
} from './HorseLogic.js';
import { COLD_CALL_ANSWERS } from './HorseHoldemTournamentColdCallBehind.data.js';
import {
  COLD_CALL_ANSWERS_BY_EVENT_KIND,
  COLD_CALL_BY_EVENT_KIND_FIT_FROM,
  COLD_CALL_BY_EVENT_KIND_FIT_TO,
} from './HorseHoldemTournamentColdCallBehindByEventKind.data.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { OPTION_COST_LAWS } from './HorseOptionCostProof.js';
import { HAND_OPTION_RECEIPT_OPTIONS } from './HorseHandOptionReceipts.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { functionText } from '../testing/horseOptionDecisionChains.js';
import {
  pairViolationsPerSeed,
  type PairAnswer,
  type PairSeedRow,
} from '../testing/optionPairPerSeed.js';
import {
  CLASSES,
  KO,
  NEW,
  OLD,
  OPT,
  PLAIN,
  PRIZE,
  REPO,
  SCOPE,
  SEEDS,
  allStates,
  baseOpts,
  bountyEvent,
  built,
  builtBounty,
  builtPlain,
  decide as decideWith,
  realStates,
  type Run,
  type State,
} from './aHoldemTournamentColdCallAnswersAreKeyedByTheKindOfEvent.test-support.js';

const KEYED = /^holdem_tournament_cold_call_keyed_/;
const OTHER_COLD_CALL = /^holdem_tournament_cold_call_(one_owner|behind)_/;
const FOLDS = [
  'holdem_tournament_cold_call_keyed_fold',
  'holdem_tournament_cold_call_keyed_head_call_fold',
];
let BASE: Record<string, unknown> = {};
beforeAll(async () => {
  BASE = await baseOpts();
});
const decide = (st: State, opts: Record<string, unknown>, seed: number, base = BASE): Run =>
  decideWith(st, opts, seed, base);
const same = (a: Run, b: Run) => {
  expect(a.answer).toBe(b.answer);
  expect(a.fires).toEqual(b.fires);
  expect(a.next).toBe(b.next);
  expect(a.note).toBe(b.note);
};
const kindOf = (st: State): 'bounty' | 'other' => (bountyEvent(st) ? 'bounty' : 'other');

describe("LAW: the cold-call price reads the players behind from the table of the event's kind", () => {
  it('ships dark, with its two per-hand rule receipts, its cost law and a table of each kind fitted on the declared days', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(NEW);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(NEW);
    expect(OPTION_COST_LAWS[NEW]).toBe(
      'engine/aHoldemTournamentColdCallAnswersAreKeyedByTheKindOfEvent.law.test.ts'
    );
    expect(Object.keys(COLD_CALL_ANSWERS_BY_EVENT_KIND).sort()).toEqual(['bounty', 'other']);
    // the days the refit's declaration allows, and no other
    expect(COLD_CALL_BY_EVENT_KIND_FIT_FROM).toBe('2026-12-24 06:30:00');
    expect(COLD_CALL_BY_EVENT_KIND_FIT_TO).toBe('2026-12-27 06:00:00');
    for (const kind of ['bounty', 'other'] as const) {
      const table = COLD_CALL_ANSWERS_BY_EVENT_KIND[kind];
      expect(Object.keys(table).length, kind).toBeGreaterThanOrEqual(100);
      // the broadest cells are there, so the reader always finds an answer
      for (let e = 0; e <= 7; e++) expect(table[`*|*|${e}`], `${kind} *|*|${e}`).toBeDefined();
      for (const [k, c] of Object.entries(table)) {
        // each player once, 30 players a cell; rates are rates
        expect(c[6], `${kind} ${k}`).toBeGreaterThanOrEqual(30);
        expect(c[0] >= 0 && c[2] >= 0 && c[0] + c[2] <= 1 + 1e-9, `${kind} ${k}`).toBe(true);
        // the bands are not fitted: the v1 cell's of the same key, none where v1 holds no such cell
        const v1 = COLD_CALL_ANSWERS[k];
        expect([c[4], c[5]], `${kind} ${k}`).toEqual(
          v1 === undefined ? [null, null] : [v1[4], v1[5]]
        );
      }
    }
    const real = allStates();
    expect(real.filter(bountyEvent).length).toBeGreaterThanOrEqual(900);
    expect(real.filter((s) => !bountyEvent(s)).length).toBeGreaterThanOrEqual(600);
  });

  it('off is off: absent and false decide, fire and draw alike beside every arm of the older options; every decision of the repository', () => {
    const states = allStates();
    const absent: Record<string, unknown> = { ...BASE };
    delete absent[NEW];
    let compared = 0;
    for (const st of states)
      for (const seed of SEEDS)
        for (const arm of [
          {},
          { [KO]: true },
          { [KO]: true, [OPT]: true },
          { [KO]: true, [OPT]: true, [SCOPE]: true },
          { [KO]: true, [OLD]: true },
        ]) {
          const a = decide(st, arm, seed, absent);
          const off = decide(st, { ...arm, [NEW]: false }, seed);
          same(off, a);
          expect(off.fires.filter((f) => KEYED.test(f))).toEqual([]);
          compared++;
        }
    expect(compared).toBe(states.length * SEEDS.length * 5);
  }, 1_500_000);

  it('on, it decides alike whatever the one-owner option, its scope and the predecessor say: all 27 joint states of the three (each on, off or absent), with its own receipts only', () => {
    const states = allStates();
    const absent: Record<string, unknown> = { ...BASE };
    for (const k of [OPT, SCOPE, OLD]) delete absent[k];
    // every joint state of the three older switches but the one the comparison starts from (all three absent):
    // 3 x 3 x 3 - 1 = 26 (item13job28, 2026-12-27: before, each switch alone and two joint states only)
    const three = [undefined, true, false] as const;
    const others: Record<string, unknown>[] = [];
    for (const a of three)
      for (const b of three)
        for (const c of three) {
          const o: Record<string, unknown> = {};
          if (a !== undefined) o[OPT] = a;
          if (b !== undefined) o[SCOPE] = b;
          if (c !== undefined) o[OLD] = c;
          if (Object.keys(o).length > 0) others.push(o);
        }
    expect(others.length).toBe(26);
    expect(new Set(others.map((o) => JSON.stringify(o))).size).toBe(26);
    const acts = { bounty: 0, other: 0 };
    let compared = 0;
    for (const st of states)
      for (const seed of SEEDS) {
        const on = decide(st, { [KO]: true, [NEW]: true }, seed, absent);
        expect(on.fires.filter((f) => OTHER_COLD_CALL.test(f))).toEqual([]);
        for (const o of others) {
          same(decide(st, { [KO]: true, [NEW]: true, ...o }, seed, absent), on);
          compared++;
        }
        // not vacuous: it changes answers in both kinds of event
        if (on.answer !== decide(st, { [KO]: true }, seed).answer) acts[kindOf(st)]++;
      }
    console.info(
      `${states.length} decisions, ${compared} compared; on, it changes ${acts.bounty} answers in bounty events and ${acts.other} in other events`
    );
    expect(compared).toBe(states.length * SEEDS.length * others.length);
    expect(acts.bounty).toBeGreaterThan(0);
    expect(acts.other).toBeGreaterThan(0);
  }, 5_000_000);

  it('B8: with the knockout option on, one answer over 16 seeds wherever the option-off arm has one', () => {
    const seeds = Array.from({ length: 16 }, (_, i) => i + 1);
    const states = [
      ...builtBounty(),
      ...builtPlain(),
      ...allStates().filter((_, i) => i % 4 === 0),
    ];
    let oneAnswer = 0;
    let drawn = 0;
    for (const st of states) {
      const off = new Set(seeds.map((s) => decide(st, { [KO]: true }, s).answer));
      const on = new Set(seeds.map((s) => decide(st, { [KO]: true, [NEW]: true }, s).answer));
      if (off.size === 1) {
        expect(on.size).toBe(1);
        oneAnswer++;
      } else drawn++;
    }
    console.info(
      `${states.length} decisions: ${oneAnswer} with one option-off answer, ${drawn} drawn`
    );
    expect(oneAnswer).toBeGreaterThan(states.length / 2);
  }, 1_500_000);

  it('B14L: the pair with the knockout option, one seed at a time: 0 broken seeds in both kinds of event; with the hand-off taken out it breaks', () => {
    // bars item13b28/v2/BARS.md: B14L of coldcall29/BARS.md with this option in the one-owner option's place
    // (added by item13job28, 2026-12-27; the reading is the one-owner law's, src/testing/optionPairPerSeed.ts)
    const real = realStates();
    expect(real.length).toBeGreaterThanOrEqual(1500);
    const states = allStates();
    const pair = (run: Run): PairAnswer => {
      const i = run.answer.lastIndexOf(':');
      const amount = run.answer.slice(i + 1);
      return [run.answer.slice(0, i), amount === 'null' ? null : Number(amount)];
    };
    // the exact-head note is the last decision's: read it straight after the decision it belongs to
    const withHead = (st: State, opts: Record<string, unknown>, seed: number) => {
      const run = decide(st, opts, seed);
      const head = opts[KO] === true ? holdemExactHeadOfLastDecision() : null;
      const cold = JSON.parse(run.note) as { changed?: boolean } | null;
      return {
        answer: pair(run),
        coldChanged: opts[NEW] === true && cold?.changed === true,
        headCalls: head?.path === 'chart_call' && head.changed === true,
      };
    };
    let seeds = 0;
    const conflictSeeds = { bounty: 0, other: 0 };
    let onTableCall = 0;
    let withoutHandOff = 0;
    const broken: string[] = [];
    states.forEach((st, i) => {
      // what the price says of the state itself (no seed, no note): it folds the first call
      const read = holdemColdCallBehindRead(
        structuredClone(st).player as never,
        structuredClone(st).gs as never,
        { ...BASE, [NEW]: true } as never
      );
      const folds = read?.gives === true;
      const rows: PairSeedRow[] = [];
      const noHandOff: PairSeedRow[] = [];
      for (const seed of SEEDS) {
        const first = withHead(st, { [NEW]: true }, seed);
        const then = withHead(st, { [KO]: true }, seed);
        const both = withHead(st, { [KO]: true, [NEW]: true }, seed);
        // the conflict holds on this seed: the price folds the call and the exact-head chart would call the table's fold
        const conflict = folds && then.headCalls;
        const row = {
          seed,
          first: first.answer,
          then: then.answer,
          both: both.answer,
          // this option's own note of this seed says it changed the table's call
          firstPrices: conflict || first.coldChanged,
        };
        rows.push(row);
        if (conflict) conflictSeeds[kindOf(st)]++;
        if (first.coldChanged) onTableCall++;
        // the hand-off taken out: on a conflict seed the exact head's call stands
        noHandOff.push({ ...row, both: conflict ? then.answer : both.answer });
      }
      seeds += rows.length;
      for (const v of pairViolationsPerSeed(rows))
        broken.push(
          `state ${i} (${kindOf(st)}) seed ${v.seed}: both ${v.both} first ${v.first} then ${v.then} priced ${v.firstPrices}`
        );
      withoutHandOff += pairViolationsPerSeed(noHandOff).length;
    });
    console.info(
      `B14L: ${states.length} decisions (${real.length} recorded), ${seeds} seeds; conflict seeds ${conflictSeeds.bounty} in bounty events, ` +
        `${conflictSeeds.other} in other events; folded at the table's call ${onTableCall}; broken ${broken.length}; ` +
        `broken without the hand-off ${withoutHandOff}`
    );
    expect(broken).toEqual([]);
    expect(seeds).toBe(states.length * SEEDS.length);
    // not vacuous, and the law bites: the hand-off removed breaks the pair (the conflict needs a collectible head)
    expect(conflictSeeds.bounty).toBeGreaterThanOrEqual(30);
    expect(onTableCall).toBeGreaterThan(0);
    expect(withoutHandOff).toBeGreaterThan(0);
  }, 1_500_000);

  it('it only turns a call into the fold, each change with one of its two fold receipts, and its note names the table of the event', () => {
    const states = allStates();
    const changed = { bounty: 0, other: 0 };
    const handOffs = { bounty: 0, other: 0 };
    const noted = { bounty: 0, other: 0 };
    for (const st of states)
      for (const seed of SEEDS)
        for (const arm of [{ [KO]: true }, {}]) {
          const off = decide(st, arm, seed);
          const on = decide(st, { ...arm, [NEW]: true }, seed);
          const note = JSON.parse(on.note) as { table?: string; changed?: boolean } | null;
          const kind = kindOf(st);
          if (note !== null) {
            // the table read is the one of the event's kind, by the three public flags
            expect(note.table).toBe(kind);
            noted[kind]++;
          }
          const folds = on.fires.filter((f) => FOLDS.includes(f));
          if (on.answer === off.answer) {
            expect(folds).toEqual([]);
            continue;
          }
          // calling an all-in that covers the Horse's stack is emitted as all_in for the remaining stack
          const heroStack = (st.player as { stack: number }).stack;
          const toCall = (st.gs as { toCall?: number }).toCall ?? 0;
          const offIsCall =
            off.answer.startsWith('call') ||
            (off.answer.startsWith('all_in') && heroStack <= toCall);
          expect(offIsCall).toBe(true);
          expect(on.answer.startsWith('fold')).toBe(true);
          expect(folds.length).toBe(1);
          expect(note?.changed).toBe(true);
          changed[kind]++;
          if (folds[0] === FOLDS[1]) handOffs[kind]++;
        }
    console.info(
      `bounty events: ${changed.bounty} calls folded (${handOffs.bounty} at the hand-off), ${noted.bounty} notes; ` +
        `other events: ${changed.other} calls folded (${handOffs.other} at the hand-off), ${noted.other} notes`
    );
    expect(changed.bounty).toBeGreaterThan(0);
    expect(changed.other).toBeGreaterThan(0);
    expect(handOffs.bounty).toBeGreaterThan(0);
    expect(noted.bounty).toBeGreaterThan(0);
    expect(noted.other).toBeGreaterThan(0);
  }, 1_500_000);

  it("the price is the reader's own with the table of the event's kind, and the other kind's table gives another price (the flags choose, nothing else)", () => {
    let priced = 0;
    let differs = 0;
    const none = { isPko: false, isBounty: false, isMysteryBounty: false };
    const cases: [string, Record<string, unknown>, 'bounty' | 'other'][] = [
      ['a progressive knockout event', {}, 'bounty'],
      ['isBounty alone', { ...none, isBounty: true }, 'bounty'],
      ['isPko alone', { ...none, isPko: true }, 'bounty'],
      [
        'isMysteryBounty alone',
        { ...none, isMysteryBounty: true, mysteryBountyStage: 'active' },
        'bounty',
      ],
      ['no flag, the bounty figures left in', none, 'other'],
      ['no bounty at all', PLAIN, 'other'],
    ];
    for (const [name, extra, kind] of cases)
      for (const jam of [26_000, 28_000, 48_000])
        for (const h of CLASSES) {
          const st = built(h, jam, extra);
          expect(kindOf(st), name).toBe(kind);
          const read = holdemColdCallBehindRead(
            st.player as never,
            st.gs as never,
            {
              ...BASE,
              [NEW]: true,
            } as never
          );
          const own = holdemColdCallBehindPrice(
            st.player as never,
            st.gs as never,
            1,
            COLD_CALL_ANSWERS_BY_EVENT_KIND[kind]
          );
          const other = holdemColdCallBehindPrice(
            st.player as never,
            st.gs as never,
            1,
            COLD_CALL_ANSWERS_BY_EVENT_KIND[kind === 'bounty' ? 'other' : 'bounty']
          );
          if (read === null || read.price === 'unpriced') {
            expect(own === null || own === 'unpriced', name).toBe(true);
            continue;
          }
          expect(own, name).toEqual(read.price);
          priced++;
          if (other !== null && other !== 'unpriced' && other.ev !== read.price.ev) differs++;
        }
    console.info(
      `${priced} priced first calls; the other kind's table gives another price on ${differs}`
    );
    expect(priced).toBeGreaterThanOrEqual(100);
    expect(differs).toBeGreaterThan(priced / 2);
  }, 600_000);

  it('the prize price still owns a call it prices: there this option changes nothing', () => {
    let owned = 0;
    for (const st of [...builtBounty(), ...builtPlain()])
      for (const seed of SEEDS) {
        const off = decide(st, { [KO]: true, [PRIZE]: true }, seed);
        const on = decide(st, { [KO]: true, [PRIZE]: true, [NEW]: true }, seed);
        const note = JSON.parse(on.note) as { owned?: boolean } | null;
        if (note?.owned !== true) continue;
        owned++;
        expect(on.answer).toBe(off.answer);
        expect(on.fires.filter((f) => FOLDS.includes(f))).toEqual([]);
      }
    console.info(`the prize price owned ${owned} priced first calls`);
  }, 600_000);

  it('the decision reads the option at two places, the price and the hand-off, and the kind is the three public flags', () => {
    const file = 'server/src/engine/HorseLogic.ts';
    const src = readFileSync(join(REPO, file), 'utf8');
    expect(src.split(`opts.${NEW}`).length - 1).toBe(2);
    const flat = (x: string) => x.replace(/\s+/g, ' ');
    const gives = flat(functionText(file, src, 'coldCallGivesWay') ?? '');
    expect(gives).toContain(`const keyed = opts.${NEW} === true;`);
    expect(gives).toContain('COLD_CALL_ANSWERS_BY_EVENT_KIND[kind]');
    expect(gives).toContain(
      'const oneOwner = keyed || coldCallOneOwnerIsOn(gs, opts, probe === null);'
    );
    expect(flat(functionText(file, src, 'coldCallOwnsTheHeadChartCall') ?? '')).toContain(
      `opts.${NEW} !== true &&`
    );
    expect(flat(functionText(file, src, 'coldCallEventKind') ?? '')).toContain(
      "return t?.isPko === true || t?.isBounty === true || t?.isMysteryBounty === true ? 'bounty' : 'other';"
    );
  });

  it('B9: costs at most 1.5x the option-off decision, in bounty events and in others (src/testing/relativeCost.ts)', () => {
    const states = [
      ...CLASSES.map((h) => built(h, 48_000)),
      ...CLASSES.map((h) => built(h, 48_000, PLAIN)),
    ];
    const all = (opts: Record<string, unknown>) => () => {
      for (const st of states) decide(st, opts, 1);
    };
    const cost = measureRelativeCost(all({ [KO]: true, [NEW]: true }), all({ [KO]: true }), {
      warmupRounds: 3,
      rounds: 15,
    });
    console.info(`cost ratio ${cost.ratio.toFixed(3)}`);
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 600_000);

  it('B10: the pre-emption record holds its place in the step and both pairs, at the lines that decide them', () => {
    const rec = JSON.parse(
      readFileSync(join(REPO, 'docs/horse-option-preemption.json'), 'utf8')
    ) as {
      sameStepOrder: Record<string, { order: string[] }>;
      preemptions: {
        first: string;
        then: string;
        site: { file: string; function: string; text: string };
      }[];
    };
    const step =
      'server/src/engine/HorseLogic.ts#holdem_tournament_cold_call_behind_fold@holdem_tournament_cold_call_behind_fold';
    expect(rec.sameStepOrder[step]?.order).toEqual([NEW, OPT, OLD]);
    const mine = rec.preemptions.filter((e) => e.first === NEW || e.then === NEW);
    expect(mine.map((e) => `${e.first}>${e.then}`).sort()).toEqual(
      [`${PRIZE}>${NEW}`, `${NEW}>${KO}`].sort()
    );
    for (const e of mine) {
      const src = readFileSync(join(REPO, e.site.file), 'utf8');
      expect(functionText(e.site.file, src, e.site.function) ?? '', e.site.function).toContain(
        e.site.text
      );
    }
  });
});
