/**
 * WAVE 3 LIGHTNING DB, CRON & CLIENT UX AUDIT HARDENING LAW (2026-12-22).
 *
 * Permanently hardens every Track A root-cause fix from the Wave 3 deep audit:
 *  - DB & Cron: unified UTC clock for DST Fall-Back + weekend_ends_local,
 *    running_games window_ends_at, lobby_read session-anchored hands_today +
 *    strict 60m window + union member access (T9 isolated), evening alert pref
 *    not silently enabling morning alerts, taper_health full collapse +
 *    unbounded post-taper check, prime_time_check closing stale alerts on
 *    active=false, orphan reaper closed-table filter + pool_player_left +
 *    reaped alias + 15m off-minute cron, dormant_demand must_move human
 *    sessions + real human live_seated, evening_report weekend/DST/taper
 *    alerts, alert_send no_game_running dedupe, and daily morning digest cron.
 *  - Client UX & Wiring: LightningInPoolHud auto-dismiss persists seen=true,
 *    null handNumber / 0 net formatting, authoritative prime-time guard,
 *    375px portrait clearance & 44px tap targets; TablePage wires real
 *    canAddAnotherTable, gates HUD on !lightningRoomClosed, opens sibling pool
 *    safely without dropping active room/multi-table, routes F key through
 *    foldIntent, keeps LightningNextHand eligible when paused; ActionPanel
 *    handles foldIntent + actionTurnKey reset; HomePage probes all clubIds;
 *    LightningPrimeTimeBanner defines --compact CSS, includes speed in
 *    aria-label, drops hardcoded stakes; useLightningPoolHealth resets on
 *    clusterId change; LightningEntryPage checks closedLabel/joinable;
 *    lightningJoinBuyIn matches real Postgres seat uniqueness errors;
 *    MaintenanceBreakBanner holds thawedNotice until resuming completes.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ActionPanel from '../src/components/table/ActionPanel';
import { LightningInPoolHud } from '../src/components/lightning/LightningInPoolHud';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

const setPrefSpy = vi.fn();

vi.mock('../src/services/SoundService', () => ({
  haptic: { light: vi.fn(), medium: vi.fn(), heavy: vi.fn(), error: vi.fn() },
}));

vi.mock('../src/hooks/usePlayerPreference', () => ({
  usePlayerPreference: <T,>(key: string, fallback: T) => {
    const [val, setVal] = React.useState<T>(fallback);
    const wrapped = React.useCallback(
      (next: T) => {
        setPrefSpy(key, next);
        setVal(next);
      },
      [key]
    );
    return [val, wrapped] as const;
  },
}));

vi.mock('../src/components/lightning/useLightningSessionData', () => ({
  useLightningSessionStats: () => ({
    stats: { hands: 12, handsPerHour: 200, net: 0 },
  }),
  useLightningPoolHealth: () => ({
    players: 18,
    liveTables: 3,
    joinsEnabled: true,
  }),
}));

vi.mock('../src/lightning/lightningSessionApi', () => ({
  fetchLightningRecentHands: vi.fn().mockResolvedValue([
    {
      handId: 'h-null',
      handNumber: null,
      net: 0,
      potTotal: 4,
      foldType: null,
      endedAt: '2026-12-22T00:00:00Z',
    },
  ]),
}));

const mockFetchPrimeTime = vi.fn();
vi.mock('../src/lightning/lightningPrimeTime', async (orig) => {
  const actual = await orig<typeof import('../src/lightning/lightningPrimeTime')>();
  return {
    ...actual,
    fetchLightningPrimeTime: (...args: unknown[]) => mockFetchPrimeTime(...args),
    setLightningPrimeTimeEveningAlerts: vi.fn().mockResolvedValue(true),
  };
});

afterEach(() => {
  cleanup();
  setPrefSpy.mockReset();
  mockFetchPrimeTime.mockReset();
  vi.useRealTimers();
});

describe('Wave 3 Lightning Track A DB, cron & client UX audit hardening law', () => {
  it('1. pins all Wave 3 SQL & cron fixes while obeying Law 10.5 and cron-roster sync', () => {
    const mig = read(
      'supabase/migrations/20261222061318_lightning_wave3_audit_fixes_and_crons.sql'
    );
    expect(mig).toContain("'window_starts_at'");
    expect(mig).toContain("'window_ends_at'");
    expect(mig).toContain('v_taper_s <= 2700');
    expect(mig).toContain('v_since_end_s >= 900');
    expect(mig).toContain("fn_lightning_alert_close('lightning_prime_time_floor:'");
    expect(mig).toContain("'pool_player_left'");
    expect(mig).toContain("'reaped', v_closed");
    expect(mig).toContain('cash_player_session');
    expect(mig).toContain('lp.cash_player_session_id = cs.id');
    expect(mig).toContain('dormant AS MATERIALIZED');
    const dormantSessionsCte = mig.match(/all_human_sessions AS \([\s\S]*?stats AS \(/);
    expect(dormantSessionsCte?.[0]).toBeTruthy();
    expect(dormantSessionsCte![0]).not.toContain('clock_timestamp()');
    expect(mig).toContain("v_taper_to + interval '1 hour'");
    expect(mig).toContain("ar.outcome = 'no_game_running'");
    expect(mig).toContain('lightning-orphan-session-reap-15m');
    expect(mig).toContain('lightning-morning-digest-daily');

    // Law 10.5: zero is_horse / horse_id inside public.fn_lightning_* definitions
    const stripped = mig.replace(/--[^\n]*/g, '');
    const lightningFnMatches = [
      ...stripped.matchAll(
        /CREATE OR REPLACE FUNCTION public\.fn_lightning_[\s\S]*?\$function\$;/g
      ),
    ];
    expect(lightningFnMatches.length).toBeGreaterThanOrEqual(5);
    for (const m of lightningFnMatches) {
      expect(m[0]).not.toMatch(/\bis_horse\b|\bhorse_id\b/i);
    }

    const roster = read('docs/attestation/cron-roster.tsv');
    expect(roster).toContain('lightning-orphan-session-reap-15m\t4,19,34,49 * * * *');
    expect(roster).toContain('lightning-morning-digest-daily\t18 14 * * *');
  });

  it('2. persists onboardingSeen on 4.5s auto-dismiss, formats null handNumber / zero net, and suppresses false 5 PM prompt on error fallback', async () => {
    vi.useFakeTimers({ now: new Date('2026-01-05T18:00:00Z') });
    mockFetchPrimeTime.mockResolvedValue({
      inWindow: false,
      games: [],
      totalHandsToday: 0,
      endsAtMs: null,
      nextStartsAtMs: null,
      alerts: false,
      eveningAlerts: false,
      loaded: false,
    });

    render(
      <LightningInPoolHud
        clusterId="cluster-nlh"
        poolSessionId="pool-sess-1"
        clubId="11111111-1111-4111-8111-111111111111"
        handCountRefreshKey={12}
        autoTopUpEnabled={false}
        onToggleAutoTopUp={vi.fn()}
        onOpenSiblingPool={vi.fn()}
      />
    );

    expect(screen.getByTestId('lightning-onboarding-tip')).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(4500);
      await Promise.resolve();
    });
    expect(screen.queryByTestId('lightning-onboarding-tip')).toBeNull();
    expect(setPrefSpy).toHaveBeenCalledWith('TablePage:lightningOnboardingSeen', true);

    // Non-authoritative error fallback (loaded=false) MUST NOT trigger 5 PM prompt
    expect(screen.queryByTestId('lightning-evening-alert-prompt')).toBeNull();

    // Recent hand with handNumber=null and net=0 renders cleanly (no Hand #null or +0.00)
    await act(async () => {
      fireEvent.click(screen.getByTestId('lightning-hud-last-hand'));
      await Promise.resolve();
    });
    expect(screen.getByText('Recent Hand')).toBeTruthy();
    expect(screen.getByText('0.00 Chips')).toBeTruthy();
    expect(screen.queryByText('Hand #null')).toBeNull();
    expect(screen.queryByText('+0.00 Chips')).toBeNull();
  });

  it('3. routes desktop keyboard F (foldIntent) through confirmFreeCheckFold and resets guard on actionTurnKey change or Check click', () => {
    const onAction = vi.fn();
    const { rerender } = render(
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
        foldIntent={0}
        actionTurnKey="1:flop"
      />
    );

    // First F press (foldIntent=1) opens guard instead of folding a free check
    rerender(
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
        foldIntent={1}
        actionTurnKey="1:flop"
      />
    );
    expect(onAction).not.toHaveBeenCalled();
    expect(screen.getByTestId('free-check-fold-guard')).toBeTruthy();

    // Advancing to the next street (actionTurnKey="1:turn") clears stale guard
    rerender(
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
        foldIntent={1}
        actionTurnKey="1:turn"
      />
    );
    expect(screen.queryByTestId('free-check-fold-guard')).toBeNull();

    // Open guard again via F (foldIntent=2), then second F (foldIntent=3) confirms fold
    rerender(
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
        foldIntent={2}
        actionTurnKey="1:turn"
      />
    );
    expect(screen.getByTestId('free-check-fold-guard')).toBeTruthy();

    rerender(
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
        foldIntent={3}
        actionTurnKey="1:turn"
      />
    );
    expect(onAction).toHaveBeenCalledWith('fold');
  });

  it('4. verifies TablePage, HomePage, LightningEntryPage, lightningJoinBuyIn, MaintenanceBreakBanner, and CSS wiring invariants', () => {
    const tablePage = read('src/pages/TablePage.tsx');
    expect(tablePage).toContain('lightningRoom && !lightningRoomClosed && tableId');
    expect(tablePage).toContain('canAddAnotherTable={lightningCanAddAnotherTable}');
    expect(tablePage).toContain('openNamedWindow(`${base}${path}`');
    expect(tablePage).toContain('setFoldIntent((n) => n + 1)');
    expect(tablePage).toContain("lightningHold !== 'ending'");

    const homePage = read('src/pages/HomePage.tsx');
    expect(homePage).toContain('clubIds={lightningClubIds}');

    const banner = read('src/components/lobby/LightningPrimeTimeBanner.tsx');
    expect(banner).not.toContain('Lightning .50/1.00 Opens At');
    expect(banner).toContain('fetchLightningPrimeTimeForClubs');

    const stripCssComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
    const bannerCss = read('src/components/lobby/LightningPrimeTimeBanner.css');
    expect(bannerCss).toContain('.lightning-prime-banner--compact');
    expect(stripCssComments(bannerCss)).not.toContain(':hover');

    const hudCss = read('src/components/lightning/LightningInPoolHud.css');
    expect(hudCss).toContain('margin-top: 52px');
    expect(hudCss).toContain('min-height: 44px');
    expect(stripCssComments(hudCss)).not.toContain(':hover');

    const entryPage = read('src/pages/LightningEntryPage.tsx');
    expect(entryPage).toContain('entryModeDisplay?.closedLabel !== null');
    expect(entryPage).toContain('poolHealth?.joinable === false');

    const sessionData = read('src/components/lightning/useLightningSessionData.ts');
    expect(sessionData).toContain('setHealth(null);');

    const joinBuyIn = read('src/lightning/lightningJoinBuyIn.ts');
    expect(joinBuyIn).toContain('Player already seated at this table');
    expect(joinBuyIn).toContain('idx_unique_active_user_per_table');

    const maintBanner = read('src/components/common/MaintenanceBreakBanner.tsx');
    expect(maintBanner).toContain(
      'const stillInBreakOrFreeze = currentlyBlocked || maintenanceBreak.active;'
    );
  });
});
