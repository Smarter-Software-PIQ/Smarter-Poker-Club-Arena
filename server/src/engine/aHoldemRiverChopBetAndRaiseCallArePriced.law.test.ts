/**
 * LAW: A HAND THAT CANNOT BEAT ANY HOLDING IS NEVER A VALUE BET, CHOPS ARE PRICED AS CHOPS, AND A RIVER RAISE IS
 * PRICED ONLY ON ENOUGH EVIDENCE (holdemRiverChopBetAndRaiseCallArePriced, PLO lead-20 riverraise2, 2026-12-13;
 * default OFF).
 *
 * WHY. Hand f7bd67ae (2026-12-06 22:50 Chicago, NLH cash): the board was a five-high straight. The Horse bet the pot
 * with a hand whose best five cards were the board and then called a 144 bb all-in raise it could only tie or lose to
 * (-159 bb). The first fix (holdemRiverRaiseIsPricedWithTies, PR #13368) graded Evidence NOT MET: its re-raise rule
 * lost -219.8 bb over 9 real changes, it folded a winning straight on a people's table of 19 players, and it cost 3.39
 * times off at p99. Root cause: docs/horse-root-causes.d/holdem-river-chop-bet-and-raise-call-were-not-priced.md.
 *
 * WHAT IT GUARDS:
 *  G-a  a tie returns half the pot: the call's value counts win, tie and loss shares separately, exactly.
 *  G-b  a hand that plays the board beats nothing (the early-stop screen and the full pass agree).
 *  G-c  chops are chops in the bet's price: each reply of a tying holding (fold, call, raise) is priced exactly.
 *  G-d  the source order: his own shown raises only past noise, else people's cell ONLY from 30 distinct players
 *       (29 is refused and its parent read), else nothing (the decision is today's).
 *  G-e  a straight or better that beats a holding is never folded on people's table; a chop-only straight can be.
 *  G-f  wired: the f7bd67ae shape answers check, then fold, on every seed; a re-raise, a three-way pot, a tournament
 *       and a river first bet are untouched; off, nothing fires.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { drainFires, enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { holdemBetReadNoteRaise, holdemBetReadReset } from './HorseHoldemBetRead.js';
import {
  HOLDEM_RIVER_CR_MIN_PLAYERS,
  HOLDEM_RIVER_CR_TIE_FOLD,
  HOLDEM_RIVER_CR_TIE_RAISE,
  holdemRiverCrBeatsAny,
  holdemRiverCrCallPrice,
  holdemRiverCrChopBetGain,
  holdemRiverCrPeopleShares,
  holdemRiverCrShares,
  holdemRiverCrShowdown,
  holdemRiverCrVerdict,
  type HoldemRiverCrPeopleCell,
  type HoldemRiverCrShowdown,
} from './HorseHoldemRiverChopAndRaise.js';
import {
  RAISER,
  cards,
  riverSpot,
  type RiverSpot,
} from './HorseHoldemRiverChopAndRaise.test-support.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';

const OPTION = 'holdemRiverChopBetAndRaiseCallArePriced';
const WHEEL = 'Ac5d3s4d2s';
const decide = (s: RiverSpot, on: boolean, seed: number) => {
  const player = structuredClone(s.hero);
  const gs = structuredClone(s.gs);
  gs.players[0] = player as never;
  HorseMind.reset();
  seedFastRandom(seed);
  return withDecisionFireScope(() =>
    HorseLogic.decide(
      player,
      gs,
      'grinder' as never,
      {} as never,
      {
        mind: true,
        telemetry: true,
        holdemRiverBluffIsPricedOnPeople: true,
        holdemRiverFacingBetPriorIsPeopleMeasured: true,
        ...(on ? { [OPTION]: true } : {}),
      } as never
    )
  );
};
const SEEDS = [1, 7, 42, 101, 202, 303, 404, 505];
const MINE = /^holdem_river_(chop_bet|raised)_/;

afterEach(() => {
  drainFires();
  holdemBetReadReset();
  HorseMind.reset();
});

const one = (win: number, tie: number, loss: number): HoldemRiverCrShowdown => ({
  holdings: 990,
  count: [990, 0, 0, 0, 0, 0],
  win: [win, 0, 0, 0, 0, 0],
  tie: [tie, 0, 0, 0, 0, 0],
  loss: [loss, 0, 0, 0, 0, 0],
  wins: win * 990,
  ties: tie * 990,
  losses: loss * 990,
  playsBoard: false,
  straightOrBetter: false,
});

describe('LAW: the arithmetic of ties on the river', () => {
  it('G-b: a hand that plays the board beats no holding; the screen and the full pass agree', () => {
    const sd = holdemRiverCrShowdown(cards('2hAh'), cards(WHEEL)) as HoldemRiverCrShowdown;
    expect(sd.playsBoard).toBe(true);
    expect(sd.holdings).toBe(990);
    // a six makes the higher straight: 4 sixes x 41 other cards + 6 pairs of sixes
    expect(sd.losses).toBe(170);
    expect(sd.ties).toBe(820);
    expect(sd.wins).toBe(0);
    expect(sd.straightOrBetter).toBe(true);
    expect(holdemRiverCrBeatsAny(cards('2hAh'), cards(WHEEL))).toBe(false);
    // the six: beats every holding without a six
    const six = holdemRiverCrShowdown(cards('6h7h'), cards(WHEEL)) as HoldemRiverCrShowdown;
    expect(six.playsBoard).toBe(false);
    expect(six.wins).toBeGreaterThan(0);
    expect(holdemRiverCrBeatsAny(cards('6h7h'), cards(WHEEL))).toBe(true);
    // the screen agrees with the full pass on boards that play and boards that do not
    for (const [h, b] of [
      ['2c3c', 'AhKdQs9h7c'],
      ['KsKc', 'AhKdQs9h7c'],
      ['4d5d', 'Kh9h4c2h7s'],
      ['8s9s', '9d8c7s6h5h'],
      ['2h2d', '9d8c7s6h5h'],
    ] as const) {
      const full = holdemRiverCrShowdown(cards(h), cards(b)) as HoldemRiverCrShowdown;
      expect(holdemRiverCrBeatsAny(cards(h), cards(b))).toBe(full.wins > 0);
    }
  });

  it('G-b: the one-entry showdown cache never answers for other cards', () => {
    const a1 = holdemRiverCrShowdown(cards('2hAh'), cards(WHEEL)) as HoldemRiverCrShowdown;
    const b = holdemRiverCrShowdown(cards('6h7h'), cards(WHEEL)) as HoldemRiverCrShowdown;
    const a2 = holdemRiverCrShowdown(cards('2hAh'), cards(WHEEL)) as HoldemRiverCrShowdown;
    expect(b.wins).toBeGreaterThan(0);
    expect(a2.wins).toBe(0);
    expect(a2).toEqual(a1);
    // the same seven cards in another order: the same holdings, the same answer
    const c = holdemRiverCrShowdown(cards('Ah2h'), cards('2s4d3sAc5d')) as HoldemRiverCrShowdown;
    expect({ ...c }).toEqual({ ...a1 });
  });

  it('G-a: a tie returns half the pot, a win all of it, a loss costs the call (exact, with rake)', () => {
    const share = [1, 0, 0, 0, 0, 0];
    const prize = (200 + 100) * 0.95;
    const w = holdemRiverCrCallPrice(one(1, 0, 0), share, 40, 200, 100, 0.05);
    const t = holdemRiverCrCallPrice(one(0, 1, 0), share, 40, 200, 100, 0.05);
    const l = holdemRiverCrCallPrice(one(0, 0, 1), share, 40, 200, 100, 0.05);
    expect(w?.value).toBeCloseTo(prize - 100, 9);
    expect(t?.value).toBeCloseTo(prize / 2 - 100, 9);
    expect(l?.value).toBeCloseTo(-100, 9);
    const mix = holdemRiverCrCallPrice(one(0.2, 0.3, 0.5), share, 40, 200, 100, 0.05);
    expect(mix?.value).toBeCloseTo(0.2 * (prize - 100) + 0.3 * (prize / 2 - 100) - 0.5 * 100, 9);
    expect((mix?.win as number) + (mix?.tie as number) + (mix?.loss as number)).toBeCloseTo(1, 12);
  });

  it('G-a: the board-plays call is the tie share times the half pot less the loss share times the call', () => {
    const sd = holdemRiverCrShowdown(cards('2hAh'), cards(WHEEL)) as HoldemRiverCrShowdown;
    const share = [0.5, 0.2, 0.1, 0.05, 0.05, 0.1];
    const p = holdemRiverCrCallPrice(sd, share, 40, 204.2, 112.4, 0);
    expect(p?.win).toBe(0);
    expect(p?.tie).toBeCloseTo(0.2, 9);
    expect(p?.loss).toBeCloseTo(0.8, 9);
    expect(p?.value).toBeCloseTo(0.2 * ((204.2 + 112.4) / 2 - 112.4) - 0.8 * 112.4, 9);
  });

  it('G-a: a chop off the board (the same straight from one hole card) counts its ties as ties', () => {
    // board 6-7-8-9-2: a ten makes the ten-high straight; J-T beats it; any other ten ties it
    const sd = holdemRiverCrShowdown(cards('Th3c'), cards('6s7d8c9h2d')) as HoldemRiverCrShowdown;
    expect(sd.playsBoard).toBe(false);
    expect(sd.ties).toBeGreaterThan(0);
    expect(sd.wins).toBeGreaterThan(0);
    expect(sd.wins + sd.ties + sd.losses).toBe(990);
  });

  it('G-c: each reply of a tying holding is priced exactly in the bet (chops are chops)', () => {
    const P = 100;
    const B = 60;
    const r = 0.05;
    const pp = P * (1 - r);
    const allTie = { holdings: 990, ties: 990 };
    // every holding ties: fold -> the whole pot instead of half; call -> the split costs the rake on the bet;
    // raise -> the half and the bet are given up
    expect(holdemRiverCrChopBetGain(allTie, P, B, 0, 1, 0, r)).toBeCloseTo(pp / 2, 9);
    expect(holdemRiverCrChopBetGain(allTie, P, B, 0, 0, 0, r)).toBeCloseTo(-r * B, 9);
    expect(holdemRiverCrChopBetGain(allTie, P, B, 0, 0, 1, r)).toBeCloseTo(-(pp / 2 + B), 9);
    // no holding ties: a pure bluff, the better holdings fold by his measured fold
    const noTie = { holdings: 990, ties: 0 };
    expect(holdemRiverCrChopBetGain(noTie, P, B, 0.4, 0, 0, r)).toBeCloseTo(0.4 * pp - 0.6 * B, 9);
    // a mix: the measured fold reaches the better holdings only past every tying holding
    const mix = { holdings: 1000, ties: 800 };
    const g = holdemRiverCrChopBetGain(mix, P, B, 0.9, 0.25, 0.1, r);
    const fB = (0.9 - 0.8) / 0.2;
    expect(g).toBeCloseTo(
      0.8 * (0.25 * (pp / 2) - 0.65 * r * B - 0.1 * (pp / 2 + B)) + 0.2 * (fB * pp - (1 - fB) * B),
      9
    );
    // the engine's tie replies are the measured ones (a refused fold cell reads 0)
    expect(HOLDEM_RIVER_CR_TIE_FOLD).toBeGreaterThanOrEqual(0);
    expect(HOLDEM_RIVER_CR_TIE_FOLD + HOLDEM_RIVER_CR_TIE_RAISE).toBeLessThanOrEqual(1);
  });

  it('G-c: the f7bd67ae bet (pot into pot, the board a wheel) prices below the check', () => {
    const sd = holdemRiverCrShowdown(cards('2hAh'), cards(WHEEL)) as HoldemRiverCrShowdown;
    const g = holdemRiverCrChopBetGain(
      sd,
      30.6,
      30.6,
      0.58,
      HOLDEM_RIVER_CR_TIE_FOLD,
      HOLDEM_RIVER_CR_TIE_RAISE,
      0.05
    );
    expect(g).toBeLessThan(0);
  });
});

describe('LAW: a river raise is priced only on enough evidence', () => {
  const cell = (players: number, share: number[]): HoldemRiverCrPeopleCell => ({
    players,
    raises: players * 2,
    maxShare: 0.1,
    share,
  });
  const A = [0.5, 0.2, 0.1, 0.1, 0.05, 0.05];
  const B = [0.1, 0.1, 0.1, 0.2, 0.2, 0.3];

  it('G-d: a cell is read only from the minimum of distinct players; under it the parent; none: null', () => {
    expect(HOLDEM_RIVER_CR_MIN_PLAYERS).toBe(30);
    const cells = { 'xr|bg': cell(29, B), 'xr|all': cell(30, A), 'all|all': cell(40, B) };
    expect(holdemRiverCrPeopleShares('xr', 'bg', cells)?.cell).toBe('xr|all');
    expect(holdemRiverCrPeopleShares('xr', 'bg', { 'xr|bg': cell(29, B) })).toBeNull();
    expect(holdemRiverCrShares('xr', 10, 30, null, { 'all|all': cell(29, A) })).toBeNull();
    expect(holdemRiverCrShares('xr', 10, 30, null, { 'all|all': cell(30, A) })?.source).toBe(
      'people'
    );
    // a dominated cell is refused whatever its size
    expect(
      holdemRiverCrPeopleShares('r', 'sm', { 'all|all': { ...cell(50, A), maxShare: 0.31 } })
    ).toBeNull();
  });

  it('G-d: his own shown raises are read only past noise, even where people have no usable cell', () => {
    const cells = { 'all|all': cell(12, A) };
    // like people: not past noise, and people's cell is too small: nothing
    expect(holdemRiverCrShares('r', 10, 30, [2, 1, 0, 0, 0, 0], cells)).toBeNull();
    // mostly air: past noise against people's yardstick: own
    const s = holdemRiverCrShares('r', 10, 30, [0, 0, 0, 0, 2, 5], cells);
    expect(s?.source).toBe('own');
    expect(s?.share.reduce((x, y) => x + y, 0)).toBeCloseTo(1, 9);
  });

  it('G-e: a straight or better that beats a holding is never folded on people, a chop-only straight can be', () => {
    const bad = { win: 0, tie: 0, loss: 1, value: -50, error: 1 };
    expect(holdemRiverCrVerdict(bad, 'call', 'people', { straightOrBetter: true, wins: 10 })).toBe(
      'stands'
    );
    expect(holdemRiverCrVerdict(bad, 'call', 'people', { straightOrBetter: true, wins: 0 })).toBe(
      'fold'
    );
    expect(holdemRiverCrVerdict(bad, 'call', 'own', { straightOrBetter: true, wins: 10 })).toBe(
      'fold'
    );
    expect(holdemRiverCrVerdict(bad, 'call', 'people', { straightOrBetter: false, wins: 10 })).toBe(
      'fold'
    );
    // two-way past the error only
    const thin = { win: 0.3, tie: 0, loss: 0.7, value: 0.5, error: 1 };
    expect(holdemRiverCrVerdict(thin, 'fold', 'people', { straightOrBetter: false, wins: 1 })).toBe(
      'stands'
    );
    expect(
      holdemRiverCrVerdict({ ...thin, value: 2 }, 'fold', 'people', {
        straightOrBetter: false,
        wins: 1,
      })
    ).toBe('call');
  });
});

describe('LAW: wired into the decision', () => {
  enableBrainTelemetry();
  it('G-f: the f7bd67ae shape checks the chop-only bet and folds to the raise, on every seed', () => {
    const open = riverSpot({ hole: '2hAh', board: WHEEL, kind: 'open' });
    const raise = riverSpot({ hole: '2hAh', board: WHEEL, kind: 'raise', bet: 16, raiseTo: 400 });
    for (const seed of SEEDS) {
      const a = decide(open, true, seed);
      expect(['check']).toContain(a.value.action);
      const b = decide(raise, true, seed);
      expect(b.value.action).toBe('fold');
      const off = decide(raise, false, seed);
      if (off.value.action !== 'fold')
        expect(b.fired.has('holdem_river_raised_fold_on_people')).toBe(true);
    }
  });

  it("G-f: a straight that beats holdings keeps its call on people; a bluff-heavy raiser's record turns a fold into a call", () => {
    const strong = riverSpot({ hole: '6h7h', board: WHEEL, kind: 'raise', bet: 16, raiseTo: 400 });
    for (const seed of SEEDS.slice(0, 3)) {
      const on = decide(strong, true, seed);
      expect(on.value.action).not.toBe('fold');
    }
    const thin = riverSpot({
      hole: 'Kd3d',
      board: 'Kh9h4c2h7s',
      kind: 'raise',
      bet: 10,
      raiseTo: 30,
    });
    for (const region of [5, 5, 5, 5, 4]) holdemBetReadNoteRaise(RAISER, 1, region);
    for (const seed of SEEDS.slice(0, 3)) {
      const off = decide(thin, false, seed);
      const on = decide(thin, true, seed);
      if (off.value.action === 'fold') {
        expect(on.value.action === 'call' || on.value.action === 'all_in').toBe(true);
        expect(on.fired.has('holdem_river_raised_call_on_own')).toBe(true);
      }
    }
  });

  it('G-f: a re-raise, a three-way pot, a tournament and a river first bet are untouched; off, nothing fires', () => {
    const spots = [
      riverSpot({ hole: '2hAh', board: WHEEL, kind: 'raise', bet: 16, players: 3 }),
      riverSpot({ hole: '2hAh', board: WHEEL, kind: 'raise', bet: 16, tournament: true }),
      riverSpot({ hole: '2hAh', board: WHEEL, kind: 'bet', bet: 16 }),
      riverSpot({ hole: '2hAh', board: WHEEL, kind: 'open', players: 3 }),
      riverSpot({ hole: '6h7h', board: WHEEL, kind: 'raise', bet: 16, raiseTo: 60 }),
    ];
    for (const s of spots)
      for (const seed of SEEDS.slice(0, 4)) {
        const off = decide(s, false, seed);
        const on = decide(s, true, seed);
        const kind = (d: { action: string; amount?: number }) => ({
          action: d.action,
          amount: d.amount,
        });
        // a re-raise is today's decision (spots[4] holds a straight that beats holdings: it may re-raise)
        if (s !== spots[4] || off.value.action === 'raise')
          expect(kind(on.value)).toEqual(kind(off.value));
        expect([...off.fired].some((k) => MINE.test(k))).toBe(false);
      }
  });
});
