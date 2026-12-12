/**
 * LAW: an open tab learns of a newer build, prompts at most once every 4 hours,
 * and reloads into it on its own only when nothing can be lost (2026-12-01;
 * 4-hour prompt cooldown added 2026-12-11).
 *
 * Measured 2026-12-01: the owner's open Club Arena tabs ran builds up to three
 * days old, so published fixes did not reach them until a manual reload.
 * Measured 2026-12-11: with frequent deploys, the "New Version Available"
 * Reload/Later popup appeared far too often (every 10-30 minutes as new builds
 * shipped or tabs remounted). src/components/common/NewVersionBanner.tsx
 * compares the running build (VITE_APP_VERSION, src/lib/buildIdentity.ts) with
 * build-info.json `ca_sha` at natural moments only, limits the visible
 * "New Version Available" banner to at most once every 4 hours (persisted in
 * localStorage across builds, tabs, dismissals and reloads), and auto-reloads
 * only while hidden (or back after >= 5 minutes hidden) with no live table,
 * no unsaved work and no cashier route, never twice for the same SHA.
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
  NEW_VERSION_AWAY_RELOAD_MS,
  NEW_VERSION_CHECK_FLOOR_MS,
  NEW_VERSION_LAST_PROMPT_AT_KEY,
  NEW_VERSION_PROMPT_COOLDOWN_MS,
  NEW_VERSION_RELOADED_FOR_KEY,
} from '../src/components/common/NewVersionBanner';
import { holdLiveTables } from '../src/lib/liveTableHold';
import { holdUnsavedWork } from '../src/lib/navigationGuard';

const RUNNING = 'a'.repeat(40);
const NEWER = 'b'.repeat(40);
const NEWEST = 'c'.repeat(40);

let served = RUNNING;
let visibility: DocumentVisibilityState = 'visible';
const fetchMock = vi.fn(
  async () => new Response(JSON.stringify({ ca_sha: served }), { status: 200 })
);
const reload = vi.fn();
const releases: (() => void)[] = [];

function setVisibility(state: DocumentVisibilityState): void {
  visibility = state;
  document.dispatchEvent(new Event('visibilitychange'));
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

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('VITE_APP_VERSION', RUNNING);
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockClear();
  reload.mockClear();
  served = RUNNING;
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
  while (releases.length) releases.pop()?.();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('New Version Available', () => {
  it('shows the banner when production serves a different build', async () => {
    served = NEWER;
    await mount();
    const banner = screen.getByRole('status');
    expect(banner.textContent).toContain('New Version Available');
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Later' })).toBeTruthy();
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/build-info\.json$/);
    expect(reload).not.toHaveBeenCalled();
  });

  it('shows nothing when production serves this build', async () => {
    await mount();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
  });

  it('shows nothing when the served build cannot be read', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('nope', { status: 503 }));
    await mount();
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
  });

  it('Reload reloads into the served build with a cache-busting query', async () => {
    served = NEWER;
    await mount();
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

  it('never auto-reloads while a live table is held, on any route', async () => {
    releases.push(holdLiveTables());
    served = NEWER;
    await mount();
    setVisibility('hidden');
    await flush(NEW_VERSION_AWAY_RELOAD_MS);
    setVisibility('visible');
    await flush();
    setVisibility('hidden');
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
  });

  it('never auto-reloads while unsaved work is held', async () => {
    releases.push(holdUnsavedWork());
    served = NEWER;
    await mount();
    setVisibility('hidden');
    await flush(NEW_VERSION_AWAY_RELOAD_MS);
    setVisibility('visible');
    await flush();
    setVisibility('hidden');
    expect(reload).not.toHaveBeenCalled();
  });

  it('never auto-reloads on a cashier, financial, create-table, or table route', async () => {
    for (const path of [
      '/hub/club-arena/clubs/kings-club/cashier',
      '/hub/club-arena/cashier',
      '/hub/club-arena/table/11111111-1111-1111-1111-111111111111',
      '/hub/club-arena/clubs/kings-club/settlement',
      '/hub/club-arena/clubs/kings-club/financials',
      '/hub/club-arena/clubs/kings-club/create-table',
      '/hub/club-arena/wallet',
    ]) {
      window.history.replaceState({}, '', path);
      served = NEWER;
      await mount();
      setVisibility('hidden');
      await flush();
      expect(reload, path).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it('Later suppresses hidden auto-reload for the dismissed build until a newer build ships', async () => {
    served = NEWER;
    await mount();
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

  it('limits the popup to at most once every 4 hours even when newer builds ship after Later', async () => {
    const FOUR_HOURS_MS = 4 * 60 * 60_000;
    expect(NEW_VERSION_PROMPT_COOLDOWN_MS).toBe(FOUR_HOURS_MS);

    served = NEWER;
    await mount();
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();

    // Dismiss 5 seconds after showing so the 4-hour cooldown extends 5 seconds
    // past the 4h timer tick from mount.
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

    // Once at least 4 hours have elapsed since dismissal, the popup may appear
    // once again and starts a fresh 4-hour cooldown.
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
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
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    await flush();
    expect(localStorage.getItem(NEW_VERSION_LAST_PROMPT_AT_KEY)).toBe(String(Date.now()));

    // Simulate reloading into NEWER, then NEWEST publishing 10 minutes later.
    cleanup();
    vi.stubEnv('VITE_APP_VERSION', NEWER);
    served = NEWEST;
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
    await mount();
    expect(screen.queryByTestId('new-version-banner')).toBeNull();

    // Still suppressed just before 4 hours, allowed once 4 hours have passed.
    await flush(FOUR_HOURS_MS - 2 * NEW_VERSION_CHECK_FLOOR_MS);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
  });

  it('suppresses popups in a second tab or remount for 4 hours once shown', async () => {
    served = NEWER;
    await mount();
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();

    // Remount (or open another tab) 5 minutes later without clicking Later:
    // must not pop up again within 4 hours.
    cleanup();
    await flush(5 * 60_000);
    await mount();
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
  });

  it('hides an open banner when another tab dismisses or reloads via storage event', async () => {
    served = NEWER;
    await mount();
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
    await mount();
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(screen.queryByTestId('new-version-banner')).toBeNull();

    served = NEWEST;
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();

    await flush(FOUR_HOURS_MS - NEW_VERSION_CHECK_FLOOR_MS);
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
  });

  it('ignores corrupted or future-skewed prompt timestamps instead of locking out the banner', async () => {
    localStorage.setItem(NEW_VERSION_LAST_PROMPT_AT_KEY, 'not-a-timestamp');
    served = NEWER;
    await mount();
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();

    cleanup();
    localStorage.setItem(NEW_VERSION_LAST_PROMPT_AT_KEY, String(Date.now() + 60 * 60_000));
    await mount();
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
  });

  it('does not burn the 4-hour prompt cooldown if the tab hides while the version check is in flight', async () => {
    releases.push(holdLiveTables());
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
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
    expect(localStorage.getItem(NEW_VERSION_LAST_PROMPT_AT_KEY)).toBe(String(Date.now()));
  });

  it('native builds skip the feature entirely', async () => {
    native.value = true;
    served = NEWER;
    await mount();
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
    await mount();
    expect(screen.getByTestId('new-version-banner').textContent).not.toContain('—');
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
});
