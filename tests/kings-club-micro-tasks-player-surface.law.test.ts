/**
 * Kings Club Micro Tasks player surface: weekly top earners, instant screened
 * feed, server-priced Diamond spending, comeback reminders, featured daily
 * offer under the Player Survey, server chip milestones, and a problem report
 * on every offer. World Hub owns the catalog and the payout.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MICRO_TASKS_FEED_CACHE_PREFIX, clearUserCaches } from '../src/utils/clearUserCaches';
import {
  peekScreenedMicroTasksFeed,
  rememberScreenedMicroTasksFeed,
} from '../src/lib/microTasksFeedCache';
import {
  OFFERWALL_CHIP_MILESTONES_PATH,
  OFFER_PROBLEMS,
  claimMicroTasksChipMilestone,
} from '../src/lib/microTasksPlayer';
import type { EarnFeedState } from '../src/lib/earnDiamondsFeed';

const authMock = vi.hoisted(() => ({
  getSession: vi.fn(async () => ({
    data: { session: { access_token: 'tok', user: { id: 'player-1' } } },
    error: null,
  })),
}));

vi.mock('../src/lib/supabase', () => ({
  supabase: { auth: { getSession: authMock.getSession } },
}));

vi.mock('../src/utils/errorReporter', () => ({
  reportError: vi.fn(),
}));

const feed = readFileSync('src/lib/earnDiamondsFeed.ts', 'utf8');
const player = readFileSync('src/lib/microTasksPlayer.ts', 'utf8');
const cache = readFileSync('src/lib/microTasksFeedCache.ts', 'utf8');
const card = readFileSync('src/components/lobby/MicroTaskCard.tsx', 'utf8');
const menu = readFileSync('src/components/lobby/MicroTasksMenu.tsx', 'utf8');
const section = readFileSync('src/components/lobby/MicroTasksSection.tsx', 'utf8');
const panel = readFileSync('src/components/lobby/MicroTasksPlayerPanel.tsx', 'utf8');
const reminders = readFileSync('src/components/lobby/MicroTasksReminders.tsx', 'utf8');
const problem = readFileSync('src/components/lobby/MicroTaskProblem.tsx', 'utf8');
const app = readFileSync('src/App.tsx', 'utf8');
const purge = readFileSync('src/utils/clearUserCaches.ts', 'utf8');
const css = readFileSync('src/components/lobby/ClubPromotions.css', 'utf8');

const READY_FEED: EarnFeedState = {
  status: 'ready',
  offers: [],
  inProgressOffers: [],
  completedOffers: [],
  error: '',
};

describe('LAW: Kings Club Micro Tasks player surface', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('calls the World Hub extras and never invents a catalog or a payout', () => {
    expect(player).toContain("'/api/offerwall/leaderboard'");
    expect(player).toContain("'/api/offerwall/leaderboard-privacy'");
    expect(player).toContain("'/api/offerwall/spend-options'");
    expect(player).toContain("'/api/offerwall/spend'");
    expect(OFFERWALL_CHIP_MILESTONES_PATH).toBe('/api/offerwall/chip-milestones');
    expect(player).toContain("'/api/offerwall/chip-milestones'");
    expect(player).not.toContain('/api/offerwall/chip-milestones/claim');
    expect(player).toContain("'/api/offerwall/comeback'");
    expect(player).toContain("'/api/offerwall/offer-problem'");
    expect(player).toContain('status: 404');
    expect(player).toContain('never invented');
  });

  it('keeps the Player Survey at 1,000 Diamonds and puts the daily offer under it', () => {
    expect(feed).toContain('featuredDaily');
    expect(feed).toContain('pinFeaturedDaily');
    expect(feed).toContain('payoutDiamonds <= 0 ? 1000 : payoutDiamonds');
    expect(menu).toContain('Featured Offer Of The Day');
    expect(menu).toContain('Smarter.Poker Player Survey');
    expect(menu).toContain('bonusDiamonds');
  });

  it('preloads the screened feed and never starts a cached rejected offer', async () => {
    expect(app).toContain('preloadMicroTasksFeed');
    expect(MICRO_TASKS_FEED_CACHE_PREFIX).toBe('sp_mt_feed_');
    rememberScreenedMicroTasksFeed('player-a', READY_FEED);
    rememberScreenedMicroTasksFeed('player-b', READY_FEED);
    localStorage.setItem(`${MICRO_TASKS_FEED_CACHE_PREFIX}player-a`, '{"kept":false}');
    localStorage.setItem(`${MICRO_TASKS_FEED_CACHE_PREFIX}player-b`, '{"kept":false}');
    localStorage.setItem('device_theme', 'dark');

    clearUserCaches();

    expect(localStorage.getItem(`${MICRO_TASKS_FEED_CACHE_PREFIX}player-a`)).toBeNull();
    expect(localStorage.getItem(`${MICRO_TASKS_FEED_CACHE_PREFIX}player-b`)).toBeNull();
    expect(localStorage.getItem('device_theme')).toBe('dark');
    await vi.waitFor(() => {
      expect(peekScreenedMicroTasksFeed('player-a')).toBeNull();
    });
    expect(purge).toContain("import('../lib/microTasksFeedCache')");
    expect(purge).not.toMatch(/from ['"]\.\.\/lib\/microTasksFeedCache['"]/);
    expect(cache).toContain('rememberScreenedMicroTasksFeed');
    expect(feed).toContain('readEarnDiamondsFeed');
    expect(feed).toContain('offerListedOnFeed');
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

  it('puts the tasks first, and Problem With This Offer on every card', () => {
    expect(card).toContain('MicroTaskProblem');
    expect(menu).toContain('MicroTaskProblem');
    expect(problem).toContain('Problem With This Offer?');
    // World Hub refuses a report with no reason, and links "not paid" to the missing credit.
    expect(OFFER_PROBLEMS.map((row) => row.id)).toEqual([
      'wont_open',
      'not_paid',
      'wrong_reward',
      'wrong_steps',
      'other',
    ]);
    // The tasks come first. What to do with the Diamonds is under them.
    expect(section.indexOf('<MicroTasksPlayerPanel')).toBeGreaterThan(
      section.indexOf('<MicroTasksMenu')
    );
    expect(panel).toContain('Hide My Name On This Board');
    expect(panel).toContain('playerDisplayName');
    expect(panel).not.toMatch(/\{\s*row\.username\s*\}/);
    expect(reminders).toContain('Stop Task Reminders');
    expect(panel).not.toMatch(/sms|text message/i);
  });

  it('wears no yellow, purple, pink, gold, amber, violet, lavender or magenta text', () => {
    expect(css).not.toMatch(
      /#(?:f59e0b|fbbf24|fde68a|fcd34d|ffd700|a855f7|c084fc|ec4899|f472b6|d946ef)|(?:yellow|purple|pink|gold|amber|violet|lavender|magenta)/i
    );
    expect(panel).not.toMatch(/—/);
    expect(problem).not.toMatch(/—/);
  });
});
