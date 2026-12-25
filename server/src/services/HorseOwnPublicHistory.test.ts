import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const fixture = vi.hoisted(() => ({
  rpc: vi.fn(),
  abort: vi.fn(),
  from: vi.fn(),
  select: vi.fn(),
  inIds: vi.fn(),
  limit: vi.fn(),
  categoryAbort: vi.fn(),
  response: { data: null, error: null } as any,
}));
vi.mock('./supabase/client.js', () => ({ supabase: { rpc: fixture.rpc, from: fixture.from } }));
import {
  readHorseOwnPublicHistory,
  resetHorseOwnPublicHistoryReadCache,
  getHorseOwnPublicHistoryReadCacheStats,
  HORSE_OWN_PUBLIC_HISTORY_DEFINITION_MD5,
  HORSE_OWN_PUBLIC_HISTORY_POSITIVE_TTL_MS,
  HORSE_OWN_PUBLIC_HISTORY_NEGATIVE_TTL_MS,
  HORSE_OWN_PUBLIC_HISTORY_UNCHANGED_TTL_MS,
  noteHorseOwnHandCommitted,
} from './HorseOwnPublicHistory.js';
import {
  currentBackgroundDbLaneSource,
  isInBackgroundDbLane,
} from './supabase/backgroundDatabaseBulkhead.js';
import type { HorseObserverReadContext } from '../engine/HorseObserverReadContext.js';
const context: HorseObserverReadContext = {
  version: 1,
  observerId: '11111111-1111-4111-8111-111111111111',
  variant: 'nlh',
  format: 'cash',
  dealtCount: 2,
};
beforeEach(() => {
  resetHorseOwnPublicHistoryReadCache();
  vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 11, 18, 0, 0));
  fixture.rpc.mockReset();
  fixture.from.mockReset().mockReturnValue({ select: fixture.select });
  fixture.select.mockReset().mockReturnValue({ in: fixture.inIds });
  fixture.inIds.mockReset().mockReturnValue({ limit: fixture.limit });
  fixture.limit.mockReset().mockReturnValue({ abortSignal: fixture.categoryAbort });
  fixture.categoryAbort.mockReset().mockResolvedValue({ data: [], error: null });
  fixture.abort.mockReset();
  fixture.rpc.mockReturnValue({ abortSignal: fixture.abort });
  fixture.abort.mockImplementation(async () => fixture.response);
  fixture.response = {
    data: {
      definitionMd5: HORSE_OWN_PUBLIC_HISTORY_DEFINITION_MD5,
      window: { version: 1, source: 'original_dealt_public_v1', context, capped: false, hands: [] },
    },
    error: null,
  };
});
afterEach(() => {
  vi.restoreAllMocks();
});
it('uses only the pinned individual public reader and original context, with a finite read deadline', async () => {
  expect(await readHorseOwnPublicHistory(context)).toEqual(fixture.response.data.window);
  expect(fixture.rpc).toHaveBeenCalledWith('fn_horse_own_public_history_read_v3', {
    p_observer: context.observerId,
    p_variant: 'nlh',
    p_format: 'cash',
    p_dealt_count: 2,
    p_before: expect.any(String),
  });
  expect(fixture.abort.mock.calls[0][0]).toBeInstanceOf(AbortSignal);
});
it.each(['definition', 'other_observer', 'format', 'extra', 'error', 'throw', 'empty'] as const)(
  'refuses %s rather than importing pooled or unknown history',
  async (fault) => {
    if (fault === 'definition') fixture.response.data.definitionMd5 = '0'.repeat(32);
    if (fault === 'other_observer')
      fixture.response.data.window.context = {
        ...context,
        observerId: '22222222-2222-4222-8222-222222222222',
      };
    if (fault === 'format') fixture.response.data.window.context = { ...context, format: 'mtt' };
    if (fault === 'extra') fixture.response.data.foreign = 'unknown';
    if (fault === 'error') fixture.response.error = { message: 'unavailable' };
    if (fault === 'throw') fixture.abort.mockRejectedValueOnce(Error('unavailable'));
    if (fault === 'empty') fixture.response.data = null;
    expect(await readHorseOwnPublicHistory(context)).toBeNull();
  }
);
it('never asks the provider for an invalid individual context', async () => {
  expect(await readHorseOwnPublicHistory({ ...context, observerId: 'unknown' })).toBeNull();
  expect(fixture.rpc).not.toHaveBeenCalled();
});
it('waits the measured non-blocking deadline, not the old 1.5 s that gave up on answered reads', async () => {
  const { HORSE_OWN_PUBLIC_HISTORY_TIMEOUT_MS } = await import('./HorseOwnPublicHistory.js');
  expect(HORSE_OWN_PUBLIC_HISTORY_TIMEOUT_MS).toBe(5_000);
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  await readHorseOwnPublicHistory(context);
  expect(timeout).toHaveBeenCalledWith(5_000);
  timeout.mockRestore();
});
it.each([
  ['error', 'horse_observer_history_error'],
  ['empty', 'horse_observer_history_empty_response'],
  ['throw', 'horse_observer_history_thrown'],
] as const)('names how a %s load failed beside the unavailable count', async (fault, named) => {
  const telemetry = await import('../engine/BrainTelemetry.js');
  telemetry.enableBrainTelemetry();
  telemetry.drainFires();
  if (fault === 'error') fixture.response.error = { message: 'unavailable' };
  if (fault === 'empty') fixture.response.data = null;
  if (fault === 'throw') fixture.abort.mockRejectedValueOnce(Error('unavailable'));
  expect(await readHorseOwnPublicHistory(context)).toBeNull();
  const fired = new Map(telemetry.drainFires().map((f) => [f.feature, f.fires]));
  expect(fired.get('horse_observer_history_unavailable')).toBe(1);
  expect(fired.get(named)).toBe(1);
});

const handId = '55555555-5555-4555-8555-555555555555';
const callerId = '22222222-2222-4222-8222-222222222222';
function withCalledHand() {
  const hand = {
    handId,
    tableId: '33333333-3333-4333-8333-333333333333',
    handNumber: 1000001,
    observerId: context.observerId,
    observerSeat: 1,
    position: 'BTN',
    playersDealt: 2,
    variant: 'nlh',
    format: 'cash',
    playedAtMs: 100,
    bigBlind: 2,
    actions: [
      {
        userId: context.observerId,
        seat: 1,
        action: 'bet',
        amount: 10,
        stage: 'river',
        timestamp: 1,
      },
      { userId: callerId, seat: 2, action: 'call', amount: 10, stage: 'river', timestamp: 2 },
    ],
    results: null,
  };
  fixture.response.data.window.hands = [hand];
  const row = {
    id: handId,
    game_variant: 'nlh',
    community_cards2: null,
    community_cards3: null,
    rit_boards: null,
    showdown: [{ user_id: callerId, mucked: false, hand_name: 'Pair', hole_cards: ['SECRET'] }],
  };
  fixture.categoryAbort.mockResolvedValue({ data: [row], error: null });
  return { hand, row };
}
it('restores public call categories only from validated original participant hands, without cards', async () => {
  withCalledHand();
  const result: any = await readHorseOwnPublicHistory(context);
  expect(result.hands[0].riverCalls).toEqual([{ userId: callerId, weak: true }]);
  expect(fixture.from).toHaveBeenCalledWith('hand_history');
  expect(fixture.inIds).toHaveBeenCalledWith('id', [handId]);
  expect(fixture.limit).toHaveBeenCalledWith(64);
  expect(fixture.categoryAbort.mock.calls[0][0]).toBe(fixture.abort.mock.calls[0][0]);
  expect(JSON.stringify(result)).not.toMatch(/SECRET|hole_cards|showdown|hand_name/);
  expect(fixture.response.data.window.hands[0]).not.toHaveProperty('riverCalls');
});
it.each([
  'mucked',
  'multi_board',
  'rit',
  'unknown_category',
  'other_hand',
  'query_error',
  'invalid_participation',
])('never fabricates restart call evidence for %s', async (fault) => {
  const { row, hand } = withCalledHand();
  if (fault === 'mucked') row.showdown[0].mucked = true;
  if (fault === 'rit') (row as any).rit_boards = [['Ah'], ['Kh']];
  if (fault === 'multi_board') (row as any).community_cards2 = ['Ah'];
  if (fault === 'unknown_category') row.showdown[0].hand_name = '';
  if (fault === 'other_hand') row.id = callerId;
  if (fault === 'query_error')
    fixture.categoryAbort.mockResolvedValue({ data: null, error: { message: 'unavailable' } });
  if (fault === 'invalid_participation') hand.observerId = callerId;
  const result: any = await readHorseOwnPublicHistory(context);
  if (fault === 'invalid_participation') {
    expect(result).toBeNull();
    expect(fixture.from).not.toHaveBeenCalled();
  } else if (fault === 'other_hand' || fault === 'query_error') {
    expect(result.hands[0]).not.toHaveProperty('riverCalls');
  } else expect(result.hands[0].riverCalls).toEqual([]);
});

it.each(['missing', 'stale', 'throw', 'captured'] as const)(
  'uses one bound sidecar in the existing load deadline and preserves original history for %s',
  async (mode) => {
    const { hand } = withCalledHand();
    const multi = { ...context, dealtCount: 3 };
    hand.playersDealt = 3;
    fixture.response.data.window.context = multi;
    // A third participant is public and folded before the two-player river.
    hand.actions.unshift({
      userId: '44444444-4444-4444-8444-444444444444',
      seat: 3,
      action: 'fold',
      amount: 0,
      stage: 'preflop',
      timestamp: 0,
    });
    fixture.categoryAbort.mockResolvedValue({ data: [], error: null });
    const base = structuredClone(fixture.response.data.window);
    const second = vi.fn(async (_signal: AbortSignal) => {
      if (mode === 'throw') throw Error('missing RPC');
      if (mode === 'missing') return { data: null, error: { message: 'missing RPC' } };
      const { HORSE_RIVER_NODE_DEFINITION_MD5, riverNodeBindings } =
        await import('../engine/horseDecision/riverNodeSidecar.js');
      return {
        error: null,
        data: {
          version: 1,
          status: 'captured',
          definitionMd5: mode === 'stale' ? '0'.repeat(32) : HORSE_RIVER_NODE_DEFINITION_MD5,
          hands: riverNodeBindings(base).map((b) => ({
            handId: b.handId,
            binding: b.binding,
            status: 'unavailable',
            reason: 'incomplete_or_bounded_nodes',
          })),
        },
      };
    });
    fixture.rpc.mockImplementation((name) => ({
      abortSignal: name === 'fn_horse_own_public_history_read_v3' ? fixture.abort : second,
    }));
    const result: any = await readHorseOwnPublicHistory(multi);
    expect(fixture.rpc).toHaveBeenCalledTimes(2);
    const original = fixture.rpc.mock.calls[0][1],
      enriched = fixture.rpc.mock.calls[1][1];
    expect(enriched).toMatchObject({
      p_observer: original.p_observer,
      p_variant: original.p_variant,
      p_dealt_count: 3,
      p_before: original.p_before,
    });
    expect(second.mock.calls[0][0]).toBe(fixture.abort.mock.calls[0][0]);
    expect(result.hands[0].actions).toEqual(base.hands[0].actions);
    expect(result.hands[0].riverNodeEvidence).toBe(mode === 'captured' ? 'unavailable' : undefined);
    expect(fixture.response.data.window).toEqual(base);
  }
);

it.each([
  ['error', 'provider_error'],
  ['empty', 'provider_empty_response'],
  ['source', 'provider_source_mismatch'],
  ['invalid', 'provider_invalid_window'],
  ['throw', 'provider_thrown'],
  ['deadline', 'provider_deadline'],
] as const)(
  'carries original %s cause through the actual service and cache',
  async (fault, reason) => {
    const { HorseOwnPublicHistoryCache } =
      await import('../engine/horseDecision/ownPublicHistory.js');
    const now = Date.now();
    if (fault === 'error') fixture.response.error = { message: 'never copied' };
    if (fault === 'empty') fixture.response.data = null;
    if (fault === 'source') fixture.response.data.definitionMd5 = '0'.repeat(32);
    if (fault === 'invalid') fixture.response.data.window.hands = [{ private: 'never copied' }];
    if (fault === 'throw') fixture.abort.mockRejectedValueOnce(Error('never copied'));
    const timeout =
      fault === 'deadline'
        ? vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort())
        : null;
    if (fault === 'deadline') fixture.response.error = { message: 'never copied' };
    const cache = new HorseOwnPublicHistoryCache(readHorseOwnPublicHistory, () => now);
    try {
      expect(cache.forSnapshot(context, now)).toBeUndefined();
      await new Promise<void>((resolve) => setImmediate(resolve));
      const provenance = cache.provenance(context, now);
      expect(provenance).toEqual({
        version: 1,
        context,
        decisionTimeMs: now,
        state: 'unavailable',
        reason,
      });
      expect(JSON.stringify(provenance)).not.toMatch(/never copied|private|message/);
    } finally {
      cache.dispose();
      timeout?.mockRestore();
    }
  }
);
it('diagnostic callback failure cannot change an existing null read outcome', async () => {
  fixture.response.error = { message: 'not transported' };
  expect(
    await readHorseOwnPublicHistory(context, () => {
      throw Error('diagnostic');
    })
  ).toBeNull();
});

const tableNone = { version: 1, speed: 'table', ante: 'none' } as const;
const domainContext: HorseObserverReadContext = {
  ...context,
  version: 2,
  publicMemoryDomain: tableNone,
};
it('loads v2 history through the installed v1 reader and binds the window to the domain context', async () => {
  const { hand, row } = withCalledHand();
  fixture.categoryAbort.mockResolvedValue({
    data: [{ ...row, public_memory_domain: tableNone }],
    error: null,
  });
  const result: any = await readHorseOwnPublicHistory(domainContext);
  expect(fixture.rpc).toHaveBeenCalledWith('fn_horse_own_public_history_read_v3', {
    p_observer: context.observerId,
    p_variant: 'nlh',
    p_format: 'cash',
    p_dealt_count: 2,
    p_before: expect.any(String),
  });
  expect(fixture.select.mock.calls[0][0]).toContain('public_memory_domain');
  expect(result.context).toEqual(domainContext);
  expect(result.capped).toBe(false);
  expect(result.hands).toHaveLength(1);
  expect(result.hands[0]).toMatchObject({ handId: hand.handId, publicMemoryDomain: tableNone });
  const { makeOwnPublicHistoryPacket } =
    await import('../engine/horseDecision/ownPublicHistory.js');
  expect(makeOwnPublicHistoryPacket(result, Date.now())).not.toBeNull();
  // The provider's own window was not mutated.
  expect(fixture.response.data.window.context).toEqual(context);
});
it.each([
  ['legacy row without a domain', {}],
  ['a different speed', { public_memory_domain: { ...tableNone, speed: 'lightning' } }],
  ['a different ante', { public_memory_domain: { ...tableNone, ante: 'big_blind' } }],
  ['a malformed domain', { public_memory_domain: { speed: 'table' } }],
] as const)('a v2 window excludes a hand with %s and marks itself capped', async (_n, patch) => {
  const { row } = withCalledHand();
  fixture.categoryAbort.mockResolvedValue({ data: [{ ...row, ...patch }], error: null });
  const telemetry = await import('../engine/BrainTelemetry.js');
  telemetry.enableBrainTelemetry();
  telemetry.drainFires();
  const result: any = await readHorseOwnPublicHistory(domainContext);
  expect(result.context).toEqual(domainContext);
  expect(result.hands).toEqual([]);
  expect(result.capped).toBe(true);
  const fired = new Map(telemetry.drainFires().map((f) => [f.feature, f.fires]));
  expect(fired.get('horse_observer_history_domain_partitioned')).toBe(1);
  const { makeOwnPublicHistoryPacket } =
    await import('../engine/horseDecision/ownPublicHistory.js');
  expect(makeOwnPublicHistoryPacket(result, Date.now())).not.toBeNull();
});
it('a v2 read whose category rows are unavailable keeps no hand rather than guessing a domain', async () => {
  withCalledHand();
  fixture.categoryAbort.mockResolvedValue({ data: null, error: { message: 'unavailable' } });
  const result: any = await readHorseOwnPublicHistory(domainContext);
  expect(result.hands).toEqual([]);
  expect(result.capped).toBe(true);
});
it('a v2 read of an empty window answers the domain context', async () => {
  const result: any = await readHorseOwnPublicHistory(domainContext);
  expect(result).toEqual({ ...fixture.response.data.window, context: domainContext });
});
it('a v1 read leaves hands untagged and unpartitioned', async () => {
  const { row } = withCalledHand();
  fixture.categoryAbort.mockResolvedValue({
    data: [{ ...row, public_memory_domain: tableNone }],
    error: null,
  });
  const result: any = await readHorseOwnPublicHistory(context);
  expect(result.context).toEqual(context);
  expect(result.hands).toHaveLength(1);
  expect(result.hands[0].publicMemoryDomain).toEqual(tableNone);
});

it('routes DB history fetches through BackgroundDatabaseBulkhead lane horse_own_public_history', async () => {
  const observed: Array<{ inLane: boolean; source: string | null }> = [];
  withCalledHand();
  fixture.rpc.mockImplementation(() => {
    observed.push({ inLane: isInBackgroundDbLane(), source: currentBackgroundDbLaneSource() });
    return { abortSignal: fixture.abort };
  });
  fixture.from.mockImplementation(() => {
    observed.push({ inLane: isInBackgroundDbLane(), source: currentBackgroundDbLaneSource() });
    return { select: fixture.select };
  });
  const result: any = await readHorseOwnPublicHistory(context);
  expect(result?.hands).toHaveLength(1);
  expect(observed).toEqual([
    { inLane: true, source: 'horse_own_public_history' },
    { inLane: true, source: 'horse_own_public_history' },
  ]);
  expect(isInBackgroundDbLane()).toBe(false);
});

it('serves publicMemoryDomain switches from the shared raw-read cache with zero extra DB calls', async () => {
  const tableBigBlind = { version: 1, speed: 'table', ante: 'big_blind' } as const;
  const domainNone: HorseObserverReadContext = {
    ...context,
    version: 2,
    publicMemoryDomain: tableNone,
  };
  const domainBb: HorseObserverReadContext = {
    ...context,
    version: 2,
    publicMemoryDomain: tableBigBlind,
  };
  const { hand, row } = withCalledHand();
  const hand2Id = '66666666-6666-4666-8666-666666666666';
  const hand2 = { ...structuredClone(hand), handId: hand2Id, handNumber: 1000002 };
  fixture.response.data.window.hands = [hand, hand2];
  fixture.categoryAbort.mockResolvedValue({
    data: [
      { ...row, id: handId, public_memory_domain: tableNone },
      { ...row, id: hand2Id, public_memory_domain: tableBigBlind },
    ],
    error: null,
  });

  const r1: any = await readHorseOwnPublicHistory(domainNone);
  const r2: any = await readHorseOwnPublicHistory(domainBb);
  const r3: any = await readHorseOwnPublicHistory(context);

  expect(fixture.rpc).toHaveBeenCalledTimes(1);
  expect(fixture.from).toHaveBeenCalledTimes(1);
  expect(r1.hands.map((h: any) => h.handId)).toEqual([handId]);
  expect(r1.capped).toBe(true);
  expect(r2.hands.map((h: any) => h.handId)).toEqual([hand2Id]);
  expect(r2.capped).toBe(true);
  expect(r3.hands.map((h: any) => h.handId)).toEqual([handId, hand2Id]);
  expect(r3.capped).toBe(false);
  expect(getHorseOwnPublicHistoryReadCacheStats().entries).toBe(1);
  expect(getHorseOwnPublicHistoryReadCacheStats().bytes).toBeGreaterThan(0);
});

it('coalesces concurrent shard and domain misses on the same base key into one DB round-trip', async () => {
  const tableBigBlind = { version: 1, speed: 'table', ante: 'big_blind' } as const;
  const domainNone: HorseObserverReadContext = {
    ...context,
    version: 2,
    publicMemoryDomain: tableNone,
  };
  const domainBb: HorseObserverReadContext = {
    ...context,
    version: 2,
    publicMemoryDomain: tableBigBlind,
  };
  const { row } = withCalledHand();
  fixture.categoryAbort.mockResolvedValue({
    data: [{ ...row, public_memory_domain: tableNone }],
    error: null,
  });

  let releaseRpc!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseRpc = resolve;
  });
  fixture.abort.mockImplementation(async () => {
    await gate;
    return fixture.response;
  });

  const p1 = readHorseOwnPublicHistory(domainNone);
  const p2 = readHorseOwnPublicHistory(domainBb);
  const p3 = readHorseOwnPublicHistory(context);
  expect(getHorseOwnPublicHistoryReadCacheStats().inFlight).toBe(1);
  releaseRpc();

  const [r1, r2, r3] = (await Promise.all([p1, p2, p3])) as any[];
  expect(fixture.rpc).toHaveBeenCalledTimes(1);
  expect(fixture.from).toHaveBeenCalledTimes(1);
  expect(r1.hands).toHaveLength(1);
  expect(r2.hands).toHaveLength(0);
  expect(r3.hands).toHaveLength(1);
  expect(getHorseOwnPublicHistoryReadCacheStats().inFlight).toBe(0);
});

it('never caches failures, propagates exact failure reason to all coalesced callers, and retries on next call', async () => {
  let releaseRpc!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseRpc = resolve;
  });
  fixture.response.error = { message: 'transient_db_error' };
  fixture.abort.mockImplementationOnce(async () => {
    await gate;
    return fixture.response;
  });

  const reasons1: string[] = [];
  const reasons2: string[] = [];
  const p1 = readHorseOwnPublicHistory(context, (r) => reasons1.push(r));
  const p2 = readHorseOwnPublicHistory(domainContext, (r) => reasons2.push(r));
  releaseRpc();
  expect(await Promise.all([p1, p2])).toEqual([null, null]);
  expect(reasons1).toEqual(['provider_error']);
  expect(reasons2).toEqual(['provider_error']);
  expect(getHorseOwnPublicHistoryReadCacheStats().entries).toBe(0);

  // Subsequent call recovers with a fresh DB fetch.
  fixture.response.error = null;
  const recovered: any = await readHorseOwnPublicHistory(context);
  expect(recovered).toEqual(fixture.response.data.window);
  expect(fixture.rpc).toHaveBeenCalledTimes(2);
});

it('enforces TTL expiry for positive (15m) and negative (10m) reads and monotonicity entry.fetchedAtMs <= cutoffMs', async () => {
  const t0 = Date.UTC(2026, 11, 11, 18, 0, 0);
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(t0);

  // Negative cache (empty hands): hits within 10m, misses at 10m.
  await readHorseOwnPublicHistory(context);
  expect(fixture.rpc).toHaveBeenCalledTimes(1);
  nowSpy.mockReturnValue(t0 + HORSE_OWN_PUBLIC_HISTORY_NEGATIVE_TTL_MS - 1);
  await readHorseOwnPublicHistory(context);
  expect(fixture.rpc).toHaveBeenCalledTimes(1);

  // Monotonicity guard: if cutoffMs steps behind entry.fetchedAtMs, never serve cached entry.
  nowSpy.mockReturnValue(t0 - 1_000);
  await readHorseOwnPublicHistory(context);
  expect(fixture.rpc).toHaveBeenCalledTimes(2);

  // Advance past negative TTL -> cache miss.
  nowSpy.mockReturnValue(t0 + HORSE_OWN_PUBLIC_HISTORY_NEGATIVE_TTL_MS);
  withCalledHand();
  await readHorseOwnPublicHistory(context);
  expect(fixture.rpc).toHaveBeenCalledTimes(3);

  // Positive cache (non-empty hands): retains up to 2h while ownHandsSinceRead === 0,
  // and drops to 15m once 1..7 own hands commit (evicting immediately at >= 8).
  nowSpy.mockReturnValue(
    t0 + HORSE_OWN_PUBLIC_HISTORY_NEGATIVE_TTL_MS + HORSE_OWN_PUBLIC_HISTORY_UNCHANGED_TTL_MS - 1
  );
  await readHorseOwnPublicHistory(context);
  expect(fixture.rpc).toHaveBeenCalledTimes(3);

  // Once an own hand commits, TTL tightens to 15m from fetchedAtMs.
  nowSpy.mockReturnValue(
    t0 + HORSE_OWN_PUBLIC_HISTORY_NEGATIVE_TTL_MS + HORSE_OWN_PUBLIC_HISTORY_POSITIVE_TTL_MS - 1
  );
  noteHorseOwnHandCommitted(context);
  await readHorseOwnPublicHistory(context);
  expect(fixture.rpc).toHaveBeenCalledTimes(3);
  nowSpy.mockReturnValue(
    t0 + HORSE_OWN_PUBLIC_HISTORY_NEGATIVE_TTL_MS + HORSE_OWN_PUBLIC_HISTORY_POSITIVE_TTL_MS
  );
  await readHorseOwnPublicHistory(context);
  expect(fixture.rpc).toHaveBeenCalledTimes(4);
});
