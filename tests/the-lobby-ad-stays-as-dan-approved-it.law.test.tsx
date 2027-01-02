/**
 * LAW: THE LOBBY'S ROTATING AD STAYS AS DAN APPROVED IT (2027-01-01).
 * Each pin is something that went wrong that day, or the thing he asked for.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SmarterPokerAd from '../src/components/lobby/SmarterPokerAd';
import { InTabLobbyContext } from '../src/context/InTabLobbyContext';
import { masterBus } from '../src/core/MasterBus';
import { AdService } from '../src/services/AdService';
import {
  forgetSmarterPokerAdsForTests,
  LOBBY_ADS_KEY,
  nextSmarterPokerAd,
  SMARTER_POKER_AD_KEY,
  SMARTER_POKER_ADS,
  WITHOUT_A_LIST,
  smarterPokerAdsFor,
} from '../src/lib/smarterPokerAds';

const db = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    rpc: db.rpc,
    from: db.from,
    auth: { getSession: async () => ({ data: { session: { user: { id: 'me' } } }, error: null }) },
  },
}));
const native = vi.hoisted(() => ({ leaveForHub: vi.fn(), on: false }));
vi.mock('../src/lib/openExternal', () => ({ leaveForHub: native.leaveForHub }));
vi.mock('../src/lib/appBase', async (original) => {
  const real = await original<typeof import('../src/lib/appBase')>();
  return {
    ...real,
    get IS_NATIVE_BUILD() {
      return native.on;
    },
    isNativePlatform: () => native.on,
  };
});

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const ART = 'src/assets/smarter-poker-ads';
/** Dan's own nine pictures (2027-01-01 11:00 Chicago, at the size he asked for), the five drawn to match, and the December cover. The line under each title is printed by the lobby. */
const APPROVED: Record<string, string> = {
  'bankroll-manager.webp': 'b66268e6f95a2a4ed8b952a92d565e2a8eb33737c30a3c0a580a3d4ed2a18fb3',
  'breaking-news.webp': 'fd2308c55f25515878bbfef076c03b98b33f9d363a5dcb8f20fd3a25a4cb3948',
  'club-commander.webp': '512008ed339a04c5d0274e759d5e1ea45714f72f1cb680c590a3f5f3d30e79b9',
  'daily-trivia.webp': 'a36d1eb85ae02f1c59a13ab034b9fb903adeebf53173839513c3cebabbaa864a',
  'diamond-store.webp': 'e843c99ae7aa1428aeac3aeb37c26bdf8de031d7b7eb131d72a9fd8766fb80d7',
  'home-games.webp': 'ce18df26dc965f1f3dfb3d21f56fdf087652f86649da07fa87a541425bb04fe2',
  'magazine-cover.webp': 'ac89bd526f8757406c2e17ed2309677ff293f01a5d75ce560d1e4a46b86bc805',
  'magazine.webp': 'f5f42004a9e41a5ae691e806ee4ee329b30c8fed7ed6d5eb804c923939b410ba',
  'personal-assistant.webp': '5d6a2cd686c495a5956ea455c3d35431627151c584ed6e0b958d9a06d4a1554a',
  'poker-academy.webp': '2a6f87704e5e24ae81b2cbd919cdb32c733ea97ce92a2bca23858e07b0ced9f2',
  'poker-near-me.webp': 'db4b81d61a90e04d5dd6129224c70acef51161f581ed86815f830df6651159c0',
  'preflop-charts.webp': 'bc7b0e00ad5f33683195d7adad7fa176025bb3d7ef54fd3d1ec2247c6ba063d3',
  'social-media.webp': '94a615afc5a3aa33da39b6c17468d0ec69dfd3a8b4ca3d453129580a5b039dc9',
  'training-games.webp': '02a93d37a115ad6774e97df8a5f65d9ac69dcaee5ca3122ccb036d4c44eeeb20',
  'video-library.webp': 'ec74da3b7ccf49ee078e9893c6b36430d20fb268146e9845493df6900748bbd8',
};
const PAGES = [
  ['daily-trivia', '/hub/trivia/daily'],
  ['magazine', '/hub/magazine/2026-12?view=reader'],
  ['poker-near-me', '/hub/poker-near-me/lobby'],
  ['training-games', '/hub/training'],
  ['bankroll-manager', '/hub/bankroll-manager'],
  ['personal-assistant', '/hub/personal-assistant'],
  ['breaking-news', '/hub/news'],
  ['social-media', '/hub/social-media'],
  ['video-library', '/hub/video-library'],
  ['poker-academy', '/hub/training/academy'],
  ['preflop-charts', '/hub/preflop-charts'],
  ['home-games', '/hub/home-games'],
  ['club-commander', '/hub/commander'],
  ['diamond-store', '/hub/diamond-store'],
];
const LAST = PAGES[PAGES.length - 1][0];

const ad = () => screen.getByTestId('smarter-poker-ad');
/** A player whose live list holds all fourteen, and who last saw `id`. */
const after = (id: string) => {
  window.sessionStorage.clear();
  keep(PAGES.map(([page]) => row(page)));
  const ids = PAGES.map(([page]) => page);
  window.localStorage.setItem(SMARTER_POKER_AD_KEY, ids.slice(0, ids.indexOf(id) + 1).join(','));
};
const restore = (persisted: boolean) =>
  act(() => void window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted })));

/** A row as fn_lobby_ads returns it. */
const row = (id: string, extra = {}) => ({
  id: `ad-${id}`,
  key: `feature_${id.replace(/-/g, '_')}`,
  title: id,
  words: null,
  line: null,
  path: PAGES.find(([page]) => page === id)?.[1] ?? '/hub/news',
  image: null,
  issue: null,
  cover: null,
  used: false,
  ...extra,
});
const keep = (rows: unknown[], at = Date.now(), userId = 'me') => {
  window.localStorage.setItem(LOBBY_ADS_KEY, JSON.stringify({ userId, at, rows }));
  forgetSmarterPokerAdsForTests();
};

beforeEach(() => {
  forgetSmarterPokerAdsForTests();
  db.rpc.mockResolvedValue({ data: [], error: null });
  db.from.mockReturnValue({ insert: async () => ({ error: null }) });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  native.on = false;
  native.leaveForHub.mockReset();
  delete document.body.dataset.caLiveTables;
  db.rpc.mockReset();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('what the ad shows', () => {
  it('carries every feature, Trivia first, each opening its own page', () => {
    expect(SMARTER_POKER_ADS.map((entry) => [entry.id, entry.path])).toEqual(PAGES);
  });

  it('shows Poker Near Me alone until the live list says otherwise', () => {
    // Dan, January 1, 2027: "only have the Poker Near Me ad displayed", until further notice.
    window.localStorage.setItem(
      'ca.lobby.smarter-poker-ads',
      JSON.stringify({ userId: 'me', at: Date.now(), rows: [row('daily-trivia')] })
    );
    for (const user of [null, 'me'])
      expect([1, 2, 3].map(() => nextSmarterPokerAd(user).id)).toEqual(
        Array(3).fill('poker-near-me')
      );
    keep([row('poker-near-me', { used: true })]);
    expect([1, 2, 3].map(() => nextSmarterPokerAd('me').id)).toEqual(
      Array(3).fill('poker-near-me')
    );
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
      /<ClubJackpotAmount [^>]*\/>\s*\)\}\s*<\/button>\s*\)\}\s*<SmarterPokerAd userId=\{currentUserId\} clubId=\{resolvedClubId\} \/>/
    );
    const css = read('src/components/lobby/SmarterPokerAd.css');
    expect(css.match(/aspect-ratio: [^;]+/g)).toEqual(['aspect-ratio: 8 / 1']);
    expect(css.slice(0, css.indexOf('}'))).toMatch(/\bwidth: 100%/);
    expect(css.slice(0, css.indexOf('}'))).not.toMatch(/max-width|margin|justify-self/);
    expect(css).not.toMatch(/animation|@keyframes|::after|::before|object-fit: cover/);
  });

  it('is there when Trivia cannot be read, and has nothing that closes it', async () => {
    after(LAST);
    const fetched = vi.fn().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', fetched);
    render(<SmarterPokerAd userId="me" />);
    await vi.waitFor(() => expect(fetched).toHaveBeenCalled());
    expect(ad().getAttribute('data-ad')).toBe('daily-trivia');
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('when it changes', () => {
  it('shows every feature once before any repeats, one per visit', () => {
    after(LAST);
    const ids = PAGES.map(([id]) => id);
    expect([...ids, ids[0]].map(() => nextSmarterPokerAd('me').id)).toEqual([...ids, ids[0]]);
  });

  it('still takes turns when the device refuses storage', () => {
    after(LAST);
    smarterPokerAdsFor('me'); // Read into this page before storage goes away.
    const refuse = () => {
      throw new Error('refused');
    };
    vi.stubGlobal('localStorage', { getItem: refuse, setItem: refuse });
    vi.stubGlobal('sessionStorage', { getItem: refuse, setItem: refuse });
    const first = nextSmarterPokerAd('me').id;
    expect(nextSmarterPokerAd('me').id).not.toBe(first);
  });

  it('skips nobody when a tapped ad moves among the ones already tried', () => {
    // Seen on a real iPhone: opening Poker Near Me jumped past every ad not tried yet.
    const ids = ['poker-near-me', 'breaking-news', 'home-games', 'daily-trivia', 'social-media'];
    const used = new Set(['daily-trivia', 'social-media']);
    const shown = ids.map(() => {
      const held = window.sessionStorage.getItem(SMARTER_POKER_AD_KEY);
      keep(ids.map((id) => row(id, { used: used.has(id) })));
      if (held) window.sessionStorage.setItem(SMARTER_POKER_AD_KEY, held);
      const { id } = nextSmarterPokerAd('me');
      used.add(id); // The player opens each one.
      return id;
    });
    expect(shown).toEqual(ids);
    expect(nextSmarterPokerAd('me').id).not.toBe('social-media');
  });

  it('stays on the same ad when the app restarts itself, and moves on at a real reload', () => {
    after('poker-near-me');
    forgetSmarterPokerAdsForTests();
    expect(nextSmarterPokerAd('me').id).toBe('training-games');
    // Seen on a real iPhone: the shared memory was old, and the restart changed the ad mid-tap.
    window.localStorage.setItem(SMARTER_POKER_AD_KEY, 'daily-trivia');
    window.history.replaceState(null, '', `/?_cb=${Date.now()}`);
    forgetSmarterPokerAdsForTests();
    expect(nextSmarterPokerAd('me').id).toBe('training-games');
    expect(nextSmarterPokerAd('me').id).toBe('bankroll-manager');
    window.history.replaceState(null, '', `/?_cb=${Date.now() - 60_000}`);
    forgetSmarterPokerAdsForTests();
    expect(nextSmarterPokerAd('me').id).toBe('personal-assistant');
  });

  it('moves on when the lobby opens again and when Back restores it, never while looking', () => {
    after('magazine');
    const visit = render(<SmarterPokerAd userId="me" />);
    expect(ad().getAttribute('data-ad')).toBe('poker-near-me');
    expect(ad().getAttribute('href')).toBe(location.origin + '/hub/poker-near-me/lobby');
    expect(ad().getAttribute('target')).toBeNull();
    visit.unmount();
    render(<SmarterPokerAd userId="me" />);
    expect(ad().getAttribute('data-ad')).toBe('training-games');
    restore(false);
    expect(ad().getAttribute('data-ad')).toBe('training-games');
    restore(true);
    expect(ad().getAttribute('data-ad')).toBe('bankroll-manager');
  });

  it('shows what this player has not tried first, then the rest', () => {
    keep([row('daily-trivia', { used: true }), row('magazine'), row('home-games')]);
    expect(smarterPokerAdsFor('me').map((entry) => entry.id)).toEqual([
      'magazine',
      'home-games',
      'daily-trivia',
    ]);
    // Somebody else on this device gets their own list, never this one.
    expect(smarterPokerAdsFor('another')).toBe(WITHOUT_A_LIST);
  });
});

describe('a tap never closes what is running', () => {
  const tap = () => {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    // jsdom cannot change page: stop it after the ad has decided.
    window.addEventListener('click', (e) => e.preventDefault(), { once: true });
    let kept = false;
    const stop = event.preventDefault.bind(event);
    event.preventDefault = () => {
      kept = true;
      stop();
    };
    act(() => void ad().querySelector('img')!.dispatchEvent(event));
    return kept;
  };

  it('opens in the lobby tab on screen, and names the club to come back to', () => {
    after('breaking-news');
    const openHub = vi.fn(() => true);
    render(
      <InTabLobbyContext.Provider value={{ openHub, openTournament: () => false, goBack: vi.fn() }}>
        <SmarterPokerAd userId="me" clubId="club-1" />
      </InTabLobbyContext.Provider>
    );
    tap();
    expect(openHub).toHaveBeenCalledWith('/hub/social-media?backToClub=club-1');
  });

  it('opens beside live tables when it is not in a lobby tab', () => {
    after('breaking-news');
    document.body.dataset.caLiveTables = '2';
    const emit = vi.spyOn(masterBus, 'emit').mockImplementation(() => undefined as never);
    const onOpen = vi.fn();
    render(<SmarterPokerAd userId="me" onOpen={onOpen} />);
    tap();
    expect(emit).toHaveBeenCalledWith('OPEN_HUB_TAB', { path: '/hub/social-media' });
    expect(onOpen).toHaveBeenCalled();
  });

  it('opens over the phone app, which stays where it was', () => {
    native.on = true;
    after('breaking-news');
    render(<SmarterPokerAd userId="me" />);
    tap();
    expect(native.leaveForHub).toHaveBeenCalledWith('/hub/social-media');
  });
});

describe('every view and tap is counted', () => {
  it('counts the ad on screen once it knows its row, and a tap before the page leaves', async () => {
    after('breaking-news');
    db.rpc.mockResolvedValue({ data: [row('social-media')], error: null });
    const seen = vi.spyOn(AdService, 'logImpression').mockImplementation(() => undefined);
    const tapped = vi.spyOn(AdService, 'logLeavingClick').mockImplementation(() => undefined);
    render(<SmarterPokerAd userId="me" clubId="club-1" />);
    await vi.waitFor(() =>
      expect(seen).toHaveBeenCalledWith({ adId: 'ad-social-media' }, 'lobby_feature', 'club-1')
    );
    ad().addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(ad());
    expect(tapped).toHaveBeenCalledWith(
      { adId: 'ad-social-media' },
      'lobby_feature',
      'me',
      'club-1'
    );
  });

  it('sends the tap in a request the page change cannot cancel', () => {
    expect(read('src/services/AdService.ts')).toMatch(
      /logLeavingClick[\s\S]*?rest\/v1\/ad_event[\s\S]*?keepalive: true/
    );
  });
});

describe('what each ad says is current', () => {
  const only = (id: string, extra: object, at?: number) => {
    keep([row(id, extra)], at);
    return smarterPokerAdsFor('me')[0];
  };

  it('prints a live line while it is fresh and its usual one afterwards', () => {
    const line = { line: 'big news \u2014 a winner' };
    expect(only('breaking-news', line).line).toBe('Big News - A Winner');
    expect(only('breaking-news', line, Date.now() - 4 * 3600_000).line).toBe(
      'Follow The Poker World'
    );
  });

  it('follows the newest magazine issue, and drops a cover that will not load', () => {
    const january = {
      issue: '2027-01',
      path: '/hub/magazine/2027-01',
      cover: 'https://smarter.poker/january.jpg',
    };
    keep([row('magazine', january)]);
    render(<SmarterPokerAd userId="me" />);
    expect(ad().getAttribute('href')).toBe(location.origin + '/hub/magazine/2027-01?view=reader');
    expect(ad().getAttribute('aria-label')).toBe('Magazine: Read The January Issue');
    fireEvent.error(ad().querySelector('.smarter-poker-ad__cover')!);
    expect(ad().querySelector('.smarter-poker-ad__cover')).toBeNull();
    expect(ad().textContent).toBe('Read The January Issue');
  });

  it.each([null, '2027-13'])('keeps the built-in December ad when the issue is %s', (issue) => {
    const entry = only('magazine', { issue, path: '/hub/magazine' });
    expect([entry.path, entry.line]).toEqual([
      '/hub/magazine/2026-12?view=reader',
      'Read The December Issue',
    ]);
  });

  it('shows a picture staff uploaded without printing over it, and never one from elsewhere', () => {
    keep([row('winter', { image: '/ad-creatives/house/winter.webp', words: 'Winter Series' })]);
    render(<SmarterPokerAd userId="me" />);
    expect(ad().querySelector('img')!.getAttribute('src')).toBe(
      location.origin + '/ad-creatives/house/winter.webp'
    );
    expect(ad().textContent).toBe('');
    keep([row('winter', { image: 'https://elsewhere.example/x.webp' })]);
    expect(smarterPokerAdsFor('me')).toBe(WITHOUT_A_LIST);
  });

  it('never opens a page outside the World Hub', () => {
    expect(only('home-games', { path: '//elsewhere.example' }).path).toBe('/hub/home-games');
  });

  it('keeps the ad on screen when the list cannot be read', async () => {
    db.rpc.mockResolvedValue({ data: null, error: { message: 'down' } });
    render(<SmarterPokerAd userId="me" />);
    await vi.waitFor(() => expect(db.rpc).toHaveBeenCalledWith('fn_lobby_ads'));
    expect(ad().getAttribute('data-ad')).toBe('poker-near-me');
  });
});

describe('where else it shows', () => {
  it('is on the session result and on the card of a knocked-out player', () => {
    expect(read('src/components/session/SessionSummaryHost.tsx')).toMatch(
      /<SmarterPokerAd [^>]*onOpen=\{close\}/
    );
    const card = read('src/components/tournament/TournamentRankingCard.tsx');
    expect(card.match(/knockedOut && \(\s*<SmarterPokerAd/g)).toHaveLength(2);
  });
});
