/**
 * LAW (styleA23, PLO lead-23, 2026-12-18): styleEvidenceIsTheSameOnEveryWorker, bars B1 to B4 of
 * plo-lead16-01BNteGa/onerecord23/BARS-A.md (sha256 3d5ab5eaaa5136bff0c4ead2ebcee0218f085cfa67fb502951d1224da97cae0d).
 *
 * Why: the style learner's evidence (postflop aggression, river size buckets, the Horse reference) was filed only by
 * the decision worker that owns the table (the completed-hand mirror never carried it) and the boot rebuild read
 * only hands with a person, so what a Horse read of an opponent's postflop style depended on which worker hosted
 * the table and when it booted (docs/horse-root-causes.d/the-mirror-never-carried-style-evidence.md,
 * the-boot-rebuild-forgets-horses.md).
 *
 * How: ONE fixed set of 432 completed hands over 12 tables (NLH, PLO4, PLO5, PLO6 cash, NLH and PLO4 tournaments;
 * one Lightning table; three hands in four are Horse-only) is given to 26 simulated workers, one at a time, each
 * a real worker learner (workerRuntime.createPersistedMemoryLearner: the owner path, the mirror and the style
 * evidence floor) and a real observer read view (HorseObserverReads.run) deciding with HorseLogic.decide: one
 * worker; each shard of 4; each shard of 8 (owner of its own tables by the lane's hash, mirror of the rest); and each
 * of those again BOOTED LATE (workerRuntime.bootExploitReadsAndStyleEvidenceFloor over the boot reads, then the tail
 * live). 24 decision nodes (every game; checked to and facing a flop bet; the opponent's first hand at that table)
 * are decided on every worker.
 *  - B1: option ON, every worker holds identical floor rows and every node reads the same rows, the same style read
 *    and takes the same action. Option OFF, the same fixture: the reads differ between workers (asserted: this is
 *    today's code path). Mutants that must break ON: the mirror files nothing; the boot seed skips Horse-only hands.
 *  - B2: a hand in the boot read and then owned, in the boot read and then mirrored, mirrored BEFORE the seed and
 *    also in the boot read, or delivered twice, leaves exactly one hand's evidence.
 *  - B3: a decision replayed after later hands were learned reads the same rows and acts the same; without the
 *    take-back it does not.
 *  - B4: the floor at its caps stays within 24 MB of heap; the seed of both boot reads at their caps is far inside
 *    30 s (compute only: the database read's own time is measured in the grade, not here); the floor module awaits
 *    nothing, reads no database and sets no timer; only the completed-hand path, the boot and the observer read
 *    view reach it (the seat path does not).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import v8 from 'node:v8';
import vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../../services/supabase.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  supabase: { from: mock.from },
}));

import { HorseLogic } from '../HorseLogic.js';
import { HorseMind, readScopeOf } from '../HorseMind.js';
import { seedFastRandom } from '../HorseEval.js';
import { enableBrainTelemetry, withDecisionFireScope } from '../BrainTelemetry.js';
import {
  OPTION_SWITCH_RELEASE_DEFAULT_ON,
  OptionSwitchHolder,
  optionSwitchSourceFromStates,
} from '../HorseOptionSwitch.js';
import { horseVariantRulesFor } from '../VariantRules.js';
import {
  EXPLOIT_COUNTER_FIELDS,
  exploitHandIncrements,
  freshExploitCounters,
  observeExploitRow,
  type ExploitCounters,
} from '../HorseOpponentExploit.js';
import { captureHorseHandJournalContext } from '../HorseDecisionHandBinding.js';
import { HorseObserverReads } from './observerReads.js';
import { horseDecisionShard } from './shard.js';
import {
  buildHorseDecisionKey,
  type FastHorseDecisionRequest,
  type ObserveCompletedHandRequest,
} from './protocol.js';
import {
  bootExploitReadsAndStyleEvidenceFloor,
  createPersistedMemoryLearner,
  styleEvidenceFloorArming,
} from './workerRuntime.js';
import {
  HorseStyleEvidenceFloor,
  STYLE_EVIDENCE_FLOOR_HAND_KEYS,
  STYLE_EVIDENCE_FLOOR_JOURNAL_HANDS,
  STYLE_EVIDENCE_FLOOR_MAX_ROWS,
  type StyleEvidenceFloorView,
} from './styleEvidenceFloor.js';
import { StyleEvidenceFloorArming } from './styleEvidenceFloorArming.js';
import {
  seedStyleEvidenceFromFloorHands,
  STYLE_EVIDENCE_SEED_BUDGET_MS,
  styleEvidenceHandOfRow,
  type HumanHandRow,
} from '../../services/HorseExploitHydrator.js';
import { decisionRequest, workerHarness } from '../../testing/horseRegression/plan/fixture.js';
import { measureRelativeCost } from '../../testing/relativeCost.js';
import type { HorseMindStyleMaps } from '../HorseMind.js';

const OPTION = 'styleEvidenceIsTheSameOnEveryWorker';
const T0 = Date.UTC(2026, 11, 17, 18, 0, 0);
const lease = '44444444-4444-4444-8444-444444444444';
let clock = T0;

const id = (prefix: string, n: number): string =>
  `${prefix}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// ── the fixture: six games, two tables each, owned by different shards under 4 and under 8 workers ──────────────
type Variant = 'nlh' | 'plo4' | 'plo5' | 'plo6';
interface Game {
  variant: Variant;
  mode: 'cash' | 'tournament';
  tables: [string, string];
  /** the opponent every node of this game reads: he plays only on tables[0] before the first node */
  mover: string;
  regulars: string[];
  person: string | null;
  lightningSecondTable: boolean;
}
const GAME_SPECS: Array<Pick<Game, 'variant' | 'mode'>> = [
  { variant: 'nlh', mode: 'cash' },
  { variant: 'nlh', mode: 'tournament' },
  { variant: 'plo4', mode: 'cash' },
  { variant: 'plo5', mode: 'cash' },
  { variant: 'plo6', mode: 'cash' },
  { variant: 'plo4', mode: 'tournament' },
];
/** Twelve table ids: every shard of 8 owns at least one, and a game's two tables differ under 4 (so under 8 too). */
function pickTables(): string[][] {
  const byShard8 = new Map<number, string[]>();
  for (let n = 1; byShard8.size < 8 || [...byShard8.values()].some((v) => v.length < 2); n++) {
    const t = id('7', n);
    const s = horseDecisionShard(`${t}:1:1:x:1`, 8);
    const list = byShard8.get(s) ?? [];
    if (list.length < 2) list.push(t);
    byShard8.set(s, list);
  }
  // a game's two tables sit on shards that differ under 4 workers (so under 8 too); all 8 shards own a table
  const pairs: Array<[number, number]> = [
    [0, 1],
    [2, 3],
    [4, 5],
    [6, 7],
    [1, 2],
    [5, 7],
  ];
  const used = new Map<number, number>();
  const take = (shard: number): string => {
    const k = used.get(shard) ?? 0;
    used.set(shard, k + 1);
    return byShard8.get(shard)![k]!;
  };
  return pairs.map(([a, b]) => [take(a), take(b)]);
}
const TABLES = pickTables();
const GAMES: Game[] = GAME_SPECS.map((spec, g) => ({
  ...spec,
  tables: TABLES[g] as [string, string],
  mover: id('a', g * 10 + 1),
  regulars: [2, 3, 4, 5].map((k) => id('a', g * 10 + k)),
  person: g % 2 === 0 ? id('b', g + 1) : null,
  lightningSecondTable: g === 0,
}));
const HANDS_PER_GAME = 72;
const N = GAMES.length * HANDS_PER_GAME;
/** Node checkpoints (a hand index): the nodes are decided after hands [0, at) completed. */
const FIRST_NODES_AT = N / 2;
const SECOND_NODES_AT = N - 12;

function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 0x1_0000_0000;
  };
}
/** How often a player bets or raises: fixed by his id, so his record is his own everywhere. */
const aggressionOf = (userId: string): number =>
  0.15 + 0.75 * rng(Number(userId.slice(-6)) * 7919)();

interface Hand {
  index: number;
  game: Game;
  table: string;
  number: number;
  uuid: string;
  players: string[];
  hasHuman: boolean;
  lightning: boolean;
  actions: NonNullable<ObserveCompletedHandRequest['actions']>;
  showdown: Array<{ user_id: string; mucked: boolean; hand_name?: string }> | null;
  endMs: number;
}

function makeHand(index: number): Hand {
  const g = index % GAMES.length;
  const round = Math.floor(index / GAMES.length);
  const game = GAMES[g]!;
  const r = rng(index * 2654435761 + 17);
  // before the first nodes the mover plays only on tables[0]; afterwards on both
  const second = round % 2 === 1;
  const table = game.tables[second ? 1 : 0];
  const withPerson = game.person !== null && round % 4 === 0;
  const seats: string[] = [];
  if (!second || index >= FIRST_NODES_AT) seats.push(game.mover);
  if (withPerson) seats.push(game.person!);
  for (let k = 0; seats.length < 3; k++) seats.push(game.regulars[(round + k) % 4]!);
  const start = T0 + index * 60_000;
  let t = start;
  const actions: Hand['actions'] = [];
  const originOf = (u: string): 'player' | 'horse_policy' =>
    u === game.person ? 'player' : 'horse_policy';
  const push = (seat: number, action: string, amount: number, stage: string, forced = false) =>
    actions.push({
      seat: seat + 1,
      userId: seats[seat]!,
      action,
      amount,
      stage,
      timestamp: (t += 700),
      origin: (forced ? 'forced' : originOf(seats[seat]!)) as never,
      ...(action === 'raise' || action === 'bet' ? { isFullRaise: true } : {}),
    });
  push(0, 'sb', 1, 'preflop', true);
  push(1, 'bb', 2, 'preflop', true);
  push(2, 'raise', 6, 'preflop');
  push(0, 'call', 6, 'preflop');
  push(1, 'call', 6, 'preflop');
  let pot = 18;
  const live = new Set([0, 1, 2]);
  for (const stage of ['flop', 'turn', 'river'] as const) {
    if (live.size < 2) break;
    let wager = 0;
    let bettor = -1;
    for (const seat of [0, 1, 2]) {
      if (!live.has(seat)) continue;
      const a = aggressionOf(seats[seat]!);
      const u = r();
      if (wager === 0) {
        if (u < a) {
          wager = Math.round(pot * (0.3 + 0.9 * r()));
          bettor = seat;
          push(seat, 'bet', wager, stage);
          pot += wager;
        } else push(seat, 'check', 0, stage);
      } else if (u < a * 0.35) {
        wager *= 3;
        bettor = seat;
        push(seat, 'raise', wager, stage);
        pot += wager;
      } else if (u < 0.75) {
        push(seat, 'call', wager, stage);
        pot += wager;
      } else {
        push(seat, 'fold', 0, stage);
        live.delete(seat);
      }
    }
    // those who acted before the last wager answer it once
    if (bettor >= 0)
      for (const seat of [0, 1, 2]) {
        if (!live.has(seat) || seat >= bettor) continue;
        if (r() < 0.6) {
          push(seat, 'call', wager, stage);
          pot += wager;
        } else {
          push(seat, 'fold', 0, stage);
          live.delete(seat);
        }
      }
  }
  const reachedRiver = actions.some((a) => a.stage === 'river');
  const showdown =
    reachedRiver && live.size >= 2
      ? [...live].map((seat) => ({
          user_id: seats[seat]!,
          mucked: false,
          hand_name: r() < 0.5 ? 'Flush' : 'One Pair',
        }))
      : null;
  return {
    index,
    game,
    table,
    number: 1_000_000 + index,
    uuid: id('c', index + 1),
    players: seats,
    hasHuman: withPerson,
    lightning: game.lightningSecondTable && second,
    actions,
    showdown,
    endMs: t,
  };
}
const HANDS: Hand[] = Array.from({ length: N }, (_, i) => makeHand(i));

const domainOf = (h: Hand) => ({
  version: 1 as const,
  speed: (h.lightning ? 'lightning' : 'table') as 'lightning' | 'table',
  ante: 'none' as const,
});

/**
 * Each player's pooled exact row after each hand, as the accepted-hand database learner writes it and every worker
 * receives it with the hand (the SHARED record: the same on every worker; the style read needs it to be supported).
 */
const LONG_DECAY = Math.pow(0.5, 1 / 120);
const PROFILES: unknown[][] = (() => {
  const rows = new Map<string, Map<string, ExploitCounters>>();
  const long = new Map<string, { lHands: number; lVpip: number; lPfr: number }>();
  const counted = new Map<string, number>();
  return HANDS.map((h) => {
    const incs = exploitHandIncrements(h.actions as never);
    const out: unknown[] = [];
    for (const userId of h.players) {
      const inc = incs.get(userId);
      const context = `${h.game.variant}|${h.game.mode}|${userId}`;
      if (inc) {
        const own = rows.get(context) ?? new Map<string, ExploitCounters>();
        rows.set(context, own);
        observeExploitRow(own, userId, inc, 1_000_000, true);
        const l = long.get(context) ?? { lHands: 0, lVpip: 0, lPfr: 0 };
        l.lHands = l.lHands * LONG_DECAY + inc.hands;
        l.lVpip = l.lVpip * LONG_DECAY + inc.vpip;
        l.lPfr = l.lPfr * LONG_DECAY + inc.pfr;
        long.set(context, l);
        counted.set(context, (counted.get(context) ?? 0) + 1);
      }
      const row = rows.get(context)?.get(userId) ?? freshExploitCounters();
      out.push({
        public_memory_domain: domainOf(h),
        user_id: userId,
        variant: h.game.variant,
        mode: h.game.mode,
        size: 'short',
        observed_hands: counted.get(context) ?? 0,
        initialized: true,
        counters: Object.fromEntries(EXPLOIT_COUNTER_FIELDS.map((f) => [f, row[f]])),
        long_counters: { ...(long.get(context) ?? { lHands: 0, lVpip: 0, lPfr: 0 }) },
      });
    }
    return out;
  });
})();

/** The completed hand as the accepted-hand path sends it to every worker. */
function completion(h: Hand): ObserveCompletedHandRequest {
  return {
    type: 'OBSERVE_COMPLETED_HAND',
    requestId: h.index + 1,
    generation: h.number,
    fence: `${h.table}:${h.number}:${lease}:observe`,
    handKey: `${h.table}:${h.number}`,
    committedHandId: h.uuid,
    publicMemoryDomain: domainOf(h),
    styleMemoryMode: h.game.mode,
    styleHasHuman: h.hasHuman,
    actions: structuredClone(h.actions),
    bigBlind: 2,
    showdown: h.showdown ? structuredClone(h.showdown) : null,
    riverCallContext: { variant: h.game.variant, boardCount: 1 },
    scope: readScopeOf(h.game.variant, h.players.length),
    durableOpponentProfiles: structuredClone(PROFILES[h.index]),
    // the accepted hand's bound observer contexts (the pooled exact rows ride on them)
    observerParticipants: {
      version: 1,
      handKey: `${h.table}:${h.number}:${lease}`,
      status: 'bound',
      contexts: [
        {
          version: 2,
          publicMemoryDomain: domainOf(h),
          observerId: h.players[2]!,
          variant: h.game.variant,
          format: h.game.mode === 'cash' ? 'cash' : 'mtt',
          dealtCount: h.players.length,
        },
      ],
    },
  } as never;
}

/** The same hand as its hand_history row, with the columns the boot reads select. */
function row(h: Hand): HumanHandRow & { has_human: boolean } {
  return {
    id: h.uuid,
    created_at: new Date(h.endMs + 400).toISOString().replace('Z', '+00:00'),
    table_id: h.table,
    hand_number: h.number,
    tournament_id: h.game.mode === 'tournament' ? id('d', 1) : null,
    game_variant: h.game.variant,
    players: h.players.map((userId, seat) => ({ userId, seat: seat + 1 })),
    actions: structuredClone(h.actions),
    winners: [],
    big_blind: 2,
    showdown: h.showdown ? structuredClone(h.showdown) : null,
    horse_exploit_dealt_count: h.players.length,
    public_memory_domain: domainOf(h),
    hole_cards: null,
    community_cards: null,
    community_cards2: null,
    bomb_pot: null,
    has_human: h.hasHuman,
  };
}

/** hand_history as the two boot reads see it (newest first, pages, the has_human filter and the upper time bound). */
function source(rows: Array<HumanHandRow & { has_human: boolean }>): void {
  const newestFirst = [...rows].sort((a, b) =>
    a.created_at === b.created_at
      ? b.id.localeCompare(a.id)
      : b.created_at.localeCompare(a.created_at)
  );
  mock.from.mockImplementation(() => {
    const q: { human: boolean; limit: number; cursor: string | null; through: string | null } = {
      human: false,
      limit: 1000,
      cursor: null,
      through: null,
    };
    const builder = {
      select: () => builder,
      eq(column: string, value: unknown) {
        if (column === 'has_human' && value === true) q.human = true;
        return builder;
      },
      gt: () => builder,
      lte(_column: string, value: string) {
        q.through = value;
        return builder;
      },
      order: () => builder,
      limit(value: number) {
        q.limit = value;
        return builder;
      },
      or(value: string) {
        q.cursor = value;
        return builder;
      },
      then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
        let pool = newestFirst.filter(
          (r) =>
            (!q.human || r.has_human) &&
            (!q.through || Date.parse(r.created_at) <= Date.parse(q.through))
        );
        if (q.cursor) {
          const at = /created_at\.lt\.([^,]+),/.exec(q.cursor)![1]!;
          pool = pool.filter((r) => r.created_at < at);
        }
        return Promise.resolve({ data: pool.slice(0, q.limit), error: null }).then(resolve, reject);
      },
    };
    return builder;
  });
}

// ── decision nodes ────────────────────────────────────────────────────────────────────────────────────────────
interface Node {
  name: string;
  game: Game;
  at: number;
  facingBet: boolean;
  requestId: number;
}
const NODES: Node[] = [];
for (const at of [FIRST_NODES_AT, SECOND_NODES_AT])
  for (const game of GAMES)
    for (const facingBet of [false, true])
      NODES.push({
        name: `${game.variant} ${game.mode} ${facingBet ? 'facing a flop bet' : 'checked to'} after ${at} hands`,
        game,
        at,
        facingBet,
        requestId: 5000 + NODES.length,
      });

const PRODUCTION_ON: Record<string, boolean> = Object.fromEntries(
  OPTION_SWITCH_RELEASE_DEFAULT_ON.map((name) => [name, true])
);
const CARDS = [
  { rank: 'A', suit: 'hearts' },
  { rank: 'K', suit: 'hearts' },
  { rank: 'Q', suit: 'diamonds' },
  { rank: 'J', suit: 'diamonds' },
  { rank: 'T', suit: 'clubs' },
  { rank: '9', suit: 'clubs' },
] as const;

/** The hero (a Horse who never plays a fixture hand) decides on the flop of a new hand at the game's SECOND table. */
function nodeRequest(node: Node, on: boolean, stack = 194): FastHorseDecisionRequest {
  const request = decisionRequest();
  const { game } = node;
  const table = game.tables[1];
  const hero = id('e', GAMES.indexOf(game) + 1);
  const other = game.regulars[0]!;
  const seats = [hero, game.mover, other];
  const t = T0 + node.at * 60_000 - 30_000;
  const number = 2_000_000 + node.requestId;
  const rules = horseVariantRulesFor(game.variant);
  const base = { ...request.player, cards: [] as never[], stack, bet: 0, totalInvested: 6 };
  const history: NonNullable<FastHorseDecisionRequest['gameState']['actionHistory']> = [
    { seat: 2, userId: game.mover, action: 'raise', amount: 6, stage: 'preflop', timestamp: t },
    { seat: 3, userId: other, action: 'call', amount: 6, stage: 'preflop', timestamp: t + 1 },
    { seat: 1, userId: hero, action: 'call', amount: 6, stage: 'preflop', timestamp: t + 2 },
  ].map((a) => ({ ...a, isFullRaise: a.action === 'raise' ? true : undefined })) as never;
  if (node.facingBet)
    history.push({
      seat: 2,
      userId: game.mover,
      action: 'bet',
      amount: 12,
      stage: 'flop',
      timestamp: t + 3,
      isFullRaise: true,
    } as never);
  else {
    history.push({
      seat: 2,
      userId: game.mover,
      action: 'check',
      amount: 0,
      stage: 'flop',
      timestamp: t + 3,
    } as never);
    history.push({
      seat: 3,
      userId: other,
      action: 'check',
      amount: 0,
      stage: 'flop',
      timestamp: t + 4,
    } as never);
  }
  request.requestId = node.requestId;
  request.generation = number;
  request.fence = `${table}:${number}:1:${lease}:${number}`;
  request.decisionTimeMs = t + 10;
  request.player = {
    ...request.player,
    user_id: hero,
    seat: 1,
    stack,
    cards: CARDS.slice(0, rules.holeCardsDealt) as never,
  };
  request.gameState = {
    ...request.gameState,
    heroSeat: 1,
    currentPlayerSeat: 1,
    players: seats.map((user_id, i) => ({
      ...base,
      user_id,
      username: `p${i + 1}`,
      seat: i + 1,
      bet: node.facingBet && i === 1 ? 12 : 0,
    })),
    dealtSeatIds: [1, 2, 3],
    gameVariant: game.variant,
    gameMode: game.mode,
    format: game.mode === 'cash' ? 'cash' : 'mtt',
    ...(game.mode === 'tournament' ? { tournament: { contextStatus: 'complete' } } : {}),
    variantRules: rules,
    bettingStructure: game.variant === 'nlh' ? 'no_limit' : 'pot_limit',
    legalActions: node.facingBet
      ? ['fold', 'call', 'raise', 'all_in']
      : ['fold', 'check', 'bet', 'all_in'],
    toCall: node.facingBet ? 12 : 0,
    currentBet: node.facingBet ? 12 : 0,
    minRaiseTo: node.facingBet ? 24 : 2,
    maxRaiseTo: game.variant === 'nlh' ? stack : Math.min(stack, node.facingBet ? 54 : 18),
    pot: node.facingBet ? 30 : 18,
    contestablePot: node.facingBet ? 30 : 18,
    pots: [{ amount: node.facingBet ? 30 : 18, eligiblePlayers: seats }],
    dealerSeat: 1,
    actionHistory: history,
    // the node sits at the game's second table: Lightning for the game whose second table is
    publicMemoryDomain: {
      version: 1,
      speed: game.lightningSecondTable ? 'lightning' : 'table',
      ante: 'none',
    },
  } as never;
  request.opts = { ...PRODUCTION_ON, ...(on ? { [OPTION]: true } : {}) } as never;
  request.handJournalContext = captureHorseHandJournalContext(request.gameState.actionHistory!);
  request.decisionKey = buildHorseDecisionKey(request);
  return request;
}

interface Outcome {
  /** the mover's style rows the decision reads (the maps in place inside the read view) */
  rows: string;
  /** HorseMind.styleRead of the mover inside the decision's own read view */
  read: string;
  action: string;
  amount: number | null;
  receipts: string[];
}

const rowsOfMover = (maps: Readonly<HorseMindStyleMaps>, game: Game): string => {
  const out: unknown[] = [];
  for (const size of ['hu', 'short', 'full'] as const) {
    const keys = HorseMind.styleEvidenceKeysOf(game.mover, game.variant, game.mode, size)!;
    out.push([
      maps.styleAggression.get(keys.player) ?? null,
      maps.styleSizeShown.get(keys.player) ?? null,
      maps.styleHorseReference.get(keys.reference) ?? null,
      maps.styleAggressionLightning.get(keys.player) ?? null,
      maps.styleSizeShownLightning.get(keys.player) ?? null,
      maps.styleHorseReferenceLightning.get(keys.reference) ?? null,
    ]);
  }
  // bucket order inside a size row is the order the bets came in on the worker's own maps: compare by content
  return JSON.stringify(out, (_k, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as object).sort(([a], [b]) => a.localeCompare(b)))
      : v
  );
};

function decide(bank: HorseObserverReads, node: Node, on: boolean): Outcome {
  const request = nodeRequest(node, on);
  clock = request.decisionTimeMs;
  let rows = '';
  let read = '';
  seedFastRandom(node.requestId * 7 + 1);
  const scoped = withDecisionFireScope(() =>
    bank.run(request, () => {
      rows = rowsOfMover(HorseMind.styleMapsInPlace(), node.game);
      HorseMind.setDecisionScope(
        readScopeOf(node.game.variant, 3),
        node.game.variant,
        node.game.mode
      );
      try {
        const s = HorseMind.styleReadUncounted(node.game.mover);
        read = JSON.stringify({ label: s.label, signals: s.signals, evidence: s.evidence });
      } finally {
        HorseMind.setDecisionScope(null);
      }
      return HorseLogic.decide(
        request.player,
        request.gameState as never,
        request.style,
        request.mods,
        {
          ...(request.opts as object),
          mind: true,
          observeMind: false,
          telemetry: true,
          decisionTimeMs: request.decisionTimeMs,
        } as never
      );
    })
  );
  return {
    rows,
    read,
    action: scoped.value.action,
    amount: scoped.value.amount ?? null,
    receipts: scoped.ruleReceipts.map((r) => r.receipt),
  };
}

type Mutant = 'mirror_files_nothing' | 'boot_seed_skips_horse_only_hands' | 'no_take_back';
/** A floor with one part of the option removed, to prove each assertion below can fail. */
class MutantFloor extends HorseStyleEvidenceFloor {
  private owned = false;
  constructor(private readonly mutant: Mutant) {
    super(() => clock);
  }
  override learn(...args: Parameters<HorseStyleEvidenceFloor['learn']>): boolean {
    this.owned = true;
    try {
      return super.learn(...args);
    } finally {
      this.owned = false;
    }
  }
  override file(...args: Parameters<HorseStyleEvidenceFloor['file']>): boolean {
    // the mirror calls file() itself; the owner path and the seed go through learn()
    if (this.mutant === 'mirror_files_nothing' && !this.owned) return false;
    return super.file(...args);
  }
  override view(...args: Parameters<HorseStyleEvidenceFloor['view']>): StyleEvidenceFloorView {
    if (this.mutant === 'no_take_back') args[3] = Number.POSITIVE_INFINITY;
    return super.view(...args);
  }
}

interface WorkerSpec {
  workers: number;
  shard: number;
  /** null: up from the first hand. A hand index: booted just before it, seeded from the boot reads. */
  bootAt: number | null;
}
interface WorkerRun {
  spec: WorkerSpec;
  floorRows: string;
  outcomes: Outcome[];
  floor: HorseStyleEvidenceFloor;
}
const BOOT_AT = FIRST_NODES_AT - 24;
const SPECS: WorkerSpec[] = [];
for (const bootAt of [null, BOOT_AT])
  for (const workers of [1, 4, 8])
    for (let shard = 0; shard < workers; shard++) SPECS.push({ workers, shard, bootAt });

async function runWorker(spec: WorkerSpec, on: boolean, mutant?: Mutant): Promise<WorkerRun> {
  HorseMind.reset();
  const floor = mutant ? new MutantFloor(mutant) : new HorseStyleEvidenceFloor(() => clock);
  // the floor learns only while the option is switched on (lead-23 ruling: no ungated load)
  const learn = createPersistedMemoryLearner(floor, () => on);
  const bank = new HorseObserverReads(2048, 4096, () => clock).useStyleEvidenceFloor(floor);
  let from = 0;
  if (spec.bootAt !== null) {
    clock = HANDS[spec.bootAt - 1]!.endMs + 1000;
    const rows = HANDS.slice(0, spec.bootAt).map(row);
    source(mutant === 'boot_seed_skips_horse_only_hands' ? rows.filter((r) => r.has_human) : rows);
    await bootExploitReadsAndStyleEvidenceFloor(
      styleEvidenceFloorArming(floor).useSwitchProbe(() => on)
    );
    from = spec.bootAt;
  }
  const outcomes: Outcome[] = [];
  for (let i = from; i <= N; i++) {
    for (const node of NODES) if (node.at === i) outcomes.push(decide(bank, node, on));
    if (i === N) break;
    const h = HANDS[i]!;
    const request = completion(h);
    const owned = horseDecisionShard(request.fence, spec.workers) === spec.shard;
    // an owner learns its hand at once; the mirror hop adds a moment
    clock = h.endMs + (owned ? 5 : 40);
    // as the runtime does: the observer bank accepts the hand (its pooled rows) first, then the long-term memory
    bank.complete(request, () => {});
    learn(request, owned);
  }
  return { spec, floorRows: JSON.stringify(floor.exportRows()), outcomes, floor };
}

const name = (s: WorkerSpec): string =>
  `${s.workers} worker(s), shard ${s.shard}${s.bootAt === null ? '' : ', booted late'}`;
const outcomeKey = (o: Outcome): string => JSON.stringify([o.rows, o.read, o.action, o.amount]);

beforeEach(() => {
  enableBrainTelemetry();
  clock = T0;
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  mock.from.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
  HorseMind.reset();
});

describe('styleEvidenceIsTheSameOnEveryWorker', () => {
  it('B1: the fixture reaches every shard, every game, people and Horse-only hands, and a Lightning table', () => {
    expect(new Set(TABLES.flat().map((t) => horseDecisionShard(`${t}:1`, 8))).size).toBe(8);
    expect(new Set(TABLES.flat().map((t) => horseDecisionShard(`${t}:1`, 4))).size).toBe(4);
    for (const g of GAMES)
      expect(horseDecisionShard(`${g.tables[0]}:1`, 4)).not.toBe(
        horseDecisionShard(`${g.tables[1]}:1`, 4)
      );
    expect(TABLES.flat().length).toBeGreaterThanOrEqual(8);
    expect(HANDS.filter((h) => h.hasHuman).length).toBeGreaterThan(40);
    expect(HANDS.filter((h) => !h.hasHuman).length).toBeGreaterThan(250);
    expect(HANDS.some((h) => h.lightning)).toBe(true);
    expect(NODES.length).toBe(24);
    // the opponent's first hand at the node's table: before the first nodes he never sat at tables[1]
    for (const g of GAMES)
      expect(
        HANDS.some(
          (h) => h.index < FIRST_NODES_AT && h.table === g.tables[1] && h.players.includes(g.mover)
        )
      ).toBe(false);
  });

  it('B1 ON: every worker (1, 4 x 1, 8 x 1, each again booted late) holds the same floor rows and decides every node from the same rows, the same style read, with the same action', async () => {
    const runs: WorkerRun[] = [];
    for (const spec of SPECS) runs.push(await runWorker(spec, true));
    expect(runs.length).toBe(26);
    const reference = runs[0]!;
    // the record is not empty: the mover's rows hold evidence at every node, and the floor holds Lightning rows
    for (const o of reference.outcomes) expect(o.rows).toContain('"aggr"');
    expect(
      Object.keys(JSON.parse(reference.floorRows).styleAggressionLightning).length
    ).toBeGreaterThan(0);
    expect(Object.keys(JSON.parse(reference.floorRows).styleHorseReference).length).toBeGreaterThan(
      0
    );
    const differences: string[] = [];
    for (const run of runs.slice(1)) {
      if (run.floorRows !== reference.floorRows) differences.push(`floor rows: ${name(run.spec)}`);
      run.outcomes.forEach((o, i) => {
        if (outcomeKey(o) !== outcomeKey(reference.outcomes[i]!))
          differences.push(`${NODES[i]!.name}: ${name(run.spec)}`);
      });
    }
    expect(differences).toEqual([]);
    // every decision carried the read receipt and a lag bucket; a worker whose own maps lack the row says so
    for (const run of runs)
      for (const o of run.outcomes) {
        expect(o.receipts).toContain('style_evidence_floor_read');
        expect(o.receipts.filter((r) => r.startsWith('style_evidence_floor_lag_')).length).toBe(1);
      }
    expect(
      runs.some((run) =>
        run.outcomes.some((o) => o.receipts.includes('style_evidence_floor_differs'))
      )
    ).toBe(true);
    // a single always-up worker's own maps hold every hand too: there the floor differs only on boot-era shape
    expect(runs.every((run) => run.floor.shed === 0)).toBe(true);
  }, 240_000);

  it("B1 OFF, the same fixture: today's code path gives different style rows and style reads on different workers (asserted), and no floor receipt", async () => {
    const runs: WorkerRun[] = [];
    for (const spec of SPECS) runs.push(await runWorker(spec, false));
    let rowNodes = 0;
    let readNodes = 0;
    let actionNodes = 0;
    NODES.forEach((_, i) => {
      if (new Set(runs.map((run) => run.outcomes[i]!.rows)).size > 1) rowNodes++;
      if (new Set(runs.map((run) => run.outcomes[i]!.read)).size > 1) readNodes++;
      if (
        new Set(
          runs.map((run) => JSON.stringify([run.outcomes[i]!.action, run.outcomes[i]!.amount]))
        ).size > 1
      )
        actionNodes++;
    });
    // printed for the lane log: how many of the 24 nodes differ between workers with the option off
    console.log(
      `[styleEvidenceIsTheSameOnEveryWorker] option OFF: nodes whose rows differ ${rowNodes}/24, style read ${readNodes}/24, action ${actionNodes}/24`
    );
    expect(rowNodes).toBeGreaterThanOrEqual(12);
    expect(readNodes).toBeGreaterThanOrEqual(1);
    for (const run of runs)
      for (const o of run.outcomes)
        expect(o.receipts.filter((r) => r.startsWith('style_evidence_floor_'))).toEqual([]);
    // off, the floor is still learned (memory only) and identical everywhere: it is simply not read
    expect(new Set(runs.map((run) => run.floorRows)).size).toBe(1);
  }, 240_000);

  it('B1 mutants: without the mirror filing, or with a boot seed that skips Horse-only hands, the ON law fails', async () => {
    const reference = await runWorker({ workers: 1, shard: 0, bootAt: null }, true);
    const key = (run: WorkerRun) => JSON.stringify([run.floorRows, run.outcomes.map(outcomeKey)]);
    const noMirror = await runWorker(
      { workers: 4, shard: 1, bootAt: null },
      true,
      'mirror_files_nothing'
    );
    expect(key(noMirror)).not.toBe(key(reference));
    expect(noMirror.outcomes.some((o, i) => o.rows !== reference.outcomes[i]!.rows)).toBe(true);
    const noHorseSeed = await runWorker(
      { workers: 4, shard: 1, bootAt: BOOT_AT },
      true,
      'boot_seed_skips_horse_only_hands'
    );
    expect(key(noHorseSeed)).not.toBe(key(reference));
    expect(noHorseSeed.outcomes.some((o, i) => o.rows !== reference.outcomes[i]!.rows)).toBe(true);
    // and the unmutated late-booted shard does equal it (the mutants, not the harness, made the difference)
    const sound = await runWorker({ workers: 4, shard: 1, bootAt: BOOT_AT }, true);
    expect(key(sound)).toBe(key(reference));
  }, 240_000);

  it('B2: a hand in the boot read and then owned, then mirrored, mirrored before the seed, or delivered twice is counted once', async () => {
    const some = HANDS.slice(0, 60);
    const once = new HorseStyleEvidenceFloor(() => clock);
    const learnOnce = createPersistedMemoryLearner(once, () => true);
    HorseMind.reset();
    for (const h of some) learnOnce(completion(h), true);
    const expected = JSON.stringify(once.exportRows());
    expect(expected).toContain('"aggr"');

    const boot = async (floor: HorseStyleEvidenceFloor) => {
      clock = some[some.length - 1]!.endMs + 1000;
      source(some.map(row));
      await bootExploitReadsAndStyleEvidenceFloor(
        styleEvidenceFloorArming(floor).useSwitchProbe(() => true)
      );
    };
    // (a) in the boot read (both reads: hands with a person are in each), then owned
    HorseMind.reset();
    const a = new HorseStyleEvidenceFloor(() => clock);
    await boot(a);
    expect(JSON.stringify(a.exportRows())).toBe(expected);
    const learnA = createPersistedMemoryLearner(a, () => true);
    for (const h of some) learnA(completion(h), true);
    expect(JSON.stringify(a.exportRows())).toBe(expected);
    expect(a.stats().duplicate).toBeGreaterThanOrEqual(some.length);
    // (b) in the boot read, then mirrored
    HorseMind.reset();
    const b = new HorseStyleEvidenceFloor(() => clock);
    await boot(b);
    const learnB = createPersistedMemoryLearner(b, () => true);
    for (const h of some) learnB(completion(h), false);
    expect(JSON.stringify(b.exportRows())).toBe(expected);
    // (c) mirrored BEFORE the seed, and also in the boot read
    HorseMind.reset();
    const c = new HorseStyleEvidenceFloor(() => clock);
    const learnC = createPersistedMemoryLearner(c, () => true);
    for (const h of some.slice(40)) learnC(completion(h), false);
    await boot(c);
    expect(JSON.stringify(c.exportRows())).toBe(expected);
    // (d) delivered twice: owned twice, mirrored twice, owned then mirrored, mirrored then owned
    HorseMind.reset();
    const d = new HorseStyleEvidenceFloor(() => clock);
    const learnD = createPersistedMemoryLearner(d, () => true);
    some.forEach((h, i) => {
      const first = i % 2 === 0;
      const second = i % 4 < 2;
      learnD(completion(h), first);
      learnD(completion(h), second);
    });
    expect(JSON.stringify(d.exportRows())).toBe(expected);
    // the control: a floor that files the same hands under fresh keys DOES double (the assertion can fail)
    const doubled = new HorseStyleEvidenceFloor(() => clock);
    for (const h of some) {
      const hand = styleEvidenceHandOfRow(row(h), h.hasHuman)!;
      doubled.learn(hand, false);
      doubled.learn({ ...hand, handKey: `${hand.handKey}:again` }, false);
    }
    expect(JSON.stringify(doubled.exportRows())).not.toBe(expected);
  }, 120_000);

  it('B3: a decision replayed after later hands were learned (owned and mirrored) reads the same rows and acts the same; without the take-back it does not', async () => {
    for (const mutant of [undefined, 'no_take_back'] as const) {
      HorseMind.reset();
      const floor = mutant ? new MutantFloor(mutant) : new HorseStyleEvidenceFloor(() => clock);
      const learn = createPersistedMemoryLearner(floor, () => true);
      const bank = new HorseObserverReads(2048, 4096, () => clock).useStyleEvidenceFloor(floor);
      const spec = { workers: 4, shard: 2 };
      const feed = (from: number, to: number, pooledRows: boolean) => {
        for (const h of HANDS.slice(from, to)) {
          const request = completion(h);
          clock = h.endMs + 20;
          if (pooledRows) bank.complete(request, () => {});
          learn(request, horseDecisionShard(request.fence, spec.workers) === spec.shard);
        }
      };
      feed(0, FIRST_NODES_AT, true);
      const nodes = NODES.filter((n) => n.at === FIRST_NODES_AT);
      const before = nodes.map((n) => decide(bank, n, true));
      // 120 later hands, the mover in most of them, owned and mirrored. Only the long-term memory and the floor
      // learn them here: the bank's pooled exact rows have their own as-of rule (a row accepted after a decision's
      // time is not served to it), which is not this option's, so they are left as they stood at the decision.
      feed(FIRST_NODES_AT, FIRST_NODES_AT + 120, false);
      const after = nodes.map((n) => decide(bank, n, true));
      const same = before.every((o, i) => outcomeKey(o) === outcomeKey(after[i]!));
      const rowsSame = before.every((o, i) => o.rows === after[i]!.rows);
      if (mutant) {
        expect(rowsSame).toBe(false);
      } else {
        expect(rowsSame).toBe(true);
        expect(same).toBe(true);
        // and a decision at the later time does read the later hands
        const later = decide(
          bank,
          { ...nodes[0]!, at: FIRST_NODES_AT + 120, requestId: 9001 },
          true
        );
        expect(later.rows).not.toBe(before[0]!.rows);
      }
    }
  }, 120_000);

  it('B4: the floor at its caps (rows, journal, hand keys) stays within 24 MB of heap', () => {
    v8.setFlagsFromString('--expose-gc');
    const gc = vm.runInNewContext('gc') as () => void;
    const players = Array.from({ length: STYLE_EVIDENCE_FLOOR_MAX_ROWS + 512 }, (_, i) =>
      id('f', i + 1)
    );
    const aggression = () => ({
      flop: { aggr: 1, passive: 1, raiseOpps: 1, raises: 0 },
      turn: { aggr: 0, passive: 1, raiseOpps: 1, raises: 0 },
      river: { aggr: 1, passive: 0, raiseOpps: 0, raises: 0 },
    });
    gc();
    const before = process.memoryUsage().heapUsed;
    const floor = new HorseStyleEvidenceFloor(() => clock);
    const hands = STYLE_EVIDENCE_FLOOR_HAND_KEYS + 1024;
    for (let n = 0; n < hands; n++) {
      // a nine-handed Lightning hand with a person: every map gets a row for every player
      const scratch = HorseMind.createStyleMaps();
      for (let k = 0; k < 9; k++) {
        const keys = HorseMind.styleEvidenceKeysOf(
          players[(n * 9 + k) % players.length]!,
          'nlh',
          'tournament',
          'full'
        )!;
        scratch.styleAggression.set(keys.player, aggression());
        scratch.styleAggressionLightning.set(keys.player, aggression());
        scratch.styleSizeShown.set(keys.player, { large: { bets: 1, shown: 1, strong: 0 } });
        scratch.styleSizeShownLightning.set(keys.player, {
          large: { bets: 1, shown: 1, strong: 0 },
        });
        scratch.styleHorseReference.set(keys.reference, aggression());
        scratch.styleHorseReferenceLightning.set(keys.reference, aggression());
      }
      expect(floor.file(`${id('7', n % 500)}:${1_000_000 + n}`, T0 + n * 1000, scratch, true)).toBe(
        true
      );
    }
    gc();
    const heldMb = (process.memoryUsage().heapUsed - before) / (1024 * 1024);
    const stats = floor.stats();
    // at every cap, and past the row cap (sheds counted)
    expect(stats.journal).toBe(STYLE_EVIDENCE_FLOOR_JOURNAL_HANDS);
    expect(stats.handKeys).toBe(STYLE_EVIDENCE_FLOOR_HAND_KEYS);
    expect(stats.rows).toBe(4 * STYLE_EVIDENCE_FLOOR_MAX_ROWS + 2);
    expect(stats.shed).toBeGreaterThan(0);
    console.log(
      `[styleEvidenceIsTheSameOnEveryWorker] floor at its caps: ${heldMb.toFixed(1)} MB heap (${stats.rows} rows, ${stats.journal} journal hands, ${stats.handKeys} hand keys)`
    );
    expect(heldMb).toBeLessThanOrEqual(24);
    // the floor is still usable (keeps the object alive through the measurement)
    expect(floor.view([players[0]!], 'nlh', 'tournament', T0 + hands * 1000).asOfComplete).toBe(
      true
    );
  }, 120_000);

  it('B4: seeding the floor from both boot reads at their caps (24,000 hands) takes a small part of the 30 s budget, and a read past the budget stops and is counted', async () => {
    HorseMind.reset();
    const rows: Array<HumanHandRow & { has_human: boolean }> = [];
    for (let n = 0; n < 12_000; n++) {
      const h = HANDS[n % N]!;
      const r = row(h);
      rows.push({
        ...r,
        id: id('9', n + 1),
        hand_number: 3_000_000 + n,
        created_at: new Date(T0 + n * 1000).toISOString().replace('Z', '+00:00'),
        has_human: true,
      });
    }
    clock = T0 + 13_000_000;
    source(rows);
    const floor = new HorseStyleEvidenceFloor(() => clock);
    const started = performance.now();
    // the first read's rows (hands with a person) seeded as the boot does, then the added read of the same size
    for (const r of rows) {
      const hand = styleEvidenceHandOfRow(
        { ...r, hand_number: Number(r.hand_number) + 100_000 },
        true
      );
      if (hand) floor.learn(hand, false);
    }
    const out = await seedStyleEvidenceFromFloorHands(
      (hand) => floor.learn(hand, false),
      clock,
      STYLE_EVIDENCE_SEED_BUDGET_MS,
      () => performance.now()
    );
    const elapsed = performance.now() - started;
    expect(out).toMatchObject({ read: 12_000, filed: 12_000, pages: 12, stopped: null });
    expect(floor.stats().seeded).toBe(24_000);
    console.log(
      `[styleEvidenceIsTheSameOnEveryWorker] seed of 24,000 boot hands (compute only): ${Math.round(elapsed)} ms`
    );
    // a hang ceiling (the budget itself), never a tight bound: the compute is a few seconds
    expect(elapsed).toBeLessThan(STYLE_EVIDENCE_SEED_BUDGET_MS);
    // a read that runs past its budget stops between pages and seeds what it read
    let fake = 0;
    const slow = await seedStyleEvidenceFromFloorHands(
      () => true,
      clock,
      STYLE_EVIDENCE_SEED_BUDGET_MS,
      () => (fake += 11_000)
    );
    expect(slow.stopped).toBe('budget');
    expect(slow.read).toBeGreaterThan(0);
    expect(slow.read).toBeLessThan(12_000);
  }, 120_000);

  it('B5: over 504 decision nodes (every game, checked to and facing a bet, stacks from 20 to 1,500 big blinds) a decision with styleEvidenceIsTheSameOnEveryWorker on costs at most 1.10 times the same decision with it off', () => {
    HorseMind.reset();
    const floor = new HorseStyleEvidenceFloor(() => clock);
    const learn = createPersistedMemoryLearner(floor, () => true);
    const bank = new HorseObserverReads(2048, 4096, () => clock).useStyleEvidenceFloor(floor);
    for (const h of HANDS.slice(0, SECOND_NODES_AT)) {
      const request = completion(h);
      clock = h.endMs + 20;
      bank.complete(request, () => {});
      learn(request, horseDecisionShard(request.fence, 4) === 1);
    }
    const nodes = NODES.filter((n) => n.at === SECOND_NODES_AT);
    const stacks = Array.from({ length: 42 }, (_, k) => Math.round(40 * Math.pow(75, k / 41)));
    const build = (on: boolean): FastHorseDecisionRequest[] =>
      stacks.flatMap((stack, k) =>
        nodes.map((node, j) => nodeRequest({ ...node, requestId: 20_000 + k * 100 + j }, on, stack))
      );
    const on = build(true);
    const off = build(false);
    expect(on.length).toBe(504);
    expect(Math.max(...stacks) / 2).toBeGreaterThanOrEqual(1500);
    clock = on[0]!.decisionTimeMs;
    const actions = (requests: FastHorseDecisionRequest[]) => (): string[] =>
      requests.map((request) => {
        seedFastRandom(request.requestId);
        const d = bank.run(request, () =>
          HorseLogic.decide(
            request.player,
            request.gameState as never,
            request.style,
            request.mods,
            {
              ...(request.opts as object),
              mind: true,
              observeMind: false,
              decisionTimeMs: request.decisionTimeMs,
            } as never
          )
        );
        return `${d.action}:${d.amount ?? ''}`;
      });
    const cost = measureRelativeCost(actions(on), actions(off), { warmupRounds: 2, rounds: 9 });
    console.log(
      `[styleEvidenceIsTheSameOnEveryWorker] cost of 504 decisions: on ${cost.subjectMs.toFixed(1)} ms, off ${cost.referenceMs.toFixed(1)} ms, ratio ${cost.ratio.toFixed(3)}`
    );
    expect(cost.ratio).toBeLessThanOrEqual(1.1);
  }, 600_000);

  it("the worker runtime carries the option from the live switch into the read view: switched on, the decision reads the floor rows and its record carries the receipts; switched off, the worker's own maps and no receipt", async () => {
    for (const state of ['on', 'off'] as const) {
      HorseMind.reset();
      const floor = new HorseStyleEvidenceFloor(() => clock);
      const arming = styleEvidenceFloorArming(floor);
      const seen: Array<{ option: unknown; rows: string }> = [];
      const node = NODES.find(
        (n) => n.at === FIRST_NODES_AT && n.game.variant === 'plo4' && !n.facingBet
      )!;
      const h = workerHarness({
        now: () => clock,
        // this worker owns no fixture table: every hand reaches it through the mirror
        ownsCompletedHand: () => false,
        learnPersistedMemory: createPersistedMemoryLearner(floor, () => arming.armed),
        styleEvidenceArming: arming,
        optionSwitch: new OptionSwitchHolder(
          optionSwitchSourceFromStates({ [OPTION]: state }),
          () => {}
        ),
        decide: (player, gs, style, mods, opts) => {
          seen.push({
            option: (opts as Record<string, unknown> | undefined)?.[OPTION],
            rows: rowsOfMover(HorseMind.styleMapsInPlace(), node.game),
          });
          return HorseLogic.decide(player, gs, style, mods, { ...opts, observeMind: false });
        },
      });
      (
        h.runtime as unknown as { observerReads: HorseObserverReads }
      ).observerReads.useStyleEvidenceFloor(floor);
      await h.runtime.start();
      for (const hand of HANDS.slice(0, FIRST_NODES_AT)) {
        clock = hand.endMs + 40;
        h.runtime.receive(completion(hand));
        await h.runtime.drain();
      }
      // switched on the floor learned every hand; switched off it learned nothing and holds nothing (exactly main)
      if (state === 'on') expect(floor.stats().filed).toBe(FIRST_NODES_AT);
      else
        expect(floor.stats()).toEqual({
          filed: 0,
          duplicate: 0,
          seeded: 0,
          shed: 0,
          rows: 0,
          journal: 0,
          handKeys: 0,
        });
      const request = nodeRequest(node, false);
      clock = request.decisionTimeMs;
      await h.fast(request);
      await h.close();
      expect(seen.length).toBe(1);
      const record = JSON.stringify(h.captures);
      if (state === 'on') {
        expect(seen[0]!.option).toBe(true);
        expect(seen[0]!.rows).toContain('"aggr"');
        expect(record).toContain('style_evidence_floor_read');
        expect(record).toContain('style_evidence_floor_differs');
        expect(record).toContain('style_evidence_floor_lag_under_1s');
      } else {
        expect(seen[0]!.option).not.toBe(true);
        expect(seen[0]!.rows).not.toContain('"aggr"');
        expect(record).not.toContain('style_evidence_floor_');
      }
    }
  }, 120_000);

  it('NO UNGATED LOAD (lead-23 ruling 2026-12-18): off, the learner files nothing; armed after READY the seed runs then and the read view skips the floor until it is done; switched off the floor is cleared', async () => {
    HorseMind.reset();
    const floor = new HorseStyleEvidenceFloor(() => clock);
    let release: () => void = () => {};
    let seeds = 0;
    const notes: string[] = [];
    const arming = new StyleEvidenceFloorArming(
      floor,
      (learn) => {
        seeds++;
        for (const h of HANDS.slice(0, 24)) {
          const hand = styleEvidenceHandOfRow(row(h), h.hasHuman);
          if (hand) learn(hand);
        }
        return new Promise<void>((resolve) => (release = resolve));
      },
      () => notes.push('style_evidence_floor_armed_after_ready')
    );
    const learn = createPersistedMemoryLearner(floor, () => arming.armed);
    // the boot with the switch off: main's boot, nothing seeded
    arming.useSwitchProbe(() => false);
    expect(arming.peek()).toBe(false);
    arming.bootFinished();
    for (const h of HANDS.slice(24, 48)) {
      clock = h.endMs + 40;
      learn(completion(h), horseDecisionShard(completion(h).fence, 4) === 0);
    }
    expect(floor.stats()).toEqual({
      filed: 0,
      duplicate: 0,
      seeded: 0,
      shed: 0,
      rows: 0,
      journal: 0,
      handKeys: 0,
    });
    expect(seeds).toBe(0);
    // switched on after READY: the seed starts at once, the floor is marked seeding until it settles
    arming.set(true);
    expect(seeds).toBe(1);
    expect(notes).toEqual(['style_evidence_floor_armed_after_ready']);
    expect(floor.seeding).toBe(true);
    const bank = new HorseObserverReads(2048, 4096, () => clock).useStyleEvidenceFloor(floor);
    const node = NODES.find((n) => n.at === FIRST_NODES_AT && n.game.variant === 'nlh')!;
    const during = decide(bank, node, true);
    expect(bank.takeStyleEvidenceFloorNote()?.unavailable ?? true).toBe(true);
    expect(floor.stats().seeded).toBeGreaterThan(0);
    release();
    await new Promise((r) => setImmediate(r));
    expect(floor.seeding).toBe(false);
    const filedBefore = floor.stats().filed;
    const h = HANDS[48]!;
    clock = h.endMs + 40;
    learn(completion(h), true);
    expect(floor.stats().filed).toBe(filedBefore + 1);
    void during;
    // switched off: disarmed, cleared; the learner files nothing again
    arming.set(false);
    expect(floor.stats()).toEqual({
      filed: 0,
      duplicate: 0,
      seeded: 0,
      shed: 0,
      rows: 0,
      journal: 0,
      handKeys: 0,
    });
    const h2 = HANDS[49]!;
    learn(completion(h2), true);
    expect(floor.stats().handKeys).toBe(0);
    // armed again: seeded again
    arming.set(true);
    expect(seeds).toBe(2);
  });

  it('B4 static: the floor awaits nothing, reads no database and sets no timer, and only the completed-hand path, the boot and the observer read view reach it', () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
    const code = (file: string): string =>
      readFileSync(join(src, file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
    const floorCode = code('engine/horseDecision/styleEvidenceFloor.ts');
    for (const banned of [
      /\bawait\b/,
      /\basync\b/,
      /\bPromise\b/,
      /\bsetTimeout\b/,
      /\bsetInterval\b/,
      /\bsetImmediate\b/,
      /supabase/i,
      /\bfetch\(/,
      /isHorse|is_horse|humanUserIds|has_human/,
    ])
      expect(floorCode).not.toMatch(banned);
    // the arming starts the injected seed and settles on its promise; it reads nothing and sets no timer itself
    const armingCode = code('engine/horseDecision/styleEvidenceFloorArming.ts');
    for (const banned of [
      /\bsetTimeout\b/,
      /\bsetInterval\b/,
      /\bsetImmediate\b/,
      /supabase/i,
      /\bfetch\(/,
      /isHorse|is_horse|humanUserIds|has_human/,
    ])
      expect(armingCode).not.toMatch(banned);
    // the observer read view is synchronous: the option's block sits in run(), which returns T, never a promise
    const reads = code('engine/horseDecision/observerReads.ts');
    const run = reads.slice(reads.indexOf('  run<T>('), reads.indexOf('  receipt(request'));
    expect(run).toContain('this.styleEvidenceFloor.view(');
    expect(run).not.toMatch(/\bawait\b/);
    // who imports the floor: nothing on the seat path (seating, table moves, the HUD store) does
    const importers: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) {
          if (entry !== 'node_modules') walk(path);
        } else if (/\.ts$/.test(entry) && !/\.test\.ts$/.test(entry)) {
          if (/from '[^']*styleEvidenceFloor\.js'/.test(readFileSync(path, 'utf8')))
            importers.push(relative(src, path).split('\\').join('/'));
        }
      }
    };
    walk(src);
    expect(importers.sort()).toEqual([
      // the grade replay's arms (offline; never loaded by the engine)
      'benchmark/ReplayStyleEvidenceArms.ts',
      'engine/HorseLogic.ts',
      'engine/horseDecision/observerReads.ts',
      // the arming (lead-23 ruling 2026-12-18: the floor learns and is seeded only while switched on)
      'engine/horseDecision/styleEvidenceFloorArming.ts',
      'engine/horseDecision/workerRuntime.ts',
      'services/HorseExploitHydrator.ts',
    ]);
    // HorseLogic takes only the receipt mark; the hydrator only the hand type
    expect(code('engine/HorseLogic.ts')).toMatch(
      /import \{ takeStyleEvidenceFloorRead \} from '\.\/horseDecision\/styleEvidenceFloor\.js';/
    );
    expect(code('services/HorseExploitHydrator.ts')).toMatch(
      /import type \{ StyleEvidenceHand \} from '\.\.\/engine\/horseDecision\/styleEvidenceFloor\.js';/
    );
  });
});
