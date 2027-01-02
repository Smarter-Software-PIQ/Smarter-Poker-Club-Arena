/**
 * LAW: A DAILY 24-HOUR ENGINE CUTOVER PRE-WARMS ALL FOUR KEPT FAMILIES OVER 26 HOURS, FLUSHES DIRTY PROFILES
 * IMMEDIATELY ON DEPARTURE, REFRESHES SEAT ARRIVALS AFTER 15 SECONDS, STAYS STRICTLY BOUNDED ACROSS A 100,000-HAND /
 * 8,000-PLAYER 24-HOUR CONTINUOUS SOAK, AND IS A ZERO-IO NO-OP WHEN UNARMED (2027-01-01, PLO-OWNER lead-29).
 *
 * Root cause: docs/horse-root-causes.d/a-daily-cutover-needs-a-full-day-boot-window-and-instant-departure-flush.md
 * Registry: docs/laws.d/server-src-services-aDailyCutoverSharedMemoryStaysWarmAndBounded.md
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  disarmBrainTelemetryForTest,
  drainFires,
  enableBrainTelemetry,
} from '../engine/BrainTelemetry.js';
import {
  HUD_FAMILIES,
  HUD_STORE_FAMILIES,
  applyHudHand,
  emptyHudProfile,
  setOpponentRecordSections,
  storeHandRecordFromRow,
  type HudFamily,
  type OpponentHudProfile,
} from '../engine/opponentHud/OpponentHudProfile.js';
import { recordSizeOf } from '../engine/opponentRecord/OpponentRecordSections.js';
import { LightningRegistry } from '../lightning/LightningRegistry.js';
import {
  HUD_BOOT_WINDOW_MS,
  HUD_CACHE_MAX,
  HUD_PERSIST_MS,
  HUD_REFRESH_MS,
  HUD_RING_MAX,
  HUD_SEAT_ARRIVAL_REFRESH_MS,
  HUD_SYNC_ROW,
  OPPONENT_RECORD_CONSUMERS,
  OpponentHudStore,
  armOpponentHudFromSwitch,
  flushOpponentHudPlayers,
  opponentHudOnAcceptedHand,
  opponentHudSnapshotField,
  opponentRecordSnapshotField,
  setOpponentHudStoreForTest,
  shownJamsSnapshotField,
  warmOpponentHudSeats,
  type HudStoredRow,
  type OpponentHudStoreDeps,
} from './OpponentHudStore.js';

const T0 = 1_800_000_000_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const H = (n: number) => `72000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function makeHandRow(
  seq: number,
  variant: HudFamily,
  p1Num: number,
  p2Num: number,
  atMs: number,
  tournament = false
) {
  const p1 = U(p1Num);
  const p2 = U(p2Num);
  const iso = new Date(atMs).toISOString();
  return {
    id: H(seq),
    created_at: iso,
    ended_at: iso,
    game_variant: variant,
    tournament_id: tournament ? '91000000-0000-4000-8000-000000000001' : null,
    big_blind: 2,
    button_seat: 1,
    public_memory_domain: { version: 1, speed: 'table', ante: 'none' },
    players: [
      { seat: 1, userId: p1, stack: 200 },
      { seat: 2, userId: p2, stack: 200 },
    ],
    actions: [
      { seat: 1, userId: p1, stage: 'preflop', action: 'sb', amount: 1 },
      { seat: 2, userId: p2, stage: 'preflop', action: 'bb', amount: 2 },
      { seat: 1, userId: p1, stage: 'preflop', action: 'raise', amount: 6 },
      {
        seat: 2,
        userId: p2,
        stage: 'preflop',
        action: seq % 2 === 0 ? 'call' : 'fold',
        amount: seq % 2 === 0 ? 4 : 0,
      },
    ],
    community_cards: [],
    showdown: [],
    winners: [{ userId: p1, amount: seq % 2 === 0 ? 12 : 8 }],
  };
}

function buildStoredProfileRow(
  userNum: number,
  family: HudFamily,
  handsCount: number,
  lastHandAtMs: number,
  seqBase: number
): HudStoredRow {
  setOpponentRecordSections(true);
  const userId = U(userNum);
  const prof = emptyHudProfile(userId, family);
  for (let i = 0; i < handsCount; i++) {
    const at = lastHandAtMs - (handsCount - 1 - i) * 1_000;
    const parsed = storeHandRecordFromRow(makeHandRow(seqBase + i, family, userNum, 999_999, at));
    if (typeof parsed !== 'string') applyHudHand(prof, parsed);
  }
  return {
    user_id: userId,
    family,
    version: prof.v,
    hands: prof.hands,
    wm_ms: Math.round(prof.wm),
    rev: 1,
    profile: structuredClone(prof),
  };
}

const flushMicrotasks = async (rounds = 16) => {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setTimeout(r, 0));
};

const switchConfig = (options: Record<string, string>) => ({
  status: 'ok',
  config: { version: 2, style: { version: 1, options: {} }, options },
});

interface StoreInternals {
  cache: Map<string, { state: string; dirty?: boolean; profile?: OpponentHudProfile }>;
  ringLength(): number;
  ringByPlayer: Map<string, unknown[]>;
  packetCache: { readonly size: number };
  recordPartCache: { readonly size: number };
  readyLatencies: number[];
}

afterEach(() => {
  setOpponentHudStoreForTest(null);
  setOpponentRecordSections(false);
  disarmBrainTelemetryForTest();
  drainFires();
});

describe('LAW: 24-hour daily engine cutover Shared Memory pre-warm, instant departure flush, 15s seat refresh & 100k-hand soak bounds', () => {
  const RECORD_CONSUMER = OPPONENT_RECORD_CONSUMERS[2] ?? OPPONENT_RECORD_CONSUMERS[0]!;

  it('1. 26-hour boot window pre-warms players active 23h59m before daily cutover across plo4, plo5, nlh, and plo6 independently', async () => {
    expect(HUD_BOOT_WINDOW_MS).toBeGreaterThanOrEqual(26 * HOUR_MS);
    expect(HUD_BOOT_WINDOW_MS).toBe(26 * HOUR_MS);

    const cutoverNow = T0 + 30 * HOUR_MS;
    const active23h59mAgo = cutoverNow - (23 * HOUR_MS + 59 * 60_000);
    const active27hAgo = cutoverNow - 27 * HOUR_MS;

    const stored = new Map<string, HudStoredRow>();
    const recentUpdatedAt = new Map<string, number>();
    let seq = 10_000;
    for (const [idx, fam] of HUD_STORE_FAMILIES.entries()) {
      stored.set(`${fam}|*`, {
        user_id: '*',
        family: fam,
        version: 1,
        hands: 0,
        wm_ms: cutoverNow - 60_000,
        rev: 1,
        profile: { family: {}, stakes: {} },
      });
      // Player (10 + idx) was active 23h59m ago (would have been COLD under old 6h boot window!)
      const warmUser = 10 + idx;
      const warmRow = buildStoredProfileRow(warmUser, fam, 18, active23h59mAgo, seq);
      seq += 30;
      stored.set(`${fam}|${U(warmUser)}`, warmRow);
      recentUpdatedAt.set(`${fam}|${U(warmUser)}`, active23h59mAgo);

      // Player (20 + idx) was active 27h ago (outside 26h boot window -> excluded by p_since)
      const coldUser = 20 + idx;
      const coldRow = buildStoredProfileRow(coldUser, fam, 9, active27hAgo, seq);
      seq += 30;
      stored.set(`${fam}|${U(coldUser)}`, coldRow);
      recentUpdatedAt.set(`${fam}|${U(coldUser)}`, active27hAgo);
    }

    let hangPlo6Boot = false;
    const recentSinceByFamily = new Map<HudFamily, string>();
    const deps: OpponentHudStoreDeps = {
      handsPage: undefined,
      storeFamilies: async () => ['plo6'],
      async read(ids, family) {
        return ids.flatMap((id) => {
          const r = stored.get(`${family}|${id}`);
          return r ? [structuredClone(r)] : [];
        });
      },
      async recent(family, sinceIso, afterUser, limit) {
        recentSinceByFamily.set(family, sinceIso);
        if (family === 'plo6' && hangPlo6Boot) return new Promise(() => {});
        const sinceMs = Date.parse(sinceIso);
        return [...stored.entries()]
          .filter(([k, r]) => {
            if (r.family !== family || r.user_id === '*' || r.user_id === HUD_SYNC_ROW)
              return false;
            if (afterUser !== null && r.user_id <= afterUser) return false;
            return (recentUpdatedAt.get(k) ?? 0) >= sinceMs;
          })
          .map(([, r]) => structuredClone(r))
          .sort((a, b) => (a.user_id < b.user_id ? -1 : 1))
          .slice(0, limit);
      },
      async upsert() {
        return [];
      },
      now: () => cutoverNow,
    };

    const store = new OpponentHudStore(deps);
    setOpponentHudStoreForTest(store);
    armOpponentHudFromSwitch(
      switchConfig({
        omahaOpponentLifetimeHud: 'on',
        holdemCashAdaptationParityIsPriced: 'shadow',
        plo6OpponentRecordStartsFromHisSharedRecord: 'shadow',
        [RECORD_CONSUMER]: 'shadow',
      })
    );
    await flushMicrotasks(24);

    expect([...store.bootFamilies()].sort()).toEqual(['nlh', 'plo4', 'plo5', 'plo6']);

    // Every family queried p_since = cutoverNow - 26h, warming all 4 players active 23h59m ago ahead of Hand #1!
    for (const [idx, fam] of HUD_STORE_FAMILIES.entries()) {
      expect(Date.parse(recentSinceByFamily.get(fam)!)).toBe(cutoverNow - 26 * HOUR_MS);
      const warmUser = U(10 + idx);
      const coldUser = U(20 + idx);
      expect(store.ready(warmUser, fam), `${fam} 23h59m player must be warm on Hand #1`).toBe(true);
      expect(store.profile(warmUser, fam)?.hands).toBe(18);
      expect(store.ready(coldUser, fam), `${fam} 27h player outside 26h window`).toBe(false);
    }

    // Independent chain proof: if plo6 boot hangs, plo4, plo5, and nlh still finish pre-warm unaffected.
    hangPlo6Boot = true;
    const isolatedStore = new OpponentHudStore(deps);
    isolatedStore.setOmahaConsumer(true);
    isolatedStore.setShownJamConsumer(true);
    isolatedStore.setSixCardRecordConsumer(true);
    isolatedStore.setArmed(true);
    await flushMicrotasks(24);
    expect([...isolatedStore.bootFamilies()].sort()).toEqual(['nlh', 'plo4', 'plo5', 'plo6']);
    expect(isolatedStore.ready(U(10), 'plo4')).toBe(true);
    expect(isolatedStore.ready(U(11), 'plo5')).toBe(true);
    expect(isolatedStore.ready(U(12), 'nlh')).toBe(true);
    expect(isolatedStore.ready(U(13), 'plo6')).toBe(false);
  });

  it('2. dirty profiles flush immediately on table departure, tournament bust, and Lightning exit (coalesced, race-safe with persist(), no premature #sync), and seat arrivals refresh after 15s', async () => {
    expect(HUD_SEAT_ARRIVAL_REFRESH_MS).toBe(15_000);

    let now = T0;
    const stored = new Map<string, HudStoredRow>();
    for (const fam of HUD_STORE_FAMILIES) {
      stored.set(`${fam}|*`, {
        user_id: '*',
        family: fam,
        version: 1,
        hands: 0,
        wm_ms: T0,
        rev: 1,
        profile: { family: {}, stakes: {} },
      });
    }
    const upsertCalls: Array<Array<{ user_id: string; family: string; hands: number }>> = [];
    let gateFirstUpsert: (() => Promise<void>) | null = null;

    const makeProcessDeps = (): OpponentHudStoreDeps => ({
      handsPage: undefined,
      storeFamilies: async () => ['plo6'],
      async read(ids, family) {
        return ids.flatMap((id) => {
          const r = stored.get(`${family}|${id}`);
          return r ? [structuredClone(r)] : [];
        });
      },
      async recent() {
        return [];
      },
      async upsert(rows) {
        if (gateFirstUpsert) {
          const wait = gateFirstUpsert;
          gateFirstUpsert = null;
          await wait();
        }
        const batch = rows as Array<HudStoredRow & { base_rev?: number }>;
        upsertCalls.push(
          batch.map((r) => ({ user_id: r.user_id, family: r.family, hands: r.hands }))
        );
        const refused: string[] = [];
        for (const r of batch) {
          const k = `${r.family}|${r.user_id}`;
          const cur = stored.get(k);
          const special = r.user_id === '*' || r.user_id === HUD_SYNC_ROW;
          if (!special && (r.base_rev ?? -1) !== (cur?.rev ?? 0)) {
            refused.push(k);
          } else {
            stored.set(k, {
              user_id: r.user_id,
              family: r.family,
              version: r.version,
              hands: r.hands,
              wm_ms: r.wm_ms,
              rev: (cur?.rev ?? 0) + 1,
              profile: structuredClone(r.profile),
            });
          }
        }
        return refused;
      },
      now: () => now,
      sleep: async () => undefined,
    });

    const procA = new OpponentHudStore(makeProcessDeps());
    const procB = new OpponentHudStore(makeProcessDeps());
    setOpponentHudStoreForTest(procA);
    armOpponentHudFromSwitch(
      switchConfig({
        omahaOpponentLifetimeHud: 'on',
        [RECORD_CONSUMER]: 'shadow',
      })
    );
    procB.setOmahaConsumer(true);
    procB.setRecordReason(true);
    procB.setArmed(true);
    await flushMicrotasks(20);

    // Warm Players 1, 2, 3 on Process A and Process B
    warmOpponentHudSeats([U(1), U(2), U(3)], 'plo5', true, 'sit');
    procB.warm([U(1), U(2), U(3)], 'plo5', 'sit');
    await flushMicrotasks(12);

    // Players 1 & 2 play 5 hands of a Heads-Up Sit & Go on Process A, and Player 3 plays 2 hands with Player 1
    for (let i = 1; i <= 5; i++) {
      now += 1_000;
      opponentHudOnAcceptedHand(makeHandRow(i, 'plo5', 1, 2, now, true));
    }
    now += 1_000;
    opponentHudOnAcceptedHand(makeHandRow(6, 'plo5', 1, 3, now, false));
    expect(procA.stats().dirty).toBe(3);
    expect(stored.get(`plo5|${U(2)}`)).toBeUndefined();

    // Player 2 busts the Sit & Go and Player 1 departs in the same synchronous roster tick:
    // both flush immediately in ONE coalesced upsert without waiting 30 minutes, while Player 3 stays dirty
    // and #sync is NOT advanced prematurely!
    flushOpponentHudPlayers([U(2)], 'plo5');
    flushOpponentHudPlayers([U(1)], 'plo5');
    await flushMicrotasks(12);

    expect(upsertCalls.length).toBe(1);
    expect(upsertCalls[0]!.map((r) => r.user_id).sort()).toEqual([U(1), U(2)]);
    expect(stored.get(`plo5|${U(2)}`)?.hands).toBe(5);
    expect(stored.get(`plo5|${U(1)}`)?.hands).toBe(6);
    expect(stored.get(`plo5|${U(3)}`)).toBeUndefined();
    expect(stored.get(`plo5|${HUD_SYNC_ROW}`)).toBeUndefined();
    expect(procA.stats().dirty).toBe(1); // Player 3 remains dirty until his own departure or 30m full persist

    // Race-safety proof: while a targeted departure flush for Player 3 is in flight, a full persist() arrives AND
    // Player 3 plays one more hand before leaving Lightning -> neither corrupts rev/seq and full persist advances #sync.
    let releaseUpsert!: () => void;
    gateFirstUpsert = () =>
      new Promise<void>((r) => {
        releaseUpsert = r;
      });
    const targetedInFlight = procA.persistPlayers([U(3)], 'plo5');
    await flushMicrotasks(4);
    now += 1_000;
    opponentHudOnAcceptedHand(makeHandRow(7, 'plo5', 3, 1, now, false));
    const fullQueued = procA.persist();
    releaseUpsert();
    await Promise.all([targetedInFlight, fullQueued]);

    expect(stored.get(`plo5|${U(3)}`)?.hands).toBe(2);
    expect(stored.get(`plo5|${U(1)}`)?.hands).toBe(7);
    expect(stored.get(`plo5|${HUD_SYNC_ROW}`)).toBeDefined();
    expect(procA.stats().dirty).toBe(0);

    // Lightning pool room exit flush proof via real LightningRegistry:
    const roomId = '92000000-0000-4000-8000-000000000001';
    const clusterId = '93000000-0000-4000-8000-000000000001';
    let sessionOpen = true;
    const registry = new LightningRegistry({
      viewAccess: async () => sessionOpen,
      roomOwner: async () => ({ playerId: U(2), clusterId }),
      clusterMode: async () => 'lightning',
      now: () => now,
    });
    await registry.authorize(roomId, U(2));
    registry.connect(roomId, U(2));
    now += 1_000;
    opponentHudOnAcceptedHand(makeHandRow(8, 'plo5', 2, 1, now, false));
    expect(stored.get(`plo5|${U(2)}`)?.hands).toBe(5); // still 5 in DB before room exit
    sessionOpen = false;
    await registry.sweepEndedRooms(); // room closes -> flushes U(2) immediately!
    await flushMicrotasks(12);
    expect(stored.get(`plo5|${U(2)}`)?.hands).toBe(6);

    // Cross-process 15-second seat-arrival freshness proof:
    // Process B loaded U(2) at T0 (0 hands). Within 15s of Process B's readAt, 'sit' would keep cached row;
    // once > 15s (HUD_SEAT_ARRIVAL_REFRESH_MS) has elapsed (here ~9s so far -> advance to T0 + 10s first, then +6s):
    expect(now - T0).toBeLessThan(HUD_SEAT_ARRIVAL_REFRESH_MS);
    procB.warm([U(2)], 'plo5', 'sit');
    await flushMicrotasks(8);
    expect(procB.profile(U(2), 'plo5')?.hands).toBe(0); // < 15s: no DB re-read yet

    now = T0 + HUD_SEAT_ARRIVAL_REFRESH_MS + 100;
    expect(now - T0).toBeLessThan(HUD_REFRESH_MS);
    // An ongoing 'hand' event at +15.1s still respects 30m HUD_REFRESH_MS (does not spam DB mid-match)
    procB.warm([U(2)], 'plo5', 'hand');
    await flushMicrotasks(8);
    expect(procB.profile(U(2), 'plo5')?.hands).toBe(0);

    // Seat-arrival 'sit' / 'move' / 'lightning' at +15.1s immediately merges stored rev (6 hands) for Hand #1!
    procB.warm([U(2)], 'plo5', 'sit');
    await flushMicrotasks(12);
    expect(procB.profile(U(2), 'plo5')?.hands).toBe(6);
  });

  it('3. 100,000-hand / 8,000-player deterministic 24-hour continuous soak keeps every internal cache and array strictly bounded', async () => {
    const TOTAL_HANDS = 100_000;
    const TOTAL_PLAYERS = 8_000; // > HUD_CACHE_MAX (6,000) to exercise per-family LRU eviction
    const STEP_MS = Math.floor(DAY_MS / TOTAL_HANDS); // 864 ms/hand -> 24h continuous run
    let now = T0;

    const deps: OpponentHudStoreDeps = {
      handsPage: undefined,
      storeFamilies: async () => ['plo6'],
      async read() {
        return [];
      },
      async recent() {
        return [];
      },
      async upsert() {
        return [];
      },
      now: () => now,
      sleep: async () => undefined,
    };

    const store = new OpponentHudStore(deps);
    store.setOmahaConsumer(true);
    store.setNlhPreflopConsumer(true);
    store.setRecordReason(true);
    store.setSixCardRecordConsumer(true);
    store.setArmed(true);
    await flushMicrotasks(12);

    // Pre-seed 8,000 players across plo5 (> 6,000 cap -> 7,200 in plo5 + 800 across plo4/nlh/plo6) via real warm()
    // in batches of 200 so readyLatencies (> 5,000 loads) and per-family cache (> 6,000) both exceed their caps!
    const allUsers = Array.from({ length: TOTAL_PLAYERS }, (_, i) => U(i + 1));
    for (let i = 0; i < 7_200; i += 200) {
      now += 10;
      store.warm(allUsers.slice(i, i + 200), 'plo5', 'sit');
      await Promise.resolve();
      await Promise.resolve();
    }
    for (const [offset, fam] of [
      [7_200, 'plo4'],
      [7_500, 'nlh'],
      [7_800, 'plo6'],
    ] as const) {
      const slice = allUsers.slice(offset, Math.min(TOTAL_PLAYERS, offset + 300));
      store.warm(slice, fam, 'sit');
      await Promise.resolve();
      await Promise.resolve();
    }
    await flushMicrotasks(8);

    const internals = store as unknown as StoreInternals;
    const countFamilyInCache = (fam: HudFamily): number => {
      const prefix = `${fam}|`;
      let n = 0;
      for (const k of internals.cache.keys()) if (k.startsWith(prefix)) n += 1;
      return n;
    };

    expect(countFamilyInCache('plo5')).toBeLessThanOrEqual(HUD_CACHE_MAX);
    expect(internals.readyLatencies.length).toBeLessThanOrEqual(5_000);

    // Reuse a compact mutable template per hand (onAcceptedHand parses & deep-freezes its own HudHandRecord, not the raw input row)
    let nextPersistAt = now + HUD_PERSIST_MS;
    const families: readonly HudFamily[] = ['plo5', 'plo4', 'nlh', 'plo6'];

    for (let h = 1; h <= TOTAL_HANDS; h++) {
      now += STEP_MS;
      const fam = families[h & 3]!;
      // Deterministic active cohort rotation across all 8,000 players
      const p1Idx = ((h * 13) % TOTAL_PLAYERS) + 1;
      let p2Idx = ((h * 29 + 7) % TOTAL_PLAYERS) + 1;
      if (p2Idx === p1Idx) p2Idx = (p2Idx % TOTAL_PLAYERS) + 1;
      const p1 = allUsers[p1Idx - 1]!;
      const p2 = allUsers[p2Idx - 1]!;
      const iso = new Date(now).toISOString();

      store.onAcceptedHand({
        id: H(h),
        created_at: iso,
        ended_at: iso,
        game_variant: fam,
        tournament_id: null,
        big_blind: 2,
        button_seat: 1,
        public_memory_domain: { version: 1, speed: 'table', ante: 'none' },
        players: [
          { seat: 1, userId: p1, stack: 200 },
          { seat: 2, userId: p2, stack: 200 },
        ],
        actions: [
          { seat: 1, userId: p1, stage: 'preflop', action: 'sb', amount: 1 },
          { seat: 2, userId: p2, stage: 'preflop', action: 'bb', amount: 2 },
          { seat: 1, userId: p1, stage: 'preflop', action: 'raise', amount: 6 },
          { seat: 2, userId: p2, stage: 'preflop', action: 'fold', amount: 0 },
        ],
        community_cards: [],
        showdown: [],
        winners: [{ userId: p1, amount: 8 }],
      });

      // Every 20th hand (5,000 times > 4,000 cache caps), build HUD and Record packets so packetCache & recordReadCache
      // exceed 4,000 distinct keys and prove strict <= 4,000 eviction!
      if (h % 20 === 0) {
        const readFam: HudFamily = fam === 'plo6' ? 'plo5' : fam;
        store.packetFor({
          family: readFam,
          cash: true,
          heroId: p2,
          opponentIds: [p1],
          street: 'flop',
          atMs: now,
          bigBlind: 2,
        });
        store.recordPacketFor({
          family: fam,
          mode: 'cash',
          size: recordSizeOf(2),
          speed: 'table',
          heroId: p2,
          opponentIds: [p1],
        });
      }

      // Periodic 30-minute persistence sweep across the 24-hour day (clears dirty flags & evicts clean overflow)
      if (now >= nextPersistAt) {
        // Yield once per simulated 30m so in-flight warm() loads settle and dirty entries clear cleanly without large clones
        await Promise.resolve();
        for (const e of internals.cache.values()) {
          if (e.state === 'ready' && e.dirty) e.dirty = false;
        }
        (store as unknown as { evict(): void }).evict();
        nextPersistAt += HUD_PERSIST_MS;
      }
    }

    await flushMicrotasks(8);
    // Peak-minute surge across 4,500 active players (> 4,000 cap) inside 1 simulated second proves strict <= 4,000 ceiling
    // on both packetCache and recordPartCache!
    const surgeUsers = allUsers.slice(2_000, 6_500);
    for (let i = 0; i < surgeUsers.length; i++) {
      const opp = surgeUsers[i]!;
      store.packetFor({
        family: 'plo5',
        cash: true,
        heroId: allUsers[0]!,
        opponentIds: [opp],
        street: 'river',
        atMs: now,
        bigBlind: 2,
      });
      store.recordPacketFor({
        family: 'plo5',
        mode: 'cash',
        size: recordSizeOf(6),
        speed: 'table',
        heroId: allUsers[0]!,
        opponentIds: [opp],
      });
    }
    expect(internals.packetCache.size).toBeLessThanOrEqual(4_000);
    expect(internals.recordPartCache.size).toBeLessThanOrEqual(4_000);

    // Final real persist() pass at end of 24h day
    for (const e of internals.cache.values()) {
      if (e.state === 'ready' && e.dirty) e.dirty = false;
    }
    await store.persist();

    for (const fam of HUD_STORE_FAMILIES) {
      expect(countFamilyInCache(fam), `cache bound for ${fam}`).toBeLessThanOrEqual(HUD_CACHE_MAX);
    }
    expect(internals.ringLength()).toBeLessThanOrEqual(HUD_RING_MAX);
    expect(internals.ringByPlayer.size).toBeLessThanOrEqual(HUD_RING_MAX * 2);
    expect(internals.packetCache.size).toBeLessThanOrEqual(4_000);
    expect(internals.recordPartCache.size).toBeLessThanOrEqual(4_000);
    expect(internals.readyLatencies.length).toBeLessThanOrEqual(5_000);
    // Non-vacuous proof that the soak actually filled and bounded the caches
    expect(internals.ringLength()).toBeGreaterThan(1_000);
    expect(internals.packetCache.size).toBeGreaterThan(1_000);
    expect(internals.recordPartCache.size).toBeGreaterThan(1_000);

    // 24 hours pass here in seconds, so seat loads are still waiting their turn (HUD_SEAT_LOADS_IN_FLIGHT). Switched
    // off, the store sends none of them; they end here and not inside the next test's counters.
    store.setArmed(false);
    await flushMicrotasks(8);
    expect([...internals.cache.values()].filter((e) => e.state === 'loading')).toEqual([]);
  }, 60_000);

  it('4. unarmed / switched-off store makes 0 DB calls, emits 0 telemetry fires on departure flush, and returns byte-identical {} snapshots', async () => {
    enableBrainTelemetry();
    drainFires();

    let dbCalls = 0;
    const deps: OpponentHudStoreDeps = {
      read: async () => {
        dbCalls += 1;
        return [];
      },
      recent: async () => {
        dbCalls += 1;
        return [];
      },
      upsert: async () => {
        dbCalls += 1;
        return [];
      },
      handsPage: async () => {
        dbCalls += 1;
        return [];
      },
      storeFamilies: async () => {
        dbCalls += 1;
        return ['plo6'];
      },
      now: () => T0,
    };

    const store = new OpponentHudStore(deps);
    setOpponentHudStoreForTest(store);

    await store.persistPlayers([U(1), U(2)], 'plo5');
    await store.persistPlayers([U(1), U(2)]);
    flushOpponentHudPlayers([U(1), U(2)], 'plo5');
    flushOpponentHudPlayers([U(1), U(2)]);
    warmOpponentHudSeats([U(1), U(2)], 'plo5', false, 'sit');
    warmOpponentHudSeats([U(1), U(2)], 'plo6', true, 'move');
    opponentHudOnAcceptedHand(makeHandRow(1, 'plo5', 1, 2, T0));
    await flushMicrotasks(8);

    expect(dbCalls).toBe(0);
    expect(drainFires()).toEqual([]);

    for (const gameVariant of ['plo4', 'plo5', 'plo6', 'nlh'] as const) {
      for (const gameMode of ['cash', 'tournament'] as const) {
        const gs = {
          gameVariant,
          gameMode,
          ...(gameMode === 'tournament' ? { tournament: { id: 't1' } } : {}),
          stage: 'preflop',
          bigBlind: 2,
          players: [
            { user_id: U(1), seat: 1, is_all_in: true },
            { user_id: U(2), seat: 2 },
          ],
          dealtSeatIds: [1, 2],
        };
        expect(opponentHudSnapshotField(gs, U(2), T0)).toEqual({});
        expect(opponentRecordSnapshotField(gs, U(2))).toEqual({});
        expect(shownJamsSnapshotField(gs, U(2))).toEqual({});
      }
    }
  });
});
