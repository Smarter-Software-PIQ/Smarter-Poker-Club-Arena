/**
 * LAW (PLO lead-24 worker coldcall24, 2026-12-22; bars: lane coldcall24/BARS.md, hashed before the wiring):
 * holdemTournamentColdCallPricesThePlayersBehind.
 *
 * The first-caller table answered a lone first-in all in as if the hand were over once the Horse called. With players behind
 * somebody else came in more than half the time and its marginal calls lost about 0.7 big blinds each. Where on, that
 * call is priced over everything the players behind can do, and becomes the fold where it loses.
 *
 * B1 the price equals a separate enumeration; nobody behind is the hand calculation; chips conserved; heads only where covered
 * B2 off is off; only call -> fold with its receipt; nobody behind, satellites, unknown events and unreadable heads: unchanged
 * B6 the answers behind a quarter rarer: every fold still loses
 * B8 / B9 one answer whatever the seed; cost
 * B11 one owner per decision with holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls
 * B12 the owner's rulings and no identity
 * HARDENING: every all-in call price states how it treats the players behind
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  COLD_CALL_BEHIND_RATE_MARGIN,
  HorseLogic,
  coldCallBehindOfLastDecision,
  holdemAllInCallPrize,
  holdemColdCallBehindPrice,
} from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { fastRandom, seedFastRandom } from './HorseEval.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import {
  coldCallAnswer,
  coldCallJam,
  priceColdCall,
  type ColdCallPlayer,
  type ColdCallSpot,
} from './HorseHoldemTournamentColdCallBehind.js';
import {
  COLD_CALL_ANSWERS,
  COLD_CALL_FIT_TO,
  COLD_CALL_JAMS,
} from './HorseHoldemTournamentColdCallBehind.data.js';
import { HOLDEM_CLASSES, holdemTopRange } from './HorseHoldemTournamentAllInCall.js';
import { equityVsRange } from './HorseHoldemTournamentRaiseDefence.js';
import { ocMultiwayShare } from './HorseHoldemTournamentShortStackReshoveOverCalls.js';
import {
  BOUNTY_FREEZEOUT,
  NO_BOUNTY,
  buildSpot,
  cardsOf,
  repositoryPayoutLadder,
  uid,
  type SpotSpec,
} from './AShortStackJamPricesThePayJump.test-support.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { OPTION_COST_LAWS } from './HorseOptionCostProof.js';
import {
  HAND_OPTION_RECEIPT_OPTIONS,
  HAND_OPTION_RULE_RECEIPTS,
} from './HorseHandOptionReceipts.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { productionDecideOpts } from './HorseHoldemTournamentRaiseDefence.spots.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const OPT = 'holdemTournamentColdCallPricesThePlayersBehind';
const PRIZE = 'holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls';
const RECEIPT = 'holdem_tournament_cold_call_behind';
const FIXTURE = JSON.parse(
  readFileSync(join(HERE, 'ABountyOnlyEventKeepsTheReferenceAction.fixture.json'), 'utf8')
);
const BB = 6000;
let BASE: Record<string, unknown> = {};
let ON: Record<string, unknown> = {};
beforeAll(async () => {
  enableBrainTelemetry();
  BASE = { ...(await productionDecideOpts()), telemetry: true, observeMind: false };
  ON = { ...BASE, [OPT]: true };
});

const TABLE: Record<number, number> = {
  1: 74_000,
  2: 69_000,
  3: 310_000,
  4: 126_000,
  5: 124_000,
  6: 48_000,
  7: 90_000,
  8: 90_000,
  9: 160_000,
};
/** An event far from the money with entry open, no heads. */
function event(stacks: Record<number, number>, extra: Record<string, unknown> = {}) {
  const byUser: Record<string, number> = {};
  for (const [s, v] of Object.entries(stacks)) byUser[uid(Number(s))] = v;
  const remote = Array.from({ length: 91 }, (_, i) => 40_000 + 1_000 * i);
  return {
    ...NO_BOUNTY,
    satellite: false,
    playersLeft: 100,
    spotsPaid: 13,
    inMoney: false,
    finalTable: false,
    nearBubble: false,
    lateRegistrationOpen: true,
    reentryOpen: true,
    rebuyOpen: false,
    payoutPct: repositoryPayoutLadder(100),
    stacks: [...Object.values(stacks), ...remote],
    stackByUser: byUser,
    contextStatus: 'complete',
    ...extra,
  };
}
/** Seat 6 (8 bb) is first in, all in; the Horse is on the button with both blinds behind. */
const button = (
  hand: string,
  over: Record<number, number> = {},
  extra: Record<string, unknown> = {}
): SpotSpec => {
  const stacks = { ...TABLE, ...over };
  return { stacks, hero: 7, hand, jammer: 6, tournament: event(stacks, extra) } as SpotSpec;
};
/** The same all in with the Horse in the big blind, everybody else folded: nobody behind. */
const closing = (hand: string, extra: Record<string, unknown> = {}): SpotSpec =>
  ({
    stacks: TABLE,
    hero: 9,
    hand,
    jammer: 6,
    foldedAfterJam: [7, 8],
    tournament: event(TABLE, extra),
  }) as SpotSpec;

function run(spec: SpotSpec, opts: Record<string, unknown>, seed = 1) {
  const { gs, hero } = buildSpot(spec);
  seedFastRandom(seed);
  HorseMind.reset();
  drainFires();
  const d = HorseLogic.decide(
    hero,
    gs,
    FIXTURE.style as never,
    FIXTURE.mods as never,
    opts as never
  ) as { action: string; amount?: number };
  const note = coldCallBehindOfLastDecision();
  return {
    action: d.action,
    amount: d.amount ?? null,
    note,
    fires: drainFires().map((f) => f.feature),
    next: fastRandom(),
  };
}
const price = (spec: SpotSpec, rate = 1) => {
  const { gs, hero } = buildSpot(spec);
  return holdemColdCallBehindPrice(hero, gs, rate);
};
const HANDS = [
  'AA',
  'QQ',
  '88',
  '55',
  '33',
  'AKo',
  'AJo',
  'ATs',
  'A9o',
  'A7s',
  'A5o',
  'A2o',
  'KQs',
  'KJo',
  'KTs',
  'K9o',
  'QJs',
  'QTo',
  'JTs',
  'T9s',
  '72o',
];

const spot = (over: Partial<ColdCallSpot> = {}): ColdCallSpot => ({
  hero: cardsOf('AJo') as never,
  heroTotal: 15,
  heroBet: 0,
  bigBlind: 1,
  pot: 8 + 1.5 + 1,
  jam: { total: 8, behind: 4, head: 0 },
  behind: [],
  ...over,
});
const eqOf = (hand: string, band: number) =>
  equityVsRange(cardsOf(hand) as never, holdemTopRange(Math.min(1, band)))!;

describe('LAW: the first call of a first-in all in is priced with the players still behind', () => {
  it('ships dark, with its per-hand rule receipt and its cost law', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(OPT);
    expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[`${RECEIPT}_fold`]).toBe(OPT);
    expect(OPTION_COST_LAWS[OPT]).toBe(
      'engine/aHoldemTournamentColdCallPricesThePlayersBehind.law.test.ts'
    );
  });

  it('B1: with nobody behind it is equity x what can be won - the call, whichever of the two is deeper', () => {
    for (const hand of HANDS)
      for (const heroTotal of [15, 5]) {
        const jam = coldCallJam(4, 8);
        const e = equityVsRange(cardsOf(hand) as never, jam.range)!;
        const put = Math.min(heroTotal, 8);
        const p = priceColdCall(spot({ hero: cardsOf(hand) as never, heroTotal }))!;
        expect(p.ev).toBeCloseTo(e * (2 * put + 2.5) - put, 10);
        expect(p.alone).toBeCloseTo(p.ev, 10);
        expect(p.entered).toBe(0);
      }
  });

  it('B1: with one player behind it equals the enumeration of his three answers, side pots and the move over it included', () => {
    const b: ColdCallPlayer = { total: 30, bet: 1, role: 'bb', head: 0 };
    for (const hand of ['AJo', 'KQs', '55', 'AA']) {
      const cls = HOLDEM_CLASSES.indexOf(hand);
      const a = coldCallAnswer(1, 'bb', 7, 29);
      const jam = coldCallJam(4, 8);
      const e = equityVsRange(cardsOf(hand) as never, jam.range)!;
      const ec = eqOf(hand, a.shoveBand);
      const three = ocMultiwayShare(cls, [jam.band, a.callBand]);
      const threeOver = ocMultiwayShare(cls, [jam.band, a.shoveBand]);
      // he folds: his blind stays in the pot; he calls: three ways for 26.5
      const fold = e * 18.5 - 8;
      const call = three * 25.5 - 8;
      // he moves over it (30): the Horse gives up its 8, or puts in 15: three ways for the first 8, two ways above
      const move = Math.max(-8, -15 + threeOver * 25.5 + ec * 14);
      const by = (1 - a.call - a.shove) * fold + a.call * call + a.shove * move;
      const p = priceColdCall(spot({ hero: cardsOf(hand) as never, behind: [b] }))!;
      expect(p.ev, hand).toBeCloseTo(by, 9);
      expect(p.entered, hand).toBeCloseTo(a.call + a.shove, 12);
    }
  });

  it('B1: every pot is conserved: the call is worth between losing everything it put in and winning everything it can reach', () => {
    const roles = ['open', 'open', 'sb', 'bb'] as const;
    for (const heroTotal of [3, 8, 20, 60])
      for (const jamTotal of [2, 8, 16])
        for (const depth of [1.5, 6, 12, 40]) {
          const behind = roles.map((role, i) => ({
            total: depth + i,
            bet: role === 'bb' ? 1 : role === 'sb' ? 0.5 : 0,
            role,
            head: 0,
          }));
          const s = spot({
            heroTotal,
            behind,
            jam: { total: jamTotal, behind: 5, head: 0 },
            pot: jamTotal + 2.5,
          });
          const p = priceColdCall(s)!;
          const reach = s.pot + behind.reduce((x, y) => x + Math.min(y.total, heroTotal), 0);
          expect(p.ev).toBeGreaterThanOrEqual(-heroTotal);
          expect(p.ev).toBeLessThanOrEqual(reach);
          // aces are never made worse than the pot they already hold by more players coming in
          expect(priceColdCall({ ...s, hero: cardsOf('AA') as never })!.ev).toBeGreaterThan(0);
        }
  });

  it('B1: a head is added at the chance of winning it, and only from a player the Horse covers', () => {
    const e = priceColdCall(spot())!;
    const with4 = priceColdCall(spot({ jam: { total: 8, behind: 4, head: 4 } }))!;
    const eq = equityVsRange(cardsOf('AJo') as never, coldCallJam(4, 8).range)!;
    expect(with4.ev - e.ev).toBeCloseTo(4 * eq, 10);
    const heads = { ...BOUNTY_FREEZEOUT, finalPoolCentsPerChip: 0.01, meanBountyCents: 2_000 };
    const byUser = Object.fromEntries(Object.keys(TABLE).map((s) => [uid(Number(s)), 2_000]));
    const covers = price(button('AJo', {}, { ...heads, bountyByUser: byUser }));
    const covered = price(button('AJo', { 7: 40_000 }, { ...heads, bountyByUser: byUser }));
    const plain = price(button('AJo'));
    const plainCovered = price(button('AJo', { 7: 40_000 }));
    expect((covers as { ev: number }).ev).toBeGreaterThan((plain as { ev: number }).ev);
    expect((covered as { ev: number }).ev).toBeCloseTo((plainCovered as { ev: number }).ev, 9);
    // covered jammer, head not readable: the call stands
    expect(
      price(button('AJo', {}, { ...heads, finalPoolCentsPerChip: null, bountyByUser: byUser }))
    ).toBe('unpriced');
    // a mystery event pays nothing for a knockout before its chests open, and the mean of the unopened ones after
    const mystery = (mysteryBountyStage: string) =>
      price(
        button(
          'AJo',
          {},
          {
            ...heads,
            isPko: false,
            isBounty: true,
            isMysteryBounty: true,
            mysteryBountyStage,
            mysteryChestsLeft: 20,
            mysteryMeanCents: 5_000,
          }
        )
      ) as { ev: number };
    expect(mystery('pending').ev).toBeCloseTo((plain as { ev: number }).ev, 9);
    expect(mystery('active').ev).toBeGreaterThan(mystery('pending').ev);
  });

  it('B2: off is off; on, only the call becomes the fold, with its receipt; nobody behind: unchanged', () => {
    let changed = 0;
    let kept = 0;
    for (const spec of [
      ...HANDS.map((h) => button(h)),
      ...HANDS.map((h) => button(h, { 7: 45_000 })),
      ...HANDS.map((h) => closing(h)),
    ])
      for (const seed of [1, 7, 42]) {
        const absent = run(spec, BASE, seed);
        const off = run(spec, { ...BASE, [OPT]: false }, seed);
        expect([off.action, off.amount]).toEqual([absent.action, absent.amount]);
        expect(off.fires.some((f) => f.startsWith(RECEIPT))).toBe(false);
        const on = run(spec, ON, seed);
        expect(on.next).toBe(off.next);
        if (on.action !== off.action) {
          changed++;
          expect(spec.hero).toBe(7);
          // an all in for no more than the bet faced is a call
          expect(off.action).toBe(spec.stacks![7] > spec.stacks![6] ? 'call' : 'all_in');
          expect(on.action).toBe('fold');
          expect(on.note?.changed).toBe(true);
          expect(on.fires).toContain(`${RECEIPT}_fold`);
        } else {
          expect(on.amount).toBe(off.amount);
          expect(on.fires).not.toContain(`${RECEIPT}_fold`);
          if (on.note?.status === 'priced') kept++;
          if (spec.hero === 9) expect(on.note).toBeNull();
        }
      }
    expect(changed).toBeGreaterThan(0);
    expect(kept).toBeGreaterThan(0);
  }, 300_000);

  it('B2: it is a price, not a list: aces call, and the same hand is worth less with more players behind', () => {
    expect(run(button('AA'), ON).action).not.toBe('fold');
    for (const hand of HANDS) {
      const behind = (n: number): ColdCallPlayer[] =>
        Array.from({ length: n }, () => ({ total: 40, bet: 0, role: 'open', head: 0 }));
      const ev = [0, 1, 3, 5].map(
        (n) => priceColdCall(spot({ hero: cardsOf(hand) as never, behind: behind(n) }))!.ev
      );
      if (hand === 'A9o' || hand === 'KJo' || hand === 'QTo')
        for (let i = 1; i < ev.length; i++) expect(ev[i], `${hand} ${i}`).toBeLessThan(ev[i - 1]);
    }
  });

  it('B2: where it stands aside: satellites, unknown events, cash, All-In-Or-Fold; an incomplete stage record is priced', () => {
    expect(price(button('AJo'))).not.toBeNull();
    expect(price(closing('AJo'))).toBeNull();
    expect(price(button('AJo', {}, { satellite: true }))).toBeNull();
    expect(price(button('AJo', {}, { satellite: undefined }))).toBeNull();
    expect(
      price(
        button(
          'AJo',
          {},
          {
            schemaVersion: 1,
            contextStatus: 'incomplete',
            contextIssues: ['context_incomplete', 'bounty_type_state_missing'],
          }
        )
      )
    ).toBeNull();
    expect(
      price(
        button(
          'AJo',
          {},
          {
            schemaVersion: 1,
            contextStatus: 'incomplete',
            contextIssues: ['context_incomplete', 'live_field_recovery_pending'],
          }
        )
      )
    ).toEqual(price(button('AJo')));
    const aof = buildSpot(button('AJo'));
    aof.gs.allInOrFold = true;
    expect(holdemColdCallBehindPrice(aof.hero, aof.gs)).toBeNull();
    const cash = buildSpot(button('AJo'));
    delete (cash.gs as { tournament?: unknown }).tournament;
    expect(holdemColdCallBehindPrice(cash.hero, cash.gs)).toBeNull();
    // entry open or closed is the same price: chips do not ask
    expect(price(button('AJo', {}, { lateRegistrationOpen: false, reentryOpen: false }))).toEqual(
      price(button('AJo'))
    );
  });

  it('B6: every fold it makes still loses when the players behind answer a quarter less often', () => {
    expect(COLD_CALL_BEHIND_RATE_MARGIN).toBe(0.75);
    let folds = 0;
    for (const hand of HANDS)
      for (const over of [
        {},
        { 7: 45_000 },
        { 6: 30_000 },
        { 6: 70_000 },
        { 8: 20_000, 9: 25_000 },
      ]) {
        const spec = button(hand, over as Record<number, number>);
        const on = run(spec, ON);
        if (!on.note?.changed) continue;
        folds++;
        const p = price(spec) as { ev: number; error: number };
        expect(p.ev).toBeLessThan(-p.error);
        expect((price(spec, 0.75) as { ev: number }).ev).toBeLessThan(0);
        expect((price(spec, 0.75) as { ev: number }).ev).toBeGreaterThan(p.ev);
      }
    expect(folds).toBeGreaterThan(5);
  }, 300_000);

  it('B8: one answer whatever the seed or Math.random', () => {
    for (const hand of HANDS.slice(3, 20)) {
      const spec = button(hand);
      const first = price(spec);
      const rnd = Math.random;
      Math.random = () => 0.999;
      try {
        expect(price(spec)).toEqual(first);
      } finally {
        Math.random = rnd;
      }
      const seeds = [1, 2, 3, 7, 42];
      if (new Set(seeds.map((x) => run(spec, BASE, x).action)).size === 1)
        expect(new Set(seeds.map((x) => run(spec, ON, x).action)).size, hand).toBe(1);
    }
  }, 300_000);

  it('B9: costs at most 1.5x the option-off decision measured relative to it (src/testing/relativeCost.ts)', () => {
    // the most players behind the table can hold: under the gun is all in, the Horse is next
    const specs = HANDS.map(
      (hand): SpotSpec =>
        ({ stacks: TABLE, hero: 2, hand, jammer: 1, tournament: event(TABLE) }) as SpotSpec
    );
    const all = (opts: Record<string, unknown>) => () => {
      for (const spec of specs) run(spec, opts);
    };
    const cost = measureRelativeCost(all(ON), all(BASE), { warmupRounds: 3, rounds: 15 });
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 300_000);

  it('B11: one owner per decision: where the prize price is on and prices the call it decides, else this option does', () => {
    const BOTH = { ...ON, [PRIZE]: true };
    const PRIZE_ON = { ...BASE, [PRIZE]: true };
    const near = (stacks: Record<number, number>) => ({
      ...event(stacks),
      playersLeft: 14,
      nearBubble: true,
      stacks: [...Object.values(stacks), 900_000, 30_000, 25_000, 41_000, 22_000],
      lateRegistrationOpen: false,
      reentryOpen: false,
    });
    let prizeOwns = 0;
    let ours = 0;
    for (const hand of HANDS)
      for (const closed of [true, false])
        for (const seed of [1, 7]) {
          const spec = closed
            ? ({ ...button(hand), tournament: near(TABLE) } as SpotSpec)
            : button(hand);
          const { gs, hero } = buildSpot(spec);
          const prize = holdemAllInCallPrize(hero, gs, BASE as never);
          const owns = prize !== null && prize !== 'unpriced';
          const both = run(spec, BOTH, seed);
          const alone = run(spec, owns ? PRIZE_ON : ON, seed);
          expect([both.action, both.amount], `${hand} ${closed}`).toEqual([
            alone.action,
            alone.amount,
          ]);
          if (owns) {
            expect(both.note?.changed ?? false).toBe(false);
            if (both.note?.owned) prizeOwns++;
          } else if (both.note?.changed) ours++;
        }
    expect(prizeOwns).toBeGreaterThan(0);
    expect(ours).toBeGreaterThan(0);
  }, 300_000);

  it('B12: rulings: 20+ big blinds facing an all in of under 3 is never priced here, and calls', () => {
    for (const hand of ['72o', '83o', 'T2o', 'J4o', '95o', 'K3o', 'A4o'])
      for (const jam of [13_000, 15_000, 17_500]) {
        const spec = button(hand, { 6: jam, 7: 125_000 });
        expect(price(spec), `${hand} ${jam}`).toBeNull();
        for (const seed of [1, 7]) {
          const a = run(spec, BASE, seed);
          const b = run(spec, ON, seed);
          expect([b.action, b.amount]).toEqual([a.action, a.amount]);
          expect(b.action, `${hand} ${jam}`).not.toBe('fold');
        }
      }
  }, 300_000);

  it('B12: who is a person changes nothing', () => {
    for (const hand of ['AJo', '55', 'KTs']) {
      const a = buildSpot(button(hand));
      const b = buildSpot(button(hand));
      for (const p of b.gs.players) (p as { is_horse?: boolean }).is_horse = p.seat === 7;
      (b.gs as { humanUserIds?: string[] }).humanUserIds = b.gs.players
        .filter((p) => p.seat !== 7)
        .map((p) => p.user_id);
      expect(holdemColdCallBehindPrice(b.hero, b.gs)).toEqual(
        holdemColdCallBehindPrice(a.hero, a.gs)
      );
    }
  });
});

describe('LAW: the measured table the price reads', () => {
  it('each cell holds 30 players or more, a rate or an all-in range, and its error', () => {
    for (const [k, [call, callSe, shove, shoveSe, , , players]] of Object.entries(
      COLD_CALL_ANSWERS
    )) {
      expect(players, k).toBeGreaterThanOrEqual(30);
      expect(call + shove, k).toBeLessThanOrEqual(1);
      expect(Math.min(call, shove, callSe, shoveSe), k).toBeGreaterThanOrEqual(0);
      if (k.endsWith('|c')) expect(shove, k).toBe(0);
    }
    for (const [k, [digits, eqSe, band, , players]] of Object.entries(COLD_CALL_JAMS)) {
      expect(players, k).toBeGreaterThanOrEqual(30);
      expect(digits, k).toMatch(/^[0-9a-z]{169}$/);
      expect(digits, k).toContain('z');
      expect(eqSe, k).toBeGreaterThan(0);
      expect(band, k).toBeGreaterThan(0);
    }
    expect(Date.parse(COLD_CALL_FIT_TO)).toBeLessThan(Date.parse('2026-12-23T06:00:00Z'));
  });
  it('every player who can be behind has an answer, however deep and whatever he adds', () => {
    for (const nc of [1, 2, 3])
      for (const role of ['open', 'sb', 'bb'] as const)
        for (const add of [0.5, 2.5, 3.5, 4.5, 5.5, 7, 9, 12, 19])
          for (const stack of [add, add * 1.5, add * 6]) {
            const a = coldCallAnswer(nc, role, add, stack);
            expect(a.call).toBeGreaterThanOrEqual(0);
            expect(a.callBand).toBeGreaterThan(0);
            if (stack === add) expect(a.shove).toBe(0);
          }
    // a short all in is called behind far more often than a deep one: the reason a flat rate would not do
    expect(coldCallAnswer(1, 'open', 2.5, 40).call).toBeGreaterThan(
      4 * coldCallAnswer(1, 'open', 5.5, 40).call
    );
  });
});

/**
 * HARDENING (docs/horse-root-causes.d/the-first-caller-table-priced-the-jammer-alone.md). The loss came from a price that was
 * silent about the players behind: nothing in it, its receipts or its laws said the hand was assumed to be over. Every engine
 * file that prices the call of an all in now says, in one marked line, what it does with them; a new one without the line fails.
 */
describe('LAW: every all-in call price states how it treats the players behind', () => {
  const PRICES =
    /^export function \w*(?:[Cc]allProbability|[Pp]rice\w*(?:AllInCall|ColdCall|CallVsJam|CallJam)\w*|CallJamEv)\s*\(/m;
  const files = readdirSync(HERE).filter(
    (f) => f.endsWith('.ts') && !/\.(test|data|d)\.ts$|test-support|\.spots\.ts$/.test(f)
  );
  it('each such file carries its PLAYERS BEHIND line', () => {
    const found = files.filter((f) => PRICES.test(readFileSync(join(HERE, f), 'utf8')));
    expect(found).toEqual(
      expect.arrayContaining([
        'HorseHoldemTournamentAllInCall.ts',
        'HorseHoldemTournamentAllInCallPrize.ts',
        'HorseHoldemTournamentColdCallBehind.ts',
        'HorseNashPushFoldV2.ts',
      ])
    );
    for (const f of found)
      expect(readFileSync(join(HERE, f), 'utf8'), f).toMatch(/PLAYERS BEHIND: \S/);
  });
});
