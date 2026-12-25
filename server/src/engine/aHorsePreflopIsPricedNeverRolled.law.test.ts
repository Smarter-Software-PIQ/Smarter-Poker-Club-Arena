/**
 * LAW: horsePreflopIsPricedNeverRolled DECIDES PREFLOP BY PRICE, NEVER BY A DRAW (lead-20 nocoin3, 2026-12-13).
 *  1. On real people-present preflop decisions, the option's answer is the same on every seed of the strategy stream,
 *     and no draw reaches the refusing sentinel.
 *  2. A size is the range EV of the spot: the same public state with different hole cards opens to the same size, so
 *     the size never says anything about the hand.
 *  3. The size picker plays the highest range EV and, inside the engine's 0.12 bb indifference limit, the smallest
 *     tied size.
 *  4. The measured tables count each player once (the build refuses a cell one player holds over 30%): every fold
 *     share is a share, non-decreasing in size within a seat.
 */
import { describe, expect, it } from 'vitest';
import {
  loadPreflopDeterministicNodes,
  preflopDeterministicDecide,
} from './HorsePreflopDecisionIsDeterministic.test-support.js';
import {
  PPNR_TIE_BB,
  ppnrPickSize,
  ppnrRefusedDraws,
  resetPpnrRefusedDraws,
  type PpnrNode,
} from './HorsePreflopPricedNeverRolled.js';
import { PPNR_TABLES } from './HorsePreflopPricedNeverRolled.data.js';
import type { Card } from '../types.js';

const ON = { horsePreflopIsPricedNeverRolled: true };
const key = (d: { action: string; amount?: number }): string =>
  `${d.action}:${d.amount === undefined ? '' : Math.round(d.amount * 100) / 100}`;

describe('LAW: horsePreflopIsPricedNeverRolled decides preflop by price, never by a draw', () => {
  const nodes = loadPreflopDeterministicNodes();

  it('the same answer on every seed, and no refused draw', () => {
    resetPpnrRefusedDraws();
    let differing = 0;
    let fired = 0;
    for (const n of nodes) {
      const seen = new Set<string>();
      for (const seed of [1, 7, 42, 1001]) {
        const r = preflopDeterministicDecide(n, ON, seed, false, true);
        seen.add(key(r.decision));
        if ([...r.fired].some((f) => f.startsWith('horse_preflop_priced_never_rolled_'))) fired++;
      }
      if (seen.size > 1) differing++;
    }
    expect(fired).toBeGreaterThan(0);
    expect(differing).toBe(0);
    expect(ppnrRefusedDraws()).toBe(0);
  }, 300_000);

  it('the open size does not depend on the hole cards', () => {
    const n = nodes.find(
      (x) =>
        x.gv === 'nlh' &&
        (x.gs.actionHistory ?? []).every(
          (a) => a.stage !== 'preflop' || (a.action !== 'raise' && a.action !== 'call')
        )
    );
    expect(n).toBeDefined();
    const sizes = new Set<string>();
    const hands: Card[][] = [
      [
        { rank: 'A', suit: 'spades' },
        { rank: 'A', suit: 'hearts' },
      ],
      [
        { rank: 'K', suit: 'spades' },
        { rank: 'Q', suit: 'spades' },
      ],
      [
        { rank: '7', suit: 'diamonds' },
        { rank: '6', suit: 'diamonds' },
      ],
      [
        { rank: 'A', suit: 'clubs' },
        { rank: '5', suit: 'clubs' },
      ],
    ];
    for (const cards of hands) {
      const d = preflopDeterministicDecide(
        { ...n!, player: { ...n!.player, cards } },
        ON,
        1,
        false,
        false
      );
      if (d.decision.action === 'raise' || d.decision.action === 'bet')
        sizes.add(String(Math.round((d.decision.amount ?? 0) * 100)));
    }
    expect(sizes.size).toBeLessThanOrEqual(1);
  }, 60_000);

  it('the size picker plays the highest EV, and the smallest size inside the 0.12 bb limit', () => {
    const node: PpnrNode = {
      hand: { cards: [], game: 'nlh_cash' },
      bigBlind: 1,
      pot: 1.5,
      toCall: 1,
      currentBet: 1,
      heroBet: 0,
      heroStack: 100,
      group: 'late',
      raiserGroup: null,
      ipVsRaiser: true,
      behind: 2,
      callers: 0,
      limpers: 0,
      raiserStack: null,
    };
    const r = ppnrPickSize(node, 'open', (u) => 2.5 + u);
    expect(r.to).toBeGreaterThanOrEqual(2.5);
    expect(r.to).toBeLessThanOrEqual(3.5);
    // a flat EV surface ties everywhere: the smallest size is played
    const flat: PpnrNode = { ...node, pot: 0 };
    const tied = ppnrPickSize(flat, 'open', (u) => 2.5 + u * PPNR_TIE_BB * 0.5);
    expect(tied.to).toBe(2.5);
  });

  it('every measured fold share is a share and non-decreasing in size within a seat', () => {
    const groups = new Map<string, number[]>();
    for (const [k, v] of Object.entries(PPNR_TABLES.openFold)) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
      const [g, s, b] = k.split('|');
      const arr = groups.get(`${g}|${s}`) ?? [];
      arr[Number(b)] = v;
      groups.set(`${g}|${s}`, arr);
    }
    for (const arr of groups.values())
      for (let i = 1; i < arr.length; i++)
        expect(arr[i]!).toBeGreaterThanOrEqual(arr[i - 1]! - 1e-9);
  });
});
