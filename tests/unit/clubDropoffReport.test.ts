/**
 * The club's drop-off report (2027-01-01): the answer of
 * ca_club_dropoff_report becomes values, a page that cannot be read is
 * dropped, and a database without the function answers an empty report.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc } }));

import {
  emptyClubDropoffReport,
  parseClubDropoffPage,
  parseClubDropoffReport,
  readClubDropoffReport,
} from '../../src/lib/clubDropoffReport';

const page = { area: 'Club Arena', page: 'Cashier', visits: 12, ended_here: 4, share: 0.4 };
const answer = {
  show_locations: true,
  days: 7,
  history_hours: 720,
  since: '2027-01-01T16:00:00+00:00',
  sessions: 10,
  pages: [page],
};

beforeEach(() => rpc.mockReset());

describe('parseClubDropoffPage', () => {
  it('reads every field', () => {
    expect(parseClubDropoffPage(page)).toEqual({
      area: 'Club Arena',
      page: 'Cashier',
      visits: 12,
      endedHere: 4,
      share: 0.4,
    });
  });

  it('keeps a share between 0 and 1 and counts whole', () => {
    expect(parseClubDropoffPage({ ...page, share: 7, visits: '3.9', ended_here: -2 })).toEqual({
      area: 'Club Arena',
      page: 'Cashier',
      visits: 3,
      endedHere: 0,
      share: 1,
    });
    expect(parseClubDropoffPage({ ...page, share: 'x' })?.share).toBe(0);
  });

  it('drops a row with no area or page', () => {
    expect(parseClubDropoffPage(null)).toBeNull();
    expect(parseClubDropoffPage({ ...page, area: ' ' })).toBeNull();
    expect(parseClubDropoffPage({ ...page, page: undefined })).toBeNull();
  });
});

describe('parseClubDropoffReport', () => {
  it('reads the whole answer', () => {
    expect(parseClubDropoffReport({ ...answer, pages: [page, {}] })).toEqual({
      showLocations: true,
      days: 7,
      historyHours: 720,
      since: '2027-01-01T16:00:00+00:00',
      sessions: 10,
      pages: [{ area: 'Club Arena', page: 'Cashier', visits: 12, endedHere: 4, share: 0.4 }],
    });
  });

  it('says when the club turned locations off', () => {
    const off = parseClubDropoffReport({
      ...answer,
      show_locations: false,
      sessions: 0,
      pages: [],
    });
    expect(off.showLocations).toBe(false);
    expect(off.pages).toEqual([]);
  });

  it('reads anything else as an empty report for the days asked', () => {
    expect(parseClubDropoffReport(null, 14)).toEqual(emptyClubDropoffReport(14));
    expect(parseClubDropoffReport({ pages: 'x' }, 3)).toEqual(emptyClubDropoffReport(3));
  });
});

describe('readClubDropoffReport', () => {
  it('asks the one function, with the days kept between 1 and 30', async () => {
    rpc.mockResolvedValue({ data: answer, error: null });
    expect((await readClubDropoffReport('club')).sessions).toBe(10);
    expect(rpc).toHaveBeenLastCalledWith('ca_club_dropoff_report', {
      p_club_id: 'club',
      p_days: 7,
    });
    await readClubDropoffReport('club', 99);
    expect(rpc).toHaveBeenLastCalledWith('ca_club_dropoff_report', {
      p_club_id: 'club',
      p_days: 30,
    });
    await readClubDropoffReport('club', 0);
    expect(rpc).toHaveBeenLastCalledWith('ca_club_dropoff_report', {
      p_club_id: 'club',
      p_days: 1,
    });
  });

  it('a database without the function answers an empty report', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'nope' } });
    expect(await readClubDropoffReport('club', 14)).toEqual(emptyClubDropoffReport(14));
  });

  it('any other failure is raised, and nothing is asked without a club', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '57014', message: 'timeout' } });
    await expect(readClubDropoffReport('club')).rejects.toThrow('timeout');
    rpc.mockReset();
    expect(await readClubDropoffReport('')).toEqual(emptyClubDropoffReport(7));
    expect(rpc).not.toHaveBeenCalled();
  });
});
