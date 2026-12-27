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
  parseComebackNudge,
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
        rows: [
          { username: 'Ace', diamonds: 40, email: 'hidden@example.com', is_horse: true },
          { name: 'Bee', diamondsEarned: 12 },
          { username: '', diamonds: 9 },
        ],
      })
    ).toEqual([
      { username: 'Ace', diamonds: 40, rank: 1 },
      { username: 'Bee', diamonds: 12, rank: 2 },
    ]);
    expect(
      parseLeaderboardRows({
        rows: [{ username: 'kingfish', alias: 'KingFish', diamonds: 8 }],
      })
    ).toEqual([{ username: 'kingfish', alias: 'KingFish', diamonds: 8, rank: 1 }]);
  });

  it('keeps chips, Kings Club perks and prize tournament entries, and refuses VIP', () => {
    expect(spendKindOf({ kind: 'vip', title: 'VIP Month' })).toBeNull();
    expect(spendKindOf({ kind: 'chips', title: 'Chip Pack' })).toBe('chips');
    expect(
      parseSpendOptions({
        options: [
          { id: 'chips-1', kind: 'chips', title: 'Chip Pack', diamonds: 200, chips: 50 },
          { id: 'vip-1', kind: 'vip', title: 'VIP', diamonds: 100 },
          { id: 'perk-1', kind: 'kings_club_perk', title: 'Club Perk', diamonds: 80 },
          { id: 't-1', kind: 'prize_tournament', title: 'Prize Entry', diamonds: 150 },
          { id: 'no-price', kind: 'chips', title: 'Guessed', chips: 10 },
        ],
      }).map((option) => option.id)
    ).toEqual(['chips-1', 'perk-1', 't-1']);
  });

  it('reads chip milestone levels from the server and does not invent a rate', () => {
    expect(
      parseChipMilestones({
        milestones: [
          { id: 'm1', diamonds: 500, chips: 20 },
          { id: 'm2', diamondsRequired: 1000, rewardChips: 50, claimed: true },
        ],
      })
    ).toEqual([
      { id: 'm1', diamonds: 500, chips: 20, claimed: false, title: '500 Diamonds' },
      { id: 'm2', diamonds: 1000, chips: 50, claimed: true, title: '1,000 Diamonds' },
    ]);
  });

  it('reads a comeback nudge from the server words', () => {
    expect(
      parseComebackNudge({
        nudge: { offerId: 'offery:1', words: "You're 1 Step From 800 Diamonds" },
      })
    ).toMatchObject({ offerId: 'offery:1', words: "You're 1 Step From 800 Diamonds" });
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
