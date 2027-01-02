import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LiveWaitlistWarmupStrip from '../src/components/common/LiveWaitlistWarmupStrip';
import type { CreateClubRescueDefaults } from '../src/utils/rainoutRescue';

const h = vi.hoisted(() => ({
  userId: 'rescue-host-1',
  memberships: vi.fn(),
  ownedUnions: vi.fn(),
  createClub: vi.fn(),
  resolveCreationRequest: vi.fn(),
  checkNameAvailability: vi.fn(),
  getCreationEligibility: vi.fn(),
  completeOpening: vi.fn(),
  navigate: vi.fn(),
  lastModalRescueDefaults: null as CreateClubRescueDefaults | null | undefined,
  toast: { info: vi.fn(), error: vi.fn(), success: vi.fn(), warning: vi.fn() },
  bus: new Map<string, Set<(event: { payload: unknown }) => void>>(),
}));

vi.mock('../src/lib/supabase', () => ({
  getAuthUser: async () => ({ data: { user: { id: h.userId } }, error: null }),
  supabase: {
    rpc: vi.fn(async () => ({ data: [], error: null })),
    from: vi.fn(() => ({ select: () => ({ in: async () => ({ data: [], error: null }) }) })),
  },
}));
vi.mock('../src/services/ClubsService', () => ({
  ClubsService: {
    getUserMemberships: h.memberships,
    create: h.createClub,
    resolveCreationRequest: h.resolveCreationRequest,
    checkNameAvailability: h.checkNameAvailability,
    getCreationEligibility: h.getCreationEligibility,
  },
}));
vi.mock('../src/services/ClubQuickStartService', () => ({
  completeDefaultClubOpening: h.completeOpening,
}));
vi.mock('../src/services/UnionService', () => ({
  UnionService: { getOwnedUnions: h.ownedUnions },
}));
vi.mock('../src/services/ClubJoinService', () => ({
  ClubJoinService: { resumePending: async () => null },
}));
vi.mock('../src/services/ClubEntryTrustService', () => ({
  ClubEntryTrustService: {
    getFlags: async () => ({ create_club: true, find_player: true, join_club: true }),
    track: vi.fn(),
  },
}));
vi.mock('../src/services/ClubCardBackfill', () => ({ backfillClubCards: vi.fn() }));
vi.mock('../src/context/InTabLobbyContext', () => ({
  useAppNavigate: () => h.navigate,
  useInTabLobby: () => null,
}));
vi.mock('../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: h.userId }, isHydrating: false }),
}));
vi.mock('../src/core/MasterBus', () => {
  const subscribe = (key: string, callback: (event: { payload: unknown }) => void) => {
    const handlers = h.bus.get(key) ?? new Set();
    handlers.add(callback);
    h.bus.set(key, handlers);
    return () => handlers.delete(callback);
  };
  return { masterBus: { subscribe, subscribeDebounced: subscribe, emit: vi.fn() } };
});
vi.mock('../src/components/common/Toast', () => ({ useToast: () => h.toast }));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../src/utils/ChunkPreloader', () => ({ preloadRoute: vi.fn() }));
vi.mock('../src/services/HapticService', () => ({
  default: { light: vi.fn(), medium: vi.fn(), selection: vi.fn(), success: vi.fn() },
}));
vi.mock('../src/utils/playPremiumSfx', () => ({ playPremiumSfx: vi.fn() }));
vi.mock('../src/components/navigation/GlobalHeader', () => ({ default: () => null }));
vi.mock('../src/components/home/FloatingOrbs', () => ({ default: () => null }));
vi.mock('../src/components/home/CarouselSection', () => ({
  default: () => React.createElement('div', { 'data-testid': 'carousel-stub' }),
}));
vi.mock('../src/components/home/ClubContextMenu', () => ({ default: () => null }));
vi.mock('../src/components/modals/CreateClubModal', () => ({
  default: ({
    isOpen,
    onClose,
    rescueDefaults,
    onRescueClubCreated,
  }: {
    isOpen: boolean;
    onClose: () => void;
    rescueDefaults?: CreateClubRescueDefaults | null;
    onRescueClubCreated?: (
      receipt: import('../src/utils/rainoutRescue').CreatedRescueClubReceipt
    ) => void;
  }) => {
    h.lastModalRescueDefaults = rescueDefaults;
    return isOpen
      ? React.createElement(
          'div',
          {
            role: 'dialog',
            'aria-label': 'Create A Club',
            'data-rescue-club-name': rescueDefaults?.defaultClubName ?? '',
          },
          React.createElement(
            'button',
            { type: 'button', onClick: onClose },
            'Close Stub Create Modal'
          ),
          React.createElement(
            'button',
            {
              type: 'button',
              onClick: () => {
                onRescueClubCreated?.({
                  id: 'stub-warmup-id',
                  clubCode: '76543',
                  name: rescueDefaults?.defaultClubName ?? 'Warmup Club',
                  tableCode: rescueDefaults?.tableCode ?? null,
                  inviteUrl: 'https://smarter.poker/hub/club-arena?join=76543',
                  broadcastUrl: null,
                  ...(rescueDefaults?.mode ? { mode: rescueDefaults.mode } : {}),
                });
                onClose();
              },
            },
            'Emit Stub Receipt Without BroadcastUrl'
          )
        )
      : null;
  },
}));
vi.mock('../src/components/modals/FindPlayerModal', () => ({
  default: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? React.createElement('div', { role: 'dialog', 'aria-label': 'Find A Player' }) : null,
}));
vi.mock('../src/components/modals/JoinClubModal', () => ({
  default: ({
    isOpen,
    initialCode,
    initialRef,
  }: {
    isOpen: boolean;
    initialCode?: string;
    initialRef?: string;
  }) =>
    isOpen
      ? React.createElement('div', {
          role: 'dialog',
          'aria-label': 'Join A Club',
          'data-initial-code': initialCode ?? '',
          'data-initial-ref': initialRef ?? '',
        })
      : null,
}));
vi.mock('../src/components/daily-bonus/DailyBonusEntry', () => ({ default: () => null }));
vi.mock('../src/components/home/PendingInviteForward', () => ({ default: () => null }));

import HomePage, * as HomePageModule from '../src/pages/HomePage';
import {
  VALID_TABLE_CODE_RE,
  buildRainoutRescueClubDefaults,
  buildWorldHubRescueReturnUrl,
  hasExplicitArrivalIntent,
  parseRainoutRescueParams,
  stripRainoutRescueParams,
} from '../src/utils/rainoutRescue';

const ROOT = resolve(__dirname, '..');
const readRepo = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

function hexToHueAndSat(hex: string): { h: number; s: number } {
  const raw = hex.replace('#', '');
  const expanded =
    raw.length === 3
      ? raw
          .split('')
          .map((c) => c + c)
          .join('')
      : raw.slice(0, 6);
  const r = parseInt(expanded.slice(0, 2), 16) / 255;
  const g = parseInt(expanded.slice(2, 4), 16) / 255;
  const b = parseInt(expanded.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  if (d === 0) return { h: 0, s: 0 };
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let hue = 0;
  if (max === r) hue = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) hue = (b - r) / d + 2;
  else hue = (r - g) / d + 4;
  return { h: hue * 60, s };
}

function LocationProbe() {
  const location = useLocation();
  return React.createElement('output', { 'data-testid': 'location-search' }, location.search);
}

async function settle() {
  await act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
}

function mountHome(initialEntry: string) {
  return render(
    React.createElement(
      MemoryRouter,
      { initialEntries: [initialEntry] },
      React.createElement(HomePage),
      React.createElement(LocationProbe)
    )
  );
}

describe('parseRainoutRescueParams unit validation and sanitization', () => {
  it('keeps HomePage free of non-component value exports for React Fast Refresh', () => {
    expect(typeof HomePage).toBe('function');
    expect(Object.keys(HomePageModule)).toEqual(['default']);
    expect(typeof parseRainoutRescueParams).toBe('function');
  });

  it('activates only when rescue or rainout is 1 or true and rejects inactive states', () => {
    expect(parseRainoutRescueParams(new URLSearchParams('rescue=1')).active).toBe(true);
    expect(parseRainoutRescueParams(new URLSearchParams('rescue=true')).active).toBe(true);
    expect(parseRainoutRescueParams(new URLSearchParams('rescue=TRUE')).active).toBe(true);
    expect(parseRainoutRescueParams('?rainout=1&org=Austin+League')).toMatchObject({
      active: true,
      mode: 'rescue',
      arrivalMode: 'rescue',
      eventTitle: 'Austin League',
      suggestedClubName: 'Austin League Online Club',
    });
    expect(parseRainoutRescueParams(new URLSearchParams('rainout=true')).active).toBe(true);
    expect(hasExplicitArrivalIntent('?rainout=1&org=Austin+League')).toBe(true);
    expect(hasExplicitArrivalIntent('?rainout=0')).toBe(false);

    for (const inactive of [
      '',
      'rescue=0',
      'rescue=false',
      'rescue=2',
      'rescue=yes',
      'rainout=0',
      'rainout=false',
      'rainout=2',
      'rainout=yes',
      'table=HG-849201',
    ]) {
      expect(
        parseRainoutRescueParams(new URLSearchParams(inactive)).active,
        `expected ${inactive || '(empty)'} to be inactive`
      ).toBe(false);
    }
  });

  it('validates and uppercases 4..24 char alphanumeric and hyphen table codes matching World Hub /tv/[code] and /table-scan/[code]', () => {
    expect(VALID_TABLE_CODE_RE.source).toBe('^[A-Z0-9-]{4,24}$');
    expect(VALID_TABLE_CODE_RE.flags).toContain('i');
    expect(parseRainoutRescueParams(new URLSearchParams('rescue=1&table=atx9')).tableCode).toBe(
      'ATX9'
    );
    expect(parseRainoutRescueParams(new URLSearchParams('rescue=1&table=849201')).tableCode).toBe(
      '849201'
    );
    expect(parseRainoutRescueParams(new URLSearchParams('rescue=1&table=HG-1')).tableCode).toBe(
      'HG-1'
    );
    expect(parseRainoutRescueParams(new URLSearchParams('rescue=1&table=H-849201')).tableCode).toBe(
      'H-849201'
    );
    expect(
      parseRainoutRescueParams(new URLSearchParams('rescue=1&table=HG-849201')).tableCode
    ).toBe('HG-849201');
    expect(
      parseRainoutRescueParams(new URLSearchParams('rescue=1&table=hg-849201')).tableCode
    ).toBe('HG-849201');
    expect(
      parseRainoutRescueParams(new URLSearchParams('rescue=1&table=bl-austin99')).tableCode
    ).toBe('BL-AUSTIN99');
    expect(
      parseRainoutRescueParams(new URLSearchParams('rescue=1&table=CH-GALA2026')).tableCode
    ).toBe('CH-GALA2026');
    expect(parseRainoutRescueParams(new URLSearchParams('rescue=1&table=camp-101')).tableCode).toBe(
      'CAMP-101'
    );
    expect(
      parseRainoutRescueParams(new URLSearchParams('rescue=1&table=bl-atx-01')).tableCode
    ).toBe('BL-ATX-01');
    expect(
      parseRainoutRescueParams(new URLSearchParams('rescue=1&table=CH-GALA-26')).tableCode
    ).toBe('CH-GALA-26');
    expect(
      parseRainoutRescueParams(new URLSearchParams('rescue=1&table=circuit-atx')).tableCode
    ).toBe('CIRCUIT-ATX');
    expect(
      parseRainoutRescueParams(new URLSearchParams('rescue=1&table=abcd-1234567890123456'))
        .tableCode
    ).toBe('ABCD-1234567890123456');
    expect(
      parseRainoutRescueParams(new URLSearchParams('rescue=1&table=abcdefghijklmnopqrstuvwx'))
        .tableCode
    ).toBe('ABCDEFGHIJKLMNOPQRSTUVWX');
  });

  it('rejects XSS, injection, <4-char, underscore, >24-char, and malformed table codes as null', () => {
    const malformed = [
      '<script>alert(1)</script>',
      'HG-849201"><img src=x onerror=alert(1)>',
      'javascript:alert(1)',
      'A',
      'AB',
      'ABC',
      'ATX',
      'H-1',
      'ABCDEFGHIJKLMNOPQRSTUVWX1',
      'BL-AUSTIN-TEXAS-CHAMP-2026',
      'HG_849201',
      'BL_ATX_01',
      'ROOM_42',
      'HG-849 201',
      'HG-849201/evil',
      '',
    ];
    for (const bad of malformed) {
      const params = new URLSearchParams({ rescue: '1', table: bad });
      expect(
        parseRainoutRescueParams(params).tableCode,
        `expected table="${bad}" to sanitize to null`
      ).toBeNull();
    }
  });

  it('normalizes gameFormat across aliases including MIXED and defaults unknown values to NLH', () => {
    const cases: Array<[string, string]> = [
      ['NLH', 'NLH'],
      ['nlh', 'NLH'],
      ['holdem', 'NLH'],
      ['nlhe', 'NLH'],
      ["Hold'em", 'NLH'],
      ['PLO4', 'PLO4'],
      ['plo', 'PLO4'],
      ['omaha', 'PLO4'],
      ['PLO5', 'PLO5'],
      ['plo5', 'PLO5'],
      ['PLO6', 'PLO6'],
      ['plo6', 'PLO6'],
      ['MIXED', 'MIXED'],
      ['mixed', 'MIXED'],
      ['mixed-game', 'MIXED'],
      ['horse', 'MIXED'],
      ['MTT', 'MTT'],
      ['mtt', 'MTT'],
      ['tournament', 'MTT'],
      ['unknown', 'NLH'],
      ['<svg onload=alert(1)>', 'NLH'],
      ['', 'NLH'],
    ];
    for (const [raw, expected] of cases) {
      const params = new URLSearchParams({ rescue: '1', format: raw });
      expect(parseRainoutRescueParams(params).gameFormat).toBe(expected);
    }
    expect(parseRainoutRescueParams(new URLSearchParams('rescue=1')).gameFormat).toBe('NLH');
  });

  it('clamps expectedPlayers and playerCount to 2..200 and defaults missing or invalid inputs to 9', () => {
    expect(parseRainoutRescueParams(new URLSearchParams('rescue=1')).expectedPlayers).toBe(9);
    expect(parseRainoutRescueParams(new URLSearchParams('rescue=1')).playerCount).toBe(9);
    expect(parseRainoutRescueParams(new URLSearchParams('rescue=1&players=')).expectedPlayers).toBe(
      9
    );
    expect(
      parseRainoutRescueParams(new URLSearchParams('rescue=1&players=abc')).expectedPlayers
    ).toBe(9);
    expect(
      parseRainoutRescueParams(new URLSearchParams('rescue=1&players=9px')).expectedPlayers
    ).toBe(9);
    expect(
      parseRainoutRescueParams(new URLSearchParams('rescue=1&players=6')).expectedPlayers
    ).toBe(6);
    expect(parseRainoutRescueParams(new URLSearchParams('rescue=1&players=6')).playerCount).toBe(6);
    expect(
      parseRainoutRescueParams(new URLSearchParams('rescue=1&players=1')).expectedPlayers
    ).toBe(2);
    expect(
      parseRainoutRescueParams(new URLSearchParams('rescue=1&players=0')).expectedPlayers
    ).toBe(2);
    expect(
      parseRainoutRescueParams(new URLSearchParams('rescue=1&players=-12')).expectedPlayers
    ).toBe(2);
    expect(
      parseRainoutRescueParams(new URLSearchParams('rescue=1&players=200')).expectedPlayers
    ).toBe(200);
    expect(
      parseRainoutRescueParams(new URLSearchParams('rescue=1&players=450')).expectedPlayers
    ).toBe(200);
    expect(
      parseRainoutRescueParams(new URLSearchParams('rescue=1&players=14.8')).expectedPlayers
    ).toBe(14);
  });

  it('parses horses, auto=1, and title=... while rejecting XSS titles and stripping all rescue params', () => {
    const parsed = parseRainoutRescueParams(
      new URLSearchParams('rescue=1&horses=1&auto=1&title=Friday%20Night%20Poker')
    );
    expect(parsed.horsesEnabled).toBe(true);
    expect(parsed.fillWithHorses).toBe(true);
    expect(parsed.autoOpenModal).toBe(true);
    expect(parsed.eventTitle).toBe('Friday Night Poker');

    expect(
      parseRainoutRescueParams(new URLSearchParams('rescue=1&horses=true&auto=true')).autoOpenModal
    ).toBe(true);
    expect(
      parseRainoutRescueParams(new URLSearchParams('rescue=1&horses=0&auto=0')).autoOpenModal
    ).toBe(false);
    expect(parseRainoutRescueParams(new URLSearchParams('rescue=1')).autoOpenModal).toBe(false);
    expect(parseRainoutRescueParams(new URLSearchParams('rescue=1')).eventTitle).toBeNull();

    // Sanitizes XSS / script payloads on title
    expect(
      parseRainoutRescueParams(
        new URLSearchParams({ rescue: '1', title: '<script>alert(1)</script>' })
      ).eventTitle
    ).toBeNull();
    expect(
      parseRainoutRescueParams(new URLSearchParams({ rescue: '1', title: 'javascript:alert(1)' }))
        .eventTitle
    ).toBeNull();
    expect(
      parseRainoutRescueParams(
        new URLSearchParams({ rescue: '1', title: '  Austin   League \u2014 Week 4  ' })
      ).eventTitle
    ).toBe('Austin League - Week 4');

    const stripped = stripRainoutRescueParams(
      new URLSearchParams(
        'rescue=1&table=HG-849201&format=PLO4&players=8&horses=1&auto=1&title=Friday%20Game&utm_source=qr'
      )
    );
    expect(stripped.toString()).toBe('utm_source=qr');
  });
});

describe('buildRainoutRescueClubDefaults and buildWorldHubRescueReturnUrl helpers', () => {
  it('builds 30-char-safe club name and crisp description from eventTitle, tableCode, or generic fallback', () => {
    const withTitle = buildRainoutRescueClubDefaults({
      eventTitle: 'Friday Holdem',
      tableCode: 'HG-849201',
      gameFormat: 'NLH',
      playerCount: 9,
      fillWithHorses: true,
    });
    expect(withTitle.defaultClubName).toBe('Friday Holdem Online Club');
    expect(withTitle.defaultClubName.length).toBeLessThanOrEqual(30);
    expect(withTitle.recommendedVariantLabel).toBe("No-Limit Hold'em");
    expect(withTitle.gameFormat).toBe('NLH');
    expect(withTitle.playerCount).toBe(9);
    expect(withTitle.fillWithHorses).toBe(true);
    expect(withTitle.tableCode).toBe('HG-849201');
    expect(withTitle.defaultDescription).toContain('9-Max NLH');
    expect(withTitle.defaultDescription).toContain('AI Horses');
    expect(withTitle.defaultDescription.length).toBeLessThanOrEqual(180);

    const longTitle = buildRainoutRescueClubDefaults({
      eventTitle: 'Downtown Championship Super Deepstack Series',
      tableCode: 'BL-AUSTIN99',
      gameFormat: 'PLO5',
      playerCount: 6,
      fillWithHorses: false,
    });
    expect(longTitle.defaultClubName.endsWith(' Online Club')).toBe(true);
    expect(longTitle.defaultClubName.length).toBeLessThanOrEqual(30);
    expect(longTitle.recommendedVariantLabel).toBe('5-Card Pot-Limit Omaha');
    expect(longTitle.defaultDescription).toContain('6-Max PLO5');
    expect(longTitle.defaultDescription).not.toContain('AI Horses');

    const withTableOnly = buildRainoutRescueClubDefaults({
      tableCode: 'hg-849201',
      gameFormat: 'MIXED',
      playerCount: 8,
      fillWithHorses: true,
    });
    expect(withTableOnly.defaultClubName).toBe('Table HG-849201 Rescue Club');
    expect(withTableOnly.recommendedVariantLabel).toBe("Mixed Hold'em And Omaha");

    const generic = buildRainoutRescueClubDefaults({});
    expect(generic.defaultClubName).toBe('Rainout Rescue Poker Club');
    expect(generic.playerCount).toBe(9);
    expect(generic.fillWithHorses).toBe(false);
    expect(generic.tableCode).toBeNull();
  });

  it('builds World Hub /tv/<CODE>?rescueUrl=... or ?warmupUrl=...&mode=warmup broadcast return URLs and rejects invalid inputs', () => {
    const fullUrl = 'https://smarter.poker/hub/club-arena?join=54321';
    expect(buildWorldHubRescueReturnUrl('hg-849201', fullUrl)).toBe(
      `https://smarter.poker/tv/HG-849201?rescueUrl=${encodeURIComponent(fullUrl)}`
    );
    expect(buildWorldHubRescueReturnUrl('hg-849201', fullUrl, 'rescue')).toBe(
      `https://smarter.poker/tv/HG-849201?rescueUrl=${encodeURIComponent(fullUrl)}`
    );
    expect(buildWorldHubRescueReturnUrl('hg-849201', fullUrl, 'warmup')).toBe(
      `https://smarter.poker/tv/HG-849201?warmupUrl=${encodeURIComponent(fullUrl)}&mode=warmup`
    );
    expect(buildWorldHubRescueReturnUrl('bl-atx-01', 54321, 'warmup')).toBe(
      `https://smarter.poker/tv/BL-ATX-01?warmupUrl=${encodeURIComponent('https://smarter.poker/hub/club-arena?join=54321')}&mode=warmup`
    );

    expect(buildWorldHubRescueReturnUrl('BL-AUSTIN99', 54321)).toBe(
      `https://smarter.poker/tv/BL-AUSTIN99?rescueUrl=${encodeURIComponent('https://smarter.poker/hub/club-arena?join=54321')}`
    );

    expect(buildWorldHubRescueReturnUrl('CH-GALA2026', '/hub/club-arena/invite/54321')).toBe(
      `https://smarter.poker/tv/CH-GALA2026?rescueUrl=${encodeURIComponent('https://smarter.poker/hub/club-arena/invite/54321')}`
    );

    expect(buildWorldHubRescueReturnUrl('bl-atx-01', 54321)).toBe(
      `https://smarter.poker/tv/BL-ATX-01?rescueUrl=${encodeURIComponent('https://smarter.poker/hub/club-arena?join=54321')}`
    );
    expect(buildWorldHubRescueReturnUrl('CH-GALA-26', '/hub/club-arena/invite/gala-room')).toBe(
      `https://smarter.poker/tv/CH-GALA-26?rescueUrl=${encodeURIComponent('https://smarter.poker/hub/club-arena/invite/gala-room')}`
    );
    expect(buildWorldHubRescueReturnUrl('CIRCUIT-ATX', 654321)).toBe(
      `https://smarter.poker/tv/CIRCUIT-ATX?rescueUrl=${encodeURIComponent('https://smarter.poker/hub/club-arena?join=654321')}`
    );

    expect(buildWorldHubRescueReturnUrl(null, fullUrl)).toBeNull();
    expect(buildWorldHubRescueReturnUrl('<script>alert(1)</script>', fullUrl)).toBeNull();
    expect(buildWorldHubRescueReturnUrl('HG-849201', '')).toBeNull();
    expect(buildWorldHubRescueReturnUrl('HG-849201', 'javascript:alert(1)')).toBeNull();
    expect(buildWorldHubRescueReturnUrl('HG-849201', 'https://evil.example/phish')).toBeNull();
    expect(
      buildWorldHubRescueReturnUrl('HG-849201', 'http://smarter.poker/hub/club-arena?join=1')
    ).toBeNull();
    expect(buildWorldHubRescueReturnUrl('HG-849201', '//evil.example/phish')).toBeNull();
    expect(buildWorldHubRescueReturnUrl('HG-849201', '/api/admin/growth-leads')).toBeNull();
  });
});

describe('Rainout Rescue #SmarterDesign source contracts', () => {
  const homeTsx =
    readRepo('src/pages/HomePage.tsx') +
    '\n' +
    readRepo('src/components/modals/CreateClubRescuePanels.tsx');
  const homeCss = readRepo('src/pages/HomePage.module.css');
  const utilTs = readRepo('src/utils/rainoutRescue.ts');
  const modalTsx =
    readRepo('src/components/modals/CreateClubModal.tsx') +
    '\n' +
    readRepo('src/components/modals/CreateClubRescuePanels.tsx');
  const modalCss = readRepo('src/components/modals/CreateClubModal.module.css');

  const cssStart = homeCss.indexOf('.rainoutRescueBanner');
  const rescueCssSlice = cssStart >= 0 ? homeCss.slice(cssStart) : '';

  const tsxStart = homeTsx.indexOf('data-testid="rainout-rescue-banner"');
  const tsxEnd = tsxStart >= 0 ? homeTsx.indexOf('</section>', tsxStart) : -1;
  const rescueTsxSlice =
    tsxStart >= 0 && tsxEnd > tsxStart
      ? homeTsx.slice(Math.max(0, tsxStart - 120), tsxEnd + 20)
      : '';

  const modalCssStart = modalCss.indexOf('.rescuePresetStrip');
  const modalCssEnd = modalCss.indexOf('.hint');
  const modalRescueCssSlice =
    modalCssStart >= 0 && modalCssEnd > modalCssStart
      ? modalCss.slice(modalCssStart, modalCssEnd)
      : '';

  it('locks data-testid, Title Case copy, CTA labels, accessible dismiss control, and placement strictly below ClubEntryActionBar', () => {
    expect(homeTsx).toContain('data-testid="rainout-rescue-banner"');
    const actionBarIdx = homeTsx.indexOf('<ClubEntryActionBar');
    const bannerIdx = homeTsx.indexOf('data-testid="rainout-rescue-banner"');
    expect(actionBarIdx).toBeGreaterThan(0);
    expect(bannerIdx).toBeGreaterThan(actionBarIdx);
    expect(homeTsx).toContain('Rainout Rescue Ready');
    expect(homeTsx).toContain('Move Table ${activeBannerTableCode} Online In 60 Seconds');
    expect(homeTsx).toContain('Move Your Live Poker Night Online In 60 Seconds');
    expect(homeTsx).toContain('Format: ${rescueContext.gameFormat}');
    expect(homeTsx).toContain('Seats: ${rescueContext.expectedPlayers} Players');
    expect(homeTsx).toContain('AI Horse Seat-Fillers Ready');
    expect(homeTsx).toContain('Create Private Rescue Club');
    expect(homeTsx).toContain('Enter Existing Club Code');
    expect(homeTsx).toContain('aria-label="Dismiss Rainout Rescue Banner"');
    expect(modalTsx).toContain('data-testid="rainout-rescue-modal-preset"');
    expect(modalTsx).toContain('data-testid="rainout-rescue-one-tap-panel"');
    expect(modalTsx).toContain('data-testid="rainout-rescue-one-tap-launch"');
    expect(modalTsx).toContain('data-testid="rainout-rescue-auto-copied-badge"');
    expect(modalTsx).toContain(
      'By Tapping Instant Launch, You Agree To The Club Arena Organizer Terms & Fair-Play Rules.'
    );
    expect(modalTsx).toContain('1-Tap Instant Launch Warmup Club & Copy Invite Link');
    expect(modalTsx).toContain('1-Tap Instant Launch Online Table & Copy Invite Link');
    expect(modalTsx).toContain('Invite Link Copied Automatically');
    expect(modalTsx).toContain('data-testid="rainout-rescue-broadcast-return"');
    expect(modalTsx).toContain("from '../../lib/copyToClipboard'");
    expect(stripComments(modalTsx)).not.toMatch(/clipboard\s*\??\.\s*writeText\b/);
    expect(modalRescueCssSlice).toContain('min-height: 48px');
  });

  it('enforces zero em-dashes or en-dashes across rainoutRescue.ts, HomePage code, and Rainout Rescue CSS', () => {
    const dashPattern = /[\u2013\u2014]/;
    expect(utilTs).not.toMatch(dashPattern);
    expect(stripComments(homeTsx)).not.toMatch(dashPattern);
    expect(rescueTsxSlice).not.toMatch(dashPattern);
    expect(rescueCssSlice).not.toMatch(dashPattern);
    expect(modalRescueCssSlice).not.toMatch(dashPattern);
  });

  it('locks #SmarterDesign slate/cobalt/sky/emerald tokens and zero banned yellow/gold/amber/purple/pink colors', () => {
    expect(rescueCssSlice.length).toBeGreaterThan(200);
    expect(modalRescueCssSlice.length).toBeGreaterThan(200);
    expect(rescueCssSlice).toContain('#0b1324');
    expect(rescueCssSlice).toContain('rgba(15, 23, 42, 0.92)');
    expect(rescueCssSlice).toContain('#1d4ed8');
    expect(rescueCssSlice).toContain('#f8fafc');
    expect(rescueCssSlice).toContain('#38bdf8');
    expect(rescueCssSlice).toContain('#10b981');
    expect(rescueCssSlice).toContain('#060d1a');

    // HomePage.module.css house rule: zero :hover rules
    expect(stripComments(homeCss)).not.toContain(':hover');
    expect(stripComments(modalCss)).not.toContain(':hover');

    // Zero banned named colors or hex hues (yellow/gold/amber: 25..75 deg, purple/violet/pink/magenta: 260..345 deg)
    const bannedKeywords = /\b(yellow|gold|amber|purple|violet|pink|magenta|fuchsia)\b/i;
    expect(stripComments(rescueCssSlice)).not.toMatch(bannedKeywords);
    expect(stripComments(rescueTsxSlice)).not.toMatch(bannedKeywords);
    expect(stripComments(modalRescueCssSlice)).not.toMatch(bannedKeywords);

    const hexMatches = [
      ...(stripComments(rescueCssSlice).match(/#[0-9a-fA-F]{3,8}\b/g) ?? []),
      ...(stripComments(rescueTsxSlice).match(/#[0-9a-fA-F]{3,8}\b/g) ?? []),
      ...(stripComments(modalRescueCssSlice).match(/#[0-9a-fA-F]{3,8}\b/g) ?? []),
    ];
    expect(hexMatches.length).toBeGreaterThan(0);
    for (const hex of hexMatches) {
      const { h: hue, s } = hexToHueAndSat(hex);
      if (s < 0.15) continue; // neutral greys/slates
      const isYellowGoldAmber = hue >= 25 && hue <= 75;
      const isPurpleVioletPink = hue >= 260 && hue <= 345;
      expect(isYellowGoldAmber, `banned yellow/gold/amber hex ${hex} (hue ${hue.toFixed(1)})`).toBe(
        false
      );
      expect(
        isPurpleVioletPink,
        `banned purple/violet/pink hex ${hex} (hue ${hue.toFixed(1)})`
      ).toBe(false);
    }
  });
});

describe('CreateClubModal Rainout Rescue prefill and broadcast return link', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    h.resolveCreationRequest.mockResolvedValue(null);
    h.checkNameAvailability.mockResolvedValue(true);
    h.getCreationEligibility.mockResolvedValue({
      canCreate: true,
      membershipCount: 0,
      maxClubs: 4,
      remaining: 4,
    });
    h.completeOpening.mockResolvedValue(undefined);
  });

  afterEach(cleanup);

  it('prefills defaultClubName and defaultDescription, renders preset strip, preserves user edits, and surfaces broadcast link after creation', async () => {
    const actualModalModule = await vi.importActual<
      typeof import('../src/components/modals/CreateClubModal')
    >('../src/components/modals/CreateClubModal');
    const RealCreateClubModal = actualModalModule.default;

    const defaults = buildRainoutRescueClubDefaults({
      eventTitle: 'Friday Night',
      tableCode: 'HG-849201',
      gameFormat: 'PLO4',
      playerCount: 8,
      fillWithHorses: true,
    });

    h.createClub.mockResolvedValue({
      id: 'club-uuid-849',
      club_id: 54321,
      name: defaults.defaultClubName,
      slug: 'friday-night-online-club',
    });

    const onClose = vi.fn();
    const onSuccess = vi.fn();
    const onRescueClubCreated = vi.fn();

    const view = render(
      React.createElement(RealCreateClubModal, {
        isOpen: true,
        onClose,
        onSuccess,
        rescueDefaults: defaults,
        onRescueClubCreated,
      })
    );

    const presetStrip = screen.getByTestId('rainout-rescue-modal-preset');
    expect(presetStrip).toHaveTextContent('Rainout Rescue Preset Applied');
    expect(presetStrip).toHaveTextContent('Table HG-849201');
    expect(presetStrip).toHaveTextContent('Format: PLO4');
    expect(presetStrip).toHaveTextContent('Seats: 8-Max');
    expect(presetStrip).toHaveTextContent('AI Horses Ready');

    const nameInput = screen.getByLabelText('Club Name') as HTMLInputElement;
    const descInput = screen.getByLabelText('Description (Optional)') as HTMLTextAreaElement;
    expect(nameInput.value).toBe('Friday Night Online Club');
    expect(descInput.value).toBe(defaults.defaultDescription);

    // Manual edit on description must not be overwritten if rescueDefaults updates
    fireEvent.change(descInput, { target: { value: 'Custom Host Description' } });
    const updatedDefaults = buildRainoutRescueClubDefaults({
      eventTitle: 'Saturday Night',
      tableCode: 'HG-849201',
      gameFormat: 'PLO4',
      playerCount: 8,
      fillWithHorses: false,
    });
    view.rerender(
      React.createElement(RealCreateClubModal, {
        isOpen: true,
        onClose,
        onSuccess,
        rescueDefaults: updatedDefaults,
        onRescueClubCreated,
      })
    );
    expect(nameInput.value).toBe('Saturday Night Online Club');
    expect(descInput.value).toBe('Custom Host Description');
    expect(screen.getByTestId('rainout-rescue-modal-preset')).not.toHaveTextContent(
      'AI Horses Ready'
    );

    // Wait for debounced name availability + allowance check, accept terms, and submit
    await screen.findByText('Name Available', undefined, { timeout: 3000 });
    await screen.findByText('4 Club Slots Remaining');
    fireEvent.click(screen.getByRole('checkbox', { name: /I Confirm I Can Manage This Club/i }));
    const createBtn = screen.getByRole('button', { name: 'Create Club' });
    await waitFor(() => expect(createBtn).toBeEnabled());
    fireEvent.click(createBtn);

    const broadcastLink = (await screen.findByTestId(
      'rainout-rescue-broadcast-return'
    )) as HTMLAnchorElement;
    expect(broadcastLink).toHaveTextContent('Broadcast Online Club To Table HG-849201 Players');
    expect(broadcastLink.href).toBe(
      buildWorldHubRescueReturnUrl('HG-849201', 'https://smarter.poker/hub/club-arena?join=54321')
    );
    expect(screen.getByTestId('rainout-rescue-copy-invite')).toBeInTheDocument();
    expect(onRescueClubCreated).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'club-uuid-849',
        clubCode: '54321',
        tableCode: 'HG-849201',
      })
    );

    // Tapping Open Club invokes onClose and onSuccess with the created club id
    fireEvent.click(screen.getByRole('button', { name: 'Open Club' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenCalledWith('club-uuid-849');
  });
});

describe('HomePage Rainout Rescue Banner runtime behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    h.bus.clear();
    h.lastModalRescueDefaults = null;
    h.memberships.mockResolvedValue([]);
    h.ownedUnions.mockResolvedValue([]);
  });

  afterEach(cleanup);

  it('does not render the banner when rescue is absent', async () => {
    mountHome('/');
    await settle();
    expect(screen.queryByTestId('rainout-rescue-banner')).not.toBeInTheDocument();
    expect(h.lastModalRescueDefaults).toBeNull();
  });

  it('renders banner strictly after ClubEntryActionBar in DOM, passes rescueDefaults, and opens Create / Join modals', async () => {
    const { container } = mountHome(
      '/?rescue=1&table=hg-849201&format=omaha&players=9&horses=1&title=Austin%20Home%20Game'
    );
    await settle();
    const banner = await screen.findByTestId('rainout-rescue-banner');
    const actionBar = container.querySelector('[aria-label="Poker Arena Actions"]');
    expect(actionBar).not.toBeNull();
    expect(
      Boolean(actionBar!.compareDocumentPosition(banner) & Node.DOCUMENT_POSITION_FOLLOWING)
    ).toBe(true);

    expect(banner).toHaveTextContent('Rainout Rescue Ready');
    expect(banner).toHaveTextContent('Move Table HG-849201 Online In 60 Seconds');
    expect(banner).toHaveTextContent('Format: PLO4');
    expect(banner).toHaveTextContent('Seats: 9 Players');
    expect(banner).toHaveTextContent('AI Horse Seat-Fillers Ready');

    expect(h.lastModalRescueDefaults).toEqual(
      expect.objectContaining({
        defaultClubName: 'Austin Home Game Online Club',
        gameFormat: 'PLO4',
        playerCount: 9,
        fillWithHorses: true,
        tableCode: 'HG-849201',
      })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Create Private Rescue Club' }));
    const dialog = await screen.findByRole('dialog', { name: 'Create A Club' });
    expect(dialog).toHaveAttribute('data-rescue-club-name', 'Austin Home Game Online Club');

    fireEvent.click(screen.getByRole('button', { name: 'Enter Existing Club Code' }));
    expect(await screen.findByRole('dialog', { name: 'Join A Club' })).toBeInTheDocument();
  });

  it('auto-opens CreateClubModal once per session when auto=1 while keeping rainout-rescue-banner visible below ClubEntryActionBar', async () => {
    const { container } = mountHome(
      '/?rescue=1&auto=1&table=HG-849201&format=MIXED&players=6&horses=1&title=Rainy%20Mixed'
    );
    await settle();

    const banner = await screen.findByTestId('rainout-rescue-banner');
    const actionBar = container.querySelector('[aria-label="Poker Arena Actions"]');
    expect(actionBar).not.toBeNull();
    expect(
      Boolean(actionBar!.compareDocumentPosition(banner) & Node.DOCUMENT_POSITION_FOLLOWING)
    ).toBe(true);

    const dialog = await screen.findByRole('dialog', { name: 'Create A Club' });
    expect(dialog).toHaveAttribute('data-rescue-club-name', 'Rainy Mixed Online Club');

    // Closing the auto-opened modal keeps it closed (does not re-open in a loop) while banner stays visible
    fireEvent.click(screen.getByRole('button', { name: 'Close Stub Create Modal' }));
    await settle();
    expect(screen.queryByRole('dialog', { name: 'Create A Club' })).not.toBeInTheDocument();
    expect(screen.getByTestId('rainout-rescue-banner')).toBeInTheDocument();
  });

  it('renders generic heading when table code is invalid/omitted and dismisses while stripping rescue params', async () => {
    mountHome(
      '/?rescue=true&table=%3Cscript%3Ealert(1)%3C%2Fscript%3E&format=tournament&players=300&horses=0&keep=1'
    );
    await settle();
    const banner = await screen.findByTestId('rainout-rescue-banner');
    expect(banner).toHaveTextContent('Move Your Live Poker Night Online In 60 Seconds');
    expect(banner).toHaveTextContent('Format: MTT');
    expect(banner).toHaveTextContent('Seats: 200 Players');
    expect(banner).not.toHaveTextContent('AI Horse Seat-Fillers Ready');
    expect(banner).not.toHaveTextContent('script');

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss Rainout Rescue Banner' }));
    expect(screen.queryByTestId('rainout-rescue-banner')).not.toBeInTheDocument();
    expect(screen.getByTestId('location-search')).toHaveTextContent('?keep=1');
  });

  it('opens JoinClubModal for 5-6 digit ?club= and ?c= codes and routes slug/UUID ?club= links to /invite/<id>', async () => {
    const first = mountHome('/?club=54321&ref=909');
    await settle();
    const joinDialog = await screen.findByRole('dialog', { name: 'Join A Club' });
    expect(joinDialog).toHaveAttribute('data-initial-code', '54321');
    expect(joinDialog).toHaveAttribute('data-initial-ref', '909');
    expect(screen.getByTestId('location-search')).toHaveTextContent('');
    first.unmount();

    const second = mountHome('/?c=654321');
    await settle();
    const joinDialogC = await screen.findByRole('dialog', { name: 'Join A Club' });
    expect(joinDialogC).toHaveAttribute('data-initial-code', '654321');
    expect(screen.getByTestId('location-search')).toHaveTextContent('');
    second.unmount();

    h.navigate.mockClear();
    const third = mountHome('/?club=friday-night-club&ref=77');
    await settle();
    expect(screen.queryByRole('dialog', { name: 'Join A Club' })).not.toBeInTheDocument();
    expect(h.navigate).toHaveBeenCalledWith('/invite/friday-night-club?ref=77', { replace: true });
    third.unmount();

    h.navigate.mockClear();
    const fourth = mountHome('/?club=a0000000-0000-0000-0000-000000000001');
    await settle();
    expect(screen.queryByRole('dialog', { name: 'Join A Club' })).not.toBeInTheDocument();
    expect(h.navigate).toHaveBeenCalledWith('/invite/a0000000-0000-0000-0000-000000000001', {
      replace: true,
    });
    fourth.unmount();
  });
});

describe('End-to-end Rainout Rescue handoff and auth hardening (#89-#93)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    h.resolveCreationRequest.mockResolvedValue(null);
    h.checkNameAvailability.mockResolvedValue(true);
    h.getCreationEligibility.mockResolvedValue({
      canCreate: true,
      membershipCount: 0,
      maxClubs: 4,
      remaining: 4,
    });
    h.completeOpening.mockResolvedValue(undefined);
  });

  afterEach(cleanup);

  it('#89 preserves ?join=<CODE> and ?rescue=1&auto=1&table=... on Create Account while keeping bare / exact', async () => {
    const landingModule = await import('../src/pages/PokerArenaLandingPage');
    const PokerArenaLandingPage = landingModule.default;
    const originalUrl = window.location.href;

    try {
      window.history.replaceState({}, '', '/');
      const bareView = render(
        React.createElement(MemoryRouter, null, React.createElement(PokerArenaLandingPage))
      );
      const bareSignUps = screen.getAllByRole('link', { name: 'Create Account' });
      expect(bareSignUps).toHaveLength(2);
      for (const anchor of bareSignUps) {
        expect(anchor.getAttribute('href')).toBe(
          'https://smarter.poker/auth/signup?redirect=%2Fhub%2Fclub-arena'
        );
      }
      bareView.unmount();

      window.history.replaceState({}, '', '/?join=54321&ref=99');
      const joinView = render(
        React.createElement(MemoryRouter, null, React.createElement(PokerArenaLandingPage))
      );
      for (const anchor of screen.getAllByRole('link', { name: 'Create Account' })) {
        expect(anchor.getAttribute('href')).toBe(
          `https://smarter.poker/auth/signup?redirect=${encodeURIComponent('/hub/club-arena?join=54321&ref=99')}`
        );
      }
      joinView.unmount();

      window.history.replaceState(
        {},
        '',
        '/?rescue=1&auto=1&table=BL-ATX-01&format=PLO4&players=8&horses=1'
      );
      const rescueView = render(
        React.createElement(MemoryRouter, null, React.createElement(PokerArenaLandingPage))
      );
      for (const anchor of screen.getAllByRole('link', { name: 'Create Account' })) {
        expect(anchor.getAttribute('href')).toBe(
          `https://smarter.poker/auth/signup?redirect=${encodeURIComponent('/hub/club-arena?rescue=1&auto=1&table=BL-ATX-01&format=PLO4&players=8&horses=1')}`
        );
      }
      rescueView.unmount();
    } finally {
      window.history.replaceState({}, '', originalUrl);
    }
  });

  it('#90 accepts ?join=<CODE> and ?club=<CODE_OR_SLUG_OR_UUID> in parseClubJoinInput', async () => {
    const actualJoinService = await vi.importActual<
      typeof import('../src/services/ClubJoinService')
    >('../src/services/ClubJoinService');
    const { parseClubJoinInput } = actualJoinService;

    expect(parseClubJoinInput('https://smarter.poker/hub/club-arena?join=54321')).toEqual({
      identifier: '54321',
      referralCode: null,
    });
    expect(parseClubJoinInput('https://smarter.poker/hub/club-arena/?join=54321&ref=321')).toEqual({
      identifier: '54321',
      referralCode: '321',
    });
    expect(parseClubJoinInput('https://smarter.poker/hub/club-arena?club=654321&ref=77')).toEqual({
      identifier: '654321',
      referralCode: '77',
    });
    expect(
      parseClubJoinInput('https://smarter.poker/hub/club-arena?club=friday-night-club&ref=42')
    ).toEqual({
      identifier: 'friday-night-club',
      referralCode: '42',
    });
    expect(
      parseClubJoinInput(
        'https://smarter.poker/hub/club-arena?club=a0000000-0000-0000-0000-000000000001'
      )
    ).toEqual({
      identifier: 'a0000000-0000-0000-0000-000000000001',
      referralCode: null,
    });
    expect(parseClubJoinInput('clubs?join=true&c=48291&ref=55555')).toEqual({
      identifier: '48291',
      referralCode: '55555',
    });
    expect(
      parseClubJoinInput(
        'Rainout Rescue club is live! https://smarter.poker/hub/club-arena?join=54321'
      )
    ).toEqual({
      identifier: '54321',
      referralCode: null,
    });
    expect(parseClubJoinInput('/clubs?join=true')).toBeNull();
    expect(parseClubJoinInput('https://smarter.poker/hub/club-arena?join=1234')).toBeNull();
  });

  it('#91 prevents old pending invites from hijacking explicit ?join, ?c, ?club, ?clubId, ?rescue, ?create, or ?invite deep links', async () => {
    const inviteService = await import('../src/services/ClubInviteService');
    const pendingSpy = vi.spyOn(inviteService, 'getPendingClubInvite').mockResolvedValue({
      clubId: 'stale-club',
      clubName: 'Stale Club',
      inAppPath: '/invite/stale-club',
    });

    const actualForward = await vi.importActual<
      typeof import('../src/components/home/PendingInviteForward')
    >('../src/components/home/PendingInviteForward');
    const RealPendingInviteForward = actualForward.default;

    for (const deepLink of [
      '/?join=54321',
      '/?c=54321',
      '/?club=friday-night-club',
      '/?clubId=a0000000-0000-0000-0000-000000000001',
      '/?rescue=1&auto=1&table=BL-ATX-01',
      '/?create=club',
      '/?invite=ACE2345',
    ]) {
      sessionStorage.clear();
      pendingSpy.mockClear();
      const view = render(
        React.createElement(
          MemoryRouter,
          { initialEntries: [deepLink] },
          React.createElement(RealPendingInviteForward),
          React.createElement(LocationProbe)
        )
      );
      await settle();
      expect(pendingSpy, `expected no pending-invite hijack on ${deepLink}`).not.toHaveBeenCalled();
      expect(screen.getByTestId('location-search')).toHaveTextContent(deepLink.slice(1));
      view.unmount();
    }

    pendingSpy.mockRestore();
  });

  it('#92 prioritizes rescueDefaults over stale localStorage draft, supports string club_id and non-numeric slug fallback, and shows rescue receipt even when tableCode is null', async () => {
    const actualModalModule = await vi.importActual<
      typeof import('../src/components/modals/CreateClubModal')
    >('../src/components/modals/CreateClubModal');
    const RealCreateClubModal = actualModalModule.default;

    // Seed a stale saved draft for this account
    localStorage.setItem(
      `club-arena:create-draft:v1:${h.userId}`,
      JSON.stringify({
        name: 'Stale Tuesday Draft',
        description: 'Outdated draft notes that must not override rescue defaults',
        isPublic: false,
        requiresApproval: true,
        requestId: '11111111-1111-4111-8111-111111111111',
      })
    );

    const noTableDefaults = buildRainoutRescueClubDefaults({
      eventTitle: 'Rainy Thursday',
      tableCode: null,
      gameFormat: 'NLH',
      playerCount: 9,
      fillWithHorses: true,
    });
    expect(noTableDefaults.active).toBe(true);
    expect(noTableDefaults.tableCode).toBeNull();

    // Return a non-numeric club_id so inviteUrl falls back to /hub/club-arena/invite/<slug>
    h.createClub.mockResolvedValueOnce({
      id: 'club-uuid-no-numeric-code',
      club_id: null,
      name: noTableDefaults.defaultClubName,
      slug: 'rainy-thursday-online-club',
    });

    const onClose = vi.fn();
    const onSuccess = vi.fn();
    const onRescueClubCreated = vi.fn();

    const firstView = render(
      React.createElement(RealCreateClubModal, {
        isOpen: true,
        onClose,
        onSuccess,
        rescueDefaults: noTableDefaults,
        onRescueClubCreated,
      })
    );

    const nameInput = screen.getByLabelText('Club Name') as HTMLInputElement;
    const descInput = screen.getByLabelText('Description (Optional)') as HTMLTextAreaElement;
    expect(nameInput.value).toBe('Rainy Thursday Online Club');
    expect(descInput.value).toBe(noTableDefaults.defaultDescription);
    expect(h.resolveCreationRequest).not.toHaveBeenCalled();

    await screen.findByText('Name Available', undefined, { timeout: 3000 });
    await screen.findByText('4 Club Slots Remaining');
    fireEvent.click(screen.getByRole('checkbox', { name: /I Confirm I Can Manage This Club/i }));
    const createBtn = screen.getByRole('button', { name: 'Create Club' });
    await waitFor(() => expect(createBtn).toBeEnabled());
    fireEvent.click(createBtn);

    // Receipt screen renders even when tableCode is null, omitting broadcast link cleanly
    expect(await screen.findByTestId('rainout-rescue-copy-invite')).toHaveTextContent(
      'Copy Club Invite Link'
    );
    expect(screen.getByRole('button', { name: 'Open Club' })).toBeInTheDocument();
    expect(screen.queryByTestId('rainout-rescue-broadcast-return')).not.toBeInTheDocument();
    expect(onRescueClubCreated).toHaveBeenCalledWith({
      id: 'club-uuid-no-numeric-code',
      clubCode: 'rainy-thursday-online-club',
      name: 'Rainy Thursday Online Club',
      tableCode: null,
      inviteUrl: 'https://smarter.poker/hub/club-arena/invite/rainy-thursday-online-club',
      broadcastUrl: null,
    });
    firstView.unmount();

    // Also verify string numeric club_id ("54321") + multi-hyphen tableCode ("BL-ATX-01")
    const circuitDefaults = buildRainoutRescueClubDefaults({
      eventTitle: 'Austin Circuit',
      tableCode: 'bl-atx-01',
      gameFormat: 'PLO5',
      playerCount: 6,
      fillWithHorses: false,
    });
    h.createClub.mockResolvedValueOnce({
      id: 'club-uuid-string-code',
      club_id: '54321',
      name: circuitDefaults.defaultClubName,
      slug: 'austin-circuit-online-club',
    });
    const onCircuitCreated = vi.fn();
    render(
      React.createElement(RealCreateClubModal, {
        isOpen: true,
        onClose: vi.fn(),
        onSuccess: vi.fn(),
        rescueDefaults: circuitDefaults,
        onRescueClubCreated: onCircuitCreated,
      })
    );
    await screen.findByText('Name Available', undefined, { timeout: 3000 });
    await screen.findByText('4 Club Slots Remaining');
    fireEvent.click(screen.getByRole('checkbox', { name: /I Confirm I Can Manage This Club/i }));
    const createBtn2 = screen.getByRole('button', { name: 'Create Club' });
    await waitFor(() => expect(createBtn2).toBeEnabled());
    fireEvent.click(createBtn2);

    const broadcastAnchor = (await screen.findByTestId(
      'rainout-rescue-broadcast-return'
    )) as HTMLAnchorElement;
    expect(broadcastAnchor).toHaveTextContent('Broadcast Online Club To Table BL-ATX-01 Players');
    expect(broadcastAnchor.href).toBe(
      `https://smarter.poker/tv/BL-ATX-01?rescueUrl=${encodeURIComponent('https://smarter.poker/hub/club-arena?join=54321')}`
    );
    expect(onCircuitCreated).toHaveBeenCalledWith(
      expect.objectContaining({
        clubCode: '54321',
        tableCode: 'BL-ATX-01',
        inviteUrl: 'https://smarter.poker/hub/club-arena?join=54321',
      })
    );
  });
});

describe('Phase 11 Year-Round Online Warmup & Off-Night Club flow (?warmup=1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    h.bus.clear();
    h.lastModalRescueDefaults = null;
    h.memberships.mockResolvedValue([]);
    h.ownedUnions.mockResolvedValue([]);
    h.resolveCreationRequest.mockResolvedValue(null);
    h.checkNameAvailability.mockResolvedValue(true);
    h.getCreationEligibility.mockResolvedValue({
      canCreate: true,
      membershipCount: 0,
      maxClubs: 4,
      remaining: 4,
    });
    h.completeOpening.mockResolvedValue(undefined);
  });

  afterEach(cleanup);

  it('parses ?warmup=1 and ?warmup=true with mode="warmup", active=true, and <=36-char suggestedClubName rules', () => {
    const charity = parseRainoutRescueParams(
      '?warmup=1&table=CH-GALA-26&format=NLH&players=9&horses=1&auto=1&title=Austin%20Charity%20Gala'
    );
    expect(charity.active).toBe(true);
    expect(charity.mode).toBe('warmup');
    expect(charity.arrivalMode).toBe('warmup');
    expect(charity.tableCode).toBe('CH-GALA-26');
    expect(charity.eventTitle).toBe('Austin Charity Gala');
    expect(charity.suggestedClubName).toBe('Austin Charity Gala Online Club');
    expect(charity.suggestedClubName.length).toBeLessThanOrEqual(36);
    expect(charity.horsesEnabled).toBe(true);
    expect(charity.autoOpenModal).toBe(true);

    const barLeague = parseRainoutRescueParams(
      new URLSearchParams('warmup=true&title=Thursday%20Bar%20League&format=PLO4&players=8')
    );
    expect(barLeague.active).toBe(true);
    expect(barLeague.mode).toBe('warmup');
    expect(barLeague.suggestedClubName).toBe('Thursday Bar League Online Club');
    expect(barLeague.suggestedClubName.length).toBeLessThanOrEqual(36);

    const longWarmup = parseRainoutRescueParams(
      '?warmup=1&title=Downtown%20Austin%20Metropolitan%20Championship%20Series'
    );
    expect(longWarmup.active).toBe(true);
    expect(longWarmup.mode).toBe('warmup');
    expect(longWarmup.suggestedClubName.endsWith(' Online Club')).toBe(true);
    expect(longWarmup.suggestedClubName.length).toBeLessThanOrEqual(36);

    const tableOnly = parseRainoutRescueParams('?warmup=1&table=bl-atx-01');
    expect(tableOnly.active).toBe(true);
    expect(tableOnly.mode).toBe('warmup');
    expect(tableOnly.suggestedClubName).toBe('BL-ATX-01 Online Club');
    expect(tableOnly.suggestedClubName.length).toBeLessThanOrEqual(36);

    const bareWarmup = parseRainoutRescueParams('?warmup=1');
    expect(bareWarmup.active).toBe(true);
    expect(bareWarmup.mode).toBe('warmup');
    expect(bareWarmup.suggestedClubName).toBe('Smarter Poker Online Warmup Club');
    expect(bareWarmup.suggestedClubName.length).toBeLessThanOrEqual(36);

    // Rescue mode stays mode="rescue"
    const rescue = parseRainoutRescueParams('?rescue=1&table=HG-849201');
    expect(rescue.active).toBe(true);
    expect(rescue.mode).toBe('rescue');
    expect(rescue.arrivalMode).toBe('rescue');

    // Inactive warmup flags remain inactive
    for (const inactive of ['?warmup=0', '?warmup=false', '?warmup=2', '?warmup=yes']) {
      const parsedInactive = parseRainoutRescueParams(inactive);
      expect(parsedInactive.active, `expected ${inactive} to be inactive`).toBe(false);
    }

    // stripRainoutRescueParams removes warmup alongside rescue params
    const stripped = stripRainoutRescueParams(
      new URLSearchParams(
        'warmup=1&table=BL-ATX-01&format=NLH&players=9&horses=1&auto=1&title=Thursday%20Bar%20League&utm_campaign=tv'
      )
    );
    expect(stripped.toString()).toBe('utm_campaign=tv');
  });

  it('builds DB-safe <=30-char defaultClubName alongside <=36-char suggestedClubName for warmup club defaults', () => {
    const withShortTitle = buildRainoutRescueClubDefaults({
      mode: 'warmup',
      eventTitle: 'Austin Gala',
      tableCode: 'CH-GALA-26',
      gameFormat: 'NLH',
      playerCount: 9,
      fillWithHorses: true,
    });
    expect(withShortTitle.mode).toBe('warmup');
    expect(withShortTitle.suggestedClubName).toBe('Austin Gala Online Club');
    expect(withShortTitle.defaultClubName).toBe('Austin Gala Online Club');
    expect(withShortTitle.defaultClubName.length).toBeLessThanOrEqual(30);
    expect(withShortTitle.defaultDescription).toContain(
      'Year-round online warmup and off-night club for Austin Gala (Table CH-GALA-26).'
    );
    expect(withShortTitle.defaultDescription).toContain('AI Horses');

    const withMediumTitle = buildRainoutRescueClubDefaults({
      mode: 'warmup',
      eventTitle: 'Thursday Bar League',
      gameFormat: 'NLH',
      playerCount: 9,
      fillWithHorses: true,
    });
    expect(withMediumTitle.suggestedClubName).toBe('Thursday Bar League Online Club');
    expect(withMediumTitle.suggestedClubName.length).toBeLessThanOrEqual(36);
    expect(withMediumTitle.defaultClubName.endsWith(' Online Club')).toBe(true);
    expect(withMediumTitle.defaultClubName.length).toBeLessThanOrEqual(30);

    const withTableOnly = buildRainoutRescueClubDefaults({
      mode: 'warmup',
      tableCode: 'bl-atx-01',
      gameFormat: 'PLO4',
      playerCount: 8,
      fillWithHorses: false,
    });
    expect(withTableOnly.suggestedClubName).toBe('BL-ATX-01 Online Club');
    expect(withTableOnly.defaultClubName).toBe('BL-ATX-01 Online Club');
    expect(withTableOnly.defaultClubName.length).toBeLessThanOrEqual(30);

    const genericWarmup = buildRainoutRescueClubDefaults({ mode: 'warmup' });
    expect(genericWarmup.suggestedClubName).toBe('Smarter Poker Online Warmup Club');
    expect(genericWarmup.defaultClubName).toBe('Smarter Poker Warmup Club');
    expect(genericWarmup.defaultClubName.length).toBeLessThanOrEqual(30);
  });

  it('protects ?warmup=1 in PendingInviteForward and preserves ?warmup=1&auto=1&table=... on signed-out Create Account', async () => {
    const inviteService = await import('../src/services/ClubInviteService');
    const pendingSpy = vi.spyOn(inviteService, 'getPendingClubInvite').mockResolvedValue({
      clubId: 'stale-club',
      clubName: 'Stale Club',
      inAppPath: '/invite/stale-club',
    });

    const actualForward = await vi.importActual<
      typeof import('../src/components/home/PendingInviteForward')
    >('../src/components/home/PendingInviteForward');
    const RealPendingInviteForward = actualForward.default;

    expect(hasExplicitArrivalIntent('?warmup=1&auto=1&table=BL-ATX-01')).toBe(true);
    expect(hasExplicitArrivalIntent('?warmup=true')).toBe(true);
    expect(hasExplicitArrivalIntent('?warmup=0')).toBe(false);

    const forwardView = render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/?warmup=1&auto=1&table=BL-ATX-01&title=Thursday%20Bar%20League'] },
        React.createElement(RealPendingInviteForward),
        React.createElement(LocationProbe)
      )
    );
    await settle();
    expect(pendingSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('location-search')).toHaveTextContent(
      '?warmup=1&auto=1&table=BL-ATX-01&title=Thursday%20Bar%20League'
    );
    forwardView.unmount();
    pendingSpy.mockRestore();

    const landingModule = await import('../src/pages/PokerArenaLandingPage');
    const PokerArenaLandingPage = landingModule.default;
    const originalUrl = window.location.href;
    const warmupQuery =
      '?warmup=1&auto=1&table=BL-ATX-01&format=NLH&players=9&horses=1&title=Thursday%20Bar%20League';

    try {
      window.history.replaceState({}, '', `/${warmupQuery}`);
      const landingWindowView = render(
        React.createElement(MemoryRouter, null, React.createElement(PokerArenaLandingPage))
      );
      for (const anchor of screen.getAllByRole('link', { name: 'Create Account' })) {
        expect(anchor.getAttribute('href')).toBe(
          `https://smarter.poker/auth/signup?redirect=${encodeURIComponent(`/hub/club-arena${warmupQuery}`)}`
        );
      }
      landingWindowView.unmount();

      // Also preserves router-supplied query when window.location.search is empty
      window.history.replaceState({}, '', '/');
      const landingRouterView = render(
        React.createElement(
          MemoryRouter,
          { initialEntries: [`/${warmupQuery}`] },
          React.createElement(PokerArenaLandingPage)
        )
      );
      for (const anchor of screen.getAllByRole('link', { name: 'Create Account' })) {
        expect(anchor.getAttribute('href')).toBe(
          `https://smarter.poker/auth/signup?redirect=${encodeURIComponent(`/hub/club-arena${warmupQuery}`)}`
        );
      }
      landingRouterView.unmount();
    } finally {
      window.history.replaceState({}, '', originalUrl);
    }
  });

  it('renders HomePage warmup banner strictly below ClubEntryActionBar with data-arrival-mode="warmup" and Title Case copy', async () => {
    expect(Object.keys(HomePageModule)).toEqual(['default']);

    const { container, unmount } = mountHome(
      '/?warmup=1&table=bl-atx-01&format=NLH&players=9&horses=1&title=Austin%20Gala'
    );
    await settle();

    const banner = await screen.findByTestId('rainout-rescue-banner');
    const actionBar = container.querySelector('[aria-label="Poker Arena Actions"]');
    expect(actionBar).not.toBeNull();
    expect(
      Boolean(actionBar!.compareDocumentPosition(banner) & Node.DOCUMENT_POSITION_FOLLOWING)
    ).toBe(true);

    expect(banner).toHaveAttribute('data-arrival-mode', 'warmup');
    expect(banner).toHaveTextContent('Year-Round Warmup Ready');
    expect(banner).toHaveTextContent('Official Online Warmup & Off-Night Club');
    expect(banner).toHaveTextContent(
      "Practice Tonight's Blind Structure For Austin Gala (Table BL-ATX-01) And Play Off-Nights 24/7 With Optional AI Horses Filling Short-Handed Seats."
    );
    expect(banner).toHaveTextContent('Format: NLH');
    expect(banner).toHaveTextContent('Seats: 9 Players');
    expect(banner).toHaveTextContent('AI Horse Seat-Fillers Ready');

    expect(h.lastModalRescueDefaults).toEqual(
      expect.objectContaining({
        mode: 'warmup',
        defaultClubName: 'Austin Gala Online Club',
        suggestedClubName: 'Austin Gala Online Club',
        gameFormat: 'NLH',
        playerCount: 9,
        fillWithHorses: true,
        tableCode: 'BL-ATX-01',
      })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Create Online Warmup Club' }));
    const dialog = await screen.findByRole('dialog', { name: 'Create A Club' });
    expect(dialog).toHaveAttribute('data-rescue-club-name', 'Austin Gala Online Club');

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss Rainout Rescue Banner' }));
    expect(screen.queryByTestId('rainout-rescue-banner')).not.toBeInTheDocument();
    expect(screen.getByTestId('location-search')).toHaveTextContent('');
    unmount();

    // Confirm ?rescue=1 sets data-arrival-mode="rescue"
    mountHome('/?rescue=1&table=HG-849201');
    await settle();
    expect(await screen.findByTestId('rainout-rescue-banner')).toHaveAttribute(
      'data-arrival-mode',
      'rescue'
    );
  });

  it('prefills CreateClubModal in warmup mode, renders warmup preset strip and post-creation receipt heading, and copies invite via copyToClipboard', async () => {
    const copyModule = await import('../src/lib/copyToClipboard');
    const copySpy = vi.spyOn(copyModule, 'copyToClipboard').mockResolvedValue(true);

    const actualModalModule = await vi.importActual<
      typeof import('../src/components/modals/CreateClubModal')
    >('../src/components/modals/CreateClubModal');
    const RealCreateClubModal = actualModalModule.default;

    const warmupDefaults = buildRainoutRescueClubDefaults({
      mode: 'warmup',
      eventTitle: 'Austin Gala',
      tableCode: 'CH-GALA-26',
      gameFormat: 'NLH',
      playerCount: 9,
      fillWithHorses: true,
    });

    h.createClub.mockResolvedValueOnce({
      id: 'club-warmup-uuid-1',
      club_id: 76543,
      name: warmupDefaults.defaultClubName,
      slug: 'austin-gala-online-club',
    });

    const onClose = vi.fn();
    const onSuccess = vi.fn();
    const onRescueClubCreated = vi.fn();

    render(
      React.createElement(RealCreateClubModal, {
        isOpen: true,
        onClose,
        onSuccess,
        rescueDefaults: warmupDefaults,
        onRescueClubCreated,
      })
    );

    const presetStrip = screen.getByTestId('rainout-rescue-modal-preset');
    expect(presetStrip).toHaveAttribute('data-arrival-mode', 'warmup');
    expect(presetStrip).toHaveTextContent('Online Warmup Club Preset Applied');
    expect(presetStrip).toHaveTextContent('Table CH-GALA-26');
    expect(presetStrip).toHaveTextContent('Format: NLH');
    expect(presetStrip).toHaveTextContent('Seats: 9-Max');
    expect(presetStrip).toHaveTextContent('AI Horses Ready');

    const nameInput = screen.getByLabelText('Club Name') as HTMLInputElement;
    expect(nameInput.value).toBe('Austin Gala Online Club');

    await screen.findByText('Name Available', undefined, { timeout: 3000 });
    await screen.findByText('4 Club Slots Remaining');
    fireEvent.click(screen.getByRole('checkbox', { name: /I Confirm I Can Manage This Club/i }));
    const createBtn = screen.getByRole('button', { name: 'Create Club' });
    await waitFor(() => expect(createBtn).toBeEnabled());
    fireEvent.click(createBtn);

    const receiptHeading = await screen.findByTestId('rainout-rescue-receipt-heading');
    expect(receiptHeading).toHaveTextContent('Online Warmup Club Ready - Share With Your Players');
    const expectedWarmupBroadcastUrl = `https://smarter.poker/tv/CH-GALA-26?warmupUrl=${encodeURIComponent('https://smarter.poker/hub/club-arena?join=76543')}&mode=warmup`;
    expect((screen.getByTestId('rainout-rescue-broadcast-return') as HTMLAnchorElement).href).toBe(
      expectedWarmupBroadcastUrl
    );
    expect(onRescueClubCreated).toHaveBeenCalledWith({
      id: 'club-warmup-uuid-1',
      clubCode: '76543',
      name: 'Austin Gala Online Club',
      tableCode: 'CH-GALA-26',
      inviteUrl: 'https://smarter.poker/hub/club-arena?join=76543',
      broadcastUrl: expectedWarmupBroadcastUrl,
      mode: 'warmup',
    });

    fireEvent.click(screen.getByTestId('rainout-rescue-copy-invite'));
    await waitFor(() =>
      expect(copySpy).toHaveBeenCalledWith('https://smarter.poker/hub/club-arena?join=76543')
    );
    expect(h.toast.success).toHaveBeenCalledWith('Club Invite Link Copied');
    copySpy.mockRestore();
  });

  it('launches a Rainout Rescue club in 1 tap via rainout-rescue-one-tap-launch without checking terms first and auto-copies inviteUrl to clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    try {
      const actualModalModule = await vi.importActual<
        typeof import('../src/components/modals/CreateClubModal')
      >('../src/components/modals/CreateClubModal');
      const RealCreateClubModal = actualModalModule.default;

      const rescueDefaults = buildRainoutRescueClubDefaults({
        mode: 'rescue',
        eventTitle: 'Friday Home Game',
        tableCode: 'HG-849201',
        gameFormat: 'NLH',
        playerCount: 9,
        fillWithHorses: true,
      });

      h.createClub.mockResolvedValueOnce({
        id: 'club-one-tap-rescue-1',
        club_id: 65432,
        name: rescueDefaults.defaultClubName,
        slug: 'friday-home-game-online-club',
      });

      const onRescueClubCreated = vi.fn();
      render(
        React.createElement(RealCreateClubModal, {
          isOpen: true,
          onClose: vi.fn(),
          onSuccess: vi.fn(),
          rescueDefaults,
          onRescueClubCreated,
        })
      );

      const oneTapPanel = screen.getByTestId('rainout-rescue-one-tap-panel');
      expect(oneTapPanel).toHaveTextContent(
        'By Tapping Instant Launch, You Agree To The Club Arena Organizer Terms & Fair-Play Rules.'
      );
      const oneTapBtn = screen.getByTestId('rainout-rescue-one-tap-launch');
      expect(oneTapBtn).toHaveTextContent('1-Tap Instant Launch Online Table & Copy Invite Link');
      expect(
        screen.getByRole('checkbox', { name: /I Confirm I Can Manage This Club/i })
      ).not.toBeChecked();

      // Immediate 1-tap click before debounced name availability timer settles
      fireEvent.click(oneTapBtn);

      const receiptHeading = await screen.findByTestId('rainout-rescue-receipt-heading');
      expect(receiptHeading).toHaveTextContent('Club Ready - Broadcast To Table HG-849201');
      expect(screen.queryByTestId('rainout-rescue-one-tap-launch')).not.toBeInTheDocument();
      expect(h.createClub).toHaveBeenCalledTimes(1);
      expect(h.completeOpening).toHaveBeenCalledWith(
        'club-one-tap-rescue-1',
        expect.stringMatching(/^[0-9a-f-]{36}$/i)
      );
      expect(writeText).toHaveBeenCalledWith('https://smarter.poker/hub/club-arena?join=65432');
      expect(screen.getByTestId('rainout-rescue-auto-copied-badge')).toHaveTextContent(
        'Invite Link Copied Automatically'
      );
      const broadcastReturn = screen.getByTestId(
        'rainout-rescue-broadcast-return'
      ) as HTMLAnchorElement;
      expect(broadcastReturn).toHaveTextContent('Broadcast Online Club To Table HG-849201 Players');
      expect(broadcastReturn.href).toBe(
        buildWorldHubRescueReturnUrl('HG-849201', 'https://smarter.poker/hub/club-arena?join=65432')
      );
      expect(screen.getByTestId('rainout-rescue-copy-invite')).toBeInTheDocument();
      expect(onRescueClubCreated).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'club-one-tap-rescue-1',
          clubCode: '65432',
          tableCode: 'HG-849201',
          inviteUrl: 'https://smarter.poker/hub/club-arena?join=65432',
        })
      );
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        value: originalClipboard,
        configurable: true,
      });
    }
  });

  it('launches an Online Warmup club in 1 tap via rainout-rescue-one-tap-launch and handles clipboard write success and rejection cleanly', async () => {
    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Denied'));
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    try {
      const actualModalModule = await vi.importActual<
        typeof import('../src/components/modals/CreateClubModal')
      >('../src/components/modals/CreateClubModal');
      const RealCreateClubModal = actualModalModule.default;

      const warmupDefaults = buildRainoutRescueClubDefaults({
        mode: 'warmup',
        eventTitle: 'Thursday League',
        tableCode: 'BL-ATX-01',
        gameFormat: 'PLO4',
        playerCount: 8,
        fillWithHorses: true,
      });

      h.createClub.mockResolvedValueOnce({
        id: 'club-one-tap-warmup-1',
        club_id: 87654,
        name: warmupDefaults.defaultClubName,
        slug: 'thursday-league-online-club',
      });

      const firstView = render(
        React.createElement(RealCreateClubModal, {
          isOpen: true,
          onClose: vi.fn(),
          onSuccess: vi.fn(),
          rescueDefaults: warmupDefaults,
        })
      );

      const oneTapBtn = screen.getByTestId('rainout-rescue-one-tap-launch');
      expect(oneTapBtn).toHaveTextContent('1-Tap Instant Launch Warmup Club & Copy Invite Link');

      fireEvent.click(oneTapBtn);

      expect(await screen.findByTestId('rainout-rescue-receipt-heading')).toHaveTextContent(
        'Online Warmup Club Ready - Share With Your Players'
      );
      expect(writeText).toHaveBeenCalledWith('https://smarter.poker/hub/club-arena?join=87654');
      expect(screen.getByTestId('rainout-rescue-auto-copied-badge')).toHaveTextContent(
        'Invite Link Copied Automatically'
      );
      const warmupBroadcastReturn = screen.getByTestId(
        'rainout-rescue-broadcast-return'
      ) as HTMLAnchorElement;
      expect(warmupBroadcastReturn).toHaveTextContent(
        'Broadcast Online Club To Table BL-ATX-01 Players'
      );
      expect(warmupBroadcastReturn.href).toBe(
        `https://smarter.poker/tv/BL-ATX-01?warmupUrl=${encodeURIComponent('https://smarter.poker/hub/club-arena?join=87654')}&mode=warmup`
      );
      firstView.unmount();

      // Second mount: clipboard writeText rejects -> receipt still renders without auto-copied badge
      h.createClub.mockResolvedValueOnce({
        id: 'club-one-tap-warmup-2',
        club_id: 87655,
        name: warmupDefaults.defaultClubName,
        slug: 'thursday-league-online-club-2',
      });

      render(
        React.createElement(RealCreateClubModal, {
          isOpen: true,
          onClose: vi.fn(),
          onSuccess: vi.fn(),
          rescueDefaults: warmupDefaults,
        })
      );

      fireEvent.click(screen.getByTestId('rainout-rescue-one-tap-launch'));

      expect(await screen.findByTestId('rainout-rescue-receipt-heading')).toHaveTextContent(
        'Online Warmup Club Ready - Share With Your Players'
      );
      expect(screen.queryByTestId('rainout-rescue-auto-copied-badge')).not.toBeInTheDocument();
      expect(screen.getByTestId('rainout-rescue-broadcast-return')).toBeInTheDocument();
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        value: originalClipboard,
        configurable: true,
      });
    }
  });

  it('#284 clears untouched rescue/warmup presets on modal close or normal re-open without leaking into localStorage drafts, while preserving intentional user edits', async () => {
    const actualModalModule = await vi.importActual<
      typeof import('../src/components/modals/CreateClubModal')
    >('../src/components/modals/CreateClubModal');
    const RealCreateClubModal = actualModalModule.default;

    const warmupDefaults = buildRainoutRescueClubDefaults({
      mode: 'warmup',
      eventTitle: 'Austin Gala',
      tableCode: 'CH-GALA-26',
      gameFormat: 'NLH',
      playerCount: 9,
      fillWithHorses: true,
    });
    const draftKey = `club-arena:create-draft:v1:${h.userId}`;

    const onClose = vi.fn();
    const view = render(
      React.createElement(RealCreateClubModal, {
        isOpen: true,
        onClose,
        rescueDefaults: warmupDefaults,
      })
    );
    await settle();

    // Pre-populated with warmup defaults, customization expanded, nothing saved to localStorage
    expect((screen.getByLabelText('Club Name') as HTMLInputElement).value).toBe(
      'Austin Gala Online Club'
    );
    expect((screen.getByLabelText('Description (Optional)') as HTMLTextAreaElement).value).toBe(
      warmupDefaults.defaultDescription
    );
    expect(
      screen.getByRole('button', { name: 'Hide Customization' }).getAttribute('aria-expanded')
    ).toBe('true');
    expect(localStorage.getItem(draftKey)).toBeNull();

    // Close modal without touching inputs -> no close confirmation dialog, state resets cleanly
    view.rerender(
      React.createElement(RealCreateClubModal, {
        isOpen: false,
        onClose,
        rescueDefaults: warmupDefaults,
      })
    );
    await settle();
    expect(localStorage.getItem(draftKey)).toBeNull();

    // Re-open in normal Create A Club mode (rescueDefaults = null, no saved draft)
    view.rerender(
      React.createElement(RealCreateClubModal, {
        isOpen: true,
        onClose,
        rescueDefaults: null,
      })
    );
    await settle();

    expect((screen.getByLabelText('Club Name') as HTMLInputElement).value).toBe('');
    expect(
      (screen.getByLabelText('Description (Optional)', { hidden: true }) as HTMLTextAreaElement)
        .value
    ).toBe('');
    expect(
      screen
        .getByRole('button', { name: 'Customize Club (Optional)' })
        .getAttribute('aria-expanded')
    ).toBe('false');
    expect(screen.queryByText('Draft Restored')).not.toBeInTheDocument();
    expect(localStorage.getItem(draftKey)).toBeNull();

    // Also test direct transition from rescueDefaults -> null while staying open (without close in between)
    view.rerender(
      React.createElement(RealCreateClubModal, {
        isOpen: true,
        onClose,
        rescueDefaults: warmupDefaults,
      })
    );
    await settle();
    expect((screen.getByLabelText('Club Name') as HTMLInputElement).value).toBe(
      'Austin Gala Online Club'
    );

    view.rerender(
      React.createElement(RealCreateClubModal, {
        isOpen: true,
        onClose,
        rescueDefaults: null,
      })
    );
    await settle();
    expect((screen.getByLabelText('Club Name') as HTMLInputElement).value).toBe('');
    expect(
      (screen.getByLabelText('Description (Optional)', { hidden: true }) as HTMLTextAreaElement)
        .value
    ).toBe('');
    expect(
      screen
        .getByRole('button', { name: 'Customize Club (Optional)' })
        .getAttribute('aria-expanded')
    ).toBe('false');
    expect(localStorage.getItem(draftKey)).toBeNull();

    // Now open with rescueDefaults and manually edit Club Name -> draft SHOULD persist and restore
    view.rerender(
      React.createElement(RealCreateClubModal, {
        isOpen: true,
        onClose,
        rescueDefaults: warmupDefaults,
      })
    );
    await settle();
    fireEvent.change(screen.getByLabelText('Club Name'), {
      target: { value: 'Custom Friday Warmup' },
    });
    await settle();
    expect(localStorage.getItem(draftKey)).not.toBeNull();

    view.rerender(
      React.createElement(RealCreateClubModal, {
        isOpen: false,
        onClose,
        rescueDefaults: null,
      })
    );
    await settle();
    view.rerender(
      React.createElement(RealCreateClubModal, {
        isOpen: true,
        onClose,
        rescueDefaults: null,
      })
    );
    await settle();
    expect((screen.getByLabelText('Club Name') as HTMLInputElement).value).toBe(
      'Custom Friday Warmup'
    );
  });

  it('#283 emits ?warmupUrl=...&mode=warmup from HomePage post-creation broadcast CTA in warmup mode', async () => {
    mountHome('/?warmup=1&table=bl-atx-01&format=NLH&players=9&title=Austin%20Gala');
    await settle();

    fireEvent.click(screen.getByRole('button', { name: 'Create Online Warmup Club' }));
    await screen.findByRole('dialog', { name: 'Create A Club' });
    fireEvent.click(screen.getByRole('button', { name: 'Emit Stub Receipt Without BroadcastUrl' }));
    await settle();

    const broadcastBtn = (await screen.findByTestId(
      'rainout-rescue-broadcast-return'
    )) as HTMLAnchorElement;
    expect(broadcastBtn.href).toBe(
      `https://smarter.poker/tv/BL-ATX-01?warmupUrl=${encodeURIComponent('https://smarter.poker/hub/club-arena?join=76543')}&mode=warmup`
    );
  });

  it('#285 suppresses HomePage host "Create Online Warmup Club" banner for both valid 17..24-char and malformed return_clock player arrivals', async () => {
    for (const playerQuery of [
      '/?warmup=1&return_clock=ABCD-1234567890123456',
      '/?warmup=1&return_clock=TOO-LONG-RETURN-CLOCK-CODE-25C',
      '/?warmup=1&return_clock=javascript:alert(1)',
      '/?warmup=1&return_clock=',
    ]) {
      h.lastModalRescueDefaults = null;
      const view = mountHome(playerQuery);
      await settle();
      expect(
        screen.queryByTestId('rainout-rescue-banner'),
        `expected host banner suppressed for ${playerQuery}`
      ).not.toBeInTheDocument();
      expect(h.lastModalRescueDefaults).toBeNull();
      view.unmount();
    }
  });

  it('Phase 25: dismissing LiveWaitlistWarmupStrip on /?warmup=1&return_clock=HG-849201&title=Friday%20Poker strips warmup & title cleanly without popping open Host banner', async () => {
    render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/?warmup=1&return_clock=HG-849201&title=Friday%20Poker'] },
        React.createElement(LiveWaitlistWarmupStrip),
        React.createElement(HomePage),
        React.createElement(LocationProbe)
      )
    );
    await settle();

    expect(screen.getByTestId('live-waitlist-warmup-strip')).toHaveAttribute(
      'data-clock-code',
      'HG-849201'
    );
    expect(screen.queryByTestId('rainout-rescue-banner')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('live-waitlist-warmup-dismiss'));
    await settle();

    expect(screen.queryByTestId('live-waitlist-warmup-strip')).not.toBeInTheDocument();
    expect(screen.getByTestId('location-search')).toHaveTextContent('');
    expect(screen.queryByTestId('rainout-rescue-banner')).not.toBeInTheDocument();
    expect(h.lastModalRescueDefaults).toBeNull();
  });

  it('Phase 25: strips one-shot auto=1 once CreateClubModal auto-opens and preserves createdRescueReceipt.tableCode across subsequent URL parameter updates', async () => {
    function QueryMutatorControls() {
      const navigate = useNavigate();
      return React.createElement(
        'div',
        null,
        React.createElement(
          'button',
          {
            type: 'button',
            onClick: () =>
              navigate('/?rescue=1&table=HG-849201&format=MIXED&players=6&utm_source=refresh', {
                replace: true,
              }),
          },
          'Mutate Query Params After Close'
        ),
        React.createElement(
          'button',
          {
            type: 'button',
            onClick: () => navigate('/?utm_source=post_create_clear', { replace: true }),
          },
          'Clear Rescue Query Params After Create'
        )
      );
    }

    render(
      React.createElement(
        MemoryRouter,
        {
          initialEntries: [
            '/?rescue=1&auto=1&table=HG-849201&format=MIXED&players=6&horses=1&title=Rainy%20Mixed',
          ],
        },
        React.createElement(HomePage),
        React.createElement(LocationProbe),
        React.createElement(QueryMutatorControls)
      )
    );
    await settle();

    // CreateClubModal auto-opens once and auto=1 is stripped from searchParams immediately
    expect(await screen.findByRole('dialog', { name: 'Create A Club' })).toBeInTheDocument();
    expect(screen.getByTestId('location-search').textContent).not.toContain('auto=');
    expect(screen.getByTestId('location-search').textContent).toContain('rescue=1');
    expect(screen.getByTestId('location-search').textContent).toContain('table=HG-849201');

    // Close modal, then mutate other query params -> modal must NOT re-open a second time
    fireEvent.click(screen.getByRole('button', { name: 'Close Stub Create Modal' }));
    await settle();
    expect(screen.queryByRole('dialog', { name: 'Create A Club' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Mutate Query Params After Close' }));
    await settle();
    expect(screen.queryByRole('dialog', { name: 'Create A Club' })).not.toBeInTheDocument();

    // Re-open manually and complete club creation -> banner preserves createdRescueReceipt.tableCode even after URL params clear
    fireEvent.click(screen.getByRole('button', { name: 'Create Private Rescue Club' }));
    await screen.findByRole('dialog', { name: 'Create A Club' });
    fireEvent.click(screen.getByRole('button', { name: 'Emit Stub Receipt Without BroadcastUrl' }));
    await settle();

    fireEvent.click(screen.getByRole('button', { name: 'Clear Rescue Query Params After Create' }));
    await settle();

    const banner = screen.getByTestId('rainout-rescue-banner');
    expect(banner).toHaveTextContent('Move Table HG-849201 Online In 60 Seconds');
    const broadcastAnchor = screen.getByTestId(
      'rainout-rescue-broadcast-return'
    ) as HTMLAnchorElement;
    expect(broadcastAnchor).toHaveTextContent('Broadcast Online Club To Table HG-849201 Players');
    expect(broadcastAnchor.href).toBe(
      `https://smarter.poker/tv/HG-849201?rescueUrl=${encodeURIComponent('https://smarter.poker/hub/club-arena?join=76543')}`
    );
  });
});
