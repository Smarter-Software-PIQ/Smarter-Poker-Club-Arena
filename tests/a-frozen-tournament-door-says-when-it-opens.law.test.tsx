import React from 'react';
import { readFileSync } from 'node:fs';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// BUG-8D358E96, 2026-12-23 01:01 Chicago. A player pressed Late Register on the
// Midnight Free Buy again and again through one five-minute maintenance break.
// The refusal was correct and said only "Try Again In A Few Minutes". #9945 had
// taught cash and Lightning doors to say when they open; no tournament door was
// wired, and his refusals were filed as ERROR, so the freeze gauge missed him.

const m = vi.hoisted(() => ({
  now: 1_798_009_261_000,
  freeze: null as null | number,
  report: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
  registerPlayer: vi.fn(),
}));
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    rpc: async (name: string) =>
      name === 'fn_entry_purchases_frozen'
        ? { data: m.freeze !== null, error: null }
        : { data: m.freeze === null ? [] : [{ remaining_ms: m.freeze }], error: null },
  },
}));
vi.mock('../src/utils/serverClock', () => ({ serverNow: () => m.now }));
vi.mock('../src/services/RealtimeChannelService', () => ({
  realtimeChannelService: { subscribeToLobby: () => () => undefined },
}));
vi.mock('../src/services/TournamentService', () => ({
  tournamentService: {
    findTournamentEntryTicket: async () => null,
    readTournamentUnitCents: async () => 1,
    registerPlayer: m.registerPlayer,
  },
}));
vi.mock('../src/context/InTabLobbyContext', () => ({
  useInTabLobby: () => null,
  useAppNavigate: () => vi.fn(),
}));
vi.mock('../src/stores/useUserStore', () => ({
  useUserStore: (select: any) => select({ user: { id: 'player', username: 'Player' } }),
}));
vi.mock('../src/components/common/Toast', () => ({
  useToast: () => ({ error: m.error, success: m.success, warning: m.warning, info: m.info }),
}));
vi.mock('../src/components/tournament/signUpDialog', () => ({ signUpDialog: async () => true }));
vi.mock('../src/utils/errorReporter', async (original) => ({
  ...(await original<typeof import('../src/utils/errorReporter')>()),
  reportError: m.report,
}));

import { useTournamentRegistration } from '../src/hooks/useTournamentRegistration';
import { __resetEntryFreezeForTests, readEntryFreeze } from '../src/hooks/useEntryFreeze';
import { TournamentEntryButton } from '../src/components/tournament/TournamentRegisterButton';
import { PLATFORM_FROZEN_MESSAGE } from '../src/utils/platformFrozen';
import { pickCode } from '../src/utils/errorReporter';

const event = { id: 'event', name: 'Midnight Free Buy', buy_in_amount: 10, status: 'RUNNING' };
const src = (path: string) => readFileSync(path, 'utf8');

beforeEach(() => {
  vi.clearAllMocks();
  __resetEntryFreezeForTests();
  m.freeze = null;
});
afterEach(cleanup);

describe('a refused tournament entry', () => {
  it('names the wait, as a warning and not as a failure', async () => {
    m.freeze = 239_000;
    m.registerPlayer.mockRejectedValue(
      Object.assign(new Error(PLATFORM_FROZEN_MESSAGE), { reason: 'platform_frozen' })
    );
    const hook = renderHook(() => useTournamentRegistration());
    await act(() => hook.result.current.register(event));
    expect(m.warning).toHaveBeenCalledWith(
      'The Platform Is On A Short Maintenance Break. Nothing Is Lost. Seats Reopen In About 4 Minutes.'
    );
    expect(m.error).not.toHaveBeenCalled();
    expect(hook.result.current.isRegistering).toBe(false);
  });

  it('any other refusal keeps its own words', async () => {
    m.registerPlayer.mockRejectedValue(new Error('Tournament is full'));
    const hook = renderHook(() => useTournamentRegistration());
    await act(() => hook.result.current.register(event));
    expect(m.error).toHaveBeenCalledWith('Tournament is full');
    expect(m.warning).not.toHaveBeenCalled();
  });

  it('is counted as PLATFORM_FROZEN: the service keeps the reason on the error', () => {
    expect(
      pickCode(
        Object.assign(new Error(PLATFORM_FROZEN_MESSAGE), { reason: 'platform_frozen' }),
        undefined
      )
    ).toBe('PLATFORM_FROZEN');
    const service = src('src/services/TournamentService.ts');
    expect(service).toContain(
      'return Object.assign(new Error(registerReasonText(reason)), { reason });'
    );
    expect(service).toContain('if (res?.ok === false) throw registerRefusal(res.reason);');
    expect(service).toContain("throw registerRefusal('platform_frozen')");
  });
});

describe('the register plate', () => {
  it('counts down and cannot be pressed while frozen, then opens by itself', async () => {
    m.freeze = 125_000;
    const press = vi.fn();
    render(<TournamentEntryButton onClick={press}>Late Register</TournamentEntryButton>);
    const held = await screen.findByText('Opens In 2:05');
    const button = held.closest('button') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    button.click();
    expect(press).not.toHaveBeenCalled();

    m.freeze = null;
    await act(async () => void (await readEntryFreeze()));
    expect(screen.getByText('Late Register').closest('button')?.disabled).toBe(false);
  });

  it('a door shut for its own reason keeps its own words', async () => {
    m.freeze = 125_000;
    render(<TournamentEntryButton disabled>Entry Unavailable</TournamentEntryButton>);
    await act(async () => void (await readEntryFreeze()));
    expect(screen.getByText('Entry Unavailable')).toBeTruthy();
  });
});

describe('every tournament door is wired to the freeze', () => {
  it('the event page registers only through the plate that knows the freeze', () => {
    const page = src('src/pages/tournament/TournamentDetails.tsx');
    for (const late of ['true', 'false']) {
      const at = page.indexOf(`onClick={() => handleRegister(${late})}`);
      expect(at).toBeGreaterThan(-1);
      const tag = page.slice(page.lastIndexOf('<', at - 1), at);
      expect(tag).toMatch(/^<TournamentEntryButton\b/);
    }
    expect(page).toContain('await freezeRefusalText(error)');
    expect(page).toContain('showMaintenanceBreakDialog');
  });

  it.each([
    ['src/components/tournament/TournamentLobbyCard.tsx', 2],
    ['src/pages/TournamentPage.tsx', 2],
    ['src/pages/UnionGamesPage.tsx', 2],
    ['src/pages/XMTTPage.tsx', 2],
  ])('%s holds Register and Late Register', (path, doors) => {
    const page = src(path);
    expect(page).toContain('const { label: entryHeld } = useEntryFreeze();');
    expect(page.match(/entryHeld !== undefined/g)).toHaveLength(doors);
    expect(page.match(/entryHeld \?\?/g)).toHaveLength(doors);
  });

  it('the club lobby boards hold registration through their one closed label', () => {
    expect(src('src/pages/ClubHomePage.tsx')).toMatch(
      /const arenaRegistrationClosedLabel =[\s\S]{0,160}\?\?\s*entryFreeze\.label;/
    );
  });

  it('no other page calls the registration hook without the freeze', () => {
    // A new register surface must add itself above, or go through the lobby card.
    const known = [
      'src/components/tournament/details/useSatelliteRegistration.ts',
      'src/pages/ClubHomePage.tsx',
      'src/pages/TournamentPage.tsx',
      'src/pages/UnionGamesPage.tsx',
      'src/pages/XMTTPage.tsx',
      'src/pages/tournament/TournamentDetails.tsx',
      'src/pages/tournament/TournamentLobbyPage.tsx',
    ];
    const files = import.meta.glob('../src/**/*.{ts,tsx}', {
      query: '?raw',
      import: 'default',
      eager: true,
    }) as Record<string, string>;
    const callers = Object.entries(files)
      .filter(([path, text]) => /= useTournamentRegistration\(/.test(text) && !/hooks\//.test(path))
      .map(([path]) => path.replace('../', ''))
      .sort();
    expect(callers).toEqual([...known].sort());
  });
});
