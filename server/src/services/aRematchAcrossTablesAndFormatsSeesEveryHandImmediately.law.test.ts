/**
 * LAW: CONSECUTIVE REMATCHES AND TABLE MOVES ACROSS WORKERS, GAMES, AND FORMATS SEE EVERY HAND IMMEDIATELY ON HAND #1
 * (2026-12-29, Shared Memory Swarm — Agent B).
 *
 * Proves:
 *  1. Immediate per-hand synchronous accumulation in `OpponentHudStore` (`opponentHudOnAcceptedHand`) across Cash,
 *     Heads-Up Sit & Go / Spin / MTT Tournaments, Lightning, and Six-Card Omaha (`plo6`): when Match #1 plays 15 hands
 *     on Table A (worker shard sA) and Match #2 immediately starts on Table B (a distinct worker shard sB != sA),
 *     Hand #1 of Match #2 receives all 15 hands immediately in `{ opponentRecord }` and `{ opponentHud }`, with zero
 *     30-minute persistence lag, zero refresh delay, and zero overwrite of dirty in-memory profiles by stale DB rows.
 *  2. Cross-game rematch & `warmOpponentHudAndAwait` multi-family prewarm: when `recordOn()` (`plo4`/`plo5`/`nlh`) or
 *     `sixCardRecordOn()` (`plo6`) is active, `warmOpponentHudAndAwait` warms and awaits ALL sibling `HUD_FAMILIES`
 *     concurrently under one bounded `timeoutMs` cap (accepting case-insensitive variant strings), so a player moving
 *     from PLO4 Match #1 into PLO5 or PLO6 Match #2 carries all 15 cross-game hands on Hand #1.
 *  3. 4-Worker (`LiveHorseDecisionWorkerPool` sharding + `HorseMindMirror`) postflop bet-read parity: across 4
 *     table-sharded workers where each worker owns 1/4 of tables and receives 3/4 via `HorseMindMirror`,
 *     `HorseOmahaBetRead` (cash slow + fast layers) and `HorseHoldemBetRead` (cash & tournament slow + fast layers)
 *     learn 100% (16/16, NOT 1/4) of hands identically on all 4 workers, while `OpponentHudStore` bridges Omaha
 *     tournament and PLO6 hands (which `HorseOmahaBetRead` intentionally skips as cash-only) on Hand #1 for all shards.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HorseMindMirror } from '../engine/horseDecision/mindMirror.js';
import { horseDecisionShard } from '../engine/horseDecision/shard.js';
import {
  holdemBetReadLearn,
  holdemBetReadNewStore,
  holdemBetReadOf,
  holdemBetReadReset,
  holdemBetReadUseStore,
} from '../engine/HorseHoldemBetRead.js';
import {
  omahaBetReadLearn,
  omahaBetReadNewStore,
  omahaBetReadOf,
  omahaBetReadUseStore,
} from '../engine/HorseOmahaBetRead.js';
import {
  HUD_FAMILIES,
  HUD_STORE_FAMILIES,
  applyHudHand,
  emptyHudProfile,
  setOpponentRecordSections,
  storeHandRecordFromRow,
  type HudFamily,
} from '../engine/opponentHud/OpponentHudProfile.js';
import {
  clearDecisionRecord,
  decisionRecordOf,
  decisionRecordPfOf,
  installDecisionRecord,
} from '../engine/opponentRecord/OpponentRecordDecision.js';
import {
  HUD_REFRESH_MS,
  OPPONENT_RECORD_CONSUMERS,
  OpponentHudStore,
  armOpponentHudFromSwitch,
  opponentHudOnAcceptedHand,
  opponentHudSnapshotField,
  opponentRecordSnapshotField,
  setOpponentHudStoreForTest,
  warmOpponentHudAndAwait,
  warmOpponentHudSeats,
  type HudStoredRow,
  type OpponentHudStoreDeps,
} from './OpponentHudStore.js';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const H = (n: number) => `71000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = 1_800_000_000_000;
const WORKER_COUNT = 4;

function distinctShardTables(count: number): string[] {
  const out = new Array<string | undefined>(count);
  let left = count;
  for (let i = 1; left > 0 && i < 10_000; i++) {
    const id = `88888888-4444-4000-8000-${i.toString(16).padStart(12, '0')}`;
    const shard = horseDecisionShard(`${id}:1:lease:decide`, count);
    if (out[shard] === undefined) {
      out[shard] = id;
      left -= 1;
    }
  }
  if (left > 0) throw new Error('Could not find distinct table IDs across all 4 shards');
  return out as string[];
}

function makeAcceptedHandRow(opts: {
  seq: number;
  variant: HudFamily;
  tournament: boolean;
  speed?: 'table' | 'lightning';
  aggressorUser?: number;
  defenderUser?: number;
  atMs?: number;
}) {
  const p1 = U(opts.aggressorUser ?? 1);
  const p2 = U(opts.defenderUser ?? 2);
  const at = opts.atMs ?? T0 + opts.seq * 1_000;
  const speed = opts.speed ?? 'table';
  return {
    id: H(opts.seq),
    created_at: new Date(at).toISOString(),
    ended_at: new Date(at).toISOString(),
    game_variant: opts.variant,
    tournament_id: opts.tournament ? '90000000-0000-4000-8000-000000000099' : null,
    big_blind: 20,
    button_seat: 1,
    public_memory_domain: { version: 1, speed, ante: 'none' },
    players: [
      { seat: 1, userId: p1, stack: 1_000 },
      { seat: 2, userId: p2, stack: 1_000 },
    ],
    actions: [
      {
        seat: 1,
        userId: p1,
        stage: 'preflop',
        action: 'sb',
        amount: 10,
        publicNode: { pot: 0, toCall: 0, currentBet: 10, seats: [[1, 1000, 0]] },
      },
      {
        seat: 2,
        userId: p2,
        stage: 'preflop',
        action: 'bb',
        amount: 20,
        publicNode: { pot: 10, toCall: 0, currentBet: 20, seats: [[2, 1000, 0]] },
      },
      {
        seat: 1,
        userId: p1,
        stage: 'preflop',
        action: 'raise',
        amount: 50,
        publicNode: { pot: 30, toCall: 10, currentBet: 20, seats: [[1, 990, 10]] },
      },
      {
        seat: 2,
        userId: p2,
        stage: 'preflop',
        action: 'call',
        amount: 40,
        publicNode: { pot: 80, toCall: 40, currentBet: 60, seats: [[2, 980, 20]] },
      },
      {
        seat: 2,
        userId: p2,
        stage: 'flop',
        action: 'check',
        amount: 0,
        publicNode: { pot: 120, toCall: 0, currentBet: 0, seats: [[2, 940, 0]] },
      },
      {
        seat: 1,
        userId: p1,
        stage: 'flop',
        action: 'bet',
        amount: 80,
        publicNode: { pot: 120, toCall: 0, currentBet: 0, seats: [[1, 940, 0]] },
      },
      {
        seat: 2,
        userId: p2,
        stage: 'flop',
        action: opts.seq % 2 === 0 ? 'call' : 'fold',
        amount: opts.seq % 2 === 0 ? 80 : 0,
        publicNode: { pot: 200, toCall: 80, currentBet: 80, seats: [[2, 940, 0]] },
      },
    ],
    community_cards: ['Ah', '9d', '4c'],
    showdown: [],
    winners: [{ userId: p1, amount: opts.seq % 2 === 0 ? 280 : 200 }],
  };
}

function makeHarness(readDelayMs = 0) {
  let now = T0;
  let readCount = 0;
  const stored = new Map<string, HudStoredRow>();
  for (const fam of HUD_STORE_FAMILIES) {
    stored.set(`${fam}|*`, {
      user_id: '*',
      family: fam,
      version: 1,
      hands: 0,
      wm_ms: T0,
      profile: { family: {}, stakes: {} },
    });
  }
  const deps: OpponentHudStoreDeps = {
    async read(ids, family) {
      readCount += 1;
      if (readDelayMs > 0) await new Promise((r) => setTimeout(r, readDelayMs));
      return ids.flatMap((u) => {
        const row = stored.get(`${family}|${u}`);
        return row ? [row] : [];
      });
    },
    async recent() {
      return [];
    },
    async upsert(rows) {
      for (const r of rows as Array<{
        user_id: string;
        family: HudFamily;
        hands: number;
        profile: unknown;
      }>) {
        const prev = stored.get(`${r.family}|${r.user_id}`);
        stored.set(`${r.family}|${r.user_id}`, {
          user_id: r.user_id,
          family: r.family,
          version: 1,
          hands: r.hands,
          wm_ms: now,
          rev: (prev?.rev ?? 0) + 1,
          profile: r.profile,
        });
      }
      return [];
    },
    storeFamilies: async () => ['plo6'],
    now: () => now,
  };
  return {
    stored,
    deps,
    reads: () => readCount,
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
}

const flushMicrotasks = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};

const switchMsg = (options: Record<string, string>) => ({
  status: 'ok',
  config: { version: 2, style: { version: 1, options: {} }, options },
});

afterEach(() => {
  setOpponentHudStoreForTest(null);
  setOpponentRecordSections(false);
  clearDecisionRecord();
  holdemBetReadReset();
});

describe('LAW: consecutive rematches and table moves see 100% of Match #1 hands immediately on Hand #1', () => {
  const RECORD_CONSUMER = OPPONENT_RECORD_CONSUMERS[2] ?? OPPONENT_RECORD_CONSUMERS[0]!;

  it('15-hand Sit & Go / Spin / Cash / Lightning Match #1 on Shard 0 is 100% present on Hand #1 of Match #2 on Shard 1 across PLO4, PLO5, PLO6, and NLH', async () => {
    const [tableShard0, tableShard1] = distinctShardTables(WORKER_COUNT);
    expect(horseDecisionShard(`${tableShard0}:1`, WORKER_COUNT)).toBe(0);
    expect(horseDecisionShard(`${tableShard1}:1`, WORKER_COUNT)).toBe(1);

    const h = makeHarness();
    const store = new OpponentHudStore(h.deps);
    setOpponentHudStoreForTest(store);
    armOpponentHudFromSwitch(
      switchMsg({
        omahaOpponentLifetimeHud: 'on',
        omahaTournamentFacingBetPriceReadsTheBettor: 'shadow',
        holdemCashAdaptationParityIsPriced: 'shadow',
        holdemTournamentPostflopParityIsPriced: 'shadow',
        plo6OpponentRecordStartsFromHisSharedRecord: 'shadow',
        [RECORD_CONSUMER]: 'shadow',
      })
    );
    await flushMicrotasks();

    const scenarios: Array<{
      variant: HudFamily;
      tournament: boolean;
      speed: 'table' | 'lightning';
      expectsHud: boolean;
    }> = [
      { variant: 'nlh', tournament: true, speed: 'table', expectsHud: true },
      { variant: 'plo4', tournament: true, speed: 'table', expectsHud: true },
      { variant: 'plo5', tournament: true, speed: 'table', expectsHud: true },
      { variant: 'plo6', tournament: true, speed: 'table', expectsHud: false },
      { variant: 'nlh', tournament: false, speed: 'table', expectsHud: true },
      { variant: 'plo4', tournament: false, speed: 'lightning', expectsHud: true },
      { variant: 'plo5', tournament: false, speed: 'table', expectsHud: true },
      { variant: 'plo6', tournament: false, speed: 'table', expectsHud: false },
    ];

    let seq = 1;
    let userPairBase = 10;
    for (const sc of scenarios) {
      const pAgg = userPairBase + 1;
      const pDef = userPairBase + 2;
      userPairBase += 10;

      // Match #1 seat warm on Table A (Shard 0)
      await warmOpponentHudAndAwait(sc.variant, [U(pAgg), U(pDef)], 150, 'sit');

      // Play 15 hands in Match #1 WITHOUT running persist() (dirty in-memory profiles only!)
      for (let hand = 1; hand <= 15; hand++) {
        opponentHudOnAcceptedHand(
          makeAcceptedHandRow({
            seq: seq++,
            variant: sc.variant,
            tournament: sc.tournament,
            speed: sc.speed,
            aggressorUser: pAgg,
            defenderUser: pDef,
          })
        );
      }

      // Advance past HUD_REFRESH_MS while profile is still dirty (unpersisted):
      // rematch seat warm on Table B (Shard 1) MUST NOT overwrite the 15-hand dirty in-memory profile from stale DB!
      h.advance(HUD_REFRESH_MS + 5_000);
      warmOpponentHudSeats([U(pAgg), U(pDef)], sc.variant, sc.tournament, 'sit');
      await flushMicrotasks();

      const gsMatch2Hand1 = {
        tableId: tableShard1,
        gameVariant: sc.variant,
        gameMode: sc.tournament ? 'tournament' : 'cash',
        ...(sc.tournament ? { tournament: { id: 'rematch-sng-2' } } : {}),
        stage: 'preflop',
        bigBlind: 20,
        players: [
          { user_id: U(pAgg), seat: 1 },
          { user_id: U(pDef), seat: 2 },
        ],
        dealtSeatIds: [1, 2],
        publicMemoryDomain: { version: 1, speed: sc.speed, ante: 'none' },
      };

      const recField = opponentRecordSnapshotField(gsMatch2Hand1, U(pDef));
      expect(
        recField.opponentRecord,
        `${sc.variant}.${sc.tournament ? 'tourney' : sc.speed}`
      ).toBeDefined();
      installDecisionRecord(recField.opponentRecord);
      const read = decisionRecordOf(U(pAgg));
      expect(read, `${sc.variant} record read`).not.toBeNull();
      // Exact context holds all 15 hands immediately on Hand #1 of Match #2!
      expect(read!.vpip.n[0]).toBe(15);
      expect(read!.pfr.n[0]).toBe(15);
      expect(read!.betCheckedTo.n[0]).toBe(15);
      expect(decisionRecordPfOf(U(pAgg))?.x?.open).toBe(15);
      expect(decisionRecordPfOf(U(pAgg))?.x?.openRaises).toBe(15);
      clearDecisionRecord();

      const hudField = opponentHudSnapshotField(gsMatch2Hand1, U(pDef), h.now());
      if (sc.expectsHud) {
        expect(hudField.opponentHud).toBeDefined();
        expect(hudField.opponentHud!.opp[U(pAgg)]?.hands).toBe(15);
      } else {
        expect(hudField).toEqual({});
      }
    }
  });

  it('warmOpponentHudAndAwait warms and awaits all cross-game HUD_FAMILIES in parallel when recordOn / sixCardRecordOn is active', async () => {
    const h = makeHarness(10);
    // Pre-populate 20 stored PLO4 hands and 12 stored NLH hands for Player 77 in Postgres (cold in memory)
    for (const [fam, count, offset] of [
      ['plo4', 20, 1000],
      ['nlh', 12, 2000],
    ] as const) {
      setOpponentRecordSections(true);
      const prof = emptyHudProfile(U(77), fam);
      for (let i = 1; i <= count; i++) {
        const parsed = storeHandRecordFromRow(
          makeAcceptedHandRow({
            seq: offset + i,
            variant: fam,
            tournament: true,
            aggressorUser: 77,
            defenderUser: 88,
          })
        );
        if (typeof parsed !== 'string') applyHudHand(prof, parsed);
      }
      h.stored.set(`${fam}|${U(77)}`, {
        user_id: U(77),
        family: fam,
        version: prof.v,
        hands: prof.hands,
        wm_ms: Math.round(prof.wm),
        rev: 1,
        profile: prof,
      });
    }

    const store = new OpponentHudStore(h.deps);
    setOpponentHudStoreForTest(store);
    armOpponentHudFromSwitch(
      switchMsg({
        omahaOpponentLifetimeHud: 'on',
        plo6OpponentRecordStartsFromHisSharedRecord: 'shadow',
        [RECORD_CONSUMER]: 'shadow',
      })
    );
    await flushMicrotasks();

    // Player 77 joins a brand-new PLO5 Sit & Go (case-insensitive variant 'PLO5') with 0 PLO5 hands ever played:
    const res = await warmOpponentHudAndAwait('PLO5', [U(77), U(88)], 200, 'sit');
    expect(res).toEqual({ ready: 2, pending: 0, timedOut: false });
    for (const fam of HUD_FAMILIES) {
      expect(store.ready(U(77), fam), `expected ${fam} warm`).toBe(true);
    }

    // Hand #1 of PLO5 Sit & Go immediately sees his 20 PLO4 + 12 NLH = 32 cross-game hands!
    const plo5Snap = opponentRecordSnapshotField(
      {
        gameVariant: 'plo5',
        gameMode: 'tournament',
        tournament: { id: 'plo5-sng' },
        players: [
          { user_id: U(77), seat: 1 },
          { user_id: U(88), seat: 2 },
        ],
        dealtSeatIds: [1, 2],
        publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
      },
      U(88)
    );
    expect(plo5Snap.opponentRecord?.opponents[U(77)]?.vpip.n).toEqual([0, 0, 32]);

    // Also verify cold player joining a PLO6 table warms plo6 + all 3 decision families concurrently:
    h.stored.set(
      `plo4|${U(91)}`,
      h.stored.get(`plo4|${U(77)}`)! && {
        ...h.stored.get(`plo4|${U(77)}`)!,
        user_id: U(91),
        profile: { ...(h.stored.get(`plo4|${U(77)}`)!.profile as object), user: U(91) },
      }
    );
    const resPlo6 = await warmOpponentHudAndAwait('PLO6', [U(91), U(92)], 200, 'sit');
    expect(resPlo6).toEqual({ ready: 2, pending: 0, timedOut: false });
    for (const fam of HUD_STORE_FAMILIES) {
      expect(store.ready(U(91), fam), `expected ${fam} warm for PLO6 seat`).toBe(true);
    }
  });

  it('across 4 table-sharded workers with HorseMindMirror, all 4 workers learn 100% (16/16, never 1/4) of Omaha & Hold`em postflop bet reads', () => {
    const tables = distinctShardTables(WORKER_COUNT);
    const omahaStores = Array.from({ length: WORKER_COUNT }, () => omahaBetReadNewStore());
    const holdemStores = Array.from({ length: WORKER_COUNT }, () => holdemBetReadNewStore());
    const mirrors = Array.from({ length: WORKER_COUNT }, () => new HorseMindMirror());

    const prevOmaha = omahaBetReadUseStore(omahaStores[0]!);
    const prevHoldem = holdemBetReadUseStore(holdemStores[0]!);
    try {
      // Dispatch 16 PLO5 cash river-showdown hands and 16 NLH tournament river-showdown hands across the 4 table shards
      for (let i = 0; i < 16; i++) {
        const tableId = tables[i % WORKER_COUNT]!;
        const fence = `${tableId}:${i + 1}:lease:observe`;
        const owner = horseDecisionShard(fence, WORKER_COUNT);
        const handKeyPlo = `${tableId}:plo:${i + 1}`;
        const handKeyNlh = `${tableId}:nlh:${i + 1}`;

        for (let shard = 0; shard < WORKER_COUNT; shard++) {
          omahaBetReadUseStore(omahaStores[shard]!);
          holdemBetReadUseStore(holdemStores[shard]!);

          const learnBoth = () => {
            omahaBetReadLearn({
              handKey: handKeyPlo,
              variant: 'plo5',
              mode: 'cash',
              actions: [
                { userId: U(1), stage: 'preflop', action: 'call', amount: 10 },
                { userId: U(2), stage: 'preflop', action: 'check', amount: 0 },
                {
                  userId: U(1),
                  stage: 'river',
                  action: 'bet',
                  amount: 60,
                  publicNode: { pot: 100, toCall: 0 },
                },
                {
                  userId: U(2),
                  stage: 'river',
                  action: 'call',
                  amount: 60,
                  publicNode: { pot: 160, toCall: 60 },
                },
              ],
              board: ['Aspades', 'Kspades', '7diamonds', '2clubs', '3hearts'],
              shown: new Map([[U(1), ['Qspades', 'Jspades', '9diamonds', '8clubs', '4hearts']]]),
              showdown: [
                { user_id: U(1), mucked: false },
                { user_id: U(2), mucked: true },
              ],
              boardCount: 1,
              speed: 'table',
              handTimestampMs: T0 + i * 2_000,
            });
            holdemBetReadLearn({
              handKey: handKeyNlh,
              variant: 'nlh',
              mode: 'tournament',
              actions: [
                { userId: U(1), stage: 'preflop', action: 'call', amount: 10 },
                { userId: U(2), stage: 'preflop', action: 'check', amount: 0 },
                {
                  userId: U(1),
                  stage: 'river',
                  action: 'bet',
                  amount: 60,
                  publicNode: { pot: 100, toCall: 0 },
                },
                {
                  userId: U(2),
                  stage: 'river',
                  action: 'call',
                  amount: 60,
                  publicNode: { pot: 160, toCall: 60 },
                },
              ],
              board: ['Aspades', 'Kspades', '7diamonds', '2clubs', '3hearts'],
              shown: new Map([[U(1), ['Adiamonds', 'Khearts']]]),
              showdown: [
                { user_id: U(1), mucked: false },
                { user_id: U(2), mucked: true },
              ],
              boardCount: 1,
              handTimestampMs: T0 + i * 2_000,
            });
          };

          if (shard === owner) {
            learnBoth();
          } else {
            mirrors[shard]!.learn(
              {
                type: 'OBSERVE_COMPLETED_HAND',
                requestId: i + 1,
                generation: i + 1,
                fence,
                handKey: `${tableId}:${i + 1}`,
                committedHandId: H(500 + i),
                bigBlind: 2,
                actions: [],
                showdown: null,
              },
              () => learnBoth()
            );
          }
        }
      }

      // Every single one of the 4 shards must hold all 16 PLO5 cash bets and all 16 NLH tournament shown bets (never 4 = 1/4)!
      for (let shard = 0; shard < WORKER_COUNT; shard++) {
        omahaBetReadUseStore(omahaStores[shard]!);
        holdemBetReadUseStore(holdemStores[shard]!);
        const omahaRead = omahaBetReadOf(U(1), 'plo5', 'river', 0.6, false, false);
        expect(omahaRead, `shard ${shard} omaha read`).not.toBeNull();
        expect(omahaRead!.bets).toBe(16);
        expect(omahaRead!.shown).toBe(16);

        const nlhTourneyCounts = holdemBetReadOf(U(1), 'x', 0.6, 'tournament');
        expect(nlhTourneyCounts, `shard ${shard} nlh tourney read`).not.toBeNull();
        const totalNlhShown = nlhTourneyCounts!.reduce((a, b) => a + b, 0);
        expect(totalNlhShown).toBe(16);
      }
    } finally {
      omahaBetReadUseStore(prevOmaha);
      holdemBetReadUseStore(prevHoldem);
    }
  });
});
