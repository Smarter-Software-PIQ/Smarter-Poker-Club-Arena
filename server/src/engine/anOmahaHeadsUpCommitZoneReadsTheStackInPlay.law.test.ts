/**
 * LAW: HEADS-UP, THE OMAHA PREFLOP DECISION READS THE STACK IN PLAY (option
 * omahaTournamentHeadsUpCommitZoneReadsTheStackInPlay, default OFF; PLO lane worker huopen2 for lead-28, 2026-12-27;
 * docs/horse-root-causes.d/the-omaha-commitment-zone-asked-the-horses-own-stack-heads-up.md).
 *
 * The owner's order of 2026-12-27 (the heads-up corrections for every game) after a PLO heads-up match in which the
 * Horse raised 180 and folded to a re-raise. Heads-up the chips at stake are the smaller stack. The all-in price's
 * gate (the call must be 40% of the Horse's stack) and the commitment zone's three shares asked the Horse's OWN stack:
 * in heads-up PLO tournament hands of Nov 14 to Dec 13 2026 a covering Horse folded 47 of 59 re-raised opens at 8 to
 * 14 big blinds in play, a short or level Horse 20 of 76.
 *
 * Every state is built by the real producer (HorseComplaintReplay.stateAt on a public node in the engine's recorded
 * shape: the node of hand 63564886 with its stacks as parameters) and decided by HorseLogic.decide through replayAt.
 *
 * What holds:
 *   1. WHO HOLDS THE SPARE CHIPS DOES NOT TURN A CONTINUE INTO A FOLD. For the same cards, the same bets and the same
 *      stack in play: wherever the Horse that is the SHORT stack continues against the re-raise on every seed, the
 *      Horse that COVERS continues with the option on (the price samples its equity, so at a spot on the margin one
 *      draw of three may fall the other way: never two, and no more than 1 draw in 50 over the grid). RED: without
 *      the option the covering Horse folds most of them (this arm fails on the code before the option);
 *   2. it never makes a covering Horse fold what it continued with without the option (a re-raise without the
 *      option may become the price's call: the short Horse's answer);
 *   3. ONE OWNER PER DECISION: with omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced on, the Horse's own raise
 *      re-raised is answered exactly as with that option alone;
 *   4. it stands aside: a satellite, a third player dealt in, an All-In-Or-Fold table, cash, level stacks, the Horse
 *      the short stack;
 *   5. THE ENGINE ACCEPTS WHAT THE OPTION DECIDES (2026-12-28): at the re-raised open and in the big blind facing an
 *      open, every decision passes the live client's route check and the replay's independent copy (a refused receipt
 *      folds the seat; both checks asked for 40% of the Horse's OWN stack);
 *   6. off, absent and a truthy non-boolean decide the same; a Horse and a person in the other seat get the same
 *      change; the answer repeats.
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
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { horsePhase6AttributionMismatch, strayOptionRoute } from './HorsePhase6Attribution.js';
import { handOptionReceiptsOf } from './HorseHandOptionReceipts.js';
import {
  decisionRuleReceiptsSoFar,
  enableBrainTelemetry,
  withDecisionFireScope,
} from './BrainTelemetry.js';
import { qualifyHorseDecisionIndependently } from './horseDecision/replay/independentQualification.js';

const OPTION = 'omahaTournamentHeadsUpCommitZoneReadsTheStackInPlay';
const PRICE = 'omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced';
const SUIT: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (s: string): Card[] =>
  (s.match(/../g) ?? []).map((t) => ({ rank: t[0] as CardRank, suit: SUIT[t[1]] }));
const HERO = 2;
const NODE = 5;
const SEEDS = COMPLAINT_SEEDS.slice(0, 3);

interface Spot {
  hole: string;
  variant?: string;
  /** the Horse's whole stack and the opponent's whole stack at the start of the hand (30/60 blinds) */
  heroTotal: number;
  hisTotal: number;
  /** the re-raise over the Horse's open to 180 */
  reraiseTo: number;
  mode?: 'tournament' | 'cash';
  satellite?: boolean;
  aof?: boolean;
  third?: boolean;
  person?: boolean;
}
const STAGE = {
  rules: 'tournament-stage-public-v1',
  version: 1,
  status: 'captured',
  format: 'hu_sng',
  entrants: 2,
  playersLeft: 2,
  spotsPaid: 1,
  seatsPerTable: 2,
  inMoney: false,
  nearBubble: false,
  finalTable: false,
  handForHand: false,
  onBreak: false,
  satellite: false,
  satelliteSeats: 0,
  isBounty: false,
  isPko: false,
  isMysteryBounty: false,
  rebuyOpen: false,
  reentryOpen: false,
  registrationOpen: false,
  lateRegistrationOpen: false,
  addOnPeriodOpen: false,
  currentLevel: 3,
};

/** The Horse on the button opened to 180 at 30/60 and the big blind re-raised; the Horse to act. */
function fixture(s: Spot): ComplaintFixture {
  const variant = s.variant ?? 'plo4';
  const heroIn = 180;
  const reraiseTo = Math.min(s.reraiseTo, s.hisTotal);
  const hisBehind = s.hisTotal - reraiseTo;
  const heroBehind = s.heroTotal - heroIn;
  const pot = heroIn + reraiseTo + (s.third ? reraiseTo : 0);
  const toCall = reraiseTo - heroIn;
  const potRaiseTo = reraiseTo + pot + toCall;
  const maxRaiseTo = Math.min(heroIn + heroBehind, potRaiseTo);
  const seats = [
    [1, hisBehind, reraiseTo, reraiseTo, 0, 0, hisBehind === 0 ? 2 : 0],
    [HERO, heroBehind, heroIn, heroIn, 0, 0, 0],
    ...(s.third ? [[3, 2000, reraiseTo, reraiseTo, 0, 0, 0]] : []),
  ];
  const mode = s.mode ?? 'tournament';
  return {
    version: 1,
    slug: 'omaha-heads-up-commit-zone-stack-in-play',
    title: 'the Horse opened the button to pot heads-up and was re-raised',
    complaint: 'the Horse raised 180 chips and folded to a 520 chip shove (owner, 2026-12-27)',
    handId: '63564886-shape-stack-in-play',
    fmt: mode === 'cash' ? 'cash' : 'tour',
    variant,
    players: [1, HERO, ...(s.third ? [3] : [])].map((seat) => ({
      seat,
      isHorse: seat === HERO || (seat === 1 && s.person !== true),
    })),
    hole: { [HERO]: cards(s.hole) },
    actions: [
      { ord: 1, seat: 1, stage: 'preflop', action: 'bb', amount: 60 },
      { ord: 2, seat: HERO, stage: 'preflop', action: 'sb', amount: 30 },
      { ord: 3, seat: HERO, stage: 'preflop', action: 'raise', amount: 180, isFullRaise: true },
      { ord: 4, seat: 1, stage: 'preflop', action: 'raise', amount: reraiseTo, isFullRaise: true },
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
          mode,
          asset: 'chips',
          seats,
          boards: [''],
          street: 'preflop',
          toCall,
          currentBet: reraiseTo,
          minRaiseTo: Math.min(maxRaiseTo, 2 * reraiseTo - heroIn),
          maxRaiseTo,
          legalActions:
            hisBehind > 0 || s.third ? ['fold', 'call', 'raise', 'all_in'] : ['fold', 'call'],
          dealerSeat: HERO,
          chipUnit: 1,
          bigBlind: 60,
          smallBlind: 30,
          variant,
          structure: 'pot_limit',
          actorSeat: HERO,
          bombPot: false,
          boardCount: 1,
          allInOrFold: s.aof === true,
          fixedBetSize: null,
          wagersCapped: false,
          tournamentStage:
            mode === 'cash'
              ? { status: 'not_applicable', version: 1 }
              : {
                  ...STAGE,
                  ...(s.satellite ? { satellite: true, satelliteSeats: 1 } : {}),
                  ...(s.third
                    ? { playersLeft: 3, entrants: 3, seatsPerTable: 3, format: 'spin' }
                    : {}),
                },
        },
      },
    ] as ComplaintFixture['actions'],
    forbidden: [],
    seeds: COMPLAINT_SEEDS,
  };
}
/** The Horse in the big blind with the big stack, the button opened to `openTo` out of `inPlay` chips. */
function bigBlind(hole: string, openTo: number, inPlay: number): ComplaintFixture {
  const fx = structuredClone(
    fixture({ hole, heroTotal: BIG, hisTotal: inPlay, reraiseTo: openTo })
  );
  const node = fx.actions.find((a) => a.ord === NODE)!;
  const pn = node.publicNode as unknown as Record<string, unknown>;
  const behind = inPlay - openTo;
  const toCall = openTo - 60;
  const pot = openTo + 60;
  const maxRaiseTo = Math.min(BIG, openTo + pot + toCall);
  Object.assign(pn, {
    pot,
    toCall,
    currentBet: openTo,
    dealerSeat: 1,
    minRaiseTo: Math.min(maxRaiseTo, 2 * openTo - 60),
    maxRaiseTo,
    seats: [
      [1, behind, openTo, openTo, 0, 0, 0],
      [HERO, BIG - 60, 60, 60, 0, 0, 0],
    ],
  });
  fx.actions = [
    { ord: 1, seat: HERO, stage: 'preflop', action: 'bb', amount: 60 },
    { ord: 2, seat: 1, stage: 'preflop', action: 'sb', amount: 30 },
    { ord: 3, seat: 1, stage: 'preflop', action: 'raise', amount: openTo, isFullRaise: true },
    node,
  ] as ComplaintFixture['actions'];
  return fx;
}
/** The Horse covers and faces a raise whose price is under 0.15. */
function tokenSpots(hole: string): Array<[number, ComplaintFixture]> {
  const out: Array<[number, ComplaintFixture]> = [];
  // raises back and forth, each the smallest legal (120): 180, 300, 420, 540 (and on to 780)
  for (const [mine, his] of [
    [420, 540],
    [660, 780],
  ])
    for (const inPlay of [his + 60, his + 240, his + 600, his + 1200]) {
      const heroTotal = inPlay + 900;
      const fx = structuredClone(fixture({ hole, heroTotal, hisTotal: inPlay, reraiseTo: his }));
      const node = fx.actions.find((a) => a.ord === NODE)!;
      const toCall = his - mine;
      const pot = his + mine;
      const maxRaiseTo = Math.min(heroTotal, his + pot + toCall);
      Object.assign(node.publicNode as unknown as Record<string, unknown>, {
        pot,
        toCall,
        currentBet: his,
        minRaiseTo: his + 120,
        maxRaiseTo,
        seats: [
          [1, inPlay - his, his, his, 0, 0, 0],
          [HERO, heroTotal - mine, mine, mine, 0, 0, 0],
        ],
      });
      const raises: ComplaintFixture['actions'] = [];
      for (let to = 180, seat = HERO; to <= his; to += 120, seat = seat === HERO ? 1 : HERO)
        raises.push({
          ord: 2 + (to - 60) / 1200,
          seat,
          stage: 'preflop',
          action: 'raise',
          amount: to,
          isFullRaise: true,
        } as ComplaintFixture['actions'][number]);
      fx.actions = [...fx.actions.slice(0, 2), ...raises, node];
      out.push([toCall, fx]);
    }
  // the re-raise is an all-in for a few chips more than the Horse's open
  for (const his of [200, 220, 240])
    out.push([his - 180, fixture({ hole, heroTotal: BIG, hisTotal: his, reraiseTo: his })]);
  return out;
}
function run(s: Spot, opts: Record<string, unknown> = {}) {
  const fx = fixture(s);
  const st = stateAt(fx, fx.actions.find((a) => a.ord === NODE)!);
  const live = replayProfiles(st.pn.mode).find((p) => p.live)!;
  const r = replayAt(st, live, SEEDS, opts);
  return { kinds: r.kinds, actions: r.actions, sizesBb: r.sizesBb };
}
const folds = (r: { kinds: Record<string, number> }): number => r.kinds.fold ?? 0;
const ON = { [OPTION]: true };

const HOLES = [
  'AcTh8s2d',
  'KdJdJc6h',
  'QsJh9s8h',
  'Ad9d7c6c',
  'KsQd8s4d',
  'Th9h6c5c',
  'AhKc5h2c',
  'JsTs7d3d',
  'Qc9c8d2h',
  'Kh8h7s5s',
  'As6s4h3h',
  '9s8d5s4d',
];
/** [the re-raise to, the stack in play]: the owner's two sizes and the bands the hand history shows (8 to 14 bb). */
const SIZES: Array<[number, number]> = [
  [540, 756],
  [390, 687],
  [540, 600],
  [480, 840],
  [540, 720],
];
const BIG = 1244;

describe('heads-up, the Omaha preflop decision reads the stack in play', () => {
  afterEach(() => HorseMind.reset());

  it('who holds the spare chips does not turn a continue into a fold; RED without the option', () => {
    let fault = 0;
    let seen = 0;
    let onFolds = 0;
    let onSeeds = 0;
    for (const [reraiseTo, inPlay] of SIZES)
      for (const hole of HOLES) {
        const label = `${hole} re-raise to ${reraiseTo}, ${inPlay} in play`;
        // the Horse is the short stack: its own stack IS the stack in play
        const short = run({ hole, heroTotal: inPlay, hisTotal: BIG, reraiseTo });
        const covering: Spot = { hole, heroTotal: BIG, hisTotal: inPlay, reraiseTo };
        const off = run(covering);
        const on = run(covering, ON);
        seen++;
        if (folds(short) === 0) {
          if (folds(off) > 0) fault++;
          // the price samples its equity: at a spot on the margin one draw may fall the other way, never most of them
          expect(folds(on), label).toBeLessThanOrEqual(1);
          onFolds += folds(on);
          onSeeds += SEEDS.length;
        }
        // 2. never a new fold
        if (folds(off) === 0) expect(folds(on), label).toBeLessThanOrEqual(folds(short));
        // 5. off = absent = a truthy non-boolean
        expect(run(covering, { [OPTION]: false }), label).toEqual(off);
        expect(run(covering, { [OPTION]: 'yes' }), label).toEqual(off);
      }
    console.info(
      `[${OPTION}] short continues and covering folded without the option: ${fault} of ${seen}`
    );
    console.info(
      `[${OPTION}] with the option on: ${onFolds} folds in ${onSeeds} draws where the short Horse never folds`
    );
    // over the grid the covering Horse folds no more than 1 draw in 50 where the short Horse never folds (measured 1 in 180)
    expect(onFolds * 50).toBeLessThanOrEqual(onSeeds);
    // not vacuous: the fault exists in this build
    expect(fault).toBeGreaterThanOrEqual(5);
  }, 900_000);

  it('the engine accepts every decision with the option on: the live route check and the replay copy admit it', () => {
    let priced = 0;
    let onlyByOption = 0;
    const check = (fx: ComplaintFixture, label: string, mind = false): void => {
      const st = stateAt(fx, fx.actions.find((a) => a.ord === NODE)!);
      const live = replayProfiles(st.pn.mode).find((p) => p.live)!;
      for (const seed of SEEDS) {
        HorseMind.reset();
        seedFastRandom(seed);
        const opts = { mind, telemetry: true, ...ON } as never;
        const snapshot = {
          player: structuredClone(st.hero),
          gameState: structuredClone(st.gs),
          opts,
        };
        enableBrainTelemetry();
        const { d, receipts } = withDecisionFireScope(() => {
          const made = HorseLogic.decide(st.hero, st.gs, live.style, live.mods, opts);
          return { d: made, receipts: handOptionReceiptsOf(decisionRuleReceiptsSoFar()) };
        }).value;
        const route = d.tournamentPreflopAttribution?.route;
        if (route === 'variant_price') priced++;
        expect(horsePhase6AttributionMismatch(d, snapshot as never), `${label} ${route}`).toBe(
          null
        );
        const replayed = qualifyHorseDecisionIndependently({
          ...snapshot,
          attribution: d.tournamentPreflopAttribution,
        } as never);
        expect(replayed.route.status, `${label} ${route}`).toBe('agreed');
        // the wider gate is watched: a route admitted only through the option names it
        expect(strayOptionRoute(d, snapshot as never, receipts), label).toBe(null);
        if (strayOptionRoute(d, snapshot as never, undefined)?.option === OPTION) onlyByOption++;
      }
    };
    for (const hole of HOLES) {
      for (const [reraiseTo, inPlay] of SIZES)
        for (const mind of [false, true])
          check(
            fixture({ hole, heroTotal: BIG, hisTotal: inPlay, reraiseTo }),
            `${hole} ${reraiseTo} memory ${mind}`,
            mind
          );
      // the big blind, one open: the call is 40% of what is left of the stack in play and under a quarter of its own
      for (const [openTo, inPlay] of [
        [180, 340],
        [180, 300],
        [150, 270],
      ] as const)
        for (const mind of [false, true])
          check(
            bigBlind(hole, openTo, inPlay),
            `${hole} big blind facing ${openTo} of ${inPlay} memory ${mind}`,
            mind
          );
    }
    // not vacuous: the price's route answered
    expect(priced).toBeGreaterThanOrEqual(30);
    expect(onlyByOption).toBeGreaterThanOrEqual(30);
  }, 900_000);

  it('one owner per decision: with the commitment-zone price on, its node is answered as with that option alone', () => {
    for (const [reraiseTo, inPlay] of SIZES)
      for (const hole of HOLES) {
        const covering: Spot = { hole, heroTotal: BIG, hisTotal: inPlay, reraiseTo };
        const priceAlone = run(covering, { [PRICE]: true });
        const both = run(covering, { [PRICE]: true, [OPTION]: true });
        expect(both, `${hole} ${reraiseTo}/${inPlay}`).toEqual(priceAlone);
      }
  }, 900_000);

  it('at a token price (under 0.15) it never folds a call: smallest raises back and forth, and an all-in for a few chips more', () => {
    // everyFoldOfACallKnowsTheTinyBetLine.law.test.ts asks this of every rule that can fold a call; this one acts in the
    // preflop reference, which that census does not list, so it is asked here.
    let calls = 0;
    let nodes = 0;
    let moved = 0;
    for (const hole of HOLES)
      for (const [toCall, spot] of tokenSpots(hole)) {
        const st = stateAt(spot, spot.actions.find((a) => a.ord === NODE)!);
        expect(toCall / (st.gs.pot + toCall)).toBeLessThan(0.15);
        const live = replayProfiles(st.pn.mode).find((p) => p.live)!;
        for (const mind of [false, true]) {
          const off = replayAt(st, live, SEEDS, { mind }).kinds;
          const on = replayAt(st, live, SEEDS, { mind, ...ON }).kinds;
          nodes++;
          if (JSON.stringify(on) !== JSON.stringify(off)) moved++;
          calls += (off.call ?? 0) + (off.jam ?? 0) + (off.raise ?? 0);
          const label = `${hole} ${toCall} into ${st.gs.pot}, ${JSON.stringify(st.gs.players.map((p) => p.stack + p.bet))}`;
          expect(folds({ kinds: on }), label).toBeLessThanOrEqual(folds({ kinds: off }));
        }
      }
    console.info(
      `[${OPTION}] token price: ${calls} continues without the option in ${nodes} nodes, ${moved} answered differently with it`
    );
    expect(calls).toBeGreaterThan(0);
    expect(moved).toBeGreaterThan(0); // the option acts at these spots
  }, 900_000);

  it('it stands aside: a satellite, a third player dealt in, All-In-Or-Fold, cash, level stacks, the Horse short', () => {
    for (const hole of HOLES.slice(0, 6)) {
      const base = { hole, heroTotal: BIG, hisTotal: 756, reraiseTo: 540 };
      const others: Array<[string, Spot]> = [
        ['satellite', { ...base, satellite: true }],
        ['three dealt in', { ...base, third: true }],
        ['all-in-or-fold', { ...base, aof: true }],
        ['cash', { ...base, mode: 'cash' }],
        ['level stacks', { ...base, heroTotal: 756 }],
        ['the Horse short', { ...base, heroTotal: 756, hisTotal: BIG }],
      ];
      for (const [name, s] of others) expect(run(s, ON), `${hole} ${name}`).toEqual(run(s));
    }
  }, 900_000);

  it('reads nobody: a Horse and a person in the other seat get the same change; the answer repeats', () => {
    for (const hole of HOLES.slice(0, 6)) {
      const s: Spot = { hole, heroTotal: BIG, hisTotal: 756, reraiseTo: 540 };
      const p: Spot = { ...s, person: true };
      const changed = JSON.stringify(run(s, ON)) !== JSON.stringify(run(s));
      const changedPerson = JSON.stringify(run(p, ON)) !== JSON.stringify(run(p));
      expect(changedPerson, hole).toBe(changed);
      expect(run(s, ON), hole).toEqual(run(s, ON));
    }
  }, 900_000);
});
