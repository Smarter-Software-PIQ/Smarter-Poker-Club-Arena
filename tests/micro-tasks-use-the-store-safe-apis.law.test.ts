/**
 * Club Arena Micro Tasks client wiring for the World Hub store-safe feed,
 * Diamonds terms, survey-matching opt-in, and native header. Query params
 * never ask for the full feed. The Player Survey stays 1,000 Diamonds and
 * still opens /hub/player-survey.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DIAMONDS_TERMS_NEEDED,
  EARN_DIAMONDS_FEED_PATH,
  NATIVE_APP_HEADER,
  OFFERWALL_EARN_CONSENT_PATH,
  PLAYER_SURVEY_PATH,
  STORE_SAFE_BLOCKED,
  applyStoreSafeOffers,
  inProgressHiddenInStoreSafe,
  earnDiamondsFeedUrl,
  isFeaturedPlayerSurvey,
  normalizeEarnOffer,
  offerHiddenInStoreSafe,
  offerwallRequestHeaders,
  readEarnFeedBundle,
} from '../src/lib/earnDiamondsFeed';

const feed = readFileSync('src/lib/earnDiamondsFeed.ts', 'utf8');
const section = readFileSync('src/components/lobby/MicroTasksSection.tsx', 'utf8');
const consent = readFileSync('src/components/lobby/MicroTasksConsent.tsx', 'utf8');
const settings = readFileSync('src/pages/SettingsPage.tsx', 'utf8');

const survey = normalizeEarnOffer({
  id: 'smarter:survey',
  provider: 'smarter',
  title: 'Smarter.Poker Player Survey',
  category: 'surveys',
  payoutDiamonds: 1000,
  clickUrl: '/hub/player-survey',
  featured: true,
})!;
const game = normalizeEarnOffer({
  id: 'ogads:game',
  provider: 'ogads',
  title: 'Harbor Merge',
  category: 'games',
  payoutDiamonds: 240,
  clickUrl: 'https://x.example/game',
})!;
const install = normalizeEarnOffer({
  id: 'ogads:install',
  provider: 'ogads',
  title: 'Install Weather Now',
  category: 'app-installs',
  payoutDiamonds: 40,
  clickUrl: 'https://x.example/install',
})!;
const quiz = normalizeEarnOffer({
  id: 'ogads:quiz',
  provider: 'ogads',
  title: 'Quick Quiz',
  category: 'quizzes',
  payoutDiamonds: 30,
  clickUrl: 'https://x.example/quiz',
})!;

describe('LAW: Micro Tasks use the store-safe APIs', () => {
  it('never asks for the full feed with a query and names the native app on offerwall calls', () => {
    expect(earnDiamondsFeedUrl()).toBe('/api/offerwall/feed');
    expect(EARN_DIAMONDS_FEED_PATH).toBe('/api/offerwall/feed');
    expect(EARN_DIAMONDS_FEED_PATH).not.toContain('?');
    expect(feed).toContain("NATIVE_APP_HEADER = 'X-Smarter-Native-App'");
    expect(feed).toContain('earnDiamondsFeedUrl()');
    expect(feed).not.toMatch(/offerwall\/feed\?/);
    expect(feed).not.toMatch(/storeSafe=|fullFeed=|native=1/);
    expect(NATIVE_APP_HEADER).toBe('X-Smarter-Native-App');
    expect(offerwallRequestHeaders('tok')).toEqual({ Authorization: 'Bearer tok' });
  });

  it('hides game-install, CPI and app-install offers in store-safe mode and keeps surveys', () => {
    expect(offerHiddenInStoreSafe(game)).toBe(true);
    expect(offerHiddenInStoreSafe(install)).toBe(true);
    expect(offerHiddenInStoreSafe(quiz)).toBe(false);
    expect(offerHiddenInStoreSafe(survey)).toBe(false);
    expect(isFeaturedPlayerSurvey(survey)).toBe(true);
    expect(survey.payoutDiamonds).toBe(1000);
    expect(
      applyStoreSafeOffers([survey, game, install, quiz], true).map((offer) => offer.id)
    ).toEqual(['smarter:survey', 'ogads:quiz']);
    const bundled = readEarnFeedBundle(
      { storeSafe: true, featured: survey, offers: [game, install, quiz] },
      { storeSafe: true }
    );
    expect(bundled.offers.map((offer) => offer.id)).toEqual(['smarter:survey', 'ogads:quiz']);
    expect(bundled.storeSafe).toBe(true);
    expect(
      inProgressHiddenInStoreSafe(
        { category: 'games', title: 'Harbor Merge', provider: 'ogads' },
        true
      )
    ).toBe(true);
    expect(
      inProgressHiddenInStoreSafe(
        { category: 'surveys', title: 'Smarter.Poker Player Survey', provider: 'smarter' },
        true
      )
    ).toBe(false);
    const startedGame = readEarnFeedBundle(
      {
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
      },
      { storeSafe: true }
    );
    expect(startedGame.inProgressOffers.map((item) => item.id)).toEqual([]);
  });

  it('calls earn-consent, blocks a partner start until terms are accepted, and handles store_safe_blocked', () => {
    expect(OFFERWALL_EARN_CONSENT_PATH).toBe('/api/offerwall/earn-consent');
    expect(feed).toContain("'/api/offerwall/earn-consent'");
    expect(feed).toContain("typeof auth.getSession !== 'function'");
    expect(consent).toContain('.catch(() => {');
    expect(feed).toContain('diamondsTerms: true');
    expect(feed).toContain('surveyMatchOptIn');
    expect(feed).toContain("payload.code === 'store_safe_blocked'");
    expect(feed).toContain("body.code === 'store_safe_blocked'");
    expect(DIAMONDS_TERMS_NEEDED).toMatch(/Diamonds Terms/);
    expect(STORE_SAFE_BLOCKED).toMatch(/Not Available In The App/);
    expect(feed).not.toMatch(/profileAttributes|dateOfBirth|player_profile/);
  });

  it('shows Diamonds terms, a separate matching opt-in defaulting off, and keeps the Player Survey path', () => {
    expect(section).toContain('<MicroTasksConsent');
    expect(consent).toContain('Match Partner Surveys To My Profile');
    expect(consent).toContain('Accept Diamonds Terms');
    expect(consent).toContain('Diamonds Have No Cash Value');
    expect(consent).toContain('Hold');
    expect(consent).toContain('Claw Back');
    expect(consent).toContain('Fraud');
    expect(consent).toContain('DIAMONDS_TERMS_PATH');
    expect(consent).toContain('TERMS_PATH');
    expect(consent).toContain('PRIVACY_PATH');
    expect(consent).toContain('HUB_SETTINGS_PATH');
    expect(feed).toContain("DIAMONDS_TERMS_PATH = '/diamonds-terms'");
    expect(feed).toContain("TERMS_PATH = '/terms'");
    expect(feed).toContain("PRIVACY_PATH = '/privacy'");
    expect(feed).toContain("HUB_SETTINGS_PATH = '/hub/settings'");
    expect(consent).not.toMatch(/checked=\{true\}|defaultChecked/);
    expect(consent).toContain('disabled={busy || !accepted}');
    expect(PLAYER_SURVEY_PATH).toBe('/hub/player-survey');
    expect(feed).toContain("PLAYER_SURVEY_PATH = '/hub/player-survey'");
    expect(settings).toContain('Export Data');
    expect(settings).toContain('Close Account');
    expect(settings).toContain('/api/auth/delete-account');
  });

  it('wears no yellow, purple, pink, gold, amber or violet text', () => {
    const css = readFileSync('src/components/lobby/MicroTasksConsent.css', 'utf8');
    expect(css).not.toMatch(
      /#(?:f59e0b|fbbf24|fde68a|fcd34d|ffd700|a855f7|c084fc|ec4899|f472b6|d946ef)|(?:yellow|purple|pink|gold|amber|violet)/i
    );
    expect(consent).not.toMatch(/—/);
    expect(section).not.toMatch(/—/);
  });
});
