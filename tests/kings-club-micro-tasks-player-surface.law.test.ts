/**
 * Kings Club Micro Tasks player surface: weekly top earners, instant screened
 * feed, server-priced Diamond spending, comeback reminders, featured daily
 * offer under the Player Survey, server chip milestones, and a problem report
 * on every offer. World Hub owns the catalog and the payout.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const feed = readFileSync('src/lib/earnDiamondsFeed.ts', 'utf8');
const player = readFileSync('src/lib/microTasksPlayer.ts', 'utf8');
const cache = readFileSync('src/lib/microTasksFeedCache.ts', 'utf8');
const card = readFileSync('src/components/lobby/MicroTaskCard.tsx', 'utf8');
const menu = readFileSync('src/components/lobby/MicroTasksMenu.tsx', 'utf8');
const section = readFileSync('src/components/lobby/MicroTasksSection.tsx', 'utf8');
const panel = readFileSync('src/components/lobby/MicroTasksPlayerPanel.tsx', 'utf8');
const problem = readFileSync('src/components/lobby/MicroTaskProblem.tsx', 'utf8');
const app = readFileSync('src/App.tsx', 'utf8');
const purge = readFileSync('src/utils/clearUserCaches.ts', 'utf8');
const css = readFileSync('src/components/lobby/ClubPromotions.css', 'utf8');

describe('LAW: Kings Club Micro Tasks player surface', () => {
  it('calls the World Hub extras and never invents a catalog or a payout', () => {
    expect(player).toContain("'/api/offerwall/leaderboard'");
    expect(player).toContain("'/api/offerwall/leaderboard-privacy'");
    expect(player).toContain("'/api/offerwall/spend-options'");
    expect(player).toContain("'/api/offerwall/spend'");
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

  it('preloads the screened feed and never starts a cached rejected offer', () => {
    expect(app).toContain('preloadMicroTasksFeed');
    expect(purge).toContain("MICRO_TASKS_FEED_CACHE_PREFIX = 'sp_mt_feed_'");
    expect(purge).toContain("import('../lib/microTasksFeedCache')");
    expect(purge).not.toMatch(/from ['"]\.\.\/lib\/microTasksFeedCache['"]/);
    expect(cache).toContain('rememberScreenedMicroTasksFeed');
    expect(feed).toContain('readEarnDiamondsFeed');
    expect(feed).toContain('offerListedOnFeed');
  });

  it('puts Problem With This Offer on every card and links missing credit', () => {
    expect(card).toContain('MicroTaskProblem');
    expect(menu).toContain('MicroTaskProblem');
    expect(problem).toContain('Problem With This Offer?');
    expect(problem).toContain('MISSING_CREDIT_BUTTON');
    expect(problem).toContain('clickTime');
    expect(section).toContain('MicroTasksPlayerPanel');
    expect(panel).toContain('Hide My Name On This Board');
    expect(panel).toContain('Stop These Reminders');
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
