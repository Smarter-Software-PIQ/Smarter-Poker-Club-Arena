/**
 * The decision-time adapter counts, for each statistic, the behaviour it is named for: hands are played through the
 * lifetime profile (applyHudHand -> packet -> decisionKnowledgeTiers), never typed in as counts.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyHudHand,
  emptyHudProfile,
  handRecordFromRow,
  type HudHandRecord,
  type HudStreet,
} from '../opponentHud/OpponentHudProfile.js';
import {
  buildHudPacket,
  clearDecisionHud,
  installDecisionHud,
} from '../opponentHud/OpponentHud.js';
import { decisionKnowledgeTiers, decisionOpponentKnowledge } from './decisionOpponentKnowledge.js';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = 1_800_000_000_000;
type A = [stage: string, seat: number, action: string, amount: number];
const hand = (id: number, acts: A[], shown: [number, string][] = []) => ({
  id: `40000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
  created_at: new Date(T0 + id * 1000).toISOString(),
  game_variant: 'plo5',
  tournament_id: null,
  big_blind: 2,
  button_seat: 2,
  players: [1, 2].map((seat) => ({ seat, userId: U(seat), stack: 1000 })),
  actions: acts.map(([stage, seat, action, amount]) => ({
    seat,
    userId: U(seat),
    stage,
    action,
    amount,
  })),
  community_cards: ['Ah', '7d', '2c', 'Kd', '9s'],
  showdown: shown.map(([seat, name], i) => ({
    seat,
    user_id: U(seat),
    mucked: false,
    hand_name: name,
    reveal_order: i,
  })),
  winners: [{ userId: U(2), amount: 10 }],
});
/** Limped pot of 40 heads-up (big blind 20 worth of chips each), then the given flop. */
const flop = (id: number, acts: A[], shown: [number, string][] = []) =>
  hand(
    id,
    [
      ['preflop', 2, 'sb', 1],
      ['preflop', 1, 'bb', 2],
      ['preflop', 2, 'raise', 20],
      ['preflop', 1, 'call', 18],
      ...acts,
    ],
    shown
  );
const seat1 = (rows: unknown[], street: HudStreet = 'flop') => {
  const p = emptyHudProfile(U(1), 'plo5');
  for (const r of rows) applyHudHand(p, handRecordFromRow(r) as HudHandRecord);
  installDecisionHud(buildHudPacket('plo5', [p], {}, T0 + 3_600_000 * 5, street));
  return p;
};
const lifetimeOf = (kind: string) => decisionKnowledgeTiers(U(1), kind, T0 + 3_600_000 * 5);

afterEach(() => clearDecisionHud());

describe('each statistic counts the behaviour it is named for', () => {
  it('raiseVsSmallBet: he raises a small bet; a call is a chance not taken; a big bet is no chance', () => {
    const raisesSmall = flop(1, [
      ['flop', 1, 'check', 0],
      ['flop', 2, 'bet', 10],
      ['flop', 1, 'raise', 50],
      ['flop', 2, 'fold', 0],
    ]);
    const callsSmall = flop(2, [
      ['flop', 1, 'check', 0],
      ['flop', 2, 'bet', 10],
      ['flop', 1, 'call', 10],
    ]);
    const raisesBig = flop(3, [
      ['flop', 1, 'check', 0],
      ['flop', 2, 'bet', 40],
      ['flop', 1, 'raise', 160],
      ['flop', 2, 'fold', 0],
    ]);
    seat1([raisesSmall, callsSmall, raisesBig]);
    const { tiers, layer } = lifetimeOf('raiseVsSmallBet');
    expect(layer).toBe('blended'); // the packet has no raw counts of this statistic yet
    const [n, h] = tiers.lifetime!;
    expect(h / n).toBeCloseTo(0.5, 2); // one raise in two chances; the big bet is not among them
    expect(n).toBeLessThanOrEqual(2.01);
  });

  it('raiseVsSmallBet is not moved by how strong his raise was when shown', () => {
    const play = (shown: [number, string][]) => {
      seat1([
        flop(
          1,
          [
            ['flop', 1, 'check', 0],
            ['flop', 2, 'bet', 10],
            ['flop', 1, 'raise', 50],
            ['flop', 2, 'call', 40],
          ],
          shown
        ),
      ]);
      return lifetimeOf('raiseVsSmallBet').tiers.lifetime;
    };
    expect(
      play([
        [1, 'Full House'],
        [2, 'Pair'],
      ])
    ).toEqual(
      play([
        [1, 'High Card'],
        [2, 'Pair'],
      ])
    );
  });

  it('foldToBet and betWhenCheckedTo are raw lifetime counts', () => {
    seat1([
      flop(1, [
        ['flop', 1, 'check', 0],
        ['flop', 2, 'bet', 30],
        ['flop', 1, 'fold', 0],
      ]),
      flop(2, [
        ['flop', 1, 'bet', 30],
        ['flop', 2, 'fold', 0],
      ]),
    ]);
    const fold = lifetimeOf('foldToBet');
    expect(fold.layer).toBe('raw');
    expect(fold.tiers.lifetime).toEqual([1, 1]); // five hours later: that session is over
    expect(fold.tiers.now).toBeUndefined();
    expect(lifetimeOf('betWhenCheckedTo')).toEqual({ tiers: { lifetime: [2, 1] }, layer: 'raw' });
  });

  it('a live session is taken out of the lifetime, never counted twice', () => {
    seat1([
      flop(1, [
        ['flop', 1, 'check', 0],
        ['flop', 2, 'bet', 30],
        ['flop', 1, 'fold', 0],
      ]),
    ]);
    const { tiers } = decisionKnowledgeTiers(U(1), 'foldToBet', T0 + 60_000);
    expect(tiers.now).toEqual([1, 1]);
    expect(tiers.lifetime).toEqual([0, 0]);
  });

  it('preflop statistics are raw in a preflop packet and blended in a postflop one', () => {
    const rows = [
      hand(1, [
        ['preflop', 2, 'sb', 1],
        ['preflop', 1, 'bb', 2],
        ['preflop', 2, 'raise', 6],
        ['preflop', 1, 'raise', 18],
        ['preflop', 2, 'fold', 0],
      ]),
      flop(2, [['flop', 1, 'check', 0]]),
    ];
    seat1(rows, 'preflop');
    expect(lifetimeOf('threeBet')).toEqual({ tiers: { lifetime: [2, 1] }, layer: 'raw' });
    seat1(rows, 'flop');
    expect(lifetimeOf('threeBet').layer).toBe('blended');
  });
});

describe('without a packet the read stays honest', () => {
  it('says there is no platform tier, uses the own view, and answers null for an undeclared statistic', () => {
    const at = { prior: 0.4, atMs: T0 };
    const none = decisionOpponentKnowledge(U(1), 'holdem.tournament.foldToBet', at)!;
    expect(none).toMatchObject({ p: 0.4, tier: 'prior', lifetimeLayer: 'none', n: 0 });
    const own = decisionOpponentKnowledge(U(1), 'holdem.tournament.foldToBet', {
      ...at,
      own: [100, 80],
    })!;
    expect(own.p).toBeGreaterThan(0.6);
    expect(own).toMatchObject({ tier: 'own', lifetimeLayer: 'none' });
    expect(decisionOpponentKnowledge(U(1), 'holdem.cash.nope', at)).toBeNull();
    expect(decisionOpponentKnowledge('', 'holdem.cash.vpip', at)).toBeNull();
  });
});
