import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EARN_DIAMONDS_FEED_PATH,
  PLAYER_SURVEY_PATH,
  isFeaturedPlayerSurvey,
  microTaskStartPath,
  readEarnDiamondsFeed,
  readEarnFeedPayload,
  startMicroTask,
} from '../../src/lib/earnDiamondsFeed';

const authMock = vi.hoisted(() => ({
  getSession: vi.fn(),
}));
const reporterMock = vi.hoisted(() => ({
  reportError: vi.fn(),
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: authMock.getSession,
    },
  },
}));

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: reporterMock.reportError,
}));

const survey = {
  id: 'smarter:survey',
  provider: 'smarter',
  title: 'Smarter.Poker Player Survey',
  description: 'Tell us how you play.',
  image: 'https://smarter.poker/survey.webp',
  category: 'surveys',
  payoutDiamonds: 1000,
  estimatedMinutes: 8,
  clickUrl: '/hub/player-survey',
  featured: true,
};

const video = {
  id: 'offery:vid-1',
  provider: 'offery',
  title: 'Watch A Clip',
  image: 'https://cdn.example/clip.webp',
  category: 'videos',
  payoutDiamonds: 40,
  estimatedMinutes: 2,
  clickUrl: 'https://offery.io/click/key/vid-1/user',
};

beforeEach(() => {
  authMock.getSession.mockReset();
  authMock.getSession.mockResolvedValue({
    data: { session: { access_token: 'tok', user: { id: 'player-1' } } },
    error: null,
  });
  reporterMock.reportError.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Earn Diamonds feed for Micro Tasks', () => {
  it('pins the featured player survey first and drops blocked or completed rows', () => {
    const offers = readEarnFeedPayload({
      featured: survey,
      offers: [
        video,
        { ...video, id: 'offery:blocked', title: 'Blocked Offer', blocked: true },
        { ...video, id: 'offery:done', title: 'Finished Offer', completed: true },
        survey,
      ],
      completed: [{ id: 'offery:already', title: 'Already Done' }],
    });
    expect(offers.map((offer) => offer.id)).toEqual(['smarter:survey', 'offery:vid-1']);
    expect(offers[0].title).toBe('Smarter.Poker Player Survey');
    expect(offers[0].payoutDiamonds).toBe(1000);
  });

  it('pins provider smarterpoker first even when featured is not explicitly set', () => {
    expect(
      isFeaturedPlayerSurvey({ provider: 'smarterpoker', title: 'Player Profile Survey' })
    ).toBe(true);
    const offers = readEarnFeedPayload({
      offers: [
        video,
        {
          id: 'player-survey',
          provider: 'smarterpoker',
          title: 'Player Profile Survey',
          category: 'surveys',
          payoutDiamonds: 1000,
          estimatedMinutes: 5,
          clickUrl: '/hub/player-survey?uid=player-1',
        },
      ],
    });
    expect(offers.map((offer) => offer.id)).toEqual(['player-survey', 'offery:vid-1']);
    expect(offers[0].featured).toBe(true);
    expect(offers[0].payoutDiamonds).toBe(1000);
  });

  it('starts internal offers on the path the feed names, and store installs through the outbound handler', () => {
    expect(microTaskStartPath({ ...survey, startUrl: survey.clickUrl, featured: true })).toBe(
      PLAYER_SURVEY_PATH
    );
    expect(
      microTaskStartPath({
        clickUrl: 'https://apps.apple.com/app/id1',
        startUrl: '',
        featured: false,
        title: 'Install The App',
        provider: 'offery',
      })
    ).toBe('/api/offerwall/out?u=' + encodeURIComponent('https://apps.apple.com/app/id1'));
    expect(
      microTaskStartPath({
        clickUrl: video.clickUrl,
        startUrl: '',
        featured: false,
        title: video.title,
        provider: 'offery',
      })
    ).toBe('/hub/smarter-rewards');
  });

  it('calls the feed with the signed-in bearer token and same-origin credentials', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ featured: survey, offers: [video] }),
    });
    const state = await readEarnDiamondsFeed({
      expectedUserId: 'player-1',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      EARN_DIAMONDS_FEED_PATH,
      expect.objectContaining({
        method: 'GET',
        credentials: 'same-origin',
        headers: { Authorization: 'Bearer tok' },
      })
    );
    expect(state.status).toBe('ready');
    expect(state.offers).toHaveLength(2);
    expect(state.offers[0].featured).toBe(true);
  });

  it('treats a 401 as signed out and an unreadable answer as an error', async () => {
    const signedOut = await readEarnDiamondsFeed({
      fetchImpl: (async () => ({
        ok: false,
        status: 401,
        json: async () => ({ error: 'Auth required' }),
      })) as unknown as typeof fetch,
    });
    expect(signedOut.status).toBe('signed_out');

    const failed = await readEarnDiamondsFeed({
      fetchImpl: (async () => ({
        ok: false,
        status: 500,
        json: async () => ({ error: 'Feed Down' }),
      })) as unknown as typeof fetch,
    });
    expect(failed).toEqual({ status: 'error', offers: [], error: 'Feed Down' });
  });

  it('starts an internal offer on the same tab and never assigns a partner URL', async () => {
    const assign = vi.fn();
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    const started = await startMicroTask(
      {
        ...survey,
        categoryLabel: 'Surveys',
        startUrl: PLAYER_SURVEY_PATH,
        kind: 'offer',
        featured: true,
        repeatable: false,
        completed: false,
        blocked: false,
      },
      { assign, fetchImpl: fetchImpl as unknown as typeof fetch }
    );
    expect(started).toBe(true);
    expect(assign).toHaveBeenCalledWith(PLAYER_SURVEY_PATH);

    const blocked = await startMicroTask(
      {
        ...video,
        categoryLabel: 'Videos',
        startUrl: video.clickUrl,
        kind: 'offer',
        featured: false,
        repeatable: false,
        completed: false,
        blocked: false,
      },
      { assign, fetchImpl: fetchImpl as unknown as typeof fetch }
    );
    expect(blocked).toBe(true);
    expect(assign).toHaveBeenLastCalledWith('/hub/smarter-rewards');
  });

  it('binds and reports session read errors in both feed loading and micro-task start', async () => {
    const sessionErr = new Error('session unavailable');
    authMock.getSession.mockResolvedValue({
      data: { session: null },
      error: sessionErr,
    });
    const fetchImpl = vi.fn();

    const feedState = await readEarnDiamondsFeed({
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(feedState).toEqual({
      status: 'error',
      offers: [],
      error: 'Micro Tasks Could Not Read This Sign-In. Try Again.',
    });
    expect(reporterMock.reportError).toHaveBeenCalledWith(
      sessionErr,
      'earnDiamondsFeed.readSession'
    );
    expect(fetchImpl).not.toHaveBeenCalled();

    const assign = vi.fn();
    const started = await startMicroTask(
      {
        ...survey,
        categoryLabel: 'Surveys',
        startUrl: PLAYER_SURVEY_PATH,
        kind: 'offer',
        featured: true,
        repeatable: false,
        completed: false,
        blocked: false,
      },
      { assign, fetchImpl: fetchImpl as unknown as typeof fetch }
    );
    expect(started).toBe(true);
    expect(reporterMock.reportError).toHaveBeenCalledWith(
      sessionErr,
      'earnDiamondsFeed.startMicroTask_session'
    );
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(assign).toHaveBeenCalledWith(PLAYER_SURVEY_PATH);
  });
});
