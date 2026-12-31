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
import {
  clearDecisionRecord,
  installDecisionRecord,
} from '../opponentRecord/OpponentRecordDecision.js';
import { OPPONENT_RECORD_CONSTANTS } from '../opponentRecord/OpponentRecordConstants.js';
import {
  opponentRecordRead,
  type OpponentRecordPacket,
  type RecordReadContext,
} from '../opponentRecord/OpponentRecordRead.js';
import {
  RECORD_FIELDS,
  applyRecordHand,
  applyRecordPf,
  applyRecordStyle,
  emptyRecordPfCell,
  emptyRecordSections,
  recordPfForRead,
  recordStyleForRead,
} from '../opponentRecord/OpponentRecordSections.js';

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

afterEach(() => {
  clearDecisionHud();
  clearDecisionRecord();
});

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

  it('W8A BUG-MEM-1 & BUG-MEM-2: synthesizes all 9 statistic kinds from installed opponentRecord when opponentHud is absent, registers all 9 omaha.tournament.* stats, and preserves flag-off / empty-record prior neutrality', () => {
    clearDecisionHud();
    clearDecisionRecord();

    // All 9 omaha.tournament.* stats are registered with equilibrium-anchored people priors and resolve tier: 'prior' at n === 0.
    for (const statId of [
      'omaha.tournament.vpip',
      'omaha.tournament.preflopRaise',
      'omaha.tournament.threeBet',
      'omaha.tournament.foldToBet',
      'omaha.tournament.raiseVsSmallBet',
      'omaha.tournament.betWhenCheckedTo',
      'omaha.tournament.bigBetShare',
      'omaha.tournament.foldToBigBet',
      'omaha.tournament.checkRaiseRate',
    ]) {
      const prior = opponentKnowledgePeoplePrior(statId)!;
      expect(prior, statId).toBeGreaterThan(0);
      expect(prior, statId).toBeLessThan(1);
      const unread = decisionOpponentKnowledge(U(1), statId, { atMs: T0 })!;
      expect(unread, statId).not.toBeNull();
      expect(unread.tier, statId).toBe('prior');
      expect(unread.n, statId).toBe(0);
      expect(unread.p, statId).toBeCloseTo(prior, 12);
    }

    // Build a real six-card PLO6 OpponentRecordPacket with 0 hands for U(99) and 60 hands + recent gear-shift for U(1).
    const ctx: RecordReadContext = {
      family: 'plo6',
      mode: 'cash',
      size: 'hu',
      speed: 'table',
    };
    const sec = emptyRecordSections();
    const fieldIdx = (f: string) => RECORD_FIELDS.indexOf(f as never);
    // First 48 hands: tight / high-folding baseline; latest 12 hands: loose / aggressive / low-folding gear-shift.
    for (let i = 1; i <= 60; i++) {
      const recentShift = i > 48;
      const inc = RECORD_FIELDS.map(() => 0);
      inc[fieldIdx('hands')] = 1;
      if (recentShift || i <= 20) inc[fieldIdx('vpip')] = 1;
      if (recentShift || i <= 4) inc[fieldIdx('pfr')] = 1;
      inc[fieldIdx('threeBetOpp')] = 1;
      if (recentShift || i <= 2) inc[fieldIdx('threeBet')] = 1;
      inc[fieldIdx('betCheckedToOpp')] = 1;
      if (recentShift || i <= 8) inc[fieldIdx('betCheckedTo')] = 1;
      inc[fieldIdx('foldToBetOpp')] = 1;
      if (!recentShift && i <= 36) inc[fieldIdx('foldToBet')] = 1;
      applyRecordHand(sec, ctx, T0 + i * 1000, i.toString(16).padStart(12, '0'), inc);

      const pfCell = emptyRecordPfCell();
      pfCell.s[0] = 1; // open
      pfCell.s[1] = recentShift ? 1 : 0; // openRaises
      pfCell.s[3] = 1; // faced
      pfCell.s[4] = recentShift || i <= 3 ? 1 : 0; // reRaises
      applyRecordPf(sec, ctx, pfCell);

      applyRecordStyle(
        sec,
        ctx,
        {
          flop: { aggr: 1, passive: 1, raiseOpps: 1, raises: i % 3 === 0 ? 1 : 0 },
          turn: { aggr: 1, passive: 1, raiseOpps: 1, raises: i % 4 === 0 ? 1 : 0 },
          river: { aggr: 1, passive: 1, raiseOpps: 0, raises: 0 },
        },
        { bucket: i % 2 === 0 ? 'large' : 'small', shown: true, strong: i % 2 === 0 }
      );
    }

    const read1 = opponentRecordRead({ plo6: sec }, ctx, OPPONENT_RECORD_CONSTANTS);
    const emptyRead = opponentRecordRead({}, ctx, OPPONENT_RECORD_CONSTANTS);
    const sty1 = recordStyleForRead({ plo6: sec }, ctx, OPPONENT_RECORD_CONSTANTS);
    const pf1 = recordPfForRead(sec, ctx);
    const packet: OpponentRecordPacket = {
      v: 1,
      ctx,
      constants: OPPONENT_RECORD_CONSTANTS.version,
      opponents: { [U(1)]: read1, [U(99)]: emptyRead, [U(98)]: null },
      pf: { [U(1)]: pf1, [U(99)]: null },
      sty: { [U(1)]: sty1 },
      wag: {
        [U(1)]: {
          plo6: {
            f: { 't.raise.hu': [30, 9], 'r.raise.hu': [20, 6], 't.stab.hu': [40, 22] },
            s: {},
            r: {},
          },
        },
      },
    };
    installDecisionRecord(packet);

    // Unread / 0-hand / cold opponents in the installed packet still resolve tier: 'prior' and n: 0.
    for (const coldId of [U(99), U(98), U(77)]) {
      const r = decisionOpponentKnowledge(coldId, 'omaha.cash.vpip', { prior: 0.85, atMs: T0 })!;
      expect(r.tier, coldId).toBe('prior');
      expect(r.n, coldId).toBe(0);
      expect(r.lifetimeLayer, coldId).toBe('none');
    }

    // All 9 statistic kinds synthesize real shared-memory counts (`lifetimeLayer: 'row'`, `tier !== 'prior'`, `n > 0`)
    // without double-counting hands (`held.lifetime + held.recent <= 65`).
    for (const [statId, prior] of [
      ['omaha.cash.vpip', 0.85],
      ['omaha.cash.preflopRaise', 0.17],
      ['omaha.cash.threeBet', 0.06],
      ['omaha.cash.foldToBet', 0.36],
      ['omaha.cash.betWhenCheckedTo', 0.23],
      ['omaha.cash.raiseVsSmallBet', 0.11],
      ['omaha.cash.checkRaiseRate', 0.09],
      ['omaha.cash.bigBetShare', 0.48],
      ['omaha.cash.foldToBigBet', 0.46],
      ['omaha.tournament.threeBet', 0.08],
    ] as const) {
      const res = decisionOpponentKnowledge(U(1), statId, { prior, atMs: T0 })!;
      expect(res, statId).not.toBeNull();
      expect(res.lifetimeLayer, statId).toBe('row');
      expect(res.n, statId).toBeGreaterThan(0);
      expect(['lifetime', 'recent'], statId).toContain(res.tier);
    }

    // Explicit `platform` still overrides the installed opponentRecord synthesis.
    const explicit = decisionOpponentKnowledge(U(1), 'omaha.cash.threeBet', {
      prior: 0.06,
      atMs: T0,
      platform: [100, 50],
    })!;
    expect(explicit.held.lifetime).toBe(100);
    expect(explicit.held.recent).toBe(0);
    expect(explicit.p).toBeGreaterThan(0.45);
  });
});
