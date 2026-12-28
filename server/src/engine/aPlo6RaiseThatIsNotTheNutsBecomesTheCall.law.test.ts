/**
 * LAW (bettor3, 2026-12-28): with plo6NonNutRaiseBecomesTheCall on, a PLO6 raise that is not the nuts on the turn or
 * river, or that is a draw out of position on the flop or turn, becomes the call; never a fold, never anything else.
 * Off, nothing changes. Root cause: docs/horse-root-causes.d/plo6-never-had-the-two-raise-rules.md.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';

import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import { seedFastRandom } from './HorseEval.js';
import {
  COMPLAINT_SEEDS,
  type ExtractedHand,
  replayProfiles,
  stateAt,
} from './HorseComplaintReplay.js';
import { type HorseGameStateV2, HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { horseDecisionReceiptRefusal } from './horseDecision/responseValidation.js';
import {
  plo6AllInRaises,
  plo6NonNutRaiseAdmitsCall,
  plo6NonNutRaiseBecomesTheCall,
} from './HorsePlo6NonNutRaiseBecomesTheCall.js';
import { measureRelativeCost } from '../testing/relativeCost.js';

const SUIT = { h: 'hearts', d: 'diamonds', c: 'clubs', s: 'spades' } as const;
const cards = (text: string): Card[] =>
  (text.match(/../g) ?? []).map(
    (c) => ({ rank: c[0], suit: SUIT[c[1] as keyof typeof SUIT] }) as unknown as Card
  );
const STAGE = { 3: 'flop', 4: 'turn', 5: 'river' } as const;

/** Heads-up, the Horse in seat 1, the bettor in seat 2; the button acts last after the flop. */
function spot(
  hole: string,
  board: string,
  o: { inPosition?: boolean; stack?: number; toCall?: number; extra?: Record<string, unknown> } = {}
): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const b = cards(board);
  const toCall = o.toCall ?? 50;
  const seat = (n: number, stack: number, bet: number, hand: Card[]) =>
    ({
      seat: n,
      user_id: `p${n}`,
      stack,
      bet,
      cards: hand,
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
    }) as unknown as SeatPlayer;
  const hero = seat(1, o.stack ?? 1000, 0, cards(hole));
  const gs = {
    gameVariant: 'plo6',
    gameMode: 'cash',
    stage: STAGE[b.length as 3 | 4 | 5],
    communityCards: b,
    boardCount: 1,
    players: [hero, seat(2, 1000, toCall, [])],
    dealerSeat: o.inPosition === false ? 2 : 1,
    pot: 100 + toCall,
    currentBet: toCall,
    toCall,
    bigBlind: 2,
    legalActions: ['fold', 'call', 'raise', 'all_in'],
    actionHistory: [],
    ...o.extra,
  } as unknown as HorseGameStateV2;
  return { hero, gs };
}
const RAISE = { action: 'raise', amount: 200, thinkTime: 0 } as unknown as HorseDecision;
const ruled = (s: ReturnType<typeof spot>, d: HorseDecision = RAISE) =>
  plo6NonNutRaiseBecomesTheCall(d, s.hero, s.gs);

const TWO_PAIR = 'KsQd9c8c4h3h';
const TURN = 'KhQs7d2c';
type Recorded = ExtractedHand & { slug: string; nodes: number[] };
/** Seven heads-up PLO6 hands of Dec 13 to 27 2026 (six cash, one Spin): public actions and the Horse's own cards only. */
const RECORDED = JSON.parse(
  readFileSync(
    new URL('./aPlo6RaiseThatIsNotTheNutsBecomesTheCall.fixture.json', import.meta.url),
    'utf8'
  )
) as Recorded[];
/** The same reply with every node up to the wager rules holding a fold, so the wager rules turn a fold into the call. */
function enteredAsFold(d: HorseDecision): HorseDecision {
  const out = structuredClone(d);
  const fold = { action: 'fold', amount: null } as never;
  for (const t of out.policyGraph!.transitions) {
    if (t.before !== null) t.before = fold;
    if (t.node === 'wager_rules') {
      t.changed = true;
      break;
    }
    t.after = fold;
    t.changed = false;
  }
  return out;
}
afterEach(() => HorseMind.reset());

const NUT_STRAIGHT = 'JsTd4c4h3s2h';
const FLUSH_DRAW = 'AhJh9s8c5d3c';

describe('a PLO6 raise that is not the nuts becomes the call', () => {
  it('turn and river: a made hand below the nuts calls; the nuts raise', () => {
    for (const board of [TURN, `${TURN}3d`]) {
      const s = spot(TWO_PAIR, board);
      const r = ruled(s);
      expect(r?.why, board).toBe('not_the_nuts');
      expect(r?.decision).toMatchObject({ action: 'call', amount: 50 });
      expect(plo6NonNutRaiseAdmitsCall(s.hero, s.gs, 50)).toBe(true);
      expect(plo6NonNutRaiseAdmitsCall(s.hero, s.gs, 51)).toBe(false);
    }
    const nuts = spot(NUT_STRAIGHT, 'KhQsAd2c');
    expect(ruled(nuts)).toBeNull();
    expect(plo6NonNutRaiseAdmitsCall(nuts.hero, nuts.gs, 50)).toBe(false);
  });

  it('flop: a draw out of position calls; in position, or with a made hand, the raise stands', () => {
    const board = 'KhQh2c';
    expect(ruled(spot(FLUSH_DRAW, board, { inPosition: false }))?.why).toBe('draw_out_of_position');
    expect(ruled(spot(FLUSH_DRAW, board))).toBeNull();
    expect(ruled(spot('KsKd9c8c4s3s', board, { inPosition: false }))).toBeNull();
  });

  it('an all-in for more than the call becomes the call; one that is the call is left alone', () => {
    const jam = { action: 'all_in', thinkTime: 0 } as unknown as HorseDecision;
    expect(ruled(spot(TWO_PAIR, TURN), jam)?.decision).toMatchObject({
      action: 'call',
      amount: 50,
    });
    expect(ruled(spot(TWO_PAIR, TURN, { stack: 50 }), jam)).toBeNull();
    expect(ruled(spot(TWO_PAIR, TURN, { stack: 30 }), jam)).toBeNull();
    for (const [stack, raises] of [
      [1000, true],
      [50, false],
      [30, false],
    ] as const) {
      const s = spot(TWO_PAIR, TURN, { stack });
      expect(plo6AllInRaises(jam, s.hero, s.gs), `stack ${stack}`).toBe(raises);
    }
  });

  it('only a raise is touched, and only in its spot', () => {
    for (const action of ['fold', 'call', 'check'])
      expect(ruled(spot(TWO_PAIR, TURN), { action, thinkTime: 0 } as never)).toBeNull();
    const outside: Record<string, unknown>[] = [
      { gameVariant: 'plo5' },
      { bombPot: true },
      { allInOrFold: true },
      { boardCount: 2 },
      { publicMemoryDomain: { speed: 'lightning' } },
      { toCall: 0, currentBet: 0 },
      { variantRules: { splitLow8OrBetter: true } },
      { legalActions: ['fold', 'all_in'] },
    ];
    for (const extra of outside) {
      const s = spot(TWO_PAIR, TURN, { extra });
      expect(ruled(s), JSON.stringify(extra)).toBeNull();
      // the receipt check admits no call where the rule cannot make one
      expect(plo6NonNutRaiseAdmitsCall(s.hero, s.gs, 50), JSON.stringify(extra)).toBe(false);
    }
    // a tournament is in scope at any stack
    expect(
      ruled(spot(TWO_PAIR, TURN, { stack: 60, extra: { gameMode: 'tournament', bigBlind: 20 } }))
        ?.why
    ).toBe('not_the_nuts');
  });

  it('recorded PLO6 hands, opponent memory off and on: every changed decision is a raise that became the call, and passes the live receipt checks', () => {
    let changed = 0;
    let refusedWhenAltered = 0;
    let refusedAfterAFold = 0;
    for (const fx of RECORDED)
      for (const ord of fx.nodes) {
        const st = stateAt(fx, fx.actions.find((a) => a.ord === ord)!);
        const live = replayProfiles(st.pn.mode).find((p) => p.live)!;
        for (const mind of [false, true])
          for (const seed of COMPLAINT_SEEDS) {
            const decide = (extra: Record<string, unknown>) => {
              HorseMind.reset();
              seedFastRandom(seed);
              const opts = { mind, telemetry: true, ...extra } as never;
              const snapshot = {
                player: structuredClone(st.hero),
                gameState: structuredClone(st.gs),
                opts,
              };
              const d = HorseLogic.decide(st.hero, st.gs, live.style, live.mods as never, opts);
              const refusal = (x: HorseDecision) =>
                horseDecisionReceiptRefusal(x, 'plo6', snapshot as never);
              return { d, refusal };
            };
            const off = decide({});
            const on = decide({ plo6NonNutRaiseBecomesTheCall: true });
            const where = `${fx.slug} ord ${ord} memory ${mind} seed ${seed}`;
            if (off.d.action === on.d.action && off.d.amount === on.d.amount) continue;
            changed++;
            expect(['raise', 'all_in'], where).toContain(off.d.action);
            expect(on.d.action, where).toBe('call');
            expect(on.d.amount, where).toBeCloseTo(st.pn.toCall, 9);
            expect(on.refusal(on.d), where).toBeNull();
            // the check admits what the rule can do and no more: the same call after a FOLD entered the node is refused
            // (the rule hands a fold back)
            if (on.refusal(enteredAsFold(on.d)) !== null) refusedAfterAFold++;
            // the check is alive: the same reply with another amount is refused
            if (on.refusal({ ...on.d, amount: (on.d.amount ?? 0) + 1 }) !== null)
              refusedWhenAltered++;
          }
      }
    expect(changed).toBeGreaterThan(7);
    expect(refusedWhenAltered).toBe(changed);
    expect(refusedAfterAFold).toBe(changed);
  }, 120_000);

  it('cost: the rule asked on every raise costs little beside the nut class it reads', () => {
    const s = spot(TWO_PAIR, `${TURN}3d`);
    const n = 200;
    const cost = measureRelativeCost(
      () => {
        for (let i = 0; i < n; i++) ruled(s);
      },
      () => {
        for (let i = 0; i < n; i++) plo6NonNutRaiseAdmitsCall(s.hero, s.gs, 50);
      },
      { warmupRounds: 2, rounds: 9 }
    );
    expect(cost.ratio).toBeLessThan(3);
  }, 60_000);
});
