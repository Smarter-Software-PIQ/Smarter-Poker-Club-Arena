import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  calls: [] as [string, ...unknown[]][],
  answer: { data: [] as unknown[] | null, error: null as unknown },
}));
vi.mock('../../src/lib/supabase', () => {
  const query: Record<string, unknown> = {};
  for (const step of ['from', 'select', 'eq', 'in', 'gt', 'order', 'limit'])
    query[step] = (...args: unknown[]) => (db.calls.push([step, ...args]), query);
  query.abortSignal = async () => db.answer;
  return { supabase: query };
});
const reportError = vi.hoisted(() => vi.fn());
vi.mock('../../src/utils/errorReporter', () => ({ reportError }));

import { useOpenSatellites } from '../../src/components/tournament/details/useOpenSatellites';

beforeEach(() => {
  db.calls.length = 0;
  reportError.mockReset();
});

describe('the overview reads only the satellites it names', () => {
  it('asks for a few open ones of this event, without structures', async () => {
    db.answer = {
      data: [
        {
          id: 's',
          name: 'Satellite',
          status: 'REGISTERING',
          buy_in_amount: 4.5,
          buy_in_fee: 0.5,
          start_time: '2027-01-02T04:15:00Z',
          current_players: 3,
        },
      ],
      error: null,
    };
    const { result } = renderHook(() => useOpenSatellites('event'));
    await waitFor(() => expect(result.current).toHaveLength(1));
    expect(result.current[0]).toMatchObject({ buyIn: 5, status: 'registering' });
    const call = Object.fromEntries(db.calls.map(([step, ...args]) => [step, args]));
    expect(call.eq).toEqual(['satellite_target_id', 'event']);
    expect(call.limit[0]).toBeLessThanOrEqual(16);
    expect(String(call.select[0])).not.toMatch(/blind_structure|\*/);
  });

  it('shows nothing and reports when the read fails', async () => {
    db.answer = { data: null, error: new Error('no') };
    const { result } = renderHook(() => useOpenSatellites('event'));
    await waitFor(() => expect(reportError).toHaveBeenCalled());
    expect(result.current).toEqual([]);
  });
});
