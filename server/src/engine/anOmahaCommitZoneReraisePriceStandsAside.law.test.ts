/**
 * LAW: WHERE THE COMMIT-ZONE RE-RAISE PRICE STANDS ASIDE, THE DECISION IS THE ONE WITH THE OPTION OFF, AND NOTHING ELSE MOVES
 * (option omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced, default OFF; PLO lane worker plohead28 for lead-28,
 * 2026-12-27; docs/horse-root-causes.d/omaha-commit-zone-folded-its-own-raise-on-a-fixed-bar.md, "Where it stands aside").
 *
 * SATELLITES. The option's declared grade asks 0 changed decisions in satellites (bar B9, S1): a satellite pays seats,
 * and the price is in chips. The first build did not stand aside there (the word satellite was not in the module).
 *
 * MORE THAN ONE POT LEFT TO BET (BARS-PLOCOMMIT-AMEND-2). Where the smaller of the two stacks left after the Horse's call
 * is greater than the pot after that call the price stands aside: on real cards the priced answers lost there.
 * Exactly one pot is still priced, and so is a deep re-raiser against a Horse whose own stack is the short one.
 * THREE SIDES THAT CAN BE CLOSED LIVE (BARS-PLOCOMMIT-AMEND-0 point 4): out of position, PLO5 and PLO6 each have a
 * registered setting, default OFF. On, the price stands aside on that side and nowhere else; alone (the price
 * option off) a setting does nothing.
 *
 * Every state is built by the real producer: HorseComplaintReplay.stateAt on the recorded public node of hand 63564886
 * (the owner's complaint of 2026-12-27) with the tournament stage in the shape the recorder captures it
 * (tournament-stage-public-v1), and decided by HorseLogic.decide through replayAt. Nothing is typed in the shape the
 * price module reads: the satellite flag reaches it through stateAt's own projection of the recorded stage.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Card, CardRank, CardSuit } from '../types.js';
import {
  COMPLAINT_SEEDS,
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import {
  disarmBrainTelemetryForTest,
  drainFires,
  enableBrainTelemetry,
  withDecisionFireScope,
} from './BrainTelemetry.js';
import { handOptionReceiptsOf } from './HorseHandOptionReceipts.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  OMAHA_COMMIT_ZONE_RERAISE_ASIDE_OPTIONS,
  OMAHA_COMMIT_ZONE_RERAISE_ERROR_CONTEXT,
  OMAHA_COMMIT_ZONE_RERAISE_ERROR_RECEIPT,
  OMAHA_COMMIT_ZONE_RERAISE_OPTION,
  omahaCommitZoneEventKindIsKnown,
  omahaCommitZoneReraisePrice,
  type OmahaCommitZoneReraiseAside,
  type OmahaCommitZoneReraiseAsideSide,
} from './HorseOmahaCommitZoneReraisePrice.js';
import { measureRelativeCost } from '../testing/relativeCost.js';

const SUIT: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (s: string): Card[] =>
  (s.match(/../g) ?? []).map((t) => ({ rank: t[0] as CardRank, suit: SUIT[t[1]] }));

const HERO = 1;
const RAISER = 2;
const BUTTON = 3;
const ON = { [OMAHA_COMMIT_ZONE_RERAISE_OPTION]: true };

interface AsideSpot {
  hole: string;
  variant?: string;
  /** the event is a satellite that pays this many seats (0: an ordinary event) */
  satelliteSeats?: number;
  /** three dealt, the button folded, the Horse in the small blind: it acts first after the flop (out of position) */
  outOfPosition?: boolean;
  /** what the re-raiser keeps behind his re-raise to 540 (216 in the recorded hand; the pot is 720) */
  raiserBehind?: number;
  /** what the Horse keeps behind its open to 180 (1,064 in the recorded hand; 360 of it is the call) */
  heroBehind?: number;
  /** the recorded stage itself, in place of a captured one (null: the node recorded none) */
  stage?: Record<string, unknown> | null;
}

/** The stage as the recorder captures it (the fields of a captured Dec 2026 node), a satellite or not. */
const stageOf = (satelliteSeats: number) => ({
  ageMs: 1000,
  isPko: false,
  rules: 'tournament-stage-public-v1',
  format: 'mtt',
  status: 'captured',
  inMoney: false,
  onBreak: false,
  version: 1,
  entrants: 50,
  isBounty: false,
  rebuyOpen: false,
  satellite: satelliteSeats > 0,
  spotsPaid: satelliteSeats > 0 ? satelliteSeats : 8,
  finalTable: false,
  nearBubble: false,
  handForHand: false,
  playersLeft: 41,
  reentryOpen: false,
  currentLevel: 3,
  seatsPerTable: 8,
  satelliteSeats,
  addOnPeriodOpen: false,
  isMysteryBounty: false,
  registrationOpen: false,
  mysteryBountyStage: 'none',
  lateRegistrationOpen: false,
});

/**
 * The recorded node of hand 63564886 (30/60; the Horse opened to 180, was re-raised to 540 by a player who kept 216
 * behind, 360 to call into 720). Heads-up the Horse is the button (in position); with outOfPosition a third seat
 * holds the button and has folded, so the Horse is the small blind against the big blind.
 */
function asideFixture(s: AsideSpot): ComplaintFixture {
  const variant = s.variant ?? 'plo4';
  const three = s.outOfPosition === true;
  const heroIn = 180;
  const reraiseTo = 540;
  const raiserBehind = s.raiserBehind ?? 216;
  const heroBehind = s.heroBehind ?? 1064;
  const pot = heroIn + reraiseTo;
  const toCall = reraiseTo - heroIn;
  const potRaiseTo = reraiseTo + pot + toCall;
  const maxRaiseTo = Math.min(heroIn + heroBehind, potRaiseTo);
  const seats = [
    [RAISER, raiserBehind, reraiseTo, reraiseTo, 0, 0, 0],
    [HERO, heroBehind, heroIn, heroIn, 0, 0, 0],
    ...(three ? [[BUTTON, 2000, 0, 0, 0, 0, 1]] : []),
  ];
  const actions = [
    { seat: RAISER, action: 'bb', amount: 60 },
    { seat: HERO, action: 'sb', amount: 30 },
    ...(three ? [{ seat: BUTTON, action: 'fold', amount: 0 }] : []),
    { seat: HERO, action: 'raise', amount: heroIn, isFullRaise: true },
    { seat: RAISER, action: 'raise', amount: reraiseTo, isFullRaise: true },
  ].map((a, i) => ({ ord: i + 1, stage: 'preflop', ...a }));
  return {
    version: 1,
    slug: 'omaha-commit-zone-reraise-price-stands-aside',
    title:
      'the Horse raised, was re-raised by a nearly committed player, where the price stands aside',
    complaint: 'the Horse raised 180 chips and folded to a 520 chip shove (owner, 2026-12-27)',
    handId: '63564886-shape',
    fmt: 'tour',
    variant,
    players: [RAISER, HERO, ...(three ? [BUTTON] : [])].map((seat) => ({
      seat,
      isHorse: seat === HERO,
    })),
    hole: { [HERO]: cards(s.hole) },
    actions: [
      ...actions,
      {
        ord: actions.length + 1,
        seat: HERO,
        stage: 'preflop',
        action: 'fold',
        amount: 0,
        publicNode: {
          pot,
          ante: 0,
          anteType: 'per_player',
          mode: 'tournament',
          asset: 'chips',
          seats,
          boards: [''],
          street: 'preflop',
          toCall,
          currentBet: reraiseTo,
          minRaiseTo: Math.min(maxRaiseTo, 2 * reraiseTo - heroIn),
          maxRaiseTo,
          legalActions: ['fold', 'call', 'raise', 'all_in'],
          dealerSeat: three ? BUTTON : HERO,
          chipUnit: 1,
          bigBlind: 60,
          smallBlind: 30,
          variant,
          structure: 'pot_limit',
          actorSeat: HERO,
          bombPot: false,
          boardCount: 1,
          allInOrFold: false,
          fixedBetSize: null,
          wagersCapped: false,
          tournamentStage: s.stage !== undefined ? s.stage : stageOf(s.satelliteSeats ?? 0),
        },
      },
    ] as ComplaintFixture['actions'],
    forbidden: [],
    seeds: COMPLAINT_SEEDS,
  };
}

const asideStateOf = (s: AsideSpot) => {
  const fx = asideFixture(s);
  return stateAt(fx, fx.actions[fx.actions.length - 1]);
};

function asideRun(s: AsideSpot, opts?: Record<string, unknown>) {
  const st = asideStateOf(s);
  const profile = replayProfiles(st.pn.mode).find((p) => p.live)!;
  const r = replayAt(st, profile, COMPLAINT_SEEDS, opts);
  return { kinds: r.kinds, actions: r.actions, sizesBb: r.sizesBb };
}

const asidePriceOf = (s: AsideSpot, aside?: OmahaCommitZoneReraiseAside) => {
  const st = asideStateOf(s);
  return omahaCommitZoneReraisePrice(
    st.hero,
    st.gs,
    false,
    { raiseTo: st.pn.maxRaiseTo ?? null, riskAdd: 0 },
    aside
  );
};

/** The complained fold of 63564886: the Horse's own cards. */
const HOLE = 'AcTh8s2d';

const SIDES = Object.keys(
  OMAHA_COMMIT_ZONE_RERAISE_ASIDE_OPTIONS
) as OmahaCommitZoneReraiseAsideSide[];
const HOLES = { plo4: HOLE, plo5: `${HOLE}7c`, plo6: `${HOLE}7c4h` } as const;
/** Every node of the price by game and position: six spots, each on one or two of the three sides. */
const SPOTS = (['plo4', 'plo5', 'plo6'] as const).flatMap((variant) =>
  [false, true].map((outOfPosition) => ({ hole: HOLES[variant], variant, outOfPosition }))
);
/** Is this spot on the side a setting closes? */
const onSide = (side: OmahaCommitZoneReraiseAsideSide, spot: (typeof SPOTS)[number]): boolean =>
  side === 'outOfPosition' ? spot.outOfPosition : spot.variant === side;
const withSide = (side: OmahaCommitZoneReraiseAsideSide) => ({
  ...ON,
  [OMAHA_COMMIT_ZONE_RERAISE_ASIDE_OPTIONS[side]]: true,
});

describe('omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced: where it stands aside', () => {
  afterEach(() => HorseMind.reset());

  it('satellite 1: the same node in an ordinary event is priced and its fold changes (the law is not vacuous)', () => {
    expect(asideStateOf({ hole: HOLE }).gs.tournament?.satellite).toBe(false);
    expect(asidePriceOf({ hole: HOLE })?.action).toBe('call');
    const off = asideRun({ hole: HOLE });
    const on = asideRun({ hole: HOLE }, ON);
    expect(off.kinds).toEqual({ fold: COMPLAINT_SEEDS.length });
    expect(on.kinds.fold ?? 0).toBe(0);
  }, 240_000);

  it('satellite 2: in a satellite the price stands aside and every decision is the one with the option off', () => {
    for (const variant of ['plo4', 'plo5', 'plo6'] as const) {
      const hole = { plo4: HOLE, plo5: `${HOLE}7c`, plo6: `${HOLE}7c4h` }[variant];
      for (const outOfPosition of [false, true]) {
        for (const satelliteSeats of [1, 5]) {
          const spot = { hole, variant, outOfPosition, satelliteSeats };
          // the flag reaches the engine state through the producer, not through a typed field
          expect(asideStateOf(spot).gs.tournament?.satellite).toBe(true);
          expect(asidePriceOf(spot)).toBeNull();
          expect(asideRun(spot, ON)).toEqual(asideRun(spot));
        }
      }
    }
  }, 600_000);

  it('deep 1: with exactly one pot left to bet after the call the node is priced; with one chip more it is not', () => {
    for (const variant of ['plo4', 'plo5', 'plo6'] as const) {
      const hole = { plo4: HOLE, plo5: `${HOLE}7c`, plo6: `${HOLE}7c4h` }[variant];
      for (const outOfPosition of [false, true]) {
        const base = { hole, variant, outOfPosition };
        // the call is 360 into 720: the pot after the call is 1,080
        const at = asideStateOf({ ...base, heroBehind: 2820, raiserBehind: 1080 });
        expect(at.gs.pot + (at.gs.toCall ?? 0)).toBe(1080);
        // both stacks deep: the re-raiser's is the smaller one
        expect(asidePriceOf({ ...base, heroBehind: 2820, raiserBehind: 1080 })).not.toBeNull();
        expect(asidePriceOf({ ...base, heroBehind: 2820, raiserBehind: 1081 })).toBeNull();
        // the Horse's stack after the call is the smaller one: 1,440 - 360 = 1,080, then one chip more
        expect(asidePriceOf({ ...base, heroBehind: 1440, raiserBehind: 5000 })).not.toBeNull();
        expect(asidePriceOf({ ...base, heroBehind: 1441, raiserBehind: 5000 })).toBeNull();
        // a deep re-raiser against the recorded Horse stack (704 left after the call): priced, the Horse is the short one
        expect(asidePriceOf({ ...base, raiserBehind: 5000 })).not.toBeNull();
      }
    }
  }, 240_000);

  it('deep 2: with more than one pot left to bet after the call every decision is the one with the option off', () => {
    for (const variant of ['plo4', 'plo5', 'plo6'] as const) {
      const hole = { plo4: HOLE, plo5: `${HOLE}7c`, plo6: `${HOLE}7c4h` }[variant];
      for (const outOfPosition of [false, true]) {
        for (const raiserBehind of [1081, 2460, 5000]) {
          const spot = { hole, variant, outOfPosition, heroBehind: 2820, raiserBehind };
          expect(asideRun(spot, ON)).toEqual(asideRun(spot));
        }
      }
    }
    // not vacuous: aces, which the price re-raises wherever it answers, are left to the bar too
    for (const raiserBehind of [1081, 5000]) {
      const aces = { hole: 'AsAhKsKh', heroBehind: 2820, raiserBehind };
      expect(asidePriceOf(aces)).toBeNull();
      expect(asideRun(aces, ON)).toEqual(asideRun(aces));
    }
    expect(asidePriceOf({ hole: 'AsAhKsKh', heroBehind: 2820, raiserBehind: 1080 })?.action).toBe(
      'raise'
    );
  }, 900_000);

  it('sides 1: every spot is a node the price answers when no side is closed (the laws below are not vacuous)', () => {
    expect(OMAHA_COMMIT_ZONE_RERAISE_ASIDE_OPTIONS).toEqual({
      outOfPosition: 'omahaTournamentCommitZoneReraisePriceStandsAsideOutOfPosition',
      plo5: 'omahaTournamentCommitZoneReraisePriceStandsAsideInPlo5',
      plo6: 'omahaTournamentCommitZoneReraisePriceStandsAsideInPlo6',
    });
    for (const spot of SPOTS) {
      const priced = asidePriceOf(spot);
      expect(priced).not.toBeNull();
      expect(priced!.inPosition).toBe(!spot.outOfPosition);
      // an aside object with nothing closed is the price without one
      expect(asidePriceOf(spot, {})).toEqual(priced);
      expect(asidePriceOf(spot, { outOfPosition: false, plo5: false, plo6: false })).toEqual(
        priced
      );
    }
  }, 240_000);

  it('sides 2: a closed side is handed back to the bar: the price is null and the decision is the one with the option off', () => {
    for (const side of SIDES) {
      for (const spot of SPOTS.filter((x) => onSide(side, x))) {
        const noted: string[] = [];
        expect(asidePriceOf(spot, { [side]: true, note: (x) => noted.push(x) })).toBeNull();
        // counted once, under a side that is closed and that the spot is on (the game is read before the position)
        expect(noted).toHaveLength(1);
        expect(asideRun(spot, withSide(side))).toEqual(asideRun(spot));
      }
    }
  }, 900_000);

  it('sides 3: a closed side takes nothing else away: every other spot decides as with the price alone', () => {
    for (const side of SIDES) {
      for (const spot of SPOTS.filter((x) => !onSide(side, x))) {
        const noted: string[] = [];
        expect(asidePriceOf(spot, { [side]: true, note: (x) => noted.push(x) })).toEqual(
          asidePriceOf(spot)
        );
        expect(noted).toEqual([]);
        expect(asideRun(spot, withSide(side))).toEqual(asideRun(spot, ON));
      }
    }
  }, 900_000);

  it('sides 4: the settings do nothing while the price option is off, and a setting reads === true', () => {
    const all = Object.fromEntries(
      SIDES.map((x) => [OMAHA_COMMIT_ZONE_RERAISE_ASIDE_OPTIONS[x], true])
    );
    for (const spot of SPOTS) {
      expect(asideRun(spot, all)).toEqual(asideRun(spot));
      // a truthy value that is not true closes nothing
      const loose = Object.fromEntries(
        SIDES.map((x) => [OMAHA_COMMIT_ZONE_RERAISE_ASIDE_OPTIONS[x], 1])
      );
      expect(asideRun(spot, { ...ON, ...loose })).toEqual(asideRun(spot, ON));
    }
  }, 900_000);

  it('sides 5: a closed side records its per-hand receipt under its own option name when telemetry is on, and nothing when off or on other sides', () => {
    const runWithReceipts = (spot: AsideSpot, opts: Record<string, unknown>) => {
      enableBrainTelemetry();
      drainFires();
      const st = asideStateOf(spot);
      const profile = replayProfiles(st.pn.mode).find((p) => p.live)!;
      try {
        const scoped = withDecisionFireScope(() =>
          HorseLogic.decide(
            structuredClone(st.hero),
            structuredClone(st.gs),
            profile.style as never,
            profile.mods as never,
            { mind: false, telemetry: true, ...opts } as never
          )
        );
        return {
          action: scoped.value.action,
          receipts: handOptionReceiptsOf(scoped.ruleReceipts) ?? [],
        };
      } finally {
        drainFires();
        disarmBrainTelemetryForTest();
      }
    };
    const closedSpot: Record<OmahaCommitZoneReraiseAsideSide, AsideSpot> = {
      plo5: { hole: HOLES.plo5, variant: 'plo5', outOfPosition: false },
      plo6: { hole: HOLES.plo6, variant: 'plo6', outOfPosition: false },
      outOfPosition: { hole: HOLES.plo4, variant: 'plo4', outOfPosition: true },
    };
    const otherSpot: Record<OmahaCommitZoneReraiseAsideSide, AsideSpot> = {
      plo5: { hole: HOLES.plo4, variant: 'plo4', outOfPosition: false },
      plo6: { hole: HOLES.plo4, variant: 'plo4', outOfPosition: false },
      outOfPosition: { hole: HOLES.plo4, variant: 'plo4', outOfPosition: false },
    };
    for (const side of SIDES) {
      const option = OMAHA_COMMIT_ZONE_RERAISE_ASIDE_OPTIONS[side];
      const closed = runWithReceipts(closedSpot[side], withSide(side));
      expect(closed.receipts).toContainEqual({
        option,
        before: null,
        after: closed.action,
      });
      const off = runWithReceipts(closedSpot[side], ON);
      expect(off.receipts.filter((r) => r.option === option)).toEqual([]);
      const other = runWithReceipts(otherSpot[side], withSide(side));
      expect(other.receipts.filter((r) => r.option === option)).toEqual([]);
    }
  }, 120_000);

  // A closed side returns before the equity is taken: it costs the walk of the hand's actions and the seat ring, no
  // sampling. The limit is on the ratio against the same decisions with every option off.
  it('cost: a closed side costs at most 3 times the same decisions with the option off (relative cost)', () => {
    const all = {
      ...ON,
      ...Object.fromEntries(SIDES.map((x) => [OMAHA_COMMIT_ZONE_RERAISE_ASIDE_OPTIONS[x], true])),
    };
    const spots = SPOTS.filter((x) => x.outOfPosition || x.variant !== 'plo4').map((x) => {
      const st = asideStateOf(x);
      return { st, live: replayProfiles(st.pn.mode).find((p) => p.live)! };
    });
    const seeds = COMPLAINT_SEEDS.slice(0, 3);
    const cost = measureRelativeCost(
      () => spots.forEach(({ st, live }) => replayAt(st, live, seeds, all)),
      () => spots.forEach(({ st, live }) => replayAt(st, live, seeds)),
      { warmupRounds: 2, rounds: 9 }
    );
    console.info(
      `[commit-zone re-raise price, every side closed / off] ratio ${cost.ratio.toFixed(2)}`
    );
    expect(cost.ratio).toBeLessThan(3);
  }, 300_000);
});

/**
 * THE EVENT'S KIND IS NOT KNOWN (bettor28 for lead-28, 2026-12-27; plohead28's review point Q). The satellite line asked
 * `satellite === true`, and the engine fills a missing context with `satellite: false`, so a hand whose tournament
 * context was missing or incomplete was priced in chips as an ordinary event. It stands aside there.
 *
 * AN ERROR IS LOUD (review point J). The price ended in `catch { return null; }`: the rollback rule "any engine error
 * with this rule's name" could never fire. Both tests below fail on the code before 2026-12-27.
 */
describe('omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced: an unknown event stands aside, an error is loud', () => {
  afterEach(() => {
    HorseMind.reset();
    vi.restoreAllMocks();
    disarmBrainTelemetryForTest();
  });

  const ask = (st: ReturnType<typeof asideStateOf>) => ({
    raiseTo: st.pn.maxRaiseTo ?? null,
    riskAdd: 0,
  });

  it('kind 1: a recorded node with no stage, or a stage that was not captured, is not priced; the decision is the one with the option off', () => {
    // not vacuous: the same node with its stage captured is priced and its fold changes ("satellite 1" above)
    expect(asidePriceOf({ hole: HOLE })?.action).toBe('call');
    const unknown: Array<Record<string, unknown> | null> = [
      null,
      { version: 1, status: 'unavailable', reason: 'context_warming' },
      { version: 1, status: 'unavailable', reason: 'context_stale' },
      { version: 1, status: 'not_applicable' },
    ];
    for (const stage of unknown) {
      const spot = { hole: HOLE, stage };
      const st = asideStateOf(spot);
      expect(st.gs.gameMode).toBe('tournament');
      expect(omahaCommitZoneEventKindIsKnown(st.gs)).toBe(false);
      expect(asidePriceOf(spot)).toBeNull();
      expect(asideRun(spot, ON)).toEqual(asideRun(spot));
    }
  }, 240_000);

  it('kind 2: a live context that is not complete is not priced, whatever its satellite field says; complete and not a satellite is', () => {
    const st = asideStateOf({ hole: HOLE });
    const live = (over: Record<string, unknown>): HorseGameStateV2 =>
      ({
        ...st.gs,
        tournament: {
          schemaVersion: 1,
          contextStatus: 'complete',
          contextIssues: [],
          satellite: false,
          satelliteSeats: 0,
          ...over,
        },
      }) as unknown as HorseGameStateV2;
    expect(omahaCommitZoneReraisePrice(st.hero, live({}), false, ask(st))?.action).toBe('call');
    for (const contextStatus of ['incomplete', 'warming', 'stale', undefined])
      expect(
        omahaCommitZoneReraisePrice(st.hero, live({ contextStatus }), false, ask(st))
      ).toBeNull();
    // the kind must be stated: an absent satellite field is not "an ordinary event"
    expect(
      omahaCommitZoneReraisePrice(st.hero, live({ satellite: undefined }), false, ask(st))
    ).toBeNull();
    expect(
      omahaCommitZoneReraisePrice(st.hero, live({ satellite: true }), false, ask(st))
    ).toBeNull();
    const none = { ...st.gs, tournament: undefined } as unknown as HorseGameStateV2;
    expect(omahaCommitZoneReraisePrice(st.hero, none, false, ask(st))).toBeNull();
  }, 120_000);

  it('loud: an engine error inside the price is reported under the rule name and counted; the bar decides', () => {
    const st = asideStateOf({ hole: HOLE });
    const broken = Object.defineProperty({ ...st.gs }, 'actionHistory', {
      enumerable: true,
      get() {
        throw new Error('bettor28: a broken state inside the price');
      },
    }) as HorseGameStateV2;
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    enableBrainTelemetry();
    drainFires();
    expect(omahaCommitZoneReraisePrice(st.hero, broken, false, ask(st))).toBeNull();
    expect(OMAHA_COMMIT_ZONE_RERAISE_ERROR_CONTEXT).toContain(OMAHA_COMMIT_ZONE_RERAISE_OPTION);
    const reported = spy.mock.calls.filter((c) =>
      String(c[0]).includes(OMAHA_COMMIT_ZONE_RERAISE_ERROR_CONTEXT)
    );
    expect(reported).toHaveLength(1);
    expect(String((reported[0][1] as Error).message)).toContain('a broken state inside the price');
    const fires = new Map(drainFires().map((r) => [r.feature, r.fires]));
    expect(fires.get(OMAHA_COMMIT_ZONE_RERAISE_ERROR_RECEIPT)).toBe(1);
    // a priced node reports nothing and counts nothing
    spy.mockClear();
    expect(omahaCommitZoneReraisePrice(st.hero, st.gs, false, ask(st))).not.toBeNull();
    expect(spy).not.toHaveBeenCalled();
    expect(drainFires().some((r) => r.feature === OMAHA_COMMIT_ZONE_RERAISE_ERROR_RECEIPT)).toBe(
      false
    );
  }, 120_000);
});
