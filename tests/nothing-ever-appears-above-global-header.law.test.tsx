/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  LAW — NOTHING EVER APPEARS ABOVE THE GLOBAL HEADER (Dan 2026-12-15)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Owner direction (2026-12-15, with screenshot of an in-tab Club Lobby):
 * "why the fuck is the action bar above the global header?! nothing ever is
 * supposed to appear above the global header! ... this needs to be fixed now
 * and globally if this issue exists any where else."
 *
 * Whenever GlobalHeader is visible anywhere in Club Arena (AppLayout routes,
 * standalone HomePage, MultiTablePage Lobby / TournamentDetails tabs, or
 * MultiTablePage World Hub tabs), the vertical stack from viewport y = 0 is
 * strictly:
 *
 *   1. GlobalHeader (#global-header, y = 0, owns safe-area inset, publishes
 *      --ca-global-header-height)
 *   2. TournamentStartingTicker (.mtt-ticker, anchored to #global-header
 *      bottom, padding-top: 0, publishes --mtt-ticker-h)
 *   3. Action Bar (.multi-table-page__tab-bar-wrapper / TableTabBar, below
 *      the ticker, --sp-tabbar-inset: 0px)
 *   4. Page content (TakeSeatBar, lobby/tournament/hub/routed content)
 *
 * ROOT CAUSES PINNED HERE SO NONE CAN REGRESS:
 *   1. MultiTablePage previously rendered <GlobalHeader inTab={inTabLobbyNav} />
 *      INSIDE renderLobbyTab() (.multi-table-page__lobby-tab), BELOW both
 *      TournamentStartingTicker and .multi-table-page__tab-bar-wrapper.
 *   2. GlobalHeader previously dropped id="global-header", skipped
 *      --ca-global-header-height, and zeroed safe-area padding when inTab was
 *      set — causing TournamentStartingTicker to measure 0 and paint at y=0
 *      above both the action bar and the header.
 *   3. useTopChromeOffset disconnected its MutationObserver after the first
 *      #global-header sighting and only re-ran on routeKey changes, so
 *      switching between Table and Lobby/Hub tabs on the same /table/:id URL
 *      left headerBottom stale.
 *   4. HubFrame loaded World Hub pages with their own UniversalHeader inside
 *      the iframe below the action bar instead of sharing the hoisted y=0
 *      GlobalHeader and hiding the duplicate framed header.
 *   5. HomePage lacked an in-flow pinnedActionBarClearance slot below its
 *      GlobalHeader when a table or ticker was active.
 *   6. ConnectionStatusBar, NavigationProgress, and .multi-table-page__audio-unlock-bar
 *      painted fixed bars at top: 0 / 54px over GlobalHeader instead of below
 *      --ca-global-header-height / --ca-notice-top.
 *   7. GameLobbyPanel queried the removed in-tab header selector inside
 *      .multi-table-page__lobby-tab instead of the lobby tab's top edge.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { createRef } from 'react';
import { MemoryRouter } from 'react-router-dom';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { useTopChromeOffset } from '../src/components/tournament/useTopChromeOffset';
import { HubFrame, type HubFrameSwipeHandlers } from '../src/components/table/HubFrame';
import ConnectionStatusBar from '../src/components/ConnectionStatusBar';
import GlobalHeader from '../src/components/navigation/GlobalHeader';
import { masterBus } from '../src/core/MasterBus';
import { resolvePrerenderCssAssets } from '../scripts/prerender-public-routes.mjs';

type HappyWindow = Window & {
  happyDOM?: {
    settings: {
      disableIframePageLoading: boolean;
      navigation: { disableChildFrameNavigation: boolean; disableChildPageNavigation: boolean };
    };
  };
};

beforeEach(() => {
  const settings = (window as HappyWindow).happyDOM?.settings;
  if (settings) {
    settings.disableIframePageLoading = true;
    settings.navigation.disableChildFrameNavigation = true;
    settings.navigation.disableChildPageNavigation = true;
  }
});

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

const MULTI_TSX = read('src/pages/MultiTablePage.tsx');
const MULTI_CSS = stripComments(read('src/pages/MultiTablePage.css'));
const HEADER_TSX = read('src/components/navigation/GlobalHeader.tsx');
const HEADER_CSS = stripComments(read('src/components/navigation/GlobalHeader.module.css'));
const APP_LAYOUT_TSX = read('src/components/layouts/AppLayout.tsx');
const HOME_TSX = read('src/pages/HomePage.tsx');
const HOME_CSS = stripComments(read('src/pages/HomePage.module.css'));
const NAV_PROGRESS_CSS = stripComments(read('src/components/common/NavigationProgress.css'));
const CONN_BAR_TSX = read('src/components/ConnectionStatusBar.tsx');
const GAME_PANEL_TSX = read('src/components/lobby/GameLobbyPanel.tsx');
const STICKY_FILTERS_CSS = stripComments(read('src/components/lobby/StickyLobbyFilters.css'));

afterEach(() => {
  cleanup();
  document.querySelectorAll('#global-header').forEach((el) => el.remove());
  document.documentElement.style.removeProperty('--ca-global-header-height');
  vi.restoreAllMocks();
});

describe('LAW: GlobalHeader always owns y=0 and sits above the action bar and ticker', () => {
  it('MultiTablePage hoists GlobalHeader ONCE above .multi-table-page__tab-bar-wrapper and never inside renderLobbyTab', () => {
    const code = stripComments(MULTI_TSX);
    // Exactly one <GlobalHeader mount in MultiTablePage
    const matches = code.match(/<GlobalHeader\b/g) ?? [];
    expect(matches).toHaveLength(1);

    // Never inside renderLobbyTab
    const renderLobbyStart = code.indexOf('const renderLobbyTab =');
    const renderLobbyEnd = code.indexOf('useEffect(() => {', renderLobbyStart);
    expect(renderLobbyStart).toBeGreaterThan(-1);
    expect(renderLobbyEnd).toBeGreaterThan(renderLobbyStart);
    expect(code.slice(renderLobbyStart, renderLobbyEnd)).not.toContain('<GlobalHeader');

    // Inside .multi-table-page, GlobalHeader precedes the in-flow tab-bar wrapper
    const shellStart = code.indexOf('<div className="multi-table-page"');
    expect(shellStart).toBeGreaterThan(-1);
    const shell = code.slice(shellStart);
    const headerAt = shell.indexOf('<GlobalHeader');
    const tabBarAt = shell.indexOf('multi-table-page__tab-bar-wrapper');
    expect(headerAt).toBeGreaterThan(-1);
    expect(tabBarAt).toBeGreaterThan(headerAt);

    // Shown for every page tab (Lobby and Hub), hidden on table felt and tile view
    expect(code).toMatch(
      /showInTabGlobalHeader\s*=\s*!hidden\s*&&\s*!isTileView\s*&&\s*Boolean\([^)]*isPageTab\(/
    );
    expect(shell).toContain('multi-table-page__tab-bar-wrapper--below-header');
  });

  it('MultiTablePage.css zeroes tab-bar safe-area inset below GlobalHeader and fixes audio-unlock & take-seat offsets', () => {
    expect(MULTI_CSS).toMatch(
      /\.multi-table-page__tab-bar-wrapper--below-header\s*\{[^}]*--sp-tabbar-inset:\s*0px/
    );
    expect(MULTI_CSS).toMatch(
      /\.multi-table-page__lobby-tab\s+\.multi-table-page__take-seat\s*\{[^}]*top:\s*0\b/
    );
    expect(MULTI_CSS).toMatch(
      /\.multi-table-page__audio-unlock-bar\s*\{[^}]*top:\s*var\(--ca-notice-top/
    );
    expect(MULTI_CSS).not.toMatch(/\.multi-table-page__audio-unlock-bar\s*\{[^}]*top:\s*54px/);
  });

  it('GlobalHeader always claims #global-header, publishes --ca-global-header-height + --sp-header-height, tracks visualViewport, and keeps safe-area clearance', () => {
    const code = stripComments(HEADER_TSX);
    expect(code).toContain('id="global-header"');
    expect(code).not.toContain("id={inTab ? undefined : 'global-header'}");
    expect(code).toContain("root.style.setProperty('--ca-global-header-height', height)");
    expect(code).toContain("root.style.setProperty('--sp-header-height', height)");
    expect(code).toContain('window.visualViewport');
    expect(code).toContain("new Event('ca-global-header-change')");
    expect(HEADER_CSS).toMatch(/\.header\s*\{[^}]*flex:\s*0 0 auto/);
    // No inTab zero-padding override that assumed an action bar sat above GlobalHeader
    expect(HEADER_CSS).not.toContain('.header.inTab');
  });

  it('AppLayout and HomePage both render GlobalHeader first, followed by pinnedActionBarClearance', () => {
    expect(APP_LAYOUT_TSX.indexOf('<GlobalHeader')).toBeGreaterThan(-1);
    expect(APP_LAYOUT_TSX.indexOf('<GlobalHeader')).toBeLessThan(
      APP_LAYOUT_TSX.indexOf('pinnedActionBarClearance')
    );
    expect(HOME_TSX.indexOf('<GlobalHeader')).toBeGreaterThan(-1);
    expect(HOME_TSX.indexOf('<GlobalHeader')).toBeLessThan(
      HOME_TSX.indexOf('pinnedActionBarClearance')
    );
    expect(HOME_CSS).toMatch(/\.pinnedActionBarClearance\s*\{[^}]*var\(--mtt-ticker-h,\s*0px\)/);
    expect(HOME_CSS).toMatch(
      /:global\(body\[data-ca-pinned-bar='1'\]\)\s+\.pinnedActionBarClearance\s*\{[^}]*var\(--ca-pinned-bar-offset,\s*48px\)/
    );
  });

  it('no fixed top status, offline, progress bar, version banner, or action-bar popover paints over GlobalHeader', () => {
    expect(CONN_BAR_TSX).toContain(
      "top: 'var(--ca-global-header-height, var(--ca-header-fallback, 0px))'"
    );
    expect(CONN_BAR_TSX).not.toMatch(/top:\s*0\b/);
    expect(NAV_PROGRESS_CSS).toMatch(
      /\.nav-progress\s*\{[^}]*top:\s*var\(--ca-global-header-height,\s*var\(--ca-header-fallback,\s*0px\)\)/
    );
    expect(HOME_CSS).toMatch(
      /\.offlineBanner\s*\{[^}]*top:\s*var\(--ca-global-header-height,\s*var\(--ca-header-fallback,\s*0px\)\)/
    );
    expect(HOME_CSS).not.toMatch(/@keyframes offlineSlideIn\s*\{[^}]*translateY\(-100%\)/);
    expect(MULTI_CSS).toMatch(/\.multi-table-page__quickjoin\s*\{[^}]*var\(--ca-notice-top/);
    expect(MULTI_CSS).toMatch(/\.multi-table-page__session-agg\s*\{[^}]*var\(--ca-notice-top/);
    expect(MULTI_CSS).toMatch(/\.multi-table-page__session-agg\s*\{[^}]*max-height:/);
    // Quick Join backdrop starts below GlobalHeader and layers strictly below GlobalHeader (390)
    expect(MULTI_CSS).toMatch(
      /\.multi-table-page__quickjoin-backdrop\s*\{[^}]*top:\s*var\(--ca-global-header-height/
    );
    expect(MULTI_CSS).toMatch(
      /\.multi-table-page__quickjoin-backdrop\s*\{[^}]*z-index:\s*var\(--ca-z-popover-backdrop,\s*385\)/
    );
    expect(MULTI_CSS).toMatch(
      /\.multi-table-page__quickjoin\s*\{[^}]*z-index:\s*var\(--ca-z-popover,\s*386\)/
    );
    // NewVersionBanner clears header, ticker, AND action bar (--ca-notice-bar-height)
    const versionBanner = readFileSync(
      join(ROOT, 'src/components/common/NewVersionBanner.tsx'),
      'utf8'
    );
    expect(versionBanner).toContain('--ca-notice-bar-height');
    expect(versionBanner).toContain('--ca-header-estimated-height');
  });

  it('canonical z-index scale and pre-hydration header fallback exist in design-tokens.css and globals.css', () => {
    const tokens = readFileSync(join(ROOT, 'src/styles/design-tokens.css'), 'utf8');
    const globals = readFileSync(join(ROOT, 'src/styles/globals.css'), 'utf8');
    const zVal = (name: string) => {
      const m = new RegExp(`${name}:\\s*(\\d+);`).exec(tokens);
      expect(m, `${name} token missing`).not.toBeNull();
      return Number(m![1]);
    };
    expect(zVal('--ca-z-action-bar')).toBeLessThan(zVal('--ca-z-popover-backdrop'));
    expect(zVal('--ca-z-popover-backdrop')).toBeLessThan(zVal('--ca-z-popover'));
    expect(zVal('--ca-z-popover')).toBeLessThan(zVal('--ca-z-global-header'));
    expect(zVal('--ca-z-global-header')).toBeLessThan(zVal('--ca-z-drawer'));
    expect(zVal('--ca-z-drawer')).toBeLessThan(zVal('--ca-z-wallet-desk'));
    expect(zVal('--ca-z-wallet-desk')).toBeLessThan(zVal('--ca-z-toast'));
    expect(tokens).toContain('--ca-header-estimated-height:');
    expect(globals).toContain('html:has(#global-header)');
    expect(globals).toMatch(/\.skip-link:focus\s*\{[^}]*var\(--ca-global-header-height/);
    expect(globals).toMatch(/#main-content\s*\{[^}]*scroll-margin-top:\s*var\(--ca-notice-top/);
  });

  it('TournamentStartingTicker suppresses duplicate strips in pop-out windows, labels announcements, and never translates over GlobalHeader', () => {
    const tickerTsx = readFileSync(
      join(ROOT, 'src/components/tournament/TournamentStartingTicker.tsx'),
      'utf8'
    );
    const railTsx = readFileSync(join(ROOT, 'src/components/tournament/TickerRail.tsx'), 'utf8');
    const tickerCss = readFileSync(
      join(ROOT, 'src/components/tournament/TournamentStartingTicker.css'),
      'utf8'
    );
    expect(tickerTsx).toMatch(/URLSearchParams\(location\.search\)\.get\('popout'\)\s*===\s*'1'/);
    expect(railTsx).toContain('aria-label="Tournament Announcements"');
    expect(tickerCss).not.toMatch(/@keyframes mttDrop\s*\{[^}]*translateY\(-100%\)/);
    expect(tickerCss).not.toMatch(/@keyframes mttLift\s*\{[^}]*translateY\(-100%\)/);
  });

  it('repo-wide guard: no new non-backdrop position:fixed top:0 bar exists anywhere in src/', () => {
    // Audited closed allowlist of intentional non-backdrop `position: fixed; top: 0`
    // declarations in src/ (e.g. felt-only overlays, full-height side drawers,
    // z-index: 0 background effects, and .mtt-ticker whose inline `top` is set
    // dynamically by useTopChromeOffset). Any NEW file adding `position: fixed;
    // top: 0` fails CI here immediately so nothing can ever paint over GlobalHeader.
    const ALLOWED_FIXED_TOP_ZERO = new Set([
      'src/components/gamification/ConfettiEffect.tsx',
      'src/components/navigation/HamburgerMenu.module.css',
      'src/components/table/ChipAnimation.module.css',
      'src/components/table/HandHistoryPanel.css',
      'src/components/table/TableMenu.css',
      'src/components/tournament/TournamentClock.css',
      'src/components/tournament/TournamentStartingTicker.css',
      'src/pages/HomePage.module.css',
      'src/pages/TablePage.css',
    ]);
    const walk = (dir: string, out: string[] = []): string[] => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full, out);
        else if (/\.(css|ts|tsx)$/.test(name)) out.push(full);
      }
      return out;
    };
    const violations: string[] = [];
    const blockRe = /\{[^{}]*\bposition\s*:\s*['"]?fixed['"]?[^{}]*\}/gs;
    const topZeroRe = /(?<![a-zA-Z0-9_-])top\s*:\s*(?:0(?:px)?\b|['"]0(?:px)?['"])/;
    for (const file of walk(join(ROOT, 'src'))) {
      const rel = relative(ROOT, file);
      if (ALLOWED_FIXED_TOP_ZERO.has(rel)) continue;
      const clean = stripComments(readFileSync(file, 'utf8'));
      let m: RegExpExecArray | null;
      while ((m = blockRe.exec(clean))) {
        const block = m[0];
        if (!topZeroRe.test(block)) continue;
        // Full-viewport overlays/modals (bottom: 0 / inset: 0 / height: 100%) or z-index <= 0 background layers
        if (
          /\bbottom\s*:\s*0|\binset\s*:\s*0|\bheight\s*:\s*100|z-?[iI]ndex\s*:\s*-?0\b/.test(block)
        )
          continue;
        violations.push(`${rel}: ${block.replace(/\s+/g, ' ').slice(0, 120)}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('GameLobbyPanel and StickyLobbyFilters align to the lobby tab below the hoisted chrome', () => {
    expect(GAME_PANEL_TSX).not.toContain('> [data-in-tab="true"]');
    expect(GAME_PANEL_TSX).toContain("'.multi-table-page__lobby-tab:not([data-lobby-held])'");
    expect(STICKY_FILTERS_CSS).toMatch(
      /\.multi-table-page__lobby-tab\s+\.club-home\s+\.lobby-sticky-filters\s*\{[^}]*top:\s*0\b/
    );
  });

  it('closed owner set: only AppLayout, HomePage, and MultiTablePage may render <GlobalHeader>', () => {
    const walk = (dir: string, out: string[] = []): string[] => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full, out);
        else if (/\.(tsx|jsx)$/.test(name)) out.push(full);
      }
      return out;
    };
    const owners = walk(join(ROOT, 'src'))
      .filter((p) => /<GlobalHeader\b/.test(stripComments(readFileSync(p, 'utf8'))))
      .map((p) => relative(ROOT, p))
      .sort();
    expect(owners).toEqual([
      'src/components/layouts/AppLayout.tsx',
      'src/pages/HomePage.tsx',
      'src/pages/MultiTablePage.tsx',
    ]);
  });
});

describe('RUNTIME PROOF: top-chrome sync, inTab GlobalHeader, HubFrame header dedupe, and ConnectionStatusBar', () => {
  it('useTopChromeOffset tracks #global-header across repeated mount/unmount cycles on the same /table/:id route', async () => {
    const { result } = renderHook(() => useTopChromeOffset('/table/same-table-id'));
    expect(result.current).toBe(0);

    // 1st mount: switch from Table tab to Lobby tab (same pathname)
    const header1 = document.createElement('header');
    header1.id = 'global-header';
    header1.getClientRects = () => [{ height: 84 }] as unknown as DOMRectList;
    header1.getBoundingClientRect = () => ({ top: 0, bottom: 84, height: 84 }) as DOMRect;
    await act(async () => {
      document.body.append(header1);
      window.dispatchEvent(new Event('ca-global-header-change'));
    });
    expect(result.current).toBe(84);

    // Unmount: switch back from Lobby tab to Table tab (same pathname)
    await act(async () => {
      header1.remove();
      window.dispatchEvent(new Event('ca-global-header-change'));
    });
    expect(result.current).toBe(0);

    // 2nd mount: open Lobby/Hub tab again on the exact same pathname (without event — pure MutationObserver)
    const header2 = document.createElement('header');
    header2.id = 'global-header';
    header2.getClientRects = () => [{ height: 92 }] as unknown as DOMRectList;
    header2.getBoundingClientRect = () => ({ top: 0, bottom: 92, height: 92 }) as DOMRect;
    await act(async () => {
      document.body.append(header2);
    });
    expect(result.current).toBe(92);

    // Unmount without custom event — pure MutationObserver still resets to 0
    await act(async () => {
      header2.remove();
    });
    expect(result.current).toBe(0);
  });

  it('GlobalHeader rendered with inTab drives useTopChromeOffset live across mount, unmount, and remount on the same /table/:id route', async () => {
    const mockNav = {
      getLobbyTabId: () => 'lobby:1',
      openTournament: () => true,
      openHub: () => true,
      goBack: () => {},
    };
    const origRect = HTMLElement.prototype.getBoundingClientRect;
    const origClientRects = HTMLElement.prototype.getClientRects;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      if (this.tagName === 'HEADER') {
        return {
          top: 0,
          bottom: 72,
          height: 72,
          width: 1024,
          left: 0,
          right: 1024,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect;
      }
      return origRect.call(this);
    });
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (
      this: HTMLElement
    ) {
      if (this.tagName === 'HEADER') {
        return [{ top: 0, bottom: 72, height: 72 }] as unknown as DOMRectList;
      }
      return origClientRects.call(this);
    });

    const { result } = renderHook(() => useTopChromeOffset('/table/same-table-id'));
    expect(result.current).toBe(0);

    const first = render(
      <MemoryRouter>
        <GlobalHeader inTab={mockNav} />
      </MemoryRouter>
    );
    await act(async () => {});

    expect(document.getElementById('global-header')).not.toBeNull();
    expect(document.documentElement.style.getPropertyValue('--ca-global-header-height')).toBe(
      '72px'
    );
    expect(document.documentElement.style.getPropertyValue('--sp-header-height')).toBe('72px');
    expect(result.current).toBe(72);

    await act(async () => {
      first.unmount();
    });
    expect(document.getElementById('global-header')).toBeNull();
    expect(document.documentElement.style.getPropertyValue('--ca-global-header-height')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--sp-header-height')).toBe('');
    expect(result.current).toBe(0);

    // Second open on the same route still syncs
    const second = render(
      <MemoryRouter>
        <GlobalHeader inTab={mockNav} />
      </MemoryRouter>
    );
    await act(async () => {});
    expect(result.current).toBe(72);

    await act(async () => {
      second.unmount();
    });
    expect(result.current).toBe(0);
  });

  it('HubFrame hides the duplicate framed World Hub UniversalHeader and zeroes --sp-header-height inside the iframe', () => {
    const swipe = createRef<HubFrameSwipeHandlers>() as React.RefObject<HubFrameSwipeHandlers>;
    (swipe as { current: HubFrameSwipeHandlers }).current = {
      start: vi.fn(),
      move: vi.fn(),
      end: vi.fn(),
      cancel: vi.fn(),
    };

    const { container } = render(
      <HubFrame
        tabId="hub:1"
        src="/hub/social"
        title="Social"
        active
        swipe={swipe}
        onLocationChange={vi.fn()}
        onClubArenaTarget={vi.fn()}
      />
    );
    const iframe = container.querySelector('iframe') as HTMLIFrameElement;
    const doc = document.implementation.createHTMLDocument('hub');
    Object.defineProperty(iframe, 'contentDocument', { value: doc, configurable: true });
    Object.defineProperty(iframe, 'contentWindow', {
      value: { location: { href: `${window.location.origin}/hub/social` } },
      configurable: true,
    });

    act(() => {
      iframe.dispatchEvent(new Event('load'));
    });

    const styleEl = doc.getElementById('ca-hub-frame-suppress-header');
    expect(iframe.getAttribute('data-ca-hub-frame')).toBe('true');
    expect(styleEl).not.toBeNull();
    expect(styleEl?.textContent).toContain('approved-global-header');
    expect(styleEl?.textContent).toContain('.approved-global-header__clearance');
    expect(styleEl?.textContent).toContain('display: none !important');
    expect(styleEl?.textContent).toContain('--sp-header-height: 0px !important');
    expect(doc.documentElement.style.getPropertyValue('--sp-header-height')).toBe('0px');
  });

  it('ConnectionStatusBar anchors below --ca-global-header-height rather than top: 0', () => {
    const handlers = new Map<string, (event: { payload: unknown }) => void>();
    vi.mocked(masterBus.subscribe).mockImplementation(((
      eventType: string,
      handler: (event: { payload: unknown }) => void
    ) => {
      handlers.set(eventType, handler);
      return () => handlers.delete(eventType);
    }) as typeof masterBus.subscribe);

    // happy-dom drops CSS var() on CSSStyleDeclaration.top; observe the exact
    // value React assigns to `style.top` on the rendered bar.
    const assignedTops: string[] = [];
    const topDescriptor = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, 'top');
    const topSpy = vi
      .spyOn(CSSStyleDeclaration.prototype, 'top', 'set')
      .mockImplementation(function (this: CSSStyleDeclaration, val: string) {
        assignedTops.push(val);
        topDescriptor?.set?.call(this, val);
      });

    try {
      const { container } = render(<ConnectionStatusBar />);
      const wsConnected = handlers.get('WS_CONNECTED');
      expect(wsConnected).toBeTypeOf('function');
      act(() => {
        wsConnected!({ payload: { url: 'wss://engine.smarter.poker' } });
      });
      const bar = container.querySelector('[role="status"]') as HTMLElement | null;
      expect(bar).not.toBeNull();
      expect(assignedTops).toContain(
        'var(--ca-global-header-height, var(--ca-header-fallback, 0px))'
      );
      expect(assignedTops).not.toContain('0px');
      expect(assignedTops).not.toContain('0');
    } finally {
      topSpy.mockRestore();
    }
  });

  it('resolvePrerenderCssAssets rewrites unhashed prerender CSS URLs (like chrome-readout.webp) to hashed dist assets or data URIs and refuses 404s', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ca-prerender-assets-'));
    try {
      const distDir = join(dir, 'dist');
      const prerenderDir = join(dir, 'dist-prerender');
      mkdirSync(join(distDir, 'assets'), { recursive: true });
      mkdirSync(join(prerenderDir, 'assets'), { recursive: true });
      writeFileSync(join(distDir, 'assets', 'chrome-readout-AbC123-v6.webp'), 'hashed-webp');
      writeFileSync(join(prerenderDir, 'assets', 'tiny-icon.webp'), 'RIFFtiny');

      const css = [
        '.a { background: url(/hub/club-arena/assets/chrome-readout.webp); }',
        '.b { background: url("/hub/club-arena/assets/tiny-icon.webp"); }',
      ].join('\n');
      const resolved = resolvePrerenderCssAssets(css, distDir, prerenderDir);
      expect(resolved).toContain('url(/hub/club-arena/assets/chrome-readout-AbC123-v6.webp)');
      expect(resolved).toContain('url("data:image/webp;base64,UklGRnRpbnk=")');

      expect(() =>
        resolvePrerenderCssAssets(
          '.c { background: url(/hub/club-arena/assets/missing-404.webp); }',
          distDir,
          prerenderDir
        )
      ).toThrow(/would 404 in production/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
