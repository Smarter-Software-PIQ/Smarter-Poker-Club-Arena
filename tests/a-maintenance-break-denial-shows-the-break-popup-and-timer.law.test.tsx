import React from 'react';
import { readFileSync } from 'node:fs';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 2026-12-23: TheRake tried to enter the Midday Free Buy while the platform was
// frozen (`fn_platform_frozen()` true via emergency freeze while
// `fn_entry_purchases_frozen()` returned false). Clicking Enter closed the sign
// up dialog and returned him to the same screen with no popup and the button
// still enabled. Owner direction: whenever a tournament entry is denied by a
// maintenance break / platform freeze, a popup MUST tell the player we are on a
// 5-minute maintenance break and show a live countdown timer for when they can
// register, and the freeze store must never stay falsely open after a
// PLATFORM_FROZEN refusal.

const m = vi.hoisted(() => ({
  now: 1_798_050_000_000,
  entryGuard: false as boolean,
  platformFrozen: false as boolean,
  remainingMs: null as null | number,
  report: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
  registerPlayer: vi.fn(),
  findTournamentEntryTicket: vi.fn(),
  getFreeBuyTicketsForEvent: vi.fn(),
}));

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    rpc: async (name: string) => {
      if (name === 'fn_entry_purchases_frozen') return { data: m.entryGuard, error: null };
      if (name === 'fn_platform_frozen') return { data: m.platformFrozen, error: null };
      if (name === 'fn_maintenance_break_state') {
        return {
          data: m.remainingMs === null ? [] : [{ remaining_ms: m.remainingMs }],
          error: null,
        };
      }
      return { data: null, error: null };
    },
  },
}));
vi.mock('../src/utils/serverClock', () => ({ serverNow: () => m.now }));
vi.mock('../src/services/RealtimeChannelService', () => ({
  realtimeChannelService: { subscribeToLobby: () => () => undefined },
}));
vi.mock('../src/services/TournamentService', () => ({
  tournamentService: {
    findTournamentEntryTicket: (...args: unknown[]) => m.findTournamentEntryTicket(...args),
    readTournamentUnitCents: async () => 1,
    getFreeBuyTicketsForEvent: (...args: unknown[]) => m.getFreeBuyTicketsForEvent(...args),
    registerPlayer: (...args: unknown[]) => m.registerPlayer(...args),
  },
}));
vi.mock('../src/context/InTabLobbyContext', () => ({
  useInTabLobby: () => null,
  useAppNavigate: () => vi.fn(),
}));
vi.mock('../src/stores/useUserStore', () => ({
  useUserStore: (select: any) => select({ user: { id: 'player', username: 'TheRake' } }),
}));
vi.mock('../src/components/common/Toast', () => ({
  useToast: () => ({ error: m.error, success: m.success, warning: m.warning, info: m.info }),
}));
vi.mock('../src/components/tournament/signUpDialog', () => ({
  signUpDialog: async () => true,
}));
vi.mock('../src/utils/errorReporter', async (original) => ({
  ...(await original<typeof import('../src/utils/errorReporter')>()),
  reportError: m.report,
}));

import { useTournamentRegistration } from '../src/hooks/useTournamentRegistration';
import {
  __resetEntryFreezeForTests,
  getEntryFreeze,
  readEntryFreeze,
} from '../src/hooks/useEntryFreeze';
import { MaintenanceBreakDialogHost } from '../src/components/tournament/maintenanceBreakDialog';
import { PLATFORM_FROZEN_MESSAGE } from '../src/utils/platformFrozen';

const freeBuyEvent = {
  id: '1606dbdb-8154-4721-b1a2-a0c0763eecde',
  name: 'Midday Free Buy (NLH)',
  buy_in_amount: 0,
  buy_in_fee: 0,
  free_buy: true,
  status: 'REGISTERING',
};

const src = (path: string) => readFileSync(path, 'utf8');

beforeEach(() => {
  vi.clearAllMocks();
  __resetEntryFreezeForTests();
  m.now = 1_798_050_000_000;
  m.entryGuard = false;
  m.platformFrozen = false;
  m.remainingMs = null;
  m.findTournamentEntryTicket.mockResolvedValue(null);
  m.getFreeBuyTicketsForEvent.mockResolvedValue({
    applies: true,
    gamingDay: '2026-12-23',
    today: true,
    allotment: 5,
    used: 0,
    remaining: 5,
    usedHere: false,
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('a maintenance break denial shows the popup with a live countdown timer', () => {
  it('tells the player we are on a 5-minute maintenance break and ticks down until open', async () => {
    vi.useFakeTimers();
    m.entryGuard = true;
    m.remainingMs = 272_000; // 4:32
    m.registerPlayer.mockRejectedValue(
      Object.assign(new Error(PLATFORM_FROZEN_MESSAGE), { reason: 'platform_frozen' })
    );

    render(<MaintenanceBreakDialogHost />);
    const hook = renderHook(() => useTournamentRegistration());
    await act(async () => {
      await hook.result.current.register(freeBuyEvent);
    });

    const dialog = screen.getByTestId('maintenance-break-dialog');
    expect(dialog.textContent).toContain('We Are On A 5-Minute Maintenance Break');
    expect(dialog.textContent).toContain('You Can Register In');
    expect(screen.getByTestId('maintenance-break-dialog-timer').textContent).toContain('4:32');
    // Copy rules: no em dashes, no wall-clock times.
    expect(dialog.textContent).not.toMatch(/[–—]/);

    // Timer ticks down live each second.
    m.now += 2_000;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(screen.getByTestId('maintenance-break-dialog-timer').textContent).toContain('4:30');

    // When the break ends, the open popup flips live to Open Now.
    m.entryGuard = false;
    m.remainingMs = null;
    await act(async () => {
      await readEntryFreeze();
    });
    expect(dialog.textContent).toContain('Maintenance Break Complete');
    expect(dialog.textContent).toContain('Registration Is Open Now');
    expect(screen.getByTestId('maintenance-break-dialog-timer').textContent).toContain('Open Now');
  });

  it('when fn_platform_frozen is true while fn_entry_purchases_frozen is false, the store locks frozen and opens the popup', async () => {
    // Exact Dec 23 18:04 UTC production scenario: emergency freeze made
    // fn_platform_frozen() true while fn_entry_purchases_frozen() returned false.
    m.entryGuard = false;
    m.platformFrozen = true;
    m.remainingMs = null;
    m.registerPlayer.mockRejectedValue(
      Object.assign(new Error(PLATFORM_FROZEN_MESSAGE), { reason: 'platform_frozen' })
    );

    render(<MaintenanceBreakDialogHost />);
    const hook = renderHook(() => useTournamentRegistration());
    await act(async () => {
      await hook.result.current.register(freeBuyEvent);
    });

    // Store must NOT remain ENTRY_OPEN after a PLATFORM_FROZEN refusal.
    expect(getEntryFreeze()).toEqual({ frozen: true, endsAtMs: null });
    const dialog = screen.getByTestId('maintenance-break-dialog');
    expect(dialog.textContent).toContain('We Are On A Short Maintenance Break');
    expect(dialog.textContent).toContain('Opening Shortly');

    // Subsequent rereads consult fn_platform_frozen() and keep it frozen until cleared.
    expect(await readEntryFreeze()).toEqual({ frozen: true, endsAtMs: null });

    // Once fn_platform_frozen() clears, readEntryFreeze() reopens cleanly.
    m.platformFrozen = false;
    expect(await readEntryFreeze()).toEqual({ frozen: false, endsAtMs: null });
    expect(dialog.textContent).toContain('Registration Is Open Now');
  });

  it('blocks a direct register() call immediately with the popup if the freeze is already known', async () => {
    m.entryGuard = true;
    m.remainingMs = 125_000;
    await readEntryFreeze();

    render(<MaintenanceBreakDialogHost />);
    const hook = renderHook(() => useTournamentRegistration());
    await act(async () => {
      await hook.result.current.register(freeBuyEvent);
    });

    expect(m.registerPlayer).not.toHaveBeenCalled();
    expect(screen.getByTestId('maintenance-break-dialog').textContent).toContain('2:05');
  });
});

describe('anti-regression source invariants', () => {
  it('mounts MaintenanceBreakDialogHost at the app root beside SignUpHost', () => {
    const app = src('src/App.tsx');
    expect(app).toContain('<MaintenanceBreakDialogHost />');
  });

  it('TournamentService never retries a definitive PLATFORM_FROZEN refusal', () => {
    const service = src('src/services/TournamentService.ts');
    expect(service).toContain('!isPlatformFrozenError(rpcCall.error)');
  });

  it('SignUpDialog shows the live maintenance break notice and disables Confirm when frozen', () => {
    const signup = src('src/components/tournament/signUpDialog.tsx');
    expect(signup).toContain("import('../../hooks/useEntryFreeze')");
    expect(signup).toContain('signup-maintenance-break-notice');
    expect(signup).toContain('We Are On A 5-Minute Maintenance Break.');
    expect(signup).toContain('disabled: short || missingCurrency || isMaintenanceFrozen');
  });
});
