/**
 * The live columns of a roster export (2026-12-31): Stack, In For, Session
 * Result and Location, from the one live answer; blank when not known.
 */
import { describe, expect, it } from 'vitest';
import type { LiveSeat } from '../../src/lib/clubLiveSeats';
import type { MemberLocation } from '../../src/lib/memberLocation';
import { rosterLiveColumns } from '../../src/lib/rosterLiveExport';

const seat = (over: Partial<LiveSeat>): LiveSeat => ({
  user_id: 'a',
  table_id: 't1',
  tournament_id: null,
  name: 'kings cash',
  stakes: '1/2',
  is_tournament: false,
  alias: 'A',
  username: 'a',
  avatar_url: null,
  ...over,
});
const where = (over: Partial<MemberLocation>): MemberLocation => ({
  label: 'World Hub \u00b7 Trivia',
  area: 'World Hub',
  page: 'Trivia',
  detail: null,
  tableId: null,
  tableName: null,
  idleSeconds: 0,
  online: true,
  seenAt: null,
  ...over,
});

describe('rosterLiveColumns', () => {
  it('is blank for a member who is neither seated nor placed', () => {
    expect(rosterLiveColumns(undefined, undefined)).toEqual({
      stack: '',
      in_for: '',
      session_result: '',
      location: '',
    });
  });

  it('a cash seat prints its figures and its table', () => {
    expect(rosterLiveColumns([seat({ stack: 250.1, buyIn: 200 })], where({}))).toEqual({
      stack: 250.1,
      in_for: 200,
      session_result: 50.1,
      location: 'Kings Cash \u00b7 1/2',
    });
  });

  it('two cash seats are summed; one unknown figure leaves the sum blank', () => {
    const two = [seat({ stack: 100, buyIn: 150 }), seat({ table_id: 't2', name: 'b', stack: 40 })];
    expect(rosterLiveColumns(two, undefined)).toMatchObject({
      stack: 140,
      in_for: '',
      session_result: '',
      location: 'Kings Cash \u00b7 1/2 | B \u00b7 1/2',
    });
  });

  it('a tournament stack is never added to club chips', () => {
    const seats = [
      seat({ tournament_id: 'e', is_tournament: true, name: 'nightly', stakes: '', stack: 9000 }),
    ];
    expect(rosterLiveColumns(seats, undefined)).toEqual({
      stack: '',
      in_for: '',
      session_result: '',
      location: 'Nightly',
    });
  });

  it('an unseated member prints a current location only', () => {
    expect(rosterLiveColumns([], where({})).location).toBe('World Hub \u00b7 Trivia');
    expect(rosterLiveColumns([], where({ online: false })).location).toBe('');
  });
});
