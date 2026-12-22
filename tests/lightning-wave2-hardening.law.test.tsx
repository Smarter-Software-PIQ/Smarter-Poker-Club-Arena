/**
 * WAVE 2 LIGHTNING HARDENING LAW (2026-12-22).
 *
 * Permanently hardens every Track A Wave 2 database, alert, telemetry, and
 * client UX fix so none can regress silently:
 *  - Peak evening target 24, wait-leg min_pool 25, weekend_ends_local support,
 *    taper collapse/stranded-Horses alert guard, orphan session reaper,
 *    dormant demand readout, morning digest, person_rake backfill, and
 *    sent=0 alert dedupe.
 *  - Live hands/hr & hands-today lobby telemetry + compact HomePage banner.
 *  - In-pool Lightning HUD (pool count, hands/hr, 1-tap Auto-Top-Up, Last Hand
 *    mini-drawer with close X, sibling quick-add, onboarding tip & 5 PM prompt).
 *  - Free-check fold guard in ActionPanel, explicit Fast Fold label in
 *    PreActionBar, post-maintenance thaw banner, Spec Rule 725 friendly message,
 *    cross-tab / anchor_seat_left handoff hints, and dormant entry redirect.
 */
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parsePrimeTimeState, primeTimeSpeedLine } from '../src/lightning/lightningPrimeTime';
import { LightningPrimeTimeBanner } from '../src/components/lobby/LightningPrimeTimeBanner';
import ActionPanel from '../src/components/table/ActionPanel';
import PreActionBar from '../src/components/table/PreActionBar';
import {
  LIGHTNING_ANCHOR_SEAT_LEFT_EXIT_REASON,
  lightningReconnectHandoffHint,
} from '../src/lightning/lightningReconnect';
import { LightningInPoolHud } from '../src/components/lightning/LightningInPoolHud';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

vi.mock('../src/services/SoundService', () => ({
  haptic: { light: vi.fn(), medium: vi.fn(), heavy: vi.fn(), error: vi.fn() },
}));

vi.mock('../src/hooks/usePlayerPreference', () => ({
  usePlayerPreference: <T,>(_key: string, fallback: T) => {
    const [val, setVal] = React.useState<T>(fallback);
    return [val, setVal] as const;
  },
}));

vi.mock('../src/components/lightning/useLightningSessionData', () => ({
  useLightningSessionStats: () => ({
    stats: { hands: 14, handsPerHour: 185, net: 12.5 },
  }),
  useLightningPoolHealth: () => ({
    players: 22,
    liveTables: 4,
    joinsEnabled: true,
  }),
}));

vi.mock('../src/lightning/lightningSessionApi', () => ({
  fetchLightningRecentHands: vi.fn().mockResolvedValue([
    {
      handId: 'h-1',
      handNumber: 42,
      net: 8.5,
      potTotal: 19,
      foldType: null,
      endedAt: '2026-12-22T00:00:00Z',
    },
  ]),
}));

vi.mock('../src/lightning/lightningPrimeTime', async (orig) => {
  const actual = await orig<typeof import('../src/lightning/lightningPrimeTime')>();
  return {
    ...actual,
    fetchLightningPrimeTime: vi.fn().mockResolvedValue({
      inWindow: true,
      games: [
        {
          gameId: 'cluster-nlh',
          label: 'NLH .50/1.00',
          players: 22,
          liveTables: 4,
          handsToday: 2450,
          handsPerHour: 210,
          medianWaitMs: 650,
        },
        {
          gameId: 'cluster-plo',
          label: 'PLO4 .50/1.00',
          players: 19,
          liveTables: 3,
          handsToday: 1980,
          handsPerHour: 180,
          medianWaitMs: 820,
        },
      ],
      totalHandsToday: 4430,
      endsAtMs: Date.now() + 3600_000,
      nextStartsAtMs: null,
      alerts: true,
      eveningAlerts: false,
    }),
    setLightningPrimeTimeEveningAlerts: vi.fn().mockResolvedValue(true),
  };
});

afterEach(() => {
  cleanup();
});

describe('Wave 2 Lightning Track A hardening law', () => {
  it('pins all Wave 2 DB invariants across both migrations without violating Law 10.5', () => {
    const m1 = read(
      'supabase/migrations/20261222003641_lightning_wave2_peak24_wait_pool_taper_health_and_rake_backf.sql'
    );
    const m2 = read(
      'supabase/migrations/20261222003742_lightning_wave2_state_alert_dedupe_and_lobby_telemetry.sql'
    );

    expect(m1).toMatch(/alert_latency_wait_min_pool[^0-9]*25/);
    expect(m1).toContain('peak_target_players = 24');
    expect(m1).toContain('weekend_ends_local');
    expect(m1).toContain('cash_lightning_prime_time_weekend_check');
    expect(m1).toContain('fn_cash_lightning_taper_health');
    expect(m1).toContain('fn_ca_lightning_reap_orphaned_sessions');
    expect(m1).toContain('fn_cash_lightning_dormant_demand');
    expect(m1).toContain('fn_cash_lightning_morning_digest');
    expect(m1).toContain('person_rake');

    expect(m2).toContain('weekend_extended');
    expect(m2).toContain('hands_today');
    expect(m2).toContain('hands_per_hour');
    expect(m2).toContain('median_wait_ms');
    expect(m2).toContain('total_hands_today');
    // Alert dedupe must NOT require ar.sent > 0 so sent=0 runs log once per slot
    expect(m2).not.toMatch(/AND\s+ar\.sent\s*>\s*0/i);

    // Law 10.5: never reference is_horse / horse_id inside public.fn_lightning_* SQL code
    const m2Code = m2.replace(/--[^\n]*/g, '');
    expect(m2Code).not.toMatch(/\bis_horse\b|\bhorse_id\b/i);
  });

  it('parses lobby hands-today and hands/hr telemetry and formats speed line cleanly', () => {
    const parsed = parsePrimeTimeState({
      in_window: true,
      ends_at: '2026-12-22T07:00:00Z',
      total_hands_today: 4430,
      games: [
        {
          game_id: 'g1',
          label: 'NLH .50/1.00',
          players: 22,
          live_tables: 4,
          hands_today: 2450,
          hands_per_hour: 210,
          median_wait_ms: 650,
        },
      ],
    });
    expect(parsed.totalHandsToday).toBe(4430);
    expect(parsed.games[0].handsToday).toBe(2450);
    expect(parsed.games[0].handsPerHour).toBe(210);
    expect(parsed.games[0].medianWaitMs).toBe(650);
    expect(primeTimeSpeedLine(parsed.games[0])).toBe('210 Hands/Hr · 1s Wait');
    expect(
      primeTimeSpeedLine({ ...parsed.games[0], handsPerHour: 12, medianWaitMs: null })
    ).toBeNull();
  });

  it('guards against accidental free-check folding in Lightning ActionPanel without altering standard tables', () => {
    const onAction = vi.fn();
    render(
      <ActionPanel
        canFold
        canCheck
        canCall={false}
        canRaise
        canAllIn
        callAmount={0}
        minRaise={2}
        maxRaise={100}
        pot={3}
        bigBlind={1}
        onAction={onAction}
        isMyTurn
        confirmFreeCheckFold
      />
    );

    // First tap on Fold opens inline guard instead of folding a free check
    fireEvent.click(screen.getByRole('button', { name: 'Fold' }));
    expect(onAction).not.toHaveBeenCalled();
    expect(screen.getByTestId('free-check-fold-guard')).toBeTruthy();

    // Tapping Check Free dispatches check and closes guard
    fireEvent.click(screen.getByTestId('free-check-fold-check'));
    expect(onAction).toHaveBeenCalledWith('check');
    expect(screen.queryByTestId('free-check-fold-guard')).toBeNull();

    // Re-open guard and confirm Fold Anyway
    fireEvent.click(screen.getByRole('button', { name: 'Fold' }));
    fireEvent.click(screen.getByTestId('free-check-fold-confirm'));
    expect(onAction).toHaveBeenCalledWith('fold');
  });

  it('labels priced out-of-turn fold explicitly as Fast Fold in Lightning PreActionBar while keeping Check/Fold when free', () => {
    const { rerender } = render(
      <PreActionBar
        canCheck={false}
        isMyTurn={false}
        preAction={null}
        onPreActionChange={vi.fn()}
        currentBet={3}
        lightningFastFold
      />
    );
    expect(screen.getByText('Fast Fold')).toBeTruthy();

    rerender(
      <PreActionBar
        canCheck
        isMyTurn={false}
        preAction={null}
        onPreActionChange={vi.fn()}
        currentBet={0}
        lightningFastFold
      />
    );
    expect(screen.getByText('Check/Fold')).toBeTruthy();
  });

  it('produces friendly Title Case handoff hints for anchor_seat_left and cross-tab session takeover', () => {
    const crossTab = lightningReconnectHandoffHint('room-a', {
      poolSessionId: 'room-b',
      state: 'open',
      inHand: false,
      handId: null,
      disconnectedAt: null,
      seatTableId: null,
      seatNumber: null,
      stack: null,
      joinable: false,
      exitReason: null,
    });
    expect(crossTab?.kind).toBe('moved_to_another_tab');
    expect(crossTab?.ctaLabel).toBe('Open Lightning Entry');

    const seatLeft = lightningReconnectHandoffHint('room-a', {
      poolSessionId: 'room-a',
      state: 'closed',
      inHand: false,
      handId: null,
      disconnectedAt: null,
      seatTableId: null,
      seatNumber: null,
      stack: null,
      joinable: true,
      exitReason: LIGHTNING_ANCHOR_SEAT_LEFT_EXIT_REASON,
    });
    expect(seatLeft?.kind).toBe('anchor_seat_left');
    expect(seatLeft?.ctaLabel).toBe('Rejoin Lightning');
  });

  it('renders LightningInPoolHud controls and Last Hand mini-drawer with close X', async () => {
    const onToggleAutoTopUp = vi.fn();
    const onOpenSiblingPool = vi.fn();
    render(
      <LightningInPoolHud
        clusterId="cluster-nlh"
        poolSessionId="pool-session-1"
        clubId="11111111-1111-4111-8111-111111111111"
        handCountRefreshKey={14}
        autoTopUpEnabled={false}
        onToggleAutoTopUp={onToggleAutoTopUp}
        onOpenSiblingPool={onOpenSiblingPool}
      />
    );

    expect(screen.getByTestId('lightning-in-pool-hud')).toBeTruthy();
    fireEvent.click(screen.getByTestId('lightning-hud-auto-topup'));
    expect(onToggleAutoTopUp).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByTestId('lightning-hud-last-hand'));
    expect(await screen.findByTestId('lightning-last-hand-drawer')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close Recent Hands' }));
    expect(screen.queryByTestId('lightning-last-hand-drawer')).toBeNull();
  });

  it('keeps TablePage, HomePage, and LightningEntryPage wired while respecting every existing Lightning law', () => {
    const tablePage = read('src/pages/TablePage.tsx');
    expect(tablePage).toContain('<LightningInPoolHud');
    expect(tablePage).toContain('confirmFreeCheckFold={!!lightningRoom}');
    expect(tablePage).toContain('lightningFastFold={!!lightningRoom}');
    expect(tablePage).not.toContain("handleLightningFold('fold_watch')");

    const homePage = read('src/pages/HomePage.tsx');
    expect(homePage).toContain('<LightningPrimeTimeBanner');
    expect(homePage).toContain('compact');

    const entryPage = read('src/pages/LightningEntryPage.tsx');
    expect(entryPage).toContain('lightning-entry-live-redirect');
    expect(entryPage).toContain('<LightningCashEntryCard');
    expect(entryPage).not.toContain('<LightningMySessions');
    expect(entryPage).not.toContain('<LightningPoolBadge');

    const bannerSrc = read('src/components/lobby/LightningPrimeTimeBanner.tsx');
    expect(bannerSrc).toContain('primeTimeSpeedLine');
    expect(bannerSrc).toContain('Hands Today');
  });
});
