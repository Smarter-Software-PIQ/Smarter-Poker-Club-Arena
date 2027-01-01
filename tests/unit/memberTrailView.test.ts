/**
 * What the Activity Trail dialog prints (2027-01-01): src/lib/memberTrailView.ts.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: vi.fn() } }));

import { parseMemberLocationTrail } from '../../src/lib/memberLocationTrail';
import { TRAIL_EMPTY, arrivedLabel, stayLabel, trailLine } from '../../src/lib/memberTrailView';

const row = (extra: Record<string, unknown> = {}) => ({
  area: 'Club Arena',
  page: 'Cashier',
  detail: null,
  table_id: null,
  table_name: null,
  at: '2027-01-01T18:00:00Z',
  seconds: 95,
  ...extra,
});

describe('what the dialog prints', () => {
  it('says how long a member stayed', () => {
    expect(stayLabel(0)).toBe('Under 1m');
    expect(stayLabel(59)).toBe('Under 1m');
    expect(stayLabel(95)).toBe('1m');
    expect(stayLabel(2580)).toBe('43m');
    expect(stayLabel(6120)).toBe('1h 42m');
    expect(stayLabel(3900)).toBe('1h 05m');
  });
  it('prints the time, and says Yesterday for a row from before today', () => {
    const now = new Date(2027, 0, 1, 15, 0).getTime();
    expect(arrivedLabel(new Date(2027, 0, 1, 14, 42).getTime(), now)).toBe('2:42 PM');
    expect(arrivedLabel(new Date(2026, 11, 31, 23, 2).getTime(), now)).toBe('Yesterday 11:02 PM');
  });
  it("prints a row in the location strip's own words", () => {
    const [plain, detailed, watching] = parseMemberLocationTrail({
      rows: [
        row(),
        row({ area: 'World Hub', page: 'Trivia', detail: '1v1 Match' }),
        row({ page: 'Watching A Table', table_id: 't-2', table_name: 'PLO Madness' }),
      ],
    }).rows;
    expect(trailLine(plain)).toBe('Club Arena \u00b7 Cashier');
    expect(trailLine(detailed)).toBe('World Hub \u00b7 Trivia \u00b7 1v1 Match');
    expect(trailLine(watching)).toBe('Watching PLO Madness');
  });
  it('has the empty state the owner asked for', () => {
    expect(TRAIL_EMPTY).toBe('No Pages Recorded In The Last 24 Hours');
  });
});
