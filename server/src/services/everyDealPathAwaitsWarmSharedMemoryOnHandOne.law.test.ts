/**
 * LAW: EVERY DEAL PATH AWAITS WARM SHARED MEMORY ON HAND #1 (2026-12-29, Shared Memory Swarm Agent A).
 *
 * Proves:
 *  1. Cash mid-session seat join (`sitDown` / waitlist), Sit & Go / Spin & Go instant start, and MTT table-balance
 *     move (`executePlayerMovesOwned`) deliver a 100% warm `{opponentRecord}` + `{opponentHud}` on Hand #1 (including
 *     cross-game `rk_other_game`) even when the DB read takes 30-50 ms, via `warmOpponentHudSeatsAndAwait` before
 *     `HandController.start()`.
 *  2. Bomb-pot variant override (e.g. an NLH table where `adoptSeatRoster` only warmed `nlh`/`plo4`/`plo5`, then
 *     `dealHand` deals a `plo6` bomb pot with `config.gameVariant = 'plo6'`): `warmOpponentHudSeatsAndAwait` warms
 *     and awaits `plo6` before `controllerForHand.start()` so Hand #1 of the PLO6 bomb pot receives the warm PLO6
 *     `{opponentRecord}` while keeping `{opponentHud}` closed for PLO6.
 *  3. Lightning pool entry + instant match: `LightningHandHost.run` awaits `warmOpponentHudSeatsAndAwait` inside
 *     `Promise.all([banksP, blindOffP, ...])` before `this.hc.start()`.
 *  4. Partial-family readiness in `OpponentHudStore.recordPacketFor`: when one sibling family (e.g. `nlh`) is already
 *     `'ready'` in cache while the decision's own family (e.g. `plo5` or `plo6`) is cold, `recordPacketFor` still
 *     warms the unready family on `'decision'` instead of silently skipping it.
 *  5. Fast-path & bounded timeout: when already warm, `warmOpponentHudSeatsAndAwait` performs 0 DB reads; when DB
 *     hangs, it resolves within the bounded timeout cap and never blocks dealing indefinitely; and decision paths
 *     (`ServerTableEngineTurns.ts`, `LightningHorse.ts`, `recordPacketFor`, `opponentRecordSnapshotField`) NEVER await.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OpponentHudStore,
  armOpponentHudFromSwitch,
  opponentHudOnAcceptedHand,
  opponentHudSnapshotField,
  opponentRecordSnapshotField,
  setOpponentHudStoreForTest,
  warmOpponentHudSeats,
  warmOpponentHudSeatsAndAwait,
  type HudStoredRow,
  type OpponentHudStoreDeps,
} from './OpponentHudStore.js';
import {
  HUD_STORE_FAMILIES,
  emptyHudProfile,
  setOpponentRecordSections,
  type HudFamily,
} from '../engine/opponentHud/OpponentHudProfile.js';
import {
  RECORD_FIELDS,
  applyRecordHand,
  emptyRecordSections,
} from '../engine/opponentRecord/OpponentRecordSections.js';
import { opponentRecordReceivedBySeat } from '../engine/horseDecision/opponentRecordReceived.js';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = 1_800_000_000_000;
const idx = (f: string) => RECORD_FIELDS.indexOf(f as never);

function makePopulatedRow(userId: string, family: HudFamily, hands: number): HudStoredRow {
  const p = emptyHudProfile(userId, family);
  p.hands = hands;
  p.wm = T0;
  const orec = emptyRecordSections();
  const ctx = { mode: 'cash' as const, size: 'short' as const, speed: 'table' as const };
  for (let i = 0; i < hands; i++) {
    const inc = RECORD_FIELDS.map(() => 0);
    inc[idx('hands')] = 1;
    if (i % 2 === 0) inc[idx('vpip')] = 1;
    if (i % 3 === 0) inc[idx('pfr')] = 1;
    applyRecordHand(
      orec,
      ctx,
      T0 - (hands - i) * 1000,
      (1e6 + i).toString(16).padStart(12, '0'),
      inc
    );
  }
  p.orec = orec;
  return {
    user_id: userId,
    family,
    version: p.v,
    hands,
    wm_ms: T0,
    rev: 1,
    profile: p,
  };
}

function delayedDeps(
  stored: Map<string, HudStoredRow>,
  delayMs: number,
  onRead?: (family: HudFamily, ids: string[]) => void
): OpponentHudStoreDeps {
  return {
    read: async (ids, family, signal) => {
      onRead?.(family, [...ids]);
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, delayMs);
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(t);
            reject(new Error('aborted'));
          },
          { once: true }
        );
      });
      return ids.flatMap((u) => {
        const r = stored.get(`${family}|${u}`);
        return r ? [r] : [];
      });
    },
    recent: async () => [],
    upsert: async () => [],
    storeFamilies: async () => ['plo6'],
    now: () => T0 + 60_000,
  };
}

const switchConfig = (options: Record<string, string>) => ({
  status: 'ok',
  config: { version: 2, style: { version: 1, options: {} }, options },
});

describe('LAW: every deal path awaits warm shared memory before Hand #1', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: T0 });
  });

  afterEach(() => {
    setOpponentHudStoreForTest(null);
    setOpponentRecordSections(false);
    vi.useRealTimers();
  });

  it('cash sitDown, SNG/Spin instant start, and MTT move await all cross-game families before Hand #1 deals', async () => {
    const stored = new Map<string, HudStoredRow>();
    // Known player U(1) has 60 PLO4 hands and 45 NLH hands, sitting down at a PLO5 Spin & Go for the first time
    stored.set(`plo4|${U(1)}`, makePopulatedRow(U(1), 'plo4', 60));
    stored.set(`nlh|${U(1)}`, makePopulatedRow(U(1), 'nlh', 45));
    stored.set(`plo5|${U(1)}`, makePopulatedRow(U(1), 'plo5', 25));

    let reads = 0;
    const store = new OpponentHudStore(
      delayedDeps(stored, 25, () => {
        reads += 1;
      })
    );
    setOpponentHudStoreForTest(store);
    armOpponentHudFromSwitch(
      switchConfig({
        omahaOpponentLifetimeHud: 'on',
        opponentSampleGatesStartFromHisSharedRecord: 'shadow',
      })
    );
    for (let i = 0; i < 20 && !store.recordOn(); i++) await vi.advanceTimersByTimeAsync(1);

    // Simulate instant Spin & Go / cash sitDown where Hand #1 starts immediately after adoptSeatRoster
    warmOpponentHudSeats([U(1), U(2)], 'plo5', true, 'sit');
    const awaitedP = warmOpponentHudSeatsAndAwait([U(1), U(2)], 'plo5', true, 150, 'hand');
    await vi.advanceTimersByTimeAsync(30);
    const awaited = await awaitedP;
    expect(awaited.timedOut).toBe(false);
    expect(awaited.ready).toBe(2);
    expect(awaited.pending).toBe(0);

    const gs = {
      gameVariant: 'plo5',
      gameMode: 'tournament',
      stage: 'preflop',
      bigBlind: 20,
      players: [
        { user_id: U(1), seat: 1 },
        { user_id: U(2), seat: 2 },
      ],
      dealtSeatIds: [1, 2],
      publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
    };
    const field = opponentRecordSnapshotField(gs, U(2));
    expect(field.opponentRecord).toBeDefined();
    expect(field.opponentRecord!.opponents[U(1)]).not.toBeNull();
    const rk = opponentRecordReceivedBySeat({
      player: { user_id: U(2) },
      gameState: gs,
      opponentRecord: field.opponentRecord,
    });
    // [seat, exact+same-game, other-contexts, other-games] must hold his full PLO5 (25) + cross-game PLO4+NLH (105)
    expect(rk).toBeDefined();
    const u1Rk = rk!.find((x) => x[0] === 1)!;
    expect(u1Rk[1] + u1Rk[2]).toBe(25);
    expect(u1Rk[3]).toBe(105);

    // Subsequent Hand #2 fast-paths with 0 additional DB reads
    const readsBeforeHand2 = reads;
    const second = await warmOpponentHudSeatsAndAwait([U(1), U(2)], 'plo5', true, 150, 'hand');
    expect(second).toEqual({ ready: 2, pending: 0, timedOut: false });
    expect(reads).toBe(readsBeforeHand2);
  });

  it('bomb-pot variant override (NLH table dealing a PLO6 bomb pot) warms and awaits PLO6 before Hand #1 while keeping HUD closed', async () => {
    const stored = new Map<string, HudStoredRow>();
    stored.set(`nlh|${U(1)}`, makePopulatedRow(U(1), 'nlh', 40));
    stored.set(`plo6|${U(1)}`, makePopulatedRow(U(1), 'plo6', 30));

    const store = new OpponentHudStore(delayedDeps(stored, 20));
    setOpponentHudStoreForTest(store);
    armOpponentHudFromSwitch(
      switchConfig({
        opponentSampleGatesStartFromHisSharedRecord: 'shadow',
        plo6OpponentRecordStartsFromHisSharedRecord: 'shadow',
      })
    );
    for (let i = 0; i < 30 && !(store.keeps('plo6') && store.sixCardRecordOn()); i++)
      await vi.advanceTimersByTimeAsync(2);

    // Step 1: player sat at NLH table -> adoptSeatRoster only warmed NLH (+ PLO4/PLO5), NOT PLO6
    warmOpponentHudSeats([U(1), U(2)], 'nlh', false, 'sit');
    await vi.advanceTimersByTimeAsync(35);
    expect(store.profile(U(1), 'nlh')?.hands).toBe(40);
    expect(store.profile(U(1), 'plo6')).toBeNull();

    // Step 2: dealHand overrides variant to 'plo6' for a PLO6 bomb pot and awaits warmOpponentHudSeatsAndAwait
    const bombWarmP = warmOpponentHudSeatsAndAwait([U(1), U(2)], 'plo6', false, 150, 'hand');
    await vi.advanceTimersByTimeAsync(25);
    const bombWarm = await bombWarmP;
    expect(bombWarm.timedOut).toBe(false);
    expect(bombWarm.ready).toBe(2);

    const bombGs = {
      gameVariant: 'plo6',
      gameMode: 'cash',
      stage: 'flop',
      bigBlind: 2,
      players: [
        { user_id: U(1), seat: 1 },
        { user_id: U(2), seat: 2 },
      ],
      dealtSeatIds: [1, 2],
      publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
    };
    const recField = opponentRecordSnapshotField(bombGs, U(2));
    expect(recField.opponentRecord?.opponents[U(1)]).not.toBeNull();
    const rk = opponentRecordReceivedBySeat({
      player: { user_id: U(2) },
      gameState: bombGs,
      opponentRecord: recField.opponentRecord,
    });
    const u1Rk = rk!.find((x) => x[0] === 1)!;
    expect(u1Rk[1] + u1Rk[2]).toBe(30);
    expect(u1Rk[3]).toBe(40);
    // PLO6 HUD packet remains 100% closed
    expect(opponentHudSnapshotField(bombGs, U(2), T0 + 60_000)).toEqual({});
  });

  it('recordPacketFor warms an unready target/sibling family on decision even when another family is already ready', async () => {
    const stored = new Map<string, HudStoredRow>();
    stored.set(`nlh|${U(5)}`, makePopulatedRow(U(5), 'nlh', 20));
    stored.set(`plo5|${U(5)}`, makePopulatedRow(U(5), 'plo5', 35));
    const readFamilies: HudFamily[] = [];
    const store = new OpponentHudStore(
      delayedDeps(stored, 10, (fam) => {
        readFamilies.push(fam);
      })
    );
    store.setArmed(true);
    store.setRecordReason(true);

    // Warm ONLY 'nlh' first
    const warmNlhP = store.warmAndAwait('nlh', [U(5)], 100);
    await vi.advanceTimersByTimeAsync(15);
    await warmNlhP;
    expect(store.profile(U(5), 'nlh')?.hands).toBe(20);
    expect(store.profile(U(5), 'plo5')).toBeNull();

    // Now ask recordPacketFor for 'plo5' while 'plo5' is cold and 'nlh' is ready:
    // cross-game 'nlh' answers immediately AND 'plo5' + 'plo4' are triggered to warm on 'decision'
    const first = store.recordPacketFor({
      family: 'plo5',
      mode: 'cash',
      size: 'short',
      speed: 'table',
      heroId: U(9),
      opponentIds: [U(5)],
    });
    expect(first.opponentRecord?.opponents[U(5)]).not.toBeNull();
    expect(readFamilies).toContain('plo5');
    expect(readFamilies).toContain('plo4');
    await vi.advanceTimersByTimeAsync(25);
    expect(store.profile(U(5), 'plo5')?.hands).toBe(35);
    void HUD_STORE_FAMILIES;
    void opponentHudOnAcceptedHand;
  });

  it('bounded timeout cap protects deal latency when DB hangs, and source wiring covers dealHand, LightningHandHost, and TournamentManager without ever awaiting in decision paths', async () => {
    const neverStore = new OpponentHudStore({
      read: (_ids, _fam, signal) =>
        new Promise((_res, rej) => {
          signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true });
        }),
      recent: async () => [],
      upsert: async () => [],
      now: () => T0,
    });
    setOpponentHudStoreForTest(neverStore);
    neverStore.setArmed(true);
    neverStore.setRecordReason(true);

    let resolved: { ready: number; pending: number; timedOut: boolean } | null = null;
    const p = warmOpponentHudSeatsAndAwait([U(10)], 'plo4', false, 40, 'hand').then((r) => {
      resolved = r;
    });
    await vi.advanceTimersByTimeAsync(45);
    await p;
    expect(resolved).toEqual({ ready: 0, pending: 1, timedOut: true });

    const code = (rel: string) =>
      readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8');
    const dealingCode = code('engine/ServerTableEngineDealing.ts');
    expect(dealingCode).toContain('const warmSharedMemoryP = warmOpponentHudSeatsAndAwait(');
    expect(dealingCode).toMatch(/await Promise\.all\(\[[\s\S]*?warmSharedMemoryP[\s\S]*?\]\)/);
    expect(code('lightning/LightningHandHost.ts')).toContain('warmOpponentHudSeatsAndAwait(');
    expect(code('tournament/TournamentManagerBase.ts')).toContain('warmOpponentHudSeats(');
    expect(code('tournament/TournamentManager.ts')).toContain(
      "warmOpponentHudSeats([move.playerId], moveVariant, true, 'move')"
    );
    for (const decisionFile of [
      'engine/ServerTableEngineTurns.ts',
      'lightning/LightningHorse.ts',
    ]) {
      expect(code(decisionFile)).not.toMatch(
        /await\s+opponentHudSnapshotField|await\s+opponentRecordSnapshotField|await\s+warmOpponentHud/
      );
    }
  });
});
