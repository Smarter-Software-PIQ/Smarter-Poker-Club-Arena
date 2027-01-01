/**
 * PERMANENT ANTI-REGRESSION LAW: Kings Club Micro Tasks Menu
 *
 * Enforces owner order (2026-12-23):
 * "Micro tasks needs to open up to a sortable menu with any and all micro tasks,
 *  surveys and everything else inside of it, you currently only have 70 micro
 *  tasks listed when there are a thousand plus. these need to have categories,
 *  earn high to low, time needed high low and anything else that is needed.
 *  currently it just randomly displays them."
 *
 * and his later order (2026-12-25), which replaced the sort, category and filter
 * controls with one row of keys and lets a card's title and steps wrap in full:
 * "YOU NEED TO CLEAN UP THE FILTER BAR FOR THE MICRO TASKS AND MAKE IT AS EASY AND
 *  SIMPLE TO USE AS POSSIBLE. YOU NEED TO ADD MORE DESCRIPTIONS TO ALL THE IMAGES SO
 *  USERS ACTUALLY UNDERSTAND WHAT THEY NEED TO DO FOR EACH MICRO TASK WITHOUT
 *  CLICKING AND OPENING IT UP."
 */

import { createElement } from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MicroTasksMenu from '../../src/components/lobby/MicroTasksMenu';
import { InTabLobbyContext, type InTabLobbyNav } from '../../src/context/InTabLobbyContext';
import {
  MICRO_TASK_PAGE_SIZE,
  normalizeEarnOffer,
  readEarnFeedBundle,
  type EarnFeedState,
  type EarnOffer,
} from '../../src/lib/earnDiamondsFeed';

const ROOT = join(__dirname, '..', '..');

const rtState = vi.hoisted(() => ({
  sessionToken: 'tok-live',
  busEmit: vi.fn(),
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({
        data: { session: { access_token: rtState.sessionToken, user: { id: 'player-42' } } },
        error: null,
      })),
    },
  },
}));

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: { emit: rtState.busEmit },
}));

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: vi.fn(),
}));

function buildOffer(raw: Record<string, unknown>): EarnOffer {
  const parsed = normalizeEarnOffer(raw);
  if (!parsed) throw new Error('Invalid fixture offer');
  return parsed;
}

beforeEach(() => {
  const settings = (
    window as Window & { happyDOM?: { settings: { disableIframePageLoading: boolean } } }
  ).happyDOM?.settings;
  if (settings) settings.disableIframePageLoading = true;
  rtState.busEmit.mockReset();
  document.body?.removeAttribute('data-ca-live-tables');
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.clear();
  }
});

afterEach(() => {
  document.body?.removeAttribute('data-ca-live-tables');
  cleanup();
  vi.unstubAllGlobals();
});

const pressKey = (name: string) =>
  fireEvent.click(
    within(screen.getByRole('group', { name: 'Choose Tasks' })).getByRole('button', { name })
  );
const shownTitles = () =>
  Array.from(document.querySelectorAll('.micro-task-card__title')).map((el) => el.textContent);

describe('LAW: Kings Club Micro Tasks never regresses to an unsorted dump, raw iframe, or external bounce', () => {
  it('ClubPromotions mounts MicroTasksMenu, adds zero raw <iframe> tags outside HubFrame, and never bounces partner clicks straight out via microTaskStartPath', () => {
    const clubPromosSrc = readFileSync(
      join(ROOT, 'src/components/lobby/ClubPromotions.tsx'),
      'utf8'
    );
    const feedSrc = readFileSync(join(ROOT, 'src/lib/earnDiamondsFeed.ts'), 'utf8');
    const cardSrc = readFileSync(join(ROOT, 'src/components/lobby/MicroTaskCard.tsx'), 'utf8');
    const menuSrc = readFileSync(join(ROOT, 'src/components/lobby/MicroTasksMenu.tsx'), 'utf8');

    // Through the one Micro Tasks section, which a player with no club gets too (2026-12-25).
    expect(clubPromosSrc).toContain('<MicroTasksSection');
    expect(
      readFileSync(join(ROOT, 'src/components/lobby/MicroTasksSection.tsx'), 'utf8')
    ).toContain('<MicroTasksMenu');
    expect(clubPromosSrc).not.toMatch(/feedOffers\.map\(/);

    // microTaskStartPath must NEVER bounce external https:// partner clicks straight out to EARN_DIAMONDS_PAGE_PATH
    const startPathFn = feedSrc.match(/export function microTaskStartPath[\s\S]*?\n\}/)?.[0] ?? '';
    expect(startPathFn).toBeTruthy();
    expect(startPathFn).not.toContain('EARN_DIAMONDS_PAGE_PATH');
    expect(startPathFn).not.toContain('/hub/smarter-rewards');

    // No random shuffling or Math.random in feed or menu render surface
    expect(feedSrc).not.toContain('Math.random');
    expect(menuSrc).not.toContain('Math.random');

    // Responsive @600.webp srcSet present on MicroTaskCard
    expect(cardSrc).toContain('microTaskImageSrcSet');
    expect(cardSrc).toContain('srcSet={srcSet}');

    // Zero <iframe> tags in MicroTasksMenu (HubFrame is the single sanctioned iframe in src/)
    expect(menuSrc).not.toMatch(/<iframe\b/i);
    expect(menuSrc).toContain('<TaskFrame');
    // The only external link must be a player-selected, validated store listing.
    const storeLink =
      /<a\s+className="micro-task-modal__cta"\s+href=\{modal\.outcome\.storeUrl\}\s+target="_blank"\s+rel="noopener noreferrer"\s*>/;
    expect(menuSrc).toMatch(storeLink);
    // The other link: a task World Hub says opens in its own tab, at its listed address.
    const tabLink =
      /<a\s+className="micro-task-modal__cta"\s+href=\{modal\.outcome\.tabUrl\}\s+target="_blank"\s+rel="noopener noreferrer"\s*>/;
    expect(menuSrc).toMatch(tabLink);
    expect(menuSrc.replace(storeLink, '').replace(tabLink, '')).not.toMatch(
      /<a\s|window\.open|location\.assign|target="_blank"|OPEN_HUB_TAB|sendTaskToPhone/
    );
    // Neither payment table is published to Realtime, so listening to one is a promise nobody keeps.
    expect(menuSrc).not.toContain('postgres_changes');

    // The whole title, under the picture (Dan, 2026-12-25). It used to be one line cut
    // with dots over the art, which hid the end of what a player had to do.
    const promoCss = readFileSync(join(ROOT, 'src/components/lobby/ClubPromotions.css'), 'utf8');
    const guideCss = readFileSync(join(ROOT, 'src/components/lobby/MicroTasksGuide.css'), 'utf8');
    for (const [, body] of (promoCss + guideCss).matchAll(
      /[^{}]*\.micro-(?:task-card__title|steps)[^{}]*\{([^}]*)\}/g
    ))
      expect(body).not.toMatch(/nowrap|ellipsis|line-clamp|overflow:\s*hidden/);
    expect(cardSrc).not.toContain('micro-task-card__hero-overlay');
    expect(cardSrc).toContain('micro-task-card micro-task-card-v3');
    expect(cardSrc).toContain('role="img"');
    expect(cardSrc).toContain('micro-task-card__rating');

    // Inline <svg> stars only — zero emoji or pictographic star characters (★ / ⭐)
    expect(cardSrc).not.toMatch(/[★☆⭐🌟]/u);
    expect(menuSrc).not.toMatch(/[★☆⭐🌟]/u);
    expect(cardSrc).toContain('<svg');
    expect(menuSrc).toContain('<svg');
    expect(cardSrc).not.toContain('Math.random');
    expect(cardSrc).not.toMatch(/<iframe\b/i);
  });

  it('has one row of keys and none of the controls it replaced', () => {
    const menuSrc = readFileSync(join(ROOT, 'src/components/lobby/MicroTasksMenu.tsx'), 'utf8');
    expect(menuSrc).toContain('Sort By');
    expect(menuSrc).toContain('Recommended');
    expect(menuSrc).toContain('Highest Pay');
    expect(menuSrc).toContain('Shortest Time');
    expect(menuSrc).toContain('Easiest First');
    expect(menuSrc).toContain('A To Z');
    expect(menuSrc).toContain('MICRO_TASK_KEY_LABELS');
    expect(menuSrc).not.toMatch(/role="radio"|quickFilter|sortBy|viewMode/);
  });

  it('shows partner time as partner time, measured time as measured, and a server success label', () => {
    const partner = buildOffer({
      id: 'offery:partner-time',
      provider: 'offery',
      title: 'Partner Clock Survey',
      category: 'surveys',
      payoutDiamonds: 80,
      estimatedMinutes: 12,
      timeSource: 'partner',
      timeLabel: 'Partner: 12 Min',
      successSource: 'partner',
      successLabel: 'Partner: 80%',
    });
    const measured = buildOffer({
      id: 'offery:measured-time',
      provider: 'offery',
      title: 'Measured Clock Survey',
      category: 'surveys',
      payoutDiamonds: 90,
      estimatedMinutes: 8,
      timeSource: 'measured',
      timeLabel: '8 Min',
      successSource: 'measured',
      successLabel: 'Measured: 42%',
    });
    const silent = buildOffer({
      id: 'offery:silent-time',
      provider: 'offery',
      title: 'Silent Clock Survey',
      category: 'surveys',
      payoutDiamonds: 70,
      estimatedMinutes: null,
      timeSource: 'unknown',
      timeLabel: '',
    });
    render(
      createElement(
        MemoryRouter,
        null,
        createElement(MicroTasksMenu, {
          userId: 'player-42',
          feed: {
            status: 'ready',
            offers: [partner, measured, silent],
            inProgressOffers: [],
            completedOffers: [],
            error: '',
          },
          onRefresh: vi.fn(),
        })
      )
    );
    const partnerCard = screen
      .getByText('Partner Clock Survey', { selector: '.micro-task-card__title' })
      .closest('.micro-task-card') as HTMLElement;
    const measuredCard = screen
      .getByText('Measured Clock Survey', { selector: '.micro-task-card__title' })
      .closest('.micro-task-card') as HTMLElement;
    const silentCard = screen
      .getByText('Silent Clock Survey', { selector: '.micro-task-card__title' })
      .closest('.micro-task-card') as HTMLElement;
    expect(partnerCard.textContent).toContain('Partner: 12 Min');
    expect(partnerCard.textContent).toContain('Partner: 80%');
    expect(measuredCard.textContent).toContain('8 Min');
    expect(measuredCard.textContent).toContain('Measured: 42%');
    expect(measuredCard.textContent).not.toMatch(/Partner:/);
    expect(silentCard.textContent).not.toMatch(/\d+\s*Min/);
    expect(silentCard.textContent).not.toMatch(/%/);
  });

  it('windows 120+ micro tasks at 48 per page, searches them all, opens the in-place Kings Club Offer Detail Modal', async () => {
    const survey = buildOffer({
      id: 'smarter:survey',
      provider: 'smarterpoker',
      title: 'Smarter.Poker Player Survey',
      image: 'https://smarter.poker/images/micro-tasks/survey-hero.webp',
      category: 'surveys',
      payoutDiamonds: 1000,
      estimatedMinutes: 8,
      clickUrl: '/hub/player-survey',
      featured: true,
    });

    const bulkOffers: EarnOffer[] = [survey];
    for (let i = 1; i <= 120; i += 1) {
      bulkOffers.push(
        buildOffer({
          id: `offerwallgg:task-${i}`,
          provider: i % 2 === 0 ? 'offerwallgg' : 'admantum',
          title: i === 1 ? 'Galactic Empire Quest' : `Partner Task ${i}`,
          image: 'https://smarter.poker/images/micro-tasks/games-01.webp',
          category: i % 3 === 0 ? 'surveys' : 'games',
          payoutDiamonds: 100 + i * 10,
          estimatedMinutes: (i % 25) + 2,
          recommended: i === 1,
          milestones:
            i === 1
              ? [
                  { id: 's1', title: 'Complete Tutorial', payoutDiamonds: 50 },
                  { id: 's2', title: 'Reach Citadel Level 5', payoutDiamonds: 60 },
                ]
              : [],
          clickUrl: `https://offerwall.gg/click/task-${i}`,
        })
      );
    }

    const feed: EarnFeedState = {
      status: 'ready',
      offers: bulkOffers,
      inProgressOffers: [
        {
          id: 'offery:old-task',
          offerId: 'old-task',
          provider: 'offery',
          title: '24h Started Survey',
          payoutDiamonds: 250,
          estimatedMinutes: 8,
          category: 'surveys',
          categoryLabel: 'Surveys',
          startedAt: new Date(Date.now() - 30 * 3600 * 1000).toISOString(),
          canClaimMissing: true,
          claimSubmitted: false,
          image: 'https://smarter.poker/images/micro-tasks/surveys-01.webp',
          clickUrl: 'https://offery.io/click/old-task',
          startUrl: 'https://offery.io/click/old-task',
          milestones: [],
        },
      ],
      completedOffers: [
        {
          id: 'admantum:paid-1',
          provider: 'admantum',
          title: 'Completed Quiz',
          payoutDiamonds: 140,
          completedAt: '2026-12-23T10:00:00Z',
          status: 'credited',
          category: 'quizzes',
          categoryLabel: 'Quizzes',
          image: 'https://smarter.poker/images/micro-tasks/quiz-01.webp',
        },
      ],
      error: '',
    };

    const fetchMock = vi.fn(async (input: RequestInfo) => {
      const url = String(input);
      if (url.startsWith('/api/offerwall/feed')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ offers: bulkOffers }),
        };
      }
      if (url.startsWith('/api/offerwall/launch')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            mode: 'frame',
            frameUrl: 'https://offerwall.gg/click/task-1',
            frameBlocked: false,
          }),
        };
      }
      if (url.startsWith('/api/offerwall/earn-consent')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            diamondsTermsAccepted: true,
            surveyMatchOptIn: false,
            privacyAccepted: true,
            storeSafe: false,
          }),
        };
      }
      if (url.startsWith('/api/offerwall/missing-claim')) {
        return {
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
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    });
    vi.stubGlobal('fetch', fetchMock);

    const onAssignOut = vi.fn();
    const onRefresh = vi.fn();

    const { unmount } = render(
      createElement(
        MemoryRouter,
        null,
        createElement(MicroTasksMenu, {
          userId: 'player-42',
          feed,
          onRefresh,
          onAssignOut,
        })
      )
    );

    // Windowed at 48 cards initially. The Player Survey featured slot stays
    // above the list while that survey is still open.
    const listCards = document.querySelectorAll('.micro-tasks-list--cards .micro-task-card');
    expect(listCards.length).toBe(MICRO_TASK_PAGE_SIZE);
    expect(shownTitles()[0]).toBe('Smarter.Poker Player Survey');
    expect(shownTitles().slice(1, 3)).toEqual(['Partner Task 120', 'Partner Task 119']);

    // Responsive @600.webp srcSet rendered on banner
    const firstBanner = listCards[0]?.querySelector('img.micro-task-card__banner');
    expect(firstBanner?.getAttribute('srcset')).toContain('@600.webp 600w');

    // Show More extends window by another 48 cards
    fireEvent.click(screen.getByRole('button', { name: /Show More/ }));
    expect(document.querySelectorAll('.micro-tasks-list--cards .micro-task-card').length).toBe(
      MICRO_TASK_PAGE_SIZE * 2
    );

    pressKey('Surveys');
    expect(shownTitles()).toContain('Smarter.Poker Player Survey');
    expect(shownTitles()).not.toContain('Galactic Empire Quest');

    // Search query looks through every task, whichever key is lit
    fireEvent.change(screen.getByLabelText('Search Micro Tasks'), {
      target: { value: 'Galactic Empire' },
    });
    const searchedCards = document.querySelectorAll('.micro-task-card');
    expect(searchedCards.length).toBe(1);
    expect(searchedCards[0]?.textContent).toContain('Galactic Empire Quest');

    // Clicking partner offer opens in-place Kings Club Offer Detail & Milestone Modal (ZERO immediate bounce!)
    fireEvent.click(searchedCards[0] as HTMLElement);
    const dialog = await screen.findByRole('dialog', { name: 'Galactic Empire Quest' });
    expect(within(dialog).getByText(/Milestone Checklist \(2\)/)).toBeTruthy();
    // A game cannot screen anyone out, so it promises nothing about it.
    expect(within(dialog).queryByText(/Screened Out/)).toBeNull();
    expect(within(dialog).getByText('No Player Ratings Yet')).toBeTruthy();
    expect(onAssignOut).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close Task Drawer' }));

    // Switch to In Progress tab and trigger the missing-credit claim on a 24h+ item
    fireEvent.click(screen.getByRole('tab', { name: /In Progress/ }));
    const reportBtn = await screen.findByRole('button', {
      name: "I Finished It But Didn't Get Paid",
    });
    fireEvent.click(reportBtn);
    expect(await screen.findByText(/Your Ticket Is T-100/)).toBeTruthy();
    expect(screen.getByText(/Waiting On Review/)).toBeTruthy();

    // Switch to Completed tab
    fireEvent.click(screen.getByRole('tab', { name: /Completed/ }));
    expect(screen.getByText('Completed Quiz')).toBeTruthy();
    expect(screen.getByText('+140 Diamonds')).toBeTruthy();

    unmount();
  });

  it('keeps the survey and web tasks in the drawer and offers only an explicit store link after a successful start', async () => {
    const survey = buildOffer({
      id: 'smarter:survey',
      provider: 'smarterpoker',
      title: 'Smarter.Poker Player Survey',
      image: 'https://smarter.poker/images/micro-tasks/survey-hero.webp',
      category: 'surveys',
      payoutDiamonds: 1000,
      estimatedMinutes: 8,
      clickUrl: '/hub/player-survey',
      featured: true,
    });
    const storeTask = buildOffer({
      id: 'admantum:store-1',
      provider: 'admantum',
      title: 'Install Poker Companion',
      image: 'https://smarter.poker/images/micro-tasks/app-01.webp',
      category: 'app-installs',
      payoutDiamonds: 450,
      estimatedMinutes: 3,
      clickUrl: 'https://admantum.com/click/store-1',
    });
    const webTask = buildOffer({
      id: 'offery:web-survey',
      provider: 'offery',
      title: 'Opinion Web Survey',
      image: 'https://smarter.poker/images/micro-tasks/surveys-02.webp',
      category: 'surveys',
      payoutDiamonds: 300,
      estimatedMinutes: 6,
      clickUrl: 'https://offery.io/click/web-survey',
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo) => {
        const url = String(input);
        if (url.startsWith('/api/offerwall/feed')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ offers: [survey, storeTask, webTask] }),
          };
        }
        if (url.startsWith('/api/offerwall/launch') && url.includes('store-1')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              mode: 'store',
              storeUrl: 'https://apps.apple.com/us/app/id999999',
            }),
          };
        }
        if (url.startsWith('/api/offerwall/launch') && url.includes('web-survey')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              mode: 'frame',
              frameUrl: 'https://offery.io/click/web-survey',
              frameBlocked: false,
            }),
          };
        }
        if (url.startsWith('/api/offerwall/earn-consent')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              diamondsTermsAccepted: true,
              surveyMatchOptIn: false,
              privacyAccepted: true,
              storeSafe: false,
            }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      })
    );

    const onAssignOut = vi.fn();
    const openHub = vi.fn(() => false);
    const inTabNav: InTabLobbyNav = {
      openTournament: vi.fn(),
      openHub,
      goBack: vi.fn(),
    };

    render(
      createElement(
        MemoryRouter,
        null,
        createElement(
          InTabLobbyContext.Provider,
          { value: inTabNav },
          createElement(MicroTasksMenu, {
            userId: 'player-42',
            feed: {
              status: 'ready',
              offers: [survey, storeTask, webTask],
              inProgressOffers: [],
              completedOffers: [],
              error: '',
            },
            onRefresh: vi.fn(),
            onAssignOut,
          })
        )
      )
    );

    const cards = document.querySelectorAll('.micro-task-card');

    fireEvent.click(cards[0] as HTMLElement);
    const own = await screen.findByRole('dialog');
    fireEvent.click(within(own).getByRole('button', { name: 'Launch Task' }));
    await waitFor(() =>
      expect(own.querySelector('iframe')?.getAttribute('src')).toBe('/hub/player-survey')
    );
    expect(openHub).not.toHaveBeenCalled();
    fireEvent.click(within(own).getByRole('button', { name: 'Close Task Drawer' }));
    fireEvent.click(cards[1] as HTMLElement);
    const storeDialog = await screen.findByRole('dialog', { name: 'Install Poker Companion' });
    fireEvent.click(within(storeDialog).getByRole('button', { name: 'Launch Task' }));
    const link = await within(storeDialog).findByRole('link', { name: 'Open Apple App Store' });
    expect(link.getAttribute('href')).toBe('https://apps.apple.com/us/app/id999999');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(storeDialog.querySelector('iframe')).toBeNull();
    expect(onAssignOut).not.toHaveBeenCalled();
    fireEvent.click(within(storeDialog).getByRole('button', { name: 'Close Task Drawer' }));
    fireEvent.click(cards[2] as HTMLElement);
    const webDialog = await screen.findByRole('dialog', { name: 'Opinion Web Survey' });
    fireEvent.click(within(webDialog).getByRole('button', { name: 'Launch Task' }));
    await waitFor(() =>
      expect(webDialog.querySelector('iframe')?.getAttribute('sandbox')).toBe(
        'allow-forms allow-scripts'
      )
    );
    expect(webDialog.querySelector('iframe')?.getAttribute('src')).toBe(webTask.clickUrl);
    expect(onAssignOut).not.toHaveBeenCalled();
  });

  it('v4: enforces adjacent art dedupe, per-user Save bookmarks and the Saved key, Fast Credit in the open task + modal parity, In Progress ETA/countdown, post-credit toast, Daily Streak & Referral Progress', async () => {
    // Seed a previous completed snapshot so the feed refresh triggers the post-credit toast
    window.localStorage.setItem(
      'sp_micro_tasks_completed_snapshot_player-42',
      JSON.stringify(['admantum:old-done'])
    );

    const sharedArt = 'https://smarter.poker/images/micro-tasks/games-01.webp';
    const fastOffer = buildOffer({
      id: 'offery:fast-quest',
      provider: 'offery',
      title: 'Lightning Poker Quiz',
      description: 'Answer quick hand history questions for fast diamonds.',
      image: sharedArt,
      category: 'games',
      payoutDiamonds: 1500,
      estimatedMinutes: 3,
      typicalCreditMinutes: 10,
      rating: 4.9,
      playerRatingsCount: 6,
      paidMilestones: ['m1'],
      milestones: [
        { id: 'm1', title: 'Complete Round 1', payoutDiamonds: 500 },
        { id: 'm2', title: 'Complete Final Round', payoutDiamonds: 1000 },
      ],
      clickUrl: 'https://offery.io/click/fast-quest',
    });
    const secondSameArt = buildOffer({
      id: 'admantum:slow-quest',
      provider: 'admantum',
      title: 'Long Grind Strategy',
      image: 'https://smarter.poker/images/micro-tasks/treasure-chest-open-glow.webp',
      category: 'games',
      payoutDiamonds: 400,
      estimatedMinutes: 20,
      typicalCreditMinutes: 45,
      rating: 3.9,
      playerRatingsCount: 6,
      clickUrl: 'https://admantum.com/click/slow-quest',
    });

    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, rating: 4.9, playerRatingsCount: 12 }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    render(
      createElement(
        MemoryRouter,
        null,
        createElement(MicroTasksMenu, {
          userId: 'player-42',
          feed: {
            status: 'ready',
            offers: [fastOffer, secondSameArt],
            inProgressOffers: [
              {
                id: 'offery:active-1',
                offerId: 'active-1',
                provider: 'offery',
                title: 'Recent Started Offer',
                payoutDiamonds: 350,
                estimatedMinutes: 6,
                typicalCreditMinutes: 15,
                category: 'surveys',
                categoryLabel: 'Surveys',
                startedAt: new Date(Date.now() - 4 * 3600 * 1000).toISOString(),
                canClaimMissing: false,
                claimSubmitted: false,
                image: 'https://smarter.poker/images/micro-tasks/surveys-01.webp',
                clickUrl: 'https://offery.io/click/active-1',
                startUrl: 'https://offery.io/click/active-1',
                milestones: [],
              },
            ],
            completedOffers: [
              {
                id: 'offery:newly-paid',
                provider: 'offery',
                title: 'Just Credited Survey',
                payoutDiamonds: 600,
                completedAt: '2026-12-23T18:00:00Z',
                status: 'credited',
                category: 'surveys',
                categoryLabel: 'Surveys',
                image: 'https://smarter.poker/images/micro-tasks/surveys-02.webp',
              },
              {
                id: 'admantum:old-done',
                provider: 'admantum',
                title: 'Older Completed Task',
                payoutDiamonds: 100,
                completedAt: '2026-12-22T10:00:00Z',
                status: 'credited',
                category: 'quizzes',
                categoryLabel: 'Quizzes',
                image: 'https://smarter.poker/images/micro-tasks/quiz-01.webp',
              },
            ],
            streak: { currentDays: 5, bestDays: 12, activeToday: true },
            referralProgress: {
              completedCount: 4,
              pendingCount: 1,
              chipsEarned: 40,
              totalReferrals: 5,
            },
            error: '',
          },
          onRefresh: vi.fn(),
        })
      )
    );

    // 1. Daily Streak pill in header
    expect(screen.queryByText(/Daily Streak: 5 Days/)).toBeNull();

    // 2. Post-credit "Rate & Next Best Task" toast fires for newly completed offer
    const postToast = screen.getByRole('status', { name: 'Rate And Next Best Task' });
    expect(within(postToast).getByText(/Just Credited Survey/)).toBeTruthy();
    expect(within(postToast).getByRole('button', { name: 'Thumbs Up' })).toBeTruthy();
    expect(within(postToast).getByRole('button', { name: 'Thumbs Down' })).toBeTruthy();
    fireEvent.click(within(postToast).getByRole('button', { name: 'Thumbs Up' }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/offerwall/rate',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            provider: 'offery',
            offerId: 'offery:newly-paid',
            thumb: 'up',
          }),
        })
      )
    );
    fireEvent.click(within(postToast).getByRole('button', { name: 'Rate Completed Task 5 Stars' }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/offerwall/rate',
        expect.objectContaining({ method: 'POST' })
      )
    );
    fireEvent.click(within(postToast).getByRole('button', { name: 'Dismiss Post-Credit Toast' }));

    // 3. Nothing is saved, so there is no Saved key
    expect(screen.queryByRole('button', { name: 'Saved' })).toBeNull();

    // 4. Adjacent-card hero art de-duplication: two cards with same raw art get distinct rendered srcs
    const banners = Array.from(document.querySelectorAll('img.micro-task-card__banner'));
    expect(banners.length).toBe(2);
    expect(banners[0].getAttribute('src')).not.toBe(banners[1].getAttribute('src'));

    // 5. role="img" on rating badge
    const ratingBadges = document.querySelectorAll('.micro-task-card__rating');
    expect(ratingBadges[0]?.getAttribute('role')).toBe('img');

    // 6. Save/Bookmark toggle persists to sp_micro_tasks_saved_<userId> & brings the Saved key
    const saveBtn = screen.getByRole('button', { name: 'Save Lightning Poker Quiz' });
    expect(saveBtn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(saveBtn);
    expect(
      JSON.parse(window.localStorage.getItem('sp_micro_tasks_saved_player-42') || '[]')
    ).toEqual(['offery:fast-quest']);
    pressKey('Saved');
    expect(document.querySelectorAll('.micro-task-card').length).toBe(1);

    // 7. Offer Detail Modal full parity: hero preview, Fast Credit, VPN/ad-blocker heads-up, Paid milestone checkmark
    fireEvent.click(document.querySelectorAll('.micro-task-card')[0] as HTMLElement);
    const modal = await screen.findByRole('dialog', { name: 'Lightning Poker Quiz' });
    expect(modal.querySelector('img.micro-task-modal__banner')).toBeTruthy();
    expect(within(modal).getByText('Fast Credit')).toBeTruthy();
    expect(
      modal.querySelector('.micro-task-card__badges .micro-task-card__badge--fast-credit')
    ).toBeTruthy();
    expect(within(modal).getByText(/Disable VPNs And Ad-Blockers/i)).toBeTruthy();
    expect(within(modal).getByText('Paid')).toBeTruthy();
    fireEvent.click(within(modal).getByRole('button', { name: 'Close Task Drawer' }));

    // 8. In Progress tab shows partner ETA and exact Xh Ym countdown until Missing Diamonds unlocks
    fireEvent.click(screen.getByRole('tab', { name: /In Progress/ }));
    expect(screen.getByText(/Typical Credit: ~15 Min/)).toBeTruthy();
    expect(screen.getByText(/Missing Diamonds\? Unlocks In \d+h \d+m/)).toBeTruthy();

    // 9. Completed tab shows Referral Progress card at the top
    fireEvent.click(screen.getByRole('tab', { name: /Completed/ }));
    const refCard = screen.getByRole('region', { name: 'Referral Progress' });
    expect(within(refCard).getByText('Verified Friends')).toBeTruthy();
    expect(within(refCard).getByText('Pending Friends')).toBeTruthy();
    expect(within(refCard).getByText('Kings Club Chips Earned')).toBeTruthy();
    expect(within(refCard).getByText('40')).toBeTruthy();
  });

  it('v5: real Payout Boosted / Ending Soon / Previously Installed badges, eligibility checklist, focus trap, Escape close and focus restore', async () => {
    const boosted = buildOffer({
      id: 'b:1',
      provider: 'offery',
      title: 'Boosted Game',
      category: 'games',
      payoutDiamonds: 300,
      estimatedMinutes: 6,
      payoutBoosted: true,
      endingSoon: true,
      previouslyInstalled: true,
      eligibilityPills: ['New Users Only', 'First-Time Install'],
    });
    const plain = buildOffer({
      id: 'b:2',
      provider: 'offery',
      title: 'Plain Game',
      category: 'games',
      payoutDiamonds: 900,
      estimatedMinutes: 6,
    });
    render(
      createElement(
        MemoryRouter,
        null,
        createElement(MicroTasksMenu, {
          userId: 'player-42',
          feed: {
            status: 'ready',
            offers: [boosted, plain],
            inProgressOffers: [],
            completedOffers: [],
            error: '',
          },
          onRefresh: vi.fn(),
        })
      )
    );
    expect(screen.getByText('Payout Boosted')).toBeTruthy();
    expect(screen.getByText('Ending Soon')).toBeTruthy();
    expect(screen.getByText('Previously Installed')).toBeTruthy();
    expect(shownTitles()).toEqual(['Plain Game', 'Boosted Game']);

    const card = document.querySelectorAll('.micro-task-card')[1] as HTMLElement;
    card.focus();
    fireEvent.click(card);
    const modal = await screen.findByRole('dialog', { name: 'Boosted Game' });
    const checklist = within(modal).getByRole('list', { name: 'Eligibility Checklist' });
    expect(within(checklist).getByText('New Users Only')).toBeTruthy();
    expect(within(checklist).getByText('First-Time Install')).toBeTruthy();
    expect(within(modal).getByText('Payout Boosted')).toBeTruthy();
    // Focus trap: Tab from the last focusable wraps to the first, Shift+Tab from the first wraps to the last.
    const focusables = Array.from(modal.querySelectorAll<HTMLElement>('button:not([disabled])'));
    focusables[focusables.length - 1].focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(focusables[0]);
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(focusables[focusables.length - 1]);
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(card);
  });

  it('v5: In Progress milestone bar, Continue, and a credit read from the feed while a task is open', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const onRefresh = vi.fn();
    const steps = [
      { id: 'm1', title: 'Install', payoutDiamonds: 100 },
      { id: 'm2', title: 'Level 5', payoutDiamonds: 200 },
    ];
    const next = buildOffer({
      id: 'n:1',
      provider: 'offery',
      title: 'Next Best',
      category: 'games',
      payoutDiamonds: 500,
      estimatedMinutes: 4,
    });
    render(
      createElement(
        MemoryRouter,
        null,
        createElement(MicroTasksMenu, {
          userId: 'player-42',
          feed: {
            status: 'ready',
            offers: [next],
            inProgressOffers: [
              {
                id: 'offery:multi',
                offerId: 'multi',
                provider: 'offery',
                title: 'Multi Step Game',
                payoutDiamonds: 300,
                estimatedMinutes: 10,
                category: 'games',
                categoryLabel: 'Games',
                startedAt: new Date().toISOString(),
                canClaimMissing: false,
                claimSubmitted: false,
                image: '',
                clickUrl: 'https://offery.io/c',
                startUrl: 'https://offery.io/c',
                milestones: steps,
                paidMilestones: ['m1'],
              },
            ],
            completedOffers: [],
            error: '',
          },
          onRefresh,
        })
      )
    );
    fireEvent.click(screen.getByRole('tab', { name: /In Progress/ }));
    expect(screen.getByRole('progressbar', { name: '1 Of 2 Steps Paid' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('dialog', { name: 'Multi Step Game' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });

    // The player's own payments are read every minute while a task is open.
    expect(onRefresh).not.toHaveBeenCalled();
    await act(async () => void vi.advanceTimersByTime(60_000));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  const oldTask = {
    id: 'offery:old',
    provider: 'offery',
    title: 'Old Task',
    diamonds: 50,
    status: 'credited',
    stage: 'paid',
  };
  const showMenu = (payload: object) =>
    render(
      createElement(
        MemoryRouter,
        null,
        createElement(MicroTasksMenu, {
          userId: 'player-42',
          feed: { status: 'ready', ...readEarnFeedBundle(payload), error: '' },
          onRefresh: vi.fn(),
        })
      )
    ).unmount;
  const credited = () => screen.queryByText(/^Credited:/);

  it('never announces an old payment as new because a history read failed or a row moved', () => {
    showMenu({ completed: [oldTask] })();
    showMenu({ completed: [], historyKnown: false })();
    const close = showMenu({ completed: [oldTask] });
    expect(credited()).toBeNull();
    close();
    // Payments that named no task are numbered by their place, and the place moves.
    showMenu({ completed: [oldTask, { ...oldTask, id: 'offery:ledger-0' }] })();
    const moved = showMenu({ completed: [oldTask, { ...oldTask, id: 'offery:ledger-1' }] });
    expect(credited()).toBeNull();
    moved();
    const named = (transactionId: string) => ({ ...oldTask, id: 'offery:ledger-0', transactionId });
    showMenu({ completed: [named('a')] })();
    rtState.busEmit.mockClear();
    showMenu({ completed: [named('b')] });
    expect(credited()).toBeTruthy();
    expect(rtState.busEmit).toHaveBeenCalledTimes(1);
  });

  it('sends removals before saves, and undoes a save the account refuses', async () => {
    const offers = ['one', 'two'].map((id) => ({
      id: `offery:${id}`,
      provider: 'offery',
      title: `Task ${id}`,
      payoutDiamonds: 50,
      clickUrl: 'https://offery.io/c',
    }));
    localStorage.setItem(
      'sp_micro_tasks_saved_pending_player-42',
      JSON.stringify({ 'offery:two': true, 'offery:gone': false, 'offery:one': true })
    );
    const words = 'You Can Save Up To 200 Tasks. Remove One First.';
    const sent: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_path: string, init: RequestInit) => {
        const { offerId } = JSON.parse(String(init.body));
        sent.push(offerId);
        return offerId === 'offery:two'
          ? new Response(JSON.stringify({ ok: false, error: words }), { status: 409 })
          : new Response(JSON.stringify({ ok: true, saved: [] }));
      })
    );
    showMenu({ offers, saved: ['offery:gone'], savedKnown: true });
    await waitFor(() => expect(screen.getByText(words)).toBeTruthy());
    expect(sent).toEqual(['offery:gone', 'offery:two', 'offery:one']);
    await waitFor(() =>
      expect(localStorage.getItem('sp_micro_tasks_saved_pending_player-42')).toBe('{}')
    );
    expect(screen.getByRole('button', { name: 'Save Task Two' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove Task One From Saved' })).toBeTruthy();
  });

  it('never shows a saved, cached or stale rejected campaign the screened feed omitted', async () => {
    const legit = buildOffer({
      id: 'ogads:legit-game',
      provider: 'ogads',
      title: 'Harbor Merge',
      category: 'games',
      payoutDiamonds: 240,
      clickUrl: 'https://ogads.com/click/legit-game',
    });
    const stale = [
      ['offerwallgg:185385', 'eBay $500 Gift Card'],
      ['admantum:ebay-copy', 'eBay $500 Gift Card'],
      ['offerwallgg:185385-acct-b', 'eBay $500 Gift Card'],
      ['offerwallgg:999001', 'eBay $500 Gift Card'],
      ['offerwallgg:renamed-gift', 'Shop And Win A Shopping Card'],
    ] as const;
    for (const [id] of stale) {
      localStorage.setItem('sp_micro_tasks_saved_player-42', JSON.stringify([id, legit.id]));
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo) => {
        const url = String(input);
        if (url.startsWith('/api/offerwall/feed')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ offers: [legit] }),
          };
        }
        if (url.startsWith('/api/offerwall/earn-consent')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              diamondsTermsAccepted: true,
              surveyMatchOptIn: false,
              privacyAccepted: true,
              storeSafe: false,
            }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      })
    );
    render(
      createElement(
        MemoryRouter,
        null,
        createElement(MicroTasksMenu, {
          userId: 'player-42',
          feed: {
            status: 'ready',
            offers: [legit],
            inProgressOffers: [],
            completedOffers: [],
            saved: stale.map(([id]) => id),
            error: '',
          },
          onRefresh: vi.fn(),
        })
      )
    );
    expect(shownTitles()).toEqual(['Harbor Merge']);
    expect(screen.queryByText(/eBay/i)).toBeNull();
    expect(screen.queryByText(/Shopping Card/i)).toBeNull();
    pressKey('Saved');
    expect(shownTitles()).toEqual(['Harbor Merge']);
  });

  it('opens a legit App Store listing and refuses a lookalike store domain or unrestricted redirect', async () => {
    const storeTask = buildOffer({
      id: 'admantum:store-1',
      provider: 'admantum',
      title: 'Install Poker Companion',
      category: 'app-installs',
      payoutDiamonds: 450,
      clickUrl: 'https://admantum.com/click/store-1',
    });
    const playTask = buildOffer({
      id: 'admantum:store-2',
      provider: 'admantum',
      title: 'Install Puzzle Companion',
      category: 'app-installs',
      payoutDiamonds: 450,
      clickUrl: 'https://admantum.com/click/store-2',
    });
    const show = (storeUrl: string, task: EarnOffer) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo) => {
          const url = String(input);
          if (url.startsWith('/api/offerwall/feed')) {
            return { ok: true, status: 200, json: async () => ({ offers: [task] }) };
          }
          if (url.startsWith('/api/offerwall/launch')) {
            return { ok: true, status: 200, json: async () => ({ mode: 'store', storeUrl }) };
          }
          if (url.startsWith('/api/offerwall/earn-consent')) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                diamondsTermsAccepted: true,
                surveyMatchOptIn: false,
                privacyAccepted: true,
                storeSafe: false,
              }),
            };
          }
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        })
      );
      return render(
        createElement(
          MemoryRouter,
          null,
          createElement(MicroTasksMenu, {
            userId: 'player-42',
            feed: {
              status: 'ready',
              offers: [task],
              inProgressOffers: [],
              completedOffers: [],
              error: '',
            },
            onRefresh: vi.fn(),
          })
        )
      );
    };
    show('https://apps.apple.com/us/app/id999999', storeTask);
    fireEvent.click(document.querySelector('.micro-task-card') as HTMLElement);
    fireEvent.click(await screen.findByRole('button', { name: 'Launch Task' }));
    expect(
      (await screen.findByRole('link', { name: 'Open Apple App Store' })).getAttribute('href')
    ).toBe('https://apps.apple.com/us/app/id999999');
    cleanup();
    show('https://play.google.com/store/apps/details?id=com.puzzle.king', playTask);
    fireEvent.click(document.querySelector('.micro-task-card') as HTMLElement);
    fireEvent.click(await screen.findByRole('button', { name: 'Launch Task' }));
    expect(
      (await screen.findByRole('link', { name: 'Open Google Play' })).getAttribute('href')
    ).toBe('https://play.google.com/store/apps/details?id=com.puzzle.king');
    cleanup();
    for (const storeUrl of [
      'https://apps.apple.com.example.com/us/app/id123',
      'https://apps.apple.com/us/redirect?url=https://example.com',
    ]) {
      show(storeUrl, storeTask);
      fireEvent.click(document.querySelector('.micro-task-card') as HTMLElement);
      fireEvent.click(await screen.findByRole('button', { name: 'Launch Task' }));
      expect(await screen.findByText(/Cannot Open Inside/)).toBeTruthy();
      expect(screen.queryByRole('link')).toBeNull();
      cleanup();
    }
  });

  it('lists Holds from the feed payload and shows the empty Holds words', () => {
    const offer = buildOffer({
      id: 'offery:hold-task',
      provider: 'offery',
      title: 'Hold Task',
      category: 'games',
      payoutDiamonds: 80,
      clickUrl: 'https://offery.io/click/hold-task',
    });
    const show = (holds: EarnFeedState['holds']) =>
      render(
        createElement(
          MemoryRouter,
          null,
          createElement(MicroTasksMenu, {
            userId: 'player-42',
            feed: {
              status: 'ready',
              offers: [offer],
              inProgressOffers: [],
              completedOffers: [],
              holds,
              error: '',
            },
            onRefresh: vi.fn(),
          })
        )
      );
    show([
      {
        id: 'hold-1',
        provider: 'offery',
        offerId: 'hold-task',
        title: 'Hold Task',
        diamonds: 80,
        status: 'held',
        releaseAt: '2026-12-30T12:00:00Z',
        createdAt: '2026-12-27T12:00:00Z',
        transactionId: 'tx-hold-1',
      },
      {
        id: 'hold-2',
        provider: 'offery',
        offerId: 'pending-task',
        title: 'Pending Task',
        diamonds: 12,
        status: 'pending',
        releaseAt: '2026-12-31T12:00:00Z',
        createdAt: '2026-12-27T12:00:00Z',
        transactionId: 'tx-hold-2',
      },
      {
        id: 'hold-3',
        provider: 'offery',
        offerId: 'reversed-task',
        title: 'Reversed Task',
        diamonds: 8,
        status: 'reversed',
        releaseAt: '',
        createdAt: '2026-12-26T12:00:00Z',
        transactionId: 'tx-hold-3',
      },
    ]);
    fireEvent.click(screen.getByRole('tab', { name: /Holds/ }));
    expect(screen.getByText('Hold Task')).toBeTruthy();
    expect(screen.getByText('80 Diamonds')).toBeTruthy();
    expect(screen.getByText('On Hold')).toBeTruthy();
    expect(screen.getByText('Unlock Date: December 30')).toBeTruthy();
    expect(screen.getByText('Pending')).toBeTruthy();
    expect(screen.getByText('Reversed')).toBeTruthy();
    cleanup();
    render(
      createElement(
        MemoryRouter,
        null,
        createElement(MicroTasksMenu, {
          userId: 'player-42',
          feed: {
            status: 'ready',
            offers: [offer],
            inProgressOffers: [
              {
                id: 'offery:hold-task',
                offerId: 'hold-task',
                provider: 'offery',
                title: 'Hold Task',
                payoutDiamonds: 80,
                estimatedMinutes: 4,
                category: 'games',
                categoryLabel: 'Games',
                startedAt: new Date().toISOString(),
                canClaimMissing: false,
                claimSubmitted: false,
                image: '',
                clickUrl: 'https://offery.io/click/hold-task',
                startUrl: 'https://offery.io/click/hold-task',
                milestones: [],
              },
            ],
            completedOffers: [],
            holds: [],
            error: '',
          },
          onRefresh: vi.fn(),
        })
      )
    );
    fireEvent.click(screen.getByRole('tab', { name: /Holds/ }));
    expect(screen.getByText('No Diamonds Are On Hold, Pending, Or Reversed.')).toBeTruthy();
  });

  it('v5 source laws: no Math.random, no iframes, focus trap present', () => {
    const menuSrc = readFileSync(join(ROOT, 'src/components/lobby/MicroTasksMenu.tsx'), 'utf8');
    const cardSrc = readFileSync(join(ROOT, 'src/components/lobby/MicroTaskCard.tsx'), 'utf8');
    expect(menuSrc).toContain("event.key === 'Escape'");
    expect(menuSrc + cardSrc).not.toContain('Math.random');
    expect(menuSrc + cardSrc).not.toMatch(/<iframe\b/i);
    expect(cardSrc).toContain('micro-task-card micro-task-card-v3');
  });
});
