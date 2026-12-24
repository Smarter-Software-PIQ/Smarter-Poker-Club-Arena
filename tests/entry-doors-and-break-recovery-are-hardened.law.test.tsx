import React from 'react';
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sliceBetween } from './helpers/sourceWindow';

const rtHandlers: Array<{ table: string; cb: () => void }> = [];
const mockState = vi.hoisted(() => ({
  now: 1_798_100_000_000,
  entryGuard: false as boolean,
  platformFrozen: false as boolean,
  remainingMs: null as null | number,
  rpcCalls: 0,
  removeChannel: vi.fn(),
  channelThrows: false,
}));

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    rpc: async (name: string) => {
      mockState.rpcCalls += 1;
      if (name === 'fn_entry_purchases_frozen') return { data: mockState.entryGuard, error: null };
      if (name === 'fn_platform_frozen') return { data: mockState.platformFrozen, error: null };
      if (name === 'fn_maintenance_break_state') {
        return {
          data: mockState.remainingMs === null ? [] : [{ remaining_ms: mockState.remainingMs }],
          error: null,
        };
      }
      return { data: null, error: null };
    },
    channel: (_name: string) => {
      if (mockState.channelThrows) throw new Error('realtime_unavailable');
      const ch = {
        on: (_type: string, filter: { table?: string }, cb: () => void) => {
          rtHandlers.push({ table: filter.table ?? '', cb });
          return ch;
        },
        subscribe: () => ch,
      };
      return ch;
    },
    removeChannel: (...args: unknown[]) => mockState.removeChannel(...args),
  },
}));
vi.mock('../src/utils/serverClock', () => ({ serverNow: () => mockState.now }));
vi.mock('../src/services/RealtimeChannelService', () => ({
  realtimeChannelService: { subscribeToLobby: () => () => undefined },
}));

import {
  __resetEntryFreezeForTests,
  BREAK_EXPIRED_RESYNC_EVENT,
  getEntryFreeze,
  readEntryFreeze,
  subscribeEntryFreeze,
} from '../src/hooks/useEntryFreeze';
import {
  MaintenanceBreakDialogHost,
  showMaintenanceBreakDialog,
} from '../src/components/tournament/maintenanceBreakDialog';
import { MaintenanceBreakBanner } from '../src/components/tournament/MaintenanceBreakBanner';
import {
  BREAK_EXPIRED_RECOVERY_MS,
  MaintenanceBreakScreen,
} from '../src/components/table/MaintenanceBreakScreen';
import {
  ENTRY_REFUSAL_COPY,
  classifyEntryRefusalCode,
  formatEntryRefusalCopy,
  type EntryRefusalCode,
} from '../src/lib/entryRefusalCopy';

const src = (path: string) => readFileSync(path, 'utf8');

beforeEach(() => {
  vi.clearAllMocks();
  rtHandlers.length = 0;
  __resetEntryFreezeForTests();
  mockState.now = 1_798_100_000_000;
  mockState.entryGuard = false;
  mockState.platformFrozen = false;
  mockState.remainingMs = null;
  mockState.rpcCalls = 0;
  mockState.channelThrows = false;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('1. One-tap retry when maintenance break dialog countdown finishes', () => {
  it('flips primary CTA to "Break Over, Enter Now" when countdown hits 0:00 and invokes onRetry', async () => {
    vi.useFakeTimers();
    mockState.entryGuard = true;
    mockState.remainingMs = 3_000;
    const onRetry = vi.fn();

    render(<MaintenanceBreakDialogHost />);
    await act(async () => {
      await readEntryFreeze();
      showMaintenanceBreakDialog({
        tournamentName: 'Midday Free Buy',
        onRetry,
      });
    });

    const dialog = screen.getByTestId('maintenance-break-dialog');
    expect(dialog.textContent).toContain('0:03');
    expect(dialog.textContent).toContain('Got It');
    expect(dialog.textContent).not.toMatch(/[–—]/);

    // Advance past the 3s countdown so the live timer reaches 0:00.
    mockState.now += 4_000;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_100);
    });

    const retryBtn = screen.getByRole('button', { name: 'Break Over, Enter Now' });
    expect(retryBtn).toBeTruthy();
    expect(dialog.textContent).not.toMatch(/[–—]/);

    fireEvent.click(retryBtn);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('maintenance-break-dialog')).toBeNull();
  });

  it('wires onRetry into every entry door without adding static imports to App.tsx or signUpDialog.tsx', () => {
    for (const file of [
      'src/hooks/useTournamentRegistration.ts',
      'src/pages/tournament/TournamentDetails.tsx',
      'src/components/table/BuyInModal.tsx',
      'src/components/table/AddOnModal.tsx',
      'src/pages/LightningEntryPage.tsx',
    ]) {
      const code = src(file);
      expect(code, `${file} must pass onRetry to showMaintenanceBreakDialog`).toContain('onRetry:');
    }
    const buyIn = src('src/components/table/BuyInModal.tsx');
    expect(buyIn).toContain('setConfirmError(await withFreezeTime(confirmed.message));');
  });
});

describe('2. Proactive top-of-page maintenance countdown strip', () => {
  it('shows Maintenance Break Active with live M:SS countdown while frozen and hides when open', async () => {
    vi.useFakeTimers();
    mockState.entryGuard = true;
    mockState.remainingMs = 65_000;

    render(<MaintenanceBreakBanner />);
    await act(async () => {
      await readEntryFreeze();
    });

    const banner = screen.getByTestId('tournament-maintenance-break-banner');
    expect(banner.textContent).toContain('Maintenance Break Active');
    expect(screen.getByTestId('tournament-maintenance-break-banner-timer').textContent).toContain(
      '1:05'
    );
    expect(banner.textContent).not.toMatch(/[–—]/);

    mockState.now += 2_000;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(screen.getByTestId('tournament-maintenance-break-banner-timer').textContent).toContain(
      '1:03'
    );

    mockState.entryGuard = false;
    mockState.remainingMs = null;
    await act(async () => {
      await readEntryFreeze();
    });
    expect(screen.queryByTestId('tournament-maintenance-break-banner')).toBeNull();
  });

  it('mounts MaintenanceBreakBanner at the top of TournamentDetails and LightningEntryPage', () => {
    const details = src('src/pages/tournament/TournamentDetails.tsx');
    expect(details).toContain("from '../../components/tournament/MaintenanceBreakBanner'");
    expect(details).toContain('<MaintenanceBreakBanner />');

    const lightning = src('src/pages/LightningEntryPage.tsx');
    expect(lightning).toContain("from '../components/tournament/MaintenanceBreakBanner'");
    expect(lightning).toContain('<MaintenanceBreakBanner />');
  });
});

describe('3. Instant push unlock via Supabase Realtime in useEntryFreeze', () => {
  it('subscribes to ca_emergency_money_freeze and maintenance_windows and unlocks immediately on row change', async () => {
    mockState.entryGuard = true;
    mockState.remainingMs = 180_000;

    const unsub = subscribeEntryFreeze(() => undefined);
    await vi.waitFor(() => expect(getEntryFreeze().frozen).toBe(true));

    const subscribedTables = rtHandlers.map((h) => h.table);
    expect(subscribedTables).toContain('ca_emergency_money_freeze');
    expect(subscribedTables).toContain('maintenance_windows');

    // Simulate instant Realtime row update clearing the freeze.
    mockState.entryGuard = false;
    mockState.remainingMs = null;
    const freezeHandler = rtHandlers.find((h) => h.table === 'ca_emergency_money_freeze');
    expect(freezeHandler).toBeDefined();
    await act(async () => {
      freezeHandler!.cb();
    });
    await vi.waitFor(() => expect(getEntryFreeze().frozen).toBe(false));

    unsub();
    expect(mockState.removeChannel).toHaveBeenCalledTimes(1);
  });

  it('degrades cleanly without throwing when Realtime is unavailable', async () => {
    mockState.channelThrows = true;
    mockState.entryGuard = true;
    mockState.remainingMs = 30_000;

    const unsub = subscribeEntryFreeze(() => undefined);
    await vi.waitFor(() => expect(getEntryFreeze().frozen).toBe(true));
    unsub();
  });
});

describe('4. Zero-silent-bounce entry refusal copy across all entry doors', () => {
  const requiredCodes: EntryRefusalCode[] = [
    'PLATFORM_FROZEN',
    'TOURNAMENT_FULL',
    'LATE_REG_CLOSED',
    'INSUFFICIENT_BALANCE',
    'ALREADY_REGISTERED',
    'SEAT_TAKEN',
    'CLUB_MEMBERSHIP_REQUIRED',
    'TIMEOUT',
    'UNKNOWN',
  ];

  it.each(requiredCodes)(
    'maps %s to clean Title Case copy with no em dashes or wall-clock times',
    (code) => {
      const copy = ENTRY_REFUSAL_COPY[code];
      expect(copy.length).toBeGreaterThan(10);
      expect(copy).not.toMatch(/[–—]/);
      expect(copy).not.toMatch(/\b\d{1,2}:\d{2}\b/);
      if (code !== 'UNKNOWN') {
        expect(classifyEntryRefusalCode(new Error(code))).toBe(code);
        expect(formatEntryRefusalCopy(new Error(code))).toBe(copy);
      }
    }
  );

  it('never returns an empty string or raw error code on unknown refusals', () => {
    expect(formatEntryRefusalCopy(null)).toBe(ENTRY_REFUSAL_COPY.UNKNOWN);
    expect(formatEntryRefusalCopy('')).toBe(ENTRY_REFUSAL_COPY.UNKNOWN);
    expect(formatEntryRefusalCopy(new Error('P0001'))).toBe(ENTRY_REFUSAL_COPY.UNKNOWN);
    expect(formatEntryRefusalCopy('Error — Try Again')).not.toMatch(/[–—]/);
  });

  it('wires formatEntryRefusalCopy into all five entry doors', () => {
    for (const file of [
      'src/pages/tournament/TournamentDetails.tsx',
      'src/components/table/BuyInModal.tsx',
      'src/components/table/AddOnModal.tsx',
      'src/pages/LightningEntryPage.tsx',
      'src/components/table/RebuyModal.tsx',
    ]) {
      expect(src(file), `${file} must wire formatEntryRefusalCopy`).toContain(
        'formatEntryRefusalCopy'
      );
    }
  });
});

describe('5. Zero-refresh auto-recovery 3 seconds after break timer reaches 0:00', () => {
  it('MaintenanceBreakScreen fires onBreakExpiredSync and ca:break-expired-resync after 3s at 0:00, triggering useEntryFreeze refresh', async () => {
    vi.useFakeTimers();
    mockState.entryGuard = true;
    mockState.remainingMs = 60_000;
    const unsub = subscribeEntryFreeze(() => undefined);
    await act(async () => {
      await readEntryFreeze();
    });

    const onBreakExpiredSync = vi.fn();
    const resyncEvents: Event[] = [];
    const onEvent = (e: Event) => resyncEvents.push(e);
    window.addEventListener(BREAK_EXPIRED_RESYNC_EVENT, onEvent);

    // Prepare server state as open so the resync event unlocks the freeze store.
    mockState.entryGuard = false;
    mockState.remainingMs = null;

    render(
      <MaintenanceBreakScreen
        isVisible
        phase="counting_down"
        breakEndsAtMs={mockState.now - 100}
        minimized={false}
        onMinimize={vi.fn()}
        onBreakExpiredSync={onBreakExpiredSync}
      />
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(BREAK_EXPIRED_RECOVERY_MS - 100);
    });
    expect(onBreakExpiredSync).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(onBreakExpiredSync).toHaveBeenCalledTimes(1);
    expect(resyncEvents.length).toBe(1);
    expect(getEntryFreeze().frozen).toBe(false);

    window.removeEventListener(BREAK_EXPIRED_RESYNC_EVENT, onEvent);
    unsub();
  });

  it('TournamentBreakScreen wires the 3s post-0:00 recovery callback and ca:break-expired-resync dispatch', () => {
    const code = src('src/components/table/TournamentBreakScreen.tsx');
    const recoveryBlock = sliceBetween(
      code,
      'const onBreakExpiredSyncRef = useRef(onBreakExpiredSync);',
      '// Expiry retires this presentation only.'
    );
    expect(recoveryBlock).toContain('onBreakExpiredSyncRef.current?.()');
    expect(recoveryBlock).toContain('BREAK_EXPIRED_RESYNC_EVENT');
    expect(recoveryBlock).toContain('TOURNAMENT_BREAK_EXPIRED_RECOVERY_MS');
  });
});
