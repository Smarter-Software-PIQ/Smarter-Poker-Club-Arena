import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { MttArtworkEditButton } from '../../src/components/tournament/MttArtworkEditor';
import { readMttArtworkProjection } from '../../src/services/readMttArtworkProjection';
import { supabase } from '../../src/lib/supabase';
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const tournament = {
  id: 'test-event',
  club_id: 'test-club',
  name: 'Nightly',
  guaranteed_prize: 35000,
  mtt_artwork: { theme: 'nightly' },
};
it.each([false, true])(
  'saves only presentation data with the previous value, schedule=%s',
  async (schedule) => {
    const rpc = vi.spyOn(supabase, 'rpc').mockReturnValue({
      abortSignal: () => Promise.resolve({ data: { theme: 'major' }, error: null }),
    } as never);
    const { container } = render(
      <MttArtworkEditButton tournament={tournament} schedule={schedule} />
    );
    fireEvent.click(container.querySelector('summary')!);
    fireEvent.click(await screen.findByRole('button', { name: 'Royal lion' }));
    fireEvent.click(
      screen.getByRole('button', { name: schedule ? 'Save Future Artwork' : 'Save Artwork' })
    );
    await screen.findByText('Artwork Saved.');
    expect(rpc).toHaveBeenCalledWith(schedule ? 'set_mtt_schedule_artwork' : 'set_mtt_artwork', {
      [schedule ? 'p_schedule_id' : 'p_tournament_id']: tournament.id,
      p_artwork: { theme: 'major' },
      p_expected: { theme: 'nightly' },
    });
  }
);
it('retries only missing-column reads, never permission failures', async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce({ error: { code: '42703', message: 'missing mtt_artwork' } })
    .mockResolvedValueOnce({ error: null, data: [1] });
  expect(await readMttArtworkProjection(read)).toEqual({ error: null, data: [1] });
  expect(read.mock.calls).toEqual([[', mtt_artwork'], ['']]);
  const denied = vi
    .fn()
    .mockResolvedValue({ error: { code: '42501', message: 'permission denied mtt_artwork' } });
  await readMttArtworkProjection(denied);
  expect(denied).toHaveBeenCalledTimes(1);
});
