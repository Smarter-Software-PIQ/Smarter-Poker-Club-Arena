/**
 * THE CARD COMES BACK AFTER THE APP CLOSES (Dan 2026-12-30).
 *
 * The rules of the question live in services/resultCardReceipts and the
 * database. This pins that the app actually ASKS it: once after it opens, and
 * again when a sign-in lands. On 2026-12-30 the timer was taken out on purpose
 * and all 138 related tests still passed; these do not.
 */
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const seen = vi.hoisted(() => ({ userId: null as string | null, calls: [] as string[] }));

vi.mock('../../src/lib/authUtils', () => ({
  readLocalSession: () => (seen.userId ? { userId: seen.userId } : null),
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    rpc: (fn: string) => {
      seen.calls.push(fn);
      return Promise.resolve({ data: null, error: null });
    },
  },
}));

// tests/setup.ts stands in for the bus; the sign-in case needs the real one.
vi.unmock('../../src/core/MasterBus');
vi.unmock('../../src/hooks/useMasterBusSubscription');

import TournamentRankingHost from '../../src/components/tournament/TournamentRankingHost';
// Loaded on demand by the host; read here first, so fake time never waits on a real file.
import '../../src/components/tournament/UnseenFinish';
import { ToastProvider } from '../../src/components/common/Toast';
import { masterBus } from '../../src/core/MasterBus';
import { resetResultCardReceipts } from '../../src/services/resultCardReceipts';
import {
  FINANCIAL_ADMIN_QUARANTINED_SHELL_POST_PATHS,
  FINANCIAL_ADMIN_SHELL_READ_ONLY_RPC_PATHS,
} from '../e2e/helpers/financial-readonly-guard';
import { resetPromptLaneForTests, SOFT_ASK_ORDER, usePromptTurn } from '../../src/lib/promptLane';
import { clearSessionSummary } from '../../src/services/pendingSessionSummary';

const open = (path: string) =>
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={[path]}>
        <TournamentRankingHost />
      </MemoryRouter>
    </ToastProvider>
  );
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const asked = () => seen.calls.filter((fn) => fn === 'ca_my_unseen_finish').length;

describe('the app asks for the finish its player never saw', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearSessionSummary();
    resetResultCardReceipts();
    resetPromptLaneForTests();
    seen.calls = [];
    seen.userId = 'u-hero';
  });
  afterEach(() => vi.useRealTimers());

  it('asks once after the app opens, and not before the first screen settles', async () => {
    open('/');
    await pass(1_000);
    expect(asked()).toBe(0);
    await pass(5_000);
    expect(asked()).toBe(1);
    await pass(60_000);
    expect(asked()).toBe(1);
  });

  it('asks when the sign-in lands after the app opened', async () => {
    seen.userId = null;
    open('/');
    await pass(6_000);
    expect(asked()).toBe(0);
    seen.userId = 'u-hero';
    await act(
      async () =>
        void masterBus.emit('AUTH_STATE_CHANGED', { userId: 'u-hero', isAuthenticated: true })
    );
    await pass(100);
    expect(asked()).toBe(1);
  });

  it('asks nothing on opening that a read-only certificate has not reviewed', async () => {
    // This host is on every page. Run 52889164144 failed because its new
    // question was missing from the list the live finance certificate allows.
    open('/');
    await pass(10_000);
    expect(seen.calls.length).toBeGreaterThan(0);
    const reviewed: readonly string[] = [
      ...FINANCIAL_ADMIN_SHELL_READ_ONLY_RPC_PATHS,
      ...FINANCIAL_ADMIN_QUARANTINED_SHELL_POST_PATHS,
    ];
    expect(seen.calls.filter((fn) => !reviewed.includes(`/rest/v1/rpc/${fn}`))).toEqual([]);
  });

  it('waits its turn behind a tutorial, then asks', async () => {
    // Live on 2026-12-30 the returned card rose under the poker tutorial, which took every tap.
    function Tutorial({ playing }: { playing: boolean }) {
      usePromptTurn('poker-tutorial', playing);
      return null;
    }
    const app = (playing: boolean) => (
      <ToastProvider>
        <MemoryRouter initialEntries={['/']}>
          <Tutorial playing={playing} />
          <TournamentRankingHost />
        </MemoryRouter>
      </ToastProvider>
    );
    const view = render(app(true));
    await pass(20_000);
    expect(asked()).toBe(0);
    view.rerender(app(false));
    await pass(100);
    expect(asked()).toBe(1);
  });

  it('comes before every other ask that is still waiting, and lets them go on when nothing is owed', async () => {
    expect(SOFT_ASK_ORDER[0]).toBe('unseen-finish');
    let push = false;
    function Push() {
      push = usePromptTurn('push', true).onScreen;
      return null;
    }
    render(
      <ToastProvider>
        <MemoryRouter initialEntries={['/']}>
          <TournamentRankingHost />
          <Push />
        </MemoryRouter>
      </ToastProvider>
    );
    await pass(10_000);
    expect(push).toBe(true);
  });

  it('never asks at a table', async () => {
    open('/table/11111111-1111-4111-8111-111111111111');
    await pass(6_000);
    expect(asked()).toBe(0);
  });
});
