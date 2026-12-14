/**
 * LAW: A RIVER RAISE IS PRICED WITH TIES, AND A HAND THAT CAN ONLY CHOP IS NEVER A VALUE BET
 * (holdemRiverRaiseIsPricedWithTies, PLO lead-20 nlh-riverraise, 2026-12-13; default OFF).
 *
 * WHY. Hand f7bd67ae (2026-12-06 22:50 Chicago, NLH cash): the board was a five-high straight. The Horse bet the pot
 * with a hand whose best five cards were the board and then called a 144 bb all-in raise it could only tie or lose to
 * (-159 bb). Root cause: docs/horse-root-causes.d/holdem-river-raise-was-called-by-a-hand-that-could-only-tie.md.
 *
 * WHAT IT GUARDS (each guard was seen to fail with its fix removed, see the authority doc):
 *  G-a  a tie returns half the pot: the call's value counts win, tie and loss shares separately, exactly.
 *  G-b  a hand that plays the board beats nothing: win share 0, never the effective nuts, always chop-only.
 *  G-c  the shares of a region no holding stands in move to a populated region; none is priced as lost or dropped.
 *  G-d  the source order: his own shown raises only past noise, else people's cell (a refused cell falls to its
 *       parent), else the equilibrium anchor.
 *  G-e  two-way past the error; a re-raise only with the effective nuts.
 *  G-f  wired: the f7bd67ae shape answers check, then fold; a bluff-heavy raiser's shown raises turn the fold into
 *       a call; three-way pots, tournaments and a river first bet are untouched.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { drainFires, enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { seedFastRandom, variantInfo } from './HorseEval.js';
import { holdemBetReadNoteRaise, holdemBetReadReset } from './HorseHoldemBetRead.js';
import {
  HOLDEM_RIVER_RAISE_MAX_PLAYER_SHARE,
  HOLDEM_RIVER_RAISE_MIN_PLAYERS,
  holdemRiverChopBetGain,
  holdemRiverChopOnly,
  holdemRiverEffectiveNuts,
  holdemRiverRaiseCallPrice,
  holdemRiverRaisePeopleShares,
  holdemRiverRaiseShares,
  holdemRiverRaiseSharesOnBoard,
  holdemRiverRaiseVerdict,
  holdemRiverShowdown,
  type HoldemRiverRaisePeopleCell,
  type HoldemRiverShowdown,
} from './HorseHoldemRiverRaiseWithTies.js';
import {
  RAISER,
  cards,
  riverSpot,
  type RiverSpot,
} from './HorseHoldemRiverRaiseWithTies.test-support.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import tables from './HorseHoldemRiverRaisePeopleTables.json' with { type: 'json' };

const OPTION = 'holdemRiverRaiseIsPricedWithTies';
const WHEEL = 'Ac5d3s4d2s';
const sum = (v: readonly number[]) => v.reduce((x, y) => x + y, 0);
const decide = (s: RiverSpot, on: boolean, seed: number, extra: Record<string, unknown> = {}) => {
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
        ...extra,
        ...(on ? { [OPTION]: true } : {}),
      } as never
    )
  );
};
const SEEDS = [1, 7, 42, 101, 202, 303, 404, 505];

afterEach(() => {
  drainFires();
  holdemBetReadReset();
  HorseMind.reset();
});

describe('LAW: the arithmetic of a river raise with ties', () => {
  it('G-b: a hand that plays the board beats no holding, ties all without the higher straight card, loses to the rest', () => {
    const sd = holdemRiverShowdown(cards('2hAh'), cards(WHEEL)) as HoldemRiverShowdown;
    expect(sd.playsBoard).toBe(true);
    expect(sd.holdings).toBe(990);
    // a six makes the higher straight: 4 sixes x 41 other cards + 6 pairs of sixes
    expect(sd.losses).toBe(170);
    expect(sd.ties).toBe(820);
    expect(sd.wins).toBe(0);
    expect(holdemRiverChopOnly(sd)).toBe(true);
    expect(holdemRiverEffectiveNuts(sd)).toBe(false);
    // the six itself: the nuts with a seven, never chop-only
    const six = holdemRiverShowdown(cards('6h7h'), cards(WHEEL)) as HoldemRiverShowdown;
    expect(six.playsBoard).toBe(false);
    expect(holdemRiverEffectiveNuts(six)).toBe(true);
    expect(holdemRiverChopOnly(six)).toBe(false);
  });

  it('G-a: a tie returns half the pot, a win all of it, a loss costs the call (exact, with rake)', () => {
    const one = (win: number, tie: number, loss: number): HoldemRiverShowdown => ({
      holdings: 990,
      count: [990, 0, 0, 0, 0, 0],
      win: [win, 0, 0, 0, 0, 0],
      tie: [tie, 0, 0, 0, 0, 0],
      loss: [loss, 0, 0, 0, 0, 0],
      wins: win * 990,
      ties: tie * 990,
      losses: loss * 990,
      playsBoard: false,
    });
    const share = [1, 0, 0, 0, 0, 0];
    const prize = (200 + 100) * 0.95;
    const w = holdemRiverRaiseCallPrice(one(1, 0, 0), share, 20, 200, 100, 0.05);
    const t = holdemRiverRaiseCallPrice(one(0, 1, 0), share, 20, 200, 100, 0.05);
    const l = holdemRiverRaiseCallPrice(one(0, 0, 1), share, 20, 200, 100, 0.05);
    expect(w?.value).toBeCloseTo(prize - 100, 9);
    expect(t?.value).toBeCloseTo(prize / 2 - 100, 9);
    expect(l?.value).toBeCloseTo(-100, 9);
    // the tie is worth less than half a win plus half a loss would suggest only by the rake, and far less than a win
    expect((t?.value as number) < (w?.value as number) / 2).toBe(true);
    const mix = holdemRiverRaiseCallPrice(one(0.2, 0.3, 0.5), share, 20, 200, 100, 0.05);
    expect(mix?.value).toBeCloseTo(0.2 * (prize - 100) + 0.3 * (prize / 2 - 100) - 0.5 * 100, 9);
    expect((mix?.win as number) + (mix?.tie as number) + (mix?.loss as number)).toBeCloseTo(1, 12);
  });

  it('G-a: the board-plays call is the tie share times the half pot less the loss share times the call', () => {
    const sd = holdemRiverShowdown(cards('2hAh'), cards(WHEEL)) as HoldemRiverShowdown;
    const share = [0.5, 0.2, 0.1, 0.05, 0.05, 0.1];
    const p = holdemRiverRaiseCallPrice(sd, share, 19, 204.2, 112.4, 0);
    // the not-top share (0.2) lands on the holdings that tie; the top fifth holds the six
    expect(p?.win).toBe(0);
    expect(p?.tie).toBeCloseTo(0.2, 9);
    expect(p?.loss).toBeCloseTo(0.8, 9);
    expect(p?.value).toBeCloseTo(0.2 * ((204.2 + 112.4) / 2 - 112.4) - 0.8 * 112.4, 9);
    expect((p?.value as number) + (p?.error as number)).toBeLessThan(0);
  });

  it('G-a: a chop off the board (the same straight from one hole card) counts its ties as ties', () => {
    // board 6-7-8-9 with a deuce: a ten makes the ten-high straight; J-T beats it; a ten ties
    const sd = holdemRiverShowdown(cards('Th3d'), cards('6c7d8h9s2c')) as HoldemRiverShowdown;
    expect(sd.playsBoard).toBe(false);
    expect(sd.ties).toBeGreaterThan(0);
    expect(sd.wins).toBeGreaterThan(0);
    expect(sd.losses).toBeGreaterThan(0);
    expect(holdemRiverChopOnly(sd)).toBe(false);
    // the region the tens stand in: priced alone, the Horse's ties there return half the pot each
    const r = sd.tie.findIndex((t) => t > 0);
    expect(r).toBeGreaterThanOrEqual(0);
    const share = [0, 0, 0, 0, 0, 0];
    share[r] = 1;
    const p = holdemRiverRaiseCallPrice(sd, share, 20, 300, 200, 0);
    expect(p?.tie).toBeCloseTo(sd.tie[r] as number, 12);
    expect(p?.value).toBeCloseTo(
      (sd.win[r] as number) * (500 - 200) +
        (sd.tie[r] as number) * (500 / 2 - 200) -
        (sd.loss[r] as number) * 200,
      9
    );
    // a tie priced as a win would be worth more: the half pot is what separates them
    expect(p?.value as number).toBeLessThan(
      ((sd.win[r] as number) + (sd.tie[r] as number)) * (500 - 200) - (sd.loss[r] as number) * 200
    );
  });

  it('G-c: shares of empty regions move to a populated region and their sum is kept', () => {
    const sd = holdemRiverShowdown(cards('2hAh'), cards(WHEEL)) as HoldemRiverShowdown;
    // on this board nobody stands in the middle: every holding without a six ties at the bottom
    expect(sd.count[3]).toBe(0);
    expect(sd.count[4]).toBe(0);
    expect(sd.count[5]).toBe(820);
    const share = [0.4, 0.2, 0.1, 0.1, 0.1, 0.1];
    const on = holdemRiverRaiseSharesOnBoard(share, sd.count);
    expect(sum(on)).toBeCloseTo(1, 12);
    expect(on[5]).toBeCloseTo(0.3, 12);
    for (let r = 0; r < 6; r++) if (sd.count[r] === 0) expect(on[r]).toBe(0);
    // a top region that is empty gives its share to the top group, not to the bottom
    expect(sum(on.slice(0, 3))).toBeCloseTo(0.7, 12);
  });

  it('G-d: the source order is his own raises past noise, then people (a refused cell falls to its parent), then equilibrium', () => {
    const cell = (
      players: number,
      maxShare: number,
      share: number[] | null
    ): HoldemRiverRaisePeopleCell => ({
      players,
      raises: players * 2,
      maxShare,
      share,
    });
    const honest = [0.5, 0.2, 0.1, 0.1, 0.05, 0.05];
    const cells = {
      'xr|bg': cell(2, 0.67, null),
      'xr|all': cell(8, 0.34, honest),
      'all|all': cell(19, 0.24, honest),
    };
    // xr|bg has too few players, xr|all is dominated: all|all is read
    expect(holdemRiverRaisePeopleShares('xr', 'bg', cells)?.cell).toBe('all|all');
    expect(holdemRiverRaisePeopleShares('xr', 'bg', { 'xr|bg': cell(4, 0.3, honest) })?.cell).toBe(
      'xr|bg'
    );
    expect(holdemRiverRaisePeopleShares('xr', 'bg', { 'xr|bg': cell(3, 0.2, honest) })).toBeNull();
    expect(HOLDEM_RIVER_RAISE_MIN_PLAYERS).toBe(4);
    expect(HOLDEM_RIVER_RAISE_MAX_PLAYER_SHARE).toBe(0.3);
    expect(holdemRiverRaiseShares('xr', 100, 200, null, cells).source).toBe('people');
    expect(holdemRiverRaiseShares('xr', 100, 200, null, {}).source).toBe('equilibrium');
    // the equilibrium anchor bluffs the share that leaves the call indifferent: s / (1 + 2 s), s = 100 / (200 - 100)
    expect(holdemRiverRaiseShares('xr', 100, 200, null, {}).share[5]).toBeCloseTo(1 / 3, 9);
    // two shown raises are never his own source; three honest ones do not differ from people's; three bluffs do
    expect(holdemRiverRaiseShares('xr', 100, 200, [0, 0, 0, 0, 0, 2], cells).source).toBe('people');
    expect(holdemRiverRaiseShares('xr', 100, 200, [3, 0, 0, 0, 0, 0], cells).source).toBe('people');
    const bluffer = holdemRiverRaiseShares('xr', 100, 200, [0, 0, 0, 0, 1, 3], cells);
    expect(bluffer.source).toBe('own');
    expect(sum(bluffer.share)).toBeCloseTo(1, 12);
    expect(bluffer.share[5] as number).toBeGreaterThan(0.3);
  });

  it('G-e: two-way past the error, and a re-raise only with the effective nuts', () => {
    const price = (value: number, error: number) => ({ win: 0, tie: 0, loss: 0, value, error });
    expect(holdemRiverRaiseVerdict(price(5, 2), 'fold', false)).toBe('call');
    expect(holdemRiverRaiseVerdict(price(1, 2), 'fold', false)).toBe('stands');
    expect(holdemRiverRaiseVerdict(price(-5, 2), 'call', false)).toBe('fold');
    expect(holdemRiverRaiseVerdict(price(-1, 2), 'call', false)).toBe('stands');
    expect(holdemRiverRaiseVerdict(price(5, 2), 'call', false)).toBe('stands');
    expect(holdemRiverRaiseVerdict(price(5, 2), 'raise', true)).toBe('stands');
    expect(holdemRiverRaiseVerdict(price(5, 2), 'raise', false)).toBe('call');
    expect(holdemRiverRaiseVerdict(price(-5, 2), 'raise', false)).toBe('fold');
  });

  it('a chop-only bet gains nothing from the holdings that tie: only a fold past them pays', () => {
    const sd = holdemRiverShowdown(cards('2hAh'), cards(WHEEL)) as HoldemRiverShowdown;
    const tying = 820 / 990;
    // people's measured fold to a pot bet (0.58) is below the tying share: the bet only loses to the six
    expect(holdemRiverChopBetGain(sd, 30.6, 30.6, 0.58, 0.09, 0)).toBeCloseTo(
      -(1 - tying) * 30.6,
      9
    );
    expect(holdemRiverChopBetGain(sd, 30.6, 30.6, 0, 0.09, 0)).toBeCloseTo(-(1 - tying) * 30.6, 9);
    // a fold that reaches the six would pay: 0.95 folds, 0.05 continue
    expect(holdemRiverChopBetGain(sd, 30.6, 30.6, 0.95, 0.09, 0)).toBeCloseTo(
      (0.95 - tying) * 30.6 - 0.05 * 30.6,
      9
    );
    // raises past the hands that beat it are tying hands raising: the chop is given up too
    expect(holdemRiverChopBetGain(sd, 30.6, 30.6, 0.58, 0.5, 0)).toBeLessThan(
      holdemRiverChopBetGain(sd, 30.6, 30.6, 0.58, 0.09, 0)
    );
  });

  it('the committed people table is the fit: each cell counted by player, refused cells carry no shares', () => {
    const t = tables as unknown as {
      minPlayers: number;
      maxPlayerShare: number;
      cells: Record<string, HoldemRiverRaisePeopleCell>;
    };
    expect(Object.keys(t.cells)).toContain('all|all');
    for (const [key, c] of Object.entries(t.cells)) {
      const ok = c.players >= t.minPlayers && c.maxShare <= t.maxPlayerShare + 1e-12;
      expect([key, c.share !== null]).toEqual([key, ok]);
      if (c.share) expect(sum(c.share)).toBeCloseTo(1, 4);
    }
  });
});

describe('LAW: wired, the f7bd67ae shape and the scope', () => {
  enableBrainTelemetry();
  // the shape of the hand: the Horse bet the pot (32) and was raised all in; to call 118 into 214 (0.355)
  const facing = riverSpot({
    hole: '2hAh',
    board: WHEEL,
    kind: 'raise',
    pot: 32,
    bet: 32,
    raiseTo: 400,
    depth: 79,
  });
  const open = riverSpot({ hole: '2hAh', board: WHEEL, kind: 'open', pot: 32, depth: 79 });
  const VI = variantInfo('nlh');
  type D = { action: string; amount?: number; thinkTime?: number };
  const step = (s: RiverSpot, d: D, on = true) => {
    const hero = structuredClone(s.hero);
    const gs = structuredClone(s.gs);
    gs.players[0] = hero as never;
    return withDecisionFireScope(
      () =>
        (
          HorseLogic as unknown as {
            holdemRiverRaiseWithTies: (d: D, p: unknown, g: unknown, v: unknown, o: unknown) => D;
          }
        ).holdemRiverRaiseWithTies(d, hero, gs, VI, {
          mind: true,
          telemetry: true,
          ...(on ? { [OPTION]: true } : {}),
        }) as D
    );
  };

  it('G-f: the call of the all-in raise by a hand that plays the board becomes a fold, priced on people', () => {
    const call: D = { action: 'call', amount: 118, thinkTime: 0 };
    const r = step(facing, call);
    expect(r.value.action).toBe('fold');
    expect(r.fired.has('holdem_river_raise_ties_fold_on_people')).toBe(true);
    expect(r.fired.has('holdem_river_raise_ties_source_people_seen')).toBe(true);
    // a fold stays a fold; off, the call is the same object back
    const fold: D = { action: 'fold', thinkTime: 0 };
    expect(step(facing, fold).value).toBe(fold);
    expect(step(facing, call, false).value).toBe(call);
  });

  it('G-f: the whole decision with the option on folds to that raise and checks that river, on every seed', () => {
    for (const s of SEEDS) {
      expect([s, decide(facing, true, s).value.action]).toEqual([s, 'fold']);
      expect([s, decide(open, true, s).value.action]).toEqual([s, 'check']);
    }
  });

  it('G-f: a bet by a hand that plays the board becomes a check; a hand that beats something keeps its bet', () => {
    const bet: D = { action: 'bet', amount: 32, thinkTime: 0 };
    const r = step(open, bet);
    expect(r.value.action).toBe('check');
    expect(r.fired.has('holdem_river_bet_ties_check')).toBe(true);
    const made = riverSpot({ hole: '6h7h', board: WHEEL, kind: 'open', pot: 32, depth: 79 });
    expect(step(made, bet).value).toBe(bet);
    const air = riverSpot({ hole: '7h8h', board: 'AcKd9s4d2s', kind: 'open', pot: 32, depth: 79 });
    expect(step(air, bet).value).toBe(bet);
  });

  it('G-e: a re-raise stands with the effective nuts and becomes the fold without them', () => {
    const jam: D = { action: 'all_in', thinkTime: 0 };
    const part = riverSpot({
      hole: '6h7h',
      board: WHEEL,
      kind: 'raise',
      pot: 32,
      bet: 32,
      raiseTo: 96,
      depth: 200,
    });
    expect(step(part, jam).value).toBe(jam);
    const chop = riverSpot({
      hole: '2hAh',
      board: WHEEL,
      kind: 'raise',
      pot: 32,
      bet: 32,
      raiseTo: 96,
      depth: 200,
    });
    expect(step(chop, jam).value.action).toBe('fold');
  });

  it('G-d, two-way: a raiser shown bluffing the river is called where people are folded to', () => {
    // second pair facing a pot-size check-raise: people's raises come four in five from the top fifth
    const spot = riverSpot({
      hole: 'KdQs',
      board: 'AhKc7c4s2h',
      kind: 'raise',
      pot: 32,
      bet: 16,
      raiseTo: 80,
      depth: 200,
    });
    const call: D = { action: 'call', amount: 64, thinkTime: 0 };
    const fold: D = { action: 'fold', thinkTime: 0 };
    const onPeople = step(spot, call);
    expect(onPeople.value.action).toBe('fold');
    expect(onPeople.fired.has('holdem_river_raise_ties_fold_on_people')).toBe(true);
    expect(step(spot, fold).value).toBe(fold);
    // his own four shown river raises: three from the bottom, one lower middle
    for (const region of [5, 5, 5, 4]) holdemBetReadNoteRaise(RAISER, 1, region);
    const onOwn = step(spot, fold);
    expect(onOwn.value.action).toBe('call');
    expect(onOwn.fired.has('holdem_river_raise_ties_call_on_own')).toBe(true);
    expect(step(spot, call).value).toBe(call);
  });

  it('three-way pots, tournaments and a river first bet are untouched', () => {
    const call: D = { action: 'call', amount: 10, thinkTime: 0 };
    const bet: D = { action: 'bet', amount: 32, thinkTime: 0 };
    const out: Array<[RiverSpot, D]> = [
      [
        riverSpot({ hole: '2hAh', board: WHEEL, kind: 'raise', bet: 24, raiseTo: 400, players: 3 }),
        call,
      ],
      [riverSpot({ hole: '2hAh', board: WHEEL, kind: 'open', players: 3 }), bet],
      [
        riverSpot({
          hole: '2hAh',
          board: WHEEL,
          kind: 'raise',
          bet: 16,
          raiseTo: 400,
          tournament: true,
        }),
        call,
      ],
      [riverSpot({ hole: '2hAh', board: WHEEL, kind: 'open', tournament: true }), bet],
      [riverSpot({ hole: '2hAh', board: WHEEL, kind: 'bet', bet: 16 }), call],
    ];
    for (const [spot, d] of out) {
      const r = step(spot, d);
      expect(r.value).toBe(d);
      expect([...r.fired].filter((k) => /holdem_river_(raise|bet)_ties/.test(k))).toEqual([]);
    }
    // and through the whole decision: the same action and size as off
    for (const [spot] of out)
      for (const s of SEEDS.slice(0, 3)) {
        const off = decide(spot, false, s).value;
        const on = decide(spot, true, s).value;
        expect([on.action, on.amount ?? null]).toEqual([off.action, off.amount ?? null]);
      }
  });

  it('off, the option is never read: no receipt of it fires', () => {
    for (const s of SEEDS.slice(0, 3)) {
      const r = decide(facing, false, s);
      expect([...r.fired].filter((k) => /holdem_river_(raise|bet)_ties/.test(k))).toEqual([]);
    }
  });
});
