import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MICRO_TASK_VIEWED_SESSION_KEY,
  OFFERWALL_ACTIVITY_PATH,
  OFFERWALL_RATE_PATH,
  listMicroTasks,
  normalizeEarnOffer,
  playerMayRateMicroTask,
  readEarnFeedBundle,
  recordMicroTaskStart,
  recordMicroTaskView,
  resetMicroTaskViewsForTests,
  submitMicroTaskRating,
  submitMicroTaskThumb,
  watchMicroTaskCardView,
  type EarnOffer,
} from '../../src/lib/earnDiamondsFeed';

const authMock = vi.hoisted(() => ({
  getSession: vi.fn(),
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: authMock.getSession,
    },
  },
}));

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: vi.fn(),
}));

const partner = {
  id: 'ogads:quiz',
  provider: 'ogads',
  title: 'Quick Quiz',
  payoutDiamonds: 80,
  category: 'quizzes',
  clickUrl: 'https://x.example/quiz',
  listingProof: 'proof-1',
};

const survey = {
  id: 'smarterpoker:player-survey',
  provider: 'smarterpoker',
  title: 'Smarter.Poker Player Survey',
  payoutDiamonds: 1000,
  category: 'surveys',
  featured: true,
  clickUrl: '/hub/player-survey',
};

beforeEach(() => {
  resetMicroTaskViewsForTests();
  authMock.getSession.mockResolvedValue({
    data: { session: { access_token: 'tok', user: { id: 'player-1' } } },
    error: null,
  });
});

afterEach(() => {
  resetMicroTaskViewsForTests();
  vi.unstubAllGlobals();
});

describe('Micro Tasks offer intelligence on the Club Arena player UI', () => {
  it('reads qualityScore, funnel and thumbs from the feed and never invents them', () => {
    const full = normalizeEarnOffer({
      ...partner,
      qualityScore: 0.81,
      funnel: { viewed: 12, clicked: 4, started: 3, credited: 2 },
      thumbsUp: 9,
      thumbsDown: 1,
    });
    expect(full?.qualityScore).toBe(0.81);
    expect(full?.funnel).toEqual({ viewed: 12, clicked: 4, started: 3, credited: 2 });
    expect(full?.thumbsUp).toBe(9);
    expect(full?.thumbsDown).toBe(1);

    const bare = normalizeEarnOffer(partner);
    expect(bare?.qualityScore).toBeUndefined();
    expect(bare?.funnel).toBeUndefined();
    expect(bare?.thumbsUp).toBeUndefined();
    expect(bare?.thumbsDown).toBeUndefined();
  });

  it('keeps Highest Pay on advertised payoutDiamonds when qualityScore disagrees', () => {
    const { offers } = readEarnFeedBundle({
      offers: [
        {
          ...partner,
          id: 'ogads:cheap',
          title: 'Cheap High Score',
          payoutDiamonds: 40,
          qualityScore: 99,
        },
        {
          ...partner,
          id: 'ogads:rich',
          title: 'Rich Low Score',
          payoutDiamonds: 800,
          qualityScore: 1,
        },
      ],
    });
    expect(listMicroTasks(offers, { key: 'top' }).tasks.map((offer) => offer.id)).toEqual([
      'ogads:rich',
      'ogads:cheap',
    ]);
  });

  it('never lists a rejected listing', () => {
    expect(normalizeEarnOffer({ ...partner, status: 'rejected' })).toBeNull();
    const { offers } = readEarnFeedBundle({
      offers: [
        partner,
        { ...partner, id: 'ogads:bad', title: 'Rejected Task', status: 'rejected' },
      ],
    });
    expect(offers.map((offer) => offer.id)).toEqual(['ogads:quiz']);
  });

  it('records one view per offer per session and skips the featured Player Survey', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    }));
    const offer = normalizeEarnOffer(partner) as EarnOffer;
    await recordMicroTaskView(offer, { fetchImpl: fetchImpl as unknown as typeof fetch });
    await recordMicroTaskView(offer, { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      OFFERWALL_ACTIVITY_PATH,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          provider: 'ogads',
          offerId: 'ogads:quiz',
          event: 'view',
          title: 'Quick Quiz',
          category: 'quizzes',
          listingProof: 'proof-1',
        }),
      })
    );
    expect(JSON.parse(sessionStorage.getItem(MICRO_TASK_VIEWED_SESSION_KEY) || '[]')).toContain(
      'ogads:ogads:quiz'
    );

    const surveyOffer = normalizeEarnOffer(survey) as EarnOffer;
    await recordMicroTaskView(surveyOffer, { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('records a view when the card intersects, and still records start the old way', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    }));
    const observers: Array<{ callback: IntersectionObserverCallback }> = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        callback: IntersectionObserverCallback;
        constructor(callback: IntersectionObserverCallback) {
          this.callback = callback;
          observers.push(this);
        }
        observe() {}
        disconnect() {}
        unobserve() {}
        takeRecords() {
          return [];
        }
      }
    );
    const offer = normalizeEarnOffer(partner) as EarnOffer;
    const node = document.createElement('div');
    const stop = watchMicroTaskCardView(node, offer, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    observers[0]?.callback(
      [{ isIntersecting: true } as IntersectionObserverEntry],
      observers[0] as unknown as IntersectionObserver
    );
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toMatchObject({ event: 'view' });
    stop();

    await recordMicroTaskStart(offer, 'tok', fetchImpl as unknown as typeof fetch);
    expect(JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body))).toMatchObject({
      event: 'start',
    });
  });

  it('sends star ratings as before and thumbs as up or down', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, rating: 4.5, playerRatingsCount: 8 }),
    }));
    await submitMicroTaskRating(partner, 4, { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({
      provider: 'ogads',
      offerId: 'ogads:quiz',
      rating: 4,
    });
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(OFFERWALL_RATE_PATH);

    await submitMicroTaskThumb(partner, 'down', {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body))).toEqual({
      provider: 'ogads',
      offerId: 'ogads:quiz',
      thumb: 'down',
    });
  });

  it('lets only a player who opened or finished the task rate it', () => {
    expect(playerMayRateMicroTask({ opened: false, finished: false })).toBe(false);
    expect(playerMayRateMicroTask({ opened: true, finished: false })).toBe(true);
    expect(playerMayRateMicroTask({ opened: false, finished: true })).toBe(true);
  });
});
