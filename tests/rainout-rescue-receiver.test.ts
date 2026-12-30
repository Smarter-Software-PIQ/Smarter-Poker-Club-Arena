import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  userId: 'rescue-host-1',
  memberships: vi.fn(),
  ownedUnions: vi.fn(),
  navigate: vi.fn(),
  toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() },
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
  ClubsService: { getUserMemberships: h.memberships },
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
  default: { light: vi.fn(), medium: vi.fn() },
}));
vi.mock('../src/utils/playPremiumSfx', () => ({ playPremiumSfx: vi.fn() }));
vi.mock('../src/components/navigation/GlobalHeader', () => ({ default: () => null }));
vi.mock('../src/components/home/FloatingOrbs', () => ({ default: () => null }));
vi.mock('../src/components/home/CarouselSection', () => ({
  default: () => React.createElement('div', { 'data-testid': 'carousel-stub' }),
}));
vi.mock('../src/components/home/ClubContextMenu', () => ({ default: () => null }));
vi.mock('../src/components/modals/CreateClubModal', () => ({
  default: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? React.createElement('div', { role: 'dialog', 'aria-label': 'Create A Club' }) : null,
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
import { parseRainoutRescueParams, stripRainoutRescueParams } from '../src/utils/rainoutRescue';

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

  it('normalizes gameFormat across aliases and defaults unknown values to NLH', () => {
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

  it('clamps expectedPlayers to 2..200 and defaults missing or invalid inputs to 9', () => {
    expect(parseRainoutRescueParams(new URLSearchParams('rescue=1')).expectedPlayers).toBe(9);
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

  it('parses horsesEnabled boolean flag and strips all rescue params cleanly', () => {
    expect(parseRainoutRescueParams(new URLSearchParams('rescue=1&horses=1')).horsesEnabled).toBe(
      true
    );
    expect(
      parseRainoutRescueParams(new URLSearchParams('rescue=1&horses=true')).horsesEnabled
    ).toBe(true);
    expect(parseRainoutRescueParams(new URLSearchParams('rescue=1&horses=0')).horsesEnabled).toBe(
      false
    );
    expect(
      parseRainoutRescueParams(new URLSearchParams('rescue=1&horses=false')).horsesEnabled
    ).toBe(false);
    expect(parseRainoutRescueParams(new URLSearchParams('rescue=1')).horsesEnabled).toBe(false);

    const stripped = stripRainoutRescueParams(
      new URLSearchParams('rescue=1&table=HG-849201&format=PLO4&players=8&horses=1&utm_source=qr')
    );
    expect(stripped.toString()).toBe('utm_source=qr');
  });
});

describe('Rainout Rescue #SmarterDesign source contracts', () => {
  const homeTsx = readRepo('src/pages/HomePage.tsx');
  const homeCss = readRepo('src/pages/HomePage.module.css');
  const utilTs = readRepo('src/utils/rainoutRescue.ts');

  const cssStart = homeCss.indexOf('.rainoutRescueBanner');
  const rescueCssSlice = cssStart >= 0 ? homeCss.slice(cssStart) : '';

  const tsxStart = homeTsx.indexOf('data-testid="rainout-rescue-banner"');
  const rescueTsxSlice =
    tsxStart >= 0 ? homeTsx.slice(Math.max(0, tsxStart - 120), tsxStart + 2600) : '';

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
  });

  it('enforces zero em-dashes or en-dashes across rainoutRescue.ts, HomePage code, and Rainout Rescue CSS', () => {
    const dashPattern = /[\u2013\u2014]/;
    expect(utilTs).not.toMatch(dashPattern);
    expect(stripComments(homeTsx)).not.toMatch(dashPattern);
    expect(rescueTsxSlice).not.toMatch(dashPattern);
    expect(rescueCssSlice).not.toMatch(dashPattern);
  });

  it('locks #SmarterDesign slate/cobalt/sky/emerald tokens and zero banned yellow/gold/amber/purple/pink colors', () => {
    expect(rescueCssSlice.length).toBeGreaterThan(200);
    expect(rescueCssSlice).toContain('#0b1324');
    expect(rescueCssSlice).toContain('rgba(15, 23, 42, 0.92)');
    expect(rescueCssSlice).toContain('#1d4ed8');
    expect(rescueCssSlice).toContain('#f8fafc');
    expect(rescueCssSlice).toContain('#38bdf8');
    expect(rescueCssSlice).toContain('#10b981');
    expect(rescueCssSlice).toContain('#060d1a');

    // HomePage.module.css house rule: zero :hover rules
    expect(stripComments(homeCss)).not.toContain(':hover');

    // Zero banned named colors or hex hues (yellow/gold/amber: 25..75 deg, purple/violet/pink/magenta: 260..345 deg)
    const bannedKeywords = /\b(yellow|gold|amber|purple|violet|pink|magenta|fuchsia)\b/i;
    expect(stripComments(rescueCssSlice)).not.toMatch(bannedKeywords);
    expect(stripComments(rescueTsxSlice)).not.toMatch(bannedKeywords);

    const hexMatches = [
      ...(stripComments(rescueCssSlice).match(/#[0-9a-fA-F]{3,8}\b/g) ?? []),
      ...(stripComments(rescueTsxSlice).match(/#[0-9a-fA-F]{3,8}\b/g) ?? []),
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

describe('HomePage Rainout Rescue Banner runtime behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    h.bus.clear();
    h.memberships.mockResolvedValue([]);
    h.ownedUnions.mockResolvedValue([]);
  });

  afterEach(cleanup);

  it('does not render the banner when rescue is absent', async () => {
    mountHome('/');
    await settle();
    expect(screen.queryByTestId('rainout-rescue-banner')).not.toBeInTheDocument();
  });

  it('renders banner with table code, format, seats, Horses pill, and opens Create / Join modals', async () => {
    mountHome('/?rescue=1&table=hg-849201&format=omaha&players=9&horses=1');
    await settle();
    const banner = await screen.findByTestId('rainout-rescue-banner');
    expect(banner).toHaveTextContent('Rainout Rescue Ready');
    expect(banner).toHaveTextContent('Move Table HG-849201 Online In 60 Seconds');
    expect(banner).toHaveTextContent('Format: PLO4');
    expect(banner).toHaveTextContent('Seats: 9 Players');
    expect(banner).toHaveTextContent('AI Horse Seat-Fillers Ready');

    fireEvent.click(screen.getByRole('button', { name: 'Create Private Rescue Club' }));
    expect(await screen.findByRole('dialog', { name: 'Create A Club' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Enter Existing Club Code' }));
    expect(await screen.findByRole('dialog', { name: 'Join A Club' })).toBeInTheDocument();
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
