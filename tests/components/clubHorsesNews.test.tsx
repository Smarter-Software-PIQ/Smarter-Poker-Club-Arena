import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: h.rpc } }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import ClubHorsesNews from '../../src/components/club/ClubHorsesNews';
import { useClubHorsesNews } from '../../src/hooks/useClubHorsesNews';

/** Owner order, 2027-01-02: an owner whose club may have Horses is told once, and it goes when it has been. */
const MAY = {
  success: true,
  available: true,
  refusal: null,
  enabled: false,
  max_horses: null,
  max_chips: null,
  playing: 0,
  chips_out: 0,
  at_risk: 0,
  result: 0,
  bank: 1000,
};
const opened = vi.fn();
function News({
  clubId = 'club-a',
  userId = 'owner',
  revision = 'a',
}: {
  clubId?: string | null;
  userId?: string;
  revision?: string;
}) {
  const news = useClubHorsesNews(clubId, userId, revision);
  return news.show ? (
    <ClubHorsesNews
      onOpen={() => {
        news.told();
        opened();
      }}
      onNotNow={news.told}
    />
  ) : (
    <i>nothing</i>
  );
}
const line = () => screen.queryByText('Nobody To Play With? Add Horses');
const answer = (data: unknown) => h.rpc.mockResolvedValue({ data, error: null });

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
});
afterEach(cleanup);

describe('telling an owner that the club may have Horses', () => {
  it.each([
    ['opening the setting', 'Nobody To Play With? Add Horses', 1],
    ['saying Not Now', 'Not Now', 0],
  ])('goes after %s, and is not asked for again', async (_what, key, times) => {
    answer(MAY);
    render(<News />);
    fireEvent.click(await screen.findByText(key));
    expect(line()).toBeNull();
    expect(opened).toHaveBeenCalledTimes(times);
    cleanup();
    render(<News />);
    expect(line()).toBeNull();
    expect(h.rpc).toHaveBeenCalledTimes(1);
  });

  it('is one answer for one owner in one club', async () => {
    answer(MAY);
    render(<News />);
    fireEvent.click(await screen.findByText('Not Now'));
    cleanup();
    render(<News clubId="club-b" />);
    await waitFor(() => expect(line()).toBeTruthy());
    cleanup();
    render(<News userId="co-owner" />);
    await waitFor(() => expect(line()).toBeTruthy());
  });

  it.each([
    ['a union club', { ...MAY, available: false }],
    ['a club that has asked to join a union', { ...MAY, refusal: 'Your Club Has Asked.' }],
    ['a club that has them on', { ...MAY, enabled: true, max_horses: 3, max_chips: 500 }],
    ['a club that has had them on', { ...MAY, max_horses: 3, max_chips: 500 }],
    ['somebody who does not run the club', { success: false, available: false }],
    ['an answer that is not one', null],
  ])('says nothing to %s', async (_who, data) => {
    answer(MAY);
    const view = render(<News />);
    await waitFor(() => expect(line()).toBeTruthy());
    answer(data);
    view.rerender(<News revision="b" />);
    await waitFor(() => expect(line()).toBeNull());
  });

  it('says nothing when the read fails, and asks nothing without a club', async () => {
    h.rpc.mockResolvedValue({ data: null, error: { message: 'timeout' } });
    render(<News />);
    await waitFor(() => expect(h.rpc).toHaveBeenCalledTimes(1));
    expect(line()).toBeNull();
    cleanup();
    render(<News clubId={null} />);
    expect(h.rpc).toHaveBeenCalledTimes(1);
  });
});
