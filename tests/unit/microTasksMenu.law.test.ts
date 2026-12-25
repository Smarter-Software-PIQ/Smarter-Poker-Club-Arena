/**
 * PERMANENT ANTI-REGRESSION LAW: Kings Club Micro Tasks Menu
 *
 * Enforces owner order (2026-12-23):
 * "Micro tasks needs to open up to a sortable menu with any and all micro tasks,
 *  surveys and everything else inside of it, you currently only have 70 micro
 *  tasks listed when there are a thousand plus. these need to have categories,
 *  earn high to low, time needed high low and anything else that is needed.
 *  currently it just randomly displays them."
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
  MICRO_TASK_CATEGORIES,
  MICRO_TASK_PAGE_SIZE,
  MICRO_TASK_SORT_OPTIONS,
  normalizeEarnOffer,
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

describe('LAW: Kings Club Micro Tasks never regresses to an unsorted dump, raw iframe, or external bounce', () => {
  it('ClubPromotions mounts MicroTasksMenu, adds zero raw <iframe> tags outside HubFrame, and never bounces partner clicks straight out via microTaskStartPath', () => {
    const clubPromosSrc = readFileSync(
      join(ROOT, 'src/components/lobby/ClubPromotions.tsx'),
      'utf8'
    );
    const feedSrc = readFileSync(join(ROOT, 'src/lib/earnDiamondsFeed.ts'), 'utf8');
    const cardSrc = readFileSync(join(ROOT, 'src/components/lobby/MicroTaskCard.tsx'), 'utf8');
    const menuSrc = readFileSync(join(ROOT, 'src/components/lobby/MicroTasksMenu.tsx'), 'utf8');

    expect(clubPromosSrc).toContain('<MicroTasksMenu');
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
    expect(menuSrc).toContain('useInTabLobby');
    expect(menuSrc).toContain("'OPEN_HUB_TAB'");
    // Neither payment table is published to Realtime, so listening to one is a promise nobody keeps.
    expect(menuSrc).not.toContain('postgres_changes');

    // Wrapping filter pills (zero horizontal scroll), single-line title over hero image,
    // description below image, and player rating badge
    const promoCss = readFileSync(join(ROOT, 'src/components/lobby/ClubPromotions.css'), 'utf8');
    expect(promoCss).toMatch(/\.micro-tasks-category-pills\s*\{[^}]*flex-wrap:\s*wrap/s);
    expect(promoCss).not.toMatch(/\.micro-tasks-category-pills\s*\{[^}]*overflow-x:\s*auto/s);
    expect(promoCss).toMatch(/\.micro-task-card__title\s*\{[^}]*white-space:\s*nowrap/s);
    expect(promoCss).toMatch(/\.micro-task-card__title\s*\{[^}]*text-overflow:\s*ellipsis/s);
    expect(promoCss).toMatch(
      /\.micro-tasks-quick-filters,\s*\.micro-tasks-device-pills\s*\{[^}]*flex-wrap:\s*wrap/s
    );
    expect(promoCss).not.toMatch(
      /\.micro-tasks-quick-filters,\s*\.micro-tasks-device-pills\s*\{[^}]*overflow-x:\s*auto/s
    );
    expect(cardSrc).toContain('micro-task-card micro-task-card-v3');
    expect(cardSrc).toContain('role="img"');
    expect(cardSrc).toContain('micro-task-card__hero-overlay');
    expect(cardSrc).toContain('micro-task-card__desc');
    expect(cardSrc).toContain('micro-task-card__rating');

    // Inline <svg> stars only — zero emoji or pictographic star characters (★ / ⭐)
    expect(cardSrc).not.toMatch(/[★☆⭐🌟]/u);
    expect(menuSrc).not.toMatch(/[★☆⭐🌟]/u);
    expect(cardSrc).toContain('<svg');
    expect(menuSrc).toContain('<svg');
    expect(cardSrc).not.toContain('Math.random');
    expect(cardSrc).not.toMatch(/<iframe\b/i);
  });

  it('exposes all 9 required bidirectional & smart sort modes and all 9 category tabs', () => {
    expect(MICRO_TASK_SORT_OPTIONS).toEqual([
      { id: 'reward_desc', label: 'Earn: High To Low' },
      { id: 'reward_asc', label: 'Earn: Low To High' },
      { id: 'time_asc', label: 'Time Needed: Low To High' },
      { id: 'time_desc', label: 'Time Needed: High To Low' },
      { id: 'rating_desc', label: 'Highest Rated' },
      { id: 'rate', label: 'Best Diamonds / Min' },
      { id: 'likelihood', label: 'Highest Success Rate' },
      { id: 'recommended', label: 'Matched For You' },
      { id: 'for_you', label: 'For You' },
    ]);
    expect(MICRO_TASK_CATEGORIES.map((c) => c.label)).toEqual([
      'All',
      'Surveys',
      'Games',
      'App Installs',
      'Videos',
      'Sign-Ups',
      'Shopping/Cashback',
      'Quizzes',
      'Other',
    ]);
  });

  it('windows 120+ micro tasks at 48 per page, supports sorting/filtering/compact view, opens the in-place Kings Club Offer Detail Modal', async () => {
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

    // Windowed at 48 cards initially, with Featured Survey #1
    expect(screen.getByText(/121 Micro Tasks & Surveys/)).toBeTruthy();
    const cardButtons = document.querySelectorAll('.micro-task-card');
    expect(cardButtons.length).toBe(MICRO_TASK_PAGE_SIZE);
    expect(cardButtons[0]?.textContent).toContain('Smarter.Poker Player Survey');

    // Responsive @600.webp srcSet rendered on banner
    const firstBanner = cardButtons[0]?.querySelector('img.micro-task-card__banner');
    expect(firstBanner?.getAttribute('srcset')).toContain('survey-hero@600.webp 600w');

    // Show More extends window by another 48 cards
    fireEvent.click(screen.getByRole('button', { name: /Show More/ }));
    expect(document.querySelectorAll('.micro-task-card').length).toBe(MICRO_TASK_PAGE_SIZE * 2);

    // Sort change: Time Needed: Low To High puts fastest 2-min offer at #1
    fireEvent.change(screen.getByLabelText('Sort Micro Tasks'), {
      target: { value: 'time_asc' },
    });
    const fastestFirst = document.querySelectorAll('.micro-task-card')[0];
    expect(fastestFirst?.textContent).toContain('2 Min');

    // Search query narrows to exact task with milestones & Matched badge
    fireEvent.change(screen.getByLabelText('Search Micro Tasks'), {
      target: { value: 'Galactic Empire' },
    });
    const searchedCards = document.querySelectorAll('.micro-task-card');
    expect(searchedCards.length).toBe(1);
    expect(searchedCards[0]?.textContent).toContain('2 Milestones');
    expect(searchedCards[0]?.textContent).toContain('Matched');

    // Clicking partner offer opens in-place Kings Club Offer Detail & Milestone Modal (ZERO immediate bounce!)
    fireEvent.click(searchedCards[0]?.querySelector('.micro-task-card__trigger') as HTMLElement);
    const dialog = await screen.findByRole('dialog', { name: 'Galactic Empire Quest' });
    expect(within(dialog).getByText(/Milestone Checklist \(2\)/)).toBeTruthy();
    // A game cannot screen anyone out, so it promises nothing about it.
    expect(within(dialog).queryByText(/Screened Out/)).toBeNull();
    expect(within(dialog).getByText('No Player Ratings Yet')).toBeTruthy();
    expect(onAssignOut).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close Task Drawer' }));

    // Toggle Compact view mode
    fireEvent.click(screen.getByRole('radio', { name: 'Compact' }));
    expect(document.querySelectorAll('.micro-task-compact-row').length).toBe(1);

    // Switch to In Progress tab and trigger 1-tap Report Missing Diamonds on 24h+ item
    fireEvent.click(screen.getByRole('tab', { name: /In Progress/ }));
    const reportBtn = await screen.findByRole('button', { name: 'Report Missing Diamonds' });
    fireEvent.click(reportBtn);
    expect(await screen.findByText('Missing Diamonds Claim Submitted')).toBeTruthy();

    // Switch to Completed tab
    fireEvent.click(screen.getByRole('tab', { name: /Completed/ }));
    expect(screen.getByText('Completed Quiz')).toBeTruthy();
    expect(screen.getByText('+140 Diamonds')).toBeTruthy();

    unmount();
  });

  it('launches store installs via /api/offerwall/out keeping In-Progress modal open, and routes Hub tasks through inTabLobby.openHub / OPEN_HUB_TAB / location.assign', async () => {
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

    // 1. When inTabLobby.openHub returns true, Smarter.Poker Player Survey opens inside the in-tab HubFrame
    openHub.mockReturnValueOnce(true);
    fireEvent.click(cards[0]?.querySelector('.micro-task-card__trigger') as HTMLElement);
    await waitFor(() => expect(openHub).toHaveBeenCalledWith('/hub/player-survey'));
    expect(onAssignOut).not.toHaveBeenCalled();

    // 2. Store install task opens Kings Club modal, and tapping Launch Task triggers /api/offerwall/out while keeping In-Progress modal open
    fireEvent.click(cards[1]?.querySelector('.micro-task-card__trigger') as HTMLElement);
    const storeDialog = await screen.findByRole('dialog', { name: 'Install Poker Companion' });
    fireEvent.click(within(storeDialog).getByRole('button', { name: 'Launch Task' }));
    await waitFor(() =>
      expect(onAssignOut).toHaveBeenCalledWith(
        '/api/offerwall/out?u=' + encodeURIComponent('https://apps.apple.com/us/app/id999999')
      )
    );
    expect(within(storeDialog).getByText(/Task In Progress:/)).toBeTruthy();
    fireEvent.click(within(storeDialog).getByRole('button', { name: 'Close Task Drawer' }));
    onAssignOut.mockClear();

    // 3. With live tables open (data-ca-live-tables > 0) and openHub returning false, web/survey task emits OPEN_HUB_TAB
    document.body.setAttribute('data-ca-live-tables', '2');
    fireEvent.click(cards[2]?.querySelector('.micro-task-card__trigger') as HTMLElement);
    const webDialog = await screen.findByRole('dialog', { name: 'Opinion Web Survey' });
    fireEvent.click(within(webDialog).getByRole('button', { name: 'Launch Task' }));
    await waitFor(() =>
      expect(rtState.busEmit).toHaveBeenCalledWith('OPEN_HUB_TAB', {
        path: '/hub/smarter-rewards?offer=' + encodeURIComponent('offery:web-survey'),
        requestedBy: 'player-42',
      })
    );
    expect(onAssignOut).not.toHaveBeenCalled();

    // 4. With 0 live tables and openHub returning false, tapping Open Task Tab Again falls through to location.assign
    document.body.setAttribute('data-ca-live-tables', '0');
    const reopenBtn = await within(webDialog).findByRole('button', {
      name: 'Open Task Tab Again',
    });
    fireEvent.click(reopenBtn);
    expect(onAssignOut).toHaveBeenCalledWith(
      '/hub/smarter-rewards?offer=' + encodeURIComponent('offery:web-survey')
    );
  });

  it('v4: enforces adjacent art dedupe, quick filters + per-user Save bookmarks, My Device default, Fast Credit + modal parity, In Progress ETA/countdown, post-credit toast, Daily Streak & Referral Progress', async () => {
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
    expect(screen.getByText(/Daily Streak: 5 Days/)).toBeTruthy();

    // 2. Post-credit "Rate & Next Best Task" toast fires for newly completed offer
    const postToast = screen.getByRole('status', { name: 'Rate And Next Best Task' });
    expect(within(postToast).getByText(/Just Credited Survey/)).toBeTruthy();
    fireEvent.click(within(postToast).getByRole('button', { name: 'Rate Completed Task 5 Stars' }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/offerwall/rate',
        expect.objectContaining({ method: 'POST' })
      )
    );
    fireEvent.click(within(postToast).getByRole('button', { name: 'Dismiss Post-Credit Toast' }));

    // 3. Default My Device smart filter is pressed & 1-tap device pills exist
    expect(screen.getByRole('button', { name: 'My Device' }).getAttribute('aria-pressed')).toBe(
      'true'
    );
    expect(screen.getByRole('button', { name: 'All Devices' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'IOS' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Android' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Web' })).toBeTruthy();

    // 4. Adjacent-card hero art de-duplication: two cards with same raw art get distinct rendered srcs
    const banners = Array.from(document.querySelectorAll('img.micro-task-card__banner'));
    expect(banners.length).toBe(2);
    expect(banners[0].getAttribute('src')).not.toBe(banners[1].getAttribute('src'));

    // 5. Fast Credit badge on qualifying card + role="img" on rating badge
    expect(screen.getAllByText('Fast Credit').length).toBe(1);
    const ratingBadges = document.querySelectorAll('.micro-task-card__rating');
    expect(ratingBadges[0]?.getAttribute('role')).toBe('img');

    // 6. Save/Bookmark toggle persists to sp_micro_tasks_saved_<userId> & works with Saved quick filter
    const saveBtn = screen.getByRole('button', { name: 'Save Lightning Poker Quiz' });
    expect(saveBtn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(saveBtn);
    expect(
      JSON.parse(window.localStorage.getItem('sp_micro_tasks_saved_player-42') || '[]')
    ).toEqual(['offery:fast-quest']);
    fireEvent.click(screen.getByRole('button', { name: /^Saved/ }));
    expect(document.querySelectorAll('.micro-task-card').length).toBe(1);

    // Also verify combinable quick filters (Quick Wins < 5 Min + 1,000+ Diamonds + Top Rated 4.5+)
    fireEvent.click(screen.getByRole('button', { name: /^Quick Wins < 5 Min \(\d+\)$/ }));
    fireEvent.click(screen.getByRole('button', { name: /^1,000\+ Diamonds \(\d+\)$/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Top Rated 4\.5\+ \(\d+\)$/ }));
    expect(document.querySelectorAll('.micro-task-card').length).toBe(1);

    // 7. Offer Detail Modal full parity: hero preview, Fast Credit, VPN/ad-blocker heads-up, Paid milestone checkmark
    fireEvent.click(
      document
        .querySelectorAll('.micro-task-card')[0]
        ?.querySelector('.micro-task-card__trigger') as HTMLElement
    );
    const modal = await screen.findByRole('dialog', { name: 'Lightning Poker Quiz' });
    expect(modal.querySelector('img.micro-task-modal__banner')).toBeTruthy();
    expect(within(modal).getByText('Fast Credit')).toBeTruthy();
    expect(within(modal).getByText(/Disable VPNs And Ad-Blockers/i)).toBeTruthy();
    expect(within(modal).getByLabelText('Paid')).toBeTruthy();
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

  it('v5: quick-filter pills show live counts, and an empty combo offers Reset Filters + Show All Devices', () => {
    const offers = [
      buildOffer({
        id: 'a:1',
        provider: 'offery',
        title: 'Fast One',
        category: 'games',
        payoutDiamonds: 1500,
        estimatedMinutes: 3,
        rating: 4.8,
        playerRatingsCount: 6,
        devices: ['ios'],
      }),
      buildOffer({
        id: 'a:2',
        provider: 'offery',
        title: 'Slow Two',
        category: 'games',
        payoutDiamonds: 200,
        estimatedMinutes: 20,
        rating: 3.9,
        playerRatingsCount: 6,
        devices: ['ios'],
      }),
    ];
    render(
      createElement(
        MemoryRouter,
        null,
        createElement(MicroTasksMenu, {
          userId: 'player-42',
          feed: { status: 'ready', offers, inProgressOffers: [], completedOffers: [], error: '' },
          onRefresh: vi.fn(),
        })
      )
    );
    expect(screen.getByRole('button', { name: 'Quick Wins < 5 Min (1)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '1,000+ Diamonds (1)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Top Rated 4.5+ (1)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Saved (0)' })).toBeTruthy();
    // Saved with nothing saved is an empty state with 1-tap recovery.
    fireEvent.click(screen.getByRole('button', { name: 'Saved (0)' }));
    const empty = screen
      .getByText('No Micro Tasks Match Your Current Filters.')
      .closest('div') as HTMLElement;
    expect(within(empty).getByRole('button', { name: 'Reset Filters' })).toBeTruthy();
    fireEvent.click(within(empty).getByRole('button', { name: 'Reset Filters' }));
    expect(document.querySelectorAll('.micro-task-card').length).toBe(2);
  });

  it('v5: real Payout Boosted / Ending Soon / Previously Installed badges, For You sort, eligibility checklist, focus trap, Escape close and focus restore', async () => {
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
    expect(
      within(screen.getByLabelText('Sort Micro Tasks')).getByRole('option', { name: 'For You' })
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Sort Micro Tasks'), { target: { value: 'for_you' } });
    const titles = Array.from(document.querySelectorAll('.micro-task-card__title')).map(
      (n) => n.textContent
    );
    expect(titles[0]).toBe('Boosted Game');

    const cardTrigger = document
      .querySelectorAll('.micro-task-card')[0]
      ?.querySelector('.micro-task-card__trigger') as HTMLElement;
    cardTrigger.focus();
    fireEvent.click(cardTrigger);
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
    expect(document.activeElement).toBe(cardTrigger);
  });

  it('v5: In Progress milestone bar, Resume banner, and a credit read from the feed while a task is open', async () => {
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
    const banner = screen.getByRole('region', { name: 'Resume Your Best In-Progress Task' });
    expect(within(banner).getByText(/1 \/ 2 Milestones Paid/)).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /In Progress/ }));
    expect(screen.getByRole('progressbar', { name: '1 / 2 Milestones Paid' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /Available/ }));
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Resume Your Best In-Progress Task' })).getByRole(
        'button',
        { name: 'Resume' }
      )
    );
    expect(await screen.findByRole('dialog', { name: 'Multi Step Game' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });

    // The player's own payments are read every minute while a task is open.
    expect(onRefresh).not.toHaveBeenCalled();
    await act(async () => void vi.advanceTimersByTime(60_000));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('v5 source laws: no Math.random, no iframes, focus trap present', () => {
    const menuSrc = readFileSync(join(ROOT, 'src/components/lobby/MicroTasksMenu.tsx'), 'utf8');
    const cardSrc = readFileSync(join(ROOT, 'src/components/lobby/MicroTaskCard.tsx'), 'utf8');
    expect(menuSrc).toContain("event.key === 'Escape'");
    expect(menuSrc).toContain('Resume Your Best In-Progress Task');
    expect(menuSrc).toContain('Show All Devices');
    expect(menuSrc + cardSrc).not.toContain('Math.random');
    expect(menuSrc + cardSrc).not.toMatch(/<iframe\b/i);
    expect(cardSrc).toContain('micro-task-card micro-task-card-v3');
    expect(cardSrc).not.toContain('role="button"');
  });

  it('audit law: propagates ratingOverrides live, isolates state on userId switch, renders Reversed truth, supports backdrop close, and enforces zero nested interactive controls & valid ARIA roles', async () => {
    const unratedOffer = buildOffer({
      id: 'offery:unrated-1',
      provider: 'offery',
      title: 'Fresh Quest',
      category: 'games',
      payoutDiamonds: 800,
      estimatedMinutes: 5,
      clickUrl: 'https://offery.io/click/unrated-1',
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, rating: 5.0, playerRatingsCount: 1 }),
      }))
    );

    const feed: EarnFeedState = {
      status: 'ready',
      offers: [unratedOffer],
      inProgressOffers: [
        {
          id: 'offery:start-only',
          offerId: 'start-only',
          provider: 'offery',
          title: 'StartUrl Only Task',
          payoutDiamonds: 300,
          estimatedMinutes: 4,
          typicalCreditMinutes: 10,
          category: 'surveys',
          categoryLabel: 'Surveys',
          startedAt: new Date().toISOString(),
          canClaimMissing: false,
          claimSubmitted: false,
          image: '',
          clickUrl: '',
          startUrl: 'https://offery.io/start/start-only',
          milestones: [{ id: 'm1', title: 'Step One', payoutDiamonds: 300 }],
          paidMilestones: ['m1'],
        },
      ],
      completedOffers: [
        {
          id: 'offery:rev-99',
          provider: 'offery',
          title: 'Reversed Offer',
          payoutDiamonds: 900,
          completedAt: '2026-12-23T12:00:00Z',
          status: 'reversed',
          category: 'games',
          categoryLabel: 'Games',
          image: '',
        },
      ],
      streak: { currentDays: 3, bestDays: 0, activeToday: true },
      error: '',
    };

    const { container, rerender } = render(
      createElement(
        MemoryRouter,
        null,
        createElement(MicroTasksMenu, {
          userId: 'player-42',
          feed,
          onRefresh: vi.fn(),
        })
      )
    );

    // 1. Valid ARIA roles: streak pill has role="status" and does not show fabricated Best 3d
    const streakPill = screen.getByRole('status', { name: 'Daily Streak 3 Days' });
    expect(streakPill.textContent).not.toContain('Best');

    // 2. Zero nested interactive controls in cards mode AND compact mode
    const assertNoNestedInteractive = () => {
      const interactives = container.querySelectorAll('button, a[href], [role="button"]');
      expect(interactives.length).toBeGreaterThan(0);
      for (const el of interactives) {
        const ancestor = el.parentElement?.closest('button, a[href], [role="button"]');
        expect(ancestor).toBeNull();
      }
    };
    assertNoNestedInteractive();
    fireEvent.click(screen.getByRole('radio', { name: 'Compact' }));
    assertNoNestedInteractive();
    fireEvent.click(screen.getByRole('radio', { name: 'Cards' }));

    // 3. Before rating: Top Rated 4.5+ is hidden; after rating 5 stars inside modal, ratingOverrides propagates everywhere
    expect(screen.queryByRole('button', { name: /^Top Rated 4\.5\+/ })).toBeNull();
    fireEvent.click(document.querySelector('.micro-task-card__trigger') as HTMLElement);
    const dialog = await screen.findByRole('dialog', { name: 'Fresh Quest' });
    expect(dialog.getAttribute('aria-labelledby')).toBe('micro-task-modal-title');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rate 5 Stars' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Top Rated 4.5+ (1)' })).toBeTruthy()
    );
    expect(
      within(screen.getByLabelText('Sort Micro Tasks')).getByRole('option', {
        name: 'Highest Rated',
      })
    ).toBeTruthy();

    // 4. Backdrop click closes modal
    fireEvent.click(dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // 5. Re-open modal then switch userId -> modal & ratingOverrides reset cleanly
    fireEvent.click(document.querySelector('.micro-task-card__trigger') as HTMLElement);
    expect(await screen.findByRole('dialog', { name: 'Fresh Quest' })).toBeTruthy();
    rerender(
      createElement(
        MemoryRouter,
        null,
        createElement(MicroTasksMenu, {
          userId: 'player-99',
          feed,
          onRefresh: vi.fn(),
        })
      )
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('button', { name: /^Top Rated 4\.5\+/ })).toBeNull();

    // 6. In Progress tab has role="tabpanel", shows Resume for startUrl-only item, and preserves paidMilestones & typicalCreditMinutes
    fireEvent.click(screen.getByRole('tab', { name: /In Progress/ }));
    const inProgressPanel = screen.getByRole('tabpanel', { name: 'In Progress Micro Tasks' });
    fireEvent.click(within(inProgressPanel).getByRole('button', { name: 'Resume' }));
    const resumeDialog = await screen.findByRole('dialog', { name: 'StartUrl Only Task' });
    expect(within(resumeDialog).getByText('Fast Credit')).toBeTruthy();
    expect(within(resumeDialog).getByLabelText('Paid')).toBeTruthy();
    fireEvent.click(within(resumeDialog).getByRole('button', { name: 'Close Task Drawer' }));

    // 7. Completed tab has role="tabpanel" and renders Reversed (never Credited or +900 Diamonds)
    fireEvent.click(screen.getByRole('tab', { name: /Completed/ }));
    const completedPanel = screen.getByRole('tabpanel', { name: 'Completed Micro Tasks' });
    expect(within(completedPanel).getByText('Reversed Offer')).toBeTruthy();
    expect(within(completedPanel).getByText(/Reversed$/)).toBeTruthy();
    expect(within(completedPanel).queryByText(/Credited/)).toBeNull();
    expect(within(completedPanel).queryByText(/\+900 Diamonds/)).toBeNull();
  });
});
