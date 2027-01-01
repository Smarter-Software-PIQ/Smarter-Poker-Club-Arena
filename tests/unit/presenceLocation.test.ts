/**
 * Where an online member is (Dan, 2026-12-31): the label is chosen from the
 * route, never typed, and the same page is not said twice inside the resend
 * window.
 *
 * Second version (same day): only the window being looked at reports, the
 * arena is silent while a hub page fills the active tab, a table is said with
 * its id as seated or watching, and idle is said. The reader's parsing moved
 * to tests/unit/memberLocation.test.ts with the one answer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
const active = { on: true };
vi.mock('../../src/lib/presenceHeartbeat', () => ({ activeStatusEnabled: () => active.on }));

import {
  arenaLocation,
  arenaPageLabel,
  currentPresenceScene,
  FOCUS_KEY,
  FOCUS_REFRESH_MS,
  FOCUS_STALE_MS,
  gestureClaims,
  IDLE_AFTER_MS,
  isIdle,
  onPresenceSceneChange,
  readFocus,
  reportPresenceLocation,
  resetPresenceLocationForTests,
  setPresenceScene,
  windowMayReport,
  writeFocus,
} from '../../src/lib/presenceLocation';

beforeEach(() => {
  rpc.mockReset().mockResolvedValue({ error: null });
  resetPresenceLocationForTests();
  active.on = true;
});

describe('arenaPageLabel', () => {
  it.each([
    ['/', 'Lobby'],
    ['/clubs/kings-club', 'Club Lobby'],
    ['/clubs/kings-club/members/abc', 'Player Management'],
    ['/clubs/kings-club/cashier/statements', 'Cashier'],
    ['/clubs/kings-club/wheel', 'Diamond Games'],
    ['/table/1234', 'Poker Table'],
    ['/tournaments/1234', 'Tournament Lobby'],
    ['/hand-history', 'Hand History'],
    ['/vip', 'VIP'],
    ['/somewhere-new', 'Lobby'],
  ])('%s is %s', (path, label) => {
    expect(arenaPageLabel(path)).toBe(label);
  });

  it('only ever yields a label the database accepts', () => {
    for (const path of ['/', '/clubs/x/data', '/wallet', '/unions/1', '/help', '/profile/2'])
      expect(arenaPageLabel(path)).toMatch(/^[A-Za-z0-9][A-Za-z0-9 &.+-]{0,39}$/);
  });
});

describe('reportPresenceLocation', () => {
  it('says a page once, again when it changes, and nothing with Active Status off', async () => {
    await reportPresenceLocation('u', '/wallet');
    await reportPresenceLocation('u', '/wallet');
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('fn_report_presence_location', {
      p_area: 'Club Arena',
      p_page: 'Wallet',
    });
    await reportPresenceLocation('u', '/vip');
    expect(rpc).toHaveBeenCalledTimes(2);
    active.on = false;
    await reportPresenceLocation('u', '/stats');
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('says it again after a report that did not land', async () => {
    rpc.mockResolvedValueOnce({ error: { message: 'offline' } });
    await reportPresenceLocation('u', '/wallet');
    await reportPresenceLocation('u', '/wallet');
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});

const TABLE = '3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b';

describe('arenaLocation', () => {
  it('is the route label away from a table, whatever scene lingers', () => {
    expect(arenaLocation('/wallet', { kind: 'hub' })).toEqual({ page: 'Wallet', tableId: null });
  });

  it('says nothing while a hub page fills the active tab', () => {
    expect(arenaLocation('/play', { kind: 'hub' })).toBeNull();
  });

  it('says seated or watching from what the table page said, never from the address', () => {
    expect(arenaLocation('/table/x', { kind: 'table', tableId: TABLE, seated: true })).toEqual({
      page: 'Poker Table',
      tableId: TABLE,
    });
    expect(arenaLocation('/table/x', { kind: 'table', tableId: TABLE, seated: false })).toEqual({
      page: 'Watching A Table',
      tableId: TABLE,
    });
    // No scene yet (the table is still loading): the page alone, as before.
    expect(arenaLocation('/table/x', null)).toEqual({ page: 'Poker Table', tableId: null });
    // Only a real table id is ever sent.
    expect(
      arenaLocation('/play', { kind: 'table', tableId: 'lobby-tab-1', seated: false })
    ).toEqual({ page: 'Watching A Table', tableId: null });
  });
});

describe('the scene the table pages say', () => {
  it('the newest scene is in front, and a change is heard once', () => {
    const heard = vi.fn();
    onPresenceSceneChange(heard);
    setPresenceScene('table:a', { kind: 'table', tableId: TABLE, seated: false });
    setPresenceScene('table:a', { kind: 'table', tableId: TABLE, seated: false });
    expect(heard).toHaveBeenCalledTimes(1);
    setPresenceScene('hub:1', { kind: 'hub' });
    expect(currentPresenceScene()).toEqual({ kind: 'hub' });
    setPresenceScene('hub:1', null);
    setPresenceScene('hub:1', null);
    expect(currentPresenceScene()).toEqual({ kind: 'table', tableId: TABLE, seated: false });
    expect(heard).toHaveBeenCalledTimes(3);
  });
});

describe('only the window being looked at reports', () => {
  const store = () => {
    const kept = new Map<string, string>();
    return {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    };
  };

  it('writes and reads the record the World Hub shares', () => {
    const storage = store();
    expect(readFocus(storage)).toBeNull();
    expect(writeFocus(storage, 'w1', 1000)).toBe(true);
    expect(storage.getItem(FOCUS_KEY)).toBe('{"id":"w1","at":1000}');
    expect(readFocus(storage)).toEqual({ id: 'w1', at: 1000 });
    storage.setItem(FOCUS_KEY, '{"id":7}');
    expect(readFocus(storage)).toBeNull();
    storage.setItem(FOCUS_KEY, 'not json');
    expect(readFocus(storage)).toBeNull();
  });

  it('blocked storage never silences a lone window', () => {
    const blocked = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(readFocus(blocked)).toBeNull();
    expect(writeFocus(blocked, 'w1', 1)).toBe(false);
    expect(writeFocus(null, 'w1', 1)).toBe(false);
    expect(windowMayReport(readFocus(blocked), 'w1', 5)).toBe(true);
  });

  it('a window reports when the record is its own, given up, stale or missing', () => {
    const now = 10_000_000;
    expect(windowMayReport(null, 'w1', now)).toBe(true);
    expect(windowMayReport({ id: 'w1', at: now - 10 }, 'w1', now)).toBe(true);
    expect(windowMayReport({ id: 'w2', at: now - 10 }, 'w1', now)).toBe(false);
    expect(windowMayReport({ id: 'w2', at: now - FOCUS_STALE_MS }, 'w1', now)).toBe(false);
    expect(windowMayReport({ id: 'w2', at: now - FOCUS_STALE_MS - 1 }, 'w1', now)).toBe(true);
    // Hidden windows write at 0: nobody waits them out.
    expect(windowMayReport({ id: 'w2', at: 0 }, 'w1', now)).toBe(true);
  });

  it('a gesture takes the claim, refreshes an old one, and a scroll never does', () => {
    const now = 10_000_000;
    expect(gestureClaims('pointerdown', null, 'w1', now)).toBe(true);
    expect(gestureClaims('keydown', { id: 'w2', at: now }, 'w1', now)).toBe(true);
    expect(gestureClaims('pointermove', { id: 'w1', at: now - 5 }, 'w1', now)).toBe(false);
    expect(
      gestureClaims('pointermove', { id: 'w1', at: now - FOCUS_REFRESH_MS - 1 }, 'w1', now)
    ).toBe(true);
    expect(gestureClaims('scroll', { id: 'w2', at: now }, 'w1', now)).toBe(false);
    expect(gestureClaims('scroll', null, 'w1', now)).toBe(false);
  });

  it('idle begins at three minutes without input', () => {
    expect(IDLE_AFTER_MS).toBe(180_000);
    expect(isIdle(0, IDLE_AFTER_MS - 1)).toBe(false);
    expect(isIdle(0, IDLE_AFTER_MS)).toBe(true);
    expect(isIdle(Number.NaN, 5)).toBe(false);
  });
});

describe('what a report carries', () => {
  it('a window that does not hold the claim says nothing', async () => {
    expect(await reportPresenceLocation('u', '/wallet', { mayReport: false })).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('says nothing from the arena while a hub page fills the active tab', async () => {
    setPresenceScene('hub:1', { kind: 'hub' });
    expect(await reportPresenceLocation('u', '/play')).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
    setPresenceScene('hub:1', null);
    expect(await reportPresenceLocation('u', '/play')).toBe(true);
  });

  it('a table carries its id; taking the seat and going idle are each said at once', async () => {
    setPresenceScene('table:a', { kind: 'table', tableId: TABLE, seated: false });
    await reportPresenceLocation('u', '/table/a');
    expect(rpc).toHaveBeenLastCalledWith('fn_report_presence_location', {
      p_area: 'Club Arena',
      p_page: 'Watching A Table',
      p_table_id: TABLE,
    });
    setPresenceScene('table:a', { kind: 'table', tableId: TABLE, seated: true });
    await reportPresenceLocation('u', '/table/a');
    expect(rpc).toHaveBeenLastCalledWith('fn_report_presence_location', {
      p_area: 'Club Arena',
      p_page: 'Poker Table',
      p_table_id: TABLE,
    });
    await reportPresenceLocation('u', '/table/a', { idle: true });
    expect(rpc).toHaveBeenLastCalledWith('fn_report_presence_location', {
      p_area: 'Club Arena',
      p_page: 'Poker Table',
      p_table_id: TABLE,
      p_idle: true,
    });
    await reportPresenceLocation('u', '/table/a', { idle: true });
    expect(rpc).toHaveBeenCalledTimes(3);
    await reportPresenceLocation('u', '/table/a', { idle: false });
    expect(rpc).toHaveBeenCalledTimes(4);
  });

  it('a database one migration behind is told the short form, once', async () => {
    setPresenceScene('table:a', { kind: 'table', tableId: TABLE, seated: true });
    rpc.mockResolvedValueOnce({
      error: { code: 'PGRST202', message: 'Could not find the function' },
    });
    expect(await reportPresenceLocation('u', '/table/a')).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenLastCalledWith('fn_report_presence_location', {
      p_area: 'Club Arena',
      p_page: 'Poker Table',
    });
    // The rest of the session keeps to it.
    await reportPresenceLocation('u', '/table/a', { idle: true });
    expect(rpc).toHaveBeenCalledTimes(3);
    expect(rpc).toHaveBeenLastCalledWith('fn_report_presence_location', {
      p_area: 'Club Arena',
      p_page: 'Poker Table',
    });
  });
});
