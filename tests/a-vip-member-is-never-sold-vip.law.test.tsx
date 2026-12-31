/**
 * A VIP MEMBER IS NEVER SOLD VIP (Dan, 2026-12-31: "JOEMAMA HAS VIP, AND IT
 * STILL BROUGHT HIM TO THE SIGN UP FOR VIP PAGE").
 *
 * Two ways it happened here. A purchase on the World Hub reached the menu and
 * nothing else, so a table open beside the checkout kept selling. And "could not
 * tell" was read as "not a member" by the screens below.
 */
import { readFileSync } from 'node:fs';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const channels = vi.hoisted(() => [] as { name: string; onmessage?: (e: unknown) => void }[]);
const server = vi.hoisted(() => ({
  read: vi.fn(),
  hud: { packet: { access: 'locked', seats: {} } } as Record<string, unknown>,
}));
// The real bus: the wiring from the channel to the readers is what is tested.
vi.unmock('../src/core/MasterBus');
vi.mock('../src/services/vipEntitlement', async (load) => ({
  ...(await load<object>()),
  heldVipEntitlement: () => null,
  readVipEntitlement: server.read,
}));
vi.mock('../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: { id: 'player' } }) }));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn(), reportWarning: vi.fn() }));
vi.mock('../src/components/hud/playerHudContextValue', () => ({
  usePlayerHudContext: () => ({ hud: server.hud, active: true, viewerId: 'player' }),
}));

const answer = (member: boolean) => ({
  state: member ? 'vip' : 'none',
  isMember: member,
  endsAt: null,
  features: {},
  allowances: {},
});

async function load() {
  vi.resetModules();
  const { useUserStore } = await import('../src/stores/useUserStore');
  useUserStore.setState({ user: { id: 'player' } } as never);
  return import('../src/hooks/useVIP');
}

beforeEach(() => {
  channels.length = 0;
  server.read.mockReset();
  vi.stubGlobal(
    'BroadcastChannel',
    class {
      onmessage?: (e: unknown) => void;
      constructor(public name: string) {
        channels.push(this);
      }
      postMessage() {}
      close() {}
    }
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('VIP bought on the World Hub', () => {
  it('opens an already open table, with no reload and no tab change', async () => {
    const { useVIPStatus } = await load();
    server.read.mockResolvedValue(answer(false));
    const { result } = renderHook(() => useVIPStatus());
    await waitFor(() => expect(result.current).toMatchObject({ known: true, isMember: false }));
    server.read.mockResolvedValue(answer(true));
    const hub = channels.filter((c) => c.name === 'smarter_poker_vip_sync');
    expect(hub).toHaveLength(1);
    act(() => hub[0].onmessage?.({ data: 'refresh_vip' }));
    await waitFor(() => expect(result.current.isMember).toBe(true));
    // A fresh read: the held "no" is two seconds old at most, and still a no.
    expect(server.read).toHaveBeenLastCalledWith('player', { fresh: true });
  });

  it('is read again when the player comes back to the tab', async () => {
    const { useVIPStatus } = await load();
    server.read.mockResolvedValue(answer(false));
    const { result } = renderHook(() => useVIPStatus());
    await waitFor(() => expect(result.current.known).toBe(true));
    server.read.mockResolvedValue(answer(true));
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await waitFor(() => expect(result.current.isMember).toBe(true));
  });
});

describe('the table HUD key, when the engine answers "locked"', () => {
  const key = () => screen.queryByRole('button', { name: /Smarter HUD, A VIP Feature/ });
  it('offers VIP only to a player the server says is not VIP', async () => {
    await load();
    const { HudTableKey } = await import('../src/components/hud/HudTableKey');
    server.read.mockRejectedValue(new Error('offline'));
    render(<HudTableKey />);
    await act(async () => {});
    expect(key()).toBeNull();
    cleanup();
    server.read.mockResolvedValue(answer(true));
    render(<HudTableKey />);
    await act(async () => {});
    expect(key()).toBeNull();
    cleanup();
    server.read.mockResolvedValue(answer(false));
    render(<HudTableKey />);
    await waitFor(() => expect(key()).not.toBeNull());
  });
});

describe('a copy that is behind, or a read that failed, sells nothing', () => {
  const read = (file: string) => readFileSync(file, 'utf8');
  it('the header store says when it does not know yet', () => {
    const store = read('src/stores/useHeaderDataStore.ts');
    expect(store.match(/_vipKnown: false,/g)).toHaveLength(3);
    expect(store).toContain("_vipKnown: state._vipKnown || has('is_vip'),");
  });
  it('the profile and the stats lock follow a purchase', () => {
    for (const file of ['src/pages/ProfilePage.tsx', 'src/pages/stats/useStatsRefreshInputs.ts'])
      expect(read(file), file).toMatch(
        /subscribe\('ENTITLEMENTS_CHANGED'[\s\S]{0,160}category === 'vip'/
      );
  });
});
