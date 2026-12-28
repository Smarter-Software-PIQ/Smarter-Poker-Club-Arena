/**
 * A SEAT NOBODY CAN CHARGE IS NOT FOLDED EARLY (2026-12-27, hand 63516392).
 *
 * The big blind was all in for 0.31 of 1. The small blind, 0.50 in, asked to fold before its turn; the bet level (1)
 * was above its 0.50, so the fold was recorded and the player released. Everybody else then folded, the controller had
 * nothing left to ask the small blind and ran the board, and the settlement was refused:
 * fold_type_disagrees_with_the_recorded_fold. A fold is recorded early only when a live opponent has put in more, which
 * is what makes sure the seat will be asked.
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

afterEach(() => vi.useRealTimers());

type Host = ReturnType<typeof buildHost>;
const fold = (t: Host, handId: string, userId: string) =>
  t.host.handlePlayerAction(userId, 'fast_fold', undefined, `lightning-hand:${handId}`);

/** Every fold the database was told of is the fold the settlement reports, for the same chips. */
function agrees(t: Host) {
  const asked = t.calls.settle.at(-1);
  if (!asked) return;
  for (const f of t.calls.fastFold) {
    const r = asked.results.find((x) => x.playerId === f.playerId)!;
    const back = (asked.handRow.returned_uncalled ?? {}) as Record<string, number>;
    expect(r.foldType).toBe(f.foldType);
    expect(r.won).toBe(0);
    expect(r.contributed + (back[f.playerId] ?? 0)).toBeCloseTo(f.committed, 2);
  }
}

/** Five seats, a big blind all in for less than the small blind. */
async function shortBigBlind(seed: number) {
  const formed = formedHand(5, seed);
  const t = buildHost(formed, [0.31, 100, 100, 100, 100]);
  await t.host.start();
  await flush();
  const st = t.host.peekState()!;
  const sb = st.players.find((p) => p.user_id === formed.sb)!;
  const bb = st.players.find((p) => p.user_id === formed.bb)!;
  expect(bb.is_all_in).toBe(true);
  expect(sb.bet).toBeGreaterThan(bb.bet);
  expect(st.currentBet).toBeGreaterThan(sb.bet);
  return { formed, t };
}

describe('a seat nobody can charge is not folded early', () => {
  it('the fold is held, nobody calls, and the hand settles as it was played', async () => {
    const { formed, t } = await shortBigBlind(4100);
    expect(fold(t, formed.handId, formed.sb).success).toBe(true);
    await flush();
    expect(t.calls.fastFold.map((f) => f.playerId)).not.toContain(formed.sb);
    expect(t.released.map((r) => r.playerId)).not.toContain(formed.sb);
    await playOut(t.host, mulberry32(1), () => 'fold');
    await flush();
    expect(t.host.lifecycle).toBe('complete');
    expect(t.calls.settle.at(-1)!.results.find((r) => r.playerId === formed.sb)!.foldType).toBe(
      'none'
    );
    agrees(t);
  });

  it('the first caller prices it: the player is released then, before the turn', async () => {
    const { formed, t } = await shortBigBlind(4200);
    fold(t, formed.handId, formed.sb);
    const first = t.host
      .peekState()!
      .players.find((p) => p.seat === t.host.peekState()!.currentPlayerSeat)!;
    expect(t.host.handlePlayerAction(first.user_id, 'call').success).toBe(true);
    await flush();
    expect(t.calls.fastFold.map((f) => f.playerId)).toContain(formed.sb);
    expect(t.released.map((r) => r.playerId)).toContain(formed.sb);
    await playOut(t.host, mulberry32(2));
    await flush();
    agrees(t);
  });

  it('holds over random hands with short stacks and folds asked for at any moment', async () => {
    for (let seed = 1; seed <= 60; seed++) {
      const rnd = mulberry32(seed);
      const n = 3 + Math.floor(rnd() * 4);
      const formed = formedHand(n, 5000 + seed * 100);
      const stacks = Array.from({ length: n }, () =>
        rnd() < 0.5 ? Math.round((0.05 + rnd() * 6) * 100) / 100 : 100
      );
      if (seed % 2) stacks[0] = Math.round((0.05 + rnd() * 0.9) * 100) / 100; // the big blind, under the small
      const t = buildHost(formed, stacks);
      await t.host.start();
      await playOut(t.host, rnd, (_u, legal) => {
        if (rnd() < 0.5)
          fold(t, formed.handId, formed.players[Math.floor(rnd() * formed.players.length)]);
        return rnd() < 0.6 && legal.includes('fold') ? 'fold' : null;
      });
      await flush();
      expect(t.host.lifecycle, `seed ${seed}`).toBe('complete');
      agrees(t);
    }
  });
});
