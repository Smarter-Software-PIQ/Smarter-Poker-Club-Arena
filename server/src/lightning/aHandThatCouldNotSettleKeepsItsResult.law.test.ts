/**
 * A FINISHED LIGHTNING HAND THAT COULD NOT SETTLE KEEPS ITS RESULT (2026-12-25).
 *
 * Refused settlements on December 23 and 24 voided four hands with two players left; who won them existed only in
 * the engine and was lost. Every way a finished hand leaves settlement without settling hands its result over.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../services/supabase/client.js', () => ({
  supabase: { from: vi.fn(), rpc: vi.fn() },
  maintenanceSupabase: {},
}));
vi.mock('../services/errorReporter.js', () => ({
  reportError: vi.fn(),
  describeError: (e: unknown) => String(e),
}));
const { mulberry32 } = await import('../engine/HandFuzzer.js');
const { buildHost, formedHand, flush, playOut } =
  await import('../testing/lightningHostTestKit.js');
const { KEEP_UNSETTLED_WAITS_MS, keepUnsettledLightningHand } =
  await import('./LightningUnsettledHand.js');

afterEach(() => vi.useRealTimers());

async function finish(seed: number, settleScript: string[], showdown = true) {
  const formed = formedHand(3, seed);
  const t = buildHost(formed, [100, 100, 100], { settleScript } as never);
  await t.host.start();
  await playOut(t.host, mulberry32(seed), (_u, legal) =>
    showdown ? (legal.includes('check') ? 'check' : 'call') : legal.includes('fold') ? 'fold' : null
  );
  await flush();
  return { formed, t };
}

describe('a Lightning hand that could not settle keeps its result', () => {
  for (const [name, script, outcome, state] of [
    ['is refused', ['refuse'], 'settlement_refused:lease_mismatch', 'abandoned'],
    [
      'is never answered',
      ['transport'],
      'settlement_unknown:fn_lightning_settle_hand_failed',
      'settlement_unknown',
    ],
    ['meets a frozen Cluster', ['cluster_frozen'], 'cluster_frozen', 'abandoned'],
    ['freezes the Cluster', ['frozen'], 'froze_the_cluster:stack_invariant_failed', 'frozen'],
  ] as const) {
    it(`when its settlement ${name}, with who won and what each player put in`, async () => {
      const { formed, t } = await finish(9100 + script[0].length, [...script]);
      expect(t.host.lifecycle).toBe(state);
      expect(t.calls.kept).toHaveLength(1);
      const kept = t.calls.kept[0];
      expect(kept).toMatchObject({ handId: formed.handId, outcome });
      // Exactly what the settlement was asked, so it can be settled exactly.
      const { leaseInstance: _i, leaseGeneration: _g, ...asked } = t.calls.settle.at(-1)!;
      expect(kept.request).toEqual(asked);
      const won = kept.request.results.reduce((a, r) => a + r.won, 0);
      const put = kept.request.results.reduce((a, r) => a + r.contributed, 0);
      expect(won).toBeGreaterThan(0);
      expect(Math.round((won + kept.request.rake + kept.request.bbj) * 100)).toBe(
        Math.round(put * 100)
      );
    });
  }

  it('keeps nothing when the hand settles, at once or on a retry', async () => {
    expect((await finish(9201, ['ok'])).t.calls.kept).toEqual([]);
    expect((await finish(9202, ['transport', 'transport', 'ok'])).t.calls.kept).toEqual([]);
  });
});

describe('the record is asked for until the database has it', () => {
  const hand = {
    handId: '027ab7d1-b13c-4a9d-a7c3-4616f3d39e29',
    requestId: 'b13cc1cf-8efc-4147-a262-cb2c640bf701',
    hostTableId: '121f80d2-5290-42e5-a32b-4d3a702e2772',
    results: [
      {
        playerId: 'a',
        stackAfter: 130,
        contributed: 20,
        won: 50,
        foldType: 'none' as const,
        showed: true,
      },
    ],
    rake: 1,
    bbj: 0,
    handRow: { hole_cards: { a: ['As', 'Ks'] } },
  };
  const run = async (answers: Array<{ data: unknown; error: unknown } | 'throw'>) => {
    const rpc = vi.fn(async (_fn: string, _args: Record<string, unknown>) => {
      const next = answers.length > 1 ? answers.shift()! : answers[0];
      if (next === 'throw') throw new Error('fetch failed');
      return next;
    });
    const waits: number[] = [];
    const report = vi.fn();
    const learn = vi.fn();
    const ok = await keepUnsettledLightningHand(hand, 'settlement_refused:x', {
      rpc,
      sleep: async (ms) => void waits.push(ms),
      report,
      learn,
    });
    return { ok, rpc, waits, report, learn };
  };

  it('a database that cannot be reached is asked again, and the record lands', async () => {
    const r = await run([
      'throw',
      { data: null, error: { code: '57014' } },
      { data: { ok: true, kept: true }, error: null },
    ]);
    expect(r.ok).toBe(true);
    expect(r.rpc).toHaveBeenCalledTimes(3);
    expect(r.waits).toEqual(KEEP_UNSETTLED_WAITS_MS.slice(1, 3));
    expect(r.rpc.mock.calls[0][0]).toBe('fn_lightning_keep_unsettled_hand');
    expect(r.rpc.mock.calls[0][1]).toMatchObject({
      p_hand_id: hand.handId,
      p_outcome: 'settlement_refused:x',
      p_request: { p_results: [{ player_id: 'a', contributed: 20, won: 50 }], p_rake: 1, p_bbj: 0 },
    });
  });

  it('it stops after about twenty minutes and says which hand, never a card', async () => {
    const r = await run(['throw']);
    expect(r.ok).toBe(false);
    expect(r.rpc).toHaveBeenCalledTimes(KEEP_UNSETTLED_WAITS_MS.length);
    expect(KEEP_UNSETTLED_WAITS_MS.reduce((a, b) => a + b, 0)).toBeGreaterThan(15 * 60_000);
    expect(r.report).toHaveBeenCalledTimes(1);
    const said = String(r.report.mock.calls[0][0]);
    expect(said).toContain(hand.handId);
    expect(said).not.toMatch(/As|Ks|hole/);
  });

  it('a hand that had settled after all is learned once; a kept one is not learned yet (alert 466539)', async () => {
    const settled = { data: { ok: true, kept: false, reason: 'settled' }, error: null };
    const found = await run(['throw', settled]);
    expect(found.ok).toBe(true);
    expect(found.learn.mock.calls).toEqual([[hand.handId]]);
    const kept = await run([{ data: { ok: true, kept: true, first: true }, error: null }]);
    expect(kept.learn).not.toHaveBeenCalled();
  });

  it('a definite refusal is reported once and not asked again', async () => {
    const r = await run([{ data: { ok: false, reason: 'hand_not_found' }, error: null }]);
    expect(r.rpc).toHaveBeenCalledTimes(1);
    expect(r.report).toHaveBeenCalledTimes(1);
  });
});
