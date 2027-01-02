import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readEarnFeedBundle } from '../../src/lib/earnDiamondsFeed';
import {
  clearMicroTasksFeedCache,
  dropOffersMissingFromLive,
  peekScreenedMicroTasksFeed,
  rememberScreenedMicroTasksFeed,
} from '../../src/lib/microTasksFeedCache';
import {
  parseChipMilestones,
  parseLeaderboardRows,
  parseSpendOptions,
  claimMicroTasksChipMilestone,
  readMicroTasksChipMilestones,
  readMicroTasksLeaderboard,
  spendKindOf,
} from '../../src/lib/microTasksPlayer';

const authMock = vi.hoisted(() => ({
  getSession: vi.fn(async () => ({
    data: { session: { access_token: 'tok', user: { id: 'player-1' } } },
    error: null,
  })),
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: { auth: { getSession: authMock.getSession } },
}));

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: vi.fn(),
}));

beforeEach(() => {
  clearMicroTasksFeedCache();
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearMicroTasksFeedCache();
});

describe('Kings Club Micro Tasks player extras', () => {
  it('pins the Player Survey above the featured daily offer and keeps a server bonus only', () => {
    const { offers, featuredDaily } = readEarnFeedBundle({
      featured: {
        id: 'smarter:survey',
        provider: 'smarter',
        title: 'Smarter.Poker Player Survey',
        category: 'surveys',
        payoutDiamonds: 1000,
        clickUrl: '/hub/player-survey',
        featured: true,
      },
      featuredDaily: {
        offer: {
          id: 'offery:daily',
          provider: 'offery',
          title: 'Daily Clip',
          category: 'videos',
          payoutDiamonds: 80,
          clickUrl: 'https://offery.io/click/daily',
        },
        bonusDiamonds: 25,
      },
      offers: [
        {
          id: 'offerwallgg:big',
          provider: 'offerwallgg',
          title: 'Big Game',
          category: 'games',
          payoutDiamonds: 500,
          clickUrl: 'https://offerwall.gg/click/big',
        },
      ],
    });
    expect(offers.map((offer) => offer.id)).toEqual([
      'smarter:survey',
      'offery:daily',
      'offerwallgg:big',
    ]);
    expect(featuredDaily?.bonusDiamonds).toBe(25);
    expect(offers[0].payoutDiamonds).toBe(1000);
  });

  it('does not invent a daily bonus the server did not send', () => {
    const { featuredDaily } = readEarnFeedBundle({
      featuredDaily: {
        id: 'offery:daily',
        provider: 'offery',
        title: 'Daily Clip',
        payoutDiamonds: 80,
        clickUrl: 'https://offery.io/click/daily',
      },
      offers: [
        {
          id: 'offery:daily',
          provider: 'offery',
          title: 'Daily Clip',
          payoutDiamonds: 80,
          clickUrl: 'https://offery.io/click/daily',
        },
      ],
    });
    expect(featuredDaily?.bonusDiamonds).toBeUndefined();
  });

  it('drops a cached offer the live screened feed no longer returns', () => {
    const cached = {
      status: 'ready' as const,
      offers: [
        {
          id: 'gone',
          provider: 'offery',
          title: 'Rejected Offer',
          description: '',
          image: '',
          category: 'other' as const,
          categoryLabel: 'Other',
          payoutDiamonds: 10,
          estimatedMinutes: null,
          devices: [],
          rating: null,
          ratingCount: 0,
          conversion: null,
          recommended: false,
          milestones: [],
          clickUrl: '',
          startUrl: '',
          kind: 'offer' as const,
          featured: false,
          repeatable: false,
          completed: false,
          blocked: false,
        },
      ],
      inProgressOffers: [],
      completedOffers: [],
      error: '',
    };
    const live = { ...cached, offers: [] };
    expect(dropOffersMissingFromLive(cached, live).offers).toEqual([]);
  });

  it('keeps the last screened feed for the same player only', () => {
    rememberScreenedMicroTasksFeed('player-1', {
      status: 'ready',
      offers: [],
      inProgressOffers: [],
      completedOffers: [],
      error: '',
    });
    expect(peekScreenedMicroTasksFeed('player-1')?.status).toBe('ready');
    expect(peekScreenedMicroTasksFeed('player-2')).toBeNull();
  });

  it('reads leaderboard usernames only and never invents a row', () => {
    expect(
      parseLeaderboardRows({
        entries: [
          { username: 'Ace', diamonds: 40, email: 'hidden@example.com', is_horse: true },
          { username: 'Bee', diamonds: 12 },
          { username: '', diamonds: 9 },
        ],
      })
    ).toEqual([
      { username: 'Ace', diamonds: 40, rank: 1 },
      { username: 'Bee', diamonds: 12, rank: 2 },
    ]);
    expect(
      parseLeaderboardRows({
        entries: [{ username: 'kingfish', alias: 'KingFish', diamonds: 8 }],
      })
    ).toEqual([{ username: 'kingfish', alias: 'KingFish', diamonds: 8, rank: 1 }]);
  });

  // The shapes below are what World Hub's routes answer. A field read under another name
  // left the board empty and printed "chips_100" where the name belongs.
  it('reads the spend options World Hub sends, by their own names, and refuses VIP', () => {
    expect(spendKindOf({ kind: 'vip', label: 'VIP Month' })).toBeNull();
    expect(
      parseSpendOptions({
        options: [
          {
            id: 'chips_500',
            kind: 'chips',
            label: '5 Kings Club Promo Chips',
            diamonds: 500,
            chips: 5,
            rate: 100,
          },
          { id: 'vip-1', kind: 'vip', label: 'VIP', diamonds: 100 },
          { id: 'perk_1', kind: 'perk', itemId: '1', label: '30s Time Bank', diamonds: 500 },
          {
            id: 'trivia_nightly_entry',
            kind: 'tournament',
            label: 'Prize Trivia Tournament Entry',
            diamonds: 100,
          },
          { id: 'no-price', kind: 'chips', label: 'Guessed', chips: 10 },
          { id: 'no-name', kind: 'chips', diamonds: 10, chips: 1 },
        ],
      }).map((option) => [option.kind, option.title])
    ).toEqual([
      ['chips', '5 Kings Club Promo Chips'],
      ['kings_club_perk', '30s Time Bank'],
      ['prize_tournament', 'Prize Trivia Tournament Entry'],
    ]);
  });

  it('opens a chip milestone only when the server says it is unlocked', () => {
    expect(
      parseChipMilestones({
        milestones: [
          {
            id: 'milestone_500',
            earned: 500,
            diamonds: 500,
            chips: 5,
            unlocked: true,
            claimed: true,
          },
          {
            id: 'milestone_2000',
            earned: 2000,
            diamonds: 2000,
            chips: 20,
            unlocked: false,
            claimed: false,
          },
        ],
      }).map((level) => [level.earned, level.unlocked, level.claimed])
    ).toEqual([
      [500, true, true],
      [2000, false, false],
    ]);
  });

  it('a week the server could not read is not an empty board, and a hidden name stays hidden', async () => {
    const answer = (payload: object) =>
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({ ok: true, status: 200, json: async () => payload }))
      );
    answer({ known: false, entries: [], optedOut: false });
    await expect(readMicroTasksLeaderboard()).resolves.toMatchObject({ status: 'error' });
    answer({
      known: true,
      entries: [{ rank: 1, username: 'Ace', diamonds: 40 }],
      optedOut: true,
    });
    await expect(readMicroTasksLeaderboard()).resolves.toMatchObject({
      status: 'ready',
      optOut: true,
      rows: [{ username: 'Ace' }],
    });
  });

  it('treats a missing World Hub extra as unavailable, never as fake rows', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 404,
        json: async () => ({ error: 'Unknown provider' }),
      }))
    );
    await expect(readMicroTasksLeaderboard()).resolves.toMatchObject({
      status: 'unavailable',
      rows: [],
    });
    await expect(readMicroTasksChipMilestones()).resolves.toMatchObject({
      status: 'unavailable',
      milestones: [],
    });
  });

  it('claims a chip milestone on POST /api/offerwall/chip-milestones', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(claimMicroTasksChipMilestone('m1', 'req-1')).resolves.toMatchObject({
      ok: true,
      requestId: 'req-1',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/offerwall/chip-milestones',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ milestoneId: 'm1', requestId: 'req-1' }),
      })
    );
    expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain('/claim');
  });
});
