/**
 * Where an online member is (Dan, 2026-12-31): the label is chosen from the
 * route, never typed, and the same page is not said twice inside the resend
 * window. The reader prints "Area · Page" and drops anything malformed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
const active = { on: true };
vi.mock('../../src/lib/presenceHeartbeat', () => ({ activeStatusEnabled: () => active.on }));

import {
  arenaPageLabel,
  reportPresenceLocation,
  resetPresenceLocationForTests,
} from '../../src/lib/presenceLocation';
import { readClubOnlineLocations } from '../../src/lib/clubOnlineLocations';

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

describe('readClubOnlineLocations', () => {
  it('prints Area and Page and drops a row it cannot read', async () => {
    rpc.mockReturnValueOnce({
      abortSignal: async () => ({
        data: [
          { user_id: 'a', area: 'World Hub', page: 'Trivia' },
          { user_id: 'b', area: 'Club Arena', page: ' ' },
          { user_id: 7, area: 'Club Arena', page: 'Lobby' },
        ],
        error: null,
      }),
    });
    const answer = await readClubOnlineLocations('club');
    expect([...answer]).toEqual([['a', 'World Hub \u00b7 Trivia']]);
  });
});
