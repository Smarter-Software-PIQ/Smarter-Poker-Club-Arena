/**
 * LAW: THE LOBBY'S ROTATING AD STAYS AS DAN APPROVED IT (2027-01-01).
 * Each pin is something that went wrong that day, or the thing he asked for.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SmarterPokerAd from '../src/components/lobby/SmarterPokerAd';
import { InTabLobbyContext } from '../src/context/InTabLobbyContext';
import {
  forgetSmarterPokerAdsForTests,
  nextSmarterPokerAd,
  SMARTER_POKER_AD_KEY,
  SMARTER_POKER_ADS,
} from '../src/lib/smarterPokerAds';

const magazine = vi.hoisted(() => ({ answer: vi.fn() }));
vi.mock('../src/lib/supabase', () => {
  const query: Record<string, unknown> = {};
  for (const step of ['select', 'eq', 'order', 'limit']) query[step] = () => query;
  query.maybeSingle = () => magazine.answer();
  return { supabase: { from: () => query } };
});

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const ART = 'src/assets/smarter-poker-ads';
/** Dan's own pictures, sent 2027-01-01 11:00 Chicago, at the size he asked for at 11:18. */
const APPROVED: Record<string, string> = {
  'bankroll-manager.webp': '9a3804aefc06010552eb8348c624146a3a05b75a048d9e9052ab6c0499e36a94',
  'breaking-news.webp': '765b6f2fa7ce4a9c21571576b2b9955b3198396d21bf354dd9f3c3b628373dbc',
  'daily-trivia.webp': 'd533617d39f2103517336763ebbb5dec55c99439750401e01715cf2654d9eaf5',
  'magazine-later.webp': '0fe263458a6451ba7d8cd5347c22b064ab66534508ec4d14a9f58c818a409c4f',
  'magazine.webp': '0612d341ad003355bae87724517238b418d8c60564d663968cfaf1b989155d9c',
  'personal-assistant.webp': '9bc3fdc63cfad09ae18ba83d5d40d31e35e99130deca2e27ea1cdfed94d905c7',
  'poker-near-me.webp': '4e37f60f6cb395f59ffa4c819983f70d65f93a86c894551dd8ce5b02c9d591b1',
  'social-media.webp': '88dae3e5cf127bb3c4550a50b95991816e5c1ab0a5101eb904ed0ff99f387aa5',
  'training-games.webp': 'f6f5afdbaed4c673830467cba7e8973d892580f45d93e65c916ce688975f3b8b',
  'video-library.webp': '140ac891c7a35a8a3bef9156b4d8554e7a50d795d6546059aeb343f7b8279ae4',
};
const PAGES = [
  ['daily-trivia', '/hub/trivia/daily'],
  ['magazine', '/hub/magazine/2026-12'],
  ['poker-near-me', '/hub/poker-near-me/lobby'],
  ['training-games', '/hub/training'],
  ['bankroll-manager', '/hub/bankroll-manager'],
  ['personal-assistant', '/hub/personal-assistant'],
  ['breaking-news', '/hub/news'],
  ['social-media', '/hub/social-media'],
  ['video-library', '/hub/video-library'],
];

const ad = () => screen.getByTestId('smarter-poker-ad');
const after = (id: string) => {
  window.sessionStorage.clear();
  window.localStorage.setItem(SMARTER_POKER_AD_KEY, id);
};
const restore = (persisted: boolean) =>
  act(() => void window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted })));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  magazine.answer.mockReset();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('what the ad shows', () => {
  it('carries the nine features, Trivia first, each opening its own page', () => {
    expect(SMARTER_POKER_ADS.map((entry) => [entry.id, entry.path])).toEqual(PAGES);
  });

  it('wears the approved pictures and no others', () => {
    const files = readdirSync(resolve(ROOT, ART)).sort();
    expect(files).toEqual(Object.keys(APPROVED).sort());
    for (const file of files) {
      const bytes = readFileSync(resolve(ROOT, ART, file));
      expect(createHash('sha256').update(bytes).digest('hex'), file).toBe(APPROVED[file]);
    }
  });

  it('sits right under the Bad Beat Jackpot, as long as the other frames, and nothing sweeps across it', () => {
    expect(read('src/pages/ClubHomePage.tsx')).toMatch(
      /<ClubJackpotAmount [^>]*\/>\s*\)\}\s*<\/button>\s*\)\}\s*<SmarterPokerAd /
    );
    const css = read('src/components/lobby/SmarterPokerAd.css');
    expect(css.match(/aspect-ratio: [^;]+/g)).toEqual(['aspect-ratio: 8 / 1']);
    expect(css.slice(0, css.indexOf('}'))).toMatch(/\bwidth: 100%/);
    expect(css.slice(0, css.indexOf('}'))).not.toMatch(/max-width|margin|justify-self/);
    expect(css).not.toMatch(/animation|@keyframes|::after|::before|object-fit: cover/);
  });

  it('is there when Trivia cannot be read, and has nothing that closes it', async () => {
    after('video-library');
    const fetched = vi.fn().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', fetched);
    render(<SmarterPokerAd userId={null} />);
    await vi.waitFor(() => expect(fetched).toHaveBeenCalled());
    expect(ad().getAttribute('data-ad')).toBe('daily-trivia');
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('when it changes', () => {
  it('shows every feature once before any repeats, one per visit', () => {
    after('video-library');
    const ids = PAGES.map(([id]) => id);
    expect([...ids, ids[0]].map(() => nextSmarterPokerAd().id)).toEqual([...ids, ids[0]]);
  });

  it('still takes turns when the device refuses storage', () => {
    const refuse = () => {
      throw new Error('refused');
    };
    vi.stubGlobal('localStorage', { getItem: refuse, setItem: refuse });
    vi.stubGlobal('sessionStorage', { getItem: refuse, setItem: refuse });
    const first = nextSmarterPokerAd().id;
    expect(nextSmarterPokerAd().id).not.toBe(first);
  });

  it('stays on the same ad when the app restarts itself, and moves on at a real reload', () => {
    after('poker-near-me');
    forgetSmarterPokerAdsForTests();
    expect(nextSmarterPokerAd().id).toBe('training-games');
    // Seen on a real iPhone: the shared memory was old, and the restart changed the ad mid-tap.
    window.localStorage.setItem(SMARTER_POKER_AD_KEY, 'daily-trivia');
    window.history.replaceState(null, '', `/?_cb=${Date.now()}`);
    forgetSmarterPokerAdsForTests();
    expect(nextSmarterPokerAd().id).toBe('training-games');
    expect(nextSmarterPokerAd().id).toBe('bankroll-manager');
    window.history.replaceState(null, '', `/?_cb=${Date.now() - 60_000}`);
    forgetSmarterPokerAdsForTests();
    expect(nextSmarterPokerAd().id).toBe('personal-assistant');
  });

  it('moves on when the lobby opens again and when Back restores it, never while looking', () => {
    after('magazine');
    const visit = render(<SmarterPokerAd userId={null} />);
    expect(ad().getAttribute('data-ad')).toBe('poker-near-me');
    expect(ad().getAttribute('href')).toBe(location.origin + '/hub/poker-near-me/lobby');
    expect(ad().getAttribute('target')).toBeNull();
    visit.unmount();
    render(<SmarterPokerAd userId={null} />);
    expect(ad().getAttribute('data-ad')).toBe('training-games');
    restore(false);
    expect(ad().getAttribute('data-ad')).toBe('training-games');
    restore(true);
    expect(ad().getAttribute('data-ad')).toBe('bankroll-manager');
  });

  it('opens its own browser tab beside live tables, and moves on at the return', () => {
    after('breaking-news');
    render(
      <InTabLobbyContext.Provider value={{ openTournament: () => false }}>
        <SmarterPokerAd userId={null} />
      </InTabLobbyContext.Provider>
    );
    expect(ad().getAttribute('target')).toBe('_blank');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(ad().getAttribute('data-ad')).toBe('social-media');
    ad().addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(ad());
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(ad().getAttribute('data-ad')).toBe('video-library');
  });
});

describe('the magazine ad follows the newest published issue', () => {
  const issue = (issue_period: string, extra = {}) => ({
    data: {
      slug: issue_period,
      issue_period,
      cover_image_url: 'https://smarter.poker/january.jpg',
      ...extra,
    },
    error: null,
  });
  async function open(answer: unknown) {
    magazine.answer.mockResolvedValue(answer);
    after('daily-trivia');
    render(<SmarterPokerAd userId={null} />);
    await act(async () => undefined);
  }

  it('shows and opens a later issue without a release', async () => {
    await open(issue('2027-01'));
    expect(ad().getAttribute('href')).toBe(location.origin + '/hub/magazine/2027-01');
    expect(ad().getAttribute('aria-label')).toBe('Poker Magazine: Read The January Issue');
    expect(ad().textContent).toBe('Read The January Issue');
    expect(ad().querySelector('.smarter-poker-ad__cover')?.getAttribute('src')).toBe(
      'https://smarter.poker/january.jpg'
    );
    fireEvent.error(ad().querySelector('.smarter-poker-ad__cover')!);
    expect(ad().querySelector('.smarter-poker-ad__cover')).toBeNull();
    expect(ad().textContent).toBe('Read The January Issue');
  });

  it.each([
    ['the painted issue is the newest', issue('2026-12')],
    ['nothing could be read', { data: null, error: { message: 'down' } }],
    ['the month is not one', issue('2027-13')],
  ])('keeps the painted issue when %s', async (_, answer) => {
    await open(answer);
    expect(ad().getAttribute('href')).toBe(location.origin + '/hub/magazine/2026-12');
    expect(ad().textContent).toBe('');
  });
});
