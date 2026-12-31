/**
 * LAW: THE SEAT-ROSTER FALLBACK NEVER AMPLIFIES A FULL LANE, AND AN EVENT THAT
 * HAS DEALT IS NOT COUNTED AGAIN (Nightly 35K, December 30 2026).
 *
 * loadSeatedPlayers answered every failure of its one embedded read with two
 * more reads. On the night an event's database lane was full that was 711
 * `DB.load_seated_players_embed_fallback` in 25 minutes, each one three calls
 * where one had already been too many. The two-step read is for an embedding
 * PostgREST cannot resolve (PGRST20x) and nothing else.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const io = vi.hoisted(() => ({
  reads: [] as Array<{ table: string; columns: string }>,
  embedded: { data: null as unknown, error: null as unknown },
  seats: { data: null as unknown, error: null as unknown },
  profiles: { data: null as unknown, error: null as unknown },
  report: vi.fn(),
}));

vi.mock('./client.js', () => ({
  supabase: {
    from(table: string) {
      const read = { table, columns: '' };
      io.reads.push(read);
      const answer = () =>
        table === 'profiles'
          ? io.profiles
          : read.columns.includes('profile:profiles!')
            ? io.embedded
            : io.seats;
      const query: any = {
        select(columns: string) {
          read.columns = columns;
          return query;
        },
        eq: () => query,
        is: () => query,
        in: () => query,
        order: () => query,
        then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
          Promise.resolve(answer()).then(resolve, reject),
      };
      return query;
    },
  },
}));
vi.mock('../errorReporter.js', () => ({ reportError: io.report }));
vi.mock('../vipEntitlement.js', () => ({
  heldReconnectUntil: () => null,
  warmReconnectEntitlement: vi.fn(),
}));

import { loadSeatedPlayers, rosterEmbedUnavailable } from './tables.js';
import { EventsKnownToHaveDealt } from '../../tournament/eventsKnownToHaveDealt.js';

const seat = {
  id: 'seat-1',
  joined_at: '2026-12-30T00:00:00Z',
  user_id: 'user-1',
  occupancy_id: 'occ-1',
  stack: 1500,
  seat_number: 3,
  time_bank_remaining: 30,
  time_bank_uses_remaining: 2,
  is_sitting_out: false,
};
const profile = {
  id: 'user-1',
  display_name: 'One',
  username: 'one',
  is_horse: false,
  horse_profile: null,
  avatar_url: null,
  use_real_name: false,
  equipped_frame: null,
  equipped_aura: null,
  is_vip: false,
  vip_tier: null,
  vip_expires_at: null,
};

beforeEach(() => {
  io.reads.length = 0;
  io.report.mockReset();
  io.embedded = { data: [{ ...seat, profile }], error: null };
  io.seats = { data: [seat], error: null };
  io.profiles = { data: [profile], error: null };
});

describe('LAW: the seat-roster fallback never amplifies a full lane', () => {
  it('a healthy roster is one read', async () => {
    const roster = await loadSeatedPlayers('table-a');
    expect(roster).toHaveLength(1);
    expect(roster[0]).toMatchObject({ user_id: 'user-1', seat_number: 3, stack: 1500 });
    expect(io.reads).toHaveLength(1);
  });

  it.each([
    ['the engine deadline', { message: 'supabase_timeout' }],
    ['a dropped connection', { message: 'TypeError: fetch failed' }],
    [
      'a statement timeout',
      { code: '57014', message: 'canceling statement due to statement timeout' },
    ],
    ['a gateway error', { code: '', message: 'Bad Gateway' }],
    ['the pool refusing', { code: 'PGRST003', message: 'Timed out acquiring connection' }],
  ])('%s fails the one read and sends no other', async (_name, error) => {
    io.embedded = { data: null, error };
    await expect(loadSeatedPlayers('table-a')).rejects.toThrow(
      /loadSeatedPlayers failed for table-a/
    );
    expect(io.reads).toHaveLength(1);
    expect(io.report).not.toHaveBeenCalled();
  });

  it.each(['PGRST200', 'PGRST201', 'PGRST204'])(
    'an embedding PostgREST cannot resolve (%s) still degrades to the two-step read, with the same roster',
    async (code) => {
      const healthy = await loadSeatedPlayers('table-a');
      io.reads.length = 0;
      io.embedded = { data: null, error: { code, message: 'Could not find a relationship' } };
      const degraded = await loadSeatedPlayers('table-a');
      expect(degraded).toEqual(healthy);
      expect(io.reads.map((read) => read.table)).toEqual([
        'table_seats',
        'table_seats',
        'profiles',
      ]);
      expect(io.report).toHaveBeenCalledOnce();
      expect(io.report.mock.calls[0][1]).toBe('DB.load_seated_players_embed_fallback');
    }
  );

  it('only the PGRST20x family is an unavailable embedding', () => {
    expect(rosterEmbedUnavailable({ code: 'PGRST200' })).toBe(true);
    expect(rosterEmbedUnavailable({ code: 'PGRST116' })).toBe(false);
    expect(rosterEmbedUnavailable({ message: 'supabase_timeout' })).toBe(false);
    expect(rosterEmbedUnavailable(new Error('supabase_timeout'))).toBe(false);
    expect(rosterEmbedUnavailable(null)).toBe(false);
  });
});

describe('LAW: an event that has dealt a hand is not counted again', () => {
  it('remembers only a readable count above zero', () => {
    const known = new EventsKnownToHaveDealt();
    expect(known.record('a', 0, null)).toBe(false);
    expect(known.record('a', null, null)).toBe(false);
    expect(known.record('a', undefined, null)).toBe(false);
    expect(known.record('a', 12, { message: 'supabase_timeout' })).toBe(false);
    expect(known.record('a', Number.NaN, null)).toBe(false);
    expect(known.has('a')).toBe(false);
    expect(known.record('a', 1, null)).toBe(true);
    expect(known.has('a')).toBe(true);
    expect(known.has('b')).toBe(false);
  });

  it('is bounded: past its capacity it forgets, which costs one read and never a wrong skip', () => {
    const known = new EventsKnownToHaveDealt(3);
    for (const id of ['a', 'b', 'c']) known.record(id, 5, null);
    expect(known.size).toBe(3);
    known.record('d', 5, null);
    expect(known.size).toBe(1);
    expect(known.has('a')).toBe(false);
    expect(known.has('d')).toBe(true);
  });

  it('the never-dealt sweep asks the memory before it reads the tables, and records beside the same count', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../../GameServer.ts', import.meta.url)),
      'utf8'
    );
    const loop = source.indexOf('neverDealtCandidate: for (const t of maybeNeverDealt)');
    const skip = source.indexOf('if (this.eventsKnownToHaveDealt.has(t.id)) continue;', loop);
    const tables = source.indexOf("label: 'GameServer.neverDealtTables'", loop);
    const record = source.indexOf(
      'this.eventsKnownToHaveDealt.record(t.id, dealt, dealtErr);',
      loop
    );
    const verdict = source.indexOf('dealt !== 0)', loop);
    expect(loop).toBeGreaterThan(0);
    expect(skip).toBeGreaterThan(loop);
    expect(tables).toBeGreaterThan(skip);
    expect(record).toBeGreaterThan(tables);
    expect(verdict).toBeGreaterThan(record);
    // The verdict itself is the one that was there: a count that is not zero
    // was already "not a never-dealt event" before this memory existed.
    const afterRecord = source.slice(
      record,
      source.indexOf('continue neverDealtCandidate;', record)
    );
    expect(afterRecord).toContain(
      'if (dealtErr || dealt === null || dealt === undefined || dealt !== 0)'
    );
  });
});
