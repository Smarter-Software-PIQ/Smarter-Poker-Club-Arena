/**
 * LAW: IN A NO LIMIT HOLD'EM TOURNAMENT A RAISE THAT PUTS EVERY LIVE OPPONENT ALL IN IS NEVER MADE A FLAT CALL
 * (holdemTournamentCoveringShoveIsAnAllIn, default OFF; HorseHoldemPremiumAggression rule 4a, HorseLogic
 * holdemCoveringShoveTo and holdemCoveringShoveStoodAtTheDecision, the commit door of ServerTableEngineTurns).
 *
 * Why (cm-3334, 2026-12-26; root cause docs/horse-root-causes.d/
 * a-covering-shove-was-read-as-a-four-bet-that-could-fold.md): the shove discipline writes a covering stack's all-in
 * over a 3-bet as a raise to exactly the deepest live opponent's total; rule 4a read that raise as a 4-bet that could
 * fold and made it a call. 0 of 3,727 such all-ins survived where the Horse covered.
 *
 * The covering raise every test hands to rule 4a comes from the shove discipline itself, never typed by hand.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  HorseLogic,
  holdemCoveringShoveStoodAtTheDecision,
  holdemPremiumAggression,
  type HorseGameStateV2,
} from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { HOLDEM_CLASSES } from './HorseHoldemTournamentAllInCall.js';
import {
  HOLDEM_COVERING_SHOVE_OPTION as OPT,
  isDominatedVersus3Bet,
  isPremium,
} from './HorseHoldemPremiumAggression.js';
import { readShoveSpot, tournamentShoveDiscipline } from './HorseTournamentShoveDiscipline.js';
import {
  BASE_MODS,
  BASE_STYLE,
  buildRaiseDefenceSpot,
  productionDecideOpts,
  type Act,
  type RaiseDefenceSpotSpec,
} from './HorseHoldemTournamentRaiseDefence.spots.js';
import { horseDecisionReceiptRefusal } from './horseDecision/responseValidation.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { OPTION_COST_LAWS } from './HorseOptionCostProof.js';
import {
  HAND_OPTION_RECEIPT_OPTIONS,
  HAND_OPTION_RULE_RECEIPTS,
} from './HorseHandOptionReceipts.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  SETTLE_NEAR_LIMIT,
  settledCostLine,
  unsettledCostMessage,
} from '../testing/settledCost.js';
import type { HorseDecision, SeatPlayer } from '../types.js';

const STANDS = 'holdem_covering_shove_stands_as_all_in';
const COLD = 'holdem_cold_covering_shove_folds';
const FLAT = 'holdem_no_four_bet_bluff';
const BB = 100;
const DECISION_TIME_MS = 1795000000000;
const NINE = [1, 2, 3, 4, 5, 6, 7, 8, 9];

let PROD: Record<string, unknown> = {};
beforeAll(async () => {
  PROD = await productionDecideOpts();
  enableBrainTelemetry();
});
afterEach(() => HorseMind.reset());

const comboOf = (cls: string) =>
  cls.length === 2
    ? `${cls[0]}c${cls[1]}d`
    : cls.endsWith('s')
      ? `${cls[0]}c${cls[1]}c`
      : `${cls[0]}c${cls[1]}d`;
const VALUE = '..23456789TJQKA';
const shapeOf = (cls: string) => ({
  hi: VALUE.indexOf(cls[0]),
  lo: VALUE.indexOf(cls[1]),
  pair: cls.length === 2,
  suited: cls.endsWith('s'),
});

/** Seat 5 opens to 2.2 bb, the button (7) makes it 6.5 bb; the opener (hero 5) or the big blind (hero 9) decides. */
const threeBet = (
  who: 'opener' | 'cold',
  hero: number,
  others: number,
  heroCards: string
): RaiseDefenceSpotSpec => {
  const seat = who === 'opener' ? 5 : 9;
  return {
    bb: BB,
    seats: NINE,
    dealer: 7,
    hero: seat,
    heroCards,
    stacks: { ...Object.fromEntries(NINE.map((s) => [s, others * BB])), [seat]: hero * BB },
    preflop: [
      ...[1, 2, 3, 4].map((s) => [s, 'fold', 0] as Act),
      [5, 'raise', 2.2 * BB],
      [6, 'fold', 0],
      [7, 'raise', 6.5 * BB],
      [8, 'fold', 0],
      ...(who === 'opener' ? [[9, 'fold', 0] as Act] : []),
    ],
    ante: 'bba',
    playersLeft: 120,
    spotsPaid: 18,
  };
};

const JAM = { action: 'all_in', thinkTime: 0 } as HorseDecision;
type Out = { action: string; amount: number | null; fires: string[] };
/** The two rules in their order in wager_rules, on the brain's all-in. */
function rules(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts: Record<string, unknown>,
  first: HorseDecision = JAM
): Out {
  drainFires();
  const d = holdemPremiumAggression(tournamentShoveDiscipline(first, player, gs), player, gs, {
    telemetry: true,
    ...opts,
  } as never);
  return { action: d.action, amount: d.amount ?? null, fires: drainFires().map((f) => f.feature) };
}

describe('registration', () => {
  it('ships dark, with its receipts and its cost law', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(OPT);
    for (const r of [STANDS, COLD])
      expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[r]).toBe(OPT);
    expect(OPTION_COST_LAWS[OPT]).toBe('engine/aCoveringShoveIsAnAllIn.law.test.ts');
  });
});

describe('the shove discipline and rule 4a together', () => {
  it('a covering all-in stands for a Horse in the pot and folds for a cold one; off it is the flat call; premium and dominated hands do not change', () => {
    const seen = { stands: 0, cold: 0 };
    for (const who of ['opener', 'cold'] as const)
      for (const [hero, others] of [
        [60, 21],
        [60, 30],
        [41, 40],
      ])
        for (const cls of HOLDEM_CLASSES) {
          // The cold seat is the big blind and has paid the one-big-blind ante out of its stack: it starts one big
          // blind deeper so that it still covers the field by the same margin as the opener (41 against 40 would be
          // 40 against 40 after the ante, a true all-in the discipline rightly leaves alone).
          const { player, gs } = buildRaiseDefenceSpot(
            threeBet(who, hero + (who === 'cold' ? 1 : 0), others, comboOf(cls))
          );
          const tag = `${who} ${hero}/${others} ${cls}`;
          const cover = readShoveSpot(player, gs)!.coverTo;
          expect(player.stack + player.bet, tag).toBeGreaterThan(cover);
          const written = tournamentShoveDiscipline(JAM, player, gs);
          expect([written.action, written.amount], tag).toEqual(['raise', cover]);
          const off = rules(player, gs, {});
          const on = rules(player, gs, { [OPT]: true });
          const h = shapeOf(cls);
          if (isPremium(h) || isDominatedVersus3Bet(h, who === 'cold')) {
            expect(on, tag).toEqual(off);
            expect(off.action, tag).toBe(isPremium(h) ? 'raise' : 'fold');
            continue;
          }
          expect(off.action, tag).toBe('call');
          expect(off.fires, tag).toContain(FLAT);
          expect(on.fires, tag).not.toContain(FLAT);
          if (who === 'opener') {
            expect([on.action, on.amount], tag).toEqual(['raise', cover]);
            expect(
              on.fires.filter((f) => f === STANDS),
              tag
            ).toHaveLength(1);
            seen.stands++;
          } else {
            expect([on.action, on.amount], tag).toEqual(['fold', null]);
            expect(
              on.fires.filter((f) => f === COLD),
              tag
            ).toHaveLength(1);
            seen.cold++;
          }
        }
    expect(seen.stands).toBeGreaterThan(100);
    expect(seen.cold).toBeGreaterThan(100);
  });

  it('nothing changes past the 40 bb line, for a raise short of the cover, over one raise, or in a cash game', () => {
    for (const cls of HOLDEM_CLASSES) {
      const same = (p: SeatPlayer, gs: HorseGameStateV2, first: HorseDecision, tag: string) =>
        expect(rules(p, gs, { [OPT]: true }, first), `${tag} ${cls}`).toEqual(
          rules(p, gs, {}, first)
        );
      const deep = buildRaiseDefenceSpot(threeBet('opener', 80, 41, comboOf(cls)));
      same(deep.player, deep.gs, JAM, 'deep');
      // Past the line the discipline still writes the covering raise when its own re-raise would commit the stack
      // (a 3-bet to 8 bb: 2.25 x 8 = 18 bb, over 40% of 41 bb). The option's 40 bb line is what keeps it out there.
      const deepSpec = threeBet('opener', 80, 41, comboOf(cls));
      const committed = buildRaiseDefenceSpot({
        ...deepSpec,
        preflop: deepSpec.preflop.map((x) => (x[0] === 7 ? ([7, 'raise', 8 * BB] as Act) : x)),
      });
      const written = tournamentShoveDiscipline(JAM, committed.player, committed.gs);
      expect([written.action, written.amount], `deep committed ${cls}`).toEqual([
        'raise',
        readShoveSpot(committed.player, committed.gs)!.coverTo,
      ]);
      same(committed.player, committed.gs, JAM, 'deep committed');
      const inside = buildRaiseDefenceSpot(threeBet('opener', 60, 30, comboOf(cls)));
      const cover = readShoveSpot(inside.player, inside.gs)!.coverTo;
      same(
        inside.player,
        inside.gs,
        { ...JAM, action: 'raise', amount: cover - BB },
        'short of it'
      );
      const cash = { ...inside.gs, gameMode: 'cash', tournament: undefined } as HorseGameStateV2;
      same(inside.player, cash, { ...JAM, action: 'raise', amount: cover }, 'cash');
      const spec = threeBet('cold', 60, 22, comboOf(cls));
      const one = buildRaiseDefenceSpot({
        ...spec,
        preflop: spec.preflop.map((a) => (a[0] === 7 ? ([7, 'fold', 0] as Act) : a)),
      });
      same(one.player, one.gs, JAM, 'one raise');
    }
  });

  it('a deeper player still in the hand is read: a raise that covers only the 3-bettor is not an all-in for everyone', () => {
    const { player, gs } = buildRaiseDefenceSpot({
      ...threeBet('cold', 60, 22, '8c8d'),
      stacks: { ...Object.fromEntries(NINE.map((s) => [s, 22 * BB])), 5: 35 * BB, 9: 60 * BB },
    });
    const short = { ...JAM, action: 'raise', amount: 22 * BB } as HorseDecision;
    expect(rules(player, gs, { [OPT]: true }, short)).toEqual(rules(player, gs, {}, short));
    expect(rules(player, gs, { [OPT]: true }).action).toBe('fold');
  });

  it("the commit door reads only this option's own receipt, and with it rule 4a keeps the raise", () => {
    expect(holdemCoveringShoveStoodAtTheDecision([{ option: OPT }])).toBe(true);
    expect(holdemCoveringShoveStoodAtTheDecision([{ option: 'other' }, null, 3])).toBe(false);
    expect(holdemCoveringShoveStoodAtTheDecision(undefined)).toBe(false);
    const { player, gs } = buildRaiseDefenceSpot(threeBet('opener', 60, 30, '8c8d'));
    const kept = holdemPremiumAggression(tournamentShoveDiscipline(JAM, player, gs), player, gs, {
      [OPT]: true,
    } as never);
    const door = (extra: Record<string, unknown>) =>
      holdemPremiumAggression(kept, player, gs, { holdemDominatedFold: false, ...extra } as never);
    expect(door({}).action).toBe('call');
    expect(door({ [OPT]: true })).toBe(kept);
    // the engine's door passes the option exactly from that receipt
    const src = readFileSync(new URL('./ServerTableEngineTurns.ts', import.meta.url), 'utf8');
    expect(src).toMatch(
      /holdemCoveringShoveStoodAtTheDecision\(pendingOptionReceipts\)\s*\?\s*\{ holdemTournamentCoveringShoveIsAnAllIn: true \}/
    );
  });
});

function decide(spec: RaiseDefenceSpotSpec, extra: Record<string, unknown>, seed = 1) {
  const { player, gs } = buildRaiseDefenceSpot(spec);
  HorseMind.reset();
  seedFastRandom(seed);
  seedHorseBetSizeRandom(seed ^ 0x5bd1e995);
  seedHorseTimingRandom(seed ^ 0x9e3779b9);
  drainFires();
  const d = withFrozenDecisionClock(() =>
    HorseLogic.decide(
      structuredClone(player),
      structuredClone(gs),
      BASE_STYLE as never,
      BASE_MODS as never,
      {
        ...PROD,
        [OPT]: false,
        ...extra,
        telemetry: true,
        observeMind: false,
        decisionTimeMs: DECISION_TIME_MS,
      } as never
    )
  );
  return { d, fires: drainFires().map((f) => f.feature), player, gs };
}
const SPECS = (cls: string): Array<[string, RaiseDefenceSpotSpec]> => [
  ['opener 60/24', threeBet('opener', 60, 24, comboOf(cls))],
  ['opener 60/32', threeBet('opener', 60, 32, comboOf(cls))],
  ['opener, not covering', threeBet('opener', 24, 60, comboOf(cls))],
  ['cold 60/24', threeBet('cold', 60, 24, comboOf(cls))],
  ['cold 60/32', threeBet('cold', 60, 32, comboOf(cls))],
];

describe('through HorseLogic.decide', () => {
  it("every changed decision carries one receipt and the option's own action, the worker's receipt check accepts it, and every other decision is the option-off one", () => {
    const seen = { stands: 0, cold: 0 };
    for (const cls of HOLDEM_CLASSES)
      for (const [name, spec] of SPECS(cls)) {
        const off = decide(spec, {});
        const on = decide(spec, { [OPT]: true });
        const tag = `${cls} ${name}`;
        const n = on.fires.filter((f) => f === STANDS || f === COLD);
        if (n.length === 0) {
          expect([on.d.action, on.d.amount], tag).toEqual([off.d.action, off.d.amount]);
          continue;
        }
        expect(n, tag).toHaveLength(1);
        expect(off.fires, tag).toContain(FLAT);
        if (n[0] === STANDS) {
          expect(on.d.action, tag).toBe('raise');
          expect(on.d.amount, tag).toBe(readShoveSpot(on.player, on.gs)!.coverTo);
          seen.stands++;
        } else {
          expect(on.d.action, tag).toBe('fold');
          seen.cold++;
        }
        expect(
          horseDecisionReceiptRefusal(on.d as never, 'nlh', {
            player: on.player,
            gameState: on.gs,
          }),
          tag
        ).toBeNull();
      }
    console.info(`covering shoves kept ${seen.stands}, cold folds ${seen.cold}`);
    expect(seen.stands).toBeGreaterThan(0);
    expect(seen.cold).toBeGreaterThan(0);
  }, 900_000);

  const costSpecs = () =>
    HOLDEM_CLASSES.filter((_, i) => i % 12 === 0).flatMap((cls) => SPECS(cls).map(([, s]) => s));
  it('costs at most 1.1x the option-off decision measured relative to it (src/testing/relativeCost.ts: fastest of alternating rounds)', () => {
    const specs = costSpecs();
    const all = (extra: Record<string, unknown>) => () => {
      for (const s of specs) decide(s, extra);
    };
    const cost = measureRelativeCost(all({ [OPT]: true }), all({}), {
      warmupRounds: 3,
      rounds: 15,
      settle: SETTLE_NEAR_LIMIT,
    });
    console.info(settledCostLine('aCoveringShoveIsAnAllIn', cost));
    expect(cost.settled, unsettledCostMessage(cost)).toBe(true);
    expect(cost.ratio).toBeLessThanOrEqual(1.1);
  }, 300_000);

  it('a real cost fails it: a quarter of the option-off decisions made once more on the option\u2019s side', () => {
    const specs = costSpecs();
    const quarter = specs.filter((_, i) => i % 4 === 0);
    const cost = measureRelativeCost(
      () => {
        for (const s of specs) decide(s, { [OPT]: true });
        for (const s of quarter) decide(s, {});
      },
      () => {
        for (const s of specs) decide(s, {});
      },
      { warmupRounds: 3, rounds: 15, settle: SETTLE_NEAR_LIMIT }
    );
    console.info(settledCostLine('aCoveringShoveIsAnAllIn, added cost', cost));
    expect(cost.settled, unsettledCostMessage(cost)).toBe(true);
    expect(cost.ratio).toBeGreaterThan(1.1);
  }, 300_000);
});
