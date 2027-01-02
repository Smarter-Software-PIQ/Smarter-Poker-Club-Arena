import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import LiveWaitlistWarmupStrip from '../src/components/common/LiveWaitlistWarmupStrip';
import HostClockBountyCard from '../src/components/home/HostClockBountyCard';
import { useUserStore } from '../src/stores/useUserStore';
import {
  VALID_TABLE_CODE_RE,
  hasExplicitArrivalIntent,
  parseRainoutRescueParams,
  stripRainoutRescueParams,
} from '../src/utils/rainoutRescue';
import {
  LIVE_WAITLIST_WARMUP_STORAGE_KEY,
  PLAYER_TO_HOST_CLOCK_BOUNTY_SOURCE,
  VALID_RETURN_CLOCK_CODE_RE,
  buildLiveWaitlistReturnUrl,
  buildPlayerToHostBountyUrl,
  buildPlayerToHostClockInviteUrl,
  buildPlayerToHostClockShareMessage,
  clearLiveWaitlistWarmupSession,
  dismissLiveWaitlistWarmupSession,
  hasHostRescueQueryContext,
  isPlaceholderPlayerBountyHandle,
  parseLiveWaitlistWarmupParams,
  readLiveWaitlistWarmupSession,
  sanitizePlayerBountyRef,
  sanitizeReturnClockCode,
  stripLiveWaitlistWarmupParams,
  syncLiveWaitlistWarmupSession,
} from '../src/utils/waitlistWarmupBounty';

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

function RouteHarness() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <div>
      <output data-testid="route-path">{location.pathname}</output>
      <output data-testid="route-search">{location.search}</output>
      <button type="button" onClick={() => navigate('/clubs/shark-club')}>
        Go To Club Lobby
      </button>
      <button type="button" onClick={() => navigate('/table/tbl-warmup-9')}>
        Go To Warmup Table
      </button>
      <button type="button" onClick={() => navigate('/?warmup=1&return_clock=ROOM-77')}>
        Arrive From Second Live Clock
      </button>
    </div>
  );
}

describe('Phase 19 return_clock XSS & Open-Redirect sanitization', () => {
  it('accepts valid 4..24 char alphanumeric/hyphen codes in 1:1 parity with VALID_TABLE_CODE_RE and World Hub /table-scan/[code] & /tv/[code]', () => {
    expect(VALID_RETURN_CLOCK_CODE_RE.source).toBe('^[A-Z0-9-]{4,24}$');
    expect(VALID_RETURN_CLOCK_CODE_RE.flags).toContain('i');
    expect(VALID_TABLE_CODE_RE.source).toBe(VALID_RETURN_CLOCK_CODE_RE.source);
    expect(VALID_TABLE_CODE_RE.flags).toBe(VALID_RETURN_CLOCK_CODE_RE.flags);
    expect(buildLiveWaitlistReturnUrl('HG-WAIT01')).toBe(
      'https://smarter.poker/table-scan/HG-WAIT01'
    );
    expect(buildLiveWaitlistReturnUrl('HG-WAIT01')).not.toContain('/join/');

    const validCases: Array<[string, string]> = [
      ['ATX9', 'ATX9'], // exact 4-char lower bound
      ['atx99', 'ATX99'],
      ['hg-wait01', 'HG-WAIT01'],
      ['pc-849201', 'PC-849201'],
      ['hg-849201', 'HG-849201'],
      ['BL-ATX-01', 'BL-ATX-01'],
      ['  room-42-b  ', 'ROOM-42-B'],
      ['ABCDEFGHIJKLMNOP', 'ABCDEFGHIJKLMNOP'], // 16 chars
      ['ABCDEFGHIJKLMNOPQ', 'ABCDEFGHIJKLMNOPQ'], // 17 chars
      ['hg-1234567890123456', 'HG-1234567890123456'], // 19-char World Hub table code
      ['abcd-1234567890123456', 'ABCD-1234567890123456'], // 21-char World Hub table code
      ['ABCDEFGHIJKLMNOPQRSTUVWX', 'ABCDEFGHIJKLMNOPQRSTUVWX'], // exact 24-char upper bound
    ];

    for (const [raw, expectedCode] of validCases) {
      expect(sanitizeReturnClockCode(raw)).toBe(expectedCode);
      const url = buildLiveWaitlistReturnUrl(raw);
      expect(url).toBe(`https://smarter.poker/table-scan/${expectedCode}`);
      expect(url).not.toContain('/join/');
    }
  });

  it('rejects <4 char, underscore, >24 char, javascript:, https:, protocol-relative, path traversal, and XSS payloads cleanly', () => {
    const attacks = [
      '',
      '  ',
      'A',
      'AB',
      'ABC', // < 4 chars rejected so World Hub never silently falls back to HG-LIVE01
      'ATX', // 3-char code rejected
      'H-1', // 3-char hyphenated code rejected
      'BL_ATX_01', // underscore rejected
      'HG_104', // underscore rejected
      'ROOM_42', // underscore rejected
      'A_BC', // underscore rejected
      'ABCDEFGHIJKLMNOPQRSTUVWXY', // 25 chars
      'ABCD-12345678901234567890', // 25 chars
      'javascript:alert(1)',
      'javascript:x',
      'JAVASCRIPT:void(0)',
      'data:text/html,1',
      'vbscript:msgbox',
      'https://evil.co',
      'http://evil.co',
      '//evil.example',
      '/api/admin',
      '../admin',
      '..\\admin',
      'ATX%2F..%2Fevil',
      'ATX?redirect=evil',
      'ATX#evil',
      '<script>alert(1)</script>',
      '<img/onerror=1>',
      'ATX"onclick="1',
      "ATX'onerror='1",
      'ATX`1`',
      'HG 8492',
      'HG\n8492',
      'HG\t8492',
    ];

    for (const bad of attacks) {
      expect(
        sanitizeReturnClockCode(bad),
        `expected return_clock="${bad}" to sanitize to null`
      ).toBeNull();
      expect(buildLiveWaitlistReturnUrl(bad)).toBeNull();
      expect(
        parseLiveWaitlistWarmupParams(new URLSearchParams({ warmup: '1', return_clock: bad }))
          .active
      ).toBe(false);
    }

    expect(sanitizeReturnClockCode(null)).toBeNull();
    expect(sanitizeReturnClockCode(undefined)).toBeNull();
  });

  it('requires warmup=1 or warmup=true alongside valid return_clock and registers arrival intent only for valid {4,24} alphanumeric/hyphen codes', () => {
    expect(parseLiveWaitlistWarmupParams('?warmup=1&return_clock=bl-atx-01')).toEqual({
      active: true,
      clockCode: 'BL-ATX-01',
      returnUrl: 'https://smarter.poker/table-scan/BL-ATX-01',
    });
    expect(parseLiveWaitlistWarmupParams('?warmup=true&return_clock=HG-104')).toEqual({
      active: true,
      clockCode: 'HG-104',
      returnUrl: 'https://smarter.poker/table-scan/HG-104',
    });
    expect(parseLiveWaitlistWarmupParams('?warmup=true&return_clock=HG_104').active).toBe(false);
    expect(parseLiveWaitlistWarmupParams('?warmup=1&return_clock=ATX').active).toBe(false);
    expect(parseLiveWaitlistWarmupParams('?warmup=0&return_clock=BL-ATX-01').active).toBe(false);
    expect(parseLiveWaitlistWarmupParams('?return_clock=BL-ATX-01').active).toBe(false);
    expect(parseLiveWaitlistWarmupParams('?warmup=1').active).toBe(false);

    expect(hasExplicitArrivalIntent('?warmup=1&return_clock=BL-ATX-01')).toBe(true);
    expect(hasExplicitArrivalIntent('?return_clock=BL-ATX-01')).toBe(true);
    expect(hasExplicitArrivalIntent('?return_clock=ATX9')).toBe(true);
    expect(hasExplicitArrivalIntent('?return_clock=ABCD-1234567890123456')).toBe(true);
    expect(hasExplicitArrivalIntent('?return_clock=ABCDEFGHIJKLMNOPQRSTUVWX')).toBe(true);
    expect(hasExplicitArrivalIntent('?return_clock=ABCDEFGHIJKLMNOPQRSTUVWXY')).toBe(false);
    expect(hasExplicitArrivalIntent('?return_clock=javascript:alert(1)')).toBe(false);
    expect(hasExplicitArrivalIntent('?return_clock=AB')).toBe(false);
    expect(hasExplicitArrivalIntent('?return_clock=ATX')).toBe(false);
    expect(hasExplicitArrivalIntent('?return_clock=BL_ATX_01')).toBe(false);
  });

  it('supports ?rainout=1 and ?rainout=true as a rescue arrival alias alongside org title fallback', () => {
    const rainoutOrg = parseRainoutRescueParams('?rainout=1&org=Austin+League');
    expect(rainoutOrg.active).toBe(true);
    expect(rainoutOrg.mode).toBe('rescue');
    expect(rainoutOrg.arrivalMode).toBe('rescue');
    expect(rainoutOrg.eventTitle).toBe('Austin League');
    expect(rainoutOrg.suggestedClubName).toBe('Austin League Online Club');

    const rainoutBool = parseRainoutRescueParams('?rainout=true&table=HG-849201&auto=1');
    expect(rainoutBool.active).toBe(true);
    expect(rainoutBool.mode).toBe('rescue');
    expect(rainoutBool.tableCode).toBe('HG-849201');
    expect(rainoutBool.autoOpenModal).toBe(true);

    expect(parseRainoutRescueParams('?rainout=0&org=Austin+League').active).toBe(false);
    expect(hasExplicitArrivalIntent('?rainout=1&org=Austin+League')).toBe(true);
    expect(hasExplicitArrivalIntent('?rainout=true')).toBe(true);
    expect(hasExplicitArrivalIntent('?rainout=0')).toBe(false);
    expect(
      stripRainoutRescueParams(new URLSearchParams('rainout=1&org=Austin+League&keep=1')).toString()
    ).toBe('keep=1');
  });
});

describe('Phase 19 sessionStorage persistence & LiveWaitlistWarmupStrip runtime behavior', () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    clearLiveWaitlistWarmupSession();
  });

  it('persists return_clock in sessionStorage, rejects tampered sessionStorage payloads, and strips URL params safely', () => {
    const synced = syncLiveWaitlistWarmupSession('?warmup=1&return_clock=hg-8492');
    expect(synced).toEqual({
      clockCode: 'HG-8492',
      returnUrl: 'https://smarter.poker/table-scan/HG-8492',
      dismissed: false,
    });
    expect(readLiveWaitlistWarmupSession()).toEqual(synced);

    // Subsequent internal SPA routes without query string retain the stored session
    expect(syncLiveWaitlistWarmupSession('')).toEqual(synced);

    // Tampered sessionStorage payload is sanitized and rejected on read
    sessionStorage.setItem(
      LIVE_WAITLIST_WARMUP_STORAGE_KEY,
      JSON.stringify({ clockCode: 'javascript:alert(1)', dismissed: false })
    );
    expect(readLiveWaitlistWarmupSession()).toBeNull();

    sessionStorage.setItem(LIVE_WAITLIST_WARMUP_STORAGE_KEY, '{not-valid-json');
    expect(readLiveWaitlistWarmupSession()).toBeNull();

    // stripLiveWaitlistWarmupParams strips warmup + return_clock + player-only title/org, but keeps real host rescue context (auto/rescue/rainout/table)
    expect(
      hasHostRescueQueryContext(
        new URLSearchParams('warmup=1&return_clock=HG-849201&title=Friday%20Poker&org=Austin')
      )
    ).toBe(false);
    expect(
      hasHostRescueQueryContext(
        new URLSearchParams('warmup=1&return_clock=HG-849201&table=BL-ATX-01')
      )
    ).toBe(true);
    expect(
      stripLiveWaitlistWarmupParams(
        new URLSearchParams('warmup=1&return_clock=HG-8492&keep=1')
      ).toString()
    ).toBe('keep=1');
    expect(
      stripLiveWaitlistWarmupParams(
        new URLSearchParams('warmup=1&return_clock=HG-849201&title=Friday%20Poker')
      ).toString()
    ).toBe('');
    expect(
      stripLiveWaitlistWarmupParams(
        new URLSearchParams('warmup=1&return_clock=HG-849201&org=Austin%20League&keep=1')
      ).toString()
    ).toBe('keep=1');
    expect(
      stripLiveWaitlistWarmupParams(
        new URLSearchParams(
          'warmup=1&return_clock=HG-8492&table=BL-ATX-01&auto=1&title=Friday%20Poker'
        )
      ).toString()
    ).toBe('warmup=1&table=BL-ATX-01&auto=1&title=Friday+Poker');
  });

  it('renders LiveWaitlistWarmupStrip, survives internal SPA route transitions via sessionStorage, and dismisses cleanly', () => {
    render(
      <MemoryRouter initialEntries={['/?warmup=1&return_clock=bl-atx-01&keep=1']}>
        <LiveWaitlistWarmupStrip />
        <Routes>
          <Route path="*" element={<RouteHarness />} />
        </Routes>
      </MemoryRouter>
    );

    const strip = screen.getByTestId('live-waitlist-warmup-strip');
    expect(strip).toHaveAttribute('data-clock-code', 'BL-ATX-01');
    expect(screen.getByTestId('live-waitlist-warmup-heading')).toHaveTextContent(
      'Live Waitlist Warmup Mode - Table BL-ATX-01'
    );
    expect(screen.getByTestId('live-waitlist-warmup-note')).toHaveTextContent(
      'Play-Credit Warmup Hands Can Be Exited Instantly At Any Time When Your Live Seat Text Arrives.'
    );

    const returnLink = screen.getByTestId('live-waitlist-warmup-return-link') as HTMLAnchorElement;
    expect(returnLink).toHaveTextContent('Return To Live Waitlist Status');
    expect(returnLink.href).toBe('https://smarter.poker/table-scan/BL-ATX-01');

    // Transition to /clubs/shark-club (no query string) - strip stays mounted from sessionStorage
    fireEvent.click(screen.getByRole('button', { name: 'Go To Club Lobby' }));
    expect(screen.getByTestId('route-path')).toHaveTextContent('/clubs/shark-club');
    expect(screen.getByTestId('route-search')).toHaveTextContent('');
    expect(screen.getByTestId('live-waitlist-warmup-strip')).toBeInTheDocument();
    expect((screen.getByTestId('live-waitlist-warmup-return-link') as HTMLAnchorElement).href).toBe(
      'https://smarter.poker/table-scan/BL-ATX-01'
    );

    // Transition to /table/tbl-warmup-9 - strip still persists
    fireEvent.click(screen.getByRole('button', { name: 'Go To Warmup Table' }));
    expect(screen.getByTestId('route-path')).toHaveTextContent('/table/tbl-warmup-9');
    expect(screen.getByTestId('live-waitlist-warmup-heading')).toHaveTextContent(
      'Live Waitlist Warmup Mode - Table BL-ATX-01'
    );

    // Dismiss hides immediately and marks sessionStorage dismissed
    fireEvent.click(screen.getByTestId('live-waitlist-warmup-dismiss'));
    expect(screen.queryByTestId('live-waitlist-warmup-strip')).not.toBeInTheDocument();
    expect(readLiveWaitlistWarmupSession()).toEqual({
      clockCode: 'BL-ATX-01',
      returnUrl: 'https://smarter.poker/table-scan/BL-ATX-01',
      dismissed: true,
    });

    // Navigating again keeps it dismissed for BL-ATX-01
    fireEvent.click(screen.getByRole('button', { name: 'Go To Club Lobby' }));
    expect(screen.queryByTestId('live-waitlist-warmup-strip')).not.toBeInTheDocument();

    // Arriving from a new live clock code re-activates the strip for the new table
    fireEvent.click(screen.getByRole('button', { name: 'Arrive From Second Live Clock' }));
    expect(screen.getByTestId('live-waitlist-warmup-heading')).toHaveTextContent(
      'Live Waitlist Warmup Mode - Table ROOM-77'
    );
    expect((screen.getByTestId('live-waitlist-warmup-return-link') as HTMLAnchorElement).href).toBe(
      'https://smarter.poker/table-scan/ROOM-77'
    );

    // Dismissing while ?warmup=1&return_clock=ROOM-77 is in the URL strips those query params
    fireEvent.click(screen.getByTestId('live-waitlist-warmup-dismiss'));
    expect(screen.queryByTestId('live-waitlist-warmup-strip')).not.toBeInTheDocument();
    expect(screen.getByTestId('route-search')).toHaveTextContent('');
  });

  it('keeps strip suppressed on remount when sessionStorage already recorded dismissal for the same clock code', () => {
    dismissLiveWaitlistWarmupSession('BL-ATX-01');
    render(
      <MemoryRouter initialEntries={['/?warmup=1&return_clock=BL-ATX-01']}>
        <LiveWaitlistWarmupStrip />
      </MemoryRouter>
    );
    expect(screen.queryByTestId('live-waitlist-warmup-strip')).not.toBeInTheDocument();
  });

  it('never renders strip for malicious or >24-char return_clock query attempts, while keeping 21-char World Hub table codes active', () => {
    const badView = render(
      <MemoryRouter initialEntries={['/?warmup=1&return_clock=https%3A%2F%2Fevil.example']}>
        <LiveWaitlistWarmupStrip />
      </MemoryRouter>
    );
    expect(screen.queryByTestId('live-waitlist-warmup-strip')).not.toBeInTheDocument();
    expect(readLiveWaitlistWarmupSession()).toBeNull();
    badView.unmount();

    const tooLongView = render(
      <MemoryRouter initialEntries={['/?warmup=1&return_clock=ABCDEFGHIJKLMNOPQRSTUVWXY']}>
        <LiveWaitlistWarmupStrip />
      </MemoryRouter>
    );
    expect(screen.queryByTestId('live-waitlist-warmup-strip')).not.toBeInTheDocument();
    expect(readLiveWaitlistWarmupSession()).toBeNull();
    tooLongView.unmount();

    render(
      <MemoryRouter initialEntries={['/?warmup=1&return_clock=abcd-1234567890123456']}>
        <LiveWaitlistWarmupStrip />
      </MemoryRouter>
    );
    const strip = screen.getByTestId('live-waitlist-warmup-strip');
    expect(strip).toHaveAttribute('data-clock-code', 'ABCD-1234567890123456');
    expect((screen.getByTestId('live-waitlist-warmup-return-link') as HTMLAnchorElement).href).toBe(
      'https://smarter.poker/table-scan/ABCD-1234567890123456'
    );
  });
});

describe('Phase 19 buildPlayerToHostClockInviteUrl & HostClockBountyCard share/clipboard flow', () => {
  const originalShare = navigator.share;
  const originalCanShare = navigator.canShare;
  const originalClipboard = navigator.clipboard;

  beforeEach(() => {
    vi.clearAllMocks();
    useUserStore.setState({
      user: {
        id: 'user-uuid-42',
        username: 'kingfish_login',
        alias: 'KingFish',
        display_name: 'Legal Real Name Never Used',
        avatar_url: null,
        vip_level: 'gold',
        created_at: '2026-01-01T00:00:00Z',
      },
      isAuthenticated: true,
      isLoading: false,
    });
  });

  afterEach(() => {
    cleanup();
    Object.defineProperty(navigator, 'share', {
      value: originalShare,
      configurable: true,
    });
    Object.defineProperty(navigator, 'canShare', {
      value: originalCanShare,
      configurable: true,
    });
    Object.defineProperty(navigator, 'clipboard', {
      value: originalClipboard,
      configurable: true,
    });
  });

  it('encodes canonical UUID ref_player + optional ref_handle, rejects placeholder Player/Guest/Anonymous/User, and supports handle-only input', () => {
    expect(PLAYER_TO_HOST_CLOCK_BOUNTY_SOURCE).toBe('club_arena_bounty');
    expect(buildPlayerToHostClockInviteUrl).toBe(buildPlayerToHostBountyUrl);

    // Canonical UUID + human handle emits BOTH ref_player=<UUID> and ref_handle=<handle>
    const sampleUuid = '550e8400-e29b-41d4-a716-446655440000';
    expect(buildPlayerToHostBountyUrl(sampleUuid, 'KingFish')).toBe(
      `https://smarter.poker/start/home-game?ref_player=${sampleUuid}&ref_handle=KingFish&utm_source=club_arena_bounty`
    );
    expect(buildPlayerToHostBountyUrl({ userId: sampleUuid, alias: 'KingFish' })).toBe(
      `https://smarter.poker/start/home-game?ref_player=${sampleUuid}&ref_handle=KingFish&utm_source=club_arena_bounty`
    );

    // Canonical UUID + placeholder handle ('Player', 'Guest', 'Anonymous', 'User') omits ref_handle cleanly
    for (const placeholder of [
      'Player',
      'player',
      'GUEST',
      'guest',
      'Anonymous',
      'user',
      '  Player  ',
    ]) {
      expect(isPlaceholderPlayerBountyHandle(placeholder)).toBe(true);
      expect(sanitizePlayerBountyRef(placeholder)).toBeNull();
      expect(buildPlayerToHostBountyUrl(placeholder)).toBe(
        'https://smarter.poker/start/home-game?utm_source=club_arena_bounty'
      );
      expect(buildPlayerToHostBountyUrl(sampleUuid, placeholder)).toBe(
        `https://smarter.poker/start/home-game?ref_player=${sampleUuid}&utm_source=club_arena_bounty`
      );
    }

    // Handle-only input falls back cleanly to ref_player=<handle> without duplicate ref_handle
    expect(buildPlayerToHostBountyUrl('KingFish')).toBe(
      'https://smarter.poker/start/home-game?ref_player=KingFish&utm_source=club_arena_bounty'
    );
    expect(buildPlayerToHostBountyUrl(null, 'KingFish')).toBe(
      'https://smarter.poker/start/home-game?ref_player=KingFish&utm_source=club_arena_bounty'
    );
    expect(buildPlayerToHostBountyUrl('Shark 99')).toBe(
      'https://smarter.poker/start/home-game?ref_player=Shark%2099&utm_source=club_arena_bounty'
    );
    expect(buildPlayerToHostBountyUrl('ace+high@club_1')).toBe(
      'https://smarter.poker/start/home-game?ref_player=acehighclub_1&utm_source=club_arena_bounty'
    );
    expect(buildPlayerToHostBountyUrl(54321)).toBe(
      'https://smarter.poker/start/home-game?ref_player=54321&utm_source=club_arena_bounty'
    );

    // Phase 25: diacritic folding & punctuation stripping (@, ', #, (, )) for 100% parity with World Hub cleanRefPlayerToken
    const worldHubCleanRefRe = /^[A-Za-z0-9_.-]+(?: [A-Za-z0-9_.-]+)*$/;
    const hardenedHandleCases: Array<[string, string]> = [
      ['@KingFish', 'KingFish'],
      ["José 'El Toro' #1 (ATX)", 'Jose El Toro 1 ATX'],
      ["O'Malley's #7 (VIP)", 'OMalleys 7 VIP'],
      ['O\u2019Malley (#99)', 'OMalley 99'],
      ['René_99', 'Rene_99'],
      ['Łukasz-Müller', 'Lukasz-Muller'],
      ['François.Øst', 'Francois.Ost'],
    ];
    for (const [rawHandle, expectedToken] of hardenedHandleCases) {
      const sanitized = sanitizePlayerBountyRef(rawHandle);
      expect(sanitized).toBe(expectedToken);
      expect(sanitized!.length).toBeGreaterThanOrEqual(2);
      expect(sanitized!.length).toBeLessThanOrEqual(64);
      expect(worldHubCleanRefRe.test(sanitized!)).toBe(true);
    }

    for (const wrappedPlaceholder of [
      '@Player',
      '(Guest)',
      '#Anonymous',
      "'user'",
      'null',
      'undefined',
      'none',
      'A',
      '@x',
      '#@()',
    ]) {
      expect(sanitizePlayerBountyRef(wrappedPlaceholder)).toBeNull();
    }

    for (const unsafe of [
      '',
      '   ',
      null,
      undefined,
      '<script>alert(1)</script>',
      'javascript:alert(1)',
      'https://evil.example/phish',
      'bad/slash',
      'onload=alert(1)',
      'x'.repeat(65),
    ]) {
      expect(sanitizePlayerBountyRef(unsafe as string | null | undefined)).toBeNull();
      expect(buildPlayerToHostBountyUrl(unsafe as string | null | undefined)).toBe(
        'https://smarter.poker/start/home-game?utm_source=club_arena_bounty'
      );
    }

    const msg = buildPlayerToHostClockShareMessage(sampleUuid, 'KingFish');
    expect(msg.url).toBe(
      `https://smarter.poker/start/home-game?ref_player=${sampleUuid}&ref_handle=KingFish&utm_source=club_arena_bounty`
    );
    expect(msg.title).toContain('4K Smart TV');
  });

  it('uses canonical user.id as ref_player alongside poker alias as ref_handle (never legal display_name or Player placeholder)', async () => {
    const shareMock = vi.fn().mockResolvedValue(undefined);
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { value: shareMock, configurable: true });
    Object.defineProperty(navigator, 'canShare', { value: () => true, configurable: true });
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    const view = render(<HostClockBountyCard />);

    const card = screen.getByTestId('host-clock-bounty-card');
    const expectedUrl =
      'https://smarter.poker/start/home-game?ref_player=user-uuid-42&ref_handle=KingFish&utm_source=club_arena_bounty';
    expect(card).toHaveAttribute('data-invite-url', expectedUrl);
    expect(card).toHaveTextContent('Bring Free 4K Smart TV Clocks To Your Weekly Live Game');

    const shareBtn = screen.getByTestId('host-clock-bounty-share-btn');
    expect(shareBtn).toHaveTextContent('Share Free 4K Clock With Host');

    await act(async () => {
      fireEvent.click(shareBtn);
    });

    await waitFor(() =>
      expect(shareMock).toHaveBeenCalledWith(
        expect.objectContaining({
          url: expectedUrl,
        })
      )
    );
    expect(shareBtn).toHaveTextContent('Host Invite Shared');

    // When alias is unset and useUserStore falls back to username: 'Player', ref_player uses canonical user.id without 'Player' clobber
    act(() => {
      useUserStore.setState({
        user: {
          id: 'user-uuid-42',
          username: 'Player',
          alias: null,
          display_name: 'Legal Real Name Never Used',
          avatar_url: null,
          vip_level: 'gold',
          created_at: '2026-01-01T00:00:00Z',
        },
      });
    });
    expect(screen.getByTestId('host-clock-bounty-card')).toHaveAttribute(
      'data-invite-url',
      'https://smarter.poker/start/home-game?ref_player=user-uuid-42&utm_source=club_arena_bounty'
    );

    // Compact ShareInviteSheet caller with userId + placeholder 'Player' inviterAlias preserves UUID without ref_handle=Player
    view.rerender(
      <HostClockBountyCard variant="compact" userId="account-uuid-9" playerHandle="Player" />
    );
    expect(screen.getByTestId('host-clock-bounty-card')).toHaveAttribute(
      'data-invite-url',
      'https://smarter.poker/start/home-game?ref_player=account-uuid-9&utm_source=club_arena_bounty'
    );

    // Diacritic and @/'/#/(/) handle emitted by HostClockBountyCard is normalized for World Hub cleanRefPlayerToken
    view.rerender(
      <HostClockBountyCard userId="account-uuid-9" playerHandle="José '@King' #1 (ATX)" />
    );
    expect(screen.getByTestId('host-clock-bounty-card')).toHaveAttribute(
      'data-invite-url',
      'https://smarter.poker/start/home-game?ref_player=account-uuid-9&ref_handle=Jose%20King%201%20ATX&utm_source=club_arena_bounty'
    );
  });

  it('falls back to clipboard when navigator.share is unavailable or refused, and supports 1-tap Copy 4K Clock Link', async () => {
    const refusedShare = vi
      .fn()
      .mockRejectedValue(
        Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })
      );
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { value: refusedShare, configurable: true });
    Object.defineProperty(navigator, 'canShare', { value: () => true, configurable: true });
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    render(<HostClockBountyCard userIdOrHandle="TuesdayHostPlayer" />);

    const expectedUrl =
      'https://smarter.poker/start/home-game?ref_player=TuesdayHostPlayer&utm_source=club_arena_bounty';
    const shareBtn = screen.getByTestId('host-clock-bounty-share-btn');
    await act(async () => {
      fireEvent.click(shareBtn);
    });

    await waitFor(() => expect(writeTextMock).toHaveBeenCalledTimes(1));
    expect(writeTextMock.mock.calls[0][0]).toContain(expectedUrl);
    expect(shareBtn).toHaveTextContent('Host Invite Link Copied');

    // Direct 1-tap Copy 4K Clock Link button copies the exact bare URL
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
    writeTextMock.mockClear();

    const copyBtn = screen.getByTestId('host-clock-bounty-copy-btn');
    await act(async () => {
      fireEvent.click(copyBtn);
    });

    await waitFor(() => expect(writeTextMock).toHaveBeenCalledWith(expectedUrl));
    expect(copyBtn).toHaveTextContent('4K Clock Link Copied');
  });

  it('shows manual selectable fallback input when both share and clipboard are unavailable', async () => {
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('Blocked')) },
      configurable: true,
    });
    const origExecCommand = document.execCommand;
    Object.defineProperty(document, 'execCommand', {
      value: vi.fn().mockReturnValue(false),
      configurable: true,
    });

    try {
      render(<HostClockBountyCard userIdOrHandle="FallbackHero" />);
      await act(async () => {
        fireEvent.click(screen.getByTestId('host-clock-bounty-copy-btn'));
      });
      const fallbackInput = (await screen.findByLabelText(
        'Host 4K Clock Invite Link'
      )) as HTMLInputElement;
      expect(fallbackInput.value).toBe(
        'https://smarter.poker/start/home-game?ref_player=FallbackHero&utm_source=club_arena_bounty'
      );
    } finally {
      Object.defineProperty(document, 'execCommand', {
        value: origExecCommand,
        configurable: true,
      });
    }
  });
});

describe('Phase 19 #SmarterDesign & house-law source contracts', () => {
  const files = [
    'src/utils/rainoutRescue.ts',
    'src/utils/waitlistWarmupBounty.ts',
    'src/components/common/LiveWaitlistWarmupStrip.tsx',
    'src/components/common/LiveWaitlistWarmupStrip.module.css',
    'src/components/home/HostClockBountyCard.tsx',
    'src/components/home/HostClockBountyCard.module.css',
  ];

  it('enforces zero em/en-dashes, zero :hover CSS rules, zero raw Web Share/Clipboard calls, and strict #SmarterDesign hues', () => {
    const dashPattern = /[\u2013\u2014]/;
    const rawSharePattern =
      /navigator\s*(?:as[^)]*\))?\.\s*(?:share|canShare)\b|clipboard\s*\??\.\s*writeText\b/;
    const bannedKeywords = /\b(yellow|gold|amber|purple|violet|pink|magenta|fuchsia)\b/i;

    for (const rel of files) {
      const raw = readRepo(rel);
      const code = stripComments(raw);
      expect(code, `${rel} must contain zero em/en-dashes`).not.toMatch(dashPattern);

      if (rel.endsWith('.ts') || rel.endsWith('.tsx')) {
        expect(code, `${rel} must route sharing through src/lib/share.ts`).not.toMatch(
          rawSharePattern
        );
      }

      if (rel.endsWith('.css')) {
        expect(code, `${rel} must contain zero :hover rules`).not.toContain(':hover');
        expect(code, `${rel} must contain zero banned color keywords`).not.toMatch(bannedKeywords);
        for (const hex of code.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []) {
          const { h: hue, s } = hexToHueAndSat(hex);
          if (s < 0.15) continue;
          expect(hue >= 25 && hue <= 75, `${rel} banned yellow/gold hex ${hex}`).toBe(false);
          expect(hue >= 260 && hue <= 345, `${rel} banned purple/pink hex ${hex}`).toBe(false);
        }
      }
    }

    const appTsx = readRepo('src/App.tsx');
    expect(appTsx).toContain(
      "const LiveWaitlistWarmupStrip = lazyWithRetry(\n  () => import('./components/common/LiveWaitlistWarmupStrip')\n);"
    );
    expect(appTsx).toContain('<LiveWaitlistWarmupStrip />');

    const homeTsx = readRepo('src/pages/HomePage.tsx');
    expect(homeTsx).toContain(
      "const HostClockBountyCard = lazyWithRetry(() => import('../components/home/HostClockBountyCard'));"
    );
    expect(homeTsx).toContain('<HostClockBountyCard />');

    const shareSheetTsx = readRepo('src/components/club/ShareInviteSheet.tsx');
    expect(shareSheetTsx).toContain('<HostClockBountyCard');
    expect(shareSheetTsx).toContain('variant="compact"');
  });
});
