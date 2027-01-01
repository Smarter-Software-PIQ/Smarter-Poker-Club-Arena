/**
 * What a Player Management card says about right now (2026-12-31): the pure
 * readings in src/lib/rosterLiveView.ts. An unknown figure is never a zero.
 */
import { describe, expect, it } from 'vitest';
import type { LiveSeat } from '../../src/lib/clubLiveSeats';
import type { MemberLocation } from '../../src/lib/memberLocation';
import {
  IDLE_AFTER_SECONDS,
  LIVE_FILTER_LABEL,
  SESSION_SORT_LABEL,
  bigBlindResult,
  bigBlindResultText,
  cashRollup,
  filterByLive,
  idleLabel,
  isIdle,
  liveFilterCounts,
  locationLine,
  matchesLiveFilter,
  memberSessionResult,
  orderBySessionResult,
  PAGE_NOT_REPORTED,
  pageNotReported,
  readsWholeClubLocations,
  resultTone,
  seenParts,
  seenWithLastLocation,
  sessionNet,
  watchedTable,
  type LiveFilterState,
} from '../../src/lib/rosterLiveView';

const seat = (extra: Partial<LiveSeat> = {}): LiveSeat => ({
  user_id: 'u',
  table_id: 't',
  tournament_id: null,
  name: 'PLO Madness',
  stakes: '0.50/1',
  is_tournament: false,
  alias: 'U',
  username: 'u',
  avatar_url: null,
  ...extra,
});
const event = (extra: Partial<LiveSeat> = {}) =>
  seat({ tournament_id: 'ev', is_tournament: true, ...extra });
const where = (extra: Partial<MemberLocation> = {}): MemberLocation => ({
  label: 'World Hub \u00b7 Trivia',
  area: 'World Hub',
  page: 'Trivia',
  detail: null,
  tableId: null,
  tableName: null,
  idleSeconds: 0,
  online: true,
  seenAt: 0,
  ...extra,
});

describe('a cash seat in big blinds', () => {
  it('divides the session result by the big blind, to one decimal', () => {
    expect(sessionNet(seat({ stack: 434.5, buyIn: 400 }))).toBe(34.5);
    expect(bigBlindResult(seat({ stack: 434.5, buyIn: 400, bigBlind: 1 }))).toBe(34.5);
    expect(bigBlindResult(seat({ stack: 126.4, buyIn: 400, bigBlind: 2 }))).toBe(-136.8);
    expect(bigBlindResult(seat({ stack: 918.5, buyIn: 1000, bigBlind: 5 }))).toBe(-16.3);
  });
  it('is unknown without a stack, an In For or a big blind', () => {
    expect(bigBlindResult(seat({ stack: 10, buyIn: 10 }))).toBeUndefined();
    expect(bigBlindResult(seat({ stack: 10, bigBlind: 1 }))).toBeUndefined();
    expect(bigBlindResult(seat({ stack: 10, buyIn: 10, bigBlind: 0 }))).toBeUndefined();
  });
  it('prints with a sign, grouping and the unit, and a dash when unknown', () => {
    expect(bigBlindResultText(34.5)).toBe('+34.5 BB');
    expect(bigBlindResultText(-1136.8)).toBe('-1,136.8 BB');
    expect(bigBlindResultText(0)).toBe('0.0 BB');
    expect(bigBlindResultText(undefined)).toBe('-');
    expect([resultTone(1), resultTone(-1), resultTone(0), resultTone(undefined)]).toEqual([
      'up',
      'down',
      undefined,
      undefined,
    ]);
  });
});

describe('the roll-up of a member on several cash tables', () => {
  const a = seat({ table_id: 'a', stack: 512.25, buyIn: 400 });
  const b = seat({ table_id: 'b', stack: 918.5, buyIn: 1000 });
  it('totals the stack, the In For and the result', () => {
    expect(cashRollup([a, b])).toEqual({ tables: 2, stack: 1430.75, inFor: 1400, result: 30.75 });
  });
  it('needs two cash tables; a tournament seat is not club chips', () => {
    expect(cashRollup([a])).toBeNull();
    expect(cashRollup([a, event({ stack: 48200 })])).toBeNull();
    expect(cashRollup([a, b, event({ stack: 48200 })])?.tables).toBe(2);
  });
  it('is not shown unless every table carries both figures', () => {
    // A diamond cash table has no In For: the parser leaves it unknown.
    expect(cashRollup([a, seat({ table_id: 'd', stack: 50 })])).toBeNull();
    expect(cashRollup([a, seat({ table_id: 'd', buyIn: 50 })])).toBeNull();
  });
});

describe('the location strip line', () => {
  it('prints area, page and detail with the middle dot', () => {
    expect(locationLine(where())).toBe('World Hub \u00b7 Trivia');
    expect(locationLine(where({ detail: '1v1 Match' }))).toBe(
      'World Hub \u00b7 Trivia \u00b7 1v1 Match'
    );
  });
  it('names the table a member is watching, with its stakes', () => {
    const watching = where({
      area: 'Club Arena',
      page: 'Watching A Table',
      tableId: 't-2',
      tableName: 'PLO Madness \u00b7 0.50/1',
    });
    expect(watchedTable(watching)).toBe('PLO Madness \u00b7 0.50/1');
    expect(locationLine(watching)).toBe('Watching PLO Madness \u00b7 0.50/1');
  });
  it('stays a plain line without a named table', () => {
    const unnamed = where({ area: 'Club Arena', page: 'Watching A Table' });
    expect(watchedTable(unnamed)).toBeNull();
    expect(locationLine(unnamed)).toBe('Club Arena \u00b7 Watching A Table');
    // A table on another page is not a watched table.
    expect(watchedTable(where({ tableId: 't', tableName: 'X' }))).toBeNull();
  });
  it('reads Idle from three minutes without input', () => {
    expect(IDLE_AFTER_SECONDS).toBe(180);
    expect(isIdle(where({ idleSeconds: 179 }))).toBe(false);
    expect(isIdle(where({ idleSeconds: 180 }))).toBe(true);
    expect(idleLabel(260)).toBe('Idle 4m');
    expect(idleLabel(3_900)).toBe('Idle 1h 05m');
  });
  it("adds an offline member's last page to the Seen line", () => {
    expect(seenWithLastLocation('Seen 5 Mins Ago', where({ page: 'Cashier', online: false }))).toBe(
      'Seen 5 Mins Ago \u00b7 Cashier'
    );
    expect(seenParts('Seen 5 Mins Ago', undefined)).toEqual(['Seen 5 Mins Ago']);
    expect(seenParts('', where())).toEqual([]);
  });
});

const states = new Map<string, LiveFilterState>([
  ['cash-up', { seated: true, online: true, tables: [seat({ stack: 150, buyIn: 100 })] }],
  ['cash-down', { seated: true, online: true, tables: [seat({ stack: 20, buyIn: 100 })] }],
  ['cash-unknown', { seated: true, online: true, tables: [seat()] }],
  ['event', { seated: true, online: true, tables: [event()] }],
  ['both', { seated: true, online: true, tables: [event(), seat({ stack: 90, buyIn: 100 })] }],
  ['browsing', { seated: false, online: true, tables: [] }],
  ['offline', { seated: false, online: false, tables: [] }],
]);
const rows = [...states.keys(), 'unlisted'].map((user_id) => ({ user_id }));
const attention = new Map([
  ['cash-down', 'stuck'],
  ['browsing', 'cashier_empty'],
  // Sitting down is routine: tagged on the card, never counted or kept.
  ['cash-unknown', 'just_sat'],
  ['event', 'just_sat'],
]);

describe('the live filter keys', () => {
  it('carry the four labels', () => {
    expect(LIVE_FILTER_LABEL).toEqual({
      cash: 'At Cash',
      tournaments: 'In Tournaments',
      browsing: 'Browsing',
      attention: 'Needs Attention',
    });
  });
  it('count the loaded members each key keeps', () => {
    expect(liveFilterCounts(rows, states, attention)).toEqual({
      cash: 4,
      tournaments: 2,
      browsing: 1,
      attention: 2,
    });
  });
  it('filter what is loaded and clear with no key', () => {
    const ids = (filter: Parameters<typeof filterByLive>[1]) =>
      filterByLive(rows, filter, states, attention).map((row) => row.user_id);
    expect(ids('cash')).toEqual(['cash-up', 'cash-down', 'cash-unknown', 'both']);
    expect(ids('tournaments')).toEqual(['event', 'both']);
    expect(ids('browsing')).toEqual(['browsing']);
    expect(ids('attention')).toEqual(['cash-down', 'browsing']);
    expect(filterByLive(rows, null, states, attention)).toBe(rows);
  });
  it('keeps a member who just sat when another tag needs a look', () => {
    const both = new Map([['cash-down', 'stuck,just_sat']]);
    expect(liveFilterCounts(rows, states, both).attention).toBe(1);
  });
  it('never counts a member with no live state as browsing', () => {
    expect(matchesLiveFilter('browsing', undefined, false)).toBe(false);
    expect(matchesLiveFilter('attention', undefined, true)).toBe(true);
  });
});

describe('the session sort', () => {
  it('carries the two labels', () => {
    expect(SESSION_SORT_LABEL).toEqual({ loss: 'Biggest Loss', win: 'Biggest Win' });
  });
  it("sums a member's known cash results", () => {
    expect(
      memberSessionResult([seat({ stack: 150, buyIn: 100 }), seat({ stack: 20, buyIn: 100 })])
    ).toBe(-30);
    expect(memberSessionResult([seat(), event({ stack: 9 })])).toBeUndefined();
  });
  it('puts seated cash players with a known result first, then the order they came in', () => {
    const order = (sort: 'loss' | 'win') =>
      orderBySessionResult(rows, states, sort).map((row) => row.user_id);
    expect(order('loss')).toEqual([
      'cash-down',
      'both',
      'cash-up',
      'cash-unknown',
      'event',
      'browsing',
      'offline',
      'unlisted',
    ]);
    expect(order('win')).toEqual([
      'cash-up',
      'both',
      'cash-down',
      'cash-unknown',
      'event',
      'browsing',
      'offline',
      'unlisted',
    ]);
  });
});

describe('an online member with no page on record', () => {
  const member = {
    locationsShown: true,
    wholeClub: true,
    seated: false,
    online: true,
    location: undefined as MemberLocation | undefined,
  };
  it('reads Page Not Reported Yet for the viewer who is listed the whole club', () => {
    expect(PAGE_NOT_REPORTED).toBe('Page Not Reported Yet');
    expect(pageNotReported(member)).toBe(true);
  });
  it('is never shown when the club switch is off', () => {
    expect(pageNotReported({ ...member, locationsShown: false })).toBe(false);
  });
  it('is never shown for an offline or a seated member', () => {
    expect(pageNotReported({ ...member, online: false })).toBe(false);
    expect(pageNotReported({ ...member, seated: true })).toBe(false);
  });
  it('is never shown for a member with any report on record, current or stale', () => {
    expect(pageNotReported({ ...member, location: where() })).toBe(false);
    expect(pageNotReported({ ...member, location: where({ online: false }) })).toBe(false);
  });
  it('is never shown to a viewer who is listed only a downline', () => {
    expect(pageNotReported({ ...member, wholeClub: false })).toBe(false);
    expect(readsWholeClubLocations('owner')).toBe(true);
    for (const role of ['co_owner', 'admin', 'super_agent', 'agent', 'sub_agent', 'player', null])
      expect(readsWholeClubLocations(role)).toBe(false);
  });
});
