/**
 * LAW: A TOURNAMENT DECISION RECORDS THE CONTEXT IT READ (record field `tc`; 2026-12-25, PLO lead-26 worker tc40).
 * RECORD ONLY: no Horse decision reads the field.
 *
 * The defect: the tournament projection a live decision is handed (payout curve, field stacks, feed stacks, average
 * stack, next blinds, level clock, pools, status and issues) was in no record, so no replay could rebuild it
 * (docs/horse-root-causes.d/a-replayed-tournament-decision-has-no-payout-curve-or-field-stacks.md: replayed PLO
 * tournament decisions before the flop +5.3% +/- 0.9 against live, n 882).
 *
 * What is held here, on the REAL table engine (a real ServerTableEngine deals a real hand and schedules a real Horse
 * decision; the request it hands the decision worker is captured):
 *   A  every field of the projection is classed: stored in the block, stored in the decision part, or named as not
 *      recorded with its reason. A field added to the projection and not classed fails the type check and this test.
 *   B  the record of that request, taken through the entry, the hand's row, the JSON the database stores and the
 *      reader's resolve, rebuilds the projection the decision read: every field, the M state included, equal.
 *      Held for a complete context, a hand played into a break (incomplete, paused clock), a hand one level behind
 *      the published level, and a 419-player knockout field with heads at other tables.
 *   C  the table engine takes the record from the game state it hands the worker, after the decision key is built,
 *      and hands it to the hand's record list; nothing else reads it.
 *   D  a record holds no id and nothing that reads as a card; what is past a cap is counted and the rebuilt context
 *      says it is not exact.
 *   E  (sat29, 2026-12-26) ONE CHAIN, REAL PRODUCERS: the service's own deriveContext (a satellite row, players holding
 *      an open rebuy prompt and no stack) -> the real table engine's projection -> HorseLogic.satelliteDecisionContext.
 *      The count of open offers reaches the decision, its record and the context completion, and the completion acts
 *      only when the missing stacks are exactly the open offers. No link is a fixture that sets the field by hand.
 *   F  (review29 round 2) every capture above also holds that each key of the delivered projection is in a draw-key
 *      list, so a field assigned after the projection literal cannot move the strategy draw unseen.
 * On the code before the field: there is no `tc` on any entry (B, C fail), and the projection has no record at all.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type { HandController } from './HandController.js';
import {
  satelliteContextOnTheCurrentPool,
  satelliteDecisionContext,
  type HorseGameStateV2,
} from './HorseLogic.js';
import type {
  FastHorseDecisionResult,
  LiveHorseDecisionSnapshot,
} from './horseDecision/protocol.js';
import * as tournamentContext from '../services/TournamentBrainContext.js';
import {
  buildHorseDecisionKey,
  validatedHorsePolicySamplingKey,
} from './horseDecision/protocol.js';
import {
  HORSE_DRAW_KEY_ADDED_TOURNAMENT_FIELDS,
  HORSE_DRAW_KEY_BASELINE_TOURNAMENT_FIELDS,
  HORSE_DRAW_KEY_EXCLUDED_TOURNAMENT_FIELDS,
  HORSE_DRAW_KEY_LIST_TOURNAMENT_FIELDS,
  HORSE_DRAW_KEY_MAP_TOURNAMENT_FIELDS,
  HORSE_DRAW_KEY_SHAPED_TOURNAMENT_FIELDS,
} from './horseDecision/protocol.js';
import {
  horseDecisionRecordEntry,
  horseDecisionRecordRow,
  type HorseDecisionRecordEntry,
} from './HorseDecisionRecord.js';
import {
  HORSE_TOURNAMENT_CONTEXT_BLOCK_FIELDS,
  HORSE_TOURNAMENT_CONTEXT_DECISION_FIELDS,
  HORSE_TOURNAMENT_CONTEXT_NOT_RECORDED,
  HORSE_TOURNAMENT_CONTEXT_OPTIONAL_FIELDS,
  HORSE_TOURNAMENT_CONTEXT_STACKS_MAX,
  HORSE_TOURNAMENT_CONTEXT_STRUCTURED_FIELDS,
  horseTournamentContextFromRecord,
  horseTournamentContextRecordOf,
  resolveHorseTournamentContextRecords,
} from './HorseTournamentContextRecord.js';

const { loadTournamentBlinds, loadSeatedPlayers } = vi.hoisted(() => ({
  loadTournamentBlinds: vi.fn(),
  loadSeatedPlayers: vi.fn(),
}));
const { decideFast } = vi.hoisted(() => ({
  decideFast: vi.fn(
    (_snapshot: LiveHorseDecisionSnapshot, signal: AbortSignal) =>
      new Promise<FastHorseDecisionResult>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('fixture turn retired')), {
          once: true,
        });
      })
  ),
}));
vi.mock('./horseDecision/index.js', async (original) => ({
  ...(await original<typeof import('./horseDecision/index.js')>()),
  getLiveHorseDecisionWorker: () => ({ decideFast }),
}));
vi.mock('../services/supabase/client.js', () => ({
  supabase: {
    from: () => {
      throw new Error('Unexpected database write');
    },
    rpc: () => {
      throw new Error('Unexpected database RPC');
    },
  },
  maintenanceSupabase: {},
}));
vi.mock('../services/supabase.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  loadTournamentBlinds,
  loadSeatedPlayers,
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
import { ServerTableEngine } from './ServerTableEngine.js';

const engines: any[] = [];
/** One fixed wall clock for the file: the cached context's level times are read against it, never against the real time. */
const FIXED_NOW = Date.UTC(2026, 11, 25, 18, 0, 0);
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(FIXED_NOW);
});

/** The event loop turns between two captures, as it does between two turns (tournamentHorseTurnLane.ts). */
const nextPass = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
afterEach(async () => {
  await nextPass();
  for (const engine of engines.splice(0)) {
    engine.cancelHorseDecisionWork();
    engine.running = false;
    (ServerTableEngine as any).releaseCurrentEngine(engine.tableId, engine);
    engine.preciseTimer.dispose();
    engine.engineTelemetry.dispose();
  }
  loadTournamentBlinds.mockReset();
  loadSeatedPlayers.mockReset();
  decideFast.mockClear();
  vi.restoreAllMocks();
});

const TID = 'tournament-context-record';
const levelOne = { small_blind: 10, big_blind: 20, ante: 2 };
const structure = [
  { level: 1, smallBlind: 10, bigBlind: 20, ante: 2, durationMinutes: 10 },
  { level: 2, smallBlind: 20, bigBlind: 40, ante: 4, durationMinutes: 10 },
  { level: 3, smallBlind: 40, bigBlind: 80, ante: 8, durationMinutes: 10 },
];

/** A real table engine with three seated players, dealt through its own configuration and HandController. */
function fixture() {
  const engine = new ServerTableEngine('tournament-context-record-table') as any;
  engines.push(engine);
  expect(engine.claimProcessOwnership()).toBe(true);
  engine.running = true;
  engine.tableInfo = {
    id: engine.tableId,
    game_variant: 'nlh',
    game_type: 'tournament',
    tournament_id: TID,
    max_players: 6,
    ...levelOne,
    ante_enabled: false,
  };
  const seats = [1, 2, 3].map((seat) => ({
    seat_number: seat,
    user_id: 'u' + seat,
    username: 'Player ' + seat,
    occupancy_id: 'occupancy-' + seat,
    stack: 1000,
    seat_id: '00000000-0000-4000-8000-00000000000' + seat,
    seat_joined_at: '2026-09-10T00:00:00.123456Z',
  }));
  engine.seatedPlayers = seats;
  let nextHandNumber = 100;
  engine.takePreparedHandNumber = () => nextHandNumber++;
  engine.bombPotSchedPersistedJson = 'null';
  engine.eventShadowEnabled = false;
  engine.hub = { emitEvent: vi.fn() };
  engine.refreshRakeConfig = async () => {};
  loadSeatedPlayers.mockResolvedValue(seats);
  loadTournamentBlinds.mockResolvedValue({ ...engine.tableInfo });
  const prepared = new Error('hand controller prepared');
  engine.fetchTimeBankExtras = async () => {
    throw prepared;
  };
  async function deal(): Promise<HandController> {
    await expect(engine.dealHand(seats)).rejects.toBe(prepared);
    return engine.handController;
  }
  return { engine, seats, deal };
}

/** A cached context derived by the service's own deriveContext from synthetic source rows (no database read). */
function cachedContext(currentLevel = 0) {
  const now = FIXED_NOW;
  const context = tournamentContext.deriveContext(
    {
      format_contract: 'mtt-v1',
      effective_max_players: 100,
      tournament_type: 'MTT',
      status: 'RUNNING',
      game_type: 'NLH',
      variant: 'freezeout',
      max_players: 100,
      table_size: 6,
      payout_structure: [{ place: 1, percentage: 100 }],
      prize_pool: 100,
      bounty_pool: 0,
      is_pko: false,
      is_bounty: false,
      is_mystery_bounty: false,
      blind_structure: structure,
      current_level: currentLevel,
      level_started_at: new Date(now - 60_000).toISOString(),
      started_at: new Date(now - 120_000).toISOString(),
      late_reg_mins: 0,
      late_reg_levels: 0,
      is_reentry: false,
      max_reentries: 0,
      is_rebuy: false,
      rebuy_levels: 0,
      max_rebuys: 0,
      add_on_available: false,
      addon_period_triggered: false,
      prize_pool_finalized: false,
      on_break: false,
      accelerated_mtt: false,
      big_blind_ante: false,
      authorized_to_register: false,
    },
    3,
    3,
    3000,
    [1000, 1000, 1000],
    [],
    [],
    0,
    {},
    now
  );
  expect(context.contextStatus).toBe('complete');
  const cached: tournamentContext.TournamentBrainContextSnapshot = {
    context,
    status: 'complete',
    issues: [],
    ageMs: 4120,
    contextProvenance: {
      version: 1,
      readAtMs: now,
      status: 'complete',
      issues: [],
      ageMs: 4120,
      source: {
        version: 1,
        tournamentId: TID,
        cacheId: 'aaaaaaaa-0000-4000-8000-000000000001',
        generation: 1,
        readStartedAtMs: now - 10,
        readCompletedAtMs: now,
        contextDigest: createHash('sha256').update(JSON.stringify(context)).digest('hex'),
        contextStatus: 'complete',
        contextIssues: [],
      },
    },
  };
  return cached;
}
function paused() {
  const cached = cachedContext();
  const issues = ['TOURNAMENT_CONTEXT_INCOMPLETE', 'level_timing_paused'];
  cached.context!.onBreak = true;
  cached.context!.contextStatus = 'incomplete';
  cached.context!.contextIssues = [...issues];
  cached.status = 'incomplete';
  cached.issues = [...issues];
  cached.contextProvenance.status = 'incomplete';
  cached.contextProvenance.issues = [...issues];
  return cached;
}
/** `o` without `key` (key order kept). */
const without = <T extends object>(o: T, key: string): T =>
  Object.fromEntries(Object.entries(o).filter(([k]) => k !== key)) as T;
/** The cache snapshot of a context, as the service publishes one. */
function snapshotOf(
  context: tournamentContext.TournamentBrainContext
): tournamentContext.TournamentBrainContextSnapshot {
  const now = FIXED_NOW;
  const status = context.contextStatus;
  const issues = [...context.contextIssues];
  return {
    context,
    status,
    issues,
    ageMs: 4120,
    contextProvenance: {
      version: 1,
      readAtMs: now,
      status,
      issues: [...issues],
      ageMs: 4120,
      source: {
        version: 1,
        tournamentId: TID,
        cacheId: 'aaaaaaaa-0000-4000-8000-000000000002',
        generation: 1,
        readStartedAtMs: now - 10,
        readCompletedAtMs: now,
        contextDigest: createHash('sha256').update(JSON.stringify(context)).digest('hex'),
        contextStatus: status,
        contextIssues: [...issues],
      },
    },
  } as tournamentContext.TournamentBrainContextSnapshot;
}
/** A rebuy satellite before entry closes, on this table's blinds: no frozen award plan yet, a ticket worth 75. */
const rebuySatelliteRow = {
  format_contract: 'mtt-v1',
  effective_max_players: 400,
  tournament_type: 'MTT',
  status: 'RUNNING',
  game_type: 'NLH',
  variant: 'satellite',
  max_players: 400,
  table_size: 6,
  payout_structure: null,
  prize_pool: 31 * 18,
  bounty_pool: 0,
  buy_in_amount: 18,
  buy_in_fee: 2,
  starting_chips: 5000,
  rebuy_cost: 20,
  rebuy_chips: 5000,
  is_pko: false,
  is_bounty: false,
  is_mystery_bounty: false,
  blind_structure: structure,
  current_level: 0,
  level_started_at: new Date(FIXED_NOW - 60_000).toISOString(),
  started_at: new Date(FIXED_NOW - 120_000).toISOString(),
  late_reg_mins: 0,
  late_reg_levels: 0,
  is_reentry: false,
  max_reentries: 0,
  is_rebuy: true,
  rebuy_levels: 3,
  max_rebuys: 2,
  add_on_available: false,
  addon_cost: 0,
  addon_chips: 0,
  addon_levels: 0,
  addon_period_triggered: false,
  addon_period_started_at: null,
  addon_period_ends_at: null,
  prize_pool_finalized: false,
  on_break: false,
  accelerated_mtt: false,
  big_blind_ante: false,
  authorized_to_register: true,
  satellite_seats: 2,
  satellite_target_id: '05d8b904-2264-4627-9bb2-811111016e07',
  satellite_target: null,
};
/**
 * THE REAL PRODUCER of a satellite context with rebuy offers open: the service's own deriveContext, called the way
 * its loader calls it. `playersLeft` counts every stack plus every zero stack whose prompt is open, `stacks` holds the
 * positive stacks only, `openOffers` is the loader's count of open prompts. Nothing on the context is set by hand.
 */
function realSatellite(playersLeft: number, stacks: number, openOffers: number) {
  const live = Array.from({ length: stacks }, (_, i) => 1000 + i * 37);
  const context = tournamentContext.deriveContext(
    rebuySatelliteRow as never,
    playersLeft,
    31,
    live.reduce((sum, v) => sum + v, 0),
    live,
    [],
    [],
    75,
    {},
    FIXED_NOW,
    undefined,
    { pendingRecoveryPlayers: openOffers }
  );
  expect(context.satellite).toBe(true);
  return snapshotOf(context);
}
/** A 419-player progressive knockout field: heads at this table and at others, a long payout curve, entry terms. */
function knockoutField() {
  const cached = cachedContext();
  const c = cached.context!;
  c.entrants = 512;
  c.playersLeft = 419;
  c.spotsPaid = 63;
  c.stacks = [1000, 1000, 1000, ...Array.from({ length: 416 }, (_, i) => 250_000 - i * 577)].sort(
    (a, b) => b - a
  );
  c.avgStackChips = 36_515.5;
  c.medianStackChips = 31_200;
  c.payoutPct = Array.from({ length: 63 }, (_, i) => Math.round((22 - i * 0.33) * 100) / 100);
  c.isPko = true;
  c.bountyFactor = 0.5;
  c.meanBountyCents = 1250;
  c.bountyPoolCents = 523_750;
  c.prizePoolCents = 640_000;
  c.buyInCents = 2500;
  c.startingStackChips = 20_000;
  c.stackByUser = {
    u1: 1000,
    u2: 1000,
    u3: 1000,
    ...Object.fromEntries(Array.from({ length: 416 }, (_, i) => [`other-${i}`, 250_000 - i * 577])),
  };
  c.bountyByUser = {
    u1: 2500,
    u3: 625,
    ...Object.fromEntries(Array.from({ length: 416 }, (_, i) => [`other-${i}`, 1250])),
  };
  return cached;
}

/**
 * The keys of a delivered projection that no draw-key list names (horseDecision/protocol.ts). The
 * source reading of aTournamentFieldNeverMovesTheStrategyDrawUnseen sees the keys the projection LITERAL writes; this
 * sees what the real engine actually handed over, so a field assigned after the literal, or added by another function
 * on the way to the worker, is found too (review29 round 2).
 */
function unlistedDrawKeyFields(tournament: object | undefined): string[] {
  const listed = new Set<string>([
    ...HORSE_DRAW_KEY_EXCLUDED_TOURNAMENT_FIELDS,
    ...HORSE_DRAW_KEY_BASELINE_TOURNAMENT_FIELDS,
    ...Object.keys(HORSE_DRAW_KEY_ADDED_TOURNAMENT_FIELDS),
  ]);
  return Object.keys(tournament ?? {}).filter((k) => !listed.has(k));
}

const oneValue = (v: unknown) => v === null || ['number', 'string', 'boolean'].includes(typeof v);
/** The nested key paths of a value, `*` for every element of a list. */
function nestedPaths(value: unknown, prefix = ''): string[] {
  if (Array.isArray(value)) {
    const inner = value.flatMap((v) => (oneValue(v) ? [] : nestedPaths(v, `${prefix}*.`)));
    return [...new Set([`${prefix}*`, ...inner])];
  }
  if (value && typeof value === 'object')
    return Object.entries(value).flatMap(([k, v]) =>
      oneValue(v) ? [`${prefix}${k}`] : [`${prefix}${k}`, ...nestedPaths(v, `${prefix}${k}.`)]
    );
  return [];
}
/**
 * What is INSIDE the delivered projection's fields and no declaration names (horseDecision/protocol.ts): a nested
 * key of a shaped field, an element of a list that is not one value, a map entry whose id the context the engine read
 * does not hold, or a field that is not one value and has no declaration at all (n08, review31 c). Fields left out of
 * the draw are not read: nothing inside them reaches it.
 */
function undeclaredNestedDrawKeyFields(
  tournament: object | undefined,
  source: tournamentContext.TournamentBrainContext | null | undefined
): string[] {
  const problems: string[] = [];
  const excluded: readonly string[] = HORSE_DRAW_KEY_EXCLUDED_TOURNAMENT_FIELDS;
  const lists: readonly string[] = HORSE_DRAW_KEY_LIST_TOURNAMENT_FIELDS;
  const maps: readonly string[] = HORSE_DRAW_KEY_MAP_TOURNAMENT_FIELDS;
  const from = (source ?? {}) as unknown as Record<string, Record<string, number> | undefined>;
  for (const [field, value] of Object.entries(tournament ?? {})) {
    if (excluded.includes(field) || oneValue(value) || value === undefined) continue;
    if (lists.includes(field)) {
      if (!Array.isArray(value) || !value.every(oneValue))
        problems.push(`${field}: not a list of values`);
    } else if (maps.includes(field)) {
      const known = new Set([
        ...Object.keys(from[field] ?? {}),
        ...(field === 'bountyByUserAfterKnockouts' ? Object.keys(from.bountyByUser ?? {}) : []),
      ]);
      for (const [id, v] of Object.entries(value as object)) {
        if (typeof v !== 'number') problems.push(`${field}.${id}: not a number`);
        if (!known.has(id))
          problems.push(`${field}.${id}: not an id of the context the engine read`);
      }
    } else if (Object.hasOwn(HORSE_DRAW_KEY_SHAPED_TOURNAMENT_FIELDS, field)) {
      const declared = HORSE_DRAW_KEY_SHAPED_TOURNAMENT_FIELDS[field];
      for (const path of nestedPaths(value))
        if (!declared.includes(path)) problems.push(`${field}.${path}: not in the declared shape`);
    } else problems.push(`${field}: holds more than one value and has no declared shape`);
  }
  return problems;
}

/** The request the real engine hands the decision worker for the seat to act. */
async function captured(cached: tournamentContext.TournamentBrainContextSnapshot) {
  const { engine, seats, deal } = fixture();
  engine.getEngineLeaseAuthority = () => ({ verified: true, generation: 'fixture-lease' });
  const hand = await deal();
  hand.start();
  vi.spyOn(tournamentContext, 'getTournamentBrainContextSnapshot').mockReturnValue(cached);
  const state = hand.getState();
  const player = state.players.find((p) => p.seat === state.currentPlayerSeat)!;
  engine.scheduleHorseAction(
    seats.find((p) => p.user_id === player.user_id)!,
    player.seat,
    player,
    state
  );
  expect(decideFast).toHaveBeenCalledOnce();
  const request = decideFast.mock.calls[0]![0] as LiveHorseDecisionSnapshot;
  // every capture of this file: no field of the delivered projection is outside the draw-key lists
  expect(unlistedDrawKeyFields(request.gameState.tournament)).toEqual([]);
  // and nothing INSIDE a field of the draw is outside its declared shape
  expect(undeclaredNestedDrawKeyFields(request.gameState.tournament, cached.context)).toEqual([]);
  return request;
}

/** request -> record -> entry -> the hand's row -> the JSON the database stores -> a reader's resolve -> rebuilt. */
function throughTheRow(request: LiveHorseDecisionSnapshot, decisions = 3) {
  const gs = request.gameState;
  const tc = horseTournamentContextRecordOf(gs, request.player.user_id);
  expect(tc).toBeDefined();
  const entries = Array.from({ length: decisions }, (_, i) =>
    horseDecisionRecordEntry(
      { r: 'reference' },
      { seat: request.player.seat, actionOrdinal: i, executed: 'fold', tournamentContext: tc }
    )
  ) as HorseDecisionRecordEntry[];
  const row = horseDecisionRecordRow(
    '11111111-2222-3333-4444-999999999999',
    {
      playedAt: '2026-12-25T18:00:00.000Z',
      hasHuman: false,
      tournament: true,
      gameVariant: 'nlh',
      bigBlind: 20,
    },
    entries.map((entry) => ({ userId: 'h1', entry })),
    [{ userId: 'h1', isHorse: true }]
  )!;
  const text = JSON.stringify(row.decisions);
  const stored = JSON.parse(text) as Array<{ o: number; tc?: Record<string, unknown> }>;
  const resolved = resolveHorseTournamentContextRecords(stored);
  const seats = gs.players.map((p) => ({ seat: p.seat, userId: p.user_id, stack: p.stack }));
  const rebuilt = resolved.map((d) =>
    horseTournamentContextFromRecord(d.tc, seats, request.player.seat, TID)
  );
  return { tc: tc!, stored, text, rebuilt };
}

/** The projection as a record can hold it: without the identities HORSE_TOURNAMENT_CONTEXT_NOT_RECORDED names. */
function delivered(request: LiveHorseDecisionSnapshot, tableIds: readonly string[]) {
  const { contextProvenance: _p, ...t } = request.gameState.tournament!;
  const heads = Object.entries(t.bountyByUser ?? {});
  let other = 0;
  return {
    ...t,
    // heads of players at other tables are counted, not listed (no decision of this hand can read one by id)
    bountyByUser: Object.fromEntries(
      heads.map(([id, v]) =>
        tableIds.includes(id) ? [id, v] : [`other-table:${++other}`, t.meanBountyCents]
      )
    ),
  };
}

type Projection = NonNullable<HorseGameStateV2['tournament']>;
type Classed =
  | keyof typeof HORSE_TOURNAMENT_CONTEXT_BLOCK_FIELDS
  | keyof typeof HORSE_TOURNAMENT_CONTEXT_OPTIONAL_FIELDS
  | keyof typeof HORSE_TOURNAMENT_CONTEXT_STRUCTURED_FIELDS
  | keyof typeof HORSE_TOURNAMENT_CONTEXT_DECISION_FIELDS
  | keyof typeof HORSE_TOURNAMENT_CONTEXT_NOT_RECORDED;
// A field added to the projection's type and classed nowhere does not compile.
const everyFieldOfTheTypeIsClassed: Exclude<keyof Projection, Classed> extends never
  ? true
  : false = true;
// `breakKeepsMemory` is the table engine's own mark on the projection (aTournamentBreakKeepsTheHorsesMemory); the
// brain's state type does not name it.
const everyClassedFieldIsOfTheType: Exclude<
  Classed,
  keyof Projection | 'breakKeepsMemory'
> extends never
  ? true
  : false = true;

describe('a tournament decision records the context it read (tc)', () => {
  it('A: every field of the projection the real engine hands a decision is classed exactly once', async () => {
    expect(everyFieldOfTheTypeIsClassed && everyClassedFieldIsOfTheType).toBe(true);
    const tables = [
      HORSE_TOURNAMENT_CONTEXT_BLOCK_FIELDS,
      HORSE_TOURNAMENT_CONTEXT_OPTIONAL_FIELDS,
      HORSE_TOURNAMENT_CONTEXT_STRUCTURED_FIELDS,
      HORSE_TOURNAMENT_CONTEXT_DECISION_FIELDS,
      HORSE_TOURNAMENT_CONTEXT_NOT_RECORDED,
    ].map((t) => Object.keys(t));
    const all = tables.flat();
    expect(new Set(all).size).toBe(all.length);
    const request = await captured(knockoutField());
    const unclassed = Object.keys(request.gameState.tournament!).filter((k) => !all.includes(k));
    expect(unclassed).toEqual([]);
    // the short keys of the stored forms never collide either
    const shorts = [
      ...Object.values(HORSE_TOURNAMENT_CONTEXT_BLOCK_FIELDS).map((s) => s[0]),
      ...Object.values(HORSE_TOURNAMENT_CONTEXT_OPTIONAL_FIELDS).map((s) => s[0]),
      ...Object.values(HORSE_TOURNAMENT_CONTEXT_STRUCTURED_FIELDS),
      ...['sx', 'px', 'lx', 'bn', 'by', 'sn'],
    ];
    expect(new Set(shorts).size).toBe(shorts.length);
    const own = Object.values(HORSE_TOURNAMENT_CONTEXT_DECISION_FIELDS).map((s) => s[0]);
    expect(new Set([...own, 'mz', 'mx', 'mq', 'hx']).size).toBe(own.length + 4);
  });

  it.each([
    ['a complete context', () => cachedContext()],
    ['a hand played into a break (incomplete, paused clock)', paused],
    ['a hand one level behind the published level', () => cachedContext(1)],
    ['a 419-player knockout field', knockoutField],
    [
      'a satellite with two rebuy offers open (the real deriveContext)',
      () => realSatellite(28, 26, 2),
    ],
  ] as const)(
    'B: %s: the stored record rebuilds the projection the decision read',
    async (_name, make) => {
      const request = await captured(make());
      const t = request.gameState.tournament!;
      const { tc, stored, text, rebuilt } = throughTheRow(request);
      // the block is stored once for the hand's three decisions; the others point at the first
      expect(stored.map((d) => (d.tc!.k ? 'k' : `r${String(d.tc!.r)}`))).toEqual(['k', 'r0', 'r0']);
      for (const r of rebuilt) {
        expect(r).not.toBeNull();
        expect(r!.inexact).toEqual([]);
        expect(r!.exact).toBe(true);
        expect(r!.format).toBe(request.gameState.format);
        expect(r!.tournament).toEqual(
          delivered(
            request,
            request.gameState.players.map((p) => p.user_id)
          )
        );
        // the M state is not stored: it is rebuilt by the engine's own function and equals the delivered one
        expect(r!.tournament.m).toEqual(t.m);
      }
      expect((tc.h as Record<string, unknown>).mq).toBeUndefined();
      // D: no id, and nothing that reads as a card
      for (const id of [
        'u1',
        'u2',
        'u3',
        'other-',
        TID,
        'aaaaaaaa-0000',
        'tournament-context-record-table',
      ])
        expect(text.includes(id)).toBe(false);
      expect(/"[2-9TJQKA][shdc]/.test(text)).toBe(false);
    }
  );

  it('B2: the incomplete context of a break is recorded as the decision read it: status, issues and no level clock', async () => {
    const request = await captured(paused());
    const { tc } = throughTheRow(request);
    const k = tc.k as Record<string, unknown>;
    expect(k.cs).toBe('incomplete');
    expect(k.ci).toEqual(['TOURNAMENT_CONTEXT_INCOMPLETE', 'level_timing_paused']);
    expect(k.ob).toBe(1);
    for (const clock of ['ns', 'nx', 'na', 'ni']) expect(k[clock]).toBeUndefined();
  });

  it('B3: the number of open rebuy offers reaches the decision and its record (`pr`); a record without it rebuilds as before', async () => {
    const request = await captured(realSatellite(28, 26, 2));
    const t = request.gameState.tournament!;
    // the table engine hands the context's count through, with the field and the stacks it is read against
    expect(t.pendingRecoveryPlayers).toBe(2);
    expect((t.playersLeft ?? 0) - (t.stacks ?? []).length).toBe(2);
    const { tc, stored } = throughTheRow(request);
    expect((tc.k as Record<string, unknown>).pr).toBe(2);
    // a record written before the key existed (the same block without `pr`): everything else rebuilds, and the field
    // is absent, as it is on a context with no offer open
    const seats = request.gameState.players.map((p) => ({
      seat: p.seat,
      userId: p.user_id,
      stack: p.stack,
    }));
    const withKey = horseTournamentContextFromRecord(
      stored[0]!.tc,
      seats,
      request.player.seat,
      TID
    )!;
    const blockWithoutKey = without(stored[0]!.tc!.k as Record<string, unknown>, 'pr');
    const old = horseTournamentContextFromRecord(
      { ...stored[0]!.tc, k: blockWithoutKey },
      seats,
      request.player.seat,
      TID
    )!;
    expect(old.exact).toBe(true);
    expect(old.inexact).toEqual([]);
    expect(old.tournament).not.toHaveProperty('pendingRecoveryPlayers');
    const { pendingRecoveryPlayers: count, ...rest } = withKey.tournament;
    expect(count).toBe(2);
    expect(old.tournament).toEqual(rest);
    // the count is newly captured data: the full request key binds it, and it never moves the strategy draw (the
    // sampling key of a decision with an offer open is the one it had before the field existed)
    const keyed = { ...request, decisionKey: buildHorseDecisionKey(request) };
    const before = without(t, 'pendingRecoveryPlayers');
    const prior = { ...request, gameState: { ...request.gameState, tournament: before } };
    const priorKeyed = { ...prior, decisionKey: buildHorseDecisionKey(prior) };
    expect(keyed.decisionKey).not.toBe(priorKeyed.decisionKey);
    expect(validatedHorsePolicySamplingKey(keyed)).toBe(
      validatedHorsePolicySamplingKey(priorKeyed)
    );
    // no offer open: the projection has no count and the record holds no key
    const plain = horseTournamentContextRecordOf(
      { ...request.gameState, tournament: before },
      request.player.user_id
    )!;
    expect(plain.k as object).not.toHaveProperty('pr');
  });

  /** A second capture inside one test: retire the engine of the first, then capture again. */
  const recapture = async (cached: tournamentContext.TournamentBrainContextSnapshot) => {
    await nextPass();
    for (const engine of engines.splice(0)) {
      engine.cancelHorseDecisionWork();
      engine.running = false;
      (ServerTableEngine as any).releaseCurrentEngine(engine.tableId, engine);
      engine.preciseTimer.dispose();
      engine.engineTelemetry.dispose();
    }
    loadTournamentBlinds.mockReset();
    loadSeatedPlayers.mockReset();
    decideFast.mockClear();
    vi.restoreAllMocks();
    vi.spyOn(Date, 'now').mockReturnValue(FIXED_NOW);
    return captured(cached);
  };
  const SEAT_OPTIONS = [
    'satelliteSeatEquityDecidesBeforeChips',
    'satelliteSeatEquityDecidesOnce',
    'satelliteSeatEquityDecidesExactly',
    'satelliteSeatEquityReachesEveryStack',
  ] as const;
  const PLAN = 'satellite_award_depth_unavailable';
  const PENDING = 'live_field_recovery_pending';
  const GAP = 'live_field_stack_cardinality_mismatch';
  const completions = (gs: HorseGameStateV2) => [
    ...SEAT_OPTIONS.map((option) => satelliteDecisionContext(gs, { [option]: true })),
    satelliteContextOnTheCurrentPool(gs),
  ];

  it('E: real deriveContext -> real table engine -> satelliteDecisionContext: completed exactly when the missing stacks are the open offers', async () => {
    // [players left, stacks, open offers]
    for (const [playersLeft, stacks, openOffers] of [
      [28, 27, 1],
      [28, 26, 2],
      [28, 23, 5],
    ] as const) {
      const cached = realSatellite(playersLeft, stacks, openOffers);
      // the producer names the pending answer AND the missing stack, and carries its own count
      expect(cached.context!.contextIssues).toEqual(expect.arrayContaining([PLAN, PENDING, GAP]));
      expect(cached.context!.pendingRecoveryPlayers).toBe(openOffers);
      const gs = (await recapture(cached)).gameState;
      const t = gs.tournament!;
      // the table engine hands all three through unchanged
      expect(t.pendingRecoveryPlayers).toBe(openOffers);
      expect(t.playersLeft).toBe(playersLeft);
      expect(t.stacks).toHaveLength(stacks);
      expect(t.contextStatus).toBe('incomplete');
      expect([...(t.contextIssues ?? [])].sort()).toEqual(
        ['TOURNAMENT_CONTEXT_INCOMPLETE', PLAN, PENDING, GAP].sort()
      );
      for (const read of completions(gs)) {
        expect(read, `${openOffers} open`).not.toBe(gs);
        expect(read.tournament).toMatchObject({
          contextStatus: 'complete',
          contextIssues: [],
          satelliteSeats: 7,
          spotsPaid: 7,
          playersLeft,
        });
        expect(read.tournament!.stacks).toHaveLength(stacks);
      }
      // every satellite option off: untouched
      expect(satelliteDecisionContext(gs, {})).toBe(gs);
      expect(
        satelliteDecisionContext(gs, Object.fromEntries(SEAT_OPTIONS.map((o) => [o, false])))
      ).toBe(gs);
    }
    // no offer open: the plan is the one gap, and the context is completed as it always was
    const none = (await recapture(realSatellite(28, 28, 0))).gameState;
    expect(none.tournament).not.toHaveProperty('pendingRecoveryPlayers');
    for (const read of completions(none)) expect(read).not.toBe(none);
  });

  it('E: the same chain keeps the context closed on a larger gap, a smaller gap, a gap with no offer, and every shape a count cannot explain', async () => {
    for (const [name, playersLeft, stacks, openOffers] of [
      ['gap 3, 1 open (a stack is missing for another reason)', 28, 25, 1],
      ['gap 1, 2 open (an offer is counted that the field does not hold)', 28, 27, 2],
      ['gap 1, none open', 28, 27, 0],
      ['more stacks than players, 1 open', 28, 29, 1],
    ] as const) {
      const gs = (await recapture(realSatellite(playersLeft, stacks, openOffers))).gameState;
      const gap = (gs.tournament!.playersLeft ?? 0) - (gs.tournament!.stacks ?? []).length;
      expect(openOffers > 0 && gap === openOffers, name).toBe(false);
      for (const read of completions(gs)) expect(read, name).toBe(gs);
    }
    // from one real projection with the exact gap: what no producer writes stays closed too
    const exact = (await recapture(realSatellite(28, 27, 1))).gameState;
    const t = exact.tournament!;
    for (const read of completions(exact)) expect(read).not.toBe(exact);
    const shapes: Array<[string, HorseGameStateV2['tournament']]> = [
      [
        'no count on the projection (a hand recorded before the field existed)',
        without(t, 'pendingRecoveryPlayers'),
      ],
      ['a count that is not whole', { ...t, pendingRecoveryPlayers: 1.5 }],
      ['a count of zero', { ...t, pendingRecoveryPlayers: 0 }],
      ['not a satellite', { ...t, satellite: false }],
      [
        'a third missing input',
        { ...t, contextIssues: [...(t.contextIssues ?? []), 'level_timing_stale'] },
      ],
      ['the stacks not readable', { ...t, stacks: undefined }],
    ];
    for (const [name, tournament] of shapes) {
      const gs = { ...exact, tournament } as HorseGameStateV2;
      for (const read of completions(gs)) expect(read, name).toBe(gs);
    }
  });

  it('C: the table engine takes the record from the state it hands the worker and gives it to the hand list; nothing else reads it', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(join(here, 'ServerTableEngineTurns.ts'), 'utf8');
    const keyBuilt = src.indexOf(
      'decisionSnapshot.decisionKey = buildHorseDecisionKey(decisionSnapshot);'
    );
    const taken = src.indexOf(
      'pendingTournamentContext = horseTournamentContextRecordOf(gameState, decisionPlayer.user_id);'
    );
    const noted = src.indexOf('tournamentContext: pendingTournamentContext,');
    expect(keyBuilt).toBeGreaterThan(0);
    // after the decision key is built: the record is no part of the snapshot or its key
    expect(taken).toBeGreaterThan(keyBuilt);
    expect(noted).toBeGreaterThan(taken);
    // declared, set once, handed to the record list once: no other reader
    expect(src.split('pendingTournamentContext').length - 1).toBe(3);
    expect(src.split('horseTournamentContextRecordOf').length - 1).toBe(2);
    // the record module reads a state and writes nothing: it imports only the M function and its types
    const mod = readFileSync(join(here, 'HorseTournamentContextRecord.ts'), 'utf8');
    const imports = [...mod.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    expect(imports).toEqual(['./HorseTournamentPreflop.js']);
  });

  it('D: what is past a cap or not storable is counted, and the rebuilt context says it is not exact', async () => {
    const request = await captured(cachedContext());
    const gs = structuredClone(request.gameState);
    const t = gs.tournament!;
    t.stacks = Array.from(
      { length: HORSE_TOURNAMENT_CONTEXT_STACKS_MAX + 7 },
      (_, i) => 9_000_000 - i
    );
    t.tournamentType = 'Ks-looks-like-a-card';
    const tc = horseTournamentContextRecordOf(gs, request.player.user_id)!;
    const k = tc.k as Record<string, unknown>;
    expect((k.sk as number[]).length).toBe(HORSE_TOURNAMENT_CONTEXT_STACKS_MAX);
    expect(k.sx).toBe(7);
    expect(k.lx).toBe(1);
    expect(k.tt).toBeUndefined();
    const seats = gs.players.map((p) => ({ seat: p.seat, userId: p.user_id, stack: p.stack }));
    const rebuilt = horseTournamentContextFromRecord(tc, seats, request.player.seat, TID)!;
    expect(rebuilt.exact).toBe(false);
    expect(rebuilt.inexact.join('; ')).toMatch(/7 stacks of the field are past the cap/);
    expect(rebuilt.inexact.join('; ')).toMatch(/1 values of the block were not storable/);
    // a block left out of the row (x) or a reference that points nowhere rebuilds nothing
    expect(
      horseTournamentContextFromRecord({ v: 1, x: 1 }, seats, request.player.seat, TID)
    ).toBeNull();
    expect(
      resolveHorseTournamentContextRecords([{ o: 4, tc: { v: 1, r: 2, h: { ag: 5 } } }])
    ).toEqual([{ o: 4, tc: { v: 1, x: 1, h: { ag: 5 } } }]);
    // a cash decision has no tournament context
    expect(
      horseTournamentContextRecordOf({ players: gs.players }, request.player.user_id)
    ).toBeUndefined();
    // a seat that sat out is left out of the covering read, and the M state still rebuilds
    const sat = structuredClone(request.gameState);
    const other = sat.players.find((p) => p.user_id !== request.player.user_id)!;
    other.is_sitting_out = true;
    const m = await import('./HorseTournamentPreflop.js');
    const st = sat.tournament!;
    st.m = m.buildTournamentMState({
      stackChips: request.player.stack,
      smallBlind: st.currentSmallBlind!,
      bigBlind: st.currentBigBlind!,
      ante: st.currentAnte!,
      anteType: st.anteType!,
      playersAtTable: st.playersAtTable!,
      nextSmallBlind: st.nextSmallBlind,
      nextBigBlind: st.nextBigBlind,
      nextAnte: st.nextAnte,
      minutesToNextLevel: st.nextBlindInMin,
      opponentStacks: sat.players
        .filter((p) => p.user_id !== request.player.user_id && !p.is_sitting_out)
        .map((p) => ({ userId: p.user_id, stackChips: p.stack })),
      previousZone: 'yellow',
    });
    const satTc = horseTournamentContextRecordOf(sat, request.player.user_id)!;
    expect((satTc.h as Record<string, unknown>).mx).toEqual([other.seat]);
    expect((satTc.h as Record<string, unknown>).mz).toBe(4);
    expect((satTc.h as Record<string, unknown>).mq).toBeUndefined();
    expect(
      horseTournamentContextFromRecord(satTc, seats, request.player.seat, TID)!.tournament.m
    ).toEqual(st.m);
  });
});
