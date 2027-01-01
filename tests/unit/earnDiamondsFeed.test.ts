import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import launchAnswers from '../fixtures/micro-task-launch-answers.json';
import {
  EARN_DIAMONDS_FEED_PATH,
  OFFERWALL_ACTIVITY_PATH,
  OFFERWALL_EARN_CONSENT_PATH,
  OFFERWALL_LAUNCH_PATH,
  OFFERWALL_MISSING_CLAIM_PATH,
  PLAYER_SURVEY_PATH,
  completedWasPaid,
  dedupeAdjacentOfferArt,
  detectCurrentDevice,
  detectNewlyCompletedOffer,
  formatMissingClaimCountdown,
  holdUnlockLine,
  isFastCreditOffer,
  missingClaimFeedback,
  isFeaturedPlayerSurvey,
  isMilestonePaid,
  launchPartnerMicroTask,
  mergeSavedMicroTasks,
  microTaskImageSrcSet,
  microTaskStartPath,
  normalizeEarnOffer,
  parseEligibilityChecklist,
  queueSavedMicroTask,
  readEarnDiamondsFeed,
  readEarnFeedBundle,
  readSavedMicroTaskIds,
  recordMicroTaskStart,
  rememberStartedMicroTask,
  microTaskShownTime,
  microTaskSuccessLine,
  microTaskTimeLine,
  reportedMicroTaskMinutes,
  savedMicroTasksStorageKey,
  sendPendingSaves,
  listMicroTasks,
  offerListedOnFeed,
  submitMissingDiamondsClaim,
  toggleSavedMicroTaskId,
  type EarnOffer,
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

function feedBody(offers: unknown[], more: Record<string, unknown> = {}) {
  return { offers, ...more };
}

const acceptedConsent = {
  diamondsTermsAccepted: true,
  surveyMatchOptIn: false,
  privacyAccepted: true,
  storeSafe: false,
};

function listedFetch(offers: unknown[], answer: (url: string) => unknown | Promise<unknown>) {
  return vi.fn(async (input: RequestInfo) => {
    const url = String(input);
    if (url.startsWith(EARN_DIAMONDS_FEED_PATH)) {
      return { ok: true, status: 200, json: async () => feedBody(offers) };
    }
    if (url.startsWith(OFFERWALL_EARN_CONSENT_PATH)) {
      return { ok: true, status: 200, json: async () => acceptedConsent };
    }
    return answer(url);
  });
}

beforeEach(() => {
  authMock.getSession.mockReset();
  authMock.getSession.mockResolvedValue({
    data: { session: { access_token: 'tok', user: { id: 'player-1' } } },
    error: null,
  });
  reporterMock.reportError.mockReset();
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.clear();
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Earn Diamonds feed & deterministic lists for Kings Club Micro Tasks', () => {
  it('pins the featured player survey first on default High-to-Low sort and drops blocked or completed rows', () => {
    const { offers } = readEarnFeedBundle({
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
    const { offers } = readEarnFeedBundle({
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
    }
    expect(reportedMicroTaskMinutes(12.4)).toBe(12);
    expect(reportedMicroTaskMinutes(0)).toBeNull();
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

  it('lists each key deterministically, whatever order the feed arrived in', () => {
    const { offers } = readEarnFeedBundle({
      featured: { ...surveyRaw, effort: 'easy' },
      offers: [
        { id: 'a:quiz', title: 'Quiz', category: 'quizzes', payoutDiamonds: 30, effort: 'easy' },
        { id: 'a:app', title: 'App', category: 'app-installs', payoutDiamonds: 66, effort: 'easy' },
        { id: 'a:game', title: 'Game', category: 'games', payoutDiamonds: 480, effort: 'medium' },
        { id: 'a:saga', title: 'Saga', category: 'games', payoutDiamonds: 9000, effort: 'long' },
      ].map((raw) => ({ provider: 'a', ...raw })),
    });
    const ids = (options: Parameters<typeof listMicroTasks>[1], list = offers) =>
      listMicroTasks(list, options).tasks.map((o) => o.id);
    for (const list of [offers, [...offers].reverse()]) {
      // Easy keeps the server's order; Highest Pay is reward alone, the survey included.
      expect(ids({ key: 'easy' }, list)).toEqual(['smarter:survey', 'a:quiz', 'a:app']);
      expect(ids({ key: 'top' }, list)).toEqual([
        'a:saga',
        'smarter:survey',
        'a:game',
        'a:app',
        'a:quiz',
      ]);
      expect(ids({ key: 'games' }, list)).toEqual(['a:game', 'a:saga']);
      expect(ids({ key: 'surveys' }, list)).toEqual(['smarter:survey']);
      expect(ids({ key: 'saved', saved: new Set(['a:app']) }, list)).toEqual(['a:app']);
      // A search looks through every task, whichever key is lit.
      expect(ids({ key: 'easy', query: 'saga' }, list)).toEqual(['a:saga']);
    }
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
    ).toBeNull();
    expect(
      microTaskStartPath({
        clickUrl: videoRaw.clickUrl,
        startUrl: '',
        featured: false,
        title: videoRaw.title,
        provider: 'offery',
      })
    ).toBeNull();
  });

  it('names the offer and never its reward in recordMicroTaskStart and handles /api/offerwall/launch & missing-claim', async () => {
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

    const fetchImpl = listedFetch([partnerOffer], async (url) => {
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
          repeatable: false,
        }),
      })
    );

    const storeOutcome = await launchPartnerMicroTask(partnerOffer, {
      userId: 'player-1',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(storeOutcome).toMatchObject({
      mode: 'store',
      storeUrl: 'https://play.google.com/store/apps/details?id=com.puzzle.king',
    });
    for (const storeUrl of [
      'https://play.google.com/store/apps/details',
      'https://play.google.com/store/apps/details?id=com.fake&id=com.swap',
      'https://apps.apple.com/us/redirect?url=https://example.com',
      'https://apps.apple.com.example.com/us/app/id123',
      'https://apps.apple.com:444/us/app/id123',
      'https://user@play.google.com/store/apps/details?id=com.fake',
      'http://apps.apple.com/us/app/id123',
      'market://details',
      'market://details?id=com.fake&id=com.swap',
      'market://search?q=com.fake',
      'itms-apps://apps.apple.com.example.com/us/app/id123',
      'javascript:alert(1)',
    ]) {
      const request = listedFetch(
        [partnerOffer],
        async () => new Response(JSON.stringify({ mode: 'store', storeUrl }))
      );
      expect(await launchPartnerMicroTask(partnerOffer, { fetchImpl: request })).toMatchObject({
        mode: 'refused',
      });
      expect(request).toHaveBeenCalledTimes(3);
    }
    const noStart = listedFetch([partnerOffer], async (url) => {
      if (url.startsWith(OFFERWALL_LAUNCH_PATH)) {
        return new Response(
          JSON.stringify({ mode: 'store', storeUrl: 'https://apps.apple.com/us/app/game/id123' })
        );
      }
      return new Response('{}', { status: 500 });
    });
    expect(await launchPartnerMicroTask(partnerOffer, { fetchImpl: noStart })).toMatchObject({
      mode: 'refused',
    });
    expect(noStart).toHaveBeenCalledTimes(4);
    expect(
      await launchPartnerMicroTask({ ...partnerOffer, moneyTask: true }, { fetchImpl: noStart })
    ).toMatchObject({ mode: 'refused' });
    expect(noStart).toHaveBeenCalledTimes(5);
    for (const flags of [
      { openIn: 'tab', tabUrl: 'https://elsewhere.example/' },
      { openIn: 'window', tabUrl: partnerOffer.clickUrl },
      { frameBlocked: true },
    ]) {
      const request = listedFetch(
        [partnerOffer],
        async () =>
          new Response(JSON.stringify({ mode: 'frame', frameUrl: partnerOffer.clickUrl, ...flags }))
      );
      expect(await launchPartnerMicroTask(partnerOffer, { fetchImpl: request })).toMatchObject({
        mode: 'refused',
      });
      expect(request).toHaveBeenCalledTimes(3);
    }
    // A start nobody recorded cannot be matched to its payment, so nothing opens (2026-12-25)
    const fallbackFetch = listedFetch([partnerOffer], async (url) => {
      if (url.startsWith(OFFERWALL_LAUNCH_PATH)) {
        return { ok: false, status: 404, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    });
    const unanswered = await launchPartnerMicroTask(partnerOffer, {
      fetchImpl: fallbackFetch as unknown as typeof fetch,
    });
    expect(unanswered).toEqual({
      mode: 'refused',
      retry: true,
      error: 'This Task Could Not Be Opened Safely, So Nothing Was Started. Try Again.',
    });

    // Missing claim submission
    const claimFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        duplicate: false,
        status: 'open',
        ticket: 'T-100',
        ticketStatus: 'open',
        ticketStatusWords: 'Waiting On Review',
        routedTo: 'kings-club',
      }),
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
    expect(claimRes).toEqual({
      ok: true,
      error: '',
      duplicate: false,
      status: 'open',
      ticket: 'T-100',
      ticketStatus: 'open',
      ticketStatusWords: 'Waiting On Review',
      routedTo: 'kings-club',
    });
    expect(claimRes.ticket).toBeTruthy();
    expect(missingClaimFeedback(claimRes)).toBe(
      'We Have Your Request. Your Ticket Is T-100. Waiting On Review'
    );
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
    const fetchImpl = listedFetch([videoRaw], async () => ({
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
      'earnDiamondsFeed.post_session'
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

  it('v4: persists per-user saved bookmarks and detects the platform', () => {
    expect(detectCurrentDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)')).toBe('ios');
    expect(detectCurrentDevice('Mozilla/5.0 (Linux; Android 14)')).toBe('android');
    expect(detectCurrentDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('web');

    expect(savedMicroTasksStorageKey('u-99')).toBe('sp_micro_tasks_saved_u-99');
    expect(toggleSavedMicroTaskId('u-99', 'offery:quick-1')).toEqual(['offery:quick-1']);
    expect(readSavedMicroTaskIds('u-99')).toEqual(['offery:quick-1']);
    expect(toggleSavedMicroTaskId('u-99', 'offery:quick-1')).toEqual([]);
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
        totalInvited: 5,
        verifiedCount: 3,
        paidCount: 3,
        chipsPaid: 30,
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

describe('v5 feed flags and eligibility', () => {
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

  it('audit law: reads World Hub earnedTodayCount without inventing bestDays, and treats reversed completions as unpaid', () => {
    const bundle = readEarnFeedBundle({
      offers: [],
      streak: { currentDays: 4, earnedTodayCount: 1 },
    });
    expect(bundle.streak).toEqual({
      currentDays: 4,
      bestDays: 0,
      activeToday: true,
    });

    const inactive = readEarnFeedBundle({
      offers: [],
      streak: { currentDays: 2, earnedTodayCount: 0 },
    });
    expect(inactive.streak).toEqual({
      currentDays: 2,
      bestDays: 0,
      activeToday: false,
    });

    expect(
      completedWasPaid({
        status: 'reversed',
        payoutDiamonds: 500,
      })
    ).toBe(false);
    expect(
      completedWasPaid({
        status: 'credited',
        payoutDiamonds: 500,
      })
    ).toBe(true);
  });

  it('audit pass-2 law: sendPendingSaves sends removals first, drops permanent 400/409 rejections, and drains a save pressed mid-flight', async () => {
    authMock.getSession.mockResolvedValue({
      data: { session: { access_token: 'tok-pass2' } },
      error: null,
    });
    const userId = 'u-pass2-queue';
    mergeSavedMicroTasks(userId, ['offery:keep-1']);
    queueSavedMicroTask(userId, 'offery:bad-409', true);
    queueSavedMicroTask(userId, 'offery:keep-1', false);

    const calls: Array<{ offerId: string; saved: boolean }> = [];
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      calls.push({ offerId: body.offerId, saved: body.saved });
      if (body.offerId === 'offery:bad-409') {
        return {
          ok: false,
          status: 409,
          json: async () => ({ ok: false, error: 'Limit reached', saved: [] }),
        } as Response;
      }
      // Queue another save mid-flight while offery:keep-1 is in flight
      if (body.offerId === 'offery:keep-1' && calls.length === 1) {
        queueSavedMicroTask(userId, 'offery:midflight-2', true);
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true }),
      } as Response;
    });

    const refused = await sendPendingSaves(userId, {
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(refused).toBe('Limit Reached');
    expect(calls).toEqual([
      { offerId: 'offery:keep-1', saved: false },
      { offerId: 'offery:bad-409', saved: true },
      { offerId: 'offery:midflight-2', saved: true },
    ]);
    expect(readSavedMicroTaskIds(userId)).toEqual([]);
  });
});

describe('screened feed is the only listing the client may show or start', () => {
  const legit = {
    id: 'ogads:legit-game',
    provider: 'ogads',
    title: 'Harbor Merge',
    category: 'games',
    payoutDiamonds: 240,
    clickUrl: 'https://ogads.com/click/legit-game',
  };
  const rejectedShapes = [
    {
      name: 'rejected campaign under another provider',
      stale: {
        id: 'admantum:ebay-copy',
        provider: 'admantum',
        title: 'eBay $500 Gift Card',
        category: 'games',
        payoutDiamonds: 5000,
        clickUrl: 'https://admantum.com/click/ebay-copy',
      },
    },
    {
      name: 'rejected campaign under another publisher account',
      stale: {
        id: 'offerwallgg:185385-acct-b',
        provider: 'offerwallgg',
        title: 'eBay $500 Gift Card',
        category: 'games',
        payoutDiamonds: 5000,
        clickUrl: 'https://offerwall.gg/click/185385-acct-b',
      },
    },
    {
      name: 'changed campaign ID',
      stale: {
        id: 'offerwallgg:999001',
        provider: 'offerwallgg',
        title: 'eBay $500 Gift Card',
        category: 'games',
        payoutDiamonds: 5000,
        clickUrl: 'https://offerwall.gg/click/999001',
      },
    },
    {
      name: 'renamed gift-card promo',
      stale: {
        id: 'offerwallgg:renamed-gift',
        provider: 'offerwallgg',
        title: 'Shop And Win A Shopping Card',
        category: 'games',
        payoutDiamonds: 5000,
        clickUrl: 'https://offerwall.gg/click/renamed-gift',
      },
    },
    {
      name: 'new title hiding a purchase funnel',
      stale: {
        id: 'offerwallgg:funnel-title',
        provider: 'offerwallgg',
        title: 'Quick Opinion Rewards',
        category: 'surveys',
        payoutDiamonds: 800,
        clickUrl: 'https://offerwall.gg/click/funnel-title',
      },
    },
    {
      name: 'purchase added to a later milestone',
      stale: {
        id: 'offerwallgg:later-buy',
        provider: 'offerwallgg',
        title: 'Harbor Merge',
        category: 'games',
        payoutDiamonds: 240,
        clickUrl: 'https://offerwall.gg/click/later-buy',
        milestones: [
          { id: 'm1', title: 'Install', payoutDiamonds: 40 },
          { id: 'm2', title: 'Buy The Starter Pack', payoutDiamonds: 200 },
        ],
      },
    },
    {
      name: 'optional purchase becoming mandatory',
      stale: {
        id: 'offerwallgg:must-buy',
        provider: 'offerwallgg',
        title: 'Harbor Merge',
        category: 'games',
        payoutDiamonds: 240,
        clickUrl: 'https://offerwall.gg/click/must-buy',
        warnings: ['Purchase Needed'],
        moneyTask: true,
      },
    },
    {
      name: 'changed reward',
      stale: {
        id: 'ogads:reward-changed',
        provider: 'ogads',
        title: 'Harbor Merge',
        category: 'games',
        payoutDiamonds: 9000,
        clickUrl: 'https://ogads.com/click/reward-changed',
      },
    },
    {
      name: 'false game category',
      stale: {
        id: 'offerwallgg:fake-game',
        provider: 'offerwallgg',
        title: 'eBay Deals',
        category: 'games',
        payoutDiamonds: 5000,
        clickUrl: 'https://offerwall.gg/click/fake-game',
      },
    },
    {
      name: 'three-account eBay example',
      stale: {
        id: 'offerwallgg:185385',
        provider: 'offerwallgg',
        title: 'eBay $500 Gift Card',
        category: 'games',
        payoutDiamonds: 5000,
        clickUrl: 'https://offerwall.gg/click/185385',
      },
    },
  ];

  it.each(rejectedShapes)(
    'does not list or start a $name the screened feed no longer returns',
    async ({ stale }) => {
      rememberStartedMicroTask(
        makeOffer({ id: stale.id, title: stale.title, ...stale }),
        'player-1'
      );
      toggleSavedMicroTaskId('player-1', stale.id);
      const bundle = readEarnFeedBundle({ offers: [legit] }, { userId: 'player-1' });
      expect(bundle.offers.map((offer) => offer.id)).toEqual(['ogads:legit-game']);
      expect(bundle.offers[0].payoutDiamonds).toBe(240);
      expect(bundle.inProgressOffers.map((item) => item.id)).not.toContain(stale.id);
      expect(
        listMicroTasks(bundle.offers, { key: 'saved', saved: new Set([stale.id]) }).tasks
      ).toEqual([]);
      const launch = listedFetch([legit], async () => ({
        ok: true,
        status: 200,
        json: async () => ({ mode: 'frame', frameUrl: stale.clickUrl }),
      }));
      expect(
        await launchPartnerMicroTask(makeOffer({ id: stale.id, title: stale.title, ...stale }), {
          userId: 'player-1',
          fetchImpl: launch as unknown as typeof fetch,
        })
      ).toMatchObject({ mode: 'refused' });
      expect(launch.mock.calls.some(([url]) => String(url).startsWith(OFFERWALL_LAUNCH_PATH))).toBe(
        false
      );
    }
  );

  it('keeps a legit historical claim after the campaign is removed from the list', () => {
    const bundle = readEarnFeedBundle(
      {
        offers: [legit],
        inProgress: [
          {
            id: 'offerwallgg:185385',
            provider: 'offerwallgg',
            title: 'eBay $500 Gift Card',
            payoutDiamonds: 5000,
            startedAt: '2026-12-20T00:00:00Z',
            canClaimMissing: true,
            startUrl: 'https://offerwall.gg/click/185385',
          },
        ],
        completed: [
          {
            id: 'offerwallgg:185385',
            provider: 'offerwallgg',
            title: 'eBay $500 Gift Card',
            diamonds: 5000,
            status: 'credited',
            completedAt: '2026-12-21T00:00:00Z',
          },
        ],
      },
      { userId: 'player-1' }
    );
    expect(bundle.offers.map((offer) => offer.id)).toEqual(['ogads:legit-game']);
    expect(bundle.completedOffers[0]).toMatchObject({
      id: 'offerwallgg:185385',
      payoutDiamonds: 5000,
    });
  });

  it('drops a newly expired campaign and a rejected campaign that reappears during catalog sync', () => {
    const expired = {
      id: 'admantum:100615',
      provider: 'admantum',
      title: 'Skincare Time',
      category: 'games',
      payoutDiamonds: 120,
      clickUrl: 'https://admantum.com/click/100615',
      status: 'expired',
      blocked: true,
    };
    const syncReturn = {
      id: 'offerwallgg:1783',
      provider: 'offerwallgg',
      title: 'Earn Haus',
      category: 'surveys',
      payoutDiamonds: 300,
      clickUrl: 'https://offerwall.gg/click/1783',
    };
    rememberStartedMicroTask(makeOffer({ id: syncReturn.id, title: syncReturn.title }), 'player-1');
    const bundle = readEarnFeedBundle({ offers: [legit, expired] }, { userId: 'player-1' });
    expect(bundle.offers.map((offer) => offer.id)).toEqual(['ogads:legit-game']);
    expect(bundle.inProgressOffers).toEqual([]);
    expect(offerListedOnFeed(bundle, syncReturn.id)).toBe(false);
  });

  it('opens only a validated App Store or Google Play listing and refuses lookalikes and unrestricted redirects', async () => {
    const offer = makeOffer({
      id: 'offerwallgg:install-77',
      title: 'Puzzle King',
      clickUrl: 'https://offerwall.gg/click/install-77',
    });
    const apple = listedFetch([offer], async (url) => {
      if (url.startsWith(OFFERWALL_LAUNCH_PATH)) {
        return new Response(
          JSON.stringify({ mode: 'store', storeUrl: 'https://apps.apple.com/us/app/game/id123' })
        );
      }
      return new Response(JSON.stringify({ ok: true }));
    });
    expect(
      await launchPartnerMicroTask(offer, { fetchImpl: apple as unknown as typeof fetch })
    ).toMatchObject({
      mode: 'store',
      storeUrl: 'https://apps.apple.com/us/app/game/id123',
      storeName: 'Apple App Store',
    });
    const play = listedFetch([offer], async (url) => {
      if (url.startsWith(OFFERWALL_LAUNCH_PATH)) {
        return new Response(
          JSON.stringify({
            mode: 'store',
            storeUrl: 'https://play.google.com/store/apps/details?id=com.puzzle.king',
          })
        );
      }
      return new Response(JSON.stringify({ ok: true }));
    });
    expect(
      await launchPartnerMicroTask(offer, { fetchImpl: play as unknown as typeof fetch })
    ).toMatchObject({
      mode: 'store',
      storeName: 'Google Play',
    });
    for (const storeUrl of [
      'https://apps.apple.com.example.com/us/app/id123',
      'https://play.google.com.evil.test/store/apps/details?id=com.puzzle.king',
      'https://apps.apple.com/us/redirect?url=https://example.com',
      'https://bit.ly/not-a-store',
    ]) {
      const request = listedFetch(
        [offer],
        async () => new Response(JSON.stringify({ mode: 'store', storeUrl }))
      );
      expect(
        await launchPartnerMicroTask(offer, { fetchImpl: request as unknown as typeof fetch })
      ).toMatchObject({ mode: 'refused' });
    }
  });

  it('sends a reused first-party device id on start and launch, and names automation', async () => {
    const offer = makeOffer({
      id: 'offerwallgg:install-77',
      title: 'Puzzle King',
      clickUrl: 'https://offerwall.gg/click/install-77',
    });
    const headersOf = (call: unknown) =>
      ((call as [string, RequestInit])[1].headers ?? {}) as Record<string, string>;
    Object.defineProperty(navigator, 'webdriver', { configurable: true, get: () => false });
    const first = listedFetch([offer], async (url) => {
      if (url.startsWith(OFFERWALL_LAUNCH_PATH)) {
        return new Response(JSON.stringify({ ok: true, mode: 'frame', frameUrl: offer.clickUrl }));
      }
      return new Response(JSON.stringify({ ok: true }));
    });
    await recordMicroTaskStart(offer, 'tok', first as unknown as typeof fetch);
    const startHeaders = headersOf(first.mock.calls[0]);
    expect(startHeaders['X-Sp-Device']).toMatch(/^[0-9a-f-]{36}$/i);
    expect(startHeaders['X-Sp-Webdriver']).toBeUndefined();
    expect(window.localStorage.getItem('sp-mt-device')).toBe(startHeaders['X-Sp-Device']);

    const second = listedFetch([offer], async (url) => {
      if (url.startsWith(OFFERWALL_LAUNCH_PATH)) {
        return new Response(JSON.stringify({ ok: true, mode: 'frame', frameUrl: offer.clickUrl }));
      }
      return new Response(JSON.stringify({ ok: true }));
    });
    expect(
      await launchPartnerMicroTask(offer, { fetchImpl: second as unknown as typeof fetch })
    ).toMatchObject({ mode: 'frame' });
    const launchCall = second.mock.calls.find(([url]) =>
      String(url).startsWith(OFFERWALL_LAUNCH_PATH)
    );
    const activityCall = second.mock.calls.find(([url]) =>
      String(url).startsWith(OFFERWALL_ACTIVITY_PATH)
    );
    expect(headersOf(launchCall)['X-Sp-Device']).toBe(startHeaders['X-Sp-Device']);
    expect(headersOf(activityCall)['X-Sp-Device']).toBe(startHeaders['X-Sp-Device']);

    Object.defineProperty(navigator, 'webdriver', { configurable: true, get: () => true });
    const automated = vi.fn(async () => new Response(JSON.stringify({ ok: true })));
    await recordMicroTaskStart(offer, 'tok', automated as unknown as typeof fetch);
    expect(headersOf(automated.mock.calls[0])['X-Sp-Webdriver']).toBe('1');
    expect(headersOf(automated.mock.calls[0])['X-Sp-Device']).toBe(startHeaders['X-Sp-Device']);
    Object.defineProperty(navigator, 'webdriver', { configurable: true, get: () => false });
  });

  it('surfaces a fraud block from activity and never starts the partner task', async () => {
    const offer = makeOffer({
      id: 'offerwallgg:install-77',
      title: 'Puzzle King',
      clickUrl: 'https://offerwall.gg/click/install-77',
    });
    const said = 'This Device Cannot Start Micro Tasks Right Now.';
    const blocked = listedFetch([offer], async (url) => {
      if (url.startsWith(OFFERWALL_LAUNCH_PATH)) {
        return new Response(JSON.stringify({ ok: true, mode: 'frame', frameUrl: offer.clickUrl }));
      }
      return new Response(
        JSON.stringify({
          ok: false,
          code: 'micro_task_fraud_blocked',
          error: said,
          reasons: ['device'],
        }),
        { status: 403 }
      );
    });
    expect(
      await launchPartnerMicroTask(offer, {
        userId: 'player-1',
        fetchImpl: blocked as unknown as typeof fetch,
      })
    ).toEqual({ mode: 'refused', error: said });
    expect(
      blocked.mock.calls.some(([url]) => String(url).startsWith(OFFERWALL_ACTIVITY_PATH))
    ).toBe(true);
    expect(window.localStorage.getItem('smarter_kings_started_micro_tasks:player-1')).toBeNull();

    const launchBlocked = listedFetch(
      [offer],
      async () =>
        new Response(
          JSON.stringify({
            ok: false,
            code: 'micro_task_fraud_blocked',
            error: said,
            reasons: ['webdriver'],
          }),
          { status: 403 }
        )
    );
    expect(
      await launchPartnerMicroTask(offer, {
        fetchImpl: launchBlocked as unknown as typeof fetch,
      })
    ).toEqual({ mode: 'refused', error: said });
    expect(
      launchBlocked.mock.calls.some(([url]) => String(url).startsWith(OFFERWALL_ACTIVITY_PATH))
    ).toBe(false);
  });

  // The same file World Hub proves its launch route against (a-task-opens-where-it-works).
  it('opens every answer the launch route can give, and only after the start is on record', async () => {
    const offer = makeOffer({
      id: 'offerwallgg:1',
      title: 'Blast it!',
      clickUrl: launchAnswers.clickUrl,
    });
    for (const { way, body } of launchAnswers.answers) {
      const ask = (started: number) =>
        listedFetch([offer], async (url) =>
          url.startsWith(OFFERWALL_LAUNCH_PATH)
            ? new Response(JSON.stringify(body))
            : new Response(JSON.stringify({ ok: started === 200 }), { status: started })
        );
      const opens = ask(200);
      const outcome = await launchPartnerMicroTask(offer, { fetchImpl: opens });
      expect(outcome.mode, JSON.stringify(body)).toBe(way);
      if (outcome.mode === 'store') expect(outcome.storeUrl).toBe(body.storeUrl);
      if (outcome.mode === 'tab') expect(outcome.tabUrl).toBe(launchAnswers.clickUrl);
      expect(String(opens.mock.calls.at(-1)![0])).toBe(OFFERWALL_ACTIVITY_PATH);
      expect(await launchPartnerMicroTask(offer, { fetchImpl: ask(500) })).toMatchObject({
        mode: 'refused',
        retry: true,
      });
    }
    expect([...new Set(launchAnswers.answers.map((row) => row.way))].sort()).toEqual([
      'frame',
      'store',
      'tab',
    ]);
    // An answer in the store's own scheme is the same listing.
    const market = listedFetch([offer], async (url) =>
      url.startsWith(OFFERWALL_LAUNCH_PATH)
        ? new Response(
            JSON.stringify({
              mode: 'store',
              storeUrl: 'market://details?id=com.blast.it&referrer=a%3D1',
            })
          )
        : new Response('{"ok":true}')
    );
    expect(await launchPartnerMicroTask(offer, { fetchImpl: market })).toEqual({
      mode: 'store',
      storeName: 'Google Play',
      storeUrl: 'https://play.google.com/store/apps/details?id=com.blast.it&referrer=a%3D1',
    });
  });

  it('refuses a blocked iframe and never starts from a cached rejected offer', async () => {
    const offer = makeOffer({
      id: 'offerwallgg:install-77',
      title: 'Puzzle King',
      clickUrl: 'https://offerwall.gg/click/install-77',
    });
    const blocked = listedFetch(
      [offer],
      async () =>
        new Response(
          JSON.stringify({ mode: 'frame', frameUrl: offer.clickUrl, frameBlocked: true })
        )
    );
    expect(
      await launchPartnerMicroTask(offer, { fetchImpl: blocked as unknown as typeof fetch })
    ).toMatchObject({ mode: 'refused' });
    rememberStartedMicroTask(offer, 'player-1');
    const gone = listedFetch(
      [legit],
      async () => new Response(JSON.stringify({ mode: 'frame', frameUrl: offer.clickUrl }))
    );
    expect(
      await launchPartnerMicroTask(offer, {
        userId: 'player-1',
        fetchImpl: gone as unknown as typeof fetch,
      })
    ).toMatchObject({ mode: 'refused', ended: true });
  });
});

describe('measured and partner offer stats from the World Hub feed', () => {
  const base = {
    id: 'ogads:stats-1',
    provider: 'ogads',
    title: 'Harbor Merge',
    category: 'games',
    payoutDiamonds: 240,
    clickUrl: 'https://ogads.com/click/stats-1',
  };

  it("keeps today's time and success behavior when the new fields are missing", () => {
    const stated = normalizeEarnOffer({ ...base, estimatedMinutes: 12 })!;
    expect(stated.estimatedMinutes).toBe(12);
    expect(stated.timeSource).toBeUndefined();
    expect(stated.successLabel).toBeUndefined();
    expect(microTaskTimeLine(stated)).toBe('Games · 12 Min');
    expect(microTaskSuccessLine(stated)).toBe('');

    const silent = normalizeEarnOffer({ ...base, estimatedMinutes: null, conversion: null })!;
    expect(silent.estimatedMinutes).toBeNull();
    expect(silent.conversion).toBeNull();
    expect(microTaskTimeLine(silent)).toBe('Games');
    expect(microTaskSuccessLine(silent)).toBe('');
    expect(silent.description).not.toMatch(/\bmin/i);
  });

  it('shows a partner time as the partner figure, never as a measured time', () => {
    const partner = normalizeEarnOffer({
      ...base,
      estimatedMinutes: 12,
      timeSource: 'partner',
      timeLabel: 'Partner: 12 Min',
    })!;
    expect(microTaskShownTime(partner)).toBe('Partner: 12 Min');
    expect(microTaskTimeLine(partner)).toBe('Games · Partner: 12 Min');
    expect(microTaskShownTime(partner)).toMatch(/Partner/);
    expect(microTaskShownTime(partner)).not.toBe('12 Min');
  });

  it('shows a measured time without calling it a partner estimate', () => {
    const measured = normalizeEarnOffer({
      ...base,
      estimatedMinutes: 12,
      timeSource: 'measured',
      timeLabel: '12 Min',
    })!;
    expect(microTaskShownTime(measured)).toBe('12 Min');
    expect(microTaskTimeLine(measured)).toBe('Games · 12 Min');
    expect(microTaskShownTime(measured)).not.toMatch(/Partner/i);
  });

  it('shows no time when the source is unknown, and never invents a missing time', () => {
    const unknown = normalizeEarnOffer({
      ...base,
      estimatedMinutes: 12,
      timeSource: 'unknown',
      timeLabel: '',
    })!;
    expect(unknown.estimatedMinutes).toBeNull();
    expect(microTaskShownTime(unknown)).toBe('');
    expect(microTaskTimeLine(unknown)).toBe('Games');

    const missing = normalizeEarnOffer({ ...base })!;
    expect(missing.estimatedMinutes).toBeNull();
    expect(microTaskShownTime(missing)).toBe('');
  });

  it('shows the server success label and never invents a rate from payout', () => {
    const labeled = normalizeEarnOffer({
      ...base,
      payoutDiamonds: 9000,
      successRate: 0.42,
      successSource: 'measured',
      successLabel: 'Measured: 42%',
    })!;
    expect(labeled.successRate).toBe(0.42);
    expect(microTaskSuccessLine(labeled)).toBe('Measured: 42%');

    const unlabeled = normalizeEarnOffer({
      ...base,
      payoutDiamonds: 9000,
      conversion: null,
    })!;
    expect(unlabeled.successRate).toBeUndefined();
    expect(microTaskSuccessLine(unlabeled)).toBe('');
    expect(microTaskSuccessLine(unlabeled)).not.toMatch(/%/);
  });

  it('keeps Highest Pay on advertised payoutDiamonds and Recommended on serverRank', () => {
    const { offers } = readEarnFeedBundle({
      offers: [
        {
          ...base,
          id: 'ogads:cheap',
          title: 'Cheap High Score',
          payoutDiamonds: 40,
          valueScore: 99,
          serverRank: 2,
          effort: 'easy',
        },
        {
          ...base,
          id: 'ogads:rich',
          title: 'Rich Low Score',
          payoutDiamonds: 800,
          valueScore: 1,
          serverRank: 1,
          effort: 'easy',
        },
        {
          ...base,
          id: 'ogads:mid',
          title: 'Mid Rank',
          payoutDiamonds: 200,
          valueScore: 50,
          serverRank: 0,
          effort: 'easy',
        },
      ],
    });
    expect(listMicroTasks(offers, { key: 'top' }).tasks.map((offer) => offer.id)).toEqual([
      'ogads:rich',
      'ogads:mid',
      'ogads:cheap',
    ]);
    expect(listMicroTasks(offers, { key: 'easy' }).tasks.map((offer) => offer.id)).toEqual([
      'ogads:mid',
      'ogads:rich',
      'ogads:cheap',
    ]);
    expect(offers.find((offer) => offer.id === 'ogads:rich')?.payoutDiamonds).toBe(800);
  });
});

describe('missing-credit tickets and holds from the World Hub feed', () => {
  const hold = {
    id: 'hold-1',
    provider: 'offery',
    offerId: 'vid-1',
    title: 'Watch A Clip',
    diamonds: 40,
    status: 'held',
    releaseAt: '2026-12-30T12:00:00Z',
    createdAt: '2026-12-27T12:00:00Z',
    transactionId: 'tx-1',
  };

  it('reads holds from the real payload and fails if the holds array is dropped', () => {
    const bundle = readEarnFeedBundle({
      offers: [videoRaw],
      holds: [
        hold,
        { ...hold, id: 'hold-2', status: 'pending', diamonds: 12, title: 'Pending Survey' },
        { ...hold, id: 'hold-3', status: 'reversed', diamonds: 8, title: 'Taken Back' },
      ],
    });
    expect(bundle.holds).toHaveLength(3);
    expect(bundle.holds[0]).toMatchObject({
      id: 'hold-1',
      title: 'Watch A Clip',
      diamonds: 40,
      status: 'held',
      releaseAt: '2026-12-30T12:00:00Z',
      transactionId: 'tx-1',
    });
    expect(bundle.holds.map((item) => item.status)).toEqual(['held', 'pending', 'reversed']);
    expect(holdUnlockLine(bundle.holds[0])).toBe('Unlock Date: December 30');
    // A dropped holds array is not an empty list the player asked for: the reader must keep it.
    expect(readEarnFeedBundle({ offers: [videoRaw] }).holds).toEqual([]);
    expect(
      Object.prototype.hasOwnProperty.call(readEarnFeedBundle({ offers: [videoRaw] }), 'holds')
    ).toBe(true);
  });

  it('reads ticket fields on in-progress items and returns them from a missing-credit claim', async () => {
    const bundle = readEarnFeedBundle({
      offers: [videoRaw],
      inProgress: [
        {
          id: 'offery:vid-1',
          provider: 'offery',
          title: 'Watch A Clip',
          payoutDiamonds: 40,
          startedAt: '2026-12-20T00:00:00Z',
          canClaimMissing: true,
          claimSubmitted: true,
          ticket: 'T-77',
          ticketStatus: 'open',
          ticketStatusWords: 'Waiting On Review',
        },
      ],
    });
    expect(bundle.inProgressOffers[0]).toMatchObject({
      ticket: 'T-77',
      ticketStatus: 'open',
      ticketStatusWords: 'Waiting On Review',
    });

    const claimFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        duplicate: true,
        status: 'open',
        ticket: 'T-77',
        ticketStatus: 'open',
        ticketStatusWords: 'Waiting On Review',
        routedTo: 'kings-club',
      }),
    }));
    const answer = await submitMissingDiamondsClaim(
      { id: 'offery:vid-1', offerId: 'vid-1', provider: 'offery', title: 'Watch A Clip' },
      { fetchImpl: claimFetch as unknown as typeof fetch }
    );
    expect(answer.ticket).toBe('T-77');
    expect(answer.ticketStatusWords).toBe('Waiting On Review');
    expect(answer.duplicate).toBe(true);
    expect(missingClaimFeedback(answer)).toContain('Your Ticket Is T-77');
    expect(missingClaimFeedback(answer)).toContain('Waiting On Review');
    // A claim never reports a credit.
    expect(JSON.stringify(answer)).not.toMatch(/credited|diamondsAdded|payout/i);
  });

  it('fails when a successful claim body has no ticket field', async () => {
    const claimFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        duplicate: false,
        status: 'open',
        ticketStatus: 'open',
        ticketStatusWords: 'Waiting On Review',
        routedTo: 'kings-club',
      }),
    }));
    const answer = await submitMissingDiamondsClaim(
      { id: 'offery:vid-1', offerId: 'vid-1', provider: 'offery', title: 'Watch A Clip' },
      { fetchImpl: claimFetch as unknown as typeof fetch }
    );
    // The reader returns what the body held. A missing ticket stays missing, so a
    // screen that requires the reference cannot invent one.
    expect(answer.ok).toBe(true);
    expect(answer.ticket).toBeUndefined();
    expect(missingClaimFeedback(answer)).not.toMatch(/Your Ticket Is/);
  });
});
