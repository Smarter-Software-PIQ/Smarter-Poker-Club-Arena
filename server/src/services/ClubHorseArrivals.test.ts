import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { supabase } from './supabase/client.js';
import {
  ClubHorseEvents,
  clubHorseArrivals,
  fleetSeatsIn,
  freeForAClub,
} from './ClubHorseArrivals.js';
import {
  EMPTY_PAST_START_CANCEL_AFTER_MS,
  shouldRefundUnfillableShortEvent,
} from '../tournament/emptyPastStartEvent.js';
import { TournamentRecurringService } from './TournamentRecurringService.js';
import { sliceMethod } from '../testHelpers/sourceWindow.js';

/** Horses in a club outside every union (owner order, 2027-01-01): the floor's part, and the boards they stay out of. */
afterEach(() => vi.restoreAllMocks());

describe('the Horses the floor may offer', () => {
  const horses = ['a', 'b', 'c', 'd'];
  it('are on duty, in no chair and booked nowhere, in the order of the fleet', () => {
    const free = freeForAClub(
      horses,
      false,
      new Set(['a']),
      new Map([['b', 1]]),
      (id) => id !== 'c'
    );
    expect(free).toEqual(['d']);
  });
  it('are none while seating is withheld', () => {
    expect(freeForAClub(horses, true, new Set(), new Map(), () => true)).toEqual([]);
  });
});

describe('the fleet never fills a chair by itself in a club outside every union', () => {
  const unions = new Map([['union', ['one', 'two']]]);
  it('it does in a union club, the union itself and the Diamond Arena', () => {
    for (const club of ['one', 'two', 'union', 'arena'])
      expect(fleetSeatsIn(club, unions, 'arena')).toBe(true);
    for (const club of ['alone', null, undefined])
      expect(fleetSeatsIn(club, unions, 'arena')).toBe(false);
  });

  it('every path that sits a Horse asks that one question first', () => {
    const source = readFileSync('src/services/HorseFleetManager.ts', 'utf8');
    expect(sliceMethod(source, 'const eligibleClubsFor = ')).toContain('fleetSeatsIn(');
    // No club may pay: no candidate, before a loan, a wallet or an unread map is looked at.
    const resolve = sliceMethod(source, 'private resolveSeatClub(');
    expect(resolve.indexOf('if (eligible.length === 0) return null;')).toBeLessThan(
      resolve.indexOf('seatClubInScope')
    );
    // Three callers sit a Horse, and each has just been given its club by that question.
    const calls = [...source.matchAll(/await this\.seatHorse\(/g)].map((m) => m.index!);
    expect(calls).toHaveLength(3);
    const asked = [
      ...source.matchAll(/this\.resolveSeatClub\((?:ctx\.)?membership, (?:table|t), /g),
    ].map((m) => m.index!);
    expect(asked.length).toBeGreaterThanOrEqual(4);
  });
});

describe('asking the database', () => {
  const answer = (value: unknown) => vi.spyOn(supabase, 'rpc').mockResolvedValue(value as never);

  it('asks even with nobody to offer, because the same door sends Horses home', async () => {
    const rpc = answer({ data: { seated: [], refused: [] }, error: null });
    expect(await clubHorseArrivals([])).toEqual([]);
    expect(rpc).toHaveBeenCalledWith('fn_club_horses_arrive', { p_candidates: [] });
  });
  it('returns the tables to wake', async () => {
    const came = { table_id: 't', cluster_id: null, horse_id: 'a' };
    answer({ data: { seated: [came] }, error: null });
    expect(await clubHorseArrivals(['a'])).toEqual([came]);
  });
  it('a refusal, a thrown call or an unknown answer never stops the floor', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    answer({ data: null, error: { message: 'could not find the function' } });
    expect(await clubHorseArrivals(['a'])).toEqual([]);
    vi.spyOn(supabase, 'rpc').mockRejectedValue(new Error('down') as never);
    expect(await clubHorseArrivals(['a'])).toEqual([]);
    answer({ data: 'nonsense', error: null });
    expect(await clubHorseArrivals(['a'])).toEqual([]);
  });
});

it('the floor asks last, never in a maintenance freeze, and wakes the table a Horse came to', () => {
  const source = readFileSync('src/services/HorseFleetManager.ts', 'utf8');
  const asked = source.indexOf('A CLUB OUTSIDE A UNION ASKS LAST');
  expect(asked).toBeGreaterThan(source.indexOf('this.pruneNewTablePacingMemory(new Set('));
  const block = sliceMethod(source.slice(asked), 'if (readIsCurrent() && !isMaintenanceFrozen())');
  expect(block).toContain('await clubHorseArrivals(free)');
  expect(block).toContain('this.notifyCashTableWoken(came.table_id, came.cluster_id)');
});

describe('asking for its events', () => {
  const NOW = 1_000_000_000;
  const answer = (value: unknown) => vi.spyOn(supabase, 'rpc').mockResolvedValue(value as never);
  const nothing = { data: { joined: [], expected: [], left: [], refused: [] }, error: null };

  it('offers whom the floor last found free, and asks with nobody when that is old, because the door also brings them home', async () => {
    const rpc = answer(nothing);
    const events = new ClubHorseEvents();
    await events.beat(NOW);
    expect(rpc).toHaveBeenLastCalledWith('fn_club_horses_arrive_at_events', { p_candidates: [] });
    events.remember(['a', 'b'], NOW);
    await events.beat(NOW + 10_000);
    expect(rpc).toHaveBeenLastCalledWith('fn_club_horses_arrive_at_events', {
      p_candidates: ['a', 'b'],
    });
    await events.beat(NOW + 6 * 60_000);
    expect(rpc).toHaveBeenLastCalledWith('fn_club_horses_arrive_at_events', { p_candidates: [] });
  });

  it('never asks twice at once', async () => {
    let done: (value: unknown) => void = () => undefined;
    const rpc = vi
      .spyOn(supabase, 'rpc')
      .mockReturnValue(new Promise((resolve) => (done = resolve)) as never);
    const events = new ClubHorseEvents();
    const first = events.beat(NOW);
    await events.beat(NOW + 10_000);
    expect(rpc).toHaveBeenCalledTimes(1);
    done(nothing);
    await first;
    const next = answer(nothing);
    await events.beat(NOW + 20_000);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('a door that is not installed is quiet, and is tried again ten minutes later', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const rpc = answer({ data: null, error: { code: 'PGRST202', message: 'not found' } });
    const events = new ClubHorseEvents();
    await events.beat(NOW);
    await events.beat(NOW + 9 * 60_000);
    expect(rpc).toHaveBeenCalledTimes(1);
    await events.beat(NOW + 10 * 60_000);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(said).not.toHaveBeenCalled();
  });

  it('a refusal or a thrown call is said and never stops the next beat', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const events = new ClubHorseEvents();
    answer({ data: null, error: { message: 'down' } });
    await events.beat(NOW);
    const rpc = vi.spyOn(supabase, 'rpc').mockRejectedValue(new Error('down') as never);
    await events.beat(NOW + 10_000);
    expect(said).toHaveBeenCalled();
    await events.beat(NOW + 20_000);
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('the floor keeps its own beat for it: never in a freeze, never after it stops', () => {
    const source = readFileSync('src/services/HorseFleetManager.ts', 'utf8');
    const beat = source.slice(source.indexOf('this.clubEventsInterval = setInterval('));
    const body = beat.slice(0, beat.indexOf('}, CLUB_EVENT_BEAT_MS);'));
    expect(body).toContain(
      'if (isMaintenanceFrozen() || !this.lifecycleIsCurrent(generation)) return;'
    );
    expect(body).toContain('this.trackLifecycleJob(');
    expect(sliceMethod(source, '  stop(): Promise<void> ')).toContain(
      'clearInterval(this.clubEventsInterval)'
    );
    expect(source).toContain('this.clubEvents.remember(free, dutyNowMs);');
  });
});

describe('the fleet itself never enters a borrowed Horse in an event of that club', () => {
  const pool = async (host: Record<string, unknown> | null, unionId?: string) => {
    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'in', 'order', 'limit', 'gt', 'range', 'eq']) b[m] = () => b;
      b.maybeSingle = async () => ({ data: host, error: null });
      b.then = (resolve: (v: unknown) => unknown) =>
        Promise.resolve({
          data: table === 'club_members' ? [{ user_id: 'horse' }] : [],
          error: null,
        }).then(resolve);
      return b;
    }) as never);
    const ids = await (
      new TournamentRecurringService() as unknown as {
        clubMemberIdsForScope(club: string, union?: string): Promise<Set<string> | null>;
      }
    ).clubMemberIdsForScope('club', unionId);
    return ids && [...ids];
  };
  const club = { id: 'club', asset: 'chips', is_platform: false };

  it('in a club outside every union', async () => {
    expect(await pool({ ...club, union_id: null })).toEqual([]);
  });
  it('and nothing changes for a club in a union, a union event or a row that could not be read', async () => {
    expect(await pool({ ...club, union_id: 'u' })).toEqual(['horse']);
    expect(await pool({ ...club, union_id: null }, 'u')).toEqual(['horse']);
    expect(await pool(null)).toEqual(['horse']);
  });

  // The refund of a short event asks this same pool (GameServer.refundUnfillableShortEvent). A Horse lent to a cash table,
  // or registered in the short event itself, is a member there and must not hold everybody's buy-in.
  it('and its short event is refunded on time, whoever is on loan there; a union still waits for its own', async () => {
    const now = Date.parse('2027-01-02T18:00:00Z');
    const waits = async (host: { union_id: string | null }, union: string | null) => {
      await pool({ ...club, ...host });
      const from = supabase.from.bind(supabase);
      vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
        const answer = from(table as never) as unknown as Record<string, unknown>;
        if (table === 'tournaments')
          answer.maybeSingle = async () => ({ data: { club_id: 'club', union_id: union } });
        if (table === 'profiles') answer.limit = async () => ({ data: [{ id: 'horse' }] });
        return answer;
      }) as never);
      const hostPoolHasHorse = await new TournamentRecurringService().hostPoolHasHorse('event');
      return !shouldRefundUnfillableShortEvent({
        seatFirst: false,
        poolFinalized: false,
        rosterCount: 2,
        minPlayers: 3,
        startTimeMs: now - EMPTY_PAST_START_CANCEL_AFTER_MS,
        nowMs: now,
        hostPoolHasHorse,
      });
    };
    expect(await waits({ union_id: null }, null)).toBe(false);
    expect(await waits({ union_id: 'u' }, null)).toBe(true);
    expect(await waits({ union_id: null }, 'u')).toBe(true);
  });
});
