/**
 * LAW: an open tab learns of a newer build, prompts at most once every 4 hours
 * without disrupting play, deduplicates version checks across tabs, and reloads
 * into it on its own only when nothing can be lost (2026-12-01; 4-hour prompt
 * cooldown & UX hardening 2026-12-11 / 2026-12-12).
 *
 * Measured 2026-12-01: the owner's open Club Arena tabs ran builds up to three
 * days old, so published fixes did not reach them until a manual reload.
 * Measured 2026-12-11: with frequent deploys, the "New Version Available"
 * Reload/Later popup appeared far too often, sat over bottom table/waitlist
 * buttons, interrupted live tables, fired on fresh page loads during CDN
 * propagation, stayed pinned until clicked, and fetched build-info.json
 * separately in every open tab.
 *
 * src/components/common/NewVersionBanner.tsx compares the running build
 * (VITE_APP_VERSION, src/lib/buildIdentity.ts) with build-info.json
 * (readServedBuildInfo in src/utils/lazyWithRetry.ts) at natural moments only,
 * shares fresh answers across tabs via BroadcastChannel + localStorage, limits
 * the visible top-anchored banner to at most once every 4 hours (persisted in
 * localStorage across builds, tabs, dismissals and reloads), defers popups
 * during fresh-load/CDN-settle grace and while any live table is held,
 * auto-dismisses after 20s (pausing on hover/focus) and on Escape, and
 * auto-reloads only while hidden (or back after >= 5 minutes hidden) with no
 * live table, no unsaved work and no cashier route, never twice for the same
 * SHA.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ value: false }));
vi.mock('../src/lib/appBase', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/appBase')>();
  return {
    ...actual,
    get IS_NATIVE_BUILD() {
      return native.value;
    },
  };
});

import NewVersionBanner, {
  NEW_VERSION_AUTO_DISMISS_MS,
  NEW_VERSION_AWAY_RELOAD_MS,
  NEW_VERSION_BUILD_SETTLE_MS,
  NEW_VERSION_CHECK_FLOOR_MS,
  NEW_VERSION_FRESH_LOAD_GRACE_MS,
  NEW_VERSION_LAST_CHECK_KEY,
  NEW_VERSION_LAST_PROMPT_AT_KEY,
  NEW_VERSION_PROMPT_COOLDOWN_MS,
  NEW_VERSION_RELOADED_FOR_KEY,
  parsePromptRecord,
} from '../src/components/common/NewVersionBanner';
import { holdLiveTables } from '../src/lib/liveTableHold';
import { holdUnsavedWork } from '../src/lib/navigationGuard';
import { BUILD_INFO_TAB_CHANNEL } from '../src/lib/tabShare';

const RUNNING = 'a'.repeat(40);
const NEWER = 'b'.repeat(40);
const NEWEST = 'c'.repeat(40);

class FakeBroadcastChannel {
  static open = new Set<FakeBroadcastChannel>();
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor(public name: string) {
    FakeBroadcastChannel.open.add(this);
  }
  postMessage(data: unknown): void {
    const copy = JSON.parse(JSON.stringify(data)) as unknown;
    for (const other of [...FakeBroadcastChannel.open]) {
      if (other !== this && other.name === this.name) {
        other.onmessage?.({ data: copy } as MessageEvent);
      }
    }
  }
  close(): void {
    FakeBroadcastChannel.open.delete(this);
  }
}

let served = RUNNING;
let servedBuiltAt: string | null = null;
let visibility: DocumentVisibilityState = 'visible';
const fetchMock = vi.fn(async () => {
  const payload: Record<string, unknown> = { ca_sha: served };
  if (servedBuiltAt !== null) payload.built_at = servedBuiltAt;
  return new Response(JSON.stringify(payload), { status: 200 });
});
const reload = vi.fn();
const releases: (() => void)[] = [];

function setVisibility(state: DocumentVisibilityState): void {
  act(() => {
    visibility = state;
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

async function flush(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function mount(): Promise<void> {
  render(<NewVersionBanner />);
  await flush();
}

/** Mount and advance past the fresh-load grace window so an eligible banner opens. */
async function mountPastGrace(): Promise<void> {
  await mount();
  await flush(NEW_VERSION_FRESH_LOAD_GRACE_MS);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('VITE_APP_VERSION', RUNNING);
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
  FakeBroadcastChannel.open.clear();
  fetchMock.mockClear();
  reload.mockClear();
  served = RUNNING;
  servedBuiltAt = null;
  visibility = 'visible';
  native.value = false;
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility,
  });
  vi.spyOn(window.location, 'replace').mockImplementation(reload);
  vi.spyOn(window.location, 'reload').mockImplementation(reload);
  window.history.replaceState({}, '', '/hub/club-arena/clubs/kings-club');
  sessionStorage.clear();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  FakeBroadcastChannel.open.clear();
  while (releases.length) releases.pop()?.();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('New Version Available', () => {
  it('waits out fresh-load grace, then shows a top-anchored banner that clears bottom controls', async () => {
    expect(NEW_VERSION_FRESH_LOAD_GRACE_MS).toBe(2 * 60_000);
    served = NEWER;
    await mount();

    // Immediately after page load, must stay hidden during fresh-load grace.
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
    expect(localStorage.getItem(NEW_VERSION_LAST_PROMPT_AT_KEY)).toBeNull();
    await flush(NEW_VERSION_FRESH_LOAD_GRACE_MS - 1);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();

    // Once grace elapses, the banner opens without issuing a second fetch.
    await flush(1);
    const banner = screen.getByRole('status');
    expect(banner.textContent).toContain('New Version Available');
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Later' })).toBeTruthy();
    expect(banner.getAttribute('data-placement')).toBe('top');
    expect(banner.style.bottom).toBe('');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/build-info\.json$/);
    expect(reload).not.toHaveBeenCalled();
  });

  it('waits for CDN build-settle grace when build-info.json reports a brand-new built_at', async () => {
    expect(NEW_VERSION_BUILD_SETTLE_MS).toBe(2 * 60_000);
    await mount();
    // Advance past fresh-load grace first; tab is running the current build.
    await flush(NEW_VERSION_CHECK_FLOOR_MS - 1);

    // A build stamped 30 seconds ago arrives on the 10-minute check (still inside
    // the 2-minute CDN s-maxage + stale-while-revalidate window).
    served = NEWER;
    servedBuiltAt = new Date(Date.now() + 1 - 30_000).toISOString();
    await flush(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
    expect(localStorage.getItem(NEW_VERSION_LAST_PROMPT_AT_KEY)).toBeNull();

    // Still hidden 1ms before the 2-minute settle window completes.
    await flush(NEW_VERSION_BUILD_SETTLE_MS - 30_000 - 1);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();

    // Appears as soon as the build is 2 minutes old, with no extra fetch.
    await flush(1);
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not let a future-skewed built_at timestamp permanently hide the banner', async () => {
    served = NEWER;
    servedBuiltAt = new Date(Date.now() + 60 * 60_000).toISOString();
    await mountPastGrace();
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
  });

  it('shows nothing when production serves this build', async () => {
    await mountPastGrace();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
  });

  it('shows nothing when the served build cannot be read', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('nope', { status: 503 }));
    await mountPastGrace();
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
  });

  it('Reload reloads into the served build with a cache-busting query', async () => {
    served = NEWER;
    await mountPastGrace();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(String(reload.mock.calls[0][0])).toMatch(/[?&]_cb=\d+/);
    expect(sessionStorage.getItem(NEW_VERSION_RELOADED_FOR_KEY)).toBe(NEWER);
  });

  it('auto-reloads once when the tab is hidden and nothing can be lost', async () => {
    served = NEWER;
    await mount();
    expect(reload).not.toHaveBeenCalled();
    setVisibility('hidden');
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
    setVisibility('visible');
    setVisibility('hidden');
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('auto-reloads a tab that comes back after five minutes hidden without burning the 4-hour prompt cooldown', async () => {
    await mount();
    setVisibility('hidden');
    served = NEWER;
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    setVisibility('visible');
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(NEW_VERSION_LAST_PROMPT_AT_KEY)).toBeNull();
  });

  it('does not auto-reload a tab back after less than five minutes hidden', async () => {
    await mount();
    served = NEWER;
    await flush(NEW_VERSION_CHECK_FLOOR_MS - 60_000);
    setVisibility('hidden');
    await flush(60_000);
    setVisibility('visible');
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
    expect(60_000).toBeLessThan(NEW_VERSION_AWAY_RELOAD_MS);
  });

  it('defers both auto-reload and popup while a live table is held, then surfaces in the lobby once tables close', async () => {
    const releaseTable = holdLiveTables();
    releases.push(releaseTable);
    served = NEWER;
    await mountPastGrace();

    // Neither reload nor popup while a live table is open, and cooldown is not burned.
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
    expect(localStorage.getItem(NEW_VERSION_LAST_PROMPT_AT_KEY)).toBeNull();
    setVisibility('hidden');
    await flush(NEW_VERSION_AWAY_RELOAD_MS);
    setVisibility('visible');
    await flush();
    expect(reload).not.toHaveBeenCalled();
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
    expect(localStorage.getItem(NEW_VERSION_LAST_PROMPT_AT_KEY)).toBeNull();

    // Closing the last live table reveals the deferred banner cleanly in the lobby.
    await act(async () => {
      releaseTable();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
    expect(parsePromptRecord(localStorage.getItem(NEW_VERSION_LAST_PROMPT_AT_KEY))).toMatchObject({
      at: Date.now(),
      kind: 'open',
    });
  });

  it('immediately hides an open banner if the player opens a live table', async () => {
    served = NEWER;
    await mountPastGrace();
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();

    let release!: () => void;
    await act(async () => {
      release = holdLiveTables();
      releases.push(release);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
  });

  it('silently auto-reloads after a player leaves their live table and hides the tab without ever popping up', async () => {
    const releaseTable = holdLiveTables();
    releases.push(releaseTable);
    served = NEWER;
    await mountPastGrace();
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
    expect(localStorage.getItem(NEW_VERSION_LAST_PROMPT_AT_KEY)).toBeNull();

    // Player leaves the table and immediately switches tabs -> silent update, no popup.
    setVisibility('hidden');
    await act(async () => {
      releaseTable();
      await vi.advanceTimersByTimeAsync(0);
    });
    setVisibility('hidden');
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
    expect(localStorage.getItem(NEW_VERSION_LAST_PROMPT_AT_KEY)).toBeNull();
  });

  it('never auto-reloads while unsaved work is held', async () => {
    releases.push(holdUnsavedWork());
    served = NEWER;
    await mountPastGrace();
    setVisibility('hidden');
    await flush(NEW_VERSION_AWAY_RELOAD_MS);
    setVisibility('visible');
    await flush();
    setVisibility('hidden');
    expect(reload).not.toHaveBeenCalled();
  });

  it('never auto-reloads on a cashier, financial, create-table, or table route (and suppresses popup on /table/)', async () => {
    for (const path of [
      '/hub/club-arena/clubs/kings-club/cashier',
      '/hub/club-arena/cashier',
      '/hub/club-arena/table/11111111-1111-1111-1111-111111111111',
      '/hub/club-arena/clubs/kings-club/settlement',
      '/hub/club-arena/clubs/kings-club/financials',
      '/hub/club-arena/clubs/kings-club/create-table',
      '/hub/club-arena/wallet',
    ]) {
      localStorage.clear();
      visibility = 'visible';
      window.history.replaceState({}, '', path);
      served = NEWER;
      await mountPastGrace();
      if (path.includes('/table/')) {
        expect(screen.queryByTestId('new-version-banner'), path).toBeNull();
        expect(localStorage.getItem(NEW_VERSION_LAST_PROMPT_AT_KEY), path).toBeNull();
      }
      setVisibility('hidden');
      await flush();
      expect(reload, path).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it('Later suppresses hidden auto-reload for the dismissed build until a newer build ships', async () => {
    served = NEWER;
    await mountPastGrace();
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    setVisibility('hidden');
    await flush();
    expect(reload).not.toHaveBeenCalled();
    setVisibility('visible');
    served = NEWEST;
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
    setVisibility('hidden');
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('auto-dismisses after 20 seconds while keeping the 4-hour cooldown and allowing later silent auto-reload', async () => {
    expect(NEW_VERSION_AUTO_DISMISS_MS).toBe(20_000);
    served = NEWER;
    await mountPastGrace();
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();

    await flush(NEW_VERSION_AUTO_DISMISS_MS - 1);
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();

    await flush(1);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
    expect(localStorage.getItem(NEW_VERSION_LAST_PROMPT_AT_KEY)).not.toBeNull();

    // Auto-dismiss (unlike explicit Later) still allows silent reload when the tab hides.
    setVisibility('hidden');
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('pauses auto-dismiss while hovered or focused and resumes when interaction ends', async () => {
    served = NEWER;
    await mountPastGrace();
    const banner = screen.getByTestId('new-version-banner');

    // Hover halfway through auto-dismiss -> stays open past 20s.
    await flush(NEW_VERSION_AUTO_DISMISS_MS / 2);
    fireEvent.mouseEnter(banner);
    await flush(NEW_VERSION_AUTO_DISMISS_MS * 2);
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();

    // Leaving resumes a full 20s countdown.
    fireEvent.mouseLeave(banner);
    await flush(NEW_VERSION_AUTO_DISMISS_MS - 1);
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();

    // Focus inside also pauses; moving focus between child buttons keeps it paused.
    const reloadBtn = screen.getByRole('button', { name: 'Reload' });
    const laterBtn = screen.getByRole('button', { name: 'Later' });
    fireEvent.focus(reloadBtn);
    await flush(NEW_VERSION_AUTO_DISMISS_MS * 2);
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();

    fireEvent.blur(reloadBtn, { relatedTarget: laterBtn });
    await flush(NEW_VERSION_AUTO_DISMISS_MS * 2);
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();

    // Blurring outside the banner resumes auto-dismiss.
    fireEvent.blur(laterBtn, { relatedTarget: document.body });
    await flush(NEW_VERSION_AUTO_DISMISS_MS);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
  });

  it('dismisses on Escape with the same 4-hour cooldown and build suppression as Later', async () => {
    served = NEWER;
    await mountPastGrace();
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();

    await flush(5_000);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
    expect(parsePromptRecord(localStorage.getItem(NEW_VERSION_LAST_PROMPT_AT_KEY))).toMatchObject({
      at: Date.now(),
      kind: 'dismiss',
    });

    // Hiding immediately after Escape does not auto-reload into the dismissed build.
    setVisibility('hidden');
    await flush();
    expect(reload).not.toHaveBeenCalled();
  });

  it('a failed build-info read does not burn the 10-minute cooldown before online recovers', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('offline', { status: 503 }));
    served = NEWER;
    await mount();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
    // Online 2 seconds later must actually re-check rather than waiting 10 minutes
    await flush(2_000);
    window.dispatchEvent(new Event('online'));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await flush(NEW_VERSION_FRESH_LOAD_GRACE_MS);
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
  });

  it('never loops: a reload already made for this SHA is not repeated', async () => {
    // The previous document reloaded for NEWER, but the CDN still served it
    // the old build, so this document runs RUNNING again.
    sessionStorage.setItem(NEW_VERSION_RELOADED_FOR_KEY, NEWER);
    served = NEWER;
    await mount();
    setVisibility('hidden');
    await flush(NEW_VERSION_AWAY_RELOAD_MS);
    setVisibility('visible');
    await flush();
    setVisibility('hidden');
    expect(reload).not.toHaveBeenCalled();
    // ...but a different, newer build may be reloaded into once.
    setVisibility('visible');
    served = NEWEST;
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
    setVisibility('hidden');
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(NEW_VERSION_RELOADED_FOR_KEY)).toBe(NEWEST);
  });

  it('never checks while hidden', async () => {
    visibility = 'hidden';
    await mount();
    await flush(3 * NEW_VERSION_CHECK_FLOOR_MS);
    window.dispatchEvent(new Event('online'));
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    setVisibility('visible');
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('checks at most once per ten minutes while visible', async () => {
    await mount();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    setVisibility('hidden');
    setVisibility('visible');
    window.dispatchEvent(new Event('online'));
    await flush(NEW_VERSION_CHECK_FLOOR_MS - 1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await flush(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('checks again when the browser comes back online after the floor', async () => {
    await mount();
    setVisibility('hidden');
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
    setVisibility('visible');
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    setVisibility('hidden');
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
    visibility = 'visible';
    window.dispatchEvent(new Event('online'));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('deduplicates build-info.json checks across tabs via BroadcastChannel and fresh cache', async () => {
    // Tab 1 opens and verifies RUNNING (1 fetch total).
    render(<NewVersionBanner />);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(NEW_VERSION_LAST_CHECK_KEY)).not.toBeNull();

    // Tab 2 opens 30 seconds later on the same build -> stands on fresh cache (still 1 fetch).
    await flush(30_000);
    render(<NewVersionBanner />);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 9m 30s later (10m from Tab 1's read), Tab 1 fetches NEWER and broadcasts on
    // BUILD_INFO_TAB_CHANNEL -> Tab 2 adopts it and does not issue a duplicate fetch at 10m 30s.
    served = NEWER;
    await flush(NEW_VERSION_CHECK_FLOOR_MS - 30_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // Exactly one tab shows the banner (4-hour cooldown prevents both tabs popping up).
    expect(screen.getAllByTestId('new-version-banner')).toHaveLength(1);

    // Advance past Tab 2's original 10-minute mark -> still only 2 fetches total!
    await flush(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects a pre-boot cached build-info mismatch so a freshly opened tab on a newer build never prompts backwards', async () => {
    // Tab 1 (on RUNNING) cached { sha: RUNNING } 30 seconds before Tab 2 booted on NEWER.
    const earlier = Date.now();
    localStorage.setItem(
      NEW_VERSION_LAST_CHECK_KEY,
      JSON.stringify({
        kind: 'served-build-info',
        v: 1,
        sha: RUNNING,
        builtAt: null,
        readAt: earlier,
      })
    );
    await flush(30_000);

    // Production now serves NEWER, and Tab 2 boots running NEWER.
    vi.stubEnv('VITE_APP_VERSION', NEWER);
    served = NEWER;
    await mountPastGrace();

    // Tab 2 refused the stale pre-boot mismatch, fetched production directly, and showed no banner.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
  });

  it('ignores malformed or future-skewed BroadcastChannel messages', async () => {
    await mountPastGrace();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const sender = new FakeBroadcastChannel(BUILD_INFO_TAB_CHANNEL);
    await act(async () => {
      sender.postMessage({ kind: 'wrong', v: 1, sha: NEWER, builtAt: null, readAt: Date.now() });
      sender.postMessage({
        kind: 'served-build-info',
        v: 1,
        sha: NEWER,
        builtAt: null,
        readAt: Date.now() + 60_000,
      });
      sender.postMessage({
        kind: 'served-build-info',
        v: 1,
        sha: '',
        builtAt: null,
        readAt: Date.now(),
      });
    });
    sender.close();
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
  });

  it('limits the popup to at most once every 4 hours even when newer builds ship after Later', async () => {
    const FOUR_HOURS_MS = 4 * 60 * 60_000;
    expect(NEW_VERSION_PROMPT_COOLDOWN_MS).toBe(FOUR_HOURS_MS);

    served = NEWER;
    await mountPastGrace();
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();

    // Dismiss 5 seconds after showing so the 4-hour cooldown extends past the 4h tick.
    await flush(5_000);
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(screen.queryByTestId('new-version-banner')).toBeNull();

    // Even when brand-new builds ship 10 minutes later and throughout the next
    // 3h 59m 55s, the popup must not reappear.
    served = NEWEST;
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();

    served = 'd'.repeat(40);
    await flush(FOUR_HOURS_MS - NEW_VERSION_CHECK_FLOOR_MS - 5_000);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();

    // Advance exactly to the next 10-minute check tick (4h 10m from mount,
    // 4h 07m 55s after dismissal — before the 20s auto-dismiss elapses).
    await flush(NEW_VERSION_CHECK_FLOOR_MS - NEW_VERSION_FRESH_LOAD_GRACE_MS);
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(screen.queryByTestId('new-version-banner')).toBeNull();

    served = 'e'.repeat(40);
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
  });

  it('Reload starts a 4-hour cooldown across documents when another build ships soon after', async () => {
    const FOUR_HOURS_MS = 4 * 60 * 60_000;
    served = NEWER;
    await mountPastGrace();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    await flush();
    expect(parsePromptRecord(localStorage.getItem(NEW_VERSION_LAST_PROMPT_AT_KEY))).toMatchObject({
      at: Date.now(),
      kind: 'dismiss',
    });

    // Simulate reloading into NEWER, then NEWEST publishing 10 minutes later.
    cleanup();
    vi.stubEnv('VITE_APP_VERSION', NEWER);
    served = NEWEST;
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
    await mountPastGrace();
    expect(screen.queryByTestId('new-version-banner')).toBeNull();

    // Doc 2 mounted at +10m (past grace at +12m); check ticks land at +20m, ..., +4h00m.
    // Still suppressed 1ms before 4 hours, allowed at the exact 4-hour check tick.
    await flush(FOUR_HOURS_MS - NEW_VERSION_CHECK_FLOOR_MS - NEW_VERSION_FRESH_LOAD_GRACE_MS - 1);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
    await flush(1);
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
  });

  it('suppresses popups in a second tab or remount for 4 hours once shown', async () => {
    served = NEWER;
    await mountPastGrace();
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();

    // Remount (or open another tab) 5 minutes later without clicking Later:
    // must not pop up again within 4 hours.
    cleanup();
    await flush(5 * 60_000);
    await mountPastGrace();
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
  });

  it('hides an open banner when another tab dismisses or reloads via storage event', async () => {
    served = NEWER;
    await mountPastGrace();
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();

    await flush(5_000);
    const updated = String(Date.now());
    localStorage.setItem(NEW_VERSION_LAST_PROMPT_AT_KEY, updated);
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: NEW_VERSION_LAST_PROMPT_AT_KEY,
          newValue: updated,
        })
      );
    });
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
  });

  it('still enforces the 4-hour cooldown in memory when localStorage refuses writes', async () => {
    const FOUR_HOURS_MS = 4 * 60 * 60_000;
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('quota exceeded', 'QuotaExceededError');
    });

    served = NEWER;
    await mountPastGrace();
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(screen.queryByTestId('new-version-banner')).toBeNull();

    served = NEWEST;
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();

    // Advance to the next check tick past 4h (4h 10m from mount, 4h 08m after Later).
    await flush(FOUR_HOURS_MS - NEW_VERSION_FRESH_LOAD_GRACE_MS);
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
  });

  it('ignores corrupted or future-skewed prompt timestamps instead of locking out the banner', async () => {
    localStorage.setItem(NEW_VERSION_LAST_PROMPT_AT_KEY, 'not-a-timestamp');
    served = NEWER;
    await mountPastGrace();
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();

    cleanup();
    localStorage.setItem(NEW_VERSION_LAST_PROMPT_AT_KEY, String(Date.now() + 60 * 60_000));
    await mountPastGrace();
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
  });

  it('does not burn the 4-hour prompt cooldown if the tab hides while the version check is in flight', async () => {
    releases.push(holdUnsavedWork());
    let resolveFetch!: (response: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        })
    );

    render(<NewVersionBanner />);
    await act(async () => {
      setVisibility('hidden');
      resolveFetch(new Response(JSON.stringify({ ca_sha: NEWER }), { status: 200 }));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.queryByTestId('new-version-banner')).toBeNull();
    expect(localStorage.getItem(NEW_VERSION_LAST_PROMPT_AT_KEY)).toBeNull();

    await act(async () => {
      setVisibility('visible');
      await vi.advanceTimersByTimeAsync(NEW_VERSION_FRESH_LOAD_GRACE_MS);
    });
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
    expect(parsePromptRecord(localStorage.getItem(NEW_VERSION_LAST_PROMPT_AT_KEY))).toMatchObject({
      at: Date.now(),
      kind: 'open',
    });
  });

  it('native builds skip the feature entirely', async () => {
    native.value = true;
    served = NEWER;
    await mountPastGrace();
    setVisibility('hidden');
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
    setVisibility('visible');
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });

  it('the copy has no em dash', async () => {
    served = NEWER;
    await mountPastGrace();
    expect(screen.getByTestId('new-version-banner').textContent).not.toContain('—');
  });

  it('closes its BroadcastChannel and discards in-flight fetches cleanly on unmount', async () => {
    let resolveFetch!: (response: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        })
    );

    const { unmount } = render(<NewVersionBanner />);
    expect(FakeBroadcastChannel.open.size).toBe(1);

    unmount();
    expect(FakeBroadcastChannel.open.size).toBe(0);

    await act(async () => {
      resolveFetch(new Response(JSON.stringify({ ca_sha: NEWER }), { status: 200 }));
      await vi.advanceTimersByTimeAsync(NEW_VERSION_FRESH_LOAD_GRACE_MS);
    });
    expect(localStorage.getItem(NEW_VERSION_LAST_CHECK_KEY)).toBeNull();
    expect(localStorage.getItem(NEW_VERSION_LAST_PROMPT_AT_KEY)).toBeNull();
  });

  it('handles rapid table-enter/exit during CDN build-settle grace without premature prompts or leaked timers', async () => {
    await mount();
    await flush(NEW_VERSION_CHECK_FLOOR_MS - 1);

    // Brand-new build arrives 20s old -> 100s settle grace remaining.
    served = NEWER;
    servedBuiltAt = new Date(Date.now() + 1 - 20_000).toISOString();
    await flush(1);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();

    // Rapidly enter and exit live tables during settle grace.
    const r1 = holdLiveTables();
    await flush(30_000);
    r1();
    const r2 = holdLiveTables();
    await flush(30_000);
    r2();
    // Still 40s of settle grace remaining -> must stay hidden.
    expect(screen.queryByTestId('new-version-banner')).toBeNull();

    // Enter a table right before settle grace ends, then wait past settle grace.
    const r3 = holdLiveTables();
    releases.push(r3);
    await flush(50_000);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();

    // Leave table on /table/ route -> still hidden until route leaves /table/.
    window.history.replaceState(
      {},
      '',
      '/hub/club-arena/table/11111111-1111-1111-1111-111111111111'
    );
    await act(async () => {
      r3();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByTestId('new-version-banner')).toBeNull();

    // Navigate back to lobby -> popstate surfaces deferred banner immediately.
    window.history.replaceState({}, '', '/hub/club-arena/clubs/kings-club');
    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
  });

  it('sets polite atomic ARIA status, respects defaultPrevented Escape, and restores focus on Escape dismiss', async () => {
    const outsideBtn = document.createElement('button');
    outsideBtn.textContent = 'Lobby Action';
    document.body.appendChild(outsideBtn);
    outsideBtn.focus();

    served = NEWER;
    await mountPastGrace();
    const banner = screen.getByRole('status');
    expect(banner.getAttribute('aria-live')).toBe('polite');
    expect(banner.getAttribute('aria-atomic')).toBe('true');
    expect(banner.getAttribute('aria-label')).toBe('New Version Available');

    // A modal that already called preventDefault() on Escape keeps the banner open.
    const prevented = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    prevented.preventDefault();
    await act(async () => {
      window.dispatchEvent(prevented);
    });
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();

    // Tabbing into the banner from outsideBtn and pressing Escape restores focus.
    const laterBtn = screen.getByRole('button', { name: 'Later' });
    fireEvent.focus(laterBtn, { relatedTarget: outsideBtn });
    laterBtn.focus();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    });
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
    expect(document.activeElement).toBe(outsideBtn);
    outsideBtn.remove();
  });

  it('resumes auto-dismiss when returning from a hidden tab even if hovered before hiding', async () => {
    releases.push(holdUnsavedWork());
    served = NEWER;
    await mountPastGrace();
    const banner = screen.getByTestId('new-version-banner');

    fireEvent.mouseEnter(banner);
    setVisibility('hidden');
    setVisibility('visible');
    await flush(NEW_VERSION_AUTO_DISMISS_MS);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
  });

  it('deduplicates cross-tab checks via storage event when BroadcastChannel is unavailable and dedupes same-ms prompt events', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    await mountPastGrace();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Another tab checks and writes NEW_VERSION_LAST_CHECK_KEY to localStorage.
    await flush(60_000);
    const sharedPayload = JSON.stringify({
      kind: 'served-build-info',
      v: 1,
      sha: NEWER,
      builtAt: null,
      readAt: Date.now(),
    });
    localStorage.setItem(NEW_VERSION_LAST_CHECK_KEY, sharedPayload);
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: NEW_VERSION_LAST_CHECK_KEY,
          newValue: sharedPayload,
        })
      );
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Same-millisecond prompt write from another tab still hides this tab's duplicate banner.
    const sameMs = String(Date.now());
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: NEW_VERSION_LAST_PROMPT_AT_KEY,
          newValue: sameMs,
        })
      );
    });
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
  });

  it('does not let a slow fetch overwrite a fresher BroadcastChannel build answer', async () => {
    let resolveSlowFetch!: (response: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveSlowFetch = resolve;
        })
    );

    render(<NewVersionBanner />);
    await flush(1_000);

    // While the initial fetch (started at t=0) is still in flight, another tab broadcasts NEWEST at t=1000.
    const peer = new FakeBroadcastChannel(BUILD_INFO_TAB_CHANNEL);
    await act(async () => {
      peer.postMessage({
        kind: 'served-build-info',
        v: 1,
        sha: NEWEST,
        builtAt: null,
        readAt: Date.now(),
      });
    });
    peer.close();

    // Now the slow fetch from t=0 resolves with stale RUNNING -> must NOT overwrite NEWEST.
    await act(async () => {
      resolveSlowFetch(new Response(JSON.stringify({ ca_sha: RUNNING }), { status: 200 }));
      await vi.advanceTimersByTimeAsync(NEW_VERSION_FRESH_LOAD_GRACE_MS);
    });
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
  });

  it('ignores Escape while an aria-modal dialog is open so closing a modal never dismisses the banner or burns cooldown', async () => {
    served = NEWER;
    await mountPastGrace();
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
    const openedRecord = parsePromptRecord(localStorage.getItem(NEW_VERSION_LAST_PROMPT_AT_KEY));
    expect(openedRecord?.kind).toBe('open');

    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    document.body.appendChild(modal);

    try {
      await flush(5_000);
      await act(async () => {
        // Modal does NOT call preventDefault() on Escape; the banner must still stand down.
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
      });
      expect(screen.getByTestId('new-version-banner')).toBeTruthy();
      expect(parsePromptRecord(localStorage.getItem(NEW_VERSION_LAST_PROMPT_AT_KEY))).toEqual(
        openedRecord
      );
    } finally {
      modal.remove();
    }

    // Because Escape was ignored while the modal was open, dismissedRef was NOT set,
    // so hiding the tab later can still perform a clean silent auto-reload.
    setVisibility('hidden');
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('resolves same-millisecond two-tab open claims deterministically so exactly one tab stays visible', async () => {
    served = NEWER;
    await mountPastGrace();
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();

    const ourRecord = parsePromptRecord(localStorage.getItem(NEW_VERSION_LAST_PROMPT_AT_KEY));
    expect(ourRecord).not.toBeNull();
    expect(ourRecord!.kind).toBe('open');
    expect(ourRecord!.tabId).toBeTruthy();

    // Case 1: A peer tab with a lexicographically LARGER tabId opens at the exact same ms.
    // Our tab wins the tie-break and stays visible (no mutual hiding!).
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: NEW_VERSION_LAST_PROMPT_AT_KEY,
          newValue: JSON.stringify({
            at: ourRecord!.at,
            tabId: 'zzz-peer-tab',
            kind: 'open',
          }),
        })
      );
    });
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();

    // Case 2: A peer tab with a lexicographically SMALLER tabId opens at the exact same ms.
    // Our tab loses the tie-break and hides, leaving the winning peer as the single visible banner.
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: NEW_VERSION_LAST_PROMPT_AT_KEY,
          newValue: JSON.stringify({
            at: ourRecord!.at,
            tabId: '000-peer-tab',
            kind: 'open',
          }),
        })
      );
    });
    expect(screen.queryByTestId('new-version-banner')).toBeNull();

    // Case 3: An explicit same-ms `dismiss` from ANY tabId (even lexicographically larger)
    // always hides peer tabs.
    cleanup();
    localStorage.clear();
    await mountPastGrace();
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
    const secondRecord = parsePromptRecord(localStorage.getItem(NEW_VERSION_LAST_PROMPT_AT_KEY));
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: NEW_VERSION_LAST_PROMPT_AT_KEY,
          newValue: JSON.stringify({
            at: secondRecord!.at,
            tabId: 'zzz-peer-tab',
            kind: 'dismiss',
          }),
        })
      );
    });
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
  });
});

describe('the holds are wired where the work lives', () => {
  const source = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');

  it('MultiTablePage holds live tables while a table tab is open', () => {
    expect(source('src/pages/MultiTablePage.tsx')).toMatch(
      /holdsOpenTable \? holdLiveTables\(\) : undefined/
    );
  });

  it.each([
    'src/pages/ClubSettingsPage.tsx',
    'src/components/club/TickerManagementPanel.tsx',
    'src/components/club/ClubMessageManagementPanel.tsx',
    'src/hooks/useLiveBonusGuard.ts',
    'src/pages/MemberManagementPage.tsx',
    'src/pages/club/ClubRosterExportPage.tsx',
    'src/components/club/MemberCreditEditor.tsx',
    'src/components/club/MemberRakebackEditor.tsx',
    'src/components/agent/ChipTransferModal.tsx',
    'src/components/wallet/WalletCashierModal.tsx',
    'src/components/club/CreateTournamentModal.tsx',
  ])('%s holds unsaved work while dirty or active', (path) => {
    expect(source(path)).toMatch(/holdUnsavedWork\(\)/);
  });

  it('the app shell mounts the banner once', () => {
    expect(source('src/App.tsx').match(/<NewVersionBanner \/>/g)).toHaveLength(1);
  });

  it('NewVersionBanner anchors to the top below #global-header and --mtt-ticker-h rather than bottom controls', () => {
    const src = source('src/components/common/NewVersionBanner.tsx');
    expect(src).toMatch(/top:\s*['"]calc\(var\(--ca-global-header-height[^'"]*--mtt-ticker-h/);
    expect(src).not.toMatch(/\bbottom:\s*['"]calc\(/);
  });
});
