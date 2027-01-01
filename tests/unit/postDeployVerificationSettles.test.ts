import type { Page } from '@playwright/test';
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  ACCESS_CHECK_STATUS_TEXT,
  awaitAccessDecision,
  observeRosterDestination,
  settledClubAddress,
  type AccessCheckPage,
} from '../e2e/support/settledRoute';
import { isEngineCutoverHandshake } from '../e2e/support/engineCutoverConsole';

function pageAnswering(pendingCounts: number[]) {
  const asked: string[] = [];
  let waited = 0;
  const page: AccessCheckPage = {
    url: () => 'https://smarter.poker/hub/club-arena/wallet',
    locator: () => ({ getAttribute: async () => 'false' }),
    getByRole: () => ({
      filter: ({ hasText }) => ({
        count: async () => {
          asked.push(hasText);
          return pendingCounts.length > 1 ? pendingCounts.shift()! : pendingCounts[0];
        },
      }),
    }),
    waitForTimeout: async (ms) => {
      waited += ms;
    },
  };
  return { page, asked, waited: () => waited };
}

describe('the mobile fit audit measures where an access guard decided the route lands', () => {
  it('waits while the guard is still checking, then lets the destination be read', async () => {
    const { page, asked, waited } = pageAnswering([1, 1, 0]);
    await awaitAccessDecision(page, 'unions/create', { timeoutMs: 10_000, pollMs: 250 });
    expect(asked).toEqual([
      ACCESS_CHECK_STATUS_TEXT,
      ACCESS_CHECK_STATUS_TEXT,
      ACCESS_CHECK_STATUS_TEXT,
    ]);
    expect(waited()).toBe(500);
  });

  it('does not wait at all on a route with no access check', async () => {
    const { page, waited } = pageAnswering([0]);
    await awaitAccessDecision(page, 'wallet');
    expect(waited()).toBe(0);
  });

  it('names a guard that never decides instead of measuring it as a page', async () => {
    const { page } = pageAnswering([1]);
    await expect(
      awaitAccessDecision(page, 'unions/create', { timeoutMs: 0, pollMs: 1 })
    ).rejects.toThrow('unions/create access guard did not decide within 0 ms');
  });
});

describe('the fit baseline follows authoritative roster preference hydration', () => {
  const initial = 'https://smarter.poker/hub/club-arena/clubs/kings-club/members';
  function roster(states: Array<{ url: string; busy: boolean }>) {
    let index = 0;
    const current = () => states[index];
    const page: AccessCheckPage = {
      url: () => current().url,
      locator: () => ({ getAttribute: async () => String(current().busy) }),
      getByRole: () => ({
        filter: () => ({ count: async () => 0 }),
      }),
      waitForTimeout: async () => {
        index = Math.min(index + 1, states.length - 1);
      },
    };
    return page;
  }

  it.each(['players', 'player-sessions', 'clubs/id/members'])(
    'waits for the same club slug on %s, even when its response body finishes late',
    async (route) => {
      const id = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
      const uuid = initial.replace('kings-club', id);
      const on = vi.fn();
      const off = vi.fn();
      const page = {
        on,
        off,
        url: vi.fn().mockReturnValueOnce(uuid).mockReturnValue(initial),
        waitForURL: vi.fn(),
        waitForTimeout: vi.fn(async () => {
          await on.mock.calls[1][1]({
            ok: () => true,
            url: () =>
              'https://example.test/rest/v1/clubs?select=slug%2Cunion_id%2Cis_union&id=eq.' + id,
            json: async () => [{ slug: 'kings-club', is_union: false }],
          });
        }),
      };
      const settle = observeRosterDestination(page as unknown as Page, route);
      await settle!();
      expect(page.waitForTimeout).toHaveBeenCalledOnce();
      expect(off).toHaveBeenCalledWith('response', on.mock.calls[1][1]);
    }
  );

  it('refuses a different club slug even when its roster is ready', async () => {
    const id = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
    const uuid = initial.replace('kings-club', id);
    const on = vi.fn();
    const frame = { url: () => uuid };
    const page = {
      mainFrame: () => frame,
      on,
      off: vi.fn(),
      waitForURL: vi.fn(),
      url: () => initial,
    };
    const settle = observeRosterDestination(page as unknown as Page, 'players');
    on.mock.calls[0][1](frame);
    await on.mock.calls[1][1]({
      ok: () => true,
      url: () => 'https://example.test/rest/v1/clubs?select=slug,union_id,is_union&id=eq.' + id,
      json: async () => ({ slug: 'different-club', is_union: false }),
    });
    await expect(settle!()).rejects.toThrow('navigated while settling');
    expect(page.off).toHaveBeenCalledWith('framenavigated', on.mock.calls[0][1]);
  });

  it('waits for workspace readiness and its restored canonical sort before baseline capture', async () => {
    const page = roster([
      { url: initial, busy: true },
      { url: initial, busy: true },
      { url: initial + '?sort=name', busy: false },
    ]);
    await awaitAccessDecision(page, 'player-sessions');
    expect(page.url()).toBe(initial + '?sort=name');
  });

  it('refuses a real path navigation while waiting instead of accepting a new baseline', async () => {
    const page = roster([
      { url: initial, busy: true },
      { url: initial.replace('/members', '/cashier'), busy: false },
    ]);
    await expect(awaitAccessDecision(page, 'player-sessions')).rejects.toThrow(
      'Roster preference workspace navigated while settling'
    );
  });

  it('does not capture a workspace whose canonical URL acknowledgement is still pending', async () => {
    const page = roster([{ url: initial, busy: true }]);
    await expect(awaitAccessDecision(page, 'player-sessions', { timeoutMs: 0 })).rejects.toThrow(
      'Roster preference workspace did not settle within 0 ms'
    );
  });

  it('retains the serving audit call and refuses query or path changes after baseline capture', () => {
    const source = readFileSync('tests/e2e/mobile-fit-audit.spec.ts', 'utf8');
    expect(source).toMatch(
      /observeRosterDestination\(page, route\)[\s\S]*page\.goto\([\s\S]*await rosterDestination\?\.\(\);[\s\S]*await awaitAccessDecision/
    );
    expect(source.indexOf('await awaitAccessDecision(page, route)')).toBeLessThan(
      source.indexOf('const destinationUrl = page.url()')
    );
    expect(source).toContain('test.setTimeout(30_000)');
    const guard = source.match(
      /expect\(page\.url\(\),[\s\S]*?\.toBe\(\s*destinationUrl\s*\);/
    )?.[0];
    expect(guard).toBeDefined();
    const verify = new Function('page', 'expect', 'route', 'viewport', 'destinationUrl', guard!);
    const baseline = initial + '?sort=name';
    for (const changed of [initial + '?sort=oldest', initial.replace('/members', '/cashier')])
      expect(() =>
        verify({ url: () => changed }, expect, 'player-sessions', { label: 'tablet' }, baseline)
      ).toThrow('player-sessions navigated while resizing to tablet');
  });

  it('shares the original access deadline with every subsequent workspace read', async () => {
    let now = 0;
    let pending = true;
    const reads: number[] = [];
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const page: AccessCheckPage = {
      url: () => initial,
      getByRole: () => ({
        filter: () => ({
          count: async () => {
            if (!pending) return 0;
            pending = false;
            return 1;
          },
        }),
      }),
      locator: () => ({
        getAttribute: async (_name, options) => {
          reads.push(options!.timeout);
          now += 2;
          return 'false';
        },
      }),
      waitForTimeout: async (ms) => {
        now += ms;
      },
    };
    try {
      await expect(
        awaitAccessDecision(page, 'player-sessions', { timeoutMs: 15, pollMs: 14 })
      ).rejects.toThrow('Roster preference workspace did not settle within 15 ms');
      expect(reads).toEqual([1]);
      expect(now).toBe(16);
    } finally {
      clock.mockRestore();
    }
  });
});

describe('an engine cutover is not a cashier page error', () => {
  it('sets aside only the gateway refusing the engine channel upgrade during a replacement', () => {
    for (const code of ['502', '503']) {
      expect(
        isEngineCutoverHandshake(
          "WebSocket connection to 'wss://engine.smarter.poker/ws/channel?v=1' failed: " +
            'Error during WebSocket handshake: Unexpected response code: ' +
            code
        )
      ).toBe(true);
    }
  });

  it('still fails every other console error', () => {
    for (const text of [
      // Another status is not a cutover.
      "WebSocket connection to 'wss://engine.smarter.poker/ws/channel?v=1' failed: Error during WebSocket handshake: Unexpected response code: 500",
      "WebSocket connection to 'wss://engine.smarter.poker/ws/channel?v=1' failed: Error during WebSocket handshake: Unexpected response code: 401",
      // Another host or path is not the engine channel.
      "WebSocket connection to 'wss://kuklfnapbkmacvwxktbh.supabase.co/realtime/v1/websocket' failed: Error during WebSocket handshake: Unexpected response code: 502",
      "WebSocket connection to 'wss://engine.smarter.poker/ws/table/abc' failed: Error during WebSocket handshake: Unexpected response code: 502",
      // An application error is never set aside.
      'Failed to load resource: the server responded with a status of 500 ()',
      'TypeError: Cannot read properties of undefined',
    ]) {
      expect(isEngineCutoverHandshake(text), text).toBe(false);
    }
  });
});

it.each([
  ['clubs/uuid/diamond-costs', '/clubs/9f0ca498-3acd-485c-9006-8faeb473e3e2/diamond-costs', false],
  ['clubs/uuid/diamond-costs', '/clubs/crest-cert-template-29a23517-90347/diamond-costs', true],
  ['clubs/uuid', '/clubs/9f0ca498-3acd-485c-9006-8faeb473e3e2', false],
  ['clubs/uuid/data/advanced', '/clubs/9f0ca498-3acd-485c-9006-8faeb473e3e2/data/advanced', false],
  ['clubs/create', '/clubs/create', true],
  ['cashier', '/cashier', false],
  ['cashier', '/clubs/a41434bb-8d0c-400a-8f0d-e8b3d65afed4/cashier', false],
  ['cashier', '/clubs/kings-club/cashier', true],
  ['cashier', '/clubs/kings-club/statements', false],
  ['invite', '/clubs/a41434bb-8d0c-400a-8f0d-e8b3d65afed4', false],
  ['clubs/uuid/cashier-classic', '/clubs/a41434bb-8d0c-400a-8f0d-e8b3d65afed4/cashier', false],
  ['invite', '/invite', false],
  ['invite', '/invite/club-id', false],
  ['invite', '/clubs/kings-club', true],
  ['invite', '/clubs/kings-club/cashier', false],
  ['clubs/uuid/cashier-classic', '/clubs/slug/cashier-classic', false],
  ['clubs/uuid/cashier-classic', '/clubs/slug/cashier', true],
  ['clubs/uuid/cashier-classic', '/clubs/slug', false],
  // The old jackpot page redirects to the lobby once the membership read answers.
  ['clubs/uuid/jackpot', '/clubs/slug/jackpot', false],
  ['clubs/uuid/jackpot', '/clubs/slug', true],
] as const)('waits for the final member destination of %s at %s', async (route, path, settled) => {
  const { memberDestinationReady } = await import('../e2e/support/settledRoute');
  expect(memberDestinationReady(route, '/hub/club-arena' + path)).toBe(settled);
});

describe('a club address is read after its id becomes its public name', () => {
  const base = 'https://smarter.poker/hub/club-arena/clubs/';
  const byId = `${base}a41434bb-8d0c-400a-8f0d-e8b3d65afed4`;
  function clubPage(urls: string[]) {
    let polls = 0;
    return {
      url: () => urls[Math.min(polls, urls.length - 1)],
      waitForTimeout: async () => {
        polls += 1;
      },
    } as Pick<Page, 'url' | 'waitForTimeout'>;
  }

  it('waits for the replacement and keeps the query', async () => {
    const page = clubPage([`${byId}?game=x`, `${byId}?game=x`, `${base}kings-club?game=x`]);
    expect(await settledClubAddress(page)).toBe(`${base}kings-club?game=x`);
  });

  it('does not wait on an address that is already public', async () => {
    expect(await settledClubAddress(clubPage([`${base}kings-club`]), { timeoutMs: 0 })).toBe(
      `${base}kings-club`
    );
  });

  it('names a club that never gets its public address', async () => {
    await expect(settledClubAddress(clubPage([byId]), { timeoutMs: 0 })).rejects.toThrow(
      'The club address kept its id for 0 ms'
    );
  });

  it('is what the second device is compared with', () => {
    const spec = readFileSync('tests/e2e/production-mobile-lobby-chrome.spec.ts', 'utf8');
    expect(spec).toContain('const exactUrl = await settledClubAddress(page);');
    expect(spec).toContain('await expect(fresh.page).toHaveURL(exactUrl);');
  });
});
