/**
 * HORSE HAND REVIEW (Dan 2026-08-26) — pure-logic tests for the 20bb flag.
 * IO (supabase insert/rpc) is exercised nowhere here by design: buildReviewRows
 * and detectLeaks are pure, and the writer is fire-and-forget in production.
 */
import { describe, it, expect } from 'vitest';
import { buildReviewRows, detectLeaks, type HorseReviewInput } from './HorseHandReview.js';
import type { Card } from '../types.js';

const c = (rank: string, suit: string): Card => ({ rank, suit }) as Card;
const s = 'spades';
const h = 'hearts';
const d = 'diamonds';
const cl = 'clubs';

function baseInput(over: Partial<HorseReviewInput> = {}): HorseReviewInput {
  return {
    handId: '11111111-1111-1111-1111-111111111111',
    tableId: '22222222-2222-2222-2222-222222222222',
    tournamentId: null,
    clubId: null,
    gameVariant: 'plo6',
    bigBlind: 2,
    playedAt: '2026-08-26T14:00:00.000Z',
    potSize: 120,
    board: [c('K', s), c('T', s), c('4', s), c('7', d), c('2', h)],
    holeCardsAll: new Map([
      [
        'horse-1',
        { seat: 1, cards: [c('9', s), c('6', s), c('A', h), c('J', d), c('3', cl), c('8', h)] },
      ],
      [
        'human-1',
        { seat: 2, cards: [c('A', s), c('Q', s), c('K', h), c('K', d), c('5', cl), c('4', h)] },
      ],
    ]),
    contributions: new Map([
      ['horse-1', 60],
      ['human-1', 60],
    ]),
    winners: [{ userId: 'human-1', amount: 114 }],
    actions: [
      { seat: 1, userId: 'horse-1', action: 'bet', amount: 20, stage: 'river' },
      { seat: 2, userId: 'human-1', action: 'raise', amount: 60, stage: 'river' },
      { seat: 1, userId: 'horse-1', action: 'call', amount: 40, stage: 'river' },
    ],
    roster: [
      { userId: 'horse-1', isHorse: true },
      { userId: 'human-1', isHorse: false },
    ],
    ...over,
  };
}

describe('buildReviewRows', () => {
  it('flags the losing horse at 30bb and tags the non-nut flush stack-off', () => {
    const rows = buildReviewRows(baseInput());
    expect(rows).toHaveLength(1);
    const r = rows[0];
    expect(r.horse_user_id).toBe('horse-1');
    expect(r.net_bb).toBe(-30);
    expect(r.leak_tags).toContain('nonnut_flush_stackoff');
    expect(r.leak_tags).toContain('river_aggr_lost');
    expect(r.format).toBe('hu_cash');
  });

  it('flags a big WIN with no leak tags', () => {
    const rows = buildReviewRows(
      baseInput({
        winners: [{ userId: 'horse-1', amount: 114 }],
      })
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].net_bb).toBe(27);
    // 2026-09-05: every tag on a winning row is a `_won` mirror, never a leak.
    for (const t of rows[0].leak_tags ?? []) {
      expect(t, `a winning row carried the leak name ${t}`).toMatch(/_won$/);
    }
    /*
     * UPDATED 2026-09-01. This used to assert an empty array. A winning hand
     * still carries no LEAK tag - that is the property worth pinning and it
     * is unchanged - but the baseInput line bets the river and reaches
     * showdown, so it now also carries the outcome-neutral river_aggr_won
     * record. See the "river aggression is recorded on both outcomes" block
     * at the foot of this file for why that record has to exist: without it
     * river_aggr_lost has no denominator, and it was the largest single line
     * in the 2026-08-31 audit at -97,229bb.
     */
    // 2026-09-05: the filter is now the general naming rule rather than one
    // hardcoded mirror. Every situation records both sides, so a winning row
    // can carry several `_won` records; what it must never carry is a leak
    // name. Filtering on the suffix is the invariant, and it is what keeps
    // HorseSelfTuner - which matches exact loss-side strings - safe.
    const LEAK_TAGS = rows[0].leak_tags.filter((t: string) => !t.endsWith('_won'));
    expect(LEAK_TAGS).toEqual([]);
    expect(rows[0].leak_tags).toContain('river_aggr_won');
  });

  it('ignores hands under the 20bb threshold', () => {
    const rows = buildReviewRows(
      baseInput({
        contributions: new Map([
          ['horse-1', 10],
          ['human-1', 10],
        ]),
        winners: [{ userId: 'human-1', amount: 19 }],
      })
    );
    expect(rows).toHaveLength(0);
  });

  it('never flags humans', () => {
    const rows = buildReviewRows(
      baseInput({
        roster: [
          { userId: 'horse-1', isHorse: false },
          { userId: 'human-1', isHorse: false },
        ],
      })
    );
    expect(rows).toHaveLength(0);
  });

  it('labels tournaments', () => {
    const rows = buildReviewRows(
      baseInput({ tournamentId: '33333333-3333-3333-3333-333333333333' })
    );
    expect(rows[0].format).toBe('tournament');
  });
});

describe('string boards from the settlement path', () => {
  it('board strings produce the same tags as card objects', async () => {
    const { buildReviewRows: b } = await import('./HorseHandReview.js');
    const input = baseInput({
      board: ['Kspades', '10spades', '4spades', '7diamonds', '2hearts'] as never,
    });
    const rows = b(input);
    expect(rows).toHaveLength(1);
    expect(rows[0].leak_tags).toContain('nonnut_flush_stackoff');
  });
});

describe('detectLeaks', () => {
  const board = [c('K', s), c('T', s), c('4', s), c('7', d), c('2', h)];

  it('big_bet_fold on a surrendered big investment', () => {
    const tags = detectLeaks({
      netBB: -25,
      invested: 50,
      bigBlind: 2,
      variant: 'nlh',
      holeCards: [c('A', h), c('K', d)],
      board,
      heroActions: [
        { action: 'bet', stage: 'turn', amount: 30 },
        { action: 'fold', stage: 'river' },
      ],
      wentToShowdown: false,
    });
    expect(tags).toContain('big_bet_fold');
  });

  it('preflop_stackoff when 40bb+ went in with no postflop action', () => {
    const tags = detectLeaks({
      netBB: -45,
      invested: 90,
      bigBlind: 2,
      variant: 'nlh',
      holeCards: [c('A', h), c('Q', d)],
      board: null,
      heroActions: [{ action: 'all_in', stage: 'preflop', amount: 90 }],
      wentToShowdown: true,
    });
    expect(tags).toContain('preflop_stackoff');
  });

  it('second nut flush gets its own tag', () => {
    const tags = detectLeaks({
      netBB: -30,
      invested: 60,
      bigBlind: 2,
      variant: 'plo4',
      holeCards: [c('Q', s), c('2', s), c('J', d), c('J', cl)],
      board,
      heroActions: [{ action: 'call', stage: 'river', amount: 40 }],
      wentToShowdown: true,
    });
    expect(tags).toContain('second_nut_flush_stackoff');
    expect(tags).not.toContain('nonnut_flush_stackoff');
  });

  it('wins never carry leak tags', () => {
    const tags = detectLeaks({
      netBB: 40,
      invested: 60,
      bigBlind: 2,
      variant: 'plo6',
      holeCards: [c('9', s), c('6', s), c('A', h), c('J', d)],
      board,
      heroActions: [{ action: 'call', stage: 'river', amount: 40 }],
      wentToShowdown: true,
    });
    /*
     * UPDATED 2026-09-05. The rule is no longer "a win carries nothing", it
     * is "a win carries NO LEAK NAME - only `_won` mirrors".
     *
     * Every situation tag used to fire on losses alone, which left 21 of 23
     * with no denominator: their totals measured how often a shape occurs in
     * big pots, never whether the shape is a mistake. Ranking on that put
     * river_aggr_lost first at -1,941,955bb; with its mirror, river
     * aggression is +609,194bb and profitable in six of seven variants.
     * Acting on the one-sided table would have tightened the horses off a
     * winning line.
     *
     * So the pin is the naming rule, which is what keeps the self-tuner safe:
     * it matches exact loss-side strings and must never see a win.
     */
    for (const t of tags) {
      expect(t, `a winning hand carried the leak name ${t}`).toMatch(/_won$/);
    }
  });
});

/**
 * ═══ THE WIN SIDE OF RIVER AGGRESSION (2026-09-01) ═══
 *
 * MEASURED on 2026-08-31: `river_aggr_lost` carried 1,545 hands and
 * -97,229bb - about five times the whole day's horse net of -19,984bb - and
 * dominated the tag mix of nine of the ten bleeding horses in the audit. It
 * is the single largest line in the report and it could not be acted on,
 * because `detectLeaks` returns early on any winning hand, so the tag exists
 * only on losses. There is no denominator: a horse that bets every river and
 * a horse that value-bets perfectly leave identical evidence, since the 5,277
 * winning hands stored that day carried no tag at all.
 *
 * Capping the river on that number would be tuning against a sample selected
 * for being negative. These tests pin the mirror, and pin that it stays out of
 * the leak machinery.
 */
describe('river aggression is recorded on both outcomes', () => {
  const riverBetLine = [
    { action: 'bet', stage: 'flop', amount: 10 },
    { action: 'bet', stage: 'river', amount: 40 },
  ];

  it('a winning river bet is tagged river_aggr_won', () => {
    const tags = detectLeaks({
      netBB: 60,
      invested: 50,
      bigBlind: 2,
      variant: 'nlh',
      holeCards: [c('A', h), c('K', d)],
      board: [c('K', s), c('T', s), c('4', s), c('7', d), c('2', h)],
      heroActions: riverBetLine,
      wentToShowdown: true,
    });
    expect(tags).toContain('river_aggr_won');
  });

  it('the same line that loses is still tagged river_aggr_lost', () => {
    const tags = detectLeaks({
      netBB: -60,
      invested: 50,
      bigBlind: 2,
      variant: 'nlh',
      holeCards: [c('A', h), c('K', d)],
      board: [c('K', s), c('T', s), c('4', s), c('7', d), c('2', h)],
      heroActions: riverBetLine,
      wentToShowdown: true,
    });
    expect(tags).toContain('river_aggr_lost');
    expect(tags).not.toContain('river_aggr_won');
  });

  it('a win carries the outcome record and NO leak tag', () => {
    // UPDATED 2026-09-05: the early return is GONE, deliberately. A winning
    // hand records its situation under a `_won` name so the losing name has a
    // denominator; what it must never carry is a LEAK name. This spot would
    // trip preflop_stackoff on a loss, so it is the sharpest test of that.
    const tags = detectLeaks({
      netBB: 60,
      invested: 200, // would trip preflop_stackoff on a loss
      bigBlind: 2,
      variant: 'nlh',
      holeCards: [c('A', h), c('K', d)],
      board: [c('K', s), c('T', s), c('4', s), c('7', d), c('2', h)],
      heroActions: [{ action: 'all_in', stage: 'preflop', amount: 400 }],
      wentToShowdown: true,
    });
    expect(tags).not.toContain('preflop_stackoff');
    expect(tags).not.toContain('big_bet_fold');
    // ...and it DOES carry the mirror, which is the whole point.
    expect(tags).toContain('preflop_stackoff_won');
    for (const t of tags) {
      expect(t, `a winning hand carried the leak name ${t}`).toMatch(/_won$/);
    }
  });

  it('a win without river aggression is tagged nothing at all', () => {
    const tags = detectLeaks({
      netBB: 40,
      invested: 20,
      bigBlind: 2,
      variant: 'nlh',
      holeCards: [c('A', h), c('K', d)],
      board: [c('K', s), c('T', s), c('4', s), c('7', d), c('2', h)],
      heroActions: [
        { action: 'bet', stage: 'flop', amount: 10 },
        { action: 'check', stage: 'river' },
      ],
      wentToShowdown: true,
    });
    expect(tags).toEqual([]);
  });

  it('a win that never reached showdown is not river aggression', () => {
    const tags = detectLeaks({
      netBB: 40,
      invested: 20,
      bigBlind: 2,
      variant: 'nlh',
      holeCards: [c('A', h), c('K', d)],
      board: [c('K', s), c('T', s), c('4', s), c('7', d), c('2', h)],
      heroActions: riverBetLine,
      wentToShowdown: false,
    });
    expect(tags).toEqual([]);
  });

  const riverWarLine = [
    { action: 'bet', stage: 'river', amount: 40 },
    { action: 'raise', stage: 'river', amount: 120 },
  ];

  it('a WON river raise war is recorded, so the war tag has a denominator', () => {
    const tags = detectLeaks({
      netBB: 90,
      invested: 160,
      bigBlind: 2,
      variant: 'nlh',
      holeCards: [c('A', h), c('K', d)],
      board: [c('K', s), c('T', s), c('4', s), c('7', d), c('2', h)],
      heroActions: riverWarLine,
      wentToShowdown: true,
    });
    expect(tags).toContain('river_raise_war_won');
    expect(tags).not.toContain('river_raise_war');
  });

  it('the same war that loses is still tagged river_raise_war', () => {
    const tags = detectLeaks({
      netBB: -90,
      invested: 160,
      bigBlind: 2,
      variant: 'nlh',
      holeCards: [c('A', h), c('K', d)],
      board: [c('K', s), c('T', s), c('4', s), c('7', d), c('2', h)],
      heroActions: riverWarLine,
      wentToShowdown: true,
    });
    expect(tags).toContain('river_raise_war');
    expect(tags).not.toContain('river_raise_war_won');
  });

  it('a single winning river bet is NOT a war', () => {
    const tags = detectLeaks({
      netBB: 60,
      invested: 50,
      bigBlind: 2,
      variant: 'nlh',
      holeCards: [c('A', h), c('K', d)],
      board: [c('K', s), c('T', s), c('4', s), c('7', d), c('2', h)],
      heroActions: riverBetLine,
      wentToShowdown: true,
    });
    expect(tags).toContain('river_aggr_won');
    expect(tags).not.toContain('river_raise_war_won');
  });

  it('the self-tuner cannot mistake the win record for a leak', () => {
    // The tuner reads tags by exact name. If river_aggr_won ever appeared in
    // one of those gates, a PROFITABLE river would tighten the horse - the
    // precise inversion this change exists to prevent.
    const tuner = require('node:fs').readFileSync(
      require('node:path').join(__dirname, 'HorseSelfTuner.ts'),
      'utf8'
    );
    expect(tuner).not.toContain('river_aggr_won');
    expect(tuner).not.toContain('river_raise_war_won');
  });
});

/*
 * OMAHA STRAIGHTS ARE CHECKED AGAINST THE FLUSH BOARD (2026-09-13)
 *
 * The Omaha nut-discipline branch used to ask one question about a straight:
 * was it the nut straight. So a horse holding the NUT straight that stacked
 * off into a three-flush board produced NO tag at all - `straightIsNut` was
 * true and nothing else looked at the board. The hold em mirror has always
 * asked `flushPossible` first, and the question matters more in Omaha than
 * anywhere else: four hole cards and three of a suit showing means somebody
 * usually has the flush.
 *
 * The first case below is a real hand from 2026-09-12 that lost 385.2bb and
 * carried an empty tag array.
 */
describe('Omaha straight into a flush board', () => {
  const nutStraightHole = [c('3', h), c('6', h), c('4', s), c('8', h), c('9', d), c('6', s)];

  it('tags the nut straight stacked off into a three-flush board', () => {
    const tags = detectLeaks({
      netBB: -385,
      invested: 770,
      bigBlind: 2,
      variant: 'plo6',
      holeCards: nutStraightHole,
      // three diamonds: 3d, 4d, Jd
      board: [c('5', s), c('3', d), c('7', cl), c('4', d), c('J', d)],
      heroActions: [{ action: 'call', stage: 'river', amount: 300 }],
      wentToShowdown: true,
    });
    expect(tags).toContain('straight_into_flush_stackoff');
    // It is the nut straight, so the older branch must stay silent.
    expect(tags).not.toContain('dominated_straight_stackoff');
  });

  it('leaves the same nut straight alone on a rainbow board', () => {
    const tags = detectLeaks({
      netBB: -385,
      invested: 770,
      bigBlind: 2,
      variant: 'plo6',
      holeCards: nutStraightHole,
      board: [c('5', s), c('3', d), c('7', cl), c('4', h), c('J', cl)],
      heroActions: [{ action: 'call', stage: 'river', amount: 300 }],
      wentToShowdown: true,
    });
    expect(tags).not.toContain('straight_into_flush_stackoff');
    expect(tags).not.toContain('dominated_straight_stackoff');
  });

  it('still tags a dominated straight on a board with no flush', () => {
    const tags = detectLeaks({
      netBB: -120,
      invested: 240,
      bigBlind: 2,
      variant: 'plo6',
      // 2h+6h plays the 6-high straight; 8-high is available to somebody else
      holeCards: [c('2', h), c('6', h), c('9', cl), c('J', h), c('Q', s), c('K', d)],
      board: [c('5', s), c('3', d), c('7', cl), c('4', h), c('J', cl)],
      heroActions: [{ action: 'call', stage: 'river', amount: 100 }],
      wentToShowdown: true,
    });
    expect(tags).toContain('dominated_straight_stackoff');
  });
});

/**
 * THE NUT TAGS READ THE BOARD HERO COMMITTED ON (2026-12-25)
 *
 * The first two cases are real hands of 2026-12-24 that got the stack in on
 * the turn with the nut straight and were tagged for the river card.
 */
describe('nut-discipline tags are judged on the commitment board', () => {
  const NUT_TAGS = [
    'nonnut_flush_stackoff',
    'second_nut_flush_stackoff',
    'straight_into_flush_stackoff',
    'dominated_straight_stackoff',
    'nonnut_straight_stackoff',
    'underfull_stackoff',
  ];
  const nutTags = (
    variant: string,
    holeCards: Card[],
    board: Card[],
    heroActions: Array<{ action: string; stage: string; amount?: number }>
  ): string[] =>
    detectLeaks({
      netBB: -300,
      invested: 600,
      bigBlind: 2,
      variant,
      holeCards,
      board,
      heroActions,
      wentToShowdown: true,
    }).filter((t) => NUT_TAGS.includes(t));

  const turnJam = [{ action: 'all_in', stage: 'turn', amount: 500 }];
  const riverCall = [{ action: 'call', stage: 'river', amount: 500 }];

  // Review 4344771: T9 on 8-J-4-Q is the nut straight; the river K brings AT.
  const hole4344771 = [c('K', cl), c('T', cl), c('9', h), c('7', h)];
  const board4344771 = [c('8', s), c('J', cl), c('4', h), c('Q', h), c('K', s)];
  // Review 4344195: 54 on 3-Q-6-7 is the nut straight; the river brings a third heart.
  const hole4344195 = [c('Q', cl), c('5', cl), c('4', s), c('7', h), c('8', cl)];
  const board4344195 = [c('3', h), c('Q', h), c('6', d), c('7', cl), c('J', h)];

  it('does not tag a turn stack-off with the nut straight for the river card (Omaha)', () => {
    expect(nutTags('plo4', hole4344771, board4344771, turnJam)).toEqual([]);
    expect(nutTags('plo5', hole4344195, board4344195, turnJam)).toEqual([]);
  });

  it('still tags the same hands when the river itself was paid', () => {
    expect(nutTags('plo4', hole4344771, board4344771, riverCall)).toEqual([
      'dominated_straight_stackoff',
    ]);
    expect(nutTags('plo5', hole4344195, board4344195, riverCall)).toEqual([
      'straight_into_flush_stackoff',
    ]);
  });

  it('still tags a turn stack-off that was already dominated on the turn', () => {
    const board = [c('K', s), c('T', s), c('4', s), c('7', d), c('2', h)];
    expect(nutTags('plo4', [c('9', s), c('6', s), c('A', h), c('J', d)], board, turnJam)).toEqual([
      'nonnut_flush_stackoff',
    ]);
  });

  it('gives a preflop all-in no made-hand tag', () => {
    const board = [c('K', s), c('T', s), c('4', s), c('7', d), c('2', h)];
    const jam = [{ action: 'all_in', stage: 'preflop', amount: 600 }];
    expect(nutTags('plo4', [c('9', s), c('6', s), c('A', h), c('J', d)], board, jam)).toEqual([]);
    expect(nutTags('nlh', [c('9', s), c('6', s)], board, jam)).toEqual([]);
  });

  it('reads the hold em mirror the same way', () => {
    // 98 on 7-6-5 is the nut straight until the third heart on the river.
    const hole = [c('9', s), c('8', d)];
    const board = [c('7', h), c('6', h), c('5', cl), c('2', s), c('K', h)];
    expect(nutTags('nlh', hole, board, turnJam)).toEqual([]);
    expect(nutTags('nlh', hole, board, riverCall)).toEqual(['straight_into_flush_stackoff']);
  });
});

/**
 * A KICKER NOBODY CAN BEAT IS NOT WEAK (2026-12-26)
 *
 * Review 4363993 (2026-12-25): AK on A-T-2-9-A lost to a full house and was
 * tagged for a weak kicker. With trip aces a king is the best kicker there is.
 */
describe('weak_kicker_trips_stackoff needs a kicker that can be beaten', () => {
  const tagged = (holeCards: Card[], board: Card[]): boolean =>
    detectLeaks({
      netBB: -300,
      invested: 600,
      bigBlind: 2,
      variant: 'nlh',
      holeCards,
      board,
      heroActions: [{ action: 'call', stage: 'river', amount: 500 }],
      wentToShowdown: true,
    }).includes('weak_kicker_trips_stackoff');

  const tripAces = [c('A', cl), c('T', h), c('2', d), c('9', cl), c('A', d)];

  it('does not tag trip aces with a king', () => {
    expect(tagged([c('K', s), c('A', h)], tripAces)).toBe(false);
  });

  it('still tags trip aces with a queen, which a king beats', () => {
    expect(tagged([c('Q', s), c('A', h)], tripAces)).toBe(true);
  });

  it('does not tag a queen when the king is on the board and would be a full house', () => {
    const board = [c('A', cl), c('K', h), c('2', d), c('9', cl), c('A', d)];
    expect(tagged([c('Q', s), c('A', h)], board)).toBe(false);
    expect(tagged([c('J', s), c('A', h)], board)).toBe(true);
  });

  it('keeps the ace safe and the hands the detector was written for', () => {
    const board = [c('2', cl), c('T', h), c('T', d), c('5', cl), c('J', d)];
    expect(tagged([c('A', s), c('T', s)], board)).toBe(false);
    expect(tagged([c('Q', s), c('T', s)], board)).toBe(true);
    // Review 4355445 (2026-12-25): J9 on 5-J-J-2-T.
    const jacks = [c('5', cl), c('J', s), c('J', d), c('2', s), c('T', s)];
    expect(tagged([c('9', h), c('J', cl)], jacks)).toBe(true);
  });
});

describe('V87 Hold em cash and tournament leak detectors', () => {
  const dryBoard = [c('K', s), c('9', d), c('4', cl), c('7', h), c('2', s)];

  it('flags nlh_deep_onepair_stackoff on >= 120bb postflop bare one-pair stackoff and mirrors _won', () => {
    const lost = detectLeaks({
      netBB: -150,
      invested: 300,
      bigBlind: 2,
      variant: 'nlh',
      holeCards: [c('K', h), c('Q', d)],
      board: dryBoard,
      heroActions: [
        { action: 'raise', stage: 'preflop', amount: 6, isFullRaise: true },
        { action: 'bet', stage: 'flop', amount: 12 },
        { action: 'call', stage: 'turn', amount: 50 },
        { action: 'all_in', stage: 'river', amount: 232 },
      ],
      wentToShowdown: true,
    });
    expect(lost).toContain('nlh_deep_onepair_stackoff');

    const won = detectLeaks({
      netBB: 150,
      invested: 300,
      bigBlind: 2,
      variant: 'nlh',
      holeCards: [c('K', h), c('Q', d)],
      board: dryBoard,
      heroActions: [
        { action: 'raise', stage: 'preflop', amount: 6, isFullRaise: true },
        { action: 'bet', stage: 'flop', amount: 12 },
        { action: 'call', stage: 'turn', amount: 50 },
        { action: 'all_in', stage: 'river', amount: 232 },
      ],
      wentToShowdown: true,
    });
    expect(won).toContain('nlh_deep_onepair_stackoff_won');
    expect(won).not.toContain('nlh_deep_onepair_stackoff');

    // Two pair or better is NOT bare one pair.
    const twoPair = detectLeaks({
      netBB: -150,
      invested: 300,
      bigBlind: 2,
      variant: 'nlh',
      holeCards: [c('K', h), c('9', h)],
      board: dryBoard,
      heroActions: [
        { action: 'raise', stage: 'preflop', amount: 6, isFullRaise: true },
        { action: 'all_in', stage: 'river', amount: 294 },
      ],
      wentToShowdown: true,
    });
    expect(twoPair).not.toContain('nlh_deep_onepair_stackoff');
  });

  it('flags nlh_passive_oop_coldcall_bleed on OOP cold-call + flop check-fold and skips IP flats', () => {
    const oopTags = detectLeaks({
      netBB: -3.5,
      invested: 7,
      bigBlind: 2,
      variant: 'nlh',
      position: 'SB',
      holeCards: [c('Q', h), c('T', d)],
      board: dryBoard.slice(0, 3),
      heroActions: [
        { action: 'call', stage: 'preflop', amount: 6 },
        { action: 'check', stage: 'flop' },
        { action: 'fold', stage: 'flop' },
      ],
      wentToShowdown: false,
    });
    expect(oopTags).toContain('nlh_passive_oop_coldcall_bleed');

    const ipTags = detectLeaks({
      netBB: -3.5,
      invested: 7,
      bigBlind: 2,
      variant: 'nlh',
      position: 'BTN',
      holeCards: [c('Q', h), c('T', d)],
      board: dryBoard.slice(0, 3),
      heroActions: [
        { action: 'call', stage: 'preflop', amount: 6 },
        { action: 'check', stage: 'flop' },
        { action: 'fold', stage: 'flop' },
      ],
      wentToShowdown: false,
    });
    expect(ipTags).not.toContain('nlh_passive_oop_coldcall_bleed');
  });

  it('flags nlh_ep_limp_passivity on weak non-trap open-limps or EP limp-folds to <=5bb iso, while sparing QQ+ traps and defended 54s-T9s', () => {
    const weakLimp = detectLeaks({
      netBB: -25,
      invested: 50,
      bigBlind: 2,
      variant: 'nlh',
      position: 'early',
      holeCards: [c('K', h), c('8', d)],
      board: dryBoard,
      heroActions: [
        { action: 'call', stage: 'preflop', amount: 2 },
        { action: 'call', stage: 'flop', amount: 16 },
        { action: 'call', stage: 'turn', amount: 32 },
      ],
      wentToShowdown: true,
    });
    expect(weakLimp).toContain('nlh_ep_limp_passivity');

    const epSmallIsoFold = detectLeaks({
      netBB: -1,
      invested: 2,
      bigBlind: 2,
      variant: 'nlh',
      position: 'early',
      isoRaiseBB: 4,
      holeCards: [c('7', h), c('6', h)],
      board: null,
      heroActions: [
        { action: 'call', stage: 'preflop', amount: 2 },
        { action: 'fold', stage: 'preflop' },
      ],
      wentToShowdown: false,
    });
    expect(epSmallIsoFold).toContain('nlh_ep_limp_passivity');

    const defendedSuitedConnector = detectLeaks({
      netBB: -22,
      invested: 44,
      bigBlind: 2,
      variant: 'nlh',
      position: 'early',
      holeCards: [c('7', h), c('6', h)],
      board: dryBoard,
      heroActions: [
        { action: 'call', stage: 'preflop', amount: 2 },
        { action: 'call', stage: 'preflop', amount: 6 },
        { action: 'call', stage: 'flop', amount: 36 },
      ],
      wentToShowdown: true,
    });
    expect(defendedSuitedConnector).not.toContain('nlh_ep_limp_passivity');

    const trapQueens = detectLeaks({
      netBB: -30,
      invested: 60,
      bigBlind: 2,
      variant: 'nlh',
      position: 'early',
      holeCards: [c('Q', s), c('Q', h)],
      board: dryBoard,
      heroActions: [
        { action: 'call', stage: 'preflop', amount: 2 },
        { action: 'call', stage: 'flop', amount: 20 },
        { action: 'call', stage: 'river', amount: 38 },
      ],
      wentToShowdown: true,
    });
    expect(trapQueens).not.toContain('nlh_ep_limp_passivity');
  });

  it('flags nlh_bubble_covered_calloff on covered tournament bubble/pay-jump call-offs with bare one-pair or non-premium preflop', () => {
    const postflopBust = detectLeaks({
      netBB: -28,
      invested: 56,
      bigBlind: 2,
      variant: 'nlh',
      format: 'tournament',
      nearBubbleOrPayJump: true,
      coveredStack: true,
      holeCards: [c('K', d), c('J', cl)],
      board: dryBoard,
      heroActions: [
        { action: 'call', stage: 'preflop', amount: 4 },
        { action: 'all_in', stage: 'river', amount: 52 },
      ],
      wentToShowdown: true,
    });
    expect(postflopBust).toContain('nlh_bubble_covered_calloff');

    const preflopNonPremiumBust = detectLeaks({
      netBB: -22,
      invested: 44,
      bigBlind: 2,
      variant: 'nlh',
      format: 'tournament',
      tournamentStage: 'bubble',
      coveredStack: true,
      holeCards: [c('A', h), c('J', d)],
      board: dryBoard,
      heroActions: [{ action: 'all_in', stage: 'preflop', amount: 44 }],
      wentToShowdown: true,
    });
    expect(preflopNonPremiumBust).toContain('nlh_bubble_covered_calloff');

    const preflopAcesCalloff = detectLeaks({
      netBB: -22,
      invested: 44,
      bigBlind: 2,
      variant: 'nlh',
      format: 'tournament',
      tournamentStage: 'bubble',
      coveredStack: true,
      holeCards: [c('A', h), c('A', d)],
      board: dryBoard,
      heroActions: [{ action: 'all_in', stage: 'preflop', amount: 44 }],
      wentToShowdown: true,
    });
    expect(preflopAcesCalloff).not.toContain('nlh_bubble_covered_calloff');
  });
});
