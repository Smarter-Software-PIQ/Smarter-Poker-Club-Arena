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
import { holdemColdCallBehindPrice, holdemColdCallBehindRead } from './HorseLogic.js';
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
  CLASSES,
  KO,
  NEW,
  OLD,
  OPT,
  PLAIN,
  PRIZE,
  REPO,
  SEEDS,
  allStates,
  baseOpts,
  bountyEvent,
  built,
  builtBounty,
  builtPlain,
  decide as decideWith,
  type Run,
  type State,
} from './aHoldemTournamentColdCallAnswersAreKeyedByTheKindOfEvent.test-support.js';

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
