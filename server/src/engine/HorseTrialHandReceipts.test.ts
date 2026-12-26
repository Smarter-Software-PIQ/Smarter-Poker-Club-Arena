/**
 * THE TRIAL'S ONE ROW PER HAND (2026-12-03, HorseTrialHandReceipts.ts; one row since 2026-12-25): the hand's first
 * decision whose verdict differs between the option's two states and nothing else; the outcome is the Horses' summed net
 * from it when a person was still in, the deciding Horse's own net when only Horses were; all-in luck removed from the
 * hand's own facts; a Horse-only hand writes its row; a malformed receipt is dropped.
 */
import { describe, expect, it } from 'vitest';
import {
  noteHandTrialReceipt,
  trialNodeOf,
  trialReceiptAfterSecondLook,
  trialReceiptFrom,
  trialReceiptRows,
  trialStateActedOn,
  type HandTrialReceipt,
  type TrialNode,
} from './HorseTrialHandReceipts.js';

const HAND = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const R = {
  trialId: '11111111-2222-4333-8444-555555555555',
  option: 'omahaOpenerFacingThreeBetRealisedPrice',
  arm: 'on' as const,
  treated: true,
  game: 'plo5' as const,
  before: 'call' as const,
  after: 'fold' as const,
  sizeChanged: false,
  applied: true,
  unread: false,
};
const node = (over: Partial<TrialNode> = {}): TrialNode => ({
  actionOrdinal: 7,
  horseInvestedBefore: 12,
  decidingUserId: 'h1',
  ownInvestedBefore: 5,
  personLive: true,
  ...over,
});
const noted = (...pairs: Array<[unknown, TrialNode | null]>): HandTrialReceipt[] => {
  const list: HandTrialReceipt[] = [];
  for (const [r, n] of pairs) noteHandTrialReceipt(list, r, n);
  return list;
};
const fact = (user_id: string, net: number, ev_net = net, runout = false) => ({
  user_id,
  net,
  ev_net,
  all_in_equity_owed: runout,
  all_in_equity: runout ? 0.5 : null,
  ev_returned: runout ? 1 : null,
});
const hand = (over: Record<string, unknown> = {}) => ({
  paid: [
    { userId: 'h1', amount: 30 },
    { userId: 'p1', amount: 70 },
  ],
  contributions: new Map([
    ['h1', 30],
    ['h2', 20],
    ['p1', 50],
  ]),
  roster: [
    { userId: 'h1', isHorse: true },
    { userId: 'h2', isHorse: true },
    { userId: 'p1', isHorse: false },
  ],
  facts: [fact('h1', 0), fact('h2', -20), fact('p1', 20)],
  bigBlind: 2,
  ...over,
});

describe('one row per hand: the first changed decision', () => {
  it('unchanged and unread decisions before it, and every changed one after it, leave no row', () => {
    const same = { ...R, after: 'call' as const, applied: false };
    const list = noted(
      [same, node({ actionOrdinal: 1 })],
      [{ ...R, unread: true, applied: false }, node({ actionOrdinal: 2 })],
      [R, node({ actionOrdinal: 7 })],
      [R, node({ actionOrdinal: 9, decidingUserId: 'h2' })],
      [{ ...same, sizeChanged: true }, node({ actionOrdinal: 11 })]
    );
    expect(list.map((r) => r.actionOrdinal)).toEqual([7]);
    expect(trialReceiptRows(HAND, list, hand())).toHaveLength(1);
  });
  it('a hand the option never changes writes nothing, however many decisions were in the trial', () => {
    const same = { ...R, after: 'call' as const, applied: false };
    expect(noted([same, node()], [same, node({ actionOrdinal: 8 })])).toEqual([]);
  });
  it('a size change of one kind is a change', () => {
    expect(noted([{ ...R, before: 'bet', after: 'bet', sizeChanged: true }, node()])).toHaveLength(
      1
    );
  });
});

describe('the outcome', () => {
  it('a person still in: the Horses were paid 30 and put in 50, 12 of it before: -20 + 12 = -8', () => {
    expect(trialReceiptRows(HAND, noted([R, node()]), hand())).toEqual([
      {
        hand_id: HAND,
        trial_id: R.trialId,
        option: R.option,
        arm: 'on',
        game: 'plo5',
        ground: 'person',
        action_ordinal: 7,
        verdict_before: 'call',
        verdict_after: 'fold',
        size_changed: false,
        applied: true,
        unread: false,
        from_node_chips: -8,
        luck_free_chips: -8,
        luck_removed: true,
        big_blind: 2,
      },
    ]);
  });
  it('only Horses left: the deciding Horse alone, never the sum (which is zero but for the rake)', () => {
    const rows = trialReceiptRows(HAND, noted([R, node({ personLive: false })]), hand());
    expect(rows[0]).toMatchObject({ ground: 'horse', from_node_chips: 5, luck_free_chips: 5 });
  });
  it('a hand no person was dealt into writes its row', () => {
    const only = hand({
      paid: [{ userId: 'h2', amount: 48 }],
      contributions: new Map([
        ['h1', 30],
        ['h2', 20],
      ]),
      roster: [
        { userId: 'h1', isHorse: true },
        { userId: 'h2', isHorse: true },
      ],
      facts: [fact('h1', -30), fact('h2', 28)],
    });
    expect(trialReceiptRows(HAND, noted([R, node({ personLive: false })]), only)[0]).toMatchObject({
      ground: 'horse',
      from_node_chips: -25,
    });
  });
  it('an all-in lost at 50% counts what the money was worth when it went in, not the card that came', () => {
    const facts = [fact('h1', -30, 1, true), fact('h2', -20), fact('p1', 50, 19, true)];
    expect(trialReceiptRows(HAND, noted([R, node()]), hand({ facts }))[0]).toMatchObject({
      from_node_chips: -8,
      luck_free_chips: 23,
      luck_removed: true,
    });
  });
  it('a Horse that folded without a chip in has no fact, and the luck is still removed', () => {
    const roster = [...hand().roster, { userId: 'h3', isHorse: true }];
    const facts = [fact('h1', -30, 1, true), fact('h2', -20), fact('p1', 50, 19, true)];
    expect(trialReceiptRows(HAND, noted([R, node()]), hand({ roster, facts }))[0]).toMatchObject({
      luck_free_chips: 23,
      luck_removed: true,
    });
  });
  it('an all-in whose equity was not recorded, or no facts, keeps its plain net and says so', () => {
    const owed = { ...fact('h1', 0), all_in_equity_owed: true };
    for (const facts of [
      [owed, fact('h2', -20)],
      [fact('h1', 0)],
      [{ ...fact('h1', 0, 4, true), ev_returned: null }, fact('h2', -20)],
      undefined,
      null,
      'x',
      [null, 7],
    ])
      expect(trialReceiptRows(HAND, noted([R, node()]), hand({ facts }))[0]).toMatchObject({
        from_node_chips: -8,
        luck_free_chips: -8,
        luck_removed: false,
      });
  });
});

describe('the node', () => {
  const players = [
    { user_id: 'h1', totalInvested: 5, is_folded: false },
    { user_id: 'h2', totalInvested: 7, is_folded: true },
    { user_id: 'p1', totalInvested: 9, is_folded: true },
  ];
  const horses = new Set(['h1', 'h2']);
  it('reads the chips in and whether a person is still in the hand', () => {
    expect(trialNodeOf('h1', 4, players, horses)).toEqual({
      actionOrdinal: 4,
      horseInvestedBefore: 12,
      decidingUserId: 'h1',
      ownInvestedBefore: 5,
      personLive: false,
    });
    const live = players.map((p) => (p.user_id === 'p1' ? { ...p, is_folded: false } : p));
    expect(trialNodeOf('h1', 4, live, horses)?.personLive).toBe(true);
  });
  it('a person sitting out with nothing in the pot is not in the hand', () => {
    const out = [
      ...players,
      { user_id: 'p2', totalInvested: 0, is_folded: false, is_sitting_out: true },
    ];
    expect(trialNodeOf('h1', 4, out, horses)?.personLive).toBe(false);
  });
  it('a deciding seat that is not in the hand has no node', () => {
    expect(trialNodeOf('h9', 4, players, horses)).toBeNull();
  });
});

describe('two looks at one decision leave one receipt, by a rule that is the same in every hand', () => {
  const same = { ...R, after: 'call' as const, applied: false };
  const treated = (r: typeof R | typeof same) => ({ ...r, treated: true });
  const untreated = (r: typeof R | typeof same) => ({
    ...r,
    treated: false,
    arm: 'off' as const,
    applied: false,
  });
  it('the first look the option changed is kept, else the second, replaced or not', () => {
    const deep = { ...R, before: 'fold' as const, after: 'allin' as const };
    for (const side of [treated, untreated])
      for (const replaced of [true, false]) {
        const kinds = (f: typeof R | typeof same, d: unknown) => {
          const r = trialReceiptAfterSecondLook(side(f), d, replaced)!;
          return `${r.before}>${r.after}`;
        };
        expect(kinds(R, side(deep as never))).toBe('call>fold');
        expect(kinds(same, side(deep as never))).toBe('fold>allin');
        expect(kinds(same, side(same))).toBe('call>call');
        expect(kinds(R, undefined)).toBe('call>fold');
      }
  });
  it('applied is what the Horse acted on: the second look when it replaced the first', () => {
    const applied = (f: unknown, d: unknown, replaced: boolean) =>
      trialReceiptAfterSecondLook(f, d, replaced)!.applied;
    expect(applied(treated(same), treated(R), true)).toBe(true);
    expect(applied(treated(same), treated(R), false)).toBe(false);
    expect(applied(treated(R), treated({ ...R, applied: false }), true)).toBe(false);
    expect(applied(treated(R), undefined, true)).toBe(false);
    expect(applied(treated(R), undefined, false)).toBe(true);
  });
  it('a trial that is not the same at both looks, or no first receipt, adds nothing', () => {
    const other = { ...R, trialId: '99999999-2222-4333-8444-555555555555' };
    expect(trialReceiptAfterSecondLook(treated(same), other, true)).toMatchObject({
      after: 'call',
      applied: false,
    });
    expect(trialReceiptAfterSecondLook(undefined, R, true)).toBeUndefined();
  });
});

describe('closed and total', () => {
  it('a malformed receipt or node is dropped; a receipt carries nothing but its closed fields', () => {
    expect(
      noted(
        [{ ...R, arm: 'maybe' }, node()],
        [{ ...R, treated: false }, node()],
        [{ ...R, game: 'plo6' }, node()],
        [R, node({ actionOrdinal: -1 })],
        [R, node({ ownInvestedBefore: Number.NaN })],
        [R, null],
        [undefined, node()]
      )
    ).toEqual([]);
    expect(Object.keys(trialReceiptFrom({ ...R, holeCards: ['As', 'Kd'] })!).sort()).toEqual(
      Object.keys(R).sort()
    );
  });
  it('a reader on the main thread learns the state the Horse acted on, in both directions', () => {
    expect(trialStateActedOn(R, R.option)).toBe('on');
    expect(trialStateActedOn({ ...R, arm: 'off' }, R.option)).toBe('off');
    expect(trialStateActedOn({ ...R, applied: false }, R.option)).toBeNull();
    expect(trialStateActedOn(R, 'another')).toBeNull();
    expect(trialStateActedOn(null, R.option)).toBeNull();
  });
});
