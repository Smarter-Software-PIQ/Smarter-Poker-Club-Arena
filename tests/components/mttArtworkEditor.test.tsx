import * as clubs from '../../src/utils/clubIdResolver';
import { DEFAULT_SUPABASE_ORIGIN } from '../../src/lib/storageUrl';
import * as banners from '../../src/services/ClubBannerService';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import {
  MttArtworkEditButton,
  MttArtworkEditor,
} from '../../src/components/tournament/MttArtworkEditor';
import { readMttArtworkProjection } from '../../src/services/readMttArtworkProjection';
import { supabase } from '../../src/lib/supabase';
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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
it('renders custom artwork for the resolved route club only in all three previews', async () => {
  const club = '11111111-1111-1111-1111-111111111111';
  const other = '22222222-2222-2222-2222-222222222222';
  const imageUrl =
    DEFAULT_SUPABASE_ORIGIN +
    '/storage/v1/object/public/club-assets/club-cards/' +
    club +
    '-banner-' +
    other +
    '.webp';
  vi.spyOn(clubs, 'resolveClubUUID').mockImplementation(async (key) =>
    key === 'test-club' ? club : other
  );
  const onBusy = vi.fn();
  const editor = (key: string) => (
    <MttArtworkEditor
      tournament={{ ...tournament, club_id: key }}
      value={{ imageUrl }}
      onChange={vi.fn()}
      onBusy={onBusy}
    />
  );
  const { container, rerender } = render(editor('test-club'));
  fireEvent.click(container.querySelector('summary')!);
  await screen.findByText('Live Preview');
  const urls = () =>
    Array.from(container.querySelectorAll('.mtt-scene img'), (el) => el.getAttribute('src'));
  await waitFor(() => expect(urls()).toEqual([imageUrl, imageUrl, imageUrl]));
  rerender(editor('another-club'));
  expect(urls()).not.toContain(imageUrl);
  await waitFor(() =>
    expect(clubs.resolveClubUUID).toHaveBeenCalledWith('another-club', expect.anything())
  );
  expect(urls()).not.toContain(imageUrl);
});

it('uses the verified upload UUID for a club code and keeps the selected art in each preview', async () => {
  const club = '11111111-1111-1111-1111-111111111111';
  const imageUrl =
    DEFAULT_SUPABASE_ORIGIN +
    '/storage/v1/object/public/club-assets/club-cards/' +
    club +
    '-banner-22222222-2222-2222-2222-222222222222.webp';
  const resolve = vi.spyOn(clubs, 'resolveClubUUID').mockResolvedValue(club);
  const upload = vi.spyOn(banners, 'uploadClubBannerImage').mockResolvedValue(imageUrl);
  vi.stubGlobal('createImageBitmap', async () => ({ width: 960, height: 400, close: vi.fn() }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) =>
    cb(new Blob(['converted'], { type: 'image/webp' }))
  );
  const { container } = render(
    <MttArtworkEditButton tournament={{ ...tournament, club_id: '123456' }} />
  );
  fireEvent.click(container.querySelector('summary')!);
  fireEvent.click(await screen.findByRole('checkbox', { name: /I Have Permission/ }));
  fireEvent.change(screen.getByLabelText(/Upload JPG/), {
    target: { files: [new File(['input'], 'club.jpg', { type: 'image/jpeg' })] },
  });
  await screen.findByRole('button', { name: 'Save Artwork' });
  expect(upload).toHaveBeenCalledWith(club, expect.objectContaining({ type: 'image/webp' }));
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(
    Array.from(container.querySelectorAll('.mtt-scene img'), (el) => el.getAttribute('src'))
  ).toEqual([imageUrl, imageUrl, imageUrl]);
});

it('can remove every custom layer to inherit the default after a branding refusal', async () => {
  const onChange = vi.fn();
  const { container } = render(
    <MttArtworkEditor
      tournament={tournament}
      value={{ theme: 'major', feature: 52, frame: 6, includeGuarantee: true }}
      onChange={onChange}
      onBusy={vi.fn()}
    />
  );
  fireEvent.click(container.querySelector('summary')!);
  fireEvent.click(await screen.findByRole('button', { name: 'Clear All Artwork' }));
  expect(onChange).toHaveBeenCalledWith({});
});

it('offers twelve distinct seasonal presets without replacing the sponsor or title settings', async () => {
  const onChange = vi.fn();
  const { container } = render(
    <MttArtworkEditor
      tournament={tournament}
      value={{ imageUrl: 'old', sponsorUrl: 'kept', includeGuarantee: true }}
      onChange={onChange}
      onBusy={vi.fn()}
    />
  );
  fireEvent.click(container.querySelector('summary')!);
  const select = await screen.findByLabelText(/Seasonal Collection/);
  for (let n = 0; n < 12; n++) fireEvent.change(select, { target: { value: String(n) } });
  const picks = onChange.mock.calls.map(([draft]) => draft);
  expect(new Set(picks.map((d) => d.theme)).size).toBe(12);
  expect(new Set(picks.map((d) => d.feature)).size).toBe(12);
  for (const d of picks) {
    expect(d).toMatchObject({ sponsorUrl: 'kept', includeGuarantee: true, rotation: 'fixed' });
    expect(d.imageUrl).toBeUndefined();
  }
});
