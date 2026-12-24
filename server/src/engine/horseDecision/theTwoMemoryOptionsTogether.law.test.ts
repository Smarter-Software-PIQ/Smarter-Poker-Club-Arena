/**
 * LAW: THE TWO OPPONENT-MEMORY OPTIONS HOLD SWITCHED ON TOGETHER (stack27, PLO lead-25, 2026-12-23).
 *
 * WHY. horseHoldsOneMemoryOfAnOpponent (one memory per Horse, #14046) and opponentMemoryCountsEveryHand (the shared
 * bet record and style reference count the hands with no person, #14065) were built side by side and each was tested
 * alone. They meet in one worker: both are armed by the same switch poll, both read the floor's hands at a boot, both
 * are fed by the same completed hand, and a decision reads both. PINNED, through the REAL worker runtime, its real
 * completed-hand learner and both real boot loads, with nothing but the live switch set and the count invariant STRICT
 * (it throws on a fall inside one view):
 *   A  the worker decides after every completed hand, at two table sizes, and no decision fails; the count held on the
 *      opponent is exactly the number of different hands, so it never falls and nothing is counted twice, although the
 *      boot seed, the worker's own tables and the mirror of the other workers hand it the same hands;
 *   B  the bet record (boot layer plus live) and the two style references hold each of those hands once too;
 *   C  each option keeps its own store: with one of them off the other holds what it holds with both on, and what the
 *      off one would have kept is not kept. Both off, neither store exists;
 *   D  hands of before the boot told to the worker AGAIN after it: the one memory, the style reference and the bet
 *      record count them once. (Until 2026-12-24 the bet record did not: its boot layer was not asked by its live
 *      learner, 37 against 32 in this harness. Fixed by fix28: the layer gives a hand up when the live store learns it,
 *      aHandTheBootLayerHoldsIsCountedOnceWhenToldAgain.)
 */
import { performance } from 'node:perf_hooks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../../services/supabase.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  supabase: { from: mock.from },
}));

import { OptionSwitchHolder, optionSwitchSourceFromStates } from '../HorseOptionSwitch.js';
import { HorseLogic } from '../HorseLogic.js';
import { HorseMind, readScopeOf } from '../HorseMind.js';
import {
  holdemBetReadFreqOf,
  holdemBetReadEveryHandReady,
  holdemBetReadReset,
  holdemBetReadWithEveryHand,
} from '../HorseHoldemBetRead.js';
import { equityGovernor } from '../EquityLoadGovernor.js';
import { restoreFastRandom, saveFastRandom } from '../HorseEval.js';
import {
  disarmBrainTelemetryForTest,
  drainFires,
  enableBrainTelemetry,
} from '../BrainTelemetry.js';
import { liveHorsePhase8Safety } from '../HorsePhase8Safety.js';
import { prepareTournamentFutureHandFacts } from '../HorseTournamentFutureHand.js';
import { solverPolicyArtifactStatus } from '../../gto/SolverPolicyArtifactLoader.js';
import { loadEveryHandMemory } from '../../services/HorseEveryHandBoot.js';
import type {
  FastHorseDecisionRequest,
  FastHorseDecisionResult,
  HorseDecisionWorkerResponse,
  ObserveCompletedHandRequest,
} from './protocol.js';
import { buildHorseDecisionKey } from './protocol.js';
import {
  bootEntryReadFloor,
  createPersistedMemoryLearner,
  defaultHorseDecisionWorkerDependencies,
  HorseDecisionWorkerRuntime,
  oneOpponentMemoryArming,
  type HorseDecisionWorkerDependencies,
} from './workerRuntime.js';
import { EveryHandMemoryArming } from './everyHandMemoryArming.js';
import { liveOneOpponentMemory } from './oneOpponentMemory.js';
import { HorseStyleEvidenceFloor } from './styleEvidenceFloor.js';
import { currentReplaySolverStores } from './replay/references.js';
import { qualifiedReplayAdmissions } from './replay/qualifiedAuthority.js';
import {
  PHASE6C_FIXTURE_IDS as IDS,
  phase6cFixtureBody,
  phase6cFixtureRecord,
} from './replay/fixtures/index.js';
import type { HorsePublicMemoryDomain } from '../HorsePublicMemoryDomain.js';

const TABLE: HorsePublicMemoryDomain = { version: 1, speed: 'table', ante: 'none' };
/** the boot: a fixed time (tests/server-test-determinism) */
const NOW = Date.UTC(2026, 11, 23, 18);
const MINUTE = 60_000;
const VARIANT_KEY = 'nlh|cash|short';
const CARDS = {
  board: ['Ahearts', 'Kdiamonds', '9clubs', '8spades', '3diamonds'],
  bluff: ['7hearts', '6hearts'],
  catcher: ['Kclubs', 'Qclubs'],
};
type Spot = { hand: number; person: boolean };
type On = { one: boolean; every: boolean };
const tableId = '10000000-0000-4000-8000-0000000000aa';
/** the learners accept only the platform's own hand numbers (HorseMindHandIdentity) */
const no = (hand: number): number => 1_000_000 + hand;

const snapshot = phase6cFixtureBody<{ snapshot: FastHorseDecisionRequest }>(
  phase6cFixtureRecord(IDS.cashNlhRiver)
).snapshot;
const horse = snapshot.player.user_id;
const villain = snapshot.gameState.players.find((q) => !q.is_folded && q.user_id !== horse)!;

/** One hand the Horse and the opponent were dealt into: the opponent bets the river, the Horse calls and sees a bluff. */
function actionsOf(hand: number) {
  const act = (userId: string, seat: number, stage: string, action: string, amount = 0) => ({
    userId,
    seat,
    stage,
    action,
    amount,
    origin: 'horse_policy',
  });
  const v = (stage: string, action: string, amount = 0) =>
    act(villain.user_id, villain.seat, stage, action, amount);
  const h = (stage: string, action: string, amount = 0) =>
    act(horse, snapshot.player.seat, stage, action, amount);
  return [
    v('preflop', 'sb', 1),
    h('preflop', 'bb', 2),
    v('preflop', 'call', 1),
    h('preflop', 'check'),
    h('flop', 'check'),
    v('flop', 'check'),
    h('turn', 'check'),
    v('turn', 'check'),
    h('river', 'check'),
    v('river', 'bet', 3),
    h('river', 'call', 3),
  ].map((a, i) => ({ ...a, timestamp: atOf(hand) + i }));
}
/** hands 1 to 99 were played before the boot, one a minute; the others after it */
const atOf = (hand: number): number => NOW + (hand - 100) * MINUTE;
const SHOWN = { [villain.user_id]: CARDS.bluff, [horse]: CARDS.catcher };
const SHOWDOWN = [
  { user_id: villain.user_id, mucked: false },
  { user_id: horse, mucked: false },
];
/** the river bet a decision faces */
const BET = 5;
const RIVER = { stage: 'river', timestamp: snapshot.decisionTimeMs! - 1, isFullRaise: true };
const id = (hand: number, kind: string): string =>
  `${kind}0000000-0000-4000-8000-${String(hand).padStart(12, '0')}`;

/** the hand as the database holds it (the two boot loads read it) */
const rowOf = ({ hand, person }: Spot) => ({
  id: id(hand, '4'),
  created_at: new Date(atOf(hand)).toISOString(),
  table_id: tableId,
  hand_number: no(hand),
  tournament_id: null,
  game_variant: 'nlh',
  players: [{ userId: villain.user_id }, { userId: horse }],
  actions: actionsOf(hand),
  big_blind: 2,
  showdown: SHOWDOWN,
  hole_cards: SHOWN,
  community_cards: CARDS.board,
  community_cards2: null,
  bomb_pot: null,
  horse_exploit_dealt_count: 4,
  public_memory_domain: TABLE,
  has_human: person,
});
/** the same hand as the worker is told of it when it completes */
const completedOf = ({ hand, person }: Spot, requestId: number): ObserveCompletedHandRequest =>
  ({
    type: 'OBSERVE_COMPLETED_HAND',
    requestId,
    generation: no(hand),
    fence: `${tableId}:${no(hand)}:${id(1, '5')}:observe`,
    handKey: `${tableId}:${no(hand)}`,
    committedHandId: id(hand, '4'),
    actions: actionsOf(hand),
    bigBlind: 2,
    scope: readScopeOf('nlh', 4),
    showdown: SHOWDOWN,
    betReadShown: SHOWN,
    betReadBoard: CARDS.board,
    riverCallContext: { variant: 'nlh', boardCount: 1 },
    publicMemoryDomain: TABLE,
    styleMemoryMode: 'cash',
    styleHasHuman: person,
    results: [],
  }) as never;

/** the database: newest first, the one filter both loads differ in is honoured */
function database(rows: ReturnType<typeof rowOf>[]): void {
  mock.from.mockImplementation(() => {
    let pool = [...rows].sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    const q: Record<string, unknown> = {};
    for (const name of ['select', 'is', 'eq', 'not', 'gt', 'gte', 'lte', 'order', 'or', 'limit'])
      q[name] = (...args: unknown[]) => {
        if (name === 'is' && args[0] === 'has_human') pool = pool.filter((r) => !r.has_human);
        return q;
      };
    q.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
      Promise.resolve({ data: pool, error: null }).then(ok, bad);
    return q;
  });
}

const readiness = () => {
  const { identity, charts, postflop, postflopV31, postflopV31Dataset } =
    currentReplaySolverStores();
  return {
    solverStores: { charts, postflop, postflopV31, postflopV31Dataset },
    solverStoreIdentity: identity,
    solverPolicyArtifact: solverPolicyArtifactStatus(),
    governor: equityGovernor.snapshot(),
  };
};

/** One worker, booted on `boot`, that then plays `live` (a hand may come more than once) and decides between hands. */
async function play(on: On, boot: Spot[], live: Array<Spot & { mirrored?: boolean }>) {
  database(boot.map(rowOf));
  restoreFastRandom(20261223);
  const states = {
    horseHoldsOneMemoryOfAnOpponent: on.one ? 'on' : 'off',
    opponentMemoryCountsEveryHand: on.every ? 'on' : 'off',
    // the live price that asks the bet record what this player's river bets were shown to be
    holdemRiverFacingBetPriorIsPeopleMeasured: 'on',
  } as const;
  const messages: HorseDecisionWorkerResponse[] = [];
  const one = oneOpponentMemoryArming(liveOneOpponentMemory).useSwitchProbe(() => on.one);
  const every = new EveryHandMemoryArming(
    () => HorseMind.armEveryHandStyleReference(),
    () => loadEveryHandMemory(NOW)
  ).useSwitchProbe(() => on.every);
  let mirrored = false;
  const deps: HorseDecisionWorkerDependencies = {
    ...qualifiedReplayAdmissions,
    journalEnabled: () => false,
    async startServices() {
      prepareTournamentFutureHandFacts();
      // the order of startOwnedServices
      await bootEntryReadFloor(one);
      await every.bootLoad();
      return readiness();
    },
    async stopServices() {},
    decide: HorseLogic.decide.bind(HorseLogic),
    decideDiscard: HorseLogic.decideDiscard.bind(HorseLogic),
    captureDecisionEffects: (fn) => HorseMind.captureDecisionEffects(fn),
    applyDecisionEffects: () => {},
    saveRng: saveFastRandom,
    restoreRng: restoreFastRandom,
    governorScale: () => equityGovernor.current(),
    atGovernorScale: (fn) => equityGovernor.withDecisionScale(fn),
    workerReadiness: readiness,
    phase8SafetyDisabledReason: () => liveHorsePhase8Safety.disabledReason,
    // the worker's own learner, filing into the one memory as the live process does
    observeCompletedHand: defaultHorseDecisionWorkerDependencies.observeCompletedHand,
    learnPersistedMemory: createPersistedMemoryLearner(
      new HorseStyleEvidenceFloor(),
      () => false,
      undefined,
      { memory: liveOneOpponentMemory, armed: () => one.armed }
    ),
    ownsCompletedHand: () => !mirrored,
    noteDecision: () => {},
    noteFeature: () => {},
    opponentMemoryContinuityStrict: true,
    oneOpponentMemoryArming: one,
    everyHandMemoryArming: every,
    now: () => performance.now(),
    optionSwitch: new OptionSwitchHolder(optionSwitchSourceFromStates(states), () => {}),
  };
  enableBrainTelemetry();
  const runtime = new HorseDecisionWorkerRuntime((m) => messages.push(m), deps);
  await runtime.start();
  const held: number[] = [];
  let requestId = 1000;
  const decide = async (short: boolean): Promise<void> => {
    const out = snapshot.gameState.players.find((p) => p.is_folded && !p.totalInvested)!;
    const gone = short ? out.user_id : null;
    const gameState = {
      ...snapshot.gameState,
      publicMemoryDomain: TABLE,
      // the same river with one folded player fewer dealt in: another table size, another view
      players: snapshot.gameState.players
        .filter((p) => p.user_id !== gone)
        .map((p) =>
          p.user_id === villain.user_id
            ? { ...p, bet: BET, stack: p.stack - BET, totalInvested: p.totalInvested! + BET }
            : p
        ),
      pot: snapshot.gameState.pot + BET,
      contestablePot:
        (snapshot.gameState as unknown as { contestablePot: number }).contestablePot + BET,
      pots: [
        ...(snapshot.gameState as unknown as { pots: unknown[] }).pots,
        { amount: BET, eligiblePlayers: [villain.user_id] },
      ],
      currentBet: BET,
      toCall: BET,
      minRaise: BET,
      lastRaise: BET,
      minRaiseTo: 2 * BET,
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      dealtSeatIds: (snapshot.gameState as { dealtSeatIds: number[] }).dealtSeatIds.filter(
        (s) => s !== (short ? out.seat : -1)
      ),
      // the Horse checked the river and the opponent bet: the spot the shown bluffs were bet in
      actionHistory: [
        ...(
          snapshot.gameState as unknown as { actionHistory: Array<{ userId: string }> }
        ).actionHistory.filter((a) => a.userId !== gone),
        { ...RIVER, userId: horse, seat: snapshot.player.seat, action: 'check', amount: 0 },
        { ...RIVER, userId: villain.user_id, seat: villain.seat, action: 'bet', amount: BET },
      ],
    };
    const request = {
      ...snapshot,
      requestId: ++requestId,
      // one pair: a hand that can beat only a bluff
      player: {
        ...snapshot.player,
        cards: [
          { rank: 'K', suit: 'hearts' },
          { rank: 'Q', suit: 'clubs' },
        ],
      },
      decisionTimeMs: atOf(300) + requestId * 1000,
      gameState,
    } as unknown as FastHorseDecisionRequest;
    runtime.receive({ ...request, decisionKey: buildHorseDecisionKey(request) });
    await runtime.drain();
    const fast = messages.find(
      (m): m is FastHorseDecisionResult => m.type === 'FAST_RESULT' && m.requestId === requestId
    );
    if (!fast) throw new Error(`no FAST result: ${JSON.stringify(messages.at(-1))}`);
    const or = (fast as { decisionRecord?: { or?: Array<[number, number]> } }).decisionRecord?.or;
    held.push(or?.find(([seat]) => seat === villain.seat)?.[1] ?? 0);
  };
  await decide(false);
  for (const [i, spot] of live.entries()) {
    mirrored = spot.mirrored === true;
    runtime.receive(completedOf(spot, ++requestId));
    await runtime.drain();
    await decide(i % 2 === 0);
  }
  runtime.receive({ type: 'SHUTDOWN' } as never);
  await runtime.drain();
  const other = (
    HorseMind as unknown as {
      styleReferenceOtherHands: { pooled: Map<string, { river: { raiseOpps: number } }> } | null;
    }
  ).styleReferenceOtherHands;
  return {
    held,
    fires: Object.fromEntries(drainFires().map((f) => [f.feature, f.fires])),
    errors: messages.filter((m) => m.type === 'ERROR'),
    one: liveOneOpponentMemory.stats().hands,
    betsLive: holdemBetReadFreqOf(villain.user_id)?.riverSeen ?? 0,
    bets:
      holdemBetReadWithEveryHand(true, () => holdemBetReadFreqOf(villain.user_id)?.riverSeen) ?? 0,
    layer: holdemBetReadEveryHandReady(),
    otherReference: other?.pooled.get(VARIANT_KEY)?.river.raiseOpps ?? 0,
    todayReference: HorseMind.styleHorseReferenceOf('nlh', 'cash', 'short')?.river.raiseOpps ?? 0,
  };
}
const fresh = (): void => {
  disarmBrainTelemetryForTest();
  liveOneOpponentMemory.clear();
  HorseMind.reset();
  holdemBetReadReset();
  mock.from.mockReset();
};
beforeEach(fresh);
afterEach(fresh);

/** 20 hands without a person before the boot. */
const BOOT: Spot[] = Array.from({ length: 20 }, (_, i) => ({ hand: i + 1, person: false }));
/** After it: 12 hands, every third with a person, some played at other workers' tables, some told twice. */
const LIVE = Array.from({ length: 12 }, (_, i) => ({
  hand: 101 + i,
  person: i % 3 === 0,
  mirrored: i % 4 === 1,
}));
const TOLD = LIVE.flatMap((s, i) => (i % 2 === 0 ? [s, s] : [s]));

describe('horseHoldsOneMemoryOfAnOpponent and opponentMemoryCountsEveryHand switched on together', () => {
  const BOTH: On = { one: true, every: true };
  const LIVE_PERSON = LIVE.filter((h) => h.person && !h.mirrored).length;
  // the reference is learned from the worker's own tables only, as today's is
  const LIVE_NO_PERSON = LIVE.filter((h) => !h.person && !h.mirrored).length;

  it('A, B: no decision fails, no count falls, every hand counts once in every store', async () => {
    const r = await play(BOTH, BOOT, TOLD);
    expect(r.errors).toEqual([]);
    // before the first live hand the boot's 20, then one more for every different hand and none for a repeat
    const known = new Set(BOOT.map((h) => h.hand));
    const expected = [known.size, ...TOLD.map((h) => known.add(h.hand).size)];
    expect(new Set(expected).size).toBeLessThan(expected.length); // some were told twice
    expect(r.held).toEqual(expected);
    expect(r.held.some((n, i) => i > 0 && n < r.held[i - 1]!)).toBe(false);
    expect(r.one).toBe(BOOT.length + LIVE.length);
    expect(r.layer).toBe(true);
    expect(r.betsLive).toBe(LIVE.length);
    expect(r.bets).toBe(BOOT.length + LIVE.length);
    expect(r.otherReference).toBe(BOOT.length + LIVE_NO_PERSON);
    expect(r.todayReference).toBe(LIVE_PERSON);
    // both options were read by the decisions themselves
    expect(r.fires.one_opponent_memory_seeded).toBe(1);
    expect(r.fires.opponent_memory_every_hand_boot_loaded).toBe(1);
    expect(r.fires.opponent_memory_every_hand_bets_read).toBeGreaterThan(0);
    expect(r.fires.one_opponent_memory_read_unavailable).toBeUndefined();
    expect(r.fires.one_opponent_memory_learn_unavailable).toBeUndefined();
    expect(r.fires.opponent_memory_every_hand_not_ready_seen).toBeUndefined();
    // no hand of before the boot was told again here
    expect(r.fires.opponent_memory_every_hand_told_again).toBeUndefined();
  });

  it('C: each keeps its own store, whether the other is on or not', async () => {
    const both = await play(BOTH, BOOT, TOLD);
    fresh();
    const one = await play({ one: true, every: false }, BOOT, TOLD);
    fresh();
    const every = await play({ one: false, every: true }, BOOT, TOLD);
    fresh();
    const off = await play({ one: false, every: false }, BOOT, TOLD);
    expect([one.held, one.one]).toEqual([both.held, both.one]);
    expect([one.layer, one.bets, one.otherReference]).toEqual([false, LIVE.length, 0]);
    expect([every.bets, every.otherReference, every.todayReference]).toEqual([
      both.bets,
      both.otherReference,
      both.todayReference,
    ]);
    expect([every.one, every.held]).toEqual([0, off.held]);
    expect([off.one, off.layer, off.bets, off.otherReference]).toEqual([0, false, LIVE.length, 0]);
    for (const r of [one, every, off]) expect(r.errors).toEqual([]);
  });

  it('D: a hand of before the boot told again after it is not a new hand', async () => {
    const r = await play(BOTH, BOOT, BOOT.slice(0, 5));
    expect(r.errors).toEqual([]);
    expect(r.held).toEqual(Array(6).fill(BOOT.length));
    expect(r.one).toBe(BOOT.length);
    expect(r.otherReference).toBe(BOOT.length);
    // the bet record: the five told again are in the live store now and no longer in the boot layer
    expect(r.betsLive).toBe(5);
    expect(r.bets).toBe(BOOT.length);
    expect(r.fires.opponent_memory_every_hand_told_again).toBe(5);
  });

  it('D: the same with every-hand memory alone, and among live hands (stack27\u2019s probe: 37 against 32)', async () => {
    const told = [...TOLD.slice(0, 6), ...BOOT.slice(0, 5), ...TOLD.slice(6)];
    for (const on of [BOTH, { one: false, every: true }]) {
      fresh();
      const r = await play(on, BOOT, told);
      expect(r.errors).toEqual([]);
      expect(r.betsLive).toBe(LIVE.length + 5);
      expect(r.bets).toBe(BOOT.length + LIVE.length);
      expect(r.otherReference).toBe(BOOT.length + LIVE_NO_PERSON);
    }
  });
});
