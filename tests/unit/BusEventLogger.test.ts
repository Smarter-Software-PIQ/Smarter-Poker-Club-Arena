/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  UNIT TESTS — BusEventLogger
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Tests CRITICAL_EVENTS list, batch lifecycle, start/stop, getBatchSize,
 * and flush behavior.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ─── Mock dependencies ────────────────────────────────────────────────────

const sent = vi.hoisted(() => ({
  signedIn: 'test-user' as string | null,
  unread: null as null | Error,
  from: null as null | ((...args: unknown[]) => unknown),
}));

vi.mock('../../src/lib/supabase', () => {
  const buildChain = (): any => {
    const handler: ProxyHandler<any> = {
      get: (_target, prop) => {
        if (prop === 'then')
          return (resolve: (v: any) => void) => resolve({ data: null, error: null });
        return vi.fn().mockReturnValue(new Proxy({}, handler));
      },
    };
    return new Proxy({}, handler);
  };
  return {
    supabase: {
      from: (...args: unknown[]) => sent.from?.(...args) ?? buildChain(),
      auth: {
        getSession: async () => ({
          data: { session: sent.signedIn ? { user: { id: sent.signedIn } } : null },
          error: sent.unread,
        }),
      },
    },
  };
});

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: { emit: vi.fn(), subscribe: vi.fn(() => vi.fn()) },
}));

vi.mock('../../src/stores/useUserStore', () => ({
  useUserStore: { getState: () => ({ user: { id: 'test-user' } }) },
}));

// ─── Import AFTER mocks ──────────────────────────────────────────────────

import { busEventLogger } from '../../src/services/BusEventLogger';
import { masterBus } from '../../src/core/MasterBus';

import { shareLink } from '../../src/lib/share';

describe('BusEventLogger.record (share outcomes, 2026-11-15)', () => {
  afterEach(() => busEventLogger.stop());

  it('batches the event in this tab only: nothing is emitted on the cross-tab bus', () => {
    const before = busEventLogger.getBatchSize();
    busEventLogger.record('SHARE_OUTCOME', {
      source: 'TournamentDetails.share',
      outcome: 'copied',
    });
    expect(busEventLogger.getBatchSize()).toBe(before + 1);
    expect(masterBus.emit).not.toHaveBeenCalled();
  });

  it('once started, a real share tap lands in the batch; once stopped, it does not', async () => {
    busEventLogger.start();
    vi.stubGlobal('navigator', { share: vi.fn().mockResolvedValue(undefined) });
    const before = busEventLogger.getBatchSize();
    await shareLink({ source: 'TournamentBreakScreen.share', url: 'https://smarter.poker/t/x' });
    expect(busEventLogger.getBatchSize()).toBe(before + 1);
    busEventLogger.stop();
    const afterStop = busEventLogger.getBatchSize();
    await shareLink({ source: 'TournamentBreakScreen.share', url: 'https://smarter.poker/t/x' });
    expect(busEventLogger.getBatchSize()).toBe(afterStop);
    vi.unstubAllGlobals();
  });
});

describe('one event nobody may write never holds back the rest (2026-12-26)', () => {
  const rows: unknown[][] = [];
  let answer: { error: { code?: string; message: string } | null };
  beforeEach(() => {
    rows.length = 0;
    answer = { error: null };
    sent.signedIn = 'test-user';
    sent.from = () => ({
      insert: async (batch: unknown[]) => {
        rows.push(batch);
        return answer;
      },
    });
  });
  afterEach(async () => {
    answer = { error: null };
    sent.signedIn = 'test-user';
    await busEventLogger.flush();
    sent.from = null;
    busEventLogger.stop();
  });

  it('writes the events of the account that is signed in', async () => {
    busEventLogger.record('SHARE_OUTCOME', { source: 'a' });
    await busEventLogger.flush();
    expect(rows).toHaveLength(1);
    expect(busEventLogger.getBatchSize()).toBe(0);
  });

  it('drops what a signed-out player left behind, and asks the database nothing', async () => {
    busEventLogger.record('SHARE_OUTCOME', { source: 'a' });
    sent.signedIn = null;
    await busEventLogger.flush();
    expect(rows).toHaveLength(0);
    expect(busEventLogger.getBatchSize()).toBe(0);
  });

  it('keeps the events when it cannot read who is signed in', async () => {
    sent.unread = new Error('offline');
    busEventLogger.record('SHARE_OUTCOME', { source: 'x', outcome: 'copied' });
    await busEventLogger.flush();
    sent.unread = null;
    expect(rows).toHaveLength(0);
    expect(busEventLogger.getBatchSize()).toBe(1);
    await busEventLogger.flush();
    expect(rows).toHaveLength(1);
  });

  it('never sends a refused batch again, and does send a lost one again', async () => {
    busEventLogger.record('SHARE_OUTCOME', { source: 'a' });
    answer = { error: { code: '42501', message: 'refused' } };
    await busEventLogger.flush();
    expect(busEventLogger.getBatchSize()).toBe(0);
    busEventLogger.record('SHARE_OUTCOME', { source: 'b' });
    answer = { error: { message: 'TypeError: Load failed' } };
    await busEventLogger.flush();
    expect(busEventLogger.getBatchSize()).toBe(1);
  });
});

describe('BusEventLogger', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });

  afterEach(() => {
    busEventLogger.stop();
    vi.useRealTimers();
  });

  describe('getBatchSize', () => {
    it('should return 0 when no events queued', () => {
      expect(busEventLogger.getBatchSize()).toBe(0);
    });
  });

  describe('start / stop lifecycle', () => {
    it('should start without crashing', () => {
      busEventLogger.start();
      // No throw = pass
    });

    it('should not crash on double start', () => {
      busEventLogger.start();
      busEventLogger.start(); // Guard should prevent duplicate subscriptions
    });

    it('should stop without crashing', () => {
      busEventLogger.start();
      busEventLogger.stop();
    });

    it('should not crash on stop when not started', () => {
      busEventLogger.stop();
    });
  });

  describe('flush', () => {
    it('should not crash on flush when batch is empty', async () => {
      await busEventLogger.flush();
      // No throw = pass
    });
  });
});
