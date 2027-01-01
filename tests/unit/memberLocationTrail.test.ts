/**
 * A member's location trail (2027-01-01): the answer of
 * ca_member_location_trail becomes values, a row that cannot be read is
 * dropped, and a database without the function answers an empty trail.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc } }));

import {
  NO_MEMBER_LOCATION_TRAIL,
  parseMemberLocationTrail,
  parseMemberLocationTrailRow,
  readMemberLocationTrail,
} from '../../src/lib/memberLocationTrail';

const row = {
  area: 'Club Arena',
  page: 'Watching A Table',
  detail: null,
  table_id: 't1',
  table_name: 'kings cash',
  at: '2027-01-01T03:00:00Z',
  seconds: 120.9,
};

beforeEach(() => rpc.mockReset());

describe('parseMemberLocationTrailRow', () => {
  it('reads every field', () => {
    expect(parseMemberLocationTrailRow(row)).toEqual({
      area: 'Club Arena',
      page: 'Watching A Table',
      detail: null,
      tableId: 't1',
      tableName: 'Kings Cash',
      at: Date.parse('2027-01-01T03:00:00Z'),
      seconds: 120,
    });
  });

  it('the newest row has no time to a next page, and a table needs its id', () => {
    const newest = parseMemberLocationTrailRow({
      ...row,
      seconds: null,
      table_id: null,
      detail: ' 1v1 Match ',
    });
    expect(newest).toMatchObject({
      seconds: null,
      tableId: null,
      tableName: null,
      detail: '1v1 Match',
    });
    expect(parseMemberLocationTrailRow({ ...row, seconds: -5 })?.seconds).toBeNull();
  });

  it('drops a row with no area, page or time', () => {
    expect(parseMemberLocationTrailRow(null)).toBeNull();
    expect(parseMemberLocationTrailRow([row])).toBeNull();
    expect(parseMemberLocationTrailRow({ ...row, area: '' })).toBeNull();
    expect(parseMemberLocationTrailRow({ ...row, page: 5 })).toBeNull();
    expect(parseMemberLocationTrailRow({ ...row, at: 'yesterday' })).toBeNull();
  });
});

describe('parseMemberLocationTrail', () => {
  it('keeps the order the database gave and drops unreadable rows', () => {
    const older = { ...row, page: 'Lobby', at: '2027-01-01T02:00:00Z', seconds: 3600 };
    const trail = parseMemberLocationTrail({ show_locations: true, rows: [row, {}, older] });
    expect(trail.showLocations).toBe(true);
    expect(trail.rows.map((r) => r.page)).toEqual(['Watching A Table', 'Lobby']);
  });

  it('says when the club turned locations off', () => {
    expect(parseMemberLocationTrail({ show_locations: false, rows: [] })).toEqual({
      showLocations: false,
      rows: [],
    });
  });

  it('reads anything else as an empty trail', () => {
    expect(parseMemberLocationTrail(null)).toBe(NO_MEMBER_LOCATION_TRAIL);
    expect(parseMemberLocationTrail('x')).toBe(NO_MEMBER_LOCATION_TRAIL);
    expect(parseMemberLocationTrail({ rows: 'x' })).toEqual({ showLocations: true, rows: [] });
  });
});

describe('readMemberLocationTrail', () => {
  it('asks the one function for the one member', async () => {
    rpc.mockResolvedValue({ data: { show_locations: true, rows: [row] }, error: null });
    const trail = await readMemberLocationTrail('club', 'member');
    expect(rpc).toHaveBeenCalledWith('ca_member_location_trail', {
      p_club_id: 'club',
      p_user_id: 'member',
    });
    expect(trail.rows).toHaveLength(1);
  });

  it('a database without the function answers an empty trail', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'nope' } });
    expect(await readMemberLocationTrail('club', 'member')).toBe(NO_MEMBER_LOCATION_TRAIL);
    rpc.mockResolvedValue({
      data: null,
      error: { message: 'Could not find the function public.ca_member_location_trail' },
    });
    expect(await readMemberLocationTrail('club', 'member')).toBe(NO_MEMBER_LOCATION_TRAIL);
  });

  it('any other failure is raised, and nothing is asked without both ids', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '57014', message: 'timeout' } });
    await expect(readMemberLocationTrail('club', 'member')).rejects.toThrow('timeout');
    rpc.mockReset();
    expect(await readMemberLocationTrail('', 'member')).toBe(NO_MEMBER_LOCATION_TRAIL);
    expect(await readMemberLocationTrail('club', '')).toBe(NO_MEMBER_LOCATION_TRAIL);
    expect(rpc).not.toHaveBeenCalled();
  });
});
