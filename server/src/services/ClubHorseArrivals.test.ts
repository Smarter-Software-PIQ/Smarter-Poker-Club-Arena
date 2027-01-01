import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { supabase } from './supabase/client.js';
import { clubHorseArrivals, freeForAClub } from './ClubHorseArrivals.js';
import { TournamentRecurringService } from './TournamentRecurringService.js';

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
  const at = source.indexOf('await clubHorseArrivals(free)');
  expect(at).toBeGreaterThan(
    source.indexOf('this.loneHumanRescueContext = {\n          horseIds: validHorses')
  );
  expect(source.slice(at - 700, at)).toContain('readIsCurrent() && !isMaintenanceFrozen()');
  expect(source.slice(at, at + 120)).toContain('notifyCashTableWoken(came.table_id');
});

describe('a borrowed Horse is for cash tables: it is never offered an event of that club', () => {
  const filters = async (host: Record<string, unknown> | null, unionId?: string) => {
    const seen: unknown[][] = [];
    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'in', 'order', 'limit', 'gt', 'range']) b[m] = () => b;
      b.eq = (...args: unknown[]) => {
        if (table === 'club_members') seen.push(args);
        return b;
      };
      b.maybeSingle = async () => ({ data: host, error: null });
      b.then = (resolve: (v: unknown) => unknown) =>
        Promise.resolve({ data: [], error: null }).then(resolve);
      return b;
    }) as never);
    await (
      new TournamentRecurringService() as unknown as {
        clubMemberIdsForScope(club: string, union?: string): Promise<unknown>;
      }
    ).clubMemberIdsForScope('club', unionId);
    return seen;
  };
  const club = { id: 'club', asset: 'chips', is_platform: false };

  it('in a club outside every union', async () => {
    expect(await filters({ ...club, union_id: null })).toEqual([['is_bot', false]]);
  });
  it('and nothing changes for a club in a union, a union event or a row that could not be read', async () => {
    expect(await filters({ ...club, union_id: 'u' })).toEqual([]);
    expect(await filters({ ...club, union_id: null }, 'u')).toEqual([]);
    expect(await filters(null)).toEqual([]);
  });
});
