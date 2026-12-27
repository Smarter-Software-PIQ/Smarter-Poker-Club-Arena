/**
 * LAW: WHERE THE COMMIT-ZONE RE-RAISE PRICE STANDS ASIDE, THE DECISION IS THE ONE WITH THE OPTION OFF, AND NOTHING ELSE MOVES
 * (option omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced, default OFF; PLO lane worker plohead28 for lead-28,
 * 2026-12-27; docs/horse-root-causes.d/omaha-commit-zone-folded-its-own-raise-on-a-fixed-bar.md, "Where it stands aside").
 *
 * SATELLITES. The option's declared grade asks 0 changed decisions in satellites (bar B9, S1): a satellite pays seats,
 * and the price is in chips. The first build did not stand aside there (the word satellite was not in the module).
 *
 * Every state is built by the real producer: HorseComplaintReplay.stateAt on the recorded public node of hand 63564886
 * (the owner's complaint of 2026-12-27) with the tournament stage in the shape the recorder captures it
 * (tournament-stage-public-v1), and decided by HorseLogic.decide through replayAt. Nothing is typed in the shape the
 * price module reads: the satellite flag reaches it through stateAt's own projection of the recorded stage.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit } from '../types.js';
import {
  COMPLAINT_SEEDS,
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import { HorseMind } from './HorseMind.js';
import {
  OMAHA_COMMIT_ZONE_RERAISE_OPTION,
  omahaCommitZoneReraisePrice,
} from './HorseOmahaCommitZoneReraisePrice.js';

const SUIT: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (s: string): Card[] =>
  (s.match(/../g) ?? []).map((t) => ({ rank: t[0] as CardRank, suit: SUIT[t[1]] }));

const RAISER = 1;
const HERO = 2;
const BUTTON = 3;
const ON = { [OMAHA_COMMIT_ZONE_RERAISE_OPTION]: true };

interface AsideSpot {
  hole: string;
  variant?: string;
  /** the event is a satellite that pays this many seats (0: an ordinary event) */
  satelliteSeats?: number;
  /** three dealt, the button folded, the Horse in the small blind: it acts first after the flop (out of position) */
  outOfPosition?: boolean;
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
  const raiserBehind = 216;
  const heroBehind = 1064;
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
          tournamentStage: stageOf(s.satelliteSeats ?? 0),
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

const asidePriceOf = (s: AsideSpot) => {
  const st = asideStateOf(s);
  return omahaCommitZoneReraisePrice(st.hero, st.gs, false, {
    raiseTo: st.pn.maxRaiseTo ?? null,
    riskAdd: 0,
  });
};

/** The complained fold of 63564886: the Horse's own cards. */
const HOLE = 'AcTh8s2d';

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
});
