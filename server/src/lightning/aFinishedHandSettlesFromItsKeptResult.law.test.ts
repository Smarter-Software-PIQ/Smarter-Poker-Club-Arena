/**
 * A FINISHED LIGHTNING HAND SETTLES FROM ITS KEPT RESULT, IT IS NOT VOIDED (2026-12-28).
 *
 * Hand 63525615 (2026-12-27): the engine lost its table after the last card, kept the result, and voided the hand six
 * seconds later; the next engine was dealing on the same table by then. Hand 63585729 ended inside the 16:00 cutover's
 * freeze and nobody asked again. The database half is scripts/ci/test-a-finished-lightning-hand-settles-from-its-kept-result.py.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
const reportError = vi.hoisted(() => vi.fn());
/** The stored hand a settled hand is read back from; null is a database with no such row. */
const storedHand = vi.hoisted(() => ({ row: null as Record<string, unknown> | null }));
vi.mock('../services/supabase/client.js', () => ({
  supabase: {
    from: vi.fn(() => {
      const read = {
        select: () => read,
        eq: () => read,
        maybeSingle: async () => ({ data: storedHand.row, error: null }),
      };
      return read;
    }),
    rpc: vi.fn(),
  },
  maintenanceSupabase: {},
}));
vi.mock('../services/errorReporter.js', () => ({
  reportError,
  describeError: (e: unknown) => String(e),
}));
const { mulberry32 } = await import('../engine/HandFuzzer.js');
const { buildHost, formedHand, flush, playOut, uid } =
  await import('../testing/lightningHostTestKit.js');
const { KEEP_BEFORE_LEAVING_MS } = await import('./LightningHandHost.js');
const { keptHandsDue, settleKeptHandRpcName, settleKeptLightningHands } =
  await import('./LightningKeptHandSettler.js');
const { ClusterController } = await import('../cluster/ClusterController.js');
const { setOpponentHudStoreForTest } = await import('../services/OpponentHudStore.js');

afterEach(() => {
  vi.useRealTimers();
  reportError.mockClear();
});

async function finish(
  seed: number,
  settleScript: string[],
  o: { leaseGone?: boolean; keeps?: () => Promise<boolean> } = {}
) {
  const formed = formedHand(3, seed);
  let settling = false;
  const t = buildHost(formed, [100, 100, 100], {
    settleScript,
    lease: () =>
      o.leaseGone && settling ? null : { instance: 'test-instance', generation: uid(4242) },
  } as never);
  if (o.keeps) t.backend.keepUnsettled = vi.fn(o.keeps) as never;
  await t.host.start();
  await playOut(t.host, mulberry32(seed), (_u, legal) => {
    settling = true;
    return legal.includes('check') ? 'check' : 'call';
  });
  await flush();
  return t;
}

describe('an engine that lost its table leaves a finished hand to the next one', () => {
  it('when it holds no lease at settlement: kept, not voided, and its rooms are let go', async () => {
    const t = await finish(9301, ['ok'], { leaseGone: true });
    expect(t.calls.settle).toEqual([]);
    expect(t.calls.kept.map((k) => k.outcome)).toEqual(['host_lease_lost_before_settlement']);
    expect(t.calls.abandon).toEqual([]);
    expect(t.host.lifecycle).toBe('settlement_unknown');
    expect(t.released).toHaveLength(3);
  });

  it('when the database saw the table go first', async () => {
    const t = await finish(9302, ['lease_lost']);
    expect(t.calls.kept.map((k) => k.outcome)).toEqual(['settlement_refused:hand_lease_lost']);
    expect(t.calls.abandon).toEqual([]);
    expect(t.host.lifecycle).toBe('settlement_unknown');
  });

  it('but voids it when the database does not have the result, so nobody is held for nothing', async () => {
    const t = await finish(9303, ['ok'], { leaseGone: true, keeps: async () => false });
    expect(t.calls.abandon).toEqual(['host_lease_lost_before_settlement']);
    expect(t.host.lifecycle).toBe('abandoned');
  });

  it('and does not wait for that answer for ever', async () => {
    const t = await finish(9304, ['ok'], { leaseGone: true, keeps: () => new Promise(() => {}) });
    expect(t.calls.abandon).toEqual([]);
    expect(t.host.lifecycle).toBe('settling');
    expect(KEEP_BEFORE_LEAVING_MS).toBeLessThanOrEqual(30_000);
  });

  it('a result the database refused for good is still voided at once', async () => {
    const t = await finish(9305, ['refuse']);
    expect(t.calls.abandon).toEqual(['settlement_refused:lease_mismatch']);
  });
});

describe('the cluster pass settles the hands it names', () => {
  const [A, B] = [uid(1), uid(2)];
  const pass = (kept_due: unknown) => ({ ok: true, lightning_reaped: { ok: true, kept_due } });

  it('reads them from the pass, and nothing from an older or skipped pass', () => {
    expect(keptHandsDue(pass([A, 7, 'x', B]))).toEqual([A, B]);
    for (const data of [
      null,
      {},
      pass(undefined),
      { lightning_reaped: { skipped: 'cadence_15s' } },
    ])
      expect(keptHandsDue(data)).toEqual([]);
  });

  it('asks once for each; an answer that may change is left to the next pass, a final one is reported', async () => {
    const rpc = vi.fn(async (_fn: string, args: Record<string, unknown>) => ({
      data:
        args.p_hand_id === A
          ? { ok: true, hand_id: A }
          : { ok: false, again: true, reason: 'platform_frozen' },
      error: null,
    }));
    expect(await settleKeptLightningHands(pass([A, B]), rpc, () => {})).toEqual([A]);
    expect(rpc.mock.calls).toEqual([
      [settleKeptHandRpcName, { p_hand_id: A }],
      [settleKeptHandRpcName, { p_hand_id: B }],
    ]);
    expect(reportError).not.toHaveBeenCalled();
    const refused = async () => ({ data: { ok: false, again: false, reason: 'x' }, error: null });
    await settleKeptLightningHands(pass([A]), refused, () => {});
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it('gives the lifetime profiles the hand it settled, once, and no hand it did not (alert 466539)', async () => {
    const learned: Record<string, unknown>[] = [];
    setOpponentHudStoreForTest({
      onAcceptedHand: (row: unknown) => {
        learned.push(row as Record<string, unknown>);
        return 0;
      },
    } as never);
    storedHand.row = { game_variant: 'plo4', tournament_id: null, players: [{ userId: 'u1' }] };
    try {
      const rpc = async (_fn: string, args: Record<string, unknown>) =>
        args.p_hand_id === A
          ? { data: { ok: true, hand_id: A }, error: null }
          : { data: { ok: false, again: true, reason: 'platform_frozen' }, error: null };
      await settleKeptLightningHands(pass([A, B]), rpc, () => {});
      await flush();
      expect(learned.map((row) => row.id)).toEqual([A]);
      expect(learned[0]).toMatchObject(storedHand.row);
    } finally {
      storedHand.row = null;
      setOpponentHudStoreForTest(null);
    }
  });

  it('learns the stored row the settlement names, which is not always the hand id', async () => {
    const learn = vi.fn();
    const answer = async () => ({
      data: { ok: true, hand_id: A, hand_history_id: B },
      error: null,
    });
    expect(await settleKeptLightningHands(pass([A]), answer, () => {}, learn)).toEqual([A]);
    expect(learn.mock.calls).toEqual([[B]]);
  });

  it('never asks twice at once, and an unreachable database never throws', async () => {
    let answer!: (v: { data: unknown; error: unknown }) => void;
    const slow = vi.fn(() => new Promise<{ data: unknown; error: unknown }>((r) => (answer = r)));
    const first = settleKeptLightningHands(pass([A]), slow, () => {});
    await flush();
    expect(await settleKeptLightningHands(pass([A]), slow, () => {})).toEqual([]);
    expect(slow).toHaveBeenCalledTimes(1);
    answer({ data: { ok: true }, error: null });
    expect(await first).toEqual([A]);
    const gone = async () => {
      throw new Error('fetch failed');
    };
    await expect(settleKeptLightningHands(pass([A]), gone, () => {})).resolves.toEqual([]);
  });

  it('is wired into the controller, which does not wait for it', async () => {
    const asked: unknown[] = [];
    const rpc = (fn: string, args: Record<string, unknown>) => {
      if (fn !== settleKeptHandRpcName)
        return Promise.resolve({
          data: { ...pass([A]), results: [], rested_games: [] },
          error: null,
        });
      asked.push(args);
      return new Promise(() => {});
    };
    const controller = new ClusterController({
      eligibleHorseCount: () => 0,
      eligibleCounts: () => new Map(),
      ensureEngine: async () => true,
      hasEngine: () => true,
      seatedCount: async () => 0,
      frozen: () => false,
      rpc: rpc as never,
    });
    await controller.tick();
    await flush();
    expect(asked).toEqual([{ p_hand_id: A }]);
  });
});

describe('no later migration gives the reaper back its old habit', () => {
  it('every body of fn_lightning_reap_formations since asks for the kept hands first', () => {
    const dir = join(__dirname, '../../../supabase/migrations');
    const from = '20261228144703';
    const bodies = readdirSync(dir)
      .filter((f) => f.endsWith('.sql') && f >= from)
      .map((f) => readFileSync(join(dir, f), 'utf8'))
      .flatMap(
        (sql) =>
          sql.match(
            /CREATE OR REPLACE FUNCTION public\.fn_lightning_reap_formations\([\s\S]*?\$function\$[\s\S]*?\$function\$/g
          ) ?? []
      );
    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) {
      expect(body).toContain('smarter_private.lightning_kept_hands_due(p_cluster_id)');
      expect(body).toContain('li.id <> ALL (v_hold)');
      expect(body).toContain("'kept_due'");
    }
  });
});
