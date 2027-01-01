/**
 * LAW: WHAT AN OPTION DECIDES BEFORE THE FLOP, THE ENGINE ACCEPTS (PLO/NLH lane worker huopen3 for lead-28, 2026-12-28;
 * docs/horse-root-causes.d/the-push-fold-line-asked-the-horses-own-stack-not-the-stack-in-play.md).
 *
 * A preflop decision carries the source route its reference answer came from, and the live client refuses a receipt
 * whose route the public state could not have produced; a refused decision folds the seat. An option that moves WHEN a
 * route is asked must move the gate with it. Nothing tested that: the option's own law asks HorseLogic.decide, the
 * flag-off check replays with the option OFF, and holdemTournamentHeadsUpPushFoldLineReadsTheStackInPlay came within a
 * switch of having 108 of 108 decisions refused.
 *
 * What holds, for every declared option that may act before the flop (horseOptions/declared, shadowStage.streets), on
 * one grid of real decisions (production's switch rows, the option on, its companions on):
 *   1. every decision passes the live client's receipt checks (the route, and the decision's own step record against its
 *      final action) and the replay's independent copy of the route rule. The options of KNOWN_REFUSED do not: they
 *      answer after the decision is complete and drop or contradict its record. That list may only shrink, and none of
 *      its options may have a switch row that is on or in shadow;
 *   2. the option changes at least one decision of the grid, so (1) is not vacuous. The options of NO_NODE_YET change
 *      none, and the list says why for each. A NEW preflop option with no node here is red, and the message says what to do.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { readFileSync, readdirSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';
import { horsePhase6AttributionMismatch } from './HorsePhase6Attribution.js';
import { decisionBeforeLateAnswers } from './horseDecision/lateAnswer.js';
import { horseDecisionReceiptRefusalForGates } from './horseDecision/responseValidation.js';
import { qualifyHorseDecisionIndependently } from './horseDecision/replay/independentQualification.js';
import {
  BASE_DECISION_TIME_MS,
  BASE_MODS,
  BASE_STYLE,
  buildRaiseDefenceSpot,
  productionDecideOpts,
  type RaiseDefenceSpotSpec,
} from './HorseHoldemTournamentRaiseDefence.spots.js';

const BB = 100;
type Node = Omit<RaiseDefenceSpotSpec, 'bb' | 'heroCards'> & { satOut?: number[] };
const even = (seats: number[], bb: number, over: Record<number, number> = {}) =>
  Object.fromEntries(seats.map((s) => [s, (over[s] ?? bb) * BB]));
const TWO = [1, 2];
const THREE = [1, 2, 3];
const SIX = [1, 2, 3, 4, 5, 6];
const node = (
  seats: number[],
  dealer: number,
  hero: number,
  stacks: Record<number, number>,
  preflop: Node['preflop'],
  ante: Node['ante'],
  playersLeft: number,
  spotsPaid: number
): Node => ({ seats, dealer, hero, stacks, preflop, ante, playersLeft, spotsPaid });

/** The grid. Heads-up both ways round, three- and six-handed; first in, facing an open, facing an all-in, re-raised. */
const NODES: Node[] = [
  ...(['none', 'bba'] as const).flatMap((ante) => [
    // first in with the bigger stack, the shorter, level
    node(TWO, 1, 1, even(TWO, 0, { 1: 30, 2: 10 }), [], ante, 2, 1),
    node(TWO, 1, 1, even(TWO, 0, { 1: 25, 2: 15 }), [], ante, 2, 1),
    node(TWO, 1, 1, even(TWO, 0, { 1: 10, 2: 30 }), [], ante, 2, 1),
    node(TWO, 1, 1, even(TWO, 20), [], ante, 2, 1),
    // the big blind facing a small open, and an all-in
    node(TWO, 2, 1, even(TWO, 0, { 1: 12, 2: 40 }), [[2, 'raise', 210]], ante, 2, 1),
    node(TWO, 2, 1, even(TWO, 0, { 1: 18, 2: 40 }), [[2, 'raise', 210]], ante, 2, 1),
    node(TWO, 2, 1, even(TWO, 0, { 1: 30, 2: 11 }), [[2, 'all_in', 0]], ante, 2, 1),
    // the opener re-raised
    node(
      TWO,
      1,
      1,
      even(TWO, 25),
      [
        [1, 'raise', 210],
        [2, 'all_in', 0],
      ],
      ante,
      2,
      1
    ),
  ]),
  // three-handed: the button and the small blind first in, a blind facing an open
  node(THREE, 1, 1, even(THREE, 12), [], 'bba', 3, 1),
  node(THREE, 1, 2, even(THREE, 14), [[1, 'fold', 0]], 'none', 3, 1),
  node(
    THREE,
    1,
    3,
    even(THREE, 16),
    [
      [1, 'raise', 210],
      [2, 'fold', 0],
    ],
    'bba',
    3,
    1
  ),
  // the small blind first in, the big blind a seat the engine is acting for
  {
    ...node(
      SIX,
      1,
      2,
      even(SIX, 16),
      [
        [4, 'fold', 0],
        [5, 'fold', 0],
        [6, 'fold', 0],
        [1, 'fold', 0],
      ],
      'bba',
      60,
      9
    ),
    satOut: [3],
  },
  // six-handed in a field: first in, facing one open, an all-in, a re-raise
  ...(
    [
      [60, 9],
      [8, 9],
    ] as const
  ).flatMap(([left, paid]) => [
    node(SIX, 1, 4, even(SIX, 9), [], 'bba', left, paid),
    node(
      SIX,
      1,
      1,
      even(SIX, 12),
      [
        [4, 'fold', 0],
        [5, 'fold', 0],
        [6, 'fold', 0],
      ],
      'bba',
      left,
      paid
    ),
    node(
      SIX,
      1,
      2,
      even(SIX, 11),
      [
        [4, 'fold', 0],
        [5, 'fold', 0],
        [6, 'fold', 0],
        [1, 'fold', 0],
      ],
      'bba',
      left,
      paid
    ),
    node(
      SIX,
      1,
      1,
      even(SIX, 18),
      [
        [4, 'fold', 0],
        [5, 'fold', 0],
        [6, 'raise', 220],
      ],
      'bba',
      left,
      paid
    ),
    node(
      SIX,
      1,
      3,
      even(SIX, 13),
      [
        [4, 'fold', 0],
        [5, 'fold', 0],
        [6, 'fold', 0],
        [1, 'raise', 220],
        [2, 'fold', 0],
      ],
      'bba',
      left,
      paid
    ),
    node(
      SIX,
      1,
      3,
      even(SIX, 24),
      [
        [4, 'raise', 220],
        [5, 'fold', 0],
        [6, 'fold', 0],
        [1, 'fold', 0],
        [2, 'fold', 0],
      ],
      'bba',
      left,
      paid
    ),
    node(
      SIX,
      1,
      1,
      even(SIX, 25, { 5: 12 }),
      [
        [4, 'fold', 0],
        [5, 'all_in', 0],
        [6, 'fold', 0],
      ],
      'bba',
      left,
      paid
    ),
    node(
      SIX,
      1,
      3,
      even(SIX, 25, { 1: 10 }),
      [
        [4, 'fold', 0],
        [5, 'fold', 0],
        [6, 'fold', 0],
        [1, 'all_in', 0],
        [2, 'fold', 0],
      ],
      'bba',
      left,
      paid
    ),
    node(
      SIX,
      1,
      6,
      even(SIX, 24),
      [
        [4, 'fold', 0],
        [5, 'fold', 0],
        [6, 'raise', 220],
        [1, 'fold', 0],
        [2, 'fold', 0],
        [3, 'raise', 600],
      ],
      'bba',
      left,
      paid
    ),
    node(
      SIX,
      1,
      6,
      even(SIX, 22),
      [
        [4, 'fold', 0],
        [5, 'fold', 0],
        [6, 'raise', 220],
        [1, 'fold', 0],
        [2, 'fold', 0],
        [3, 'all_in', 0],
      ],
      'bba',
      left,
      paid
    ),
  ]),
];
const HANDS = ['Kc3c', 'Ac3d', 'Jc9d', '7c2d', 'QcTc', '6c5c', 'AcQd', '8c8d', 'AcAd', 'Kc8d'];

const LISTS = JSON.parse(
  readFileSync(
    new URL('./everyPreflopOptionPassesTheRouteGates.lists.json', import.meta.url),
    'utf8'
  )
) as {
  /** Declared, may act before the flop, silent on this grid: why. */
  noNodeYet: Record<string, string>;
  knownRefused: Record<string, string>;
  /** Refused too, seen on other spots than this grid's; the switch tool refuses them as it refuses knownRefused. */
  refusedElsewhere: Record<string, string>;
  /** Accepted, but the decision loses its record; the switch tool refuses these as well. */
  recordLost: Record<string, string>;
};
/** Everything the switch tool gives no row (scripts/ops/horse-option-switch.mjs, check 11g). */
const BARRED: Record<string, string> = {
  ...LISTS.knownRefused,
  ...LISTS.refusedElsewhere,
  ...LISTS.recordLost,
};
/** Declared options that may act before the flop and change no decision of this grid yet, each with the reason. */
const NO_NODE_YET: ReadonlySet<string> = new Set(Object.keys(LISTS.noNodeYet));
/**
 * How many of them only say that no spot has been typed yet. A debt: it may fall, never rise (a new option gets a spot, or
 * a reason of its own). A reason that starts "grouped by its name, not read" is a guess from the name, not a review.
 */
const NOT_TYPED_YET_AT_MOST = 16;
/** Options whose decisions the live client would refuse, each with the reason. It may only shrink. */
const KNOWN_REFUSED: ReadonlySet<string> = new Set(Object.keys(LISTS.knownRefused));
/**
 * Options that explicitly stand aside (`HorseLogic.firstInShoveNearTheMoneyFactor` one-owner gate)
 * when a superseding owner is live in `docs/horse-option-switch-state.json`. Disabling active
 * superseding owners while testing the option keeps its route-gate check non-vacuous after a
 * successor goes ON, while coexistence with `PROD` untouched is also checked for zero refusals.
 */
const STANDS_ASIDE_WHEN_ON: Readonly<Record<string, readonly string[]>> = {
  holdemTournamentFirstInShoveNearTheMoneyWeighsThePrize: [
    'nashPushFoldIcm',
    'holdemTournamentAllInIsPricedOnPrizeAgainstThePlayersInvolved',
    'holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost',
    'holdemTournamentShortOpenShoveIsPricedAgainstTheSmallOpen',
    'holdemTournamentShortFirstInFoldIsPricedAgainstTheSmallOpen',
  ],
};
const SWITCH_ROWS = (
  JSON.parse(
    readFileSync(new URL('../../../docs/horse-option-switch-state.json', import.meta.url), 'utf8')
  ) as { rows: Record<string, { state: string }> }
).rows;

interface Declared {
  name: string;
  shadowStage?: { streets?: string[]; companions?: string[] };
}
const DIR = new URL('./horseOptions/declared/', import.meta.url);
const OPTIONS: Declared[] = readdirSync(DIR)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => JSON.parse(readFileSync(new URL(f, DIR), 'utf8')) as Declared & { schema?: string })
  .filter((d) => d.schema === 'horse-option-declaration/v1')
  // an option that does not say its streets may act before the flop
  .filter((d) => d.shadowStage?.streets === undefined || d.shadowStage.streets.includes('preflop'));

let PROD: Record<string, unknown> = {};
beforeAll(async () => {
  PROD = await productionDecideOpts();
});

function decide(n: Node, heroCards: string, extra: Record<string, unknown>) {
  const { gs, player } = buildRaiseDefenceSpot({ ...n, bb: BB, heroCards });
  for (const p of gs.players) if (n.satOut?.includes(p.seat)) p.is_sitting_out = true;
  const opts = {
    ...PROD,
    ...extra,
    observeMind: false,
    decisionTimeMs: BASE_DECISION_TIME_MS,
  } as never;
  const snapshot = { player: structuredClone(player), gameState: structuredClone(gs), opts };
  HorseMind.reset();
  seedFastRandom(1);
  const d = withFrozenDecisionClock(() =>
    HorseLogic.decide(player, gs, BASE_STYLE as never, BASE_MODS as never, opts)
  );
  const either = [false, true];
  // as the live client: an option that answered after the graph says so, and the checks read the decision before it
  const late = decisionBeforeLateAnswers(d, {
    player: snapshot.player,
    gameState: snapshot.gameState,
    optionMayBeOn: (o) => (opts as Record<string, unknown>)[o] === true,
  });
  const refused =
    late.refusal ??
    horsePhase6AttributionMismatch(d, snapshot as never) ??
    horseDecisionReceiptRefusalForGates(
      late.decision,
      gs.gameVariant,
      {
        player: snapshot.player,
        gameState: snapshot.gameState,
        omahaMathCore: false,
        oopReraiseRangeHolds: false,
        omahaNonNutRaiseInLightning: false,
      } as never,
      either,
      either
    );
  const replayed = qualifyHorseDecisionIndependently({
    ...snapshot,
    attribution: d.tournamentPreflopAttribution,
  } as never).route.status;
  return {
    answer: `${d.action} ${d.amount ?? ''}`,
    route: d.tournamentPreflopAttribution?.route,
    refused: refused ?? (replayed === 'agreed' ? null : `the replay copy ${replayed}`),
  };
}

describe('LAW: what an option decides before the flop, the engine accepts', () => {
  it('reads the declared options and the grid', () => {
    expect(OPTIONS.length).toBeGreaterThan(30);
    expect(NODES.length * HANDS.length).toBeGreaterThan(300);
    const names = new Set(OPTIONS.map((d) => d.name));
    const barred = Object.keys(BARRED);
    expect([...NO_NODE_YET, ...barred].filter((x) => !names.has(x))).toEqual([]);
    // a listed option says why it is listed
    for (const list of [LISTS.noNodeYet, BARRED])
      for (const [option, why] of Object.entries(list))
        expect([option, typeof why === 'string' && why.length > 20]).toEqual([option, true]);
    const untyped = Object.values(LISTS.noNodeYet).filter((why) => /not been typed yet/.test(why));
    expect(untyped.length).toBeLessThanOrEqual(NOT_TYPED_YET_AT_MOST);
    // an option the live client would refuse is not switched on, nor watched
    expect(barred.filter((x) => (SWITCH_ROWS[x]?.state ?? 'off') !== 'off')).toEqual([]);
  });

  it('every decision, with each option on, passes both route gates; each option changes one or is listed', () => {
    const refusals: string[] = [];
    const base = NODES.map((n) => HANDS.map((h) => decide(n, h, {})));
    base.forEach((row, i) =>
      row.forEach((r, j) => {
        if (r.refused) refusals.push(`no option: node ${i} ${HANDS[j]} ${r.route}: ${r.refused}`);
      })
    );
    const silent: string[] = [];
    const listedButActs: string[] = [];
    const listedButAccepted: string[] = [];
    for (const option of OPTIONS) {
      const companions = Object.fromEntries(
        (option.shadowStage?.companions ?? []).map((c) => [c, true])
      );
      const standAsideOwners = STANDS_ASIDE_WHEN_ON[option.name] ?? [];
      const hasStandAsideActive = standAsideOwners.some((o) => PROD[o] === true);
      const standAsideOff = Object.fromEntries(standAsideOwners.map((o) => [o, false]));
      // an option production already runs (or whose superseding owner is on) is compared with itself off
      const own =
        Object.keys(companions).length > 0 || hasStandAsideActive || PROD[option.name] === true;
      // an option that is silent on the grid is still run on a third of it: it may not be refused either
      const step = NO_NODE_YET.has(option.name) ? 3 : 1;
      const baseExtra = hasStandAsideActive ? { ...standAsideOff, ...companions } : companions;
      let changed = 0;
      let refusedHere = 0;
      NODES.forEach((n, i) =>
        HANDS.forEach((h, j) => {
          if ((i + j) % step !== 0) return;
          const on = decide(n, h, { ...baseExtra, [option.name]: true });
          const off = own ? decide(n, h, { ...baseExtra, [option.name]: false }) : base[i][j];
          if (on.answer !== off.answer || on.route !== off.route) changed++;
          if (hasStandAsideActive && (i + j) % 3 === 0) {
            const co = decide(n, h, { ...companions, [option.name]: true });
            if (co.refused && !KNOWN_REFUSED.has(option.name) && refusedHere <= 3) {
              refusedHere++;
              refusals.push(
                `${option.name} (coexisting): node ${i} ${h} ${co.answer} ${co.route}: ${co.refused}`
              );
            }
          }
          if (!on.refused) return;
          refusedHere++;
          if (!KNOWN_REFUSED.has(option.name) && refusedHere <= 3)
            refusals.push(`${option.name}: node ${i} ${h} ${on.answer} ${on.route}: ${on.refused}`);
        })
      );
      if (refusedHere === 0 && KNOWN_REFUSED.has(option.name)) listedButAccepted.push(option.name);
      if (changed === 0 && !NO_NODE_YET.has(option.name)) silent.push(option.name);
      if (changed > 0 && NO_NODE_YET.has(option.name)) listedButActs.push(option.name);
    }
    // one answer for all four, so a run shows everything that is wrong at once, each line saying what to do
    const LAW = 'server/src/engine/everyPreflopOptionPassesTheRouteGates.law.test.ts';
    const LIST = 'server/src/engine/everyPreflopOptionPassesTheRouteGates.lists.json';
    const wrong = [
      ...refusals.map(
        (x) =>
          `REFUSED LIVE: ${x}. The live client would throw this decision away and the seat would fold or check. ` +
          'If the option moved when a route is asked, move necessaryReferenceRouteGates (HorsePhase6Attribution.ts) with ' +
          'it, and the copy in horseDecision/replay/independentQualification.ts. Do not list it to get past this.'
      ),
      ...silent.map(
        (x) =>
          `NO SPOT: ${x} is declared, may act before the flop, and changes no decision of the grid, so nothing here says ` +
          `the live client accepts it. Do ONE of these. (1) Add a spot where it acts to NODES in ${LAW}. (2) If it never ` +
          `acts before the flop, say so in server/src/engine/horseOptions/declared/${x}.json: "shadowStage": { "streets": ` +
          `["flop", "turn", "river"] } (the streets it does act on). (3) If no spot can be typed yet, add this line to ` +
          `"noNodeYet" in ${LIST}, with your reason: "${x}": "<why it has no spot here, over 20 characters>"`
      ),
      ...listedButActs.map(
        (x) => `IT HAS A SPOT NOW: take the line of ${x} out of "noNodeYet" in ${LIST}.`
      ),
      ...listedButAccepted.map(
        (x) => `IT IS ACCEPTED NOW: take the line of ${x} out of "knownRefused" in ${LIST}.`
      ),
    ];
    expect(wrong.join('\n')).toBe('');
  }, 900_000);
});
