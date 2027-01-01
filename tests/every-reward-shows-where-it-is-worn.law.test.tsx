// Six calendar prizes had an equip button and no place in the app that drew them
// (December 30, 2026). A cosmetic reaches the catalog only with a reader.
import { readFileSync, existsSync } from 'node:fs';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../src/lib/supabase', () => ({ supabase: { rpc: api.rpc } }));
import {
  ReplayCover,
  RewardPortrait,
  WornBadges,
} from '../src/components/member-rewards/WornRewards';
import {
  daysAway,
  useWornRewards,
  wornArt,
} from '../src/components/member-rewards/wornRewardState';
import { currentRewardAppearance } from '../src/components/member-rewards/useRewardAppearance';

const catalog = JSON.parse(readFileSync('public/rewards/daily-v2/catalog.json', 'utf8'));
const cosmetics: string[] = catalog.index
  .filter((row: { kind: string }) => row.kind === 'Permanent Cosmetic')
  .map((row: { id: string }) => row.id);
const wear = (item: string, catalogSlot: string) =>
  currentRewardAppearance([{ item, catalogSlot, equippedAt: '', expiresAt: null }], 0);
const me = 'a1234567-1234-1234-1234-123456789123';
afterEach(() => {
  cleanup();
  api.rpc.mockReset();
});
function Profile({ target }: { target: string }) {
  const worn = useWornRewards(me, target);
  return (
    <RewardPortrait worn={worn} size={84}>
      <img alt="Portrait" />
      <WornBadges worn={worn} />
    </RewardPortrait>
  );
}
describe('every reward shows where it is worn', () => {
  it.each(cosmetics)('%s has a reader and its art', (id) => {
    expect(Boolean(wornArt[id]) || Boolean(wear(id, 'deck').deck)).toBe(true);
    if (wornArt[id])
      expect(existsSync(`public/rewards/daily-v2/${wornArt[id].art}.webp`)).toBe(true);
  });
  it('is mounted on both profiles and the hand replay', () => {
    for (const page of ['ProfilePage', 'PublicProfilePage']) {
      const source = readFileSync(`src/pages/${page}.tsx`, 'utf8');
      expect(source).toContain('<RewardPortrait worn={worn}');
      expect(source).toContain('<WornBadges worn={worn}');
    }
    expect(readFileSync('src/pages/HandHistoryPage.tsx', 'utf8')).toContain(
      '<ReplayCover item={rewardLook.cover} />'
    );
  });
  it('draws the frame and badge the server returned', async () => {
    api.rpc.mockResolvedValue({
      data: ['cosmetic-crownframe', 'cosmetic-rivercrest'],
      error: null,
    });
    render(<Profile target={me} />);
    expect(await screen.findByRole('img', { name: 'Crown Frame' })).toBeTruthy();
    expect(screen.getByAltText('River Crest Badge')).toBeTruthy();
  });
  it('keeps a plain portrait when the read fails', async () => {
    api.rpc.mockRejectedValue(new Error('offline'));
    render(<Profile target={me} />);
    await waitFor(() => expect(api.rpc).toHaveBeenCalled());
    expect(screen.getByAltText('Portrait')).toBeTruthy();
    expect(screen.queryByRole('img', { name: 'Crown Frame' })).toBeNull();
  });
  it('titles a replay with the equipped cover', () => {
    render(<ReplayCover item={wear('cosmetic-replaycover', 'cover').cover} />);
    expect(screen.getByText('Final Table Replay')).toBeTruthy();
  });
  it('lights today on the calendar above the workspace paint', () => {
    expect(readFileSync('src/components/member-rewards/RewardCalendar.css', 'utf8')).toContain(
      ".arena-workspace.mr-arena .mr-arena__case .reward-days button.arena-meter[aria-current='date']"
    );
  });
  it('welcomes a player back only after a real absence', () => {
    const row = (date: string) => ({ date, day: 1, items: [], diamonds: 0 });
    const history = [row('2026-12-20'), row('2026-12-11')];
    expect(daysAway({ date: '2026-12-30', claimed: false, history })).toBe(10);
    expect(daysAway({ date: '2026-12-30', claimed: true, history })).toBe(0);
    expect(daysAway({ date: '2026-12-30', claimed: false, history: [] })).toBe(0);
  });
});
