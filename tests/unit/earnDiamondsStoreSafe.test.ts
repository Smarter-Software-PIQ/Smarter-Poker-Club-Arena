import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ on: false }));
vi.mock('../../src/lib/appBase', async (real) => ({
  ...(await real<typeof import('../../src/lib/appBase')>()),
  get IS_NATIVE_BUILD() {
    return native.on;
  },
  isNativePlatform: () => native.on,
}));

const authMock = vi.hoisted(() => ({
  getSession: vi.fn(),
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: { auth: { getSession: authMock.getSession } },
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import {
  OFFERWALL_EARN_CONSENT_PATH,
  acceptDiamondsTerms,
  launchPartnerMicroTask,
  normalizeEarnOffer,
  readEarnConsent,
  readEarnDiamondsFeed,
  readPlayerTasks,
  setSurveyMatchOptIn,
} from '../../src/lib/earnDiamondsFeed';

const survey = {
  id: 'smarter:survey',
  provider: 'smarter',
  title: 'Smarter.Poker Player Survey',
  category: 'surveys',
  payoutDiamonds: 1000,
  clickUrl: '/hub/player-survey',
  featured: true,
};
const game = {
  id: 'ogads:game',
  provider: 'ogads',
  title: 'Harbor Merge',
  category: 'games',
  payoutDiamonds: 240,
  clickUrl: 'https://x.example/game',
};

beforeEach(() => {
  native.on = false;
  authMock.getSession.mockResolvedValue({
    data: { session: { access_token: 'tok', user: { id: 'player-1' } } },
    error: null,
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('store-safe Earn Diamonds client', () => {
  it('sends the native header on the feed and never adds a query', async () => {
    native.on = true;
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ storeSafe: true, featured: survey, offers: [game] }),
    }));
    const state = await readEarnDiamondsFeed({
      expectedUserId: 'player-1',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      '/api/offerwall/feed',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({
          Authorization: 'Bearer tok',
          'X-Smarter-Native-App': '1',
        }),
      })
    );
    expect(state.offers.map((offer) => offer.id)).toEqual(['smarter:survey']);
    expect(state.offers[0].payoutDiamonds).toBe(1000);
  });

  it('lets native builds read the store-safe feed instead of skipping it', async () => {
    native.on = true;
    const fetchImpl = vi.fn(async (path: string) => {
      if (String(path).startsWith('/api/offerwall/feed')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ storeSafe: true, featured: survey, offers: [game] }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });
    vi.stubGlobal('fetch', fetchImpl);
    const state = await readPlayerTasks('player-1');
    expect(state.status).toBe('ready');
    expect(state.offers.map((offer) => offer.title)).toEqual(['Smarter.Poker Player Survey']);
  });

  it('hides a started game on the native store-safe feed', async () => {
    native.on = true;
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        storeSafe: true,
        featured: survey,
        offers: [game],
        inProgress: [
          {
            id: 'ogads:game',
            offerId: 'ogads:game',
            provider: 'ogads',
            title: 'Harbor Merge',
            category: 'games',
            payoutDiamonds: 240,
            startedAt: '2026-12-27T00:00:00.000Z',
          },
        ],
      }),
    }));
    const state = await readEarnDiamondsFeed({
      expectedUserId: 'player-1',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(state.offers.map((offer) => offer.id)).toEqual(['smarter:survey']);
    expect(state.inProgressOffers).toEqual([]);
  });

  it('reads and writes earn-consent without profile attributes', async () => {
    const fetchImpl = vi.fn(async (_path: string, init?: RequestInit) => ({
      ok: true,
      status: 200,
      json: async () => ({
        diamondsTermsAccepted: init?.method === 'POST',
        surveyMatchOptIn: false,
        privacyAccepted: true,
        storeSafe: false,
      }),
    }));
    expect(
      await readEarnConsent({ fetchImpl: fetchImpl as unknown as typeof fetch })
    ).toMatchObject({
      diamondsTermsAccepted: false,
      surveyMatchOptIn: false,
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      OFFERWALL_EARN_CONSENT_PATH,
      expect.objectContaining({ method: 'GET' })
    );
    await acceptDiamondsTerms({ fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(JSON.parse(String(fetchImpl.mock.calls.at(-1)?.[1]?.body))).toEqual({
      diamondsTerms: true,
    });
    await setSurveyMatchOptIn(true, { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(JSON.parse(String(fetchImpl.mock.calls.at(-1)?.[1]?.body))).toEqual({
      surveyMatchOptIn: true,
    });
  });

  it('returns no consent when the session reader is missing', async () => {
    authMock.getSession.mockImplementation(() => {
      throw new Error('no session reader');
    });
    expect(await readEarnConsent()).toBeNull();
  });

  it('blocks a partner offer until Diamonds terms are accepted and handles store_safe_blocked', async () => {
    const offer = normalizeEarnOffer(game)!;
    const refused = vi.fn(async (path: string) => {
      if (String(path).startsWith(OFFERWALL_EARN_CONSENT_PATH)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ diamondsTermsAccepted: false, surveyMatchOptIn: false }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ offers: [game] }) };
    });
    expect(
      await launchPartnerMicroTask(offer, { fetchImpl: refused as unknown as typeof fetch })
    ).toMatchObject({ mode: 'refused' });

    const blocked = vi.fn(async (path: string) => {
      if (String(path).startsWith(OFFERWALL_EARN_CONSENT_PATH)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ diamondsTermsAccepted: true, storeSafe: false }),
        };
      }
      if (String(path).startsWith('/api/offerwall/feed')) {
        return { ok: true, status: 200, json: async () => ({ offers: [game] }) };
      }
      return {
        ok: false,
        status: 403,
        json: async () => ({ code: 'store_safe_blocked', error: 'store_safe_blocked' }),
      };
    });
    expect(
      await launchPartnerMicroTask(offer, { fetchImpl: blocked as unknown as typeof fetch })
    ).toMatchObject({
      mode: 'refused',
      ended: true,
    });
  });
});
