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
import { opponentKnowledgePeoplePrior } from './OpponentKnowledge.js';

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

  it('preflop statistics are raw across preflop and postflop packets, falling back to blended only on legacy profiles without xc', () => {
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
    const p = seat1(rows, 'flop');
    expect(lifetimeOf('threeBet')).toEqual({ tiers: { lifetime: [2, 1] }, layer: 'raw' });
    delete p.xc;
    installDecisionHud(buildHudPacket('plo5', [p], {}, T0 + 3_600_000 * 5, 'flop'));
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

  it('bigBetShare (>= 65% pot), foldToBigBet, and checkRaiseRate extract across Holdem and Omaha and resolve tier prior when n === 0', () => {
    for (const statId of [
      'holdem.cash.bigBetShare',
      'holdem.cash.foldToBigBet',
      'holdem.cash.checkRaiseRate',
      'holdem.tournament.bigBetShare',
      'holdem.tournament.foldToBigBet',
      'holdem.tournament.checkRaiseRate',
      'omaha.cash.bigBetShare',
      'omaha.cash.foldToBigBet',
      'omaha.cash.checkRaiseRate',
      'omaha.tournament.bigBetShare',
      'omaha.tournament.foldToBigBet',
      'omaha.tournament.checkRaiseRate',
    ]) {
      const prior = opponentKnowledgePeoplePrior(statId)!;
      expect(prior).toBeGreaterThan(0);
      const empty = decisionOpponentKnowledge(U(1), statId, { atMs: T0 })!;
      expect(empty.p).toBeCloseTo(prior, 12);
      expect(empty).toMatchObject({ tier: 'prior', n: 0, lifetimeLayer: 'none' });
    }

    // Play 3 Omaha hands for seat 1:
    //  - Hand 1: bets 26 into 40 pot (65% pot -> big bet >= 65%)
    //  - Hand 2: bets 16 into 40 pot (40% pot -> small/medium bet < 65%)
    //  - Hand 3: checks, faces 36 into 40 pot (90% pot -> big bet), check-raises to 120
    //  - Hand 4: checks, faces 36 into 40 pot (90% pot -> big bet), folds
    seat1([
      flop(1, [
        ['flop', 1, 'bet', 26],
        ['flop', 2, 'fold', 0],
      ]),
      flop(2, [
        ['flop', 1, 'bet', 16],
        ['flop', 2, 'fold', 0],
      ]),
      flop(3, [
        ['flop', 1, 'check', 0],
        ['flop', 2, 'bet', 36],
        ['flop', 1, 'raise', 120],
        ['flop', 2, 'fold', 0],
      ]),
      flop(4, [
        ['flop', 1, 'check', 0],
        ['flop', 2, 'bet', 36],
        ['flop', 1, 'fold', 0],
      ]),
    ]);

    // Seat 1 made 3 wagers: 26/40 (65% >= 65%), 16/40 (40% < 65%), and raise 120 over 36 (pot-sized >= 65%) -> 2 big out of 3.
    const bigShare = lifetimeOf('bigBetShare');
    expect(bigShare.layer).toBe('raw');
    expect(bigShare.tiers.lifetime).toEqual([3, 2]);

    // Seat 1 faced two big first wagers (hands 3 and 4): folded once, check-raised once -> foldToBigBet [2, 1], checkRaiseRate [2, 1].
    const foldBig = lifetimeOf('foldToBigBet');
    expect(foldBig.layer).toBe('raw');
    expect(foldBig.tiers.lifetime).toEqual([2, 1]);
    // Live session within HUD_SESSION_GAP_MS moves foldToBigBet into `now` without double-counting `lifetime`.
    const liveFoldBig = decisionKnowledgeTiers(U(1), 'foldToBigBet', T0 + 60_000);
    expect(liveFoldBig.tiers.now).toEqual([2, 1]);
    expect(liveFoldBig.tiers.lifetime).toEqual([0, 0]);

    const xr = lifetimeOf('checkRaiseRate');
    expect(xr.tiers.lifetime![1] / xr.tiers.lifetime![0]).toBeCloseTo(0.5, 2);

    // Hold'em ('nlh') profile extraction works identically through the same shared read.
    const nlhProfile = emptyHudProfile(U(1), 'nlh');
    for (const r of [
      {
        ...flop(10, [
          ['flop', 1, 'bet', 32],
          ['flop', 2, 'fold', 0],
        ]),
        game_variant: 'nlh',
      },
      {
        ...flop(11, [
          ['flop', 1, 'bet', 12],
          ['flop', 2, 'fold', 0],
        ]),
        game_variant: 'nlh',
      },
    ]) {
      applyHudHand(nlhProfile, handRecordFromRow(r) as HudHandRecord);
    }
    installDecisionHud(buildHudPacket('nlh', [nlhProfile], {}, T0 + 3_600_000 * 5, 'flop'));
    const nlhBig = decisionOpponentKnowledge(U(1), 'holdem.cash.bigBetShare', {
      atMs: T0 + 3_600_000 * 5,
    })!;
    expect(nlhBig.lifetimeLayer).toBe('raw');
    expect(nlhBig.held.lifetime).toBe(2);
    expect(nlhBig.n).toBe(2);
    const nlhBigDeep = decisionOpponentKnowledge(U(1), 'holdem.cash.bigBetShare', {
      atMs: T0 + 3_600_000 * 5,
      platform: [24, 18],
    })!;
    expect(nlhBigDeep.tier).toBe('lifetime');
  });
});
