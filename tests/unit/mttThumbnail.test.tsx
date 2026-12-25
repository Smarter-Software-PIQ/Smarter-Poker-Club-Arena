import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { publicMttThumbnail } from '../../src/components/tournament/mttThumbnail';
import { DEFAULT_SUPABASE_ORIGIN } from '../../src/lib/storageUrl';
import {
  notificationTournamentId,
  useMttNotificationArt,
} from '../../src/hooks/useMttNotificationArt';
import { calendarEntry } from '../../src/utils/mttLobbySelection';

const id = 'ad0d0768-756f-4b9f-9bd7-ae6f7ffba752';
const club = '99999999-1111-2222-3333-444444444444';
const imageUrl =
  DEFAULT_SUPABASE_ORIGIN +
  '/storage/v1/object/public/club-assets/club-cards/' +
  club +
  '-banner-' +
  id +
  '.webp';
const event = {
  id,
  club_id: club,
  is_private: false,
  format_contract: 'mtt-v2',
  mtt_artwork: { imageUrl },
};
const notice = {
  type: 'tournament_registered',
  data: { tournament_id: id, imageUrl: 'https://other.test/pic.jpg' },
};
const from = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({ supabase: { from } }));
afterEach(cleanup);
it('uses only verified public MTT artwork on calendar exports and system tiles', () => {
  for (const is_private of [true, null, undefined])
    expect(publicMttThumbnail({ ...event, is_private })).toBeNull();
  expect(publicMttThumbnail({ ...event, format_contract: 'spin-v1' })).toBeNull();
  expect(publicMttThumbnail({ ...event, club_id: id })).not.toBe(imageUrl);
  const src = publicMttThumbnail(event, true);
  expect(src).toBe(imageUrl);
  const download = (image: string | null) =>
    calendarEntry(
      event,
      'Nightly',
      '2030-01-01T00:00:00Z',
      false,
      new Date('2026-12-01'),
      image
    )!.replaceAll('\r\n ', '');
  expect(download(src)).toContain('IMAGE;VALUE=URI;DISPLAY=THUMBNAIL:' + imageUrl);
  expect(download(src)).toContain('URL:https://smarter.poker/hub/club-arena/tournaments/' + id);
  for (const untrusted of [
    notice.data.imageUrl,
    imageUrl + '?token=secret',
    imageUrl + '\r\nATTENDEE:a',
  ])
    expect(download(untrusted)).not.toContain('IMAGE;');
});
it('reads distinct public tournament notices in one request and isolates account changes', async () => {
  for (const item of [
    { ...notice, actor_avatar_url: 'avatar' },
    { ...notice, type: 'club' },
    { ...notice, data: { tournament_id: 'not-an-id' } },
  ])
    expect(notificationTournamentId(item)).toBe('');
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(),
    abortSignal: vi.fn().mockResolvedValue({ data: [event], error: null }),
  };
  from.mockReturnValue(query);
  const { result, rerender } = renderHook(
    (owner) => useMttNotificationArt(owner, [notice, notice]),
    { initialProps: 'viewer' }
  );
  await waitFor(() => expect(result.current?.get(id)).toBe(imageUrl));
  expect(from).toHaveBeenCalledTimes(1);
  expect(query.eq).toHaveBeenCalledWith('is_private', false);
  expect(query.in).toHaveBeenCalledWith('id', [id]);
  rerender('');
  expect(result.current).toBeUndefined();
});
