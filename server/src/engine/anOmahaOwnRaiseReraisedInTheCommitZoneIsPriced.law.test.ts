/**
 * LAW: INSIDE THE OMAHA COMMITMENT ZONE THE HORSE'S OWN RAISE, RE-RAISED, IS ANSWERED BY THE PRICE (option
 * omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced, default OFF; PLO lane worker plocommit28, 2026-12-27).
 *
 * Owner complaint of 2026-12-27 (PLO4 heads-up Sit & Go): the Horse opened the button to pot (180 at 30/60), was
 * re-raised to 540 by a player who kept 216 behind, and folded at 2 to 1 (hand 63564886; 63564878 the same against a
 * re-raise to 390 with 297 behind). The fold was the zone's fixed strength bar (HorsePreflop.ts V25); the same spot
 * with the short stack on the Horse's side was priced and called (63564884).
 *
 * Every state here is built by the real producer: HorseComplaintReplay.stateAt on the recorded public node of those
 * hands (seats, stacks, bets, pot, legal actions as the engine recorded them; the Horse's own cards; no person's
 * cards), and decided by HorseLogic.decide through replayAt. Nothing is typed in the shape a module reads.
 *
 * With the option off (absent or false) every decision is the one of the code before it: laws 1 and 2 pin that the
 * fold is still there off, so they fail on the old code only in their ON half, which did not exist.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit } from '../types.js';
import {
  BASE_STYLES,
  COMPLAINT_SEEDS,
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import { HorseMind } from './HorseMind.js';
import {
  OMAHA_COMMIT_ZONE_OUT_OF_POSITION_MARGIN,
  OMAHA_COMMIT_ZONE_RERAISE_OPTION,
  omahaCommitZoneReraisePrice,
} from './HorseOmahaCommitZoneReraisePrice.js';
import { measureRelativeCost } from '../testing/relativeCost.js';

const SUIT: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (s: string): Card[] =>
  (s.match(/../g) ?? []).map((t) => ({ rank: t[0] as CardRank, suit: SUIT[t[1]] }));

const HERO = 2;
const NODE = 5;
const ON = { [OMAHA_COMMIT_ZONE_RERAISE_OPTION]: true };

interface Spot {
  hole: string;
  variant?: string;
  /** the Horse's stack behind after its open to 180 */
  heroBehind: number;
  /** the re-raiser's raise-to and what he keeps behind */
  reraiseTo: number;
  raiserBehind: number;
  /** a third seat that called the re-raise (multiway control) */
  third?: boolean;
  /** the Horse limped instead of raising (it has not raised in this hand) */
  heroLimped?: boolean;
}

/** The recorded node of hand 63564886 (30/60, the Horse on the button with 180 in), its stacks and sizes as parameters. */
function fixture(s: Spot): ComplaintFixture {
  const variant = s.variant ?? 'plo4';
  const heroIn = s.heroLimped ? 60 : 180;
  const pot = heroIn + s.reraiseTo + (s.third ? s.reraiseTo : 0);
  const toCall = s.reraiseTo - heroIn;
  const potRaiseTo = s.reraiseTo + pot + toCall;
  const maxRaiseTo = Math.min(heroIn + s.heroBehind, potRaiseTo);
  const seats = [
    [1, s.raiserBehind, s.reraiseTo, s.reraiseTo, 0, 0, s.raiserBehind === 0 ? 2 : 0],
    [HERO, s.heroBehind, heroIn, heroIn, 0, 0, 0],
    ...(s.third ? [[3, 2000, s.reraiseTo, s.reraiseTo, 0, 0, 0]] : []),
  ];
  return {
    version: 1,
    slug: 'omaha-commit-zone-own-raise-reraised',
    title: 'the Horse opened the button to pot and was re-raised by a nearly committed player',
    complaint: 'the Horse raised 180 chips and folded to a 520 chip shove (owner, 2026-12-27)',
    handId: '63564886-shape',
    fmt: 'tour',
    variant,
    players: [1, HERO, ...(s.third ? [3] : [])].map((seat) => ({ seat, isHorse: seat === HERO })),
    hole: { [HERO]: cards(s.hole) },
    actions: [
      { ord: 1, seat: 1, stage: 'preflop', action: 'bb', amount: 60 },
      { ord: 2, seat: HERO, stage: 'preflop', action: 'sb', amount: 30 },
      s.heroLimped
        ? { ord: 3, seat: HERO, stage: 'preflop', action: 'call', amount: 60 }
        : { ord: 3, seat: HERO, stage: 'preflop', action: 'raise', amount: 180, isFullRaise: true },
      {
        ord: 4,
        seat: 1,
        stage: 'preflop',
        action: 'raise',
        amount: s.reraiseTo,
        isFullRaise: true,
      },
      {
        ord: NODE,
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
          currentBet: s.reraiseTo,
          minRaiseTo: Math.min(maxRaiseTo, 2 * s.reraiseTo - heroIn),
          maxRaiseTo,
          legalActions:
            s.raiserBehind > 0 || s.third ? ['fold', 'call', 'raise', 'all_in'] : ['fold', 'call'],
          dealerSeat: HERO,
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
          // The stage as the recorder captured it on the complained hand's table (a heads-up Sit & Go, 2026-12-27).
          // Until 2026-12-27 this fixture typed `{ status: 'not_applicable' }`, a stage no tournament node records:
          // the price read that missing context as an ordinary event. It now stands aside there
          // (anOmahaCommitZoneReraisePriceStandsAside.law.test.ts, "the event's kind is not known").
          tournamentStage: {
            ageMs: 2627,
            isPko: false,
            rules: 'tournament-stage-public-v1',
            format: 'hu_sng',
            status: 'captured',
            inMoney: false,
            onBreak: false,
            version: 1,
            entrants: 2,
            isBounty: false,
            rebuyOpen: false,
            satellite: false,
            spotsPaid: 1,
            finalTable: false,
            nearBubble: true,
            handForHand: false,
            playersLeft: 2,
            reentryOpen: false,
            currentLevel: 0,
            seatsPerTable: 2,
            satelliteSeats: 0,
            addOnPeriodOpen: false,
            isMysteryBounty: false,
            registrationOpen: false,
            mysteryBountyStage: 'none',
            lateRegistrationOpen: false,
          },
        },
      },
    ] as ComplaintFixture['actions'],
    forbidden: [],
    seeds: COMPLAINT_SEEDS,
  };
}

const stateOf = (s: Spot) => {
  const fx = fixture(s);
  return stateAt(fx, fx.actions.find((a) => a.ord === NODE)!);
};

function run(s: Spot, opts?: Record<string, unknown>, style?: string) {
  const st = stateOf(s);
  const profiles = replayProfiles(st.pn.mode);
  const profile = style ? profiles.find((p) => p.name === style)! : profiles.find((p) => p.live)!;
  const r = replayAt(st, profile, COMPLAINT_SEEDS, opts);
  return { kinds: r.kinds, actions: r.actions, sizesBb: r.sizesBb };
}

/** The two complained folds, as recorded: the Horse's cards, its stack behind, the re-raise and what he kept. */
const FOLD_886: Spot = { hole: 'AcTh8s2d', heroBehind: 1064, reraiseTo: 540, raiserBehind: 216 };
const FOLD_878: Spot = { hole: 'KdJdJc6h', heroBehind: 1133, reraiseTo: 390, raiserBehind: 297 };
/**
 * The same node priced at the deepest stacks the price answers: after the call exactly one pot (1,080) is left to
 * bet, so the call is not the end of the hand. With more than that the price stands aside (BARS-PLOCOMMIT-AMEND-2;
 * anOmahaCommitZoneReraisePriceStandsAside.law.test.ts), so the 2,460 behind this law first used is no longer priced.
 */
const DEEP = { heroBehind: 2820, reraiseTo: 540, raiserBehind: 1080 };

describe('omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced', () => {
  afterEach(() => HorseMind.reset());

  it('law 1: the recorded folds of 63564886 and 63564878 are folds off and never folds on, on every seed', () => {
    for (const spot of [FOLD_886, FOLD_878]) {
      const off = run(spot);
      expect(off.kinds).toEqual({ fold: COMPLAINT_SEEDS.length });
      expect(run(spot, { [OMAHA_COMMIT_ZONE_RERAISE_OPTION]: false })).toEqual(off);
      const on = run(spot, ON);
      expect(on.kinds.fold ?? 0).toBe(0);
      // one answer on every seed: the price draws nothing
      expect(Object.keys(on.kinds)).toHaveLength(1);
    }
  }, 240_000);

  it('law 2: no playing style folds its own raise at that price with the option on', () => {
    for (const style of BASE_STYLES) {
      expect(run(FOLD_886, ON, style).kinds.fold ?? 0).toBe(0);
      expect(run(FOLD_878, ON, style).kinds.fold ?? 0).toBe(0);
    }
  }, 600_000);

  it('law 3: it is a price, not a call: the same cards are worth less when the re-raiser keeps a pot behind, and aces re-raise', () => {
    const st = stateOf({ hole: FOLD_886.hole, ...DEEP });
    const weak = omahaCommitZoneReraisePrice(st.hero, st.gs, false, {
      raiseTo: st.pn.maxRaiseTo ?? null,
      riskAdd: 0,
    });
    const shallow = stateOf(FOLD_886);
    const priced = omahaCommitZoneReraisePrice(shallow.hero, shallow.gs, false, {
      raiseTo: shallow.pn.maxRaiseTo ?? null,
      riskAdd: 0,
    });
    expect(priced?.action).toBe('call');
    expect(weak).not.toBeNull();
    // the same price on the call, less of the equity realized with one pot left to bet
    expect(weak!.verdict.price).toBeCloseTo(priced!.verdict.price, 9);
    expect(weak!.verdict.realization).toBeLessThan(priced!.verdict.realization);
    expect(weak!.verdict.evCall).toBeLessThan(priced!.verdict.evCall);
    const aces = stateOf({ ...FOLD_886, hole: 'AsAhKsKh' });
    expect(
      omahaCommitZoneReraisePrice(aces.hero, aces.gs, false, {
        raiseTo: aces.pn.maxRaiseTo ?? null,
        riskAdd: 0,
      })?.action
    ).toBe('raise');
    // and a worse price folds what a better price calls: the survival premium is part of the price
    const dear = omahaCommitZoneReraisePrice(shallow.hero, shallow.gs, false, {
      raiseTo: shallow.pn.maxRaiseTo ?? null,
      riskAdd: 0.5,
    });
    expect(dear?.action).toBe('fold');
  }, 120_000);

  it('law 4: out of position needs more: every hand that continues out of position continues in position', () => {
    const HOLES = [
      'AcTh8s2d',
      'KdJdJc6h',
      'Jd5s5c4d',
      'AsAhKsKh',
      'QsJsTh9h',
      '9s8s7h6h',
      'Kc9d4s2h',
      'Tc7d3s2h',
      'AdKdQcJc',
      '8c8d3s2h',
      'QcQd7s2h',
      'Ah5h4s3d',
    ];
    let stricter = 0;
    for (const hole of HOLES) {
      for (const base of [FOLD_886, FOLD_878, { ...FOLD_886, ...DEEP }]) {
        const st = stateOf({ ...base, hole });
        const ask = { raiseTo: st.pn.maxRaiseTo ?? null, riskAdd: 0 };
        const ip = omahaCommitZoneReraisePrice(st.hero, st.gs, false, ask)!;
        const oop = omahaCommitZoneReraisePrice(st.hero, { ...st.gs, dealerSeat: 1 }, false, ask)!;
        expect(ip.inPosition).toBe(true);
        expect(oop.inPosition).toBe(false);
        expect(oop.hurdleCall - ip.hurdleCall).toBeCloseTo(
          OMAHA_COMMIT_ZONE_OUT_OF_POSITION_MARGIN *
            (st.gs.pot + Math.min(st.gs.toCall ?? 0, st.hero.stack)),
          6
        );
        expect(oop.verdict.realization).toBeLessThanOrEqual(ip.verdict.realization);
        if (oop.action !== 'fold') expect(ip.action).not.toBe('fold');
        if (ip.action !== 'fold' && oop.action === 'fold') stricter++;
      }
    }
    // not vacuous: some hand continues in position and folds out of position at the same price
    expect(stricter).toBeGreaterThan(0);
  }, 240_000);

  it('law 5: five- and six-card Omaha are answered; the fold of the bar is priced there too', () => {
    for (const [variant, hole] of [
      ['plo5', 'AcTh8s2d7c'],
      ['plo6', 'AcTh8s2d7c4h'],
    ] as const) {
      const spot = { ...FOLD_886, variant, hole };
      const st = stateOf(spot);
      const priced = omahaCommitZoneReraisePrice(st.hero, st.gs, false, {
        raiseTo: st.pn.maxRaiseTo ?? null,
        riskAdd: 0,
      });
      expect(priced).not.toBeNull();
      const on = run(spot, ON);
      expect(Object.keys(on.kinds)).toHaveLength(1);
      if (priced!.action !== 'fold') expect(on.kinds.fold ?? 0).toBe(0);
    }
  }, 240_000);

  it('law 6: it stands aside (the decision is the one with the option off) where it has no price', () => {
    const aside: Spot[] = [
      // Omaha Hi-Lo: not answered
      { ...FOLD_886, variant: 'plo8' },
      // a third player in for the price: the equity is taken against one range only
      { ...FOLD_886, third: true },
      // the Horse has not raised in this hand
      { ...FOLD_886, heroLimped: true },
    ];
    for (const spot of aside) {
      const st = stateOf(spot);
      expect(
        omahaCommitZoneReraisePrice(st.hero, st.gs, false, {
          raiseTo: st.pn.maxRaiseTo ?? null,
          riskAdd: 0,
        })
      ).toBeNull();
      expect(run(spot, ON)).toEqual(run(spot));
    }
  }, 240_000);

  it('law 7: the price reads no label of who the re-raiser is', () => {
    const st = stateOf(FOLD_886);
    const ask = { raiseTo: st.pn.maxRaiseTo ?? null, riskAdd: 0 };
    const base = omahaCommitZoneReraisePrice(st.hero, st.gs, false, ask);
    const flipped = {
      ...st.gs,
      players: st.gs.players.map((p) =>
        p.seat === HERO
          ? p
          : ({ ...p, is_horse: !(p as { is_horse?: boolean }).is_horse } as typeof p)
      ),
    };
    expect(omahaCommitZoneReraisePrice(st.hero, flipped, false, ask)).toEqual(base);
  });

  // Off, this node is two comparisons against a bar (about a fifth of a millisecond); on, it is one 400-sample card-id
  // equity. The limit is on the ratio at the nodes the option answers, the only ones it adds anything to.
  it('cost: the option on costs at most 8 times the same decisions off (relative cost)', () => {
    const spots = [FOLD_886, FOLD_878].map((s) => {
      const st = stateOf(s);
      return { st, live: replayProfiles(st.pn.mode).find((p) => p.live)! };
    });
    const seeds = COMPLAINT_SEEDS.slice(0, 3);
    const cost = measureRelativeCost(
      () => spots.forEach(({ st, live }) => replayAt(st, live, seeds, ON)),
      () => spots.forEach(({ st, live }) => replayAt(st, live, seeds)),
      { warmupRounds: 2, rounds: 9 }
    );
    console.info(`[${OMAHA_COMMIT_ZONE_RERAISE_OPTION} on / off] ratio ${cost.ratio.toFixed(2)}`);
    expect(cost.ratio).toBeLessThan(8);
  }, 300_000);
});
