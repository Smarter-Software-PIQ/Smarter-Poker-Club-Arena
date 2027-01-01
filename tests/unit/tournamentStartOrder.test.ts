import { describe, expect, it } from 'vitest';
import {
  compareTournamentEntriesByStart,
  compareTournamentEntriesTieBreak,
  compareTournamentStartOrder,
  sortTournamentsByStart,
  tournamentStartOrderKey,
  type TournamentStartOrderEntry,
  type TournamentStartOrderRow,
} from '../../src/lib/tournamentStartOrder';

const NOW = Date.parse('2027-01-01T18:00:00Z');
const MINUTE = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

function scheduled(id: string, startsInMin: number, extra: Partial<TournamentStartOrderRow> = {}) {
  return {
    id,
    name: id,
    status: 'REGISTERING',
    start_time: iso(NOW + startsInMin * MINUTE),
    buy_in_amount: 10,
    buy_in_fee: 1,
    ...extra,
  } as TournamentStartOrderRow & { id: string };
}

/** Running since `agoMin`, with a 60 minute late registration clock. */
function running(id: string, agoMin: number, extra: Partial<TournamentStartOrderRow> = {}) {
  return scheduled(id, -agoMin, {
    status: 'RUNNING',
    started_at: iso(NOW - agoMin * MINUTE),
    current_level: 1,
    late_reg_levels: 0,
    late_reg_mins: 60,
    prize_pool_finalized: false,
    ...extra,
  });
}

const ids = (rows: readonly { id?: string | null }[]) => rows.map((row) => row.id);

/** Every ordering of a short list, to prove the result never depends on arrival order. */
function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
      item,
      ...rest,
    ])
  );
}

describe('the one start order of every tournament list (owner 2027-01-01)', () => {
  it('keeps late registration on top, then goes strictly by start time', () => {
    const rows = [
      scheduled('tonight-9pm', 540),
      scheduled('in-5-min', 5),
      running('late-reg-started-10m-ago', 10),
      scheduled('tomorrow', 1500),
      running('late-reg-started-40m-ago', 40),
      scheduled('in-2-hours', 120),
    ];
    expect(ids(sortTournamentsByStart(rows, NOW))).toEqual([
      'late-reg-started-40m-ago',
      'late-reg-started-10m-ago',
      'in-5-min',
      'in-2-hours',
      'tonight-9pm',
      'tomorrow',
    ]);
  });

  it('moves an event down on the next tick after its late registration closes', () => {
    const rows = [scheduled('in-5-min', 5), running('late-reg', 50), scheduled('in-2-hours', 120)];
    expect(ids(sortTournamentsByStart(rows, NOW))[0]).toBe('late-reg');
    // Nine minutes later the 60 minute window still has a minute left.
    expect(ids(sortTournamentsByStart(rows, NOW + 9 * MINUTE))[0]).toBe('late-reg');
    // One second past the hour it is closed: under everything that can be entered.
    expect(ids(sortTournamentsByStart(rows, NOW + 10 * MINUTE + 1000))).toEqual([
      'in-5-min',
      'in-2-hours',
      'late-reg',
    ]);
  });

  it('never lets a host pin, a prize, a buy-in or an entry count move a scheduled event', () => {
    const early = scheduled('early-small', 30, { buy_in_amount: 3 });
    const late = {
      ...scheduled('late-big-pinned', 600, { buy_in_amount: 300 }),
      is_pinned: true,
      guaranteed_prize: 35000,
      current_players: 900,
    };
    expect(ids(sortTournamentsByStart([late, early], NOW))).toEqual([
      'early-small',
      'late-big-pinned',
    ]);
  });

  it('breaks an equal start by name, then id, whatever order the rows arrive in', () => {
    const rows = [
      scheduled('b', 60, { name: 'Bounty' }),
      scheduled('a2', 60, { name: 'Afternoon' }),
      scheduled('a1', 60, { name: 'Afternoon' }),
      scheduled('z', 60, { name: 'Afternoon Deep' }),
    ];
    for (const arrival of permutations(rows))
      expect(ids(sortTournamentsByStart(arrival, NOW))).toEqual(['a1', 'a2', 'z', 'b']);
  });

  it('never answers 0 for two different rows, so no order depends on a stable sort', () => {
    const rows = [
      scheduled('x', 60),
      scheduled('y', 60),
      running('late-1', 10),
      running('late-2', 10),
      running('closed-1', 90),
      running('closed-2', 90),
      scheduled('spin-1', -999, { format_contract: 'spin' } as never),
      scheduled('spin-2', -999, { format_contract: 'spin' } as never),
    ];
    const key = (row: (typeof rows)[number]) =>
      tournamentStartOrderKey(row, NOW, String(row.id).startsWith('spin'));
    for (const a of rows)
      for (const b of rows)
        if (a !== b) {
          const ab = compareTournamentStartOrder(key(a), key(b));
          expect(ab).not.toBe(0);
          expect(Math.sign(compareTournamentStartOrder(key(b), key(a)))).toBe(-Math.sign(ab));
        }
  });

  it('a realtime insert or an entry count update does not reorder the others', () => {
    const board = [scheduled('a', 30), scheduled('b', 30), scheduled('c', 90), running('late', 5)];
    const before = ids(sortTournamentsByStart(board, NOW));
    // An entry arrives for "b" and a new event is announced: the update lands
    // at the head of the cache, as a realtime merge does.
    const after = sortTournamentsByStart(
      [scheduled('new', 45), { ...board[1], current_players: 500 }, board[0], board[3], board[2]],
      NOW
    );
    expect(ids(after).filter((id) => id !== 'new')).toEqual(before);
    expect(ids(after)).toEqual(['late', 'a', 'b', 'new', 'c']);
  });

  it('puts a game with no start time after the scheduled ones, cheapest first, and never by its stored timestamp', () => {
    const seatFirst = (id: string, price: number, storedAgoMin: number) =>
      scheduled(id, -storedAgoMin, { buy_in_amount: price, buy_in_fee: 0 });
    const rows = [
      seatFirst('spin-20', 20, 5),
      scheduled('tomorrow', 1500),
      seatFirst('spin-5', 5, 9000),
      seatFirst('spin-5-b', 5, 1),
    ];
    const sorted = sortTournamentsByStart(rows, NOW, (row) => String(row.id).startsWith('spin'));
    expect(ids(sorted)).toEqual(['tomorrow', 'spin-5', 'spin-5-b', 'spin-20']);
  });

  it('keeps closed running and bagged events under everything that can be entered, and finished ones last', () => {
    const rows = [
      scheduled('done', -600, { status: 'COMPLETED' }),
      running('closed', 200),
      scheduled('bagged', -300, { status: 'BAGGED' }),
      scheduled('next-week', 10000),
      running('late', 5),
    ];
    expect(ids(sortTournamentsByStart(rows, NOW))).toEqual([
      'late',
      'next-week',
      'bagged',
      'closed',
      'done',
    ]);
  });

  it('puts a row with an unreadable start after the dated ones instead of poisoning the sort', () => {
    const rows = [
      scheduled('bad', 0, { start_time: 'not a date' }),
      scheduled('b', 20),
      scheduled('none', 0, { start_time: null }),
      scheduled('a', 10),
    ];
    for (const arrival of permutations(rows))
      expect(ids(sortTournamentsByStart(arrival, NOW))).toEqual(['a', 'b', 'bad', 'none']);
  });
});

describe('the same order on a lobby board entry', () => {
  const entry = (
    id: string,
    status: string,
    startsInMin: number,
    extra: Partial<TournamentStartOrderEntry> = {}
  ): TournamentStartOrderEntry => ({
    id,
    name: id,
    kind: 'mtt',
    status,
    startValue: NOW + startsInMin * MINUTE,
    buyInValue: 10,
    ...extra,
  });

  it('late registration, then the clock, then closed running', () => {
    const rows = [
      entry('running', 'running', -120),
      entry('registering', 'registering', 240),
      entry('soon', 'starting_soon', 10),
      entry('late-b', 'late_reg', -5),
      entry('late-a', 'late_reg', -30),
    ];
    for (const arrival of permutations(rows))
      expect(ids([...arrival].sort(compareTournamentEntriesByStart))).toEqual([
        'late-a',
        'late-b',
        'soon',
        'registering',
        'running',
      ]);
  });

  it('a Spin or Sit N Go is never placed by its stored start', () => {
    const rows = [
      entry('spin', 'registering', -9999, { kind: 'spin', buyInValue: 1 }),
      entry('mtt', 'registering', 600),
    ];
    expect(ids([...rows].sort(compareTournamentEntriesByStart))).toEqual(['mtt', 'spin']);
  });

  it('the tie-break of a chosen sort is start, name, id', () => {
    const a = entry('a', 'registering', 60, { name: 'Same' });
    const b = entry('b', 'registering', 60, { name: 'Same' });
    const sooner = entry('z', 'registering', 30, { name: 'Zed' });
    expect(compareTournamentEntriesTieBreak(a, b)).toBeLessThan(0);
    expect(compareTournamentEntriesTieBreak(b, a)).toBeGreaterThan(0);
    expect(compareTournamentEntriesTieBreak(sooner, a)).toBeLessThan(0);
  });
});
