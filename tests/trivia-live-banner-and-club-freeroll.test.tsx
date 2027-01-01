import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildClubTriviaFreerollHref,
  buildTriviaUpcomingDismissKey,
  chicagoTriviaSlotEpochMs,
  dismissTriviaUpcoming,
  dismissTriviaRoundBanner,
  markTriviaRoundAlerted,
  restoreTriviaBanner,
  evaluateTriviaLiveBanner,
  fetchTriviaLiveBannerSnapshot,
  formatTriviaCountdownMmSs,
  resolveTriviaValueBadge,
  type StorageLike,
} from '../src/trivia/triviaLiveBannerModel';
import TriviaSeatReminder from '../src/components/lobby/TriviaSeatReminder';
import { InTabLobbyContext } from '../src/context/InTabLobbyContext';
import SmarterPokerAd from '../src/components/lobby/SmarterPokerAd';
import {
  nextSmarterPokerAd,
  SMARTER_POKER_AD_KEY,
  SMARTER_POKER_ADS,
} from '../src/lib/smarterPokerAds';

// This fixture owns the schedule and clock. Keep a cold SDK import and its
// session refresh outside the simulated 12-minute countdown.
vi.mock('../src/lib/authToken', () => ({
  getCachedAccessToken: () => null,
  getFreshAccessToken: async () => 'fixture',
}));

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

function createMemoryStorage(): StorageLike {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => (store.has(key) ? (store.get(key) ?? null) : null),
    setItem: (key: string, val: string) => {
      store.set(key, val);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe('Club Arena Trivia Live Banner & Club Freeroll entry points (Items 8, 10, 13)', () => {
  it('computes 1:00 PM CT and 8:00 PM CT slots accurately across CST and CDT and activates in the 20m pre-start and 2m late-open windows', () => {
    const storage = createMemoryStorage();

    // CST winter (2026-12-19: UTC-6 -> 1:00 PM = 19:00Z, 8:00 PM = next-day 02:00Z)
    const matineeCst = chicagoTriviaSlotEpochMs(2026, 12, 19, 13, 0);
    const nightlyCst = chicagoTriviaSlotEpochMs(2026, 12, 19, 20, 0);
    expect(new Date(matineeCst).toISOString()).toBe('2026-12-19T19:00:00.000Z');
    expect(new Date(nightlyCst).toISOString()).toBe('2026-12-20T02:00:00.000Z');

    // CDT summer (2026-07-15: UTC-5 -> 1:00 PM = 18:00Z, 8:00 PM = next-day 01:00Z)
    const matineeCdt = chicagoTriviaSlotEpochMs(2026, 7, 15, 13, 0);
    const nightlyCdt = chicagoTriviaSlotEpochMs(2026, 7, 15, 20, 0);
    expect(new Date(matineeCdt).toISOString()).toBe('2026-07-15T18:00:00.000Z');
    expect(new Date(nightlyCdt).toISOString()).toBe('2026-07-16T01:00:00.000Z');

    // 25 minutes before -> inactive
    expect(
      evaluateTriviaLiveBanner({
        nowMs: matineeCst - 25 * 60_000,
        storage,
        origin: 'https://smarter.poker',
      })
    ).toBeNull();

    // 15 minutes before -> active countdown
    const countdown = evaluateTriviaLiveBanner({
      nowMs: matineeCst - 15 * 60_000,
      storage,
      origin: 'https://smarter.poker',
    });
    expect(countdown).not.toBeNull();
    expect(countdown?.kind).toBe('upcoming');
    if (countdown?.kind === 'upcoming') {
      expect(countdown.slot).toBe('matinee');
      expect(countdown.clockText).toBe('15:00');
      expect(countdown.valueBadge).toBe('First Entry Free');
      expect(countdown.headline).toBe('Trivia Live In 15:00 - First Entry Free');
      expect(countdown.dismissKey).toBe('dismissed:2026-12-19:matinee');
      expect(countdown.href).toBe('https://smarter.poker/hub/trivia/tournaments');
    }

    // Per-instance dismissal hides only that date+slot
    dismissTriviaUpcoming(buildTriviaUpcomingDismissKey('2026-12-19', 'matinee'), storage);
    expect(
      evaluateTriviaLiveBanner({
        nowMs: matineeCst - 10 * 60_000,
        storage,
        origin: 'https://smarter.poker',
      })
    ).toBeNull();

    // Nightly on the same day still renders
    const nightly = evaluateTriviaLiveBanner({
      nowMs: nightlyCst - 10 * 60_000,
      storage,
      origin: 'https://smarter.poker',
    });
    expect(nightly?.kind).toBe('upcoming');
    expect(formatTriviaCountdownMmSs(75)).toBe('01:15');
  });

  it('selects truthful value badges and prioritizes open unplayed tournament rounds for registered entrants', () => {
    const storage = createMemoryStorage();
    expect(
      resolveTriviaValueBadge({ viewer: { seatTicket: true, firstNightlyFree: false } }, true)
    ).toBe('Free Seat Ticket Ready');
    expect(resolveTriviaValueBadge({ viewer: { firstNightlyFree: true } }, true)).toBe(
      'First Entry Free'
    );
    expect(
      resolveTriviaValueBadge({ viewer: { firstNightlyFree: false, seatTicket: false } }, true)
    ).toBe('');
    expect(resolveTriviaValueBadge(null, true)).toBe('');

    const roundInput = {
      nowMs: Date.parse('2026-12-20T02:06:00Z'),
      signedIn: true,
      origin: 'https://smarter.poker',
      storage,
      event: {
        tournamentId: '11111111-1111-4111-8111-111111111111',
        state: 'live',
        viewer: { entered: true },
      },
      myRun: {
        entered: true,
        entrant: { status: 'active' },
        current: {
          roundNumber: 2,
          phase: 'playing',
          deadlineAt: '2026-12-20T02:10:00Z',
          seat: { state: 'waiting' },
        },
      },
    };
    const roundOpen = evaluateTriviaLiveBanner(roundInput);

    expect(roundOpen).not.toBeNull();
    expect(roundOpen?.kind).toBe('round_open');
    if (roundOpen?.kind === 'round_open') {
      expect(roundOpen.headline).toBe('Trivia Round 2 Is Open Now - Tap To Play');
      expect(roundOpen.ctaLabel).toBe('Play Round 2');
      expect(roundOpen.shouldFireTransition).toBe(true);
      markTriviaRoundAlerted(roundOpen.dedupeKey, storage);
      dismissTriviaRoundBanner(roundOpen.dedupeKey, storage);
      expect(evaluateTriviaLiveBanner({ ...roundInput, includeDismissed: true })).toMatchObject({
        dismissed: true,
        shouldFireTransition: false,
      });
      expect(restoreTriviaBanner(roundOpen, storage)).toBe(true);
      expect(evaluateTriviaLiveBanner(roundInput)).toMatchObject({
        dismissed: false,
        shouldFireTransition: false,
      });
      expect(roundOpen.href).toBe(
        'https://smarter.poker/hub/trivia/tournaments?tournamentId=11111111-1111-4111-8111-111111111111'
      );
    }
  });

  it('keeps the next confirmed game visible overnight after a previous game closes', async () => {
    const nowMs = Date.parse('2026-12-28T03:25:00Z');
    const upcoming = {
      scheduleKind: 'public_nightly',
      state: 'scheduled',
      startsAt: '2026-12-28T19:00:00Z',
    };
    const { event } = await fetchTriviaLiveBannerSnapshot({
      signedIn: false,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            success: true,
            serverTime: new Date(nowMs).toISOString(),
            instances: [{ ...upcoming, state: 'live', startsAt: '2026-12-28T02:00:00Z' }, upcoming],
          })
        ),
    });
    expect(event).toEqual(upcoming);
    expect(evaluateTriviaLiveBanner({ event, nowMs })).toMatchObject({
      kind: 'upcoming',
      clockText: '15:35:00',
      isLateOpen: false,
    });
    expect(
      evaluateTriviaLiveBanner({ event, nowMs: Date.parse('2026-12-28T18:00:01Z') })
    ).toMatchObject({ clockText: '59:59' });
  });

  it('handles network failures cleanly in fetchTriviaLiveBannerSnapshot and counts the next game down on the trivia ad', async () => {
    const failingFetch = vi.fn().mockRejectedValue(new Error('network_down'));
    const failedSnap = await fetchTriviaLiveBannerSnapshot({
      signedIn: false,
      fetchImpl: failingFetch as unknown as typeof fetch,
      origin: 'https://smarter.poker',
    });
    expect(failedSnap).toEqual({ event: null, myRun: null, serverOffsetMs: 0 });

    const matineeCst = chicagoTriviaSlotEpochMs(2026, 12, 19, 13, 0);
    const now = matineeCst - 12 * 60_000;
    vi.useFakeTimers({
      now,
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });

    const okFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        serverTime: new Date(now).toISOString(),
        instances: [
          {
            tournamentId: '22222222-2222-4222-8222-222222222222',
            scheduleKind: 'public_nightly',
            scheduleKey: 'matinee:2026-12-19',
            localDate: '2026-12-19',
            localStartTime: '13:00',
            state: 'registration',
            startsAt: new Date(matineeCst).toISOString(),
            viewer: { seatTicket: true },
          },
        ],
      }),
    });
    vi.stubGlobal('fetch', okFetch);

    window.localStorage.setItem(SMARTER_POKER_AD_KEY, 'video-library');
    render(<SmarterPokerAd userId="u-1" />);
    await vi.waitFor(() => {
      expect(screen.getByTestId('smarter-poker-ad').textContent).toBe('Live In 12:00');
    });
    expect(okFetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/trivia/nightly/schedule'),
      expect.objectContaining({ headers: { Authorization: 'Bearer fixture' } })
    );
    expect(screen.getByTestId('smarter-poker-ad').getAttribute('href')).toBe(
      location.origin + '/hub/trivia/daily'
    );
  });

  it('retains live Trivia and validated deep links while the lobby opens its own club promotions', () => {
    const clubUuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    expect(buildClubTriviaFreerollHref(clubUuid, 'https://smarter.poker')).toBe(
      `https://smarter.poker/hub/trivia/tournaments?tab=club-nights&clubId=${clubUuid}`
    );
    expect(buildClubTriviaFreerollHref('123456', 'https://smarter.poker')).toBeNull();

    const lobbySrc = read('src/pages/ClubHomePage.tsx');
    const adSrc = read('src/components/lobby/SmarterPokerAd.tsx');
    const adCss = read('src/components/lobby/SmarterPokerAd.css');
    const adsSrc = read('src/lib/smarterPokerAds.ts');
    const modelSrc = read('src/trivia/triviaLiveBannerModel.ts');

    // The door lives in its own component since it carries the live reward count.
    expect(lobbySrc).toContain('<ClubPromotionsPill clubId={club.id} userId={currentUser?.id} />');
    // The rotating Smarter.Poker ad, Trivia included, sits right under it (Dan, 2027-01-01).
    expect(lobbySrc).toMatch(
      /<ClubPromotionsPill [^>]*\/>\}\s*<SmarterPokerAd userId=\{currentUserId\} \/>/
    );
    const pillSrc = read('src/components/lobby/ClubPromotionsPill.tsx');
    expect(pillSrc).toContain('data-testid="club-lobby-promotions-pill"');
    expect(pillSrc).toContain('to={`/clubs/${clubId}/promotions`}');
    expect(pillSrc).toContain('Club Promotions');
    expect(pillSrc).toContain('View Offers And Bonuses');
    expect(lobbySrc + pillSrc).not.toContain('club-lobby-trivia-pill');
    expect(read('src/App.tsx')).toContain('path="clubs/:clubId/promotions"');

    // UI guards: zero dollar signs, zero em/en-dashes, zero :hover, zero horse-identity tokens
    for (const [name, src] of [
      ['SmarterPokerAd.tsx', adSrc],
      ['SmarterPokerAd.css', adCss],
      ['smarterPokerAds.ts', adsSrc],
      ['triviaLiveBannerModel.ts', modelSrc],
    ] as const) {
      expect(src, `${name} must not contain em/en-dashes`).not.toMatch(/[\u2014\u2013]/);
      expect(src, `${name} must not contain currency dollar signs`).not.toMatch(/\$\d/);
      expect(src, `${name} must not contain :hover`).not.toContain(':hover');
      expect(src, `${name} must not contain horse-identity fields`).not.toMatch(
        /\b(?:is_horse|isHorse|match_kind|participant_kind|horse)\b/i
      );
    }
  });
});

describe('Trivia Live seat across Arena', () => {
  const now = Date.parse('2026-12-29T19:00:00Z');
  const tournamentId = '22222222-2222-4222-8222-222222222222';

  function fixture() {
    vi.useFakeTimers({ now });
    const event = {
      tournamentId,
      scheduleKind: 'public_nightly',
      state: 'live',
      viewer: { entered: true },
      startsAt: new Date(now).toISOString(),
    };
    const current = {
      roundNumber: 1,
      matchupId: 'm1',
      phase: 'playing',
      seat: { state: 'waiting' },
      opensAt: new Date(now + 3000).toISOString(),
      deadlineAt: new Date(now + 90000).toISOString(),
    };
    const run = { entered: true, entrant: { status: 'active' }, current };
    const fetch = vi.fn(async (url: string) => ({
      ok: true,
      json: async () => ({
        success: true,
        ...(url.includes('/my-run?')
          ? structuredClone(run)
          : { instances: [structuredClone(event)], serverTime: new Date().toISOString() }),
      }),
    }));
    vi.stubGlobal('fetch', fetch);
    return { event, run, current, fetch };
  }

  const seat = () => screen.queryByRole('link', { name: /Take Your Seat/ });
  async function advance(ms = 0) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  it('shares the schedule with the lobby, wakes at countdown and opens the exact seat without replacing poker', async () => {
    const { current, fetch } = fixture();
    current.phase = 'countdown';
    window.localStorage.setItem(SMARTER_POKER_AD_KEY, 'video-library');
    render(
      <>
        <TriviaSeatReminder userId="u1" />
        <SmarterPokerAd userId="u1" />
      </>
    );
    await advance();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(seat()).toBeNull();
    current.phase = 'playing';
    await advance(3400);
    expect(seat()?.getAttribute('href')).toBe(
      location.origin + '/hub/trivia/tournaments?tournamentId=' + tournamentId
    );
    expect(seat()?.getAttribute('target')).toBe('_blank');
    expect(seat()?.getAttribute('rel')).toContain('noopener');
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(read('src/App.tsx')).toContain(
      '<TriviaSeatReminder key={triviaPlayerId} userId={triviaPlayerId} />'
    );
  });

  it('finds an entry on focus outside the lobby, scopes dismissal to the round and user, and expires on time', async () => {
    const { event, current } = fixture();
    event.viewer.entered = false;
    const view = render(<TriviaSeatReminder userId="u1" />);
    await advance();
    expect(seat()).toBeNull();
    event.viewer.entered = true;
    window.dispatchEvent(new Event('focus'));
    await advance();
    expect(seat()).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss This Trivia Round' }));
    await advance(20000);
    expect(seat()).toBeNull();
    view.rerender(<TriviaSeatReminder userId="u2" />);
    await advance();
    expect(seat()).toBeTruthy();
    view.rerender(<TriviaSeatReminder userId="u1" />);
    await advance();
    expect(seat()).toBeNull();
    current.roundNumber = 2;
    await advance(20000);
    expect(seat()?.textContent).toContain('Round 2');
    await advance(50000);
    expect(seat()).toBeNull();
  });

  it.each([
    'finished',
    'no_show',
    'bye',
    'eliminated',
    'champion',
    'missing matchup',
    'missing entry',
  ])('does not prompt for %s', async (reason) => {
    const { current, run } = fixture();
    if (reason === 'missing matchup') current.matchupId = '';
    else if (reason === 'missing entry') run.entered = false;
    else if (reason === 'eliminated' || reason === 'champion') run.entrant.status = reason;
    else current.seat.state = reason;
    render(<TriviaSeatReminder userId="u1" />);
    await advance();
    expect(seat()).toBeNull();
  });
});

describe('The rotating Smarter.Poker ad under Club Promotions', () => {
  const shown = () => screen.getByTestId('smarter-poker-ad').getAttribute('data-ad');

  it('shows every feature once before any repeats, one per lobby visit', () => {
    const order = SMARTER_POKER_ADS.map((ad) => ad.id);
    expect(order).toEqual([
      'daily-trivia',
      'magazine',
      'poker-near-me',
      'training-games',
      'bankroll-manager',
      'personal-assistant',
      'breaking-news',
      'social-media',
      'video-library',
    ]);
    window.localStorage.setItem(SMARTER_POKER_AD_KEY, 'video-library');
    expect([...order, order[0]].map(() => nextSmarterPokerAd().id)).toEqual([...order, order[0]]);
  });

  it('moves on when the lobby is opened again and when Back restores it, and links straight to the page', () => {
    window.localStorage.setItem(SMARTER_POKER_AD_KEY, 'daily-trivia');
    const first = render(<SmarterPokerAd userId={null} />);
    expect(shown()).toBe('magazine');
    const link = screen.getByRole('link', { name: /Poker Magazine/ });
    expect(link.getAttribute('href')).toBe(location.origin + '/hub/magazine/2026-12');
    expect(link.getAttribute('target')).toBeNull();
    first.unmount();

    render(<SmarterPokerAd userId={null} />);
    expect(shown()).toBe('poker-near-me');
    act(() => {
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
    });
    expect(shown()).toBe('poker-near-me');
    act(() => {
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    });
    expect(shown()).toBe('training-games');
  });

  it('opens beside live tables in its own browser tab, and moves on at the return', () => {
    window.localStorage.setItem(SMARTER_POKER_AD_KEY, 'breaking-news');
    render(
      <InTabLobbyContext.Provider value={{ openTournament: () => false }}>
        <SmarterPokerAd userId={null} />
      </InTabLobbyContext.Provider>
    );
    const link = screen.getByTestId('smarter-poker-ad');
    expect(shown()).toBe('social-media');
    expect(link.getAttribute('target')).toBe('_blank');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(shown()).toBe('social-media');
    link.addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(link);
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(shown()).toBe('video-library');
  });
});
