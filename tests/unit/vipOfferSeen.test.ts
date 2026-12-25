/**
 * The $1 offer seen by a signed-in player is told to the World Hub once a
 * Chicago day, signed in, and names nobody in the body. It is what lets the
 * staff VIP funnel say how many of the players who saw the offer paid it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { token } = vi.hoisted(() => ({ token: vi.fn() }));
vi.mock('../../src/lib/analytics', () => ({ capture: vi.fn() }));
vi.mock('../../src/lib/authToken', () => ({ getFreshAccessToken: token }));

import { trackVipSignupRow, VIP_OFFER_SEEN_KEY } from '../../src/lib/vipSignupRowTracking';

const JWT = `x.${btoa(JSON.stringify({ sub: 'player-1' }))}.y`;
const fetchMock = vi.fn();
const seen = () =>
  fetchMock.mock.calls
    .map(([, init]) => ({ headers: init.headers, body: JSON.parse(init.body) }))
    .filter(({ body }) => body.eventName === 'store_vip_offer_seen');
const view = (over = {}) =>
  trackVipSignupRow('viewed', {
    entry: 'ca_menu',
    state: 'intro',
    variant: 'a',
    native: false,
    ...over,
  });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the $1 offer seen', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    fetchMock.mockReset().mockResolvedValue({ ok: true });
    token.mockReset().mockResolvedValue(JWT);
    vi.stubGlobal('fetch', fetchMock);
  });

  it('is sent once a day, with the sign-in and no player in the body', async () => {
    view();
    await settle();
    view();
    await settle();
    expect(seen()).toHaveLength(1);
    expect(seen()[0].headers.Authorization).toBe(`Bearer ${JWT}`);
    expect(Object.keys(seen()[0].body).sort()).toEqual([
      'eventId',
      'eventName',
      'route',
      'sessionId',
    ]);
    expect(localStorage.getItem(VIP_OFFER_SEEN_KEY)).toMatch(/^player-1:\d{4}-\d{2}-\d{2}$/);
  });

  it('is sent again when the server did not take it', async () => {
    fetchMock.mockResolvedValue({ ok: false });
    view();
    await settle();
    view();
    await settle();
    expect(seen()).toHaveLength(2);
  });

  it('is only the $1 offer, on the web, to a signed-in player', async () => {
    view({ state: 'regular' });
    view({ native: true });
    trackVipSignupRow('tapped', { entry: 'ca_menu', state: 'intro', variant: 'a', native: false });
    token.mockResolvedValue(null);
    view();
    await settle();
    expect(seen()).toHaveLength(0);
  });
});
