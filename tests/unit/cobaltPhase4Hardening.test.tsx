import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/services/SoundService', () => ({
  soundService: {
    isEnabled: vi.fn(() => true),
    playTurnAlert: vi.fn(),
    playTimerWarning: vi.fn(),
  },
  haptic: {
    light: vi.fn(),
    medium: vi.fn(),
  },
}));

vi.mock('../../src/utils/serverClock', () => ({
  serverNow: vi.fn(() => Date.now()),
  clockOffsetMs: vi.fn(() => 0),
}));

vi.mock('../../src/services/readTournamentStandings', () => ({
  readTournamentStandings: vi.fn(async () => ({ data: [], error: null })),
}));

vi.mock('../../src/services/MysteryBountyService', () => ({
  MysteryBountyService: {
    getInventory: vi.fn(async () => null),
  },
}));

vi.mock('../../src/lib/supabase', () => {
  const chain = () => ({
    select: () => chain(),
    eq: () => chain(),
    abortSignal: () => chain(),
    maybeSingle: async () => ({ data: null, error: null }),
    single: async () => ({ data: null, error: null }),
    upsert: async () => ({ data: null, error: null }),
  });
  return {
    supabase: {
      from: vi.fn(() => chain()),
      channel: vi.fn(() => ({
        on: vi.fn().mockReturnThis(),
        subscribe: vi.fn(),
      })),
      removeChannel: vi.fn(),
      auth: {
        onAuthStateChange: vi.fn(() => ({
          data: { subscription: { unsubscribe: vi.fn() } },
        })),
      },
    },
  };
});

import {
  extractTournamentEngineHudSnapshot,
  type EngineSnapshot,
} from '../../src/services/EngineStateClient';
import {
  TournamentBreakScreen,
  __resetBreakScreenCueHistoryForTests,
} from '../../src/components/table/TournamentBreakScreen';
import RebuyModal from '../../src/components/table/RebuyModal';
import AddOnModal from '../../src/components/table/AddOnModal';
import { useUserTableSettings } from '../../src/hooks/useUserTableSettings';
import { soundService, haptic } from '../../src/services/SoundService';
import { serverNow } from '../../src/utils/serverClock';
import {
  __resetTournamentDiagnosticsForTests,
  setTournamentDiagnosticSink,
} from '../../src/lib/tournamentDiagnostics';
import { STORAGE_KEYS } from '../../src/lib/storage';
import { seedCustomizationAccountSession } from '../e2e/support/completeCustomizationSignIn';

const ROOT = resolve(__dirname, '../..');

class MockBroadcastChannel {
  static instances: MockBroadcastChannel[] = [];
  readonly name: string;
  closed = false;
  private listeners = new Set<(e: MessageEvent) => void>();

  constructor(name: string) {
    this.name = name;
    MockBroadcastChannel.instances.push(this);
  }
  addEventListener(_type: string, fn: (e: MessageEvent) => void) {
    this.listeners.add(fn);
  }
  removeEventListener(_type: string, fn: (e: MessageEvent) => void) {
    this.listeners.delete(fn);
  }
  postMessage(data: unknown) {
    for (const peer of MockBroadcastChannel.instances) {
      if (peer === this || peer.closed || peer.name !== this.name) continue;
      for (const fn of peer.listeners) fn({ data } as MessageEvent);
    }
  }
  close() {
    this.closed = true;
    this.listeners.clear();
  }
}

describe('Cobalt Phase 4 permanent hardening — #14b client contract + all 11 P0/P1/P2 root-cause fixes', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T20:00:00.000Z'));
    vi.mocked(serverNow).mockImplementation(() => Date.now());
    vi.mocked(soundService.playTurnAlert).mockClear();
    vi.mocked(soundService.playTimerWarning).mockClear();
    vi.mocked(haptic.light).mockClear();
    vi.mocked(haptic.medium).mockClear();
    __resetBreakScreenCueHistoryForTests();
    __resetTournamentDiagnosticsForTests();
    MockBroadcastChannel.instances = [];
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    setTournamentDiagnosticSink(null);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('P0-1: extractTournamentEngineHudSnapshot parses full #14b wire contract, enforces last_hand null end time, rejects paid_places=0, and stamps frame server_time_ms', () => {
    const raw: EngineSnapshot = {
      server_time_ms: 1_800_000_000_000,
      tournament_hud_snapshot: {
        tournament_id: 't-14b',
        level_index: 0,
        small_blind: 50,
        big_blind: 100,
        ante: 10,
        level_ends_at_ms: 1_800_000_600_000,
        is_break: true,
        break_phase: 'last_hand',
        break_ends_at_ms: 1_800_000_900_000, // MUST be forced null on last_hand
        tables_finishing: 4,
        is_clock_paused: true,
        players_remaining: 31,
        average_stack: 12_500,
        prize_pool: 5000,
        prize_pool_finalized: true,
        hand_for_hand: false,
        paid_places: 0, // MUST be omitted (never render "Paid 0")
        is_addon_period: false,
        mystery_top_bounty_cents: 100_000,
        mystery_remaining_envelopes: 5,
        updated_at_ms: 1_799_999_999_000,
      } as unknown as EngineSnapshot['tournament_hud_snapshot'],
    };

    const parsed = extractTournamentEngineHudSnapshot(raw)!;
    expect(parsed.tournamentId).toBe('t-14b');
    expect(parsed.levelIndex).toBe(0);
    expect(parsed.levelNumber).toBe(1);
    expect(parsed.smallBlind).toBe(50);
    expect(parsed.bigBlind).toBe(100);
    expect(parsed.ante).toBe(10);
    expect(parsed.breakPhase).toBe('last_hand');
    expect(parsed.breakEndsAtMs).toBeNull();
    expect(parsed.tablesFinishing).toBe(4);
    expect(parsed.prizePool).toBe(5000);
    expect(parsed.prizePoolFinalized).toBe(true);
    expect(parsed.handForHand).toBe(false);
    expect(parsed.paidPlaces).toBeUndefined();
    expect(parsed.mysteryTopBountyCents).toBe(100_000);
    expect(parsed.mysteryRemainingEnvelopes).toBe(5);
    expect(parsed.updatedAtMs).toBe(1_799_999_999_000);
    expect(parsed.snapshotServerTimeMs).toBe(1_800_000_000_000);
  });

  it('P0-2 & P2-1: BreakScreen preserves minimized state across multi-table hide/show, dedupes urgency cues & cta_shown across remounts, and stays silent on stale <10s Add-On wake', () => {
    const baseMs = Date.now();
    const funnelEvents: string[] = [];
    setTournamentDiagnosticSink((eventType, payload) => {
      if (eventType === 'TOURNAMENT_ADDON_FUNNEL') {
        funnelEvents.push(String(payload.stage));
      }
    });

    // 1. Phone lock at 4:00 -> unlock at 0:05 on an ADD-ON break: MUST stay silent
    const { rerender, unmount } = render(
      <TournamentBreakScreen
        isVisible={true}
        isActive={true}
        tournamentId="t-wake-addon"
        tournamentName="Add-On Turbo"
        phase="counting_down"
        breakTimeRemaining={240}
        breakEndsAtMs={baseMs + 240_000}
        addOnNotice={{ cost: 100, chips: 20000, asset: 'chips' }}
        onAddOn={vi.fn()}
      />
    );
    expect(funnelEvents.filter((s) => s === 'cta_shown')).toHaveLength(1);

    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    vi.setSystemTime(baseMs + 235_000); // 5s remaining (<10s stale wake)
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(soundService.playTimerWarning).not.toHaveBeenCalled();
    expect(soundService.playTurnAlert).not.toHaveBeenCalled();
    expect(haptic.medium).not.toHaveBeenCalled();
    expect(haptic.light).not.toHaveBeenCalled();

    // 2. Minimize via Escape, then simulate multi-table tab hide/show: stays minimized!
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Open Break Screen' })).toBeTruthy();

    rerender(
      <TournamentBreakScreen
        isVisible={false}
        isActive={false}
        tournamentId="t-wake-addon"
        tournamentName="Add-On Turbo"
        phase="counting_down"
        breakTimeRemaining={240}
        breakEndsAtMs={baseMs + 240_000}
        addOnNotice={{ cost: 100, chips: 20000, asset: 'chips' }}
        onAddOn={vi.fn()}
      />
    );
    rerender(
      <TournamentBreakScreen
        isVisible={true}
        isActive={true}
        tournamentId="t-wake-addon"
        tournamentName="Add-On Turbo"
        phase="counting_down"
        breakTimeRemaining={240}
        breakEndsAtMs={baseMs + 240_000}
        addOnNotice={{ cost: 100, chips: 20000, asset: 'chips' }}
        onAddOn={vi.fn()}
      />
    );
    // Minimized state survived tab switch, and cta_shown was NOT double-counted
    expect(screen.getByRole('button', { name: 'Open Break Screen' })).toBeTruthy();
    expect(funnelEvents.filter((s) => s === 'cta_shown')).toHaveLength(1);
    unmount();

    // 3. Even after a hard remount for the same break instance, cta_shown & stale <10s mount stay silent
    render(
      <TournamentBreakScreen
        isVisible={true}
        isActive={true}
        tournamentId="t-wake-addon"
        tournamentName="Add-On Turbo"
        phase="counting_down"
        breakTimeRemaining={240}
        breakEndsAtMs={baseMs + 240_000}
        addOnNotice={{ cost: 100, chips: 20000, asset: 'chips' }}
        onAddOn={vi.fn()}
      />
    );
    expect(funnelEvents.filter((s) => s === 'cta_shown')).toHaveLength(1);
    expect(soundService.playTimerWarning).not.toHaveBeenCalled();

    // 4. TableModalsLayer keeps TournamentBreakScreen mounted across tab switches during an active break
    const modalsSrc = readFileSync(
      resolve(ROOT, 'src/components/table/TableModalsLayer.tsx'),
      'utf8'
    );
    expect(modalsSrc).toContain(
      '{isTournament && (tournamentBreak.active || !!addOnBreakNotice) && ('
    );
  });

  it('P1-3: RebuyModal and AddOnModal invoke Escape strictly once when unlocked and swallow Escape in capture phase when locked', () => {
    const windowEscapeSpy = vi.fn();
    window.addEventListener('keydown', windowEscapeSpy);

    const onCloseRebuy = vi.fn();
    const { rerender, unmount } = render(
      <RebuyModal
        isOpen={true}
        arenaAsset="chips"
        rebuyCost={100}
        rebuyFee={10}
        rebuyChips={10000}
        rebuysUsed={0}
        maxRebuys={3}
        walletBalance={500}
        onConfirm={vi.fn()}
        onClose={onCloseRebuy}
        isProcessing={false}
        purchaseUnconfirmed={false}
      />
    );
    const declineBtn = screen.getByRole('button', { name: /decline/i });
    declineBtn.focus();
    fireEvent.keyDown(declineBtn, { key: 'Escape' });
    expect(onCloseRebuy).toHaveBeenCalledTimes(1);
    expect(windowEscapeSpy).not.toHaveBeenCalled();

    // Locked while processing: Escape must NOT close modal AND must NOT leak to window hotkeys
    onCloseRebuy.mockClear();
    rerender(
      <RebuyModal
        isOpen={true}
        arenaAsset="chips"
        rebuyCost={100}
        rebuyFee={10}
        rebuyChips={10000}
        rebuysUsed={0}
        maxRebuys={3}
        walletBalance={500}
        onConfirm={vi.fn()}
        onClose={onCloseRebuy}
        isProcessing={true}
        purchaseUnconfirmed={false}
      />
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onCloseRebuy).not.toHaveBeenCalled();
    expect(windowEscapeSpy).not.toHaveBeenCalled();
    unmount();

    const onDeclineAddOn = vi.fn();
    render(
      <AddOnModal
        isVisible={true}
        arenaAsset="chips"
        addOnCost={100}
        addOnFee={10}
        addOnChips={20000}
        walletBalance={500}
        timeRemaining={40}
        onAccept={async () => true}
        onDecline={onDeclineAddOn}
      />
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onDeclineAddOn).toHaveBeenCalledTimes(1);
    expect(windowEscapeSpy).not.toHaveBeenCalled();

    window.removeEventListener('keydown', windowEscapeSpy);
  });

  it('P1-4: useUserTableSettings shares ONE ref-counted BroadcastChannel across multiple mounted hooks, syncs alias & localStorage mirrors, and closes cleanly', async () => {
    vi.stubGlobal('BroadcastChannel', MockBroadcastChannel);

    let firstControls: ReturnType<typeof useUserTableSettings> | null = null;
    function MultiConsumer({ capture }: { capture?: boolean }) {
      const state = useUserTableSettings('user-sync-1');
      if (capture) firstControls = state;
      return <span data-testid="alias">{state.settings.table_alias}</span>;
    }

    const { unmount } = render(
      <>
        <MultiConsumer capture />
        <MultiConsumer />
        <MultiConsumer />
        <MultiConsumer />
        <MultiConsumer />
      </>
    );

    // Strictly ONE shared BroadcastChannel opened for all 5 mounted hooks!
    expect(MockBroadcastChannel.instances).toHaveLength(1);
    expect(MockBroadcastChannel.instances[0].closed).toBe(false);

    // Simulate second browser window receiving toggle + alias broadcasts and sending one back
    const peerWindow = new MockBroadcastChannel('ca.userTableSettings.sync.v1');
    const receivedByPeer: unknown[] = [];
    peerWindow.addEventListener('message', (e) => receivedByPeer.push(e.data));

    await act(async () => {
      await firstControls!.setAlias('RiverShark');
    });
    expect(
      receivedByPeer.some(
        (m: any) =>
          m.userId === 'user-sync-1' && m.setting === 'table_alias' && m.value === 'RiverShark'
      )
    ).toBe(true);

    // Second window flips multi_shared_socket and show_stack_in_bb -> localStorage mirrors update!
    act(() => {
      peerWindow.postMessage({
        senderId: 'other-window',
        userId: 'user-sync-1',
        setting: 'multi_shared_socket',
        value: false,
      });
      peerWindow.postMessage({
        senderId: 'other-window',
        userId: 'user-sync-1',
        setting: 'show_stack_in_bb',
        value: true,
      });
    });
    expect(localStorage.getItem('ca_ws_mux')).toBe('0');
    expect(localStorage.getItem(STORAGE_KEYS.SHOW_STACK_BB)).toBe('true');

    unmount();
    expect(MockBroadcastChannel.instances[0].closed).toBe(true);
    peerWindow.close();
  });

  it('P1-1, P1-2, P2-2, P2-3 & P2-4: source hardening contracts & session-rotation preservation hold', async () => {
    const hudSrc = readFileSync(
      resolve(ROOT, 'src/components/tournament/TournamentHUD.tsx'),
      'utf8'
    );
    expect(hudSrc).toContain('placeLadder(');
    expect(
      readFileSync(resolve(ROOT, 'src/components/tournament/placeLadder.ts'), 'utf8')
    ).toContain('prizePoolAvailableToPlaces(');
    expect(hudSrc).toContain('isSatelliteEvent(row)');
    expect(hudSrc).toContain('moneySuffixAtUnit(');
    expect(hudSrc).toContain('formatPrizeCentsAtUnit(');
    expect(hudSrc).toContain('isMysteryBountyTableRow(row)');
    expect(hudSrc).toContain('tickNextBreakSec < 60');
    expect(hudSrc).toContain('heroBounty: null');
    expect(hudSrc).toContain('ENGINE_HUD_SNAPSHOT_MAX_AGE_MS');

    const tableSrc = readFileSync(resolve(ROOT, 'src/pages/TablePage.tsx'), 'utf8');
    expect(tableSrc).toMatch(
      /addOnBreakNotice\?\.phase\s*===\s*'counting_down'\)\s*&&\s*!heroPurchasedAddOn/
    );
    expect(tableSrc).toContain('hideFlatHeadBounty = mysteryChestsLive || mysteryChestsOnly');
    expect(tableSrc).toMatch(
      /breakPhase:\s*addOnBreakNotice\?\.phase\s*\?\?\s*\(tournamentBreak\.active\s*\?\s*\(tournamentBreak\.phase\s*\?\?\s*null\)\s*:\s*null\)/
    );

    // P2-4: seedCustomizationAccountSession must NOT overwrite a rotated session on reload
    const scripts: Array<{ fn: (arg: { session: unknown }) => void; arg: { session: unknown } }> =
      [];
    const fakePage = {
      context: () => ({
        addInitScript: vi.fn(async (fn: any, arg: any) => {
          scripts.push({ fn, arg });
        }),
      }),
    };
    const fakeAccount = {
      id: 'acct-rot',
      client: {
        auth: {
          getSession: vi.fn(async () => ({
            data: { session: { access_token: 'initial-tok', user: { id: 'acct-rot' } } },
          })),
        },
      },
    };
    await seedCustomizationAccountSession(fakePage as never, fakeAccount as never);
    scripts[0].fn(scripts[0].arg);
    expect(JSON.parse(localStorage.getItem('smarter-poker-auth')!).access_token).toBe(
      'initial-tok'
    );
    // GoTrue rotates token before reload
    localStorage.setItem(
      'smarter-poker-auth',
      JSON.stringify({ access_token: 'rotated-tok', user: { id: 'acct-rot' } })
    );
    // Init script runs again on reload -> MUST keep rotated-tok!
    scripts[0].fn(scripts[0].arg);
    expect(JSON.parse(localStorage.getItem('smarter-poker-auth')!).access_token).toBe(
      'rotated-tok'
    );
  });
});
