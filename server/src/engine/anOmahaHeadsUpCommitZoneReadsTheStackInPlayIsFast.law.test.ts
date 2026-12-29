/**
 * LAW: omahaTournamentHeadsUpCommitZoneReadsTheStackInPlay IS CHEAP (default OFF; PLO lane worker huopen2,
 * 2026-12-27). The option compares two public stacks; where it moves the 40% gate the all-in price (V38: one sampled
 * equity) answers in place of the commitment zone's fixed bar. Its decisions on cost under eight times the same
 * decisions off (the bound the commitment-zone price's own cost law uses for the same replacement), measured on against
 * off on this machine (src/testing/relativeCost.ts: a ratio, not a hand-timed bound).
 */
import { describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit } from '../types.js';
import {
  COMPLAINT_SEEDS,
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import { measureRelativeCost } from '../testing/relativeCost.js';

const OPTION = 'omahaTournamentHeadsUpCommitZoneReadsTheStackInPlay';
const SUIT: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (s: string): Card[] =>
  (s.match(/../g) ?? []).map((t) => ({ rank: t[0] as CardRank, suit: SUIT[t[1]] }));

/** The Horse (seat 2, 1,244 chips) opened the button to 180 at 30/60; the big blind (756 chips) re-raised to 540. */
function fixture(hole: string): ComplaintFixture {
  return {
    version: 1,
    slug: 'omaha-heads-up-commit-zone-stack-in-play-cost',
    title: 'the Horse opened the button to pot heads-up and was re-raised',
    complaint: 'cost law',
    handId: '63564886-shape-cost',
    fmt: 'tour',
    variant: 'plo4',
    players: [1, 2].map((seat) => ({ seat, isHorse: true })),
    hole: { 2: cards(hole) },
    actions: [
      { ord: 1, seat: 1, stage: 'preflop', action: 'bb', amount: 60 },
      { ord: 2, seat: 2, stage: 'preflop', action: 'sb', amount: 30 },
      { ord: 3, seat: 2, stage: 'preflop', action: 'raise', amount: 180, isFullRaise: true },
      { ord: 4, seat: 1, stage: 'preflop', action: 'raise', amount: 540, isFullRaise: true },
      {
        ord: 5,
        seat: 2,
        stage: 'preflop',
        action: 'fold',
        amount: 0,
        publicNode: {
          pot: 720,
          ante: 0,
          anteType: 'per_player',
          mode: 'tournament',
          asset: 'chips',
          seats: [
            [1, 216, 540, 540, 0, 0, 0],
            [2, 1064, 180, 180, 0, 0, 0],
          ],
          boards: [''],
          street: 'preflop',
          toCall: 360,
          currentBet: 540,
          minRaiseTo: 900,
          maxRaiseTo: 1244,
          legalActions: ['fold', 'call', 'raise', 'all_in'],
          dealerSeat: 2,
          chipUnit: 1,
          bigBlind: 60,
          smallBlind: 30,
          variant: 'plo4',
          structure: 'pot_limit',
          actorSeat: 2,
          bombPot: false,
          boardCount: 1,
          allInOrFold: false,
          fixedBetSize: null,
          wagersCapped: false,
          tournamentStage: {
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
            satellite: false,
            satelliteSeats: 0,
          },
        },
      },
    ] as ComplaintFixture['actions'],
    forbidden: [],
    seeds: COMPLAINT_SEEDS,
  };
}

describe('omahaTournamentHeadsUpCommitZoneReadsTheStackInPlay is cheap', () => {
  it('on costs under 8 times the same decisions off (relative cost)', () => {
    const seeds = COMPLAINT_SEEDS.slice(0, 2);
    const spots = ['AcTh8s2d', 'KdJdJc6h', 'Th9h6c5c', 'AsAhKsKh'].map((hole) => {
      const fx = fixture(hole);
      const st = stateAt(fx, fx.actions.find((a) => a.ord === 5)!);
      return { st, live: replayProfiles(st.pn.mode).find((p) => p.live)! };
    });
    const cost = measureRelativeCost(
      () => spots.forEach(({ st, live }) => replayAt(st, live, seeds, { [OPTION]: true })),
      () => spots.forEach(({ st, live }) => replayAt(st, live, seeds)),
      { warmupRounds: 2, rounds: 9 }
    );
    console.info(`[${OPTION} on / off] ratio ${cost.ratio.toFixed(2)}`);
    expect(cost.ratio).toBeLessThan(8);
  }, 300_000);
});
