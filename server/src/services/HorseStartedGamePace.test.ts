import { describe, expect, it } from 'vitest';
import {
  HORSE_START_UNPACED_LIMIT,
  horseStartGameKey,
  horseStartPacedSeats,
  horseStartUnpaced,
  horseStartUnpacedRoom,
  horseStartedGameCensuses,
  noteHorseStartSeated,
  type HorseStartedGameCensus,
} from './HorseStartedGamePace.js';
import { DEALABLE_MINIMUM, MAX_HORSES_PER_HUMAN_TABLE_PER_CYCLE } from './HorseLoneTable.js';

const empty = (over: Partial<HorseStartedGameCensus> = {}): HorseStartedGameCensus => ({
  peopleSeated: 0,
  personInDepartureDwell: false,
  peopleHoldingChair: 0,
  horsesSeated: 0,
  ...over,
});

describe('a Horse-started game under fifteen Horses is unpaced (Dan 2026-12-18)', () => {
  it('the limit is fifteen, the same as public.fn_cash_horse_start_limit()', () => {
    expect(HORSE_START_UNPACED_LIMIT).toBe(15);
  });

  it('an empty game is Horse-started with room for fifteen', () => {
    expect(horseStartUnpaced(empty())).toBe(true);
    expect(horseStartUnpacedRoom(empty())).toBe(15);
  });

  it('room counts down with every Horse seated and closes at the fifteenth', () => {
    for (let horses = 0; horses <= 20; horses++) {
      const room = horseStartUnpacedRoom(empty({ horsesSeated: horses }));
      expect(room).toBe(Math.max(0, 15 - horses));
      expect(horseStartUnpaced(empty({ horsesSeated: horses }))).toBe(horses < 15);
    }
  });

  it('a person seated, in the departure dwell, or holding a chair keeps every pace', () => {
    expect(horseStartUnpacedRoom(empty({ peopleSeated: 1 }))).toBe(0);
    expect(horseStartUnpacedRoom(empty({ personInDepartureDwell: true }))).toBe(0);
    expect(horseStartUnpacedRoom(empty({ peopleHoldingChair: 1 }))).toBe(0);
    expect(horseStartUnpaced(empty({ peopleSeated: 3, horsesSeated: 2 }))).toBe(false);
  });

  it('anything unreadable is paced, never unpaced', () => {
    expect(horseStartUnpacedRoom(undefined)).toBe(0);
    expect(horseStartUnpacedRoom(null)).toBe(0);
    for (const bad of [Number.NaN, -1, Number.POSITIVE_INFINITY, '0' as unknown as number]) {
      expect(horseStartUnpacedRoom(empty({ peopleSeated: bad }))).toBe(0);
      expect(horseStartUnpacedRoom(empty({ peopleHoldingChair: bad }))).toBe(0);
      expect(horseStartUnpacedRoom(empty({ horsesSeated: bad }))).toBe(0);
    }
    expect(
      horseStartUnpacedRoom(empty({ personInDepartureDwell: undefined as unknown as boolean }))
    ).toBe(0);
  });
});

describe('horseStartPacedSeats: only the pacing changes', () => {
  it('a Horse-started game takes its whole need at once (a six-max table, paced to one)', () => {
    expect(horseStartPacedSeats({ wanted: 6, paced: 1, census: empty() })).toBe(6);
    expect(horseStartPacedSeats({ wanted: 9, paced: 2, census: empty({ horsesSeated: 2 }) })).toBe(
      9
    );
  });

  it('never more than the need: the seat target, policy cap and chairs still bound it', () => {
    expect(horseStartPacedSeats({ wanted: 0, paced: 0, census: empty() })).toBe(0);
    expect(horseStartPacedSeats({ wanted: 3, paced: 1, census: empty() })).toBe(3);
  });

  it('only up to the fifteenth Horse; past it the paced answer stands', () => {
    expect(horseStartPacedSeats({ wanted: 6, paced: 1, census: empty({ horsesSeated: 12 }) })).toBe(
      3
    );
    expect(horseStartPacedSeats({ wanted: 6, paced: 1, census: empty({ horsesSeated: 14 }) })).toBe(
      1
    );
    expect(horseStartPacedSeats({ wanted: 6, paced: 1, census: empty({ horsesSeated: 15 }) })).toBe(
      1
    );
    expect(horseStartPacedSeats({ wanted: 6, paced: 2, census: empty({ horsesSeated: 30 }) })).toBe(
      2
    );
  });

  it('with a person at the game the paced answer is returned exactly', () => {
    for (const paced of [0, 1, 2]) {
      expect(horseStartPacedSeats({ wanted: 6, paced, census: empty({ peopleSeated: 1 }) })).toBe(
        paced
      );
      expect(
        horseStartPacedSeats({ wanted: 6, paced, census: empty({ personInDepartureDwell: true }) })
      ).toBe(paced);
      expect(
        horseStartPacedSeats({ wanted: 6, paced, census: empty({ peopleHoldingChair: 2 }) })
      ).toBe(paced);
      expect(horseStartPacedSeats({ wanted: 6, paced, census: undefined })).toBe(paced);
    }
  });

  it('keeps the rule that raises a need (two to make a cluster table dealable)', () => {
    // seatsToDealable can lift `paced` above `wanted`; it is never lowered here.
    expect(horseStartPacedSeats({ wanted: 1, paced: DEALABLE_MINIMUM, census: empty() })).toBe(
      DEALABLE_MINIMUM
    );
  });

  it('unreadable numbers fall back to the paced answer or zero', () => {
    expect(horseStartPacedSeats({ wanted: Number.NaN, paced: 1, census: empty() })).toBe(1);
    expect(horseStartPacedSeats({ wanted: 4, paced: Number.NaN, census: empty() })).toBe(4);
    expect(horseStartPacedSeats({ wanted: 4, paced: -3, census: undefined })).toBe(0);
  });

  it('the one-a-cycle rule beside a seated person is untouched', () => {
    expect(MAX_HORSES_PER_HUMAN_TABLE_PER_CYCLE).toBe(1);
  });
});

describe('the census counts the game the way the SQL does', () => {
  type T = {
    id: string;
    cluster_id?: string | null;
    lifecycle?: string | null;
    is_spins?: boolean;
  };
  const horses = new Set(['h1', 'h2', 'h3', 'h4']);
  const build = (
    tables: T[],
    seats: Record<string, string[]>,
    dwell: Set<string> = new Set(),
    holds: Record<string, number> = {}
  ) =>
    horseStartedGameCensuses({
      tables,
      seatedUserIdsAt: (t) => seats[t.id] ?? [],
      isHorse: (u) => horses.has(u),
      inDepartureDwell: (t) => dwell.has(t.id),
      peopleHoldingChairAt: (t) => holds[t.id] ?? 0,
    });

  it('a cluster is one game: Horses add up across its tables', () => {
    const c = build([{ id: 'a', cluster_id: 'g' }, { id: 'b', cluster_id: 'g' }, { id: 'solo' }], {
      a: ['h1', 'h2'],
      b: ['h3'],
      solo: ['h4'],
    });
    expect(c.get(horseStartGameKey({ id: 'a', cluster_id: 'g' }))).toEqual(
      empty({ horsesSeated: 3 })
    );
    expect(c.get(horseStartGameKey({ id: 'solo' }))).toEqual(empty({ horsesSeated: 1 }));
    expect(horseStartGameKey({ id: 'a', cluster_id: 'g' })).toBe(
      horseStartGameKey({ id: 'b', cluster_id: 'g' })
    );
    expect(horseStartGameKey({ id: 'g' })).not.toBe(
      horseStartGameKey({ id: 'x', cluster_id: 'g' })
    );
  });

  it('a person at ANY table of the game paces every table of it', () => {
    const tables = [
      { id: 'a', cluster_id: 'g' },
      { id: 'b', cluster_id: 'g' },
    ];
    const key = horseStartGameKey(tables[0]);
    expect(horseStartUnpaced(build(tables, { a: ['h1'], b: ['person'] }).get(key))).toBe(false);
    expect(horseStartUnpaced(build(tables, { a: ['h1'] }, new Set(['b'])).get(key))).toBe(false);
    expect(horseStartUnpaced(build(tables, { a: ['h1'] }, new Set(), { b: 1 }).get(key))).toBe(
      false
    );
    expect(horseStartUnpaced(build(tables, { a: ['h1'] }).get(key))).toBe(true);
  });

  it('an unreadable hold count is a person not ruled out', () => {
    const tables = [{ id: 'a', cluster_id: 'g' }];
    const c = build(tables, {}, new Set(), { a: Number.NaN });
    expect(horseStartUnpaced(c.get(horseStartGameKey(tables[0])))).toBe(false);
  });

  it('a closed table is not part of the game; a Spin game gets no census (paced)', () => {
    const c = build(
      [
        { id: 'a', cluster_id: 'g' },
        { id: 'z', cluster_id: 'g', lifecycle: 'closed' },
        { id: 's', is_spins: true },
      ],
      { a: ['h1'], z: ['person', 'h2'], s: [] }
    );
    expect(c.get(horseStartGameKey({ id: 'a', cluster_id: 'g' }))).toEqual(
      empty({ horsesSeated: 1 })
    );
    expect(c.has(horseStartGameKey({ id: 's' }))).toBe(false);
  });

  it('empty user ids are not counted as people', () => {
    const c = build([{ id: 'a' }], { a: ['', 'h1'] });
    expect(c.get(horseStartGameKey({ id: 'a' }))).toEqual(empty({ horsesSeated: 1 }));
  });

  it('a Horse seated this cycle counts toward the fifteen at once', () => {
    const c = build([{ id: 'a', cluster_id: 'g' }], {});
    const t = { id: 'a', cluster_id: 'g' };
    for (let i = 0; i < 15; i++) {
      expect(horseStartUnpaced(c.get(horseStartGameKey(t)))).toBe(true);
      noteHorseStartSeated(c, t);
    }
    expect(horseStartUnpaced(c.get(horseStartGameKey(t)))).toBe(false);
    noteHorseStartSeated(c, { id: 'unknown' }); // no census: a no-op, never a throw
  });
});

describe('one seeding cycle of a new three-table six-max game', () => {
  /* The walk's arithmetic, reduced: each table wants six; the paces leave one
     (a second table past its two, a sparse trickle) or two (the dealable two).
     A Horse-started game seats fifteen in one cycle, then paces the rest. */
  const walk = (
    census: Map<string, HorseStartedGameCensus>,
    tables: Array<{ id: string; paced: number }>
  ) => {
    const seated: number[] = [];
    for (const t of tables) {
      const table = { id: t.id, cluster_id: 'g' };
      const n = horseStartPacedSeats({
        wanted: 6,
        paced: t.paced,
        census: census.get(horseStartGameKey(table)),
      });
      for (let i = 0; i < n; i++) noteHorseStartSeated(census, table);
      seated.push(n);
    }
    return seated;
  };

  it('fills fifteen in one cycle when Horses start it', () => {
    const census = new Map([[horseStartGameKey({ id: 'a', cluster_id: 'g' }), empty()]]);
    const seated = walk(census, [
      { id: 'a', paced: 2 },
      { id: 'b', paced: 2 },
      { id: 'c', paced: 2 },
    ]);
    expect(seated).toEqual([6, 6, 3]);
    expect(census.get(horseStartGameKey({ id: 'a', cluster_id: 'g' }))!.horsesSeated).toBe(15);
    // The next cycle is paced exactly as before.
    expect(walk(census, [{ id: 'c', paced: 1 }])).toEqual([1]);
  });

  it('keeps every pace when a person started it', () => {
    const census = new Map([
      [horseStartGameKey({ id: 'a', cluster_id: 'g' }), empty({ peopleSeated: 1 })],
    ]);
    expect(
      walk(census, [
        { id: 'a', paced: 1 },
        { id: 'b', paced: 2 },
        { id: 'c', paced: 1 },
      ])
    ).toEqual([1, 2, 1]);
  });
});
