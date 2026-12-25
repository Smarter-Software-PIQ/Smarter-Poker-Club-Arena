/**
 * LAW: IN A NO LIMIT HOLD'EM CASH GAME THE PREMIUM RULE'S POSTFLOP WAGER STANDS ONLY WHERE IT IS PRICED ABOVE THE CHECK
 * (holdemPremiumPostflopBetIsPriced, default OFF; HorseLogic.holdemPremiumPostflopBetPrice, wired in
 * holdemPremiumAggression; the commit door reads holdemPremiumPostflopCheckWasPriced).
 *
 * Why (lane lead-25 worker nlh28, 2026-12-24; root cause docs/horse-root-causes.d/
 * the-premium-rule-bet-a-priced-check-with-no-price.md): the rule "QQ+ and AK are never played passively" turns the
 * decision's check into a bet or an all-in with no price. Over 1,096 recorded conversions (Dec 14-23) the bet as played
 * was worth no more than checking the hand down (-1.0 +/- 2.6 bb), and the all-in conversions 27.1 +/- 6.1 bb less
 * (n 76); the flop bets with a set earned (+23.9 +/- 7.7). The owner's standing rule is no blanket rules: the wager is
 * priced against the check on the same decision.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  HorseLogic,
  holdemPremiumAggression,
  holdemPremiumPostflopCheckWasPriced,
  type HorseDecideOpts,
  type HorseGameStateV2,
} from './HorseLogic.js';
import { HorseMind, readScopeOf } from './HorseMind.js';
import { freshExploitCounters } from './HorseOpponentExploit.js';
import { fastRandom, seedFastRandom } from './HorseEval.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { OPTION_COST_LAWS } from './HorseOptionCostProof.js';
import {
  HAND_OPTION_RECEIPT_OPTIONS,
  HAND_OPTION_RULE_RECEIPTS,
} from './HorseHandOptionReceipts.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import type { Card, HorseDecision, SeatPlayer } from '../types.js';

const OPT = 'holdemPremiumPostflopBetIsPriced';
const ON = { [OPT]: true } as HorseDecideOpts;
const PRICED_CHECK = 'holdem_premium_postflop_bet_priced_check';
const UNPRICED_CHECK = 'holdem_premium_postflop_bet_unpriced_check';
const KEPT = 'holdem_premium_postflop_bet_priced_kept_seen';

const suits: Record<string, Card['suit']> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (s: string): Card[] =>
  s ? s.split(' ').map((c) => ({ rank: c[0] as Card['rank'], suit: suits[c[1]] })) : [];

function seat(n: number, stack: number, over: Partial<SeatPlayer> & { hole?: string } = {}) {
  return {
    seat: n,
    user_id: `p${n}`,
    username: `p${n}`,
    stack,
    bet: 0,
    totalInvested: 0,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    cards: cards(over.hole ?? ''),
    ...over,
  } as SeatPlayer;
}

interface Spot {
  hole: string;
  board: string;
  /** the pot in big blinds (the big blind is 1 chip) */
  pot: number;
  heroStack: number;
  villainStack?: number;
  /** seats still in besides the hero (5 always; 7 and 9 when listed) */
  others?: number[];
  /** the hero's seat: 3 acts before seat 5, 6 (the button) after everyone */
  heroSeat?: 3 | 6;
  mode?: 'cash' | 'tournament';
  /** how the flop went, for the opponent's line */
  line?: 'hero_raised_pre' | 'villain_raised_pre';
}
const PRE = (line: Spot['line'], hero: number) =>
  line === 'villain_raised_pre'
    ? [
        { stage: 'preflop', seat: 7, userId: 'p7', action: 'sb', amount: 0.5 },
        { stage: 'preflop', seat: 9, userId: 'p9', action: 'bb', amount: 1 },
        { stage: 'preflop', seat: 5, userId: 'p5', action: 'raise', amount: 3, isFullRaise: true },
        { stage: 'preflop', seat: hero, userId: `p${hero}`, action: 'call', amount: 3 },
      ]
    : [
        { stage: 'preflop', seat: 7, userId: 'p7', action: 'sb', amount: 0.5 },
        { stage: 'preflop', seat: 9, userId: 'p9', action: 'bb', amount: 1 },
        {
          stage: 'preflop',
          seat: hero,
          userId: `p${hero}`,
          action: 'raise',
          amount: 3,
          isFullRaise: true,
        },
        { stage: 'preflop', seat: 5, userId: 'p5', action: 'call', amount: 3 },
      ];
function spot(s: Spot): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const heroSeat = s.heroSeat ?? 3;
  const others = s.others ?? [5];
  const board = cards(s.board);
  const stage = board.length === 3 ? 'flop' : board.length === 4 ? 'turn' : 'river';
  const hero = seat(heroSeat, s.heroStack, { hole: s.hole, totalInvested: 3 });
  const all = [1, 2, 3, 4, 5, 6, 7, 9];
  const players = all.map((n) =>
    n === heroSeat
      ? hero
      : seat(n, s.villainStack ?? 200, {
          is_folded: !others.includes(n),
          totalInvested: others.includes(n) ? 3 : 0,
        })
  );
  const history: unknown[] = [...PRE(s.line, heroSeat)];
  // every other seat still in called the raise before the flop
  for (const n of others.filter((n) => n !== 5))
    history.push({ stage: 'preflop', seat: n, userId: `p${n}`, action: 'call', amount: 3 });
  // postflop order: the seat after the button first, the button last
  const pos = (n: number) => ((n - 6 + 100) % 100 === 0 ? 100 : (n - 6 + 100) % 100);
  const inOrder = [...others, heroSeat].sort((a, b) => pos(a) - pos(b));
  for (const st of ['flop', 'turn'] as const) {
    if (st === stage) break;
    for (const n of inOrder)
      history.push({ stage: st, seat: n, userId: `p${n}`, action: 'check', amount: 0 });
  }
  // the opponents who act before the hero have checked this street
  for (const n of inOrder.filter((n) => pos(n) < pos(heroSeat)))
    history.push({ stage, seat: n, userId: `p${n}`, action: 'check', amount: 0 });
  const gs = {
    players,
    communityCards: board,
    pot: s.pot,
    currentBet: 0,
    minRaise: 1,
    stage,
    gameVariant: 'nlh',
    gameMode: s.mode ?? 'cash',
    bigBlind: 1,
    dealerSeat: 6,
    toCall: 0,
    legalActions: ['check', 'bet', 'all_in'],
    minRaiseTo: 1,
    maxRaiseTo: s.heroStack,
    bettingStructure: 'no_limit',
    chipUnit: 0.01,
    actionHistory: history,
  } as unknown as HorseGameStateV2;
  return { hero, gs };
}
const CHECK = { action: 'check', thinkTime: 0 } as HorseDecision;
/** The opponents' own public record of answers to a bet: `folds` of `opps` (null: no record, the equilibrium anchor). */
type Record2 = { folds: number; opps: number } | null;
function install(record: Record2): void {
  HorseMind.reset();
  if (!record) return;
  const rows = (HorseMind as unknown as { exploitCounters: Map<string, unknown> }).exploitCounters;
  for (const dealt of [2, 4, 8])
    for (const n of [5, 7, 9])
      rows.set(`${readScopeOf('nlh', dealt)}|p${n}`, {
        ...freshExploitCounters(),
        foldToBet: record.folds,
        foldToBetOpp: record.opps,
        riverCall: record.opps - record.folds,
        riverCallOpp: record.opps,
      });
}
const rule = (s: Spot, opts: HorseDecideOpts = {}, record: Record2 = null) => {
  const { hero, gs } = spot(s);
  install(record);
  drainFires();
  const d = holdemPremiumAggression({ ...CHECK }, hero, gs, { telemetry: true, ...opts });
  return { d, fires: drainFires().map((f) => f.feature), hero, gs };
};
const price = (
  d: HorseDecision,
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  record: Record2 = null
) => {
  install(record);
  return HorseLogic.holdemPremiumPostflopBetPrice(d, hero, gs, {});
};
const RECORDS: Record2[] = [null, { folds: 180, opps: 200 }, { folds: 30, opps: 200 }];
const HOLES = ['As Ah', 'Ks Kh', 'Qs Qh', 'As Kd', 'Ad Kh'];
const BOARDS = [
  '9h 5s 3s',
  'Kc 7d 2h',
  'Ac Td 4h',
  'Qd 8c 3h',
  'Jh Ts 9s',
  '9h 5s 3s 2d',
  'Kc 7d 2h 7s',
  'Ac Td 4h Jc',
  'Jh Ts 9s 8d',
  '9h 5s 3s 2d 2c',
  'Kc 7d 2h 7s Jd',
  'Ac Td 4h Jc 6s',
  'Qd 8c 3h 8h 8s',
];
const GRID: Spot[] = [];
for (const hole of HOLES)
  for (const board of BOARDS)
    for (const [pot, heroStack] of [
      [7, 197],
      [40, 180],
      [140, 150],
      [145, 60],
    ])
      for (const heroSeat of [3, 6] as const)
        for (const line of ['hero_raised_pre', 'villain_raised_pre'] as const)
          GRID.push({ hole, board, pot, heroStack, heroSeat, line });

enableBrainTelemetry();
afterEach(() => HorseMind.reset());

describe('registration', () => {
  it('ships dark, with its receipts and its cost law', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(OPT);
    for (const r of [PRICED_CHECK, UNPRICED_CHECK])
      expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[r]).toBe(OPT);
    expect(OPTION_COST_LAWS[OPT]).toBe('engine/aHoldemPremiumPostflopBetIsPriced.law.test.ts');
  });
});

describe('the premium rule after a check, cash, two players live', () => {
  it('the wager stands exactly where its price is above the price of the check; otherwise the check stands; both happen', () => {
    let kept = 0;
    let removed = 0;
    let acted = 0;
    let allIn = 0;
    for (const record of RECORDS)
      for (const s of GRID) {
        const off = rule(s, {}, record);
        const on = rule(s, ON, record);
        const tag = JSON.stringify([s, record]);
        if (off.d.action === 'check') {
          // the rule does not act: the option adds nothing
          expect(on.d, tag).toEqual(off.d);
          expect(
            on.fires.filter((f) => f.startsWith('holdem_premium_postflop_bet_')),
            tag
          ).toEqual([]);
          continue;
        }
        acted++;
        const p = price(off.d, on.hero, on.gs, record);
        const wholeStack =
          off.d.action === 'all_in' || Number(off.d.amount) >= on.hero.stack + on.hero.bet - 0.005;
        if (wholeStack) {
          // the rule's all-in conversion has no price (the opening price is not a price of who calls a whole stack)
          allIn++;
          expect(p, tag).toBeNull();
          expect(on.d.action, tag).toBe('check');
          expect(on.fires, tag).toContain(UNPRICED_CHECK);
          expect(on.fires, tag).not.toContain('holdem_premium_postflop_bet');
          continue;
        }
        expect(p, tag).not.toBeNull();
        expect(p!.players).toBe(2);
        if (p!.bet > p!.check + 1e-9) {
          kept++;
          expect([on.d.action, on.d.amount], tag).toEqual([off.d.action, off.d.amount]);
          expect(on.fires, tag).toContain(KEPT);
          expect(on.fires, tag).not.toContain(PRICED_CHECK);
        } else {
          removed++;
          expect(on.d.action, tag).toBe('check');
          expect(on.fires, tag).toContain(PRICED_CHECK);
          expect(on.fires, tag).not.toContain('holdem_premium_postflop_bet');
        }
      }
    expect(acted).toBeGreaterThan(100);
    // on the code before the option every one of these is the rule's wager: `removed` is 0 there
    expect(kept).toBeGreaterThan(0);
    expect(removed).toBeGreaterThan(0);
    expect(allIn).toBeGreaterThan(0);
  }, 600_000);

  it("the opponent's own record moves the price: against one who folds all but his best hands fewer wagers stand than against one who calls", () => {
    const stands = (record: Record2) =>
      GRID.filter((_, i) => i % 3 === 0).filter((s) => {
        const off = rule(s, {}, record);
        return off.d.action !== 'check' && rule(s, ON, record).d.action !== 'check';
      }).length;
    expect(stands({ folds: 180, opps: 200 })).toBeLessThan(stands({ folds: 30, opps: 200 }));
  }, 600_000);

  it('the price is the price of the size the rule makes: another size changes the bet, never the check; an all-in has no price', () => {
    for (const hole of HOLES.slice(0, 3)) {
      const base: Spot = { hole, board: '9h 5s 3s 2d', pot: 40, heroStack: 180 };
      const { hero, gs } = spot(base);
      const at = (d: HorseDecision) => {
        HorseMind.reset();
        return HorseLogic.holdemPremiumPostflopBetPrice(d, hero, gs, { mind: false });
      };
      const a = at({ action: 'bet', amount: 20, thinkTime: 0 } as HorseDecision)!;
      const b = at({ action: 'bet', amount: 40, thinkTime: 0 } as HorseDecision)!;
      expect(a.check).toBeCloseTo(b.check, 9);
      expect(a.bet).not.toBeCloseTo(b.bet, 6);
      // the check is worth the realised share of the pot: between nothing and the whole pot
      expect(a.check).toBeGreaterThan(0);
      expect(a.check).toBeLessThanOrEqual(40);
      expect(at({ action: 'all_in', thinkTime: 0 } as HorseDecision)).toBeNull();
      expect(at({ action: 'bet', amount: 180, thinkTime: 0 } as HorseDecision)).toBeNull();
    }
  });

  it('priced, never rolled: the same answer on every seed, and nothing is drawn from the shared random stream', () => {
    for (const s of GRID.filter((_, i) => i % 7 === 0)) {
      const seen = new Set<string>();
      for (const seed of [1, 7, 42]) {
        seedFastRandom(seed);
        const on = rule(s, ON);
        const next = fastRandom();
        seedFastRandom(seed);
        const off = rule(s);
        expect(fastRandom(), JSON.stringify(s)).toBe(next);
        seen.add(`${on.d.action}:${on.d.amount ?? ''}:${off.d.action}`);
      }
      expect(seen.size).toBe(1);
    }
  }, 300_000);

  it('no name, id or label changes the answer', () => {
    for (const s of GRID.filter((_, i) => i % 11 === 0)) {
      const a = rule(s, ON);
      const { hero, gs } = spot(s);
      for (const p of gs.players) {
        p.user_id = `x-${p.seat}`;
        p.username = `renamed ${p.seat}`;
        (p as unknown as Record<string, unknown>).is_horse = p.seat % 2 === 0;
      }
      hero.user_id = 'x-hero';
      const b = holdemPremiumAggression({ ...CHECK }, hero, gs, { ...ON });
      expect([b.action, b.amount ?? null]).toEqual([a.d.action, a.d.amount ?? null]);
    }
  });
});

describe('where there is no price the check stands; everything else passes through', () => {
  it('three or more players on the flop: no price exists, the check stands, named unpriced', () => {
    let n = 0;
    for (const hole of HOLES) {
      const s: Spot = { hole, board: '9h 5s 3s', pot: 12, heroStack: 197, others: [5, 7] };
      const off = rule(s);
      if (off.d.action === 'check') continue;
      n++;
      const on = rule(s, ON);
      expect(on.d.action).toBe('check');
      expect(on.fires).toContain(UNPRICED_CHECK);
    }
    expect(n).toBeGreaterThan(0);
  });

  it('three or more players on the turn or river: the multiway price decides', () => {
    let n = 0;
    for (const hole of HOLES)
      for (const board of ['9h 5s 3s 2d', 'Kc 7d 2h 7s Jd', 'Ac Td 4h Jc']) {
        const s: Spot = { hole, board, pot: 30, heroStack: 190, others: [5, 7], heroSeat: 6 };
        const off = rule(s);
        if (off.d.action === 'check') continue;
        n++;
        const on = rule(s, ON);
        const p = price(off.d, on.hero, on.gs);
        expect(p).not.toBeNull();
        expect(p!.players).toBe(3);
        expect(on.d.action === 'check').toBe(!(p!.bet > p!.check + 1e-9));
      }
    expect(n).toBeGreaterThan(0);
  }, 120_000);

  it('a tournament, preflop, a decision that is not a check: exactly the option-off answer', () => {
    for (const s of GRID.filter((_, i) => i % 9 === 0)) {
      const t = { ...s, mode: 'tournament' as const };
      expect(rule(t, ON).d).toEqual(rule(t).d);
      expect(
        HorseLogic.holdemPremiumPostflopBetPrice(rule(t).d, spot(t).hero, spot(t).gs, {})
      ).toBeNull();
      const { hero, gs } = spot(s);
      for (const d of [
        { action: 'bet', amount: 5, thinkTime: 0 },
        { action: 'fold', thinkTime: 0 },
      ] as HorseDecision[]) {
        const off = holdemPremiumAggression({ ...d }, hero, gs, { mind: false });
        const on = holdemPremiumAggression({ ...d }, hero, gs, { mind: false, ...ON });
        expect(on).toEqual(off);
      }
    }
  });

  it('the commit door: a postflop check of a cash decision made with the option on is not handed to the rule again', () => {
    const { gs } = spot({ hole: 'As Ah', board: '9h 5s 3s', pot: 7, heroStack: 197 });
    expect(holdemPremiumPostflopCheckWasPriced({ [OPT]: true }, { action: 'check' }, gs)).toBe(
      true
    );
    expect(holdemPremiumPostflopCheckWasPriced({ [OPT]: false }, { action: 'check' }, gs)).toBe(
      false
    );
    expect(holdemPremiumPostflopCheckWasPriced(undefined, { action: 'check' }, gs)).toBe(false);
    expect(holdemPremiumPostflopCheckWasPriced({ [OPT]: true }, { action: 'bet' }, gs)).toBe(false);
    const t = spot({
      hole: 'As Ah',
      board: '9h 5s 3s',
      pot: 7,
      heroStack: 197,
      mode: 'tournament',
    });
    expect(holdemPremiumPostflopCheckWasPriced({ [OPT]: true }, { action: 'check' }, t.gs)).toBe(
      false
    );
    const pre = { ...gs, stage: 'preflop' } as HorseGameStateV2;
    expect(holdemPremiumPostflopCheckWasPriced({ [OPT]: true }, { action: 'check' }, pre)).toBe(
      false
    );
  });
});

describe('cost', () => {
  it('costs at most 3x the rule alone on the decisions where the rule acts, measured relative to it (src/testing/relativeCost.ts)', () => {
    const acts = GRID.filter((_, i) => i % 5 === 0).filter((s) => rule(s).d.action !== 'check');
    const runAll = (opts: HorseDecideOpts) => () => {
      for (const s of acts) {
        const { hero, gs } = spot(s);
        // the whole decision, so the ratio is the decision's, not the rule's alone
        seedFastRandom(3);
        HorseLogic.decide(hero, gs, 'balanced', {}, { mind: false, ...opts });
      }
    };
    const cost = measureRelativeCost(runAll(ON), runAll({}), { warmupRounds: 2, rounds: 9 });
    expect(cost.ratio).toBeLessThanOrEqual(3);
  }, 300_000);
});
