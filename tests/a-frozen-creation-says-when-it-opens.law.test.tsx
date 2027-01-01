import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Alert 466769, 2026-12-31 21:59Z. A club operator created a tournament during
// the maintenance break. The database refused with MTT_CREATION_PLATFORM_FROZEN
// under SQLSTATE 55000, and the form said "Something It Depends On Changed.
// Refresh And Try Again." The operator tried four times in five minutes.

const FROZEN = { code: '55000', message: 'MTT_CREATION_PLATFORM_FROZEN' };
const NAMES_THE_WAIT =
  'The Platform Is On A Short Maintenance Break. Nothing Is Lost. Seats Reopen In About 4 Minutes.';

const m = vi.hoisted(() => ({
  frozen: true,
  refusal: null as null | { code: string; message: string },
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
  access: vi.fn(),
}));
vi.mock('../src/lib/supabase', () => {
  const answer = { data: null, error: null };
  const chain: any = new Proxy(
    {},
    {
      get: (_t, prop) =>
        prop === 'maybeSingle' || prop === 'single'
          ? async () => answer
          : prop === 'then'
            ? (resolve: (v: unknown) => void) => resolve(answer)
            : () => chain,
    }
  );
  return {
    supabase: {
      from: () => chain,
      rpc: (name: string) => {
        const result =
          name === 'fn_entry_purchases_frozen'
            ? { data: m.frozen, error: null }
            : name === 'fn_maintenance_break_state'
              ? { data: m.frozen ? [{ remaining_ms: 239_000 }] : [], error: null }
              : { data: null, error: name.startsWith('fn_create_') ? m.refusal : null };
        return Object.assign(Promise.resolve(result), { abortSignal: async () => result });
      },
    },
    getAuthUser: async () => ({ data: { user: { id: 'actor-1' } }, error: null }),
  };
});
vi.mock('../src/core/MasterBus', () => {
  const channel: any = { on: () => channel, subscribe: () => channel };
  return {
    masterBus: {
      emit: vi.fn(),
      subscribe: () => vi.fn(),
      getOrCreateChannel: () => channel,
      removeRegisteredChannel: vi.fn(),
    },
  };
});
vi.mock('../src/stores/useUserStore', () => ({
  useUserStore: (select: (state: unknown) => unknown) => select({ user: { id: 'actor-1' } }),
}));
vi.mock('../src/hooks/usePlatformCapability', () => ({ usePlatformCapability: () => 'available' }));
vi.mock('../src/services/GameAccessService', () => ({ fetchGameCreationAccess: m.access }));
vi.mock('../src/components/common/Toast', () => ({ useToast: () => m.toast }));
vi.mock('../src/components/cash/CashGameCreateFlow', () => ({ default: () => null }));

import CreateTournamentModal from '../src/components/club/CreateTournamentModal';
import TableConfigPage from '../src/pages/TableConfigPage';
import { __resetEntryFreezeForTests } from '../src/hooks/useEntryFreeze';
import { tournamentService } from '../src/services/TournamentService';
import { pickCode } from '../src/utils/errorReporter';

/** The real submit, against a database that answers `refusal`. */
const submit = () =>
  (tournamentService as any)
    .submitTournamentCreate(
      'club-1',
      'actor-1',
      { requestId: 'request-1', payload: {} },
      new AbortController().signal
    )
    .then(
      () => null,
      (error: Error) => error
    );

beforeEach(() => {
  vi.clearAllMocks();
  __resetEntryFreezeForTests();
  localStorage.clear();
  sessionStorage.clear();
  m.frozen = true;
  m.refusal = FROZEN;
  m.access.mockResolvedValue({ allowed: true, unionId: null, reason: 'ok' });
  vi.spyOn(tournamentService, 'resumePendingTournamentCreation').mockResolvedValue(null);
  vi.spyOn(tournamentService, 'createTournament').mockImplementation(async () => {
    throw await submit();
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function submitModal() {
  const { baseElement: container } = render(
    <CreateTournamentModal
      clubId="d6000000-0000-4000-8000-000000000001"
      initialFormat="mtt_freezeout"
      onClose={vi.fn()}
      onSuccess={vi.fn()}
    />
  );
  fireEvent.change(screen.getByPlaceholderText('E.G. Saturday Night Turbo'), {
    target: { value: 'New Years Eve' },
  });
  fireEvent.submit(container.querySelector('form')!);
  await waitFor(() => expect(tournamentService.createTournament).toHaveBeenCalledTimes(1));
}

async function submitPage() {
  render(
    <MemoryRouter>
      <TableConfigPage clubIdOverride="club-1" gameTypeOverride="nlh" embedded onExit={vi.fn()} />
    </MemoryRouter>
  );
  await waitFor(() => expect(m.access).toHaveBeenCalled());
  await act(async () => {});
  fireEvent.click(screen.getByRole('button', { name: 'MTT' }));
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Start' })));
  await waitFor(() => expect(tournamentService.createTournament).toHaveBeenCalledTimes(1));
}

it('the service calls the break a break, and keeps the reason', async () => {
  const error = await submit();
  expect(error.message).toMatch(/Short Maintenance Break/);
  expect(error.message).not.toMatch(/Changed|Refresh/);
  expect(error.reason).toBe('platform_frozen');
  // PlayersRefusedDuringFreeze counts this code.
  expect(pickCode(error, undefined)).toBe('PLATFORM_FROZEN');
});

it.each([
  ['the Create Game form', submitModal],
  ['the table setup page', submitPage],
])('%s names the wait, as a warning and not as a failure', async (_name, press) => {
  await press();
  await waitFor(() => expect(m.toast.warning).toHaveBeenCalledWith(NAMES_THE_WAIT));
  expect(m.toast.error).not.toHaveBeenCalled();
});

it.each([
  ['the Create Game form', submitModal],
  ['the table setup page', submitPage],
])('%s keeps the words of any other refusal', async (_name, press) => {
  m.frozen = false;
  m.refusal = { code: '55000', message: 'MTT_ADMISSION_CONTRACT_DRIFT' };
  await press();
  await waitFor(() =>
    expect(m.toast.error).toHaveBeenCalledWith(
      'Could Not Create The Tournament Because Something It Depends On Changed. Refresh And Try Again.'
    )
  );
  // The form may warn about its own schedule check; it must not name a break.
  expect(m.toast.warning.mock.calls.flat().join(' ')).not.toMatch(/Maintenance Break/);
});
