import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
  }: {
    isOpen: boolean;
    onClose: () => void;
    rescueDefaults?: CreateClubRescueDefaults | null;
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
  default: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? React.createElement('div', { role: 'dialog', 'aria-label': 'Join A Club' }) : null,
}));
vi.mock('../src/components/daily-bonus/DailyBonusEntry', () => ({ default: () => null }));
vi.mock('../src/components/home/PendingInviteForward', () => ({ default: () => null }));

import HomePage, * as HomePageModule from '../src/pages/HomePage';
import {
  buildRainoutRescueClubDefaults,
  buildWorldHubRescueReturnUrl,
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

  it('activates only when rescue is 1 or true and rejects inactive states', () => {
    expect(parseRainoutRescueParams(new URLSearchParams('rescue=1')).active).toBe(true);
    expect(parseRainoutRescueParams(new URLSearchParams('rescue=true')).active).toBe(true);
    expect(parseRainoutRescueParams(new URLSearchParams('rescue=TRUE')).active).toBe(true);

    for (const inactive of [
      '',
      'rescue=0',
      'rescue=false',
      'rescue=2',
      'rescue=yes',
      'table=HG-849201',
    ]) {
      expect(
        parseRainoutRescueParams(new URLSearchParams(inactive)).active,
        `expected ${inactive || '(empty)'} to be inactive`
      ).toBe(false);
    }
  });

  it('validates and uppercases HG-*, BL-*, CH-*, and 2..4 prefix table codes', () => {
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
  });

  it('rejects XSS, injection, and malformed table codes as null', () => {
    const malformed = [
      '<script>alert(1)</script>',
      'HG-849201"><img src=x onerror=alert(1)>',
      'javascript:alert(1)',
      'H-849201',
      'ABCDE-849201',
      'HG-12',
      'HG-12345678901234567',
      'HG_849201',
      'HG-849 201',
      '849201',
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

  it('builds World Hub /tv/<CODE>?rescueUrl=... broadcast return URLs and rejects invalid inputs', () => {
    const fullUrl = 'https://smarter.poker/hub/club-arena?join=54321';
    expect(buildWorldHubRescueReturnUrl('hg-849201', fullUrl)).toBe(
      `https://smarter.poker/tv/HG-849201?rescueUrl=${encodeURIComponent(fullUrl)}`
    );

    expect(buildWorldHubRescueReturnUrl('BL-AUSTIN99', 54321)).toBe(
      `https://smarter.poker/tv/BL-AUSTIN99?rescueUrl=${encodeURIComponent('https://smarter.poker/hub/club-arena?join=54321')}`
    );

    expect(buildWorldHubRescueReturnUrl('CH-GALA2026', '/hub/club-arena/invite/54321')).toBe(
      `https://smarter.poker/tv/CH-GALA2026?rescueUrl=${encodeURIComponent('https://smarter.poker/hub/club-arena/invite/54321')}`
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
  const homeTsx = readRepo('src/pages/HomePage.tsx');
  const homeCss = readRepo('src/pages/HomePage.module.css');
  const utilTs = readRepo('src/utils/rainoutRescue.ts');
  const modalTsx = readRepo('src/components/modals/CreateClubModal.tsx');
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
    expect(homeTsx).toContain('Move Table ${rescueContext.tableCode} Online In 60 Seconds');
    expect(homeTsx).toContain('Move Your Live Poker Night Online In 60 Seconds');
    expect(homeTsx).toContain('Format: ${rescueContext.gameFormat}');
    expect(homeTsx).toContain('Seats: ${rescueContext.expectedPlayers} Players');
    expect(homeTsx).toContain('AI Horse Seat-Fillers Ready');
    expect(homeTsx).toContain('Create Private Rescue Club');
    expect(homeTsx).toContain('Enter Existing Club Code');
    expect(homeTsx).toContain('aria-label="Dismiss Rainout Rescue Banner"');
    expect(modalTsx).toContain('data-testid="rainout-rescue-modal-preset"');
    expect(modalTsx).toContain('data-testid="rainout-rescue-broadcast-return"');
    expect(modalTsx).toContain("from '../../lib/copyToClipboard'");
    expect(stripComments(modalTsx)).not.toMatch(/clipboard\s*\??\.\s*writeText\b/);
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
});
