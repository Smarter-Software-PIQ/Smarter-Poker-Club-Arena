/**
 * OPPONENT HUD STORE PERSISTENCE & REFRESH HARDENING:
 * - Structured DB error preservation in supabaseHudDeps().read / .upsert
 * - Bounded transient retries + adaptive batch halving in persistOnce
 * - #sync retry + persistFailed accounting on permanent failure
 * - reloadMerge batching (HUD_REFRESH_BATCH) + per-key failure cooldown (HUD_REFRESH_RETRY_MS)
 */
import { describe, expect, it } from 'vitest';
import { drainFires, enableBrainTelemetry } from '../engine/BrainTelemetry.js';
import {
  HUD_PERSIST_RETRY_MS,
  HUD_REFRESH_BATCH,
  HUD_REFRESH_MAX_RETRIES,
  HUD_REFRESH_MS,
  HUD_REFRESH_RETRY_MS,
  HUD_SCHEMA_MISSING,
  HUD_SYNC_ROW,
  OpponentHudStore,
  hudRefreshRetryDelayMs,
  isTransientHudRefreshError,
  supabaseHudDeps,
  type HudStoredRow,
  type OpponentHudStoreDeps,
} from './OpponentHudStore.js';
import {
  applyHudHand,
  emptyHudProfile,
  handRecordFromRow,
  type HudHandRecord,
} from '../engine/opponentHud/OpponentHudProfile.js';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const H = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = 1_800_000_000_000;

function row(id: number, a: number, b: number, at = T0 + id * 1000) {
  return {
    id: H(id),
    created_at: new Date(at).toISOString(),
    game_variant: 'plo5',
    tournament_id: null,
    big_blind: 2,
    button_seat: 1,
    players: [
      { seat: 1, userId: U(a), stack: 400 },
      { seat: 2, userId: U(b), stack: 400 },
    ],
    actions: [
      { seat: 1, userId: U(a), stage: 'preflop', action: 'sb', amount: 1 },
      { seat: 2, userId: U(b), stage: 'preflop', action: 'bb', amount: 2 },
      { seat: 1, userId: U(a), stage: 'preflop', action: 'raise', amount: 6 },
      { seat: 2, userId: U(b), stage: 'preflop', action: 'fold', amount: 0 },
    ],
    community_cards: [],
    showdown: [],
    winners: [{ userId: U(a), amount: 8 }],
  };
}

function fakeDeps(stored: Map<string, HudStoredRow>) {
  if (!stored.has('plo5|*')) {
    stored.set('plo5|*', {
      user_id: '*',
      family: 'plo5',
      version: 1,
      hands: 0,
      wm_ms: T0,
      profile: { family: {}, stakes: {} },
    });
  }
  let now = T0;
  const upserts: object[][] = [];
  const deps: OpponentHudStoreDeps & { tick(ms: number): void; upserts: object[][] } = {
    handsPage: undefined,
    async read(ids, family) {
      return ids.flatMap((u) => {
        const r = stored.get(`${family}|${u}`);
        return r ? [r] : [];
      });
    },
    async recent() {
      return [...stored.values()];
    },
    async upsert(rows) {
      upserts.push(rows);
      const refused: string[] = [];
      for (const r of rows as {
        user_id: string;
        family: string;
        hands: number;
        profile: unknown;
      }[]) {
        const cur = stored.get(`${r.family}|${r.user_id}`);
        const special = r.user_id === '*' || r.user_id === '#sync';
        const base = (r as { base_rev?: number }).base_rev;
        if (special ? cur !== undefined && cur.hands > r.hands : base !== (cur?.rev ?? 0)) {
          refused.push(`${r.family}|${r.user_id}`);
        } else {
          stored.set(`${r.family}|${r.user_id}`, {
            ...(r as unknown as HudStoredRow),
            rev: (cur?.rev ?? 0) + 1,
          });
        }
      }
      return refused;
    },
    now: () => now,
    tick(ms) {
      now += ms;
    },
    upserts,
  };
  return deps;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function lifetime(user: number, n: number): HudStoredRow {
  const p = emptyHudProfile(U(user), 'plo5');
  for (let i = 0; i < n; i++) {
    applyHudHand(
      p,
      handRecordFromRow(row(10_000 + i, user, 99, T0 - 86_400_000 + i * 1000)) as HudHandRecord
    );
  }
  return { user_id: U(user), family: 'plo5', version: 1, hands: p.hands, wm_ms: p.wm, profile: p };
}

describe('OpponentHudStore: persistence and refresh hardening', () => {
  const armStore = async (store: OpponentHudStore) => {
    store.setArmed(true);
    for (let i = 0; i < 20 && !store.lastActivation; i++) await flush();
  };
  const fireCount = (fires: ReturnType<typeof drainFires>, feature: string): number =>
    fires.filter((f) => f.feature === feature).reduce((acc, f) => acc + f.fires, 0);

  it('supabaseHudDeps().read and .upsert preserve structured DB error code/status/message and keep HUD_SCHEMA_MISSING', async () => {
    const makeClient = (resp: {
      data: unknown;
      error: { code?: string; message?: string; details?: string; hint?: string } | null;
      status?: number;
    }) => ({
      rpc: () => ({
        abortSignal: async () => resp,
      }),
    });
    const ac = new AbortController();

    const readErr = await supabaseHudDeps(
      makeClient({
        data: null,
        error: {
          code: '57014',
          message: 'canceling statement due to statement timeout at https://db.internal/rpc\nextra',
          details: 'secret-row',
          hint: 'secret-hint',
        },
        status: 504,
      })
    )
      .read([U(1)], 'plo5', ac.signal)
      .then(
        () => null,
        (e: Error) => e
      );
    expect(readErr).toBeInstanceOf(Error);
    expect(readErr!.message).toMatch(
      /^opponent hud read failed \(code 57014, http 504\): canceling statement due to statement timeout at \[address\] extra$/
    );
    expect(readErr!.message).not.toMatch(/db\.internal|secret-row|secret-hint|\n/);

    await expect(
      supabaseHudDeps(
        makeClient({
          data: null,
          error: { code: 'PGRST202', message: 'Could not find the function' },
          status: 404,
        })
      ).read([U(1)], 'plo5', ac.signal)
    ).rejects.toThrow(HUD_SCHEMA_MISSING);

    const upsertErr = await supabaseHudDeps(
      makeClient({
        data: null,
        error: {
          code: '08006',
          message: 'connection lost to postgresql://svc:pw@db.internal:5432/postgres',
          details: 'row-payload',
        },
        status: 503,
      })
    )
      .upsert([], ac.signal)
      .then(
        () => null,
        (e: Error) => e
      );
    expect(upsertErr).toBeInstanceOf(Error);
    expect(upsertErr!.message).toMatch(
      /^opponent hud upsert failed \(code 08006, http 503\): connection lost to \[address\]$/
    );
    expect(upsertErr!.message).not.toMatch(/pw|db\.internal|row-payload/);
  });

  it('transient upsert failure recovers on retry without firing opponent_hud_persist_failed or OpponentHudPersistFailing', async () => {
    enableBrainTelemetry();
    drainFires();
    const stored = new Map<string, HudStoredRow>([
      [`plo5|${U(1)}`, lifetime(1, 5)],
      [`plo5|${U(2)}`, lifetime(2, 5)],
    ]);
    const deps = fakeDeps(stored);
    const realUpsert = deps.upsert;
    const sleeps: number[] = [];
    const warns: string[] = [];
    const alerts: [string, boolean][] = [];
    deps.sleep = async (ms) => {
      sleeps.push(ms);
    };
    deps.warn = (m) => warns.push(m);
    deps.alert = (name, firing) => alerts.push([name, firing]);
    let batchAttempts = 0;
    deps.upsert = async (rows, sig) => {
      const isSync = (rows as { user_id?: string }[]).some((r) => r.user_id === HUD_SYNC_ROW);
      if (!isSync && ++batchAttempts <= 2) {
        throw new Error('opponent hud upsert failed (code 57014, http 504): statement timeout');
      }
      return realUpsert(rows, sig);
    };
    const store = new OpponentHudStore(deps);
    await armStore(store);
    store.warm([U(1), U(2)], 'plo5', 'sit');
    await flush();
    expect(store.onAcceptedHand(row(90_001, 1, 2, T0 + 5_000))).toBe(2);
    drainFires();

    await store.persist();
    store.tickAlerts();

    const fires = drainFires();
    expect(batchAttempts).toBe(3);
    expect(sleeps).toEqual([...HUD_PERSIST_RETRY_MS]);
    expect(fireCount(fires, 'opponent_hud_persist_failed')).toBe(0);
    expect(fireCount(fires, 'opponent_hud_persist_ok')).toBeGreaterThanOrEqual(1);
    expect(alerts.filter(([n, f]) => n === 'OpponentHudPersistFailing' && f)).toEqual([]);
    expect(warns).toEqual([]);
    expect(store.stats().dirty).toBe(0);
    expect(stored.get(`plo5|${U(1)}`)!.hands).toBe(6);
    expect(stored.get(`plo5|${U(2)}`)!.hands).toBe(6);
    expect(stored.get(`plo5|${HUD_SYNC_ROW}`)).toBeDefined();
    store.stop();
  });

  it('multi-row batch failure splits in half and saves healthy profiles while isolating a failing row', async () => {
    enableBrainTelemetry();
    drainFires();
    const stored = new Map<string, HudStoredRow>();
    for (let u = 1; u <= 6; u++) stored.set(`plo5|${U(u)}`, lifetime(u, 3));
    const deps = fakeDeps(stored);
    const realUpsert = deps.upsert;
    const warns: string[] = [];
    const alerts: [string, boolean][] = [];
    deps.sleep = async () => {};
    deps.warn = (m) => warns.push(m);
    deps.alert = (name, firing) => alerts.push([name, firing]);
    const poisonUser = U(4);
    deps.upsert = async (rows, sig) => {
      if ((rows as { user_id?: string }[]).some((r) => r.user_id === poisonUser)) {
        throw new Error(
          'opponent hud upsert failed (code 22P02, http 400): bad payload at https://db.internal/x'
        );
      }
      return realUpsert(rows, sig);
    };
    const store = new OpponentHudStore(deps);
    await armStore(store);
    store.warm([U(1), U(2), U(3), U(4), U(5), U(6)], 'plo5', 'sit');
    await flush();
    expect(store.onAcceptedHand(row(91_001, 1, 2, T0 + 1_000))).toBe(2);
    expect(store.onAcceptedHand(row(91_002, 3, 4, T0 + 2_000))).toBe(2);
    expect(store.onAcceptedHand(row(91_003, 5, 6, T0 + 3_000))).toBe(2);
    drainFires();

    await store.persist();
    store.tickAlerts();

    const fires = drainFires();
    // All 5 healthy profiles were saved despite U(4) failing in the same batch.
    for (const u of [1, 2, 3, 5, 6]) {
      expect(stored.get(`plo5|${U(u)}`)!.hands, `user ${u}`).toBe(4);
    }
    expect(stored.get(`plo5|${poisonUser}`)!.hands).toBe(3);
    expect(store.stats().dirty).toBe(1);
    expect(fireCount(fires, 'opponent_hud_persist_failed')).toBe(1);
    expect(alerts.some(([n, f]) => n === 'OpponentHudPersistFailing' && f)).toBe(true);
    expect(warns.length).toBe(1);
    expect(warns[0]).toContain(poisonUser);
    expect(warns[0]).toContain('code 22P02');
    expect(warns[0]).not.toContain('db.internal');
    // #sync is NOT advanced while a profile remains unsaved.
    expect(stored.get(`plo5|${HUD_SYNC_ROW}`)).toBeUndefined();
    store.stop();
  });

  it('#sync transient failure retries cleanly and increments persistFailed if permanently failing', async () => {
    enableBrainTelemetry();
    drainFires();
    // Case A: #sync fails twice then succeeds on retry 2 -> zero persist_failed, no alert, no warn.
    {
      const stored = new Map<string, HudStoredRow>([
        [`plo5|${U(1)}`, lifetime(1, 5)],
        [`plo5|${U(2)}`, lifetime(2, 5)],
      ]);
      const deps = fakeDeps(stored);
      const realUpsert = deps.upsert;
      const warns: string[] = [];
      const alerts: [string, boolean][] = [];
      deps.sleep = async () => {};
      deps.warn = (m) => warns.push(m);
      deps.alert = (name, firing) => alerts.push([name, firing]);
      let syncAttempts = 0;
      deps.upsert = async (rows, sig) => {
        if ((rows as { user_id?: string }[]).some((r) => r.user_id === HUD_SYNC_ROW)) {
          if (++syncAttempts <= 2) throw new Error('transient sync error');
        }
        return realUpsert(rows, sig);
      };
      const store = new OpponentHudStore(deps);
      await armStore(store);
      store.warm([U(1), U(2)], 'plo5', 'sit');
      await flush();
      store.onAcceptedHand(row(92_001, 1, 2, T0 + 1_000));
      drainFires();

      await store.persist();
      store.tickAlerts();

      const fires = drainFires();
      expect(syncAttempts).toBe(3);
      expect(fireCount(fires, 'opponent_hud_persist_failed')).toBe(0);
      expect(alerts.filter(([n, f]) => n === 'OpponentHudPersistFailing' && f)).toEqual([]);
      expect(warns).toEqual([]);
      expect(stored.get(`plo5|${HUD_SYNC_ROW}`)).toBeDefined();
      store.stop();
    }

    // Case B: #sync permanently fails -> fires opponent_hud_persist_failed, increments persistFailed (raises alert), warns.
    {
      const stored = new Map<string, HudStoredRow>([
        [`plo5|${U(1)}`, lifetime(1, 5)],
        [`plo5|${U(2)}`, lifetime(2, 5)],
      ]);
      const deps = fakeDeps(stored);
      const realUpsert = deps.upsert;
      const warns: string[] = [];
      const alerts: [string, boolean][] = [];
      deps.sleep = async () => {};
      deps.warn = (m) => warns.push(m);
      deps.alert = (name, firing) => alerts.push([name, firing]);
      let syncAttempts = 0;
      deps.upsert = async (rows, sig) => {
        if ((rows as { user_id?: string }[]).some((r) => r.user_id === HUD_SYNC_ROW)) {
          syncAttempts += 1;
          throw new Error('opponent hud upsert failed (code 57014, http 504): sync timeout');
        }
        return realUpsert(rows, sig);
      };
      const store = new OpponentHudStore(deps);
      await armStore(store);
      store.warm([U(1), U(2)], 'plo5', 'sit');
      await flush();
      store.onAcceptedHand(row(92_002, 1, 2, T0 + 2_000));
      drainFires();

      await store.persist();
      store.tickAlerts();

      const fires = drainFires();
      expect(syncAttempts).toBe(1 + HUD_PERSIST_RETRY_MS.length);
      expect(fireCount(fires, 'opponent_hud_persist_failed')).toBe(1);
      expect(alerts.some(([n, f]) => n === 'OpponentHudPersistFailing' && f)).toBe(true);
      expect(warns.length).toBe(1);
      expect(warns[0]).toContain('#sync');
      expect(warns[0]).toContain('sync timeout');
      store.stop();
    }
  });

  it('reloadMerge batches by HUD_REFRESH_BATCH, retries once on transient failure, preserves cached profiles (stale-while-revalidate), and sets per-key cooldown', async () => {
    enableBrainTelemetry();
    drainFires();
    const users = Array.from({ length: HUD_REFRESH_BATCH + 5 }, (_, i) => U(100 + i));
    const stored = new Map<string, HudStoredRow>();
    for (let i = 0; i < users.length; i++) stored.set(`plo5|${users[i]}`, lifetime(100 + i, 3));
    const deps = fakeDeps(stored);
    const realRead = deps.read;
    const warns: string[] = [];
    const retryDelays: number[] = [];
    deps.sleep = async (ms) => {
      retryDelays.push(ms);
    };
    deps.warn = (m) => warns.push(m);
    let failReads = false;
    const readBatchSizes: number[] = [];
    deps.read = async (ids, family, sig) => {
      readBatchSizes.push(ids.length);
      if (failReads) {
        throw new Error('opponent hud read failed (code 57014, http 504): statement timeout');
      }
      return realRead(ids, family, sig);
    };
    const store = new OpponentHudStore(deps);
    await armStore(store);
    store.warm(users, 'plo5', 'sit');
    await flush();
    expect(store.stats().ready).toBe(users.length);

    // Advance past HUD_REFRESH_MS so all clean profiles become stale, then trigger failing refreshes.
    readBatchSizes.length = 0;
    retryDelays.length = 0;
    failReads = true;
    deps.tick(HUD_REFRESH_MS + 1_000);
    drainFires();

    store.warm(users, 'plo5', 'hand');
    await flush();

    // 25 stale users are split into batches of HUD_REFRESH_BATCH (20) and 5, each retried once (HUD_REFRESH_MAX_RETRIES = 1).
    expect(readBatchSizes).toHaveLength(2 * (1 + HUD_REFRESH_MAX_RETRIES));
    expect(readBatchSizes.filter((n) => n === HUD_REFRESH_BATCH)).toHaveLength(
      1 + HUD_REFRESH_MAX_RETRIES
    );
    expect(readBatchSizes.filter((n) => n === 5)).toHaveLength(1 + HUD_REFRESH_MAX_RETRIES);
    expect(retryDelays).toEqual([
      hudRefreshRetryDelayMs(1, HUD_REFRESH_BATCH),
      hudRefreshRetryDelayMs(1, 5),
    ]);
    const fires = drainFires();
    // Cached warm profiles stay ready and emit soft stale-served diagnostic instead of hard opponent_hud_refresh_failed.
    expect(store.stats().ready).toBe(users.length);
    for (const u of users) expect(store.profile(u, 'plo5')?.hands).toBe(3);
    expect(fireCount(fires, 'opponent_hud_refresh_retry_seen')).toBe(2);
    expect(fireCount(fires, 'opponent_hud_refresh_stale_served_seen')).toBe(2);
    expect(fireCount(fires, 'opponent_hud_refresh_failed')).toBe(0);
    expect(warns.length).toBe(2);
    expect(warns[0]).toContain('serving cached profiles');
    expect(warns[0]).toContain('code 57014');

    // Subsequent dealt hands within HUD_REFRESH_RETRY_MS trigger ZERO refresh reads (no retry storm).
    readBatchSizes.length = 0;
    for (let hand = 0; hand < 5; hand++) {
      deps.tick(5_000);
      store.warm(users, 'plo5', 'hand');
      await flush();
    }
    expect(readBatchSizes).toEqual([]);

    // Once cooldown expires and DB recovers, warm() refreshes cleanly and clears the cooldown.
    failReads = false;
    deps.tick(HUD_REFRESH_RETRY_MS);
    store.warm(users, 'plo5', 'hand');
    await flush();
    expect(readBatchSizes).toEqual([HUD_REFRESH_BATCH, 5]);
    expect(fireCount(drainFires(), 'opponent_hud_refresh_failed')).toBe(0);
    store.stop();
  });

  it('single-flight coalesces concurrent refresh calls, recovers on 1 transient retry, and emits opponent_hud_refresh_failed only on uncached or non-transient errors', async () => {
    enableBrainTelemetry();
    drainFires();
    const stored = new Map<string, HudStoredRow>([
      [`plo5|${U(1)}`, lifetime(1, 4)],
      [`plo5|${U(2)}`, lifetime(2, 5)],
    ]);
    const deps = fakeDeps(stored);
    deps.sleep = async () => {};
    const realRead = deps.read;
    let releaseGate: (() => void) | null = null;
    let readCalls = 0;
    let transientFailuresRemaining = 0;
    let nonTransientError: Error | null = null;
    deps.read = async (ids, family, sig) => {
      readCalls += 1;
      if (releaseGate) {
        await new Promise<void>((resolve) => {
          const prev = releaseGate;
          releaseGate = () => {
            prev?.();
            resolve();
          };
        });
      }
      if (nonTransientError) throw nonTransientError;
      if (transientFailuresRemaining > 0) {
        transientFailuresRemaining -= 1;
        throw new Error('opponent hud read failed (code 53300, http 503): too many clients');
      }
      return realRead(ids, family, sig);
    };

    const store = new OpponentHudStore(deps);
    await armStore(store);
    store.warm([U(1), U(2)], 'plo5', 'sit');
    await flush();
    expect(store.ready(U(1), 'plo5')).toBe(true);
    expect(store.ready(U(2), 'plo5')).toBe(true);

    // 1. Single-flight deduplication: 3 concurrent refresh requests for overlapping keys issue only 1 PostgREST read.
    readCalls = 0;
    drainFires();
    let unblock!: () => void;
    const gate = new Promise<void>((r) => {
      unblock = r;
    });
    deps.read = async (ids, family, sig) => {
      readCalls += 1;
      await gate;
      return realRead(ids, family, sig);
    };
    // Bump stored rev so merge applies once the single-flight read resolves.
    const updated1 = lifetime(1, 6);
    updated1.rev = 2;
    stored.set(`plo5|${U(1)}`, updated1);

    const p1 = store.refresh('plo5', [U(1), U(2)]);
    const p2 = store.refresh('plo5', [U(1)]);
    const p3 = store.refresh('plo5', [U(2), U(1)]);
    unblock();
    await Promise.all([p1, p2, p3]);
    expect(readCalls).toBe(1);
    expect(store.profile(U(1), 'plo5')?.hands).toBe(6);
    const coalescedFires = drainFires();
    expect(fireCount(coalescedFires, 'opponent_hud_refresh_coalesced_seen')).toBe(3);
    expect(fireCount(coalescedFires, 'opponent_hud_merged')).toBe(1);

    // 2. Bounded 1-retry recovery on transient DB pooler contention.
    deps.read = async (ids, family, sig) => {
      readCalls += 1;
      if (nonTransientError) throw nonTransientError;
      if (transientFailuresRemaining > 0) {
        transientFailuresRemaining -= 1;
        throw new Error('opponent hud read failed (code 53300, http 503): too many clients');
      }
      return realRead(ids, family, sig);
    };
    readCalls = 0;
    transientFailuresRemaining = 1;
    const updated2 = lifetime(2, 8);
    updated2.rev = 3;
    stored.set(`plo5|${U(2)}`, updated2);
    await store.refresh('plo5', [U(2)]);
    expect(readCalls).toBe(2);
    expect(store.profile(U(2), 'plo5')?.hands).toBe(8);
    const retryFires = drainFires();
    expect(fireCount(retryFires, 'opponent_hud_refresh_retry_seen')).toBe(1);
    expect(fireCount(retryFires, 'opponent_hud_refresh_failed')).toBe(0);
    expect(fireCount(retryFires, 'opponent_hud_refresh_stale_served_seen')).toBe(0);

    // 3. Uncached opponent hitting transient failure after retry MUST emit genuine opponent_hud_refresh_failed.
    readCalls = 0;
    transientFailuresRemaining = 5;
    await store.refresh('plo5', [U(99)]);
    expect(readCalls).toBe(1 + HUD_REFRESH_MAX_RETRIES);
    const uncachedFires = drainFires();
    expect(fireCount(uncachedFires, 'opponent_hud_refresh_retry_seen')).toBe(1);
    expect(fireCount(uncachedFires, 'opponent_hud_refresh_failed')).toBe(1);
    expect(fireCount(uncachedFires, 'opponent_hud_refresh_stale_served_seen')).toBe(0);

    // 4. Non-transient SQL/400 failure on cached opponent fails closed immediately (no retry, emits opponent_hud_refresh_failed).
    readCalls = 0;
    transientFailuresRemaining = 0;
    nonTransientError = new Error(
      'opponent hud read failed (code 22P02, http 400): invalid input syntax'
    );
    expect(isTransientHudRefreshError(nonTransientError)).toBe(false);
    await store.refresh('plo5', [U(1)]);
    expect(readCalls).toBe(1);
    const nonTransientFires = drainFires();
    expect(fireCount(nonTransientFires, 'opponent_hud_refresh_retry_seen')).toBe(0);
    expect(fireCount(nonTransientFires, 'opponent_hud_refresh_failed')).toBe(1);
    store.stop();
  });
});
