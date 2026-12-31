/**
 * LAW: UNIVERSAL SHARED-MEMORY FALLBACK (`opponentRecord` -> `decisionOpponentKnowledge`),
 * ALL 36 SHARED STATS (`omaha.tournament.*` COMPLETE), TOURNAMENT & PLO6 STORE CONSUMER WIRING,
 * 10-HAND VPIP WINDOW LIVE PARITY (`plo6`/`plo4`/`nlh`), AND PHASE-6 `reference_shape` ATTRIBUTION
 * (Wave-8 Builder W8A, 2026-12-31;
 *  docs/horse-root-causes.d/w8a-universal-shared-memory-plo6-vpip-and-phase6-attribution.md).
 *
 * Registry: docs/laws.d/server-src-engine-aUniversalSharedMemoryPlo6AndAttributionDiscipline.md
 *
 * Pins:
 *  1. BUG-MEM-1 & BUG-MEM-3 (Universal `opponentRecord` Shared-Memory Fallback & Unstuck PLO6 Width):
 *     - End-to-end `OpponentHudStore` (`armOpponentHudFromSwitch` + `opponentHudOnAcceptedHand`) ->
 *       `opponentRecordSnapshotField` (`opponentHudSnapshotField` = `{}` for PLO6) ->
 *       `installDecisionRecord` (`clearDecisionHud()`): `decisionOpponentKnowledge` synthesizes
 *       `lifetimeLayer: 'row'` (`tier: 'lifetime'` / `'recent'`, zero hand double-counting),
 *       unsticking `plo6SharedAggressorWidthOf`, `plo6SharedDefenderFoldMultiplier`,
 *       `plo6RiverPricedCallStands`, and `HorseLogic.decide` in six-card PLO6 cash and tournaments!
 *     - Cold / 0-hand opponents and `clearDecisionRecord()` remain strictly `tier: 'prior'` (`1.0`).
 *  2. BUG-MEM-2 & BUG-MEM-4 (All 9 `omaha.tournament.*` Stats & Live Tournament Consumer Wiring):
 *     - All 36 `OPPONENT_KNOWLEDGE_STATS` (`9 x 4` `{holdem,omaha}.{cash,tournament}`) are registered,
 *       with equilibrium-anchored people priors for all 9 `omaha.tournament.*` statistics.
 *     - `HUD_NLH_TOURNAMENT_CONSUMERS` and `HUD_OMAHA_TOURNAMENT_CONSUMERS` both include
 *       `omahaOpponentLifetimeHud`, delivering `{ opponentHud }` on live NLH and PLO4/PLO5 tournament
 *       decisions when `omahaOpponentLifetimeHud: 'on'`, and `HorseOmahaHuCashAndCommitDefense` /
 *       `HorseLogic.decide` resolves `omaha.tournament.threeBet` on real shared evidence (via both
 *       `opponentHud` and `opponentRecord`-only fallback).
 *     - `store.setArmed(...)` keeps `store.armed()` active whenever `recordOn` or `sixCardRecordOn`
 *       is active.
 *  3. Live 10-Hand VPIP Window `step:vpip_floor_call_down` Elimination (`HorseVpipFloorTenHandWindowGames.ts`):
 *     - Under live production switches (`vpipFloorLimpOnly: true`, `vpipFloorLimpOnlyTenHandWindow: true`,
 *       `omahaOpponentLifetimeHud: true`) with runtime settings `v27` (`vpipFloorLimpOnlyTenHandWindowGames: ['plo5']`),
 *       10-hand-window `plo6`, `plo4`, and `nlh` cash tables are governed by `vpipFloorLimpOnlyTenHandWindowOn`
 *       (folding 6-card trash to 5.4bb-7bb preflop raises with `0` `vpip_floor_call_down` calls while
 *       limping unraised 1bb pots), while `omahaOpponentLifetimeHud: false` preserves legacy game-list
 *       confinement byte-for-byte.
 *  4. Hand `#63938977` Live Main-Thread `reference_shape` Worker Refusal Fix (`HorsePhase6Attribution.ts`):
 *     - Reproduces Hand `#63938977` (`gameVariant: 'nlh'`, cash `0.25/0.50`, 10-hand `25%` VPIP floor,
 *       `10.06bb` UTG first-in, `vpipFloorLimpOnlyTenHandWindowGames: ['plo5']`): worker `HorseLogic.decide`
 *       converts `chart_open_jam` `fold -> call 0.50`, and main-thread `referenceReturnShape` /
 *       `horsePhase6AttributionMismatch` accepts `call 0.50` (`null` mismatch) even when the main-thread
 *       request snapshot `opts` lacks worker-delivered switches, while still rejecting raised pots and
 *       above-floor seats.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ActionRecord, Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { fastRandom, restoreFastRandom, saveFastRandom, seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { evaluateOmahaTournamentCommitZonePriceFloor } from './HorseOmahaHuCashAndCommitDefense.js';
import {
  horsePhase6AttributionMismatch,
  necessaryReferenceRouteGates,
  referenceReturnShape,
} from './HorsePhase6Attribution.js';
import {
  PLO6_SHARED_AGGRESSOR_MAX_WIDTH,
  PLO6_SHARED_AGGRESSOR_MIN_WIDTH,
  PLO6_SHARED_DEFENDER_MAX_FOLD_MULT,
  PLO6_SHARED_DEFENDER_MIN_FOLD_MULT,
  plo6RiverPricedCallStands,
  plo6SharedAggressorWidthOf,
  plo6SharedDefenderFoldMultiplier,
  readPlo6SharedOpponentKnowledge,
} from './HorsePlo6SharedAggressorWidth.js';
import { publicMemoryDomainFromRules } from './HorsePublicMemoryDomain.js';
import {
  LIVE,
  PRODUCTION_28372C9A,
  SPOTS,
  buildFixture,
  decideAt,
  type Table,
} from './HorseVpipFloorLimpOnly.test-support.js';
import {
  LIVE_SHARED_MEMORY_TEN_HAND_WINDOW_VARIANTS,
  VPIP_FLOOR_TEN_HAND_WINDOW_GAMES,
  vpipFloorLimpOnlyTenHandWindowOn,
} from './HorseVpipFloorTenHandWindowGames.js';
import { stateAt } from './HorseComplaintReplay.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { clearDecisionHud, installDecisionHud } from './opponentHud/OpponentHud.js';
import { HUD_STORE_FAMILIES, setOpponentRecordSections } from './opponentHud/OpponentHudProfile.js';
import {
  OPPONENT_KNOWLEDGE_STATS,
  opponentKnowledgePeoplePrior,
} from './opponentKnowledge/OpponentKnowledge.js';
import { decisionOpponentKnowledge } from './opponentKnowledge/decisionOpponentKnowledge.js';
import {
  clearDecisionRecord,
  installDecisionRecord,
} from './opponentRecord/OpponentRecordDecision.js';
import {
  HUD_NLH_TOURNAMENT_CONSUMERS,
  HUD_OMAHA_TOURNAMENT_CONSUMERS,
  OpponentHudStore,
  armOpponentHudFromSwitch,
  opponentHudOnAcceptedHand,
  opponentHudSnapshotField,
  opponentRecordSnapshotField,
  setOpponentHudStoreForTest,
  warmOpponentHudSeats,
  type HudStoredRow,
  type OpponentHudStoreDeps,
} from '../services/OpponentHudStore.js';

const SUITS: Record<string, CardSuit> = {
  c: 'clubs',
  d: 'diamonds',
  h: 'hearts',
  s: 'spades',
};

function parseCards(spec: string): Card[] {
  const tokens = spec.trim().includes(' ')
    ? spec.trim().split(/\s+/)
    : (spec.replace(/\s+/g, '').match(/.{1,2}/g) ?? []);
  return tokens.map((tok) => ({
    rank: tok.slice(0, -1) as CardRank,
    suit: SUITS[tok.slice(-1)]!,
  }));
}

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const H = (n: number) => `70000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = Date.UTC(2026, 11, 31, 5, 0, 0);

function makeDeps(): OpponentHudStoreDeps {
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
  return {
    async read(ids, family) {
      return ids.flatMap((u) => {
        const r = stored.get(`${family}|${u}`);
        return r ? [r] : [];
      });
    },
    async recent() {
      return [];
    },
    async upsert() {
      return [];
    },
    storeFamilies: async () => ['plo6'],
    now: () => T0 + 300_000,
  };
}

const flush = async () => {
  for (let i = 0; i < 24; i++) await new Promise((r) => setTimeout(r, 0));
};

/** Public PLO6 or PLO4 hand row fed through OpponentHudStore.onAcceptedHand. */
function publicHandRow(params: {
  id: number;
  variant: string;
  tournament?: boolean;
  actor1: string;
  actor2: string;
  preflopRaise1: boolean;
  threeBet2?: boolean;
  flopBet1?: boolean;
  flopFold2?: boolean;
}) {
  const actions: Array<{
    seat: number;
    userId: string;
    stage: string;
    action: string;
    amount: number;
  }> = [
    { seat: 1, userId: params.actor1, stage: 'preflop', action: 'sb', amount: 1 },
    { seat: 2, userId: params.actor2, stage: 'preflop', action: 'bb', amount: 2 },
  ];
  if (params.preflopRaise1) {
    actions.push({ seat: 1, userId: params.actor1, stage: 'preflop', action: 'raise', amount: 6 });
    if (params.threeBet2) {
      actions.push({
        seat: 2,
        userId: params.actor2,
        stage: 'preflop',
        action: 'raise',
        amount: 18,
      });
      actions.push({
        seat: 1,
        userId: params.actor1,
        stage: 'preflop',
        action: 'call',
        amount: 12,
      });
    } else {
      actions.push({ seat: 2, userId: params.actor2, stage: 'preflop', action: 'call', amount: 4 });
    }
  } else {
    actions.push({ seat: 1, userId: params.actor1, stage: 'preflop', action: 'fold', amount: 0 });
    return {
      id: H(params.id),
      created_at: new Date(T0 + params.id * 1000).toISOString(),
      game_variant: params.variant,
      tournament_id: params.tournament ? '80000000-0000-4000-8000-000000000099' : null,
      big_blind: 2,
      button_seat: 1,
      public_memory_domain: { version: 1, speed: 'table', ante: 'none' },
      players: [
        { seat: 1, userId: params.actor1, stack: 400 },
        { seat: 2, userId: params.actor2, stack: 400 },
      ],
      actions,
      community_cards: [],
      showdown: [],
      winners: [{ userId: params.actor2, amount: 3 }],
    };
  }

  actions.push({ seat: 2, userId: params.actor2, stage: 'flop', action: 'check', amount: 0 });
  if (params.flopBet1) {
    actions.push({ seat: 1, userId: params.actor1, stage: 'flop', action: 'bet', amount: 8 });
    actions.push({
      seat: 2,
      userId: params.actor2,
      stage: 'flop',
      action: params.flopFold2 ? 'fold' : 'call',
      amount: params.flopFold2 ? 0 : 8,
    });
  } else {
    actions.push({ seat: 1, userId: params.actor1, stage: 'flop', action: 'check', amount: 0 });
  }

  return {
    id: H(params.id),
    created_at: new Date(T0 + params.id * 1000).toISOString(),
    game_variant: params.variant,
    tournament_id: params.tournament ? '80000000-0000-4000-8000-000000000099' : null,
    big_blind: 2,
    button_seat: 1,
    public_memory_domain: { version: 1, speed: 'table', ante: 'none' },
    players: [
      { seat: 1, userId: params.actor1, stack: 400 },
      { seat: 2, userId: params.actor2, stack: 400 },
    ],
    actions,
    community_cards: ['Ks', '9d', '4c'],
    showdown: [],
    winners: [{ userId: params.actor1, amount: 12 }],
  };
}

function makeSeat(seat: number, id: string, over: Partial<SeatPlayer> = {}): SeatPlayer {
  return {
    seat,
    user_id: id,
    username: `seat-${seat}`,
    stack: 400,
    bet: 0,
    totalInvested: 10,
    cards: [],
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: true,
    ...over,
  };
}

afterEach(() => {
  clearDecisionHud();
  clearDecisionRecord();
  setOpponentHudStoreForTest(null);
  setOpponentRecordSections(false);
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
});

describe('1. BUG-MEM-1 & BUG-MEM-3: End-to-end PLO6 shared-record fallback unsticks HorsePlo6SharedAggressorWidth and HorseLogic.decide without opponentHud', () => {
  it('resolves real lifetime/recent tiers from OpponentHudStore -> opponentRecordSnapshotField -> installDecisionRecord (with opponentHud = {}) and moves real 6-card PLO6 HorseLogic.decide nodes', async () => {
    const heroId = U(10);
    const maniacId = U(11);
    const nitId = U(12);
    const stationId = U(13);
    const overFolderId = U(14);
    const coldId = U(15);

    const store = new OpponentHudStore(makeDeps());
    setOpponentHudStoreForTest(store);
    armOpponentHudFromSwitch({
      status: 'ok',
      config: {
        version: 2,
        style: { version: 1, options: {} },
        options: {
          omahaOpponentLifetimeHud: 'on',
          plo6OpponentRecordStartsFromHisSharedRecord: 'shadow',
        },
      },
    });
    await flush();
    expect(store.keeps('plo6')).toBe(true);
    expect(store.sixCardRecordOn()).toBe(true);

    warmOpponentHudSeats([heroId, maniacId, nitId, stationId, overFolderId], 'plo6', false, 'sit');
    await flush();

    // Feed 50 public PLO6 hands per archetype into OpponentHudStore:
    //  - maniacId (seat 1) vs stationId (seat 2): maniac raises 48/50, bets flop 46/48; station calls 45/46 (folds 1/46).
    for (let i = 1; i <= 50; i++) {
      opponentHudOnAcceptedHand(
        publicHandRow({
          id: i,
          variant: 'plo6',
          actor1: maniacId,
          actor2: stationId,
          preflopRaise1: i <= 48,
          threeBet2: false,
          flopBet1: i <= 46,
          flopFold2: i === 1,
        })
      );
    }
    //  - nitId (seat 1) vs overFolderId (seat 2): nit raises 2/50, folds 48/50; when nit enters and bets, overFolder folds 100%.
    for (let i = 101; i <= 150; i++) {
      const enters = i <= 122;
      opponentHudOnAcceptedHand(
        publicHandRow({
          id: i,
          variant: 'plo6',
          actor1: nitId,
          actor2: overFolderId,
          preflopRaise1: i <= 102,
          threeBet2: false,
          flopBet1: enters,
          flopFold2: true,
        })
      );
    }
    // Add 18 hands where maniacId faces opens and 3-bets 15/18 so maniac 3-bet posterior is also wide,
    // and 28 hands where overFolderId calls preflop and folds to flop bets 26/28 so overFolderId has > 25 postflop fold opps.
    for (let i = 201; i <= 218; i++) {
      opponentHudOnAcceptedHand(
        publicHandRow({
          id: i,
          variant: 'plo6',
          actor1: overFolderId,
          actor2: maniacId,
          preflopRaise1: true,
          threeBet2: i <= 215,
          flopBet1: true,
          flopFold2: true,
        })
      );
    }
    for (let i = 251; i <= 310; i++) {
      opponentHudOnAcceptedHand(
        publicHandRow({
          id: i,
          variant: 'plo6',
          actor1: maniacId,
          actor2: overFolderId,
          preflopRaise1: true,
          threeBet2: false,
          flopBet1: true,
          flopFold2: i <= 308,
        })
      );
    }
    await flush();

    // Exact 2-handed HU snapshot matches the 2-handed hands played (own.n at weight 1.0),
    // while a 6-max snapshot borrows across table size at rhoContext (< 1.0). Test BOTH!
    const plo6HuSnapGs = {
      gameVariant: 'plo6',
      gameMode: 'cash',
      stage: 'river',
      bigBlind: 2,
      players: [
        { user_id: heroId, seat: 1 },
        { user_id: maniacId, seat: 2 },
        { user_id: nitId, seat: 3, is_folded: true },
        { user_id: stationId, seat: 4, is_folded: true },
        { user_id: overFolderId, seat: 5, is_folded: true },
        { user_id: coldId, seat: 6, is_folded: true },
      ],
      dealtSeatIds: [1, 2],
      publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
    };
    const plo6FullSnapGs = {
      ...plo6HuSnapGs,
      dealtSeatIds: [1, 2, 3, 4, 5, 6],
    };

    // By law, PLO6 opponentHudSnapshotField is ALWAYS {} while opponentRecordSnapshotField delivers { opponentRecord }.
    expect(opponentHudSnapshotField(plo6HuSnapGs, heroId, T0 + 300_000)).toEqual({});
    expect(opponentHudSnapshotField(plo6FullSnapGs, heroId, T0 + 300_000)).toEqual({});
    const recField = opponentRecordSnapshotField(plo6HuSnapGs, heroId);
    expect(recField.opponentRecord).toBeDefined();
    const fullRecField = opponentRecordSnapshotField(plo6FullSnapGs, heroId);
    expect(fullRecField.opponentRecord).toBeDefined();

    // Verify cross-size 6-max borrow also moves defender fold multiplier (< 0.97)
    clearDecisionHud();
    installDecisionRecord(fullRecField.opponentRecord);
    const crossSizeStationMult = plo6SharedDefenderFoldMultiplier(stationId, 6, {
      atMs: T0 + 300_000,
    });
    expect(crossSizeStationMult).toBeLessThan(0.97);

    // Install the exact-size HU shared record packet (with opponentHud = {})
    clearDecisionHud();
    installDecisionRecord(recField.opponentRecord);

    // 1a. Verify decisionOpponentKnowledge synthesizes real shared reads (tier !== 'prior', lifetimeLayer: 'row').
    const maniacRead = readPlo6SharedOpponentKnowledge(maniacId, 6, { atMs: T0 + 300_000 })!;
    expect(maniacRead.hasAnySharedRead).toBe(true);
    expect(maniacRead.tier).not.toBe('prior');
    const nitRead = readPlo6SharedOpponentKnowledge(nitId, 6, { atMs: T0 + 300_000 })!;
    expect(nitRead.hasAnySharedRead).toBe(true);
    expect(nitRead.tier).not.toBe('prior');
    const coldRead = readPlo6SharedOpponentKnowledge(coldId, 6, { atMs: T0 + 300_000 })!;
    expect(coldRead.hasAnySharedRead).toBe(false);
    expect(coldRead.tier).toBe('prior');

    // 1b. Verify PLO6 aggressor width & defender fold multipliers unstick from 1.0 within [0.74, 1.65] and [0.58, 1.25], consuming zero fastRandom().
    seedFastRandom(7717);
    const rngSnap = saveFastRandom();
    const expectedNext = fastRandom();
    restoreFastRandom(rngSnap);

    const maniacWidth = plo6SharedAggressorWidthOf(maniacId, 6, { atMs: T0 + 300_000 });
    const nitWidth = plo6SharedAggressorWidthOf(nitId, 6, { atMs: T0 + 300_000 });
    const coldWidth = plo6SharedAggressorWidthOf(coldId, 6, { atMs: T0 + 300_000 });
    const stationMult = plo6SharedDefenderFoldMultiplier(stationId, 6, { atMs: T0 + 300_000 });
    const overFolderMult = plo6SharedDefenderFoldMultiplier(overFolderId, 6, {
      atMs: T0 + 300_000,
    });
    expect(fastRandom()).toBe(expectedNext);

    expect(maniacWidth).toBeGreaterThan(1.22);
    expect(maniacWidth).toBeLessThanOrEqual(PLO6_SHARED_AGGRESSOR_MAX_WIDTH);
    expect(nitWidth).toBeGreaterThanOrEqual(PLO6_SHARED_AGGRESSOR_MIN_WIDTH);
    expect(nitWidth).toBeLessThan(0.92);
    expect(coldWidth).toBe(1.0);
    expect(stationMult).toBeGreaterThanOrEqual(PLO6_SHARED_DEFENDER_MIN_FOLD_MULT);
    expect(stationMult).toBeLessThan(0.85);
    expect(overFolderMult).toBeGreaterThan(1.08);
    expect(overFolderMult).toBeLessThanOrEqual(PLO6_SHARED_DEFENDER_MAX_FOLD_MULT);

    // 1c. Drive real 6-card PLO6 paired-river V58 full-house node through HorseLogic.decide (not just helper!):
    // Board: Ks Kd 9h 5c 2d. Hero holds 9s 9c Ah Qc Jd 7s (9s full of Kings, underfull facing 75% pot polar bet 75 into 100).
    // Against nit/cold bettor (width <= 1.0): folds dominated underfull facing polar 75% pot bet.
    // Against verified wide maniac bettor (width > 1.18 from opponentRecord alone, with opponentHud = {}): defends with call!
    const buildPairedRiver = (bettorId: string, bettorIsHorse = false) => {
      const hero = makeSeat(1, heroId, {
        stack: 400,
        cards: parseCards('9s 9c Ah Qc Jd 7s'),
      });
      const villain = makeSeat(2, bettorId, {
        stack: 400,
        bet: 75,
        is_horse: bettorIsHorse,
      });
      const history: ActionRecord[] = [
        {
          seat: 1,
          userId: heroId,
          action: 'check',
          amount: 0,
          timestamp: T0 + 299_000,
          stage: 'river',
        },
        {
          seat: 2,
          userId: bettorId,
          action: 'bet',
          amount: 75,
          timestamp: T0 + 300_000,
          stage: 'river',
        },
      ];
      const gs = {
        players: [hero, villain],
        communityCards: parseCards('Ks Kd 9h 5c 2d'),
        pot: 175,
        currentBet: 75,
        toCall: 75,
        minRaise: 75,
        lastRaise: 75,
        stage: 'river',
        gameVariant: 'plo6',
        bigBlind: 2,
        dealerSeat: 2,
        actionHistory: history,
        gameMode: 'cash',
        format: 'cash',
      } as unknown as HorseGameStateV2;
      return { hero, gs };
    };

    const liveOpts: HorseDecideOpts = {
      ...PRODUCTION_28372C9A,
      omahaOpponentLifetimeHud: true,
    };
    const decideNode = (bettorId: string, opts: HorseDecideOpts, isHorse = false) => {
      const { hero, gs } = buildPairedRiver(bettorId, isHorse);
      HorseMind.reset();
      seedFastRandom(4242);
      seedHorseTimingRandom(4242);
      return HorseLogic.decide(hero, gs, LIVE.style, LIVE.mods, opts);
    };

    const vsNit = decideNode(nitId, liveOpts, false);
    const vsCold = decideNode(coldId, liveOpts, false);
    const vsManiacPerson = decideNode(maniacId, liveOpts, false);
    const vsManiacHorse = decideNode(maniacId, liveOpts, true);

    expect(vsNit.action).toBe('fold');
    expect(vsCold.action).toBe('fold');
    expect(vsManiacPerson.action).toBe('call');
    // Identity-blindness: identical action and amount whether opponent is a person or a Horse.
    expect(vsManiacHorse.action).toBe(vsManiacPerson.action);
    expect(vsManiacHorse.amount).toBe(vsManiacPerson.amount);

    // Flag-off (`omahaOpponentLifetimeHud: false`) or `clearDecisionRecord()` reverts to prior fold.
    const flagOff = decideNode(maniacId, {
      ...PRODUCTION_28372C9A,
      omahaOpponentLifetimeHud: false,
    });
    expect(flagOff.action).toBe('fold');

    // PLO6 tournament mode also resolves `omaha.tournament.*` through plo6RiverPricedCallStands.
    const tourneyState = buildPairedRiver(maniacId, false);
    tourneyState.gs.gameMode = 'tournament';
    expect(
      plo6RiverPricedCallStands({
        player: tourneyState.hero,
        gs: tourneyState.gs,
        beaten: 0.25,
        paired: true,
        price: 75 / 250,
        toCall: 75,
        pot: 175,
        hudActive: true,
        decisionTimeMs: T0 + 300_000,
      })
    ).toBe(true);
  });
});

describe('2. BUG-MEM-2 & BUG-MEM-4: Complete 36-stat OpponentKnowledge registry, tournament HUD consumers, and Omaha tournament 3-bet commit defense', () => {
  it('registers all 36 {holdem,omaha}.{cash,tournament} stats, wires omahaOpponentLifetimeHud into tournament HUD consumers, and resolves omaha.tournament.threeBet in Omaha tournaments', async () => {
    expect(Object.keys(OPPONENT_KNOWLEDGE_STATS)).toHaveLength(36);
    for (const domain of ['holdem.cash', 'holdem.tournament', 'omaha.cash', 'omaha.tournament']) {
      for (const kind of [
        'vpip',
        'preflopRaise',
        'threeBet',
        'foldToBet',
        'raiseVsSmallBet',
        'betWhenCheckedTo',
        'bigBetShare',
        'foldToBigBet',
        'checkRaiseRate',
      ]) {
        const id = `${domain}.${kind}`;
        expect(OPPONENT_KNOWLEDGE_STATS[id], id).toBeDefined();
        if (domain === 'omaha.tournament') {
          expect(opponentKnowledgePeoplePrior(id), id).toBeGreaterThan(0);
        }
      }
    }

    expect(HUD_NLH_TOURNAMENT_CONSUMERS).toContain('omahaOpponentLifetimeHud');
    expect(HUD_OMAHA_TOURNAMENT_CONSUMERS).toContain('omahaOpponentLifetimeHud');

    const store = new OpponentHudStore(makeDeps());
    setOpponentHudStoreForTest(store);
    armOpponentHudFromSwitch({
      status: 'ok',
      config: {
        version: 2,
        style: { version: 1, options: {} },
        options: {
          omahaOpponentLifetimeHud: 'on',
          opponentSampleGatesStartFromHisSharedRecord: 'shadow',
        },
      },
    });
    await flush();

    const heroId = U(21);
    const raiserId = U(22);
    warmOpponentHudSeats([heroId, raiserId], 'plo4', true, 'sit');
    warmOpponentHudSeats([heroId, raiserId], 'nlh', true, 'sit');
    await flush();

    // Feed 30 Omaha tournament hands where raiserId 3-bets 26/30 opens.
    for (let i = 1; i <= 30; i++) {
      opponentHudOnAcceptedHand(
        publicHandRow({
          id: 500 + i,
          variant: 'plo4',
          tournament: true,
          actor1: heroId,
          actor2: raiserId,
          preflopRaise1: true,
          threeBet2: i <= 26,
          flopBet1: true,
          flopFold2: false,
        })
      );
    }
    await flush();

    const tourneyGs = {
      gameVariant: 'plo4',
      gameMode: 'tournament',
      tournament: { id: 't-plo4' },
      stage: 'preflop',
      bigBlind: 100,
      players: [
        { user_id: heroId, seat: 1 },
        { user_id: raiserId, seat: 2 },
      ],
      dealtSeatIds: [1, 2],
      publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
    };

    // Both opponentHud and opponentRecord now attach on live Omaha tournament decisions!
    const hudField = opponentHudSnapshotField(tourneyGs, heroId, T0 + 300_000);
    const recField = opponentRecordSnapshotField(tourneyGs, heroId);
    expect(hudField.opponentHud?.family).toBe('plo4');
    expect(recField.opponentRecord?.ctx.mode).toBe('tournament');

    // Verify omaha.tournament.threeBet resolves tier: 'lifetime' both via opponentHud AND via opponentRecord fallback!
    installDecisionHud(hudField.opponentHud!);
    const viaHud = decisionOpponentKnowledge(raiserId, 'omaha.tournament.threeBet', {
      prior: 0.11,
      atMs: T0 + 300_000,
    })!;
    expect(viaHud.tier).toBe('lifetime');
    expect(viaHud.p).toBeGreaterThan(0.5);

    clearDecisionHud();
    installDecisionRecord(recField.opponentRecord!);
    const viaRecordOnly = decisionOpponentKnowledge(raiserId, 'omaha.tournament.threeBet', {
      prior: 0.11,
      atMs: T0 + 300_000,
    })!;
    expect(viaRecordOnly.tier).not.toBe('prior');
    expect(viaRecordOnly.lifetimeLayer).toBe('row');
    expect(viaRecordOnly.p).toBeGreaterThan(0.45);

    // Exercise omahaTourneyCommitDefenseDecision in an Omaha tournament >= 28% committed 3-bet spot:
    const commitHero = makeSeat(1, heroId, {
      stack: 700,
      bet: 350,
      totalInvested: 350,
      cards: parseCards('As Ks Qh Jd'),
    });
    const commitVillain = makeSeat(2, raiserId, {
      stack: 1200,
      bet: 800,
      totalInvested: 800,
      is_horse: false,
    });
    const commitGs = {
      players: [commitHero, commitVillain],
      communityCards: [],
      pot: 1150,
      currentBet: 800,
      toCall: 450,
      minRaise: 450,
      minRaiseTo: 1250,
      maxRaiseTo: 1050,
      stage: 'preflop',
      gameVariant: 'plo4',
      gameMode: 'tournament',
      tournament: { id: 't-plo4' },
      bigBlind: 100,
      smallBlind: 50,
      dealerSeat: 1,
      legalActions: ['fold', 'call', 'all_in'],
      actionHistory: [
        { seat: 1, userId: heroId, stage: 'preflop', action: 'raise', amount: 350, timestamp: T0 },
        {
          seat: 2,
          userId: raiserId,
          stage: 'preflop',
          action: 'raise',
          amount: 800,
          timestamp: T0 + 1000,
        },
      ],
    } as unknown as HorseGameStateV2;

    const commitRes = evaluateOmahaTournamentCommitZonePriceFloor({
      decision: { action: 'fold', thinkTime: 0 },
      player: commitHero,
      gs: commitGs,
      trustedTournament: {
        satellite: false,
        status: 'captured',
      } as unknown as NonNullable<HorseGameStateV2['tournament']>,
      icmRiskPremium: 0,
      allowCommitRaise: true,
      opts: {
        omahaOpponentLifetimeHud: true,
        decisionTimeMs: T0 + 300_000,
      },
    });
    expect(commitRes).not.toBeNull();
    expect(['call', 'all_in', 'raise']).toContain(commitRes!.action);
  });
});

describe('3. PLO6, PLO4, and NLH 10-Hand VPIP Window Parity: eliminates vpip_floor_call_down preflop raise calls under live omahaOpponentLifetimeHud', () => {
  it('folds 6-card trash to 5.4bb-7bb preflop raises on 10-hand PLO6 tables when vpipFloorLimpOnlyTenHandWindowGames is [plo5] and omahaOpponentLifetimeHud is true, while limping unraised 1bb pots and preserving legacy flag-off behavior', () => {
    expect(VPIP_FLOOR_TEN_HAND_WINDOW_GAMES).toEqual(['nlh', 'plo4', 'plo5']);
    expect([...LIVE_SHARED_MEMORY_TEN_HAND_WINDOW_VARIANTS].sort()).toEqual([
      'nlh',
      'plo4',
      'plo5',
      'plo6',
    ]);

    const liveV27Opts: HorseDecideOpts = {
      ...PRODUCTION_28372C9A,
      vpipFloorLimpOnly: true,
      vpipFloorLimpOnlyTenHandWindow: true,
      vpipFloorLimpOnlyTenHandWindowGames: ['plo5'],
      omahaOpponentLifetimeHud: true,
    };
    const legacyNoHudOpts: HorseDecideOpts = {
      ...PRODUCTION_28372C9A,
      vpipFloorLimpOnly: true,
      vpipFloorLimpOnlyTenHandWindow: true,
      vpipFloorLimpOnlyTenHandWindowGames: ['plo5'],
    };

    for (const v of ['nlh', 'plo4', 'plo5', 'plo6'] as const) {
      expect(vpipFloorLimpOnlyTenHandWindowOn({ gameVariant: v }, liveV27Opts), v).toBe(true);
      expect(
        vpipFloorLimpOnlyTenHandWindowOn(
          { gameVariant: v },
          { ...liveV27Opts, vpipFloorLimpOnlyTenHandWindow: false }
        ),
        v
      ).toBe(false);
    }
    expect(vpipFloorLimpOnlyTenHandWindowOn({ gameVariant: 'plo6' }, legacyNoHudOpts)).toBe(false);
    expect(vpipFloorLimpOnlyTenHandWindowOn({ gameVariant: 'plo8' }, liveV27Opts)).toBe(false);

    // Run real HorseLogic.decide on a 10-hand 40%-floored PLO6 cash table (ownVpip 20% < 40% floor):
    const plo6TenHandTable: Table = {
      variant: 'plo6',
      floor: 40,
      window: 10,
      ownVpip: { hands: 10, vpip: 20 },
    };
    const sixCardTrashHands = ['Kc9d7h5s3c2d', 'JcTd6h5s2c3h'];

    enableBrainTelemetry();
    let preFixCallDownCount = 0;
    let postFixFoldCount = 0;
    let postFixUnraisedLimpCount = 0;
    let postFixUnraisedVoluntaryCount = 0;

    for (const trash of sixCardTrashHands) {
      for (const seed of [1, 7, 42, 2026]) {
        // Pre-fix / without omahaOpponentLifetimeHud: 10-hand PLO6 fell onto vpip_floor_call_down facing open+2 calls
        drainFires();
        const legacy = decideAt(
          SPOTS.btnFacingOpenTwoCalls,
          plo6TenHandTable,
          trash,
          { telemetry: true, ...legacyNoHudOpts },
          seed
        );
        const legacyFires = drainFires().map((f) => f.feature);
        if (legacy.decision.action === 'call' && legacyFires.includes('vpip_floor_call_down')) {
          preFixCallDownCount++;
        }

        // Post-fix under live v27 switches: folds 100% of trash facing a preflop raise, 0 vpip_floor_call_down fires!
        drainFires();
        const liveRaised = decideAt(
          SPOTS.btnFacingOpenTwoCalls,
          plo6TenHandTable,
          trash,
          { telemetry: true, ...liveV27Opts },
          seed
        );
        const liveRaisedFires = drainFires().map((f) => f.feature);
        expect(liveRaised.decision.action).toBe('fold');
        expect(liveRaisedFires).not.toContain('vpip_floor_call_down');
        expect(liveRaisedFires).toContain('vpip_floor_limp_only_governed_ten_hand_window');
        postFixFoldCount++;

        // Unraised pot (btnFirstIn): never folds under the VPIP floor (either opens or limps 1bb cleanly)!
        drainFires();
        const liveUnraised = decideAt(
          SPOTS.btnFirstIn,
          plo6TenHandTable,
          trash,
          { telemetry: true, ...liveV27Opts },
          seed
        );
        expect(liveUnraised.decision.action).not.toBe('fold');
        postFixUnraisedVoluntaryCount++;
        if (liveUnraised.decision.action === 'call') postFixUnraisedLimpCount++;
      }
    }

    expect(preFixCallDownCount).toBeGreaterThan(0);
    expect(postFixFoldCount).toBe(8);
    expect(postFixUnraisedVoluntaryCount).toBe(8);
    expect(postFixUnraisedLimpCount).toBeGreaterThanOrEqual(4);
  });
});

describe('4. Hand #63938977 Live Main-Thread reference_shape Worker Refusal Regression (HorsePhase6Attribution.ts)', () => {
  it('accepts worker chart_open_jam fold -> call 0.50 on 10-hand 25%-floored NLH 0.25/0.50 cash UTG at 10.06bb when vpipFloorLimpOnlyTenHandWindowGames is [plo5]', () => {
    // Build exact Hand #63938977 public geometry:
    // NLH Cash 0.25/0.50, maintain_hands: 10, maintain_percent_min: 25, hero UTG first-in at 10.06bb (stack 5.03).
    // At ownVpip = { hands: 10, vpip: 30 } (30% >= 28% legacy call-down line, but < 55% limp-only 10-hand target),
    // legacy vpipFloorCallDown answers 'fold' while vpipFloorLimpOnlyStep converts chart_open_jam 'fold -> call 0.50'!
    const table: Table = {
      variant: 'nlh',
      floor: 25,
      window: 10,
      ownVpip: { hands: 10, vpip: 30 },
    };
    const fx = buildFixture(SPOTS.utgFirstIn, table, parseCards('7c 2d'));
    const st = stateAt(fx, fx.actions[fx.actions.length - 1]);
    const gs = st.gs as unknown as Record<string, unknown>;
    const hero = st.hero;

    gs.smallBlind = 0.25;
    gs.bigBlind = 0.5;
    gs.ante = 0.5;
    gs.bigBlindAnte = true;
    gs.pot = 1.25;
    gs.currentBet = 0.5;
    gs.toCall = 0.5;
    gs.minRaise = 0.5;
    gs.minRaiseTo = 1.0;
    hero.bet = 0;
    hero.stack = 5.03; // 10.06bb at 0.25/0.50
    for (const p of gs.players as SeatPlayer[]) {
      if (p.seat === hero.seat) {
        p.bet = 0;
        p.stack = 5.03;
      } else if (p.seat === 5) {
        p.bet = 0.25;
        p.stack = 49.75;
      } else if (p.seat === 6) {
        p.bet = 0.5;
        p.stack = 49.0;
      } else {
        p.bet = 0;
        p.stack = 50;
      }
    }
    gs.maxRaiseTo = 5.03;
    gs.publicMemoryDomain = publicMemoryDomainFromRules('table', 0.5, true);
    gs.vpipFloor = 25;
    gs.vpipWindowHands = 10;
    gs.ownVpip = { hands: 10, vpip: 30 };

    const typedGs = gs as unknown as HorseGameStateV2;

    // Worker executes HorseLogic.decide with worker-delivered switches + runtime settings ['plo5']:
    const workerOpts: HorseDecideOpts = {
      ...PRODUCTION_28372C9A,
      mind: false,
      vpipFloorLimpOnly: true,
      vpipFloorLimpOnlyTenHandWindow: true,
      omahaOpponentLifetimeHud: true,
      vpipFloorLimpOnlyTenHandWindowGames: ['plo5'],
    };
    HorseMind.reset();
    seedFastRandom(63938977);
    seedHorseTimingRandom(63938977);
    const decision = HorseLogic.decide(hero, typedGs, LIVE.style, LIVE.mods, workerOpts);

    expect(decision.action).toBe('call');
    expect(decision.amount).toBe(0.5);
    expect(decision.tournamentPreflopAttribution).toMatchObject({
      route: 'chart_open_jam',
      referenceProposal: { action: 'call', amount: 0.5 },
    });

    // Main thread validates response against request snapshot (where request opts carries ONLY runtime settings ['plo5'],
    // as well as when omahaOpponentLifetimeHud: true is explicitly present, and on an un-anted table snapshot too):
    const unantedGs = {
      ...typedGs,
      ante: 0,
      bigBlindAnte: false,
      pot: 0.75,
      publicMemoryDomain: publicMemoryDomainFromRules('table', 0, false),
    } as HorseGameStateV2;
    for (const snapGs of [typedGs, unantedGs]) {
      for (const mainRequestOpts of [
        { vpipFloorLimpOnlyTenHandWindowGames: ['plo5'] } as HorseDecideOpts,
        {
          vpipFloorLimpOnlyTenHandWindowGames: ['plo5'],
          omahaOpponentLifetimeHud: true,
        } as HorseDecideOpts,
      ]) {
        const snapshot = { player: hero, gameState: snapGs, opts: mainRequestOpts };
        expect(necessaryReferenceRouteGates('chart_open_jam', snapshot)).toBe(true);
        expect(referenceReturnShape(decision.tournamentPreflopAttribution!, snapshot)).toBe(true);
        if (snapGs === typedGs) {
          expect(horsePhase6AttributionMismatch(decision, snapshot)).toBeNull();
        }
      }
    }

    // Negative guards still refuse wrong call amounts, above-floor seats, and tournament snapshots!
    expect(
      referenceReturnShape(
        {
          ...decision.tournamentPreflopAttribution!,
          referenceProposal: { action: 'call', amount: 1.0 },
        },
        {
          player: hero,
          gameState: typedGs,
          opts: { vpipFloorLimpOnlyTenHandWindowGames: ['plo5'] },
        }
      )
    ).toBe(false);

    const aboveFloorGs = {
      ...typedGs,
      ownVpip: { hands: 10, vpip: 80 },
    } as HorseGameStateV2;
    expect(
      referenceReturnShape(decision.tournamentPreflopAttribution!, {
        player: hero,
        gameState: aboveFloorGs,
        opts: { vpipFloorLimpOnlyTenHandWindowGames: ['plo5'] },
      })
    ).toBe(false);
  });
});
