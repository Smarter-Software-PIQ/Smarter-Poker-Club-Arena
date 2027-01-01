/**
 * LAW: AN ALREADY-COMPLETED LIGHTNING POST-COMMIT ENVELOPE NEVER PAGES A STALL
 * (alerts 465779, 465782, 465789; 2027-01-01).
 *
 * Root cause of the chronic recurrence:
 * 1. `POST_COMMIT_BUDGET_MS` is 15,000 ms, equal to the RPC transport timeout.
 *    When a concurrent database operation held locks for ~15 s, attempt 1
 *    threw `supabase_timeout` at t = 15,000 ms and `now >= limit` broke out of
 *    `drainPostCommit` after a single attempt (`attempts: 1`) without a retry.
 * 2. When `oldestPendingPostCommit(hostTableId)` then succeeded:
 *    - If the timed-out RPC had already completed on Postgres and the table had
 *      no pending envelopes (`fresh === null`), `if (fresh) oldest = fresh`
 *      ignored `null`, fell back to `handHistoryId`, and filed a CRITICAL
 *      `LightningHandHost.post_commit_obligations_pending` stall alert for an
 *      empty queue (alert 465789: `oldest_pending_age_ms: null`).
 *    - If `this.handNumber` had already completed and a newer hand had just
 *      committed 944 ms earlier (`fresh.handNumber > this.handNumber`),
 *      `drainPostCommit` filed a CRITICAL alert claiming hand #63811832 was
 *      "stalled behind #63811906 (open 1 s)" — a hand 74 hands NEWER than
 *      itself (alert 465779).
 *    - Meanwhile `LightningHandBackend.oldestPendingPostCommit` collapsed a DB
 *      query error (`error !== null`) into `null`, making an unreadable table
 *      indistinguishable from an empty queue.
 *
 * Registry: docs/laws.d/server-src-lightning-aCompletedPostCommitEnvelopeNeverPagesAStall.md
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('../services/supabase/client.js', () => ({
  supabase: {
    from: vi.fn(() => {
      throw Error('Unexpected database access in the post-commit completion law fixture');
    }),
    rpc: vi.fn(() => {
      throw Error('Unexpected database RPC in the post-commit completion law fixture');
    }),
  },
  maintenanceSupabase: {},
}));
vi.mock('../services/errorReporter.js', () => ({
  reportError: vi.fn(),
  describeError: (e: unknown) => String((e as Error)?.message ?? e),
}));
const alerts = vi.hoisted(() => ({
  raised: [] as Array<{ source: string; message: string; details: Record<string, unknown> }>,
}));
vi.mock('../services/financialAlerts.js', () => ({
  raiseFinancialAlert: vi.fn(
    async (_sev: string, source: string, message: string, details: Record<string, unknown>) => {
      alerts.raised.push({ source, message, details });
    }
  ),
}));

const { mulberry32 } = await import('../engine/HandFuzzer.js');
const kit = await import('../testing/lightningHostTestKit.js');
const { PostCommitStallEpisodes } = await import('./LightningPostCommitStall.js');
const { buildHost, formedHand, flush, playOut, uid } = kit;

const foldAll = (_u: string, legal: string[]) => (legal.includes('fold') ? 'fold' : null);

beforeEach(() => {
  alerts.raised = [];
});
afterEach(() => {
  vi.useRealTimers();
});

describe('an already-completed Lightning post-commit envelope never pages a stall', () => {
  it('LightningHandBackend.oldestPendingPostCommit throws on query error so null unambiguously means zero pending rows', () => {
    const backendSrc = readFileSync(join(__dirname, 'LightningHandBackend.ts'), 'utf8');
    const start = backendSrc.indexOf('async oldestPendingPostCommit(');
    const nextMethod = backendSrc.indexOf('\n  async ', start + 1);
    const slice = backendSrc.slice(start, nextMethod > start ? nextMethod : undefined);
    expect(slice).toContain('if (error) throw new Error(');
    expect(slice).not.toContain('if (error || !data');
  });

  it('retries once when a single 15 s RPC timeout consumes the initial budget on attempt 1, and raises no alert when that confirmation succeeds', async () => {
    const stalls = new PostCommitStallEpisodes();
    let nowMs = Date.parse('2026-12-30T03:07:00.000Z');
    let calls = 0;
    const t = buildHost(formedHand(2, 63812688), [100, 100], {
      deps: {
        now: () => nowMs,
        sleep: async (ms: number) => {
          nowMs += ms;
        },
        postCommitBudgetMs: 15_000,
        postCommitStalls: stalls,
      } as any,
    });
    (t.backend.postCommit as any).mockImplementation(async () => {
      calls++;
      if (calls === 1) {
        nowMs += 15_000;
        throw new Error('post-commit obligations RPC failed: Error: supabase_timeout');
      }
      return { ok: true };
    });
    await t.host.start();
    await playOut(t.host, mulberry32(11), foldAll);
    await flush(60);
    expect(t.host.lifecycle).toBe('complete');
    expect(calls).toBe(2);
    expect(alerts.raised).toEqual([]);
    expect(stalls.episode(kit.HOST_TABLE)).toBeNull();
  });

  it('raises no alert when postCommit timed out on the wire but oldestPendingPostCommit proves the table queue is empty (alert 465789)', async () => {
    const stalls = new PostCommitStallEpisodes();
    let nowMs = Date.parse('2026-12-30T03:10:35.000Z');
    const t = buildHost(formedHand(2, 63812688), [100, 100], {
      deps: {
        now: () => nowMs,
        sleep: async (ms: number) => {
          nowMs += ms;
        },
        postCommitBudgetMs: 15_000,
        postCommitStalls: stalls,
      } as any,
    });
    (t.backend.postCommit as any).mockImplementation(async () => {
      nowMs += 15_000;
      throw new Error('post-commit obligations RPC failed: Error: supabase_timeout');
    });
    (t.backend as any).oldestPendingPostCommit = async () => null;
    await t.host.start();
    await playOut(t.host, mulberry32(12), foldAll);
    await flush(60);
    expect(t.host.lifecycle).toBe('complete');
    expect(alerts.raised).toEqual([]);
    expect(stalls.episode(kit.HOST_TABLE)).toBeNull();
  });

  it('raises no alert when oldestPendingPostCommit proves every hand up through this.handNumber already applied and only a newer hand is pending (alert 465779)', async () => {
    const stalls = new PostCommitStallEpisodes();
    let nowMs = Date.parse('2026-12-30T03:07:17.000Z');
    const t = buildHost(formedHand(2, 63811832), [100, 100], {
      deps: {
        now: () => nowMs,
        sleep: async (ms: number) => {
          nowMs += ms;
        },
        postCommitBudgetMs: 15_000,
        postCommitStalls: stalls,
      } as any,
    });
    (t.backend.postCommit as any).mockImplementation(async () => {
      nowMs += 15_000;
      throw new Error('post-commit obligations RPC failed: Error: supabase_timeout');
    });
    // Newer hand (+74 after this host's own assigned handNumber) committed 944 ms ago; our hand is already done.
    (t.backend as any).oldestPendingPostCommit = async () => {
      const liveHandNumber = (t.host as unknown as { handNumber: number }).handNumber;
      return {
        handId: uid(liveHandNumber + 74),
        handNumber: liveHandNumber + 74,
        committedAt: new Date(nowMs - 944).toISOString(),
      };
    };
    await t.host.start();
    await playOut(t.host, mulberry32(13), foldAll);
    await flush(60);
    expect(t.host.lifecycle).toBe('complete');
    expect(alerts.raised).toEqual([]);
  });

  it('still files the critical episode alert when this hand or an older predecessor genuinely remains pending, or when oldestPendingPostCommit throws', async () => {
    const stalls = new PostCommitStallEpisodes();
    let nowMs = Date.parse('2026-12-30T03:07:17.000Z');
    const t = buildHost(formedHand(2, 63811832), [100, 100], {
      deps: {
        now: () => nowMs,
        sleep: async (ms: number) => {
          nowMs += ms;
        },
        postCommitBudgetMs: 15_000,
        postCommitStalls: stalls,
      } as any,
    });
    let predecessorHandNumber = 0;
    (t.backend.postCommit as any).mockImplementation(async () => {
      nowMs += 15_000;
      throw new Error('post-commit obligations RPC failed: Error: supabase_timeout');
    });
    (t.backend as any).oldestPendingPostCommit = async () => {
      const liveHandNumber = (t.host as unknown as { handNumber: number }).handNumber;
      predecessorHandNumber = liveHandNumber - 2;
      return {
        handId: uid(predecessorHandNumber),
        handNumber: predecessorHandNumber,
        committedAt: new Date(nowMs - 45_000).toISOString(),
      };
    };
    await t.host.start();
    await playOut(t.host, mulberry32(14), foldAll);
    await flush(60);
    expect(predecessorHandNumber).toBeGreaterThan(0);
    expect(alerts.raised).toHaveLength(1);
    expect(alerts.raised[0].details).toMatchObject({
      outcome: 'stalled',
      attempts: 2,
      oldest_pending_hand_id: uid(predecessorHandNumber),
      oldest_pending_hand_number: predecessorHandNumber,
    });

    // And if oldestPendingPostCommit itself throws (unreadable DB), drainPostCommit fails closed and alerts.
    alerts.raised = [];
    const stalls2 = new PostCommitStallEpisodes();
    const t2 = buildHost(formedHand(2, 63811899), [100, 100], {
      deps: {
        now: () => nowMs,
        sleep: async (ms: number) => {
          nowMs += ms;
        },
        postCommitBudgetMs: 15_000,
        postCommitStalls: stalls2,
      } as any,
    });
    (t2.backend.postCommit as any).mockImplementation(async () => {
      nowMs += 15_000;
      throw new Error('post-commit obligations RPC failed: Error: supabase_timeout');
    });
    (t2.backend as any).oldestPendingPostCommit = async () => {
      throw new Error('oldestPendingPostCommit failed: connection reset');
    };
    await t2.host.start();
    await playOut(t2.host, mulberry32(15), foldAll);
    await flush(60);
    expect(alerts.raised).toHaveLength(1);
    expect(alerts.raised[0].details).toMatchObject({
      outcome: 'stalled',
      attempts: 2,
    });
  });
});
