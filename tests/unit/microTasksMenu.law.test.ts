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
import {
  MICRO_TASK_CATEGORIES,
  MICRO_TASK_PAGE_SIZE,
  MICRO_TASK_SORT_OPTIONS,
  normalizeEarnOffer,
  type EarnFeedState,
  type EarnOffer,
} from '../../src/lib/earnDiamondsFeed';

const ROOT = join(__dirname, '..', '..');

type RealtimeHandler = (payload: { new?: Record<string, unknown> }) => void;

const rtState = vi.hoisted(() => ({
  insertHandler: null as RealtimeHandler | null,
  removedChannels: 0,
  lastFilter: '',
  sessionToken: 'tok-live',
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({
        data: { session: { access_token: rtState.sessionToken, user: { id: 'player-42' } } },
        error: null,
      })),
    },
    channel: vi.fn(() => {
      const ch = {
        on: vi.fn(
          (
            _type: string,
            cfg: { filter?: string },
            cb: (payload: { new?: Record<string, unknown> }) => void
          ) => {
            rtState.lastFilter = cfg.filter ?? '';
            rtState.insertHandler = cb;
            return ch;
          }
        ),
        subscribe: vi.fn(() => ch),
      };
      return ch;
    }),
    removeChannel: vi.fn(async () => {
      rtState.removedChannels += 1;
      return 'ok';
    }),
  },
}));

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: { emit: vi.fn() },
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
  const happyWin = window as unknown as {
    happyDOM?: { settings?: { disableIframePageLoading?: boolean } };
  };
  if (happyWin.happyDOM?.settings) {
    happyWin.happyDOM.settings.disableIframePageLoading = true;
  }
  rtState.insertHandler = null;
  rtState.removedChannels = 0;
  rtState.lastFilter = '';
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.clear();
  }
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('LAW: Kings Club Micro Tasks never regresses to an unsorted dump or external bounce', () => {
  it('ClubPromotions mounts MicroTasksMenu and never dumps raw unsorted feedOffers.map or bounces partner clicks to /hub/smarter-rewards', () => {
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

    // No random shuffling in feed or menu
    expect(feedSrc).not.toContain('Math.random');

    // Responsive @600.webp srcSet present on MicroTaskCard
    expect(cardSrc).toContain('microTaskImageSrcSet');
    expect(cardSrc).toContain('srcSet={srcSet}');

    // Sandboxed in-place iframe and filtered diamond_transactions realtime listener
    expect(menuSrc).toContain('sandbox="allow-scripts allow-forms allow-same-origin"');
    expect(menuSrc).toContain("table: 'diamond_transactions'");
    expect(menuSrc).toContain('filter: `user_id=eq.${userId}`');
  });

  it('exposes all 7 required bidirectional & smart sort modes and all 8 category tabs', () => {
    expect(MICRO_TASK_SORT_OPTIONS).toEqual([
      { id: 'reward_desc', label: 'Earn: High To Low' },
      { id: 'reward_asc', label: 'Earn: Low To High' },
      { id: 'time_asc', label: 'Time Needed: Low To High' },
      { id: 'time_desc', label: 'Time Needed: High To Low' },
      { id: 'rate', label: 'Best Diamonds / Min' },
      { id: 'likelihood', label: 'Highest Success Rate' },
      { id: 'recommended', label: 'Matched For You' },
    ]);
    expect(MICRO_TASK_CATEGORIES.map((c) => c.label)).toEqual([
      'All',
      'Surveys',
      'Games',
      'App Installs',
      'Videos',
      'Sign-Ups',
      'Quizzes',
      'Other',
    ]);
  });

  it('windows 600+ micro tasks at 48 per page, supports sorting/filtering/compact view, and opens partner tasks in-place inside Kings Club', async () => {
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
    const firstBanner = cardButtons[0]?.querySelector('img.promo-card__banner');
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

    // Clicking partner offer opens in-place Kings Club modal drawer with iframe (NO /hub/smarter-rewards bounce!)
    fireEvent.click(searchedCards[0] as HTMLElement);
    const dialog = await screen.findByRole('dialog', { name: 'Galactic Empire Quest' });
    expect(within(dialog).getByText(/Milestone Checklist \(2\)/)).toBeTruthy();
    expect(within(dialog).getByText(/50% Screen-Out Guarantee/)).toBeTruthy();
    await waitFor(() => {
      const iframe = dialog.querySelector('iframe.micro-task-modal__frame');
      expect(iframe).toBeTruthy();
      expect(iframe?.getAttribute('src')).toBe('https://offerwall.gg/click/task-1');
    });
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

    // Realtime credit celebration toast fires on offerwall_* INSERT and cleans up channel on unmount
    expect(rtState.lastFilter).toBe('user_id=eq.player-42');
    await act(async () => {
      rtState.insertHandler?.({
        new: { transaction_type: 'offerwall_reward', amount: 1250 },
      });
    });
    expect(await screen.findByText('+1,250 Diamonds Credited!')).toBeTruthy();

    unmount();
    expect(rtState.removedChannels).toBe(1);
  });

  it('navigates Smarter.Poker Player Survey to /hub/player-survey, hands off store installs via /api/offerwall/out with checklist modal open, and exposes /hub/smarter-rewards fallback ONLY when frameBlocked', async () => {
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
    const blockedTask = buildOffer({
      id: 'offery:blocked-frame',
      provider: 'offery',
      title: 'Strict Frame Survey',
      image: 'https://smarter.poker/images/micro-tasks/surveys-02.webp',
      category: 'surveys',
      payoutDiamonds: 300,
      estimatedMinutes: 6,
      clickUrl: 'https://offery.io/click/blocked-frame',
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
        if (url.startsWith('/api/offerwall/launch') && url.includes('blocked-frame')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              mode: 'frame',
              frameUrl: 'https://offery.io/click/blocked-frame',
              frameBlocked: true,
            }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      })
    );

    const onAssignOut = vi.fn();
    render(
      createElement(
        MemoryRouter,
        null,
        createElement(MicroTasksMenu, {
          userId: 'player-42',
          feed: {
            status: 'ready',
            offers: [survey, storeTask, blockedTask],
            inProgressOffers: [],
            completedOffers: [],
            error: '',
          },
          onRefresh: vi.fn(),
          onAssignOut,
        })
      )
    );

    // 1. Smarter.Poker Player Survey navigates directly to /hub/player-survey
    const cards = document.querySelectorAll('.micro-task-card');
    fireEvent.click(cards[0] as HTMLElement);
    await waitFor(() => expect(onAssignOut).toHaveBeenCalledWith('/hub/player-survey'));
    onAssignOut.mockClear();

    // 2. Store install hands off via /api/offerwall/out while keeping In Progress checklist modal open underneath
    fireEvent.click(cards[1] as HTMLElement);
    const storeDialog = await screen.findByRole('dialog', { name: 'Install Poker Companion' });
    await waitFor(() =>
      expect(onAssignOut).toHaveBeenCalledWith(
        '/api/offerwall/out?u=' + encodeURIComponent('https://apps.apple.com/us/app/id999999')
      )
    );
    expect(within(storeDialog).getByText(/Task In Progress:/)).toBeTruthy();
    expect(within(storeDialog).queryByText('Continue In Smarter Rewards')).toBeNull();
    fireEvent.click(within(storeDialog).getByRole('button', { name: 'Close Task Drawer' }));
    onAssignOut.mockClear();

    // 3. frameBlocked task exposes deep-link /hub/smarter-rewards?offer=<id> fallback button
    fireEvent.click(cards[2] as HTMLElement);
    const blockedDialog = await screen.findByRole('dialog', { name: 'Strict Frame Survey' });
    const fallbackBtn = await within(blockedDialog).findByRole('button', {
      name: 'Continue In Smarter Rewards',
    });
    fireEvent.click(fallbackBtn);
    expect(onAssignOut).toHaveBeenCalledWith(
      '/hub/smarter-rewards?offer=' + encodeURIComponent('offery:blocked-frame')
    );
  });
});
