import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EARN_DIAMONDS_FEED_PATH,
  MICRO_TASK_CATEGORIES,
  MICRO_TASK_DEVICE_OPTIONS,
  MICRO_TASK_QUICK_FILTER_OPTIONS,
  MICRO_TASK_SORT_OPTIONS,
  OFFERWALL_ACTIVITY_PATH,
  OFFERWALL_LAUNCH_PATH,
  OFFERWALL_MISSING_CLAIM_PATH,
  PLAYER_SURVEY_PATH,
  dedupeAdjacentOfferArt,
  detectCurrentDevice,
  detectNewlyCompletedOffer,
  formatMissingClaimCountdown,
  isFastCreditOffer,
  isFeaturedPlayerSurvey,
  isMilestonePaid,
  launchPartnerMicroTask,
  microTaskImageSrcSet,
  microTaskStartPath,
  normalizeEarnOffer,
  countQuickFilterMatches,
  offerForYouScore,
  parseEligibilityChecklist,
  pickBestInProgressTask,
  readEarnDiamondsFeed,
  readEarnFeedBundle,
  readEarnFeedPayload,
  readSavedMicroTaskIds,
  recordMicroTaskStart,
  rememberStartedMicroTask,
  microTaskTimeLine,
  reportedMicroTaskMinutes,
  savedMicroTasksStorageKey,
  sortAndFilterMicroTasks,
  startMicroTask,
  submitMissingDiamondsClaim,
  toggleSavedMicroTaskId,
  type EarnOffer,
} from '../../src/lib/earnDiamondsFeed';

const authMock = vi.hoisted(() => ({
  getSession: vi.fn(),
  refreshSession: vi.fn(),
}));
const reporterMock = vi.hoisted(() => ({
  reportError: vi.fn(),
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: authMock.getSession,
      refreshSession: authMock.refreshSession,
    },
  },
}));

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: reporterMock.reportError,
}));

const surveyRaw = {
  id: 'smarter:survey',
  provider: 'smarter',
  title: 'Smarter.Poker Player Survey',
  description: 'Tell us how you play.',
  image: 'https://smarter.poker/images/micro-tasks/survey-hero.webp',
  category: 'surveys',
  payoutDiamonds: 1000,
  estimatedMinutes: 8,
  clickUrl: '/hub/player-survey',
  featured: true,
};

const videoRaw = {
  id: 'offery:vid-1',
  provider: 'offery',
  title: 'Watch A Clip',
  image: 'https://smarter.poker/images/micro-tasks/video-01.webp',
  category: 'videos',
  payoutDiamonds: 40,
  estimatedMinutes: 2,
  clickUrl: 'https://offery.io/click/key/vid-1/user',
};

function makeOffer(overrides: Partial<EarnOffer> & { id: string; title: string }): EarnOffer {
  const normalized = normalizeEarnOffer({
    provider: 'offerwallgg',
    category: 'games',
    payoutDiamonds: 100,
    clickUrl: `https://offerwall.gg/click/${overrides.id}`,
    ...overrides,
  });
  if (!normalized) throw new Error(`Failed to normalize fixture ${overrides.id}`);
  return normalized;
}

beforeEach(() => {
  authMock.getSession.mockReset();
  authMock.getSession.mockResolvedValue({
    data: { session: { access_token: 'tok', user: { id: 'player-1' } } },
    error: null,
  });
  authMock.refreshSession.mockReset();
  authMock.refreshSession.mockResolvedValue({
    data: { session: null },
    error: new Error('no refresh session'),
  });
  reporterMock.reportError.mockReset();
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.clear();
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Earn Diamonds feed & deterministic sort/filter engine for Kings Club Micro Tasks', () => {
  it('pins the featured player survey first on default High-to-Low sort and drops blocked or completed rows', () => {
    const offers = readEarnFeedPayload({
      featured: surveyRaw,
      offers: [
        videoRaw,
        {
          id: 'offerwallgg:big-game',
          provider: 'offerwallgg',
          title: 'Mega Strategy Quest',
          category: 'games',
          payoutDiamonds: 5000,
          estimatedMinutes: 45,
          clickUrl: 'https://offerwall.gg/click/big-game',
        },
        { ...videoRaw, id: 'offery:blocked', title: 'Blocked Offer', blocked: true },
        { ...videoRaw, id: 'offery:done', title: 'Finished Offer', completed: true },
        surveyRaw,
      ],
      completed: [{ id: 'offery:already', title: 'Already Done' }],
    });
    expect(offers.map((offer) => offer.id)).toEqual([
      'smarter:survey',
      'offerwallgg:big-game',
      'offery:vid-1',
    ]);
    expect(offers[0].title).toBe('Smarter.Poker Player Survey');
    expect(offers[0].payoutDiamonds).toBe(1000);
  });

  it('pins provider smarterpoker first even when featured is not explicitly set', () => {
    expect(
      isFeaturedPlayerSurvey({ provider: 'smarterpoker', title: 'Player Profile Survey' })
    ).toBe(true);
    const offers = readEarnFeedPayload({
      offers: [
        videoRaw,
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

  it('says nothing about time when no partner reported it, instead of guessing by category', () => {
    for (const category of ['videos', 'app-installs', 'quizzes', 'signups', 'surveys', 'games']) {
      const offer = normalizeEarnOffer({
        id: `test:${category}`,
        provider: 'offery',
        title: 'Register And Complete Your First Delivery',
        category,
        payoutDiamonds: 100,
        estimatedMinutes: null,
        clickUrl: 'https://offery.io/click/1',
      })!;
      expect(offer.estimatedMinutes).toBeNull();
      expect(microTaskTimeLine(offer)).toBe(offer.categoryLabel);
      expect(offer.description).not.toMatch(/\bmin/);
      // Unknown is not "Under 5 Min", nor any other length.
      for (const timeBucket of ['under_5', '5_15', '15_30', '30_plus'] as const)
        expect(sortAndFilterMicroTasks([offer], { timeBucket })).toEqual([]);
      expect(sortAndFilterMicroTasks([offer], { quickFilters: ['quick_wins'] })).toEqual([]);
    }
    expect(reportedMicroTaskMinutes(12.4)).toBe(12);
    expect(reportedMicroTaskMinutes(0)).toBeNull();
    const known = makeOffer({ id: 'k', title: 'Task k', estimatedMinutes: 40 });
    const unknown = makeOffer({ id: 'u', title: 'Task u', estimatedMinutes: undefined });
    for (const sortBy of ['time_asc', 'time_desc', 'rate'] as const)
      expect(sortAndFilterMicroTasks([unknown, known], { sortBy }).map((o) => o.id)).toEqual([
        'k',
        'u',
      ]);
  });

  it('shows stars only from real player ratings', () => {
    // What the feed sent for tasks nobody had ever rated.
    const seeded = makeOffer({ id: 's', title: 'Task s', rating: 4.8, ratingCount: 11 });
    expect(seeded).toMatchObject({ rating: null, ratingCount: 0 });
    expect(
      makeOffer({ id: 'z', title: 'Task z', rating: 4.8, ratingCount: 11, playerRatingsCount: 0 })
        .rating
    ).toBeNull();
    const rated = makeOffer({
      id: 'r',
      title: 'Task r',
      rating: 4.5,
      ratingCount: 99,
      playerRatingsCount: 2,
    });
    expect(rated).toMatchObject({ rating: 4.5, ratingCount: 2 });
    expect(
      sortAndFilterMicroTasks([seeded, rated], { sortBy: 'rating_desc' }).map((o) => o.id)
    ).toEqual(['r', 's']);
    expect(sortAndFilterMicroTasks([seeded], { quickFilters: ['top_rated'] })).toEqual([]);
  });

  it('parses rich metadata: devices, rating, conversion, recommended, milestones, completed & merged inProgress', () => {
    const startedOffer = makeOffer({
      id: 'admantum:quest-9',
      provider: 'admantum',
      title: 'Kingdom Builder',
      payoutDiamonds: 2400,
      estimatedMinutes: 25,
    });
    rememberStartedMicroTask(
      startedOffer,
      'player-1',
      new Date(Date.now() - 26 * 3600 * 1000).toISOString()
    );

    const bundle = readEarnFeedBundle(
      {
        offers: [
          {
            id: 'admantum:quest-9',
            provider: 'admantum',
            title: 'Kingdom Builder',
            category: 'games',
            payoutDiamonds: 2400,
            devices: ['iPhone', 'Android'],
            rating: 4.8,
            playerRatingsCount: 3,
            conversion: 42,
            recommended: true,
            milestones: [
              { id: 'm1', title: 'Install App', payoutDiamonds: 400 },
              { id: 'm2', title: 'Reach Level 10', payoutDiamonds: 2000 },
            ],
            clickUrl: 'https://admantum.com/click/quest-9',
          },
        ],
        inProgress: [
          {
            id: 'offery:srv-2',
            provider: 'offery',
            title: 'Tech Poll',
            category: 'surveys',
            payoutDiamonds: 180,
            startedAt: new Date().toISOString(),
            canClaimMissing: false,
          },
        ],
        completed: [
          {
            id: 'offery:done-1',
            provider: 'offery',
            title: 'Daily Quiz',
            category: 'quizzes',
            diamonds: 90,
            status: 'credited',
            completedAt: '2026-12-23T12:00:00Z',
          },
        ],
      },
      { userId: 'player-1' }
    );

    expect(bundle.offers).toHaveLength(1);
    expect(bundle.offers[0].devices).toEqual(['ios', 'android']);
    expect(bundle.offers[0].rating).toBe(4.8);
    expect(bundle.offers[0].conversion).toBe(0.42);
    expect(bundle.offers[0].recommended).toBe(true);
    expect(bundle.offers[0].milestones).toEqual([
      { id: 'm1', title: 'Install App', payoutDiamonds: 400 },
      { id: 'm2', title: 'Reach Level 10', payoutDiamonds: 2000 },
    ]);
    expect(bundle.completedOffers).toHaveLength(1);
    expect(bundle.completedOffers[0].payoutDiamonds).toBe(90);
    expect(bundle.inProgressOffers.map((item) => item.id)).toEqual([
      'offery:srv-2',
      'admantum:quest-9',
    ]);
    expect(bundle.inProgressOffers[1].canClaimMissing).toBe(true);
  });

  it('sorts deterministically across all 9 sort modes and filters by category, device, time, partner & search', () => {
    expect(MICRO_TASK_SORT_OPTIONS.map((o) => o.id)).toEqual([
      'reward_desc',
      'reward_asc',
      'time_asc',
      'time_desc',
      'rating_desc',
      'rate',
      'likelihood',
      'recommended',
      'for_you',
    ]);
    expect(MICRO_TASK_CATEGORIES.map((c) => c.id)).toEqual([
      'all',
      'surveys',
      'games',
      'app-installs',
      'videos',
      'signups',
      'shopping',
      'quizzes',
      'other',
    ]);

    const featured = normalizeEarnOffer(surveyRaw)!;
    const lowFast = makeOffer({
      id: 'offery:v1',
      provider: 'offery',
      title: 'Quick Video Clip',
      category: 'videos',
      payoutDiamonds: 60,
      estimatedMinutes: 2,
      devices: ['ios'],
      conversion: 0.92,
      recommended: false,
    });
    const midMatched = makeOffer({
      id: 'admantum:s1',
      provider: 'admantum',
      title: 'Poker Opinion Survey',
      category: 'surveys',
      payoutDiamonds: 500,
      estimatedMinutes: 5,
      devices: ['android'],
      conversion: 0.65,
      recommended: true,
    });
    const highLong = makeOffer({
      id: 'offerwallgg:g1',
      provider: 'offerwallgg',
      title: 'Royal RPG Marathon',
      category: 'games',
      payoutDiamonds: 4500,
      estimatedMinutes: 45,
      devices: ['ios', 'android'],
      conversion: 0.35,
      recommended: false,
    });
    const list = [lowFast, highLong, midMatched, featured];

    // 1. Earn: High To Low (featured #1, then 4500 -> 500 -> 60)
    expect(sortAndFilterMicroTasks(list, { sortBy: 'reward_desc' }).map((o) => o.id)).toEqual([
      'smarter:survey',
      'offerwallgg:g1',
      'admantum:s1',
      'offery:v1',
    ]);

    // 2. Earn: Low To High (featured #1, then 60 -> 500 -> 4500)
    expect(sortAndFilterMicroTasks(list, { sortBy: 'reward_asc' }).map((o) => o.id)).toEqual([
      'smarter:survey',
      'offery:v1',
      'admantum:s1',
      'offerwallgg:g1',
    ]);

    // 3. Time Needed: Low To High (2 -> 5 -> 8 -> 45)
    expect(sortAndFilterMicroTasks(list, { sortBy: 'time_asc' }).map((o) => o.id)).toEqual([
      'offery:v1',
      'admantum:s1',
      'smarter:survey',
      'offerwallgg:g1',
    ]);

    // 4. Time Needed: High To Low (45 -> 8 -> 5 -> 2)
    expect(sortAndFilterMicroTasks(list, { sortBy: 'time_desc' }).map((o) => o.id)).toEqual([
      'offerwallgg:g1',
      'smarter:survey',
      'admantum:s1',
      'offery:v1',
    ]);

    // 5. Best Diamonds / Min (survey=125/m, g1=100/m, s1=100/m [5m < 45m, 500 < 4500 -> g1 then s1], v1=30/m)
    expect(sortAndFilterMicroTasks(list, { sortBy: 'rate' }).map((o) => o.id)).toEqual([
      'smarter:survey',
      'offerwallgg:g1',
      'admantum:s1',
      'offery:v1',
    ]);

    // 6. Highest Success Rate (featured #1, then 0.92 -> 0.65 -> 0.35)
    expect(sortAndFilterMicroTasks(list, { sortBy: 'likelihood' }).map((o) => o.id)).toEqual([
      'smarter:survey',
      'offery:v1',
      'admantum:s1',
      'offerwallgg:g1',
    ]);

    // 7. Matched For You (featured #1, then recommended=true -> rest by payout desc)
    expect(sortAndFilterMicroTasks(list, { sortBy: 'recommended' }).map((o) => o.id)).toEqual([
      'smarter:survey',
      'admantum:s1',
      'offerwallgg:g1',
      'offery:v1',
    ]);

    // Filters: category, device, timeBucket, partner, search query
    expect(
      sortAndFilterMicroTasks(list, { category: 'surveys', sortBy: 'reward_desc' }).map((o) => o.id)
    ).toEqual(['smarter:survey', 'admantum:s1']);

    expect(
      sortAndFilterMicroTasks(list, {
        device: 'my_device',
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',
      }).map((o) => o.id)
    ).toEqual(['smarter:survey', 'offerwallgg:g1', 'offery:v1']);

    expect(sortAndFilterMicroTasks(list, { timeBucket: 'under_5' }).map((o) => o.id)).toEqual([
      'offery:v1',
    ]);
    expect(sortAndFilterMicroTasks(list, { timeBucket: '5_15' }).map((o) => o.id)).toEqual([
      'smarter:survey',
      'admantum:s1',
    ]);
    expect(sortAndFilterMicroTasks(list, { timeBucket: '30_plus' }).map((o) => o.id)).toEqual([
      'offerwallgg:g1',
    ]);
    expect(sortAndFilterMicroTasks(list, { partner: 'admantum' }).map((o) => o.id)).toEqual([
      'admantum:s1',
    ]);
    expect(sortAndFilterMicroTasks(list, { query: 'marathon' }).map((o) => o.id)).toEqual([
      'offerwallgg:g1',
    ]);
  });

  it('derives responsive @600.webp srcSet for first-party micro-task art', () => {
    expect(microTaskImageSrcSet('https://smarter.poker/images/micro-tasks/games-01.webp')).toBe(
      'https://smarter.poker/images/micro-tasks/games-01@600.webp 600w, https://smarter.poker/images/micro-tasks/games-01.webp 1200w'
    );
    expect(microTaskImageSrcSet('/images/micro-tasks/surveys-hero@600.webp?v=2')).toBe(
      '/images/micro-tasks/surveys-hero@600.webp?v=2 600w, /images/micro-tasks/surveys-hero.webp?v=2 1200w'
    );
    expect(microTaskImageSrcSet('/images/promotions/fallback.webp')).toBeUndefined();
  });

  it('never bounces partner clicks straight out to /hub/smarter-rewards; opens in-place via modal or /api/offerwall/launch', async () => {
    expect(microTaskStartPath({ ...surveyRaw, startUrl: surveyRaw.clickUrl, featured: true })).toBe(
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
        clickUrl: videoRaw.clickUrl,
        startUrl: '',
        featured: false,
        title: videoRaw.title,
        provider: 'offery',
      })
    ).toBeNull();

    const assign = vi.fn();
    const onOpenInPlace = vi.fn();
    const partnerOffer = normalizeEarnOffer(videoRaw)!;
    const opened = await startMicroTask(partnerOffer, { assign, onOpenInPlace });
    expect(opened).toBe(true);
    expect(assign).not.toHaveBeenCalled();
    expect(onOpenInPlace).toHaveBeenCalledWith(partnerOffer);
  });

  it('sends full category, claimedMinutes, and listedDiamonds metadata in recordMicroTaskStart and handles /api/offerwall/launch & missing-claim', async () => {
    const partnerOffer = makeOffer({
      id: 'offerwallgg:install-77',
      provider: 'offerwallgg',
      title: 'Puzzle King',
      category: 'app-installs',
      payoutDiamonds: 320,
      estimatedMinutes: 3,
      repeatable: false,
      clickUrl: 'https://offerwall.gg/click/install-77',
    });

    const fetchImpl = vi.fn(async (input: RequestInfo) => {
      const url = String(input);
      if (url.startsWith(OFFERWALL_LAUNCH_PATH)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            mode: 'store',
            storeUrl: 'https://play.google.com/store/apps/details?id=com.puzzle.king',
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    });

    await recordMicroTaskStart(partnerOffer, 'tok', fetchImpl as unknown as typeof fetch);
    expect(fetchImpl).toHaveBeenCalledWith(
      OFFERWALL_ACTIVITY_PATH,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          provider: 'offerwallgg',
          offerId: 'offerwallgg:install-77',
          event: 'start',
          title: 'Puzzle King',
          category: 'app-installs',
          claimedMinutes: 3,
          listedDiamonds: 320,
          repeatable: false,
        }),
      })
    );

    const storeOutcome = await launchPartnerMicroTask(partnerOffer, {
      userId: 'player-1',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(storeOutcome).toEqual({
      mode: 'store',
      storeUrl: 'https://play.google.com/store/apps/details?id=com.puzzle.king',
      storeOutPath:
        '/api/offerwall/out?u=' +
        encodeURIComponent('https://play.google.com/store/apps/details?id=com.puzzle.king'),
    });

    // Graceful fallback if /api/offerwall/launch returns 404 before World Hub deployment finishes
    const fallbackFetch = vi.fn(async (input: RequestInfo) => {
      if (String(input).startsWith(OFFERWALL_LAUNCH_PATH)) {
        return { ok: false, status: 404, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    });
    const frameOutcome = await launchPartnerMicroTask(partnerOffer, {
      fetchImpl: fallbackFetch as unknown as typeof fetch,
    });
    expect(frameOutcome).toEqual({
      mode: 'frame',
      frameUrl: 'https://offerwall.gg/click/install-77',
    });

    // Missing claim submission
    const claimFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    }));
    const claimRes = await submitMissingDiamondsClaim(
      {
        id: 'offerwallgg:install-77',
        offerId: 'install-77',
        provider: 'offerwallgg',
        title: 'Puzzle King',
      },
      { fetchImpl: claimFetch as unknown as typeof fetch }
    );
    expect(claimRes).toEqual({ ok: true, error: '' });
    expect(claimFetch).toHaveBeenCalledWith(
      OFFERWALL_MISSING_CLAIM_PATH,
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('calls the feed with the signed-in bearer token and same-origin credentials', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ featured: surveyRaw, offers: [videoRaw] }),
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
    expect(failed).toEqual({
      status: 'error',
      offers: [],
      inProgressOffers: [],
      completedOffers: [],
      error: 'Feed Down',
    });
  });

  it('binds and reports session read errors across feed loading, task start, partner launch, and missing claim', async () => {
    const sessionErr = new Error('session unavailable');
    authMock.getSession.mockResolvedValue({
      data: { session: null },
      error: sessionErr,
    });
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ mode: 'frame', frameUrl: 'https://offery.io/click/1' }),
    }));

    const feedState = await readEarnDiamondsFeed({
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(feedState).toEqual({
      status: 'error',
      offers: [],
      inProgressOffers: [],
      completedOffers: [],
      error: 'Micro Tasks Could Not Read This Sign-In. Try Again.',
    });
    expect(reporterMock.reportError).toHaveBeenCalledWith(
      sessionErr,
      'earnDiamondsFeed.readSession'
    );

    const assign = vi.fn();
    const surveyOffer = normalizeEarnOffer(surveyRaw)!;
    const started = await startMicroTask(surveyOffer, {
      assign,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(started).toBe(true);
    expect(reporterMock.reportError).toHaveBeenCalledWith(
      sessionErr,
      'earnDiamondsFeed.startMicroTask_session'
    );
    expect(assign).toHaveBeenCalledWith(PLAYER_SURVEY_PATH);

    const partnerOffer = normalizeEarnOffer(videoRaw)!;
    await launchPartnerMicroTask(partnerOffer, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(reporterMock.reportError).toHaveBeenCalledWith(
      sessionErr,
      'earnDiamondsFeed.launchPartner_session'
    );

    const claimResult = await submitMissingDiamondsClaim(
      { id: 'offery:vid-1', offerId: 'vid-1', provider: 'offery', title: 'Watch A Clip' },
      { fetchImpl: fetchImpl as unknown as typeof fetch }
    );
    expect(claimResult.ok).toBe(false);
    expect(reporterMock.reportError).toHaveBeenCalledWith(
      sessionErr,
      'earnDiamondsFeed.missingClaim_session'
    );
  });

  it('v4: dedupes adjacent identical hero art deterministically without mutating inputs', () => {
    const sharedImg = 'https://smarter.poker/images/micro-tasks/prize-wheel-flying-chips.webp';
    const otherImg = 'https://smarter.poker/images/micro-tasks/treasure-chest-open-glow.webp';
    const offers = [1, 2, 3, 4, 5].map((n) =>
      makeOffer({
        id: `offerwallgg:dup-${n}`,
        title: `Game Quest ${n}`,
        category: 'games',
        image: sharedImg,
      })
    );
    const mixed = [
      ...offers,
      makeOffer({ id: 'x', title: 'Task x', category: 'surveys', image: otherImg }),
    ];
    const dedupedA = dedupeAdjacentOfferArt(mixed);
    expect(dedupedA.map((o) => o.image)).toEqual(dedupeAdjacentOfferArt(mixed).map((o) => o.image));
    for (let i = 1; i < offers.length; i += 1) {
      expect(dedupedA[i].image).not.toBe(dedupedA[i - 1].image);
    }
    // Only pictures the feed sent: a guessed file name drew a broken card.
    expect(new Set(dedupedA.map((o) => o.image))).toEqual(new Set([sharedImg, otherImg]));
    expect(dedupeAdjacentOfferArt(offers).every((o) => o.image === sharedImg)).toBe(true);
    // Original offers remain unmutated
    expect(offers.every((o) => o.image === sharedImg)).toBe(true);
  });

  it('v4: persists per-user saved bookmarks and supports combinable quick filters & platform detection', () => {
    expect(MICRO_TASK_QUICK_FILTER_OPTIONS.map((p) => p.label)).toEqual([
      'Quick Wins < 5 Min',
      '1,000+ Diamonds',
      'Top Rated 4.5+',
      'Saved',
    ]);
    expect(MICRO_TASK_DEVICE_OPTIONS.map((d) => d.label)).toEqual([
      'My Device',
      'All Devices',
      'IOS',
      'Android',
      'Web',
    ]);
    expect(detectCurrentDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)')).toBe('ios');
    expect(detectCurrentDevice('Mozilla/5.0 (Linux; Android 14)')).toBe('android');
    expect(detectCurrentDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('web');

    expect(savedMicroTasksStorageKey('u-99')).toBe('sp_micro_tasks_saved_u-99');
    expect(toggleSavedMicroTaskId('u-99', 'offery:quick-1')).toEqual(['offery:quick-1']);
    expect(readSavedMicroTaskIds('u-99')).toEqual(['offery:quick-1']);
    expect(toggleSavedMicroTaskId('u-99', 'offery:quick-1')).toEqual([]);

    const quickHighRated = makeOffer({
      id: 'offery:quick-1',
      title: 'Quick High Rated',
      payoutDiamonds: 1500,
      estimatedMinutes: 3,
      rating: 4.9,
      playerRatingsCount: 4,
    });
    const slowLow = makeOffer({
      id: 'admantum:slow-1',
      title: 'Slow Low Task',
      payoutDiamonds: 200,
      estimatedMinutes: 25,
      rating: 3.8,
      playerRatingsCount: 4,
    });
    const list = [quickHighRated, slowLow];
    expect(
      sortAndFilterMicroTasks(list, {
        quickFilters: ['quick_wins', 'high_payout', 'top_rated', 'saved'],
        savedIds: ['offery:quick-1'],
      }).map((o) => o.id)
    ).toEqual(['offery:quick-1']);
  });

  it('v4: evaluates Fast Credit, milestone Paid state, exact Xh Ym claim countdown, post-credit snapshot, streak & referralProgress', () => {
    const fastOffer = normalizeEarnOffer({
      id: 'offery:fast-1',
      provider: 'offery',
      title: 'Fast Survey',
      category: 'surveys',
      payoutDiamonds: 500,
      typicalCreditMinutes: 10,
      clickUrl: 'https://offery.io/click/fast-1',
      paidMilestones: ['m2'],
      milestones: [
        { id: 'm1', title: 'Install', payoutDiamonds: 100, paid: true },
        { id: 'm2', title: 'Level 5', payoutDiamonds: 200 },
        { id: 'm3', title: 'Level 10', payoutDiamonds: 200 },
      ],
    })!;
    expect(isFastCreditOffer(fastOffer)).toBe(true);
    expect(isFastCreditOffer({ fastCredit: false, typicalCreditMinutes: 45 })).toBe(false);
    expect(isMilestonePaid(fastOffer.milestones[0], fastOffer.paidMilestones)).toBe(true);
    expect(isMilestonePaid(fastOffer.milestones[1], fastOffer.paidMilestones)).toBe(true);
    expect(isMilestonePaid(fastOffer.milestones[2], fastOffer.paidMilestones)).toBe(false);

    const nowMs = Date.parse('2026-12-23T12:00:00Z');
    const startedAt = '2026-12-23T02:28:00Z'; // 9h 32m ago -> 14h 28m left
    expect(formatMissingClaimCountdown({ startedAt, canClaimMissing: false }, nowMs)).toBe(
      '14h 28m'
    );
    expect(formatMissingClaimCountdown({ startedAt, canClaimMissing: true }, nowMs)).toBeNull();

    // Post-credit newly completed offer detection
    const firstCompleted = [
      {
        id: 'offery:c1',
        provider: 'offery',
        title: 'First Done',
        payoutDiamonds: 120,
        completedAt: '2026-12-23T10:00:00Z',
        status: 'credited',
        category: 'surveys' as const,
        categoryLabel: 'Surveys',
        image: '',
      },
    ];
    expect(detectNewlyCompletedOffer('player-7', firstCompleted)).toBeNull();
    const secondCompleted = [
      {
        id: 'offery:c2',
        provider: 'offery',
        title: 'Brand New Credit',
        payoutDiamonds: 650,
        completedAt: '2026-12-23T11:00:00Z',
        status: 'credited',
        category: 'surveys' as const,
        categoryLabel: 'Surveys',
        image: '',
      },
      ...firstCompleted,
    ];
    expect(detectNewlyCompletedOffer('player-7', secondCompleted)?.id).toBe('offery:c2');

    // Streak & Referral Progress parsing
    const bundle = readEarnFeedBundle({
      offers: [videoRaw],
      streak: { currentDays: 4, bestDays: 9, activeToday: true },
      referralProgress: {
        completedCount: 3,
        pendingCount: 2,
        chipsEarned: 30,
        totalReferrals: 5,
      },
    });
    expect(bundle.streak).toEqual({ currentDays: 4, bestDays: 9, activeToday: true });
    expect(bundle.referralProgress).toEqual({
      completedCount: 3,
      pendingCount: 2,
      chipsEarned: 30,
      totalReferrals: 5,
    });
  });
});

describe('v5 feed flags, For You sort, eligibility, quick-filter counts', () => {
  it('parses payoutBoosted, endingSoon, previouslyInstalled, eligibilityPills and clickId only when the feed supplies them', () => {
    const plain = makeOffer({ id: 'p:1', title: 'Plain' });
    expect(plain.payoutBoosted).toBeUndefined();
    expect(plain.endingSoon).toBeUndefined();
    expect(plain.previouslyInstalled).toBeUndefined();
    expect(plain.eligibilityPills).toBeUndefined();
    expect(plain.clickId).toBeUndefined();
    const flagged = normalizeEarnOffer({
      id: 'p:2',
      title: 'Flagged',
      provider: 'offery',
      category: 'games',
      payoutDiamonds: 100,
      payoutBoosted: true,
      endingSoon: true,
      previouslyInstalled: true,
      eligibilityPills: ['New Users Only', 'new users only', ' ', 'US Only'],
      clickId: 'ck_123',
    });
    expect(flagged?.payoutBoosted).toBe(true);
    expect(flagged?.endingSoon).toBe(true);
    expect(flagged?.previouslyInstalled).toBe(true);
    expect(flagged?.eligibilityPills).toEqual(['New Users Only', 'US Only']);
    expect(flagged?.clickId).toBe('ck_123');
  });

  it('for_you sort deterministically boosts recommended and flagged offers', () => {
    const a = makeOffer({ id: 'a', title: 'A', payoutDiamonds: 900 });
    const b = makeOffer({ id: 'b', title: 'B', payoutDiamonds: 100, recommended: true });
    const c = makeOffer({ id: 'c', title: 'C', payoutDiamonds: 500, payoutBoosted: true });
    expect(offerForYouScore(b)).toBeGreaterThan(offerForYouScore(c));
    const first = sortAndFilterMicroTasks([a, b, c], { sortBy: 'for_you' }).map((o) => o.id);
    const second = sortAndFilterMicroTasks([c, b, a], { sortBy: 'for_you' }).map((o) => o.id);
    expect(first).toEqual(['b', 'c', 'a']);
    expect(second).toEqual(first);
    expect(MICRO_TASK_SORT_OPTIONS.some((o) => o.id === 'for_you')).toBe(true);
  });

  it('builds the eligibility checklist from feed pills and offer text', () => {
    const offer = makeOffer({
      id: 'e:1',
      title: 'Casino',
      description: 'New users only. First-time install required.',
      devices: ['ios'],
    });
    const list = parseEligibilityChecklist(
      offer,
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'
    );
    expect(list).toEqual(
      expect.arrayContaining(['New Users Only', 'First-Time Install', 'Device Match'])
    );
  });

  it('counts quick-filter matches on top of the other active filters', () => {
    const offers = [
      makeOffer({ id: 'q:1', title: 'Q1', payoutDiamonds: 2000, estimatedMinutes: 2 }),
      makeOffer({ id: 'q:2', title: 'Q2', payoutDiamonds: 50, estimatedMinutes: 2 }),
    ];
    expect(countQuickFilterMatches(offers, {}, 'high_payout')).toBe(1);
    expect(countQuickFilterMatches(offers, {}, 'quick_wins')).toBe(2);
    expect(countQuickFilterMatches(offers, { quickFilters: ['high_payout'] }, 'quick_wins')).toBe(
      1
    );
    expect(countQuickFilterMatches(offers, {}, 'saved')).toBe(0);
  });

  it('picks the furthest-along multi-milestone in-progress task', () => {
    const base = {
      offerId: 'x',
      provider: 'offery',
      payoutDiamonds: 100,
      estimatedMinutes: 5,
      category: 'games' as const,
      categoryLabel: 'Games',
      startedAt: '',
      canClaimMissing: false,
      claimSubmitted: false,
      image: '',
      clickUrl: '',
      startUrl: '',
    };
    const steps = [
      { id: '1', title: 'a', payoutDiamonds: 1 },
      { id: '2', title: 'b', payoutDiamonds: 1 },
      { id: '3', title: 'c', payoutDiamonds: 1 },
    ];
    expect(pickBestInProgressTask([{ ...base, id: 'single', milestones: [steps[0]] }])).toBeNull();
    const best = pickBestInProgressTask([
      { ...base, id: 'low', milestones: steps, paidMilestones: [] },
      { ...base, id: 'high', milestones: steps, paidMilestones: ['1', '2'] },
    ]);
    expect(best?.id).toBe('high');
  });
});

describe('LAW: Kings Club audit hardening — wire contracts, launch refusal, 401 refresh, reversed truth, shopping category', () => {
  it('accepts World Hub live referralProgress and streak wire keys without fabricating bestDays', () => {
    const bundle = readEarnFeedBundle({
      offers: [videoRaw],
      streak: {
        currentDays: 4,
        startDay: '2026-12-20',
        earnedTodayCount: 1,
        nextMilestoneDays: 7,
        nextBonusDiamonds: 500,
      },
      referralProgress: {
        totalInvited: 5,
        verifiedCount: 3,
        paidCount: 2,
        chipsPaid: 20,
      },
    });
    expect(bundle.streak).toEqual({
      currentDays: 4,
      bestDays: 0,
      activeToday: true,
    });
    expect(bundle.referralProgress).toEqual({
      completedCount: 3,
      pendingCount: 2,
      chipsEarned: 20,
      totalReferrals: 5,
    });

    const inactiveStreak = readEarnFeedBundle({
      offers: [videoRaw],
      streak: { currentDays: 2, earnedTodayCount: 0 },
    });
    expect(inactiveStreak.streak).toEqual({
      currentDays: 2,
      bestDays: 0,
      activeToday: false,
    });
  });

  it('refuses 400/401/403/502/503 launch responses and never records a false start before acceptance', async () => {
    const partnerOffer = makeOffer({
      id: 'offerwallgg:dead-offer',
      provider: 'offerwallgg',
      title: 'Expired Promo',
      category: 'games',
      payoutDiamonds: 400,
      clickUrl: 'https://offerwall.gg/click/dead-offer',
    });

    for (const status of [400, 401, 403, 502, 503]) {
      window.localStorage.clear();
      const calls: string[] = [];
      const fetchImpl = vi.fn(async (input: RequestInfo) => {
        const url = String(input);
        calls.push(url);
        return {
          ok: false,
          status,
          json: async () => (status === 400 ? { error: 'Offer Expired' } : {}),
        };
      });

      const outcome = await launchPartnerMicroTask(partnerOffer, {
        userId: 'player-refuse',
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });

      expect(outcome.mode).toBe('refused');
      if (outcome.mode === 'refused') {
        expect(outcome.error).toBe(
          status === 400 ? 'Offer Expired' : 'This Offer Is No Longer Available. Try Another Task.'
        );
      }
      // Never called /api/offerwall/activity and never recorded local In Progress
      expect(calls.some((u) => u.startsWith(OFFERWALL_ACTIVITY_PATH))).toBe(false);
      expect(
        window.localStorage.getItem('smarter_kings_started_micro_tasks:player-refuse')
      ).toBeNull();
    }
  });

  it('catches fetch rejections and distinguishes SESSION_REVOKED from refreshable 401 JWT expiry', async () => {
    const networkFailure = await readEarnDiamondsFeed({
      expectedUserId: 'player-1',
      fetchImpl: vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }) as unknown as typeof fetch,
    });
    expect(networkFailure).toEqual({
      status: 'error',
      offers: [],
      inProgressOffers: [],
      completedOffers: [],
      error: 'Micro Tasks Could Not Be Loaded',
    });

    // SESSION_REVOKED must NOT attempt refreshSession
    const revoked = await readEarnDiamondsFeed({
      expectedUserId: 'player-1',
      fetchImpl: vi.fn(async () => ({
        ok: false,
        status: 401,
        json: async () => ({ error: 'SESSION_REVOKED' }),
      })) as unknown as typeof fetch,
    });
    expect(revoked.status).toBe('signed_out');
    expect(authMock.refreshSession).not.toHaveBeenCalled();

    // Expired JWT (non-SESSION_REVOKED 401) refreshes once and retries with the new token
    authMock.refreshSession.mockResolvedValueOnce({
      data: { session: { access_token: 'tok-refreshed', user: { id: 'player-1' } } },
      error: null,
    });
    const retryFetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({ error: 'Invalid token' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ offers: [videoRaw] }),
      });
    const recovered = await readEarnDiamondsFeed({
      expectedUserId: 'player-1',
      fetchImpl: retryFetch as unknown as typeof fetch,
    });
    expect(authMock.refreshSession).toHaveBeenCalledTimes(1);
    expect(retryFetch).toHaveBeenCalledTimes(2);
    expect(retryFetch).toHaveBeenLastCalledWith(
      EARN_DIAMONDS_FEED_PATH,
      expect.objectContaining({ headers: { Authorization: 'Bearer tok-refreshed' } })
    );
    expect(recovered.status).toBe('ready');
    expect(recovered.offers).toHaveLength(1);
  });

  it('ignores reversed completed items in detectNewlyCompletedOffer and keeps shopping offers in Shopping/Cashback', () => {
    const initial = [
      {
        id: 'offery:c1',
        provider: 'offery',
        title: 'Credited Task',
        payoutDiamonds: 100,
        completedAt: '2026-12-23T10:00:00Z',
        status: 'credited',
        category: 'surveys' as const,
        categoryLabel: 'Surveys',
        image: '',
      },
    ];
    expect(detectNewlyCompletedOffer('player-rev', initial)).toBeNull();
    const withReversed = [
      {
        id: 'offery:rev-1',
        provider: 'offery',
        title: 'Reversed Chargeback Task',
        payoutDiamonds: 500,
        completedAt: '2026-12-23T11:00:00Z',
        status: 'reversed',
        category: 'games' as const,
        categoryLabel: 'Games',
        image: '',
      },
      ...initial,
    ];
    expect(detectNewlyCompletedOffer('player-rev', withReversed)).toBeNull();

    const shopOffer = normalizeEarnOffer({
      id: 'offery:shop-1',
      provider: 'offery',
      title: 'Cashback Grocery Offer',
      category: 'shopping',
      payoutDiamonds: 350,
      clickUrl: 'https://offery.io/click/shop-1',
    })!;
    expect(shopOffer.category).toBe('shopping');
    expect(shopOffer.categoryLabel).toBe('Shopping/Cashback');
    expect(sortAndFilterMicroTasks([shopOffer], { category: 'shopping' }).map((o) => o.id)).toEqual(
      ['offery:shop-1']
    );
  });
});
