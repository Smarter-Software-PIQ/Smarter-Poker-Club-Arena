/**
 * LAW: UNMOCKED PRODUCER -> TRANSPORT -> WORKER -> `HorseLogic.decide` WAVE-5 NLH CASH
 * FULL-PIPELINE CO-ACTIVATION GUARD (Anti-K9, Wave-6 Builder W6C, 2026-12-30;
 *  docs/horse-root-causes.d/w6c-lightning-result-refused-and-wave5-pipeline-hardening.md,
 *  docs/horse-root-causes.d/w5a-nlh-full-street-hud-and-river-polarity-calibration.md,
 *  docs/horse-root-causes.d/w5c-nlh-small-bet-protection-and-station-bluff-restraint.md).
 *
 * Registry: docs/laws.d/server-src-engine-aWave5NlhCashFullPipelineCoActivation.md
 * Sibling Lightning refusal guard: server/src/engine/aLightningRefusalAndWave5FullPipelineHardening.law.test.ts
 *
 *   - Ingests completed NLH cash hands into a real `OpponentHudStore` (`onAcceptedHand`) for two
 *     distinct opponent profiles (`Person-1`: 45% VPIP / 26% PFR / 11% 3-bet / 0% medium river bluff /
 *     elevated small-bet raiser / sticky caller; `Person-5`: 10% VPIP / 7% PFR / 2.5% 3-bet / value-only nit).
 *   - Drives `opponentHudSnapshotField` and `buildLightningHorseSnapshot` across all 4 streets
 *     (`preflop`, `flop`, `turn`, `river`) and both `2-handed HU` and `4-way multiway` tables,
 *     verifying 100% `{ opponentHud }` delivery and postflop `pf.*` exact counter retention.
 *   - Installs the store-emitted packet via `installDecisionHud` and verifies `HorseLogic.decide`
 *     across all 7 Wave-5 audit scenarios (#63868803, #63873815, #63874076, #63731427, #63869029,
 *     VPIP-floor `72o` UTG cushion, and W5C #15206 small-bet probe protection + anti-station bluff
 *     restraint) with `horsePhase6AttributionMismatch === null`,
 *     `horseDecisionReceiptRefusalForGates === null`, identity blindness, zero `fastRandom()` seed
 *     drift, and zero cross-game mutation on `PLO4`, `PLO5`, and `PLO6`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ActionRecord,
  Card,
  CardRank,
  CardSuit,
  GameVariant,
  HandConfig,
  HorseDecision,
  SeatPlayer,
} from '../types.js';
import {
  disarmBrainTelemetryForTest,
  drainFires,
  enableBrainTelemetry,
  resetBrainWatchcountersForTest,
  withDecisionFireScope,
} from './BrainTelemetry.js';
import { HandController } from './HandController.js';
import { replayProfiles } from './HorseComplaintReplay.js';
import { restoreFastRandom, saveFastRandom, seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { horsePhase6AttributionMismatch } from './HorsePhase6Attribution.js';
import { horseVariantRulesFor } from './VariantRules.js';
import { horseDecisionReceiptRefusalForGates } from './horseDecision/responseValidation.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { clearDecisionHud, installDecisionHud } from './opponentHud/OpponentHud.js';
import { decisionOpponentKnowledge } from './opponentKnowledge/decisionOpponentKnowledge.js';
import { buildLightningHorseSnapshot } from '../lightning/LightningHorse.js';
import { _resetHorseErrorLogForTests } from '../services/HorseErrorLog.js';
import {
  OpponentHudStore,
  armOpponentHudFromSwitch,
  opponentHudSnapshotField,
  setOpponentHudStoreForTest,
  type HudStoredRow,
} from '../services/OpponentHudStore.js';

const SUITS: Readonly<Record<string, CardSuit>> = {
  c: 'clubs',
  d: 'diamonds',
  h: 'hearts',
  s: 'spades',
};

function parseCards(spec: string): Card[] {
  const clean = spec.replace(/\s+/g, '');
  const out: Card[] = [];
  for (let i = 0; i + 1 < clean.length; i += 2) {
    out.push({ rank: clean[i] as CardRank, suit: SUITS[clean[i + 1]!]! });
  }
  return out;
}

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const H = (n: number) => `91000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TABLE_ID = '92000000-0000-4000-8000-000000000001';
const T0 = Date.UTC(2026, 11, 30, 20, 0, 0);
const CASH_PROFILE = replayProfiles('cash').find((p) => p.live)!;

const act = (
  seat: number,
  userId: string,
  stage: ActionRecord['stage'],
  action: ActionRecord['action'],
  amount: number,
  timestamp: number,
  isFullRaise?: boolean
): ActionRecord =>
  (isFullRaise === undefined
    ? { seat, userId, stage, action, amount, timestamp }
    : { seat, userId, stage, action, amount, isFullRaise, timestamp }) as ActionRecord;

/** Explicit switch map matching live NLH cash switches without reading external snapshot files. */
const EXPLICIT_LIVE_NLH_SWITCH_OPTIONS: Readonly<Record<string, string>> = Object.freeze({
  omahaOpponentLifetimeHud: 'on',
  tokenCallPrice: 'on',
  cashDefenceTrimColdCalls: 'on',
  holdemFlopTurnClosingRaiseCallIsPriced: 'on',
  holdemRiverBluffIsPricedOnPeople: 'on',
  holdemTurnBluffIsPricedOnPeople: 'on',
  holdemRiverFacingBetPriorIsPeopleMeasured: 'on',
  holdemRiverFullHouseValue: 'on',
  holdemRiverFullHouseValueIsPriced: 'on',
  holdemPersonaPostflop: 'on',
  holdemCallDownExcludesCurrentHand: 'on',
  holdemCallDownNeedsStyleEvidence: 'on',
  horseActionTimeIsPublicOnly: 'on',
  vpipFloorLimpOnly: 'on',
  vpipFloorLimpOnlyTenHandWindow: 'on',
  lightningVpipFloorLimpOnly: 'on',
});

let switchMsgSeq = 0;

function buildExplicitSwitchMessage(overrides: Readonly<Record<string, string>> = {}) {
  switchMsgSeq += 1;
  return {
    type: 'STYLE_SWITCH_STATE' as const,
    seq: switchMsgSeq,
    status: 'ok' as const,
    readAtEpochMs: T0,
    config: {
      version: 2 as const,
      style: { version: 1 as const, options: {} as Record<string, string> },
      options: { ...EXPLICIT_LIVE_NLH_SWITCH_OPTIONS, ...overrides },
    },
  };
}

const EXPLICIT_LIVE_NLH_OPTS: HorseDecideOpts = Object.freeze({
  omahaOpponentLifetimeHud: true,
  tokenCallPrice: true,
  cashDefenceTrimColdCalls: true,
  holdemFlopTurnClosingRaiseCallIsPriced: true,
  holdemRiverBluffIsPricedOnPeople: true,
  holdemTurnBluffIsPricedOnPeople: true,
  holdemRiverFacingBetPriorIsPeopleMeasured: true,
  holdemRiverFullHouseValue: true,
  holdemRiverFullHouseValueIsPriced: true,
  holdemPersonaPostflop: true,
  holdemCallDownExcludesCurrentHand: true,
  holdemCallDownNeedsStyleEvidence: true,
  horseActionTimeIsPublicOnly: true,
  vpipFloorLimpOnly: true,
  vpipFloorLimpOnlyTenHandWindow: true,
  lightningVpipFloorLimpOnly: true,
});

/** Builds a public 6-max NLH cash completed hand row for `OpponentHudStore.onAcceptedHand` (zero private hole cards). */
function buildCompletedNlhCashHandRow(cfg: {
  handSeq: number;
  atMs: number;
  subjectSeat: number;
  helperSeat: number;
  subjectAction: 'fold' | 'call' | 'open_raise' | 'three_bet';
  postflopLine?:
    | 'none'
    | 'river_med_value_shown'
    | 'river_big_bet'
    | 'call_down_big'
    | 'fold_to_bet'
    | 'flop_face_small_raise'
    | 'flop_face_small_call';
}): Record<string, unknown> {
  const seats = [1, 2, 3, 4, 5, 6];
  const rowAct = (seat: number, stage: string, action: string, amount: number) => ({
    seat,
    userId: U(seat),
    stage,
    action,
    amount,
  });
  const actions: Array<Record<string, unknown>> = [
    rowAct(1, 'preflop', 'sb', 1),
    rowAct(2, 'preflop', 'bb', 2),
  ];
  const subj = cfg.subjectSeat;
  const helper = cfg.helperSeat;
  const preOrder = [3, 4, 5, 6, 1, 2];

  if (cfg.subjectAction === 'three_bet') {
    for (const s of preOrder) {
      if (s === helper) actions.push(rowAct(s, 'preflop', 'raise', 6));
      else if (s === subj) actions.push(rowAct(s, 'preflop', 'raise', 20));
      else actions.push(rowAct(s, 'preflop', 'fold', 0));
    }
    actions.push(rowAct(helper, 'preflop', 'call', 14));
  } else if (cfg.subjectAction === 'open_raise') {
    for (const s of preOrder) {
      if (s === subj) actions.push(rowAct(s, 'preflop', 'raise', 6));
      else if (s === helper) actions.push(rowAct(s, 'preflop', 'call', 6));
      else actions.push(rowAct(s, 'preflop', 'fold', 0));
    }
  } else if (cfg.subjectAction === 'call') {
    for (const s of preOrder) {
      if (s === helper) actions.push(rowAct(s, 'preflop', 'raise', 6));
      else if (s === subj) actions.push(rowAct(s, 'preflop', 'call', 6));
      else actions.push(rowAct(s, 'preflop', 'fold', 0));
    }
  } else {
    for (const s of preOrder) {
      if (s === helper) actions.push(rowAct(s, 'preflop', 'raise', 6));
      else actions.push(rowAct(s, 'preflop', 'fold', 0));
    }
  }

  let communityCards: string[] = [];
  const showdown: Array<Record<string, unknown>> = [];
  const postflop = cfg.subjectAction === 'fold' ? 'none' : (cfg.postflopLine ?? 'none');
  const firstPost = Math.min(subj, helper);
  const secondPost = Math.max(subj, helper);

  if (postflop === 'river_med_value_shown' || postflop === 'river_big_bet') {
    communityCards = ['Ah', 'Kd', '9c', '4s', '2d'];
    for (const st of ['flop', 'turn'] as const) {
      actions.push(rowAct(firstPost, st, 'check', 0), rowAct(secondPost, st, 'check', 0));
    }
    const pot = cfg.subjectAction === 'three_bet' ? 43 : 15;
    const betAmt =
      postflop === 'river_med_value_shown'
        ? Math.round(pot * 0.5 * 100) / 100
        : Math.round(pot * 0.85 * 100) / 100;
    if (firstPost === subj) {
      actions.push(rowAct(subj, 'river', 'bet', betAmt), rowAct(helper, 'river', 'call', betAmt));
    } else {
      actions.push(
        rowAct(helper, 'river', 'check', 0),
        rowAct(subj, 'river', 'bet', betAmt),
        rowAct(helper, 'river', 'call', betAmt)
      );
    }
    if (postflop === 'river_med_value_shown') {
      showdown.push(
        { userId: U(subj), seat: subj, cards: ['As', 'Kh'] },
        { userId: U(helper), seat: helper, cards: ['Ad', 'Jc'] }
      );
    }
  } else if (postflop === 'call_down_big' || postflop === 'fold_to_bet') {
    communityCards = ['Ks', '9d', '4c', '7h', '2s'];
    for (const st of ['flop', 'turn'] as const) {
      actions.push(rowAct(firstPost, st, 'check', 0), rowAct(secondPost, st, 'check', 0));
    }
    const betAmt = 12;
    const reply =
      postflop === 'call_down_big'
        ? rowAct(subj, 'river', 'call', betAmt)
        : rowAct(subj, 'river', 'fold', 0);
    if (firstPost === helper) {
      actions.push(rowAct(helper, 'river', 'bet', betAmt), reply);
    } else {
      actions.push(
        rowAct(subj, 'river', 'check', 0),
        rowAct(helper, 'river', 'bet', betAmt),
        reply
      );
    }
  } else if (postflop === 'flop_face_small_raise' || postflop === 'flop_face_small_call') {
    communityCards =
      postflop === 'flop_face_small_raise' ? ['Ks', '9d', '4c'] : ['Ks', '9d', '4c', '7h', '2s'];
    const smallProbe = 4;
    if (firstPost === helper) {
      actions.push(rowAct(helper, 'flop', 'bet', smallProbe));
    } else {
      actions.push(rowAct(subj, 'flop', 'check', 0), rowAct(helper, 'flop', 'bet', smallProbe));
    }
    if (postflop === 'flop_face_small_raise') {
      actions.push(rowAct(subj, 'flop', 'raise', 14), rowAct(helper, 'flop', 'fold', 0));
    } else {
      actions.push(rowAct(subj, 'flop', 'call', smallProbe));
      for (const st of ['turn', 'river'] as const) {
        actions.push(rowAct(firstPost, st, 'check', 0), rowAct(secondPost, st, 'check', 0));
      }
    }
  }

  return {
    id: H(cfg.handSeq),
    table_id: TABLE_ID,
    tournament_id: null,
    hand_number: 63900000 + cfg.handSeq,
    created_at: new Date(cfg.atMs).toISOString(),
    started_at: new Date(cfg.atMs - 15_000).toISOString(),
    ended_at: new Date(cfg.atMs).toISOString(),
    game_variant: 'nlh',
    small_blind: 1,
    big_blind: 2,
    button_seat: 6,
    community_cards: communityCards,
    players: seats.map((s) => ({
      seat: s,
      userId: U(s),
      username: `Player-${s}`,
      stack: 200,
      cards: [],
    })),
    actions,
    showdown,
    winners: [{ userId: U(subj), amount: 15 }],
  };
}

let savedRng = 1;
beforeEach(() => {
  savedRng = saveFastRandom();
  vi.spyOn(Date, 'now').mockReturnValue(T0);
  resetBrainWatchcountersForTest({ armRelay: false });
  enableBrainTelemetry();
  drainFires();
  _resetHorseErrorLogForTests();
  clearDecisionHud();
  setOpponentHudStoreForTest(null);
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
});

afterEach(() => {
  clearDecisionHud();
  setOpponentHudStoreForTest(null);
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
  _resetHorseErrorLogForTests();
  disarmBrainTelemetryForTest();
  restoreFastRandom(savedRng);
  vi.restoreAllMocks();
});

describe('LAW: Unmocked OpponentHudStore -> Snapshot Transport -> Worker -> HorseLogic.decide Wave-5 NLH Cash Co-Activation Pipeline', () => {
  it('Ingests real completed NLH cash hands into OpponentHudStore, delivers non-empty { opponentHud } with postflop pf.* exact counters across all 4 streets x HU/4-way + Lightning, and enforces all 7 Wave-5 audit scenarios with valid receipts, identity blindness, zero seed drift, and zero PLO4/PLO5/PLO6 mutation', async () => {
    const mathRandomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const flushAsync = async () => {
      for (let i = 0; i < 8; i++) await Promise.resolve();
    };

    const PERSON_1_ID = U(4);
    const PERSON_5_ID = U(5);
    const HERO_ID = U(1);

    const stored = new Map<string, HudStoredRow>();
    const store = new OpponentHudStore({
      read: async (ids, fam) =>
        ids.flatMap((id) => {
          const row = stored.get(`${fam}|${id}`);
          return row ? [structuredClone(row)] : [];
        }),
      recent: async () => [],
      upsert: async () => [],
      now: () => T0,
    });
    setOpponentHudStoreForTest(store);
    armOpponentHudFromSwitch(buildExplicitSwitchMessage());
    expect(store.armed()).toBe(true);
    expect(store.nlhPreflopConsumer()).toBe(true);
    expect(store.nlhFlopConsumer()).toBe(true);
    expect(store.nlhTurnConsumer()).toBe(true);
    expect(store.nlhRiverConsumer()).toBe(true);

    store.warm([1, 2, 3, 4, 5, 6].map(U), 'nlh', 'sit');
    await flushAsync();

    let handSeq = 1;
    for (let i = 0; i < 200; i++) {
      const atMs = T0 - (500 - i) * 60_000;
      if (i < 11) {
        expect(
          store.onAcceptedHand(
            buildCompletedNlhCashHandRow({
              handSeq: handSeq++,
              atMs,
              subjectSeat: 4,
              helperSeat: 3,
              subjectAction: 'three_bet',
              postflopLine: i < 5 ? 'river_big_bet' : 'river_med_value_shown',
            })
          )
        ).toBe(6);
      } else if (i < 52) {
        expect(
          store.onAcceptedHand(
            buildCompletedNlhCashHandRow({
              handSeq: handSeq++,
              atMs,
              subjectSeat: 4,
              helperSeat: 3,
              subjectAction: 'open_raise',
              postflopLine:
                i < 32
                  ? 'river_med_value_shown'
                  : i < 42
                    ? 'flop_face_small_raise'
                    : 'flop_face_small_call',
            })
          )
        ).toBe(6);
      } else if (i < 90) {
        expect(
          store.onAcceptedHand(
            buildCompletedNlhCashHandRow({
              handSeq: handSeq++,
              atMs,
              subjectSeat: 4,
              helperSeat: 3,
              subjectAction: 'call',
              postflopLine: i < 80 ? 'call_down_big' : 'fold_to_bet',
            })
          )
        ).toBe(6);
      } else {
        expect(
          store.onAcceptedHand(
            buildCompletedNlhCashHandRow({
              handSeq: handSeq++,
              atMs,
              subjectSeat: 4,
              helperSeat: 3,
              subjectAction: 'fold',
            })
          )
        ).toBe(6);
      }
    }

    for (let i = 0; i < 200; i++) {
      const atMs = T0 - (250 - i) * 60_000;
      if (i < 2) {
        expect(
          store.onAcceptedHand(
            buildCompletedNlhCashHandRow({
              handSeq: handSeq++,
              atMs,
              subjectSeat: 5,
              helperSeat: 3,
              subjectAction: 'three_bet',
              postflopLine: 'river_med_value_shown',
            })
          )
        ).toBe(6);
      } else if (i < 14) {
        expect(
          store.onAcceptedHand(
            buildCompletedNlhCashHandRow({
              handSeq: handSeq++,
              atMs,
              subjectSeat: 5,
              helperSeat: 3,
              subjectAction: 'open_raise',
              postflopLine: 'river_med_value_shown',
            })
          )
        ).toBe(6);
      } else if (i < 20) {
        expect(
          store.onAcceptedHand(
            buildCompletedNlhCashHandRow({
              handSeq: handSeq++,
              atMs,
              subjectSeat: 5,
              helperSeat: 3,
              subjectAction: 'call',
              postflopLine: 'fold_to_bet',
            })
          )
        ).toBe(6);
      } else {
        expect(
          store.onAcceptedHand(
            buildCompletedNlhCashHandRow({
              handSeq: handSeq++,
              atMs,
              subjectSeat: 5,
              helperSeat: 3,
              subjectAction: 'fold',
            })
          )
        ).toBe(6);
      }
    }

    expect(store.profile(PERSON_1_ID, 'nlh')!.hands).toBeGreaterThanOrEqual(200);
    expect(store.profile(PERSON_5_ID, 'nlh')!.hands).toBeGreaterThanOrEqual(200);

    const huPlayers = [
      { user_id: HERO_ID, is_folded: false, is_sitting_out: false },
      { user_id: PERSON_1_ID, is_folded: false, is_sitting_out: false },
    ];
    const fourWayPlayers = [
      { user_id: HERO_ID, is_folded: false, is_sitting_out: false },
      { user_id: U(2), is_folded: false, is_sitting_out: false },
      { user_id: PERSON_1_ID, is_folded: false, is_sitting_out: false },
      { user_id: PERSON_5_ID, is_folded: false, is_sitting_out: false },
    ];

    for (const [tableLabel, players] of [
      ['2-handed HU', huPlayers],
      ['4-way multiway', fourWayPlayers],
    ] as const) {
      for (const stage of ['preflop', 'flop', 'turn', 'river'] as const) {
        const emitted = opponentHudSnapshotField(
          { gameVariant: 'nlh', gameMode: 'cash', stage, players, bigBlind: 2 },
          HERO_ID,
          T0
        );
        expect(emitted.opponentHud?.family, `${tableLabel} ${stage} family`).toBe('nlh');
        const p1Entry = emitted.opponentHud!.opp[PERSON_1_ID];
        expect(p1Entry, `${tableLabel} ${stage} Person-1 present`).toBeDefined();
        if (stage !== 'preflop') {
          const xcKeys = Object.keys(p1Entry!.xc ?? {});
          expect(
            xcKeys.some((k) => k.startsWith('pf.vpip.sh.')),
            `${tableLabel} ${stage} retains pf.vpip.sh.*`
          ).toBe(true);
          expect(
            xcKeys.some((k) => k.startsWith('pf.pfr.sh.')),
            `${tableLabel} ${stage} retains pf.pfr.sh.*`
          ).toBe(true);
          expect(
            xcKeys.some((k) => k.startsWith('pf.3bet.sh.')),
            `${tableLabel} ${stage} retains pf.3bet.sh.*`
          ).toBe(true);
        }
      }
    }

    for (const count of [2, 4] as const) {
      const lSeats: SeatPlayer[] = Array.from({ length: count }, (_, idx) => {
        const uid = idx === 0 ? HERO_ID : idx === 1 ? PERSON_1_ID : idx === 2 ? PERSON_5_ID : U(2);
        return {
          seat: idx + 1,
          user_id: uid,
          username: `L-${idx + 1}`,
          stack: 200,
          bet: 0,
          totalInvested: 0,
          cards: [],
          is_folded: false,
          is_all_in: false,
          is_sitting_out: false,
          is_horse: idx === 0,
        };
      });
      const lHc = new HandController(
        {
          tableId: TABLE_ID,
          handNumber: 63990000 + count,
          gameVariant: 'nlh',
          smallBlind: 1,
          bigBlind: 2,
          rakeConfig: { percent: 5, cap: 3, noFlopNoDrop: true },
        } as HandConfig,
        lSeats,
        count
      );
      lHc.start();
      const curSeat = lHc.getState().currentPlayerSeat!;
      const curUser = lHc.getState().players.find((p) => p.seat === curSeat)!.user_id;
      const lSnap = buildLightningHorseSnapshot({
        hc: lHc,
        userId: curUser,
        seat: curSeat,
        horseProfile: {},
        variant: 'nlh',
        bigBlind: 2,
        smallBlind: 1,
        ante: 0,
        bigBlindAnte: false,
        allInOrFold: false,
        actionTimeSeconds: 15,
        actions: lHc.getState().actionHistory,
        generation: 1,
        fence: `${TABLE_ID}:l-${count}:1:pre`,
        turnStartMs: T0 - 50,
        now: T0,
      });
      expect(
        (lSnap as unknown as { opponentHud?: { family: string } }).opponentHud?.family,
        `Lightning ${count}-way opponentHud`
      ).toBe('nlh');
    }

    const runPipelineDecision = (spot: {
      label: string;
      hero: SeatPlayer;
      gs: HorseGameStateV2;
      opts?: HorseDecideOpts;
    }): { decision: HorseDecision; fires: string[] } => {
      const opts: HorseDecideOpts = {
        ...EXPLICIT_LIVE_NLH_OPTS,
        ...(spot.opts ?? {}),
        decisionTimeMs: T0,
        observeMind: false,
        telemetry: true,
      };
      const emitted = opponentHudSnapshotField(spot.gs, spot.hero.user_id, T0);
      expect(emitted.opponentHud?.family, `${spot.label} emitted HUD packet`).toBe('nlh');

      const seeds = [20261230, 100003, 777777, 42424242, 987654321];
      let firstDecision: HorseDecision | null = null;
      let firstFires: string[] = [];

      for (const s of seeds) {
        clearDecisionHud();
        installDecisionHud(emitted.opponentHud!);

        if (spot.gs.stage !== 'preflop' && emitted.opponentHud!.opp[PERSON_1_ID] !== undefined) {
          const pfrRead = decisionOpponentKnowledge(PERSON_1_ID, 'holdem.cash.preflopRaise', {
            prior: 0.22,
            atMs: T0,
          })!;
          expect(pfrRead.lifetimeLayer, `${spot.label} raw preflop layer`).toBe('raw');
        }

        mathRandomSpy.mockClear();
        seedFastRandom(s);
        seedHorseBetSizeRandom(s);
        seedHorseTimingRandom(s);
        drainFires();

        const scoped = withDecisionFireScope(() =>
          HorseLogic.decide(spot.hero, spot.gs, CASH_PROFILE.style, CASH_PROFILE.mods, opts)
        );
        const d = scoped.value;
        const fires = drainFires().map((f) => f.feature);

        expect(mathRandomSpy, `${spot.label} zero Math.random`).not.toHaveBeenCalled();
        expect(
          horsePhase6AttributionMismatch(d, { gameState: spot.gs, player: spot.hero, opts }),
          `${spot.label} phase6 attribution valid`
        ).toBeNull();
        expect(
          horseDecisionReceiptRefusalForGates(
            d,
            'nlh',
            { player: spot.hero, gameState: spot.gs, tokenCallPrice: true },
            [false],
            [false]
          ),
          `${spot.label} worker receipt valid`
        ).toBeNull();

        if (firstDecision === null) {
          firstDecision = d;
          firstFires = fires;
        } else {
          expect(d.action, `${spot.label} seed ${s} action invariant`).toBe(firstDecision.action);
          expect(d.amount ?? null, `${spot.label} seed ${s} amount invariant`).toBe(
            firstDecision.amount ?? null
          );
        }
      }

      const idMap = new Map<string, string>([
        [PERSON_1_ID, U(104)],
        [PERSON_5_ID, U(105)],
        [U(2), U(102)],
        [U(3), U(103)],
        [U(6), U(106)],
      ]);
      for (const [origId, aliasId] of idMap) {
        const prof = store.profile(origId, 'nlh');
        if (prof) {
          const clonedProf = structuredClone(prof);
          clonedProf.user = aliasId;
          stored.set(`nlh|${aliasId}`, {
            user_id: aliasId,
            family: 'nlh',
            version: 1,
            hands: clonedProf.hands,
            wm_ms: T0,
            rev: 1,
            profile: clonedProf,
          });
        }
      }
      store.warm([...idMap.values()], 'nlh', 'sit');

      for (const oppHorseFlag of [false, true] as const) {
        const swappedPlayers = spot.gs.players.map((p) =>
          p.seat === spot.hero.seat
            ? { ...p }
            : { ...p, user_id: idMap.get(p.user_id) ?? p.user_id, is_horse: oppHorseFlag }
        );
        const swappedHistory = (spot.gs.actionHistory ?? []).map((a) => ({
          ...a,
          userId: a.userId ? (idMap.get(a.userId) ?? a.userId) : a.userId,
        }));
        const swappedGs: HorseGameStateV2 = {
          ...spot.gs,
          players: swappedPlayers,
          actionHistory: swappedHistory,
          humanUserIds: oppHorseFlag
            ? []
            : swappedPlayers.filter((p) => p.seat !== spot.hero.seat).map((p) => p.user_id),
        };
        const swappedPacket = structuredClone(emitted.opponentHud!);
        const remappedOpp: typeof swappedPacket.opp = {};
        for (const [k, val] of Object.entries(swappedPacket.opp)) {
          remappedOpp[idMap.get(k) ?? k] = val;
        }
        swappedPacket.opp = remappedOpp;

        clearDecisionHud();
        installDecisionHud(swappedPacket);
        seedFastRandom(20261230);
        seedHorseBetSizeRandom(20261230);
        seedHorseTimingRandom(20261230);
        const swappedD = HorseLogic.decide(
          spot.hero,
          swappedGs,
          CASH_PROFILE.style,
          CASH_PROFILE.mods,
          opts
        );
        expect(
          swappedD.action,
          `${spot.label} identity-blind action (is_horse=${oppHorseFlag})`
        ).toBe(firstDecision!.action);
        expect(
          swappedD.amount ?? null,
          `${spot.label} identity-blind amount (is_horse=${oppHorseFlag})`
        ).toBe(firstDecision!.amount ?? null);
      }

      return { decision: firstDecision!, fires: firstFires };
    };

    const makeSixMaxPlayers = (
      activeBySeat: Record<
        number,
        { userId: string; stack: number; bet: number; totalInvested: number; isHorse: boolean }
      >
    ): SeatPlayer[] =>
      [1, 2, 3, 4, 5, 6].map((seat) => {
        const active = activeBySeat[seat];
        if (active) {
          return {
            seat,
            user_id: active.userId,
            username: `Seat-${seat}`,
            stack: active.stack,
            bet: active.bet,
            totalInvested: active.totalInvested,
            cards: [],
            is_folded: false,
            is_all_in: false,
            is_sitting_out: false,
            is_horse: active.isHorse,
          };
        }
        return {
          seat,
          user_id: U(seat),
          username: `Seat-${seat}`,
          stack: 200,
          bet: 0,
          totalInvested: 0,
          cards: [],
          is_folded: true,
          is_all_in: false,
          is_sitting_out: false,
          is_horse: true,
        };
      });

    // Scenario A (#63868803): 4-straight river (Qd Jc 9s 8h 2c), Hero 9d 6d facing Person-1 50% pot ($20 into $40) barrel -> folds!
    const players63868803 = makeSixMaxPlayers({
      1: { userId: HERO_ID, stack: 180, bet: 0, totalInvested: 20, isHorse: true },
      4: { userId: PERSON_1_ID, stack: 160, bet: 20, totalInvested: 40, isHorse: false },
    });
    const hero63868803: SeatPlayer = { ...players63868803[0]!, cards: parseCards('9d 6d') };
    const gs63868803 = {
      stateSchemaVersion: 1,
      gameVariant: 'nlh',
      gameMode: 'cash',
      format: 'cash',
      bettingStructure: 'no_limit',
      variantRules: horseVariantRulesFor('nlh'),
      stage: 'river',
      bigBlind: 2,
      smallBlind: 1,
      ante: 0,
      bigBlindAnte: false,
      allInOrFold: false,
      bombPot: false,
      boardCount: 1,
      dealerSeat: 1,
      heroSeat: 1,
      currentPlayerSeat: 1,
      dealtSeatIds: [1, 2, 3, 4, 5, 6],
      blindSeats: { smallBlind: 2, bigBlind: 3 },
      pot: 60,
      contestablePot: 60,
      pots: [{ amount: 60, eligiblePlayers: [HERO_ID, PERSON_1_ID] }],
      toCall: 20,
      currentBet: 20,
      minRaise: 20,
      lastRaise: 20,
      minRaiseTo: 40,
      maxRaiseTo: 180,
      legalActions: ['fold', 'call', 'raise'],
      communityCards: parseCards('Qd Jc 9s 8h 2c'),
      communityCards2: [],
      communityCards3: [],
      players: players63868803,
      actionHistory: [
        act(4, PERSON_1_ID, 'preflop', 'raise', 6, T0 - 30_000),
        act(1, HERO_ID, 'preflop', 'call', 6, T0 - 29_000),
        act(4, PERSON_1_ID, 'flop', 'bet', 6, T0 - 20_000),
        act(1, HERO_ID, 'flop', 'call', 6, T0 - 19_000),
        act(4, PERSON_1_ID, 'turn', 'bet', 8, T0 - 10_000),
        act(1, HERO_ID, 'turn', 'call', 8, T0 - 9_000),
        act(4, PERSON_1_ID, 'river', 'bet', 20, T0 - 2_000),
      ],
    } as unknown as HorseGameStateV2;
    const res63868803 = runPipelineDecision({
      label: '#63868803 4-straight river 50% barrel',
      hero: hero63868803,
      gs: gs63868803,
    });
    expect(res63868803.decision.action).toBe('fold');
    expect(res63868803.fires).not.toContain('holdem_river_people_prior_call');

    // Scenario B (#63873815): Paired-board turn (2c 2s Qd 4d), Hero Td Qc facing >33% barrel ($34 into $45) after flop raise -> 1-pair raise-war blocked!
    const players63873815 = makeSixMaxPlayers({
      1: { userId: HERO_ID, stack: 140, bet: 0, totalInvested: 22.5, isHorse: true },
      4: { userId: PERSON_1_ID, stack: 110, bet: 34, totalInvested: 56.5, isHorse: false },
    });
    const hero63873815: SeatPlayer = { ...players63873815[0]!, cards: parseCards('Td Qc') };
    const gs63873815 = {
      ...gs63868803,
      stage: 'turn',
      bigBlind: 1,
      smallBlind: 0.5,
      pot: 79,
      contestablePot: 79,
      pots: [{ amount: 79, eligiblePlayers: [HERO_ID, PERSON_1_ID] }],
      toCall: 34,
      currentBet: 34,
      minRaise: 34,
      lastRaise: 34,
      minRaiseTo: 68,
      maxRaiseTo: 140,
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      communityCards: parseCards('2c 2s Qd 4d'),
      players: players63873815,
      actionHistory: [
        act(1, HERO_ID, 'preflop', 'raise', 3, T0 - 30_000),
        act(4, PERSON_1_ID, 'preflop', 'call', 3, T0 - 29_000),
        act(4, PERSON_1_ID, 'flop', 'check', 0, T0 - 20_000),
        act(1, HERO_ID, 'flop', 'bet', 5, T0 - 19_000),
        act(4, PERSON_1_ID, 'flop', 'raise', 19, T0 - 18_000, true),
        act(1, HERO_ID, 'flop', 'call', 14, T0 - 17_000),
        act(4, PERSON_1_ID, 'turn', 'bet', 34, T0 - 4_000),
      ],
    } as unknown as HorseGameStateV2;
    const res63873815 = runPipelineDecision({
      label: '#63873815 paired-board turn 1-pair raise-war block',
      hero: hero63873815,
      gs: gs63873815,
    });
    expect(['call', 'fold']).toContain(res63873815.decision.action);

    // Scenario C (#63874076): OOP BB 9d Qd squeeze facing UTG open (Person-5 Nit, $6) + HJ call (Person-1 Sticky, $6) -> squeeze vetoed!
    const players63874076: SeatPlayer[] = [1, 2, 3, 4, 5, 6].map((seat) => {
      if (seat === 1) {
        return {
          seat: 1,
          user_id: HERO_ID,
          username: 'Seat-1',
          stack: 198,
          bet: 2,
          totalInvested: 2,
          cards: [],
          is_folded: false,
          is_all_in: false,
          is_sitting_out: false,
          is_horse: true,
        };
      }
      if (seat === 4 || seat === 5) {
        return {
          seat,
          user_id: seat === 4 ? PERSON_5_ID : PERSON_1_ID,
          username: `Seat-${seat}`,
          stack: 194,
          bet: 6,
          totalInvested: 6,
          cards: [],
          is_folded: false,
          is_all_in: false,
          is_sitting_out: false,
          is_horse: false,
        };
      }
      return {
        seat,
        user_id: U(seat),
        username: `Seat-${seat}`,
        stack: seat === 3 ? 199 : 200,
        bet: seat === 3 ? 1 : 0,
        totalInvested: seat === 3 ? 1 : 0,
        cards: [],
        is_folded: true,
        is_all_in: false,
        is_sitting_out: false,
        is_horse: true,
      };
    });
    const hero63874076: SeatPlayer = { ...players63874076[0]!, cards: parseCards('9d Qd') };
    const gs63874076 = {
      ...gs63868803,
      stage: 'preflop',
      dealerSeat: 2,
      heroSeat: 1,
      currentPlayerSeat: 1,
      blindSeats: { smallBlind: 3, bigBlind: 1 },
      pot: 15,
      contestablePot: 15,
      pots: [{ amount: 15, eligiblePlayers: [HERO_ID, PERSON_5_ID, PERSON_1_ID] }],
      toCall: 4,
      currentBet: 6,
      minRaise: 4,
      lastRaise: 4,
      minRaiseTo: 10,
      maxRaiseTo: 200,
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      communityCards: [],
      players: players63874076,
      actionHistory: [
        act(4, PERSON_5_ID, 'preflop', 'raise', 6, T0 - 10_000),
        act(5, PERSON_1_ID, 'preflop', 'call', 6, T0 - 9_000),
        act(6, U(6), 'preflop', 'fold', 0, T0 - 8_000),
        act(2, U(2), 'preflop', 'fold', 0, T0 - 7_000),
        act(3, U(3), 'preflop', 'fold', 0, T0 - 6_000),
      ],
    } as unknown as HorseGameStateV2;
    const res63874076 = runPipelineDecision({
      label: '#63874076 OOP BB 9dQd squeeze veto',
      hero: hero63874076,
      gs: gs63874076,
    });
    expect(res63874076.decision.action).not.toBe('raise');
    expect(res63874076.decision.action).not.toBe('all_in');

    // Scenario D (#63731427): 440bb deep turn (Kc 8d 3s 2h), Hero OOP Ad Ks top pair acting first after calling Person-5 cold 4-bet -> donk suppressed (`check`)!
    const players63731427 = makeSixMaxPlayers({
      1: { userId: HERO_ID, stack: 760, bet: 0, totalInvested: 120, isHorse: true },
      5: { userId: PERSON_5_ID, stack: 760, bet: 0, totalInvested: 120, isHorse: false },
    });
    const hero63731427: SeatPlayer = { ...players63731427[0]!, cards: parseCards('Ad Ks') };
    const gs63731427 = {
      ...gs63868803,
      stage: 'turn',
      dealerSeat: 5,
      heroSeat: 1,
      currentPlayerSeat: 1,
      blindSeats: { smallBlind: 6, bigBlind: 1 },
      pot: 243,
      contestablePot: 243,
      pots: [{ amount: 243, eligiblePlayers: [HERO_ID, PERSON_5_ID] }],
      toCall: 0,
      currentBet: 0,
      minRaise: 2,
      lastRaise: 0,
      minRaiseTo: 2,
      maxRaiseTo: 760,
      legalActions: ['check', 'bet', 'all_in'],
      communityCards: parseCards('Kc 8d 3s 2h'),
      players: players63731427,
      actionHistory: [
        act(1, HERO_ID, 'preflop', 'raise', 6, T0 - 40_000),
        act(3, U(3), 'preflop', 'raise', 20, T0 - 38_000),
        act(5, PERSON_5_ID, 'preflop', 'raise', 80, T0 - 36_000),
        act(1, HERO_ID, 'preflop', 'call', 80, T0 - 34_000),
        act(3, U(3), 'preflop', 'fold', 0, T0 - 32_000),
        act(1, HERO_ID, 'flop', 'check', 0, T0 - 20_000),
        act(5, PERSON_5_ID, 'flop', 'bet', 40, T0 - 18_000),
        act(1, HERO_ID, 'flop', 'call', 40, T0 - 16_000),
      ],
    } as unknown as HorseGameStateV2;
    const res63731427 = runPipelineDecision({
      label: '#63731427 440bb turn donk into cold-4-bettor suppressed',
      hero: hero63731427,
      gs: gs63731427,
    });
    expect(res63731427.decision.action).toBe('check');

    // Scenario E (#63869029): River nut-straight (`Qc Jd` on `Ts 9c 8h 2d 3s`) facing 50% pot river lead ($15 into $30) -> raised for value!
    const players63869029 = makeSixMaxPlayers({
      1: { userId: HERO_ID, stack: 185, bet: 0, totalInvested: 15, isHorse: true },
      4: { userId: PERSON_1_ID, stack: 170, bet: 15, totalInvested: 30, isHorse: false },
    });
    const hero63869029: SeatPlayer = { ...players63869029[0]!, cards: parseCards('Qc Jd') };
    const gs63869029 = {
      ...gs63868803,
      stage: 'river',
      dealerSeat: 1,
      heroSeat: 1,
      currentPlayerSeat: 1,
      pot: 45,
      contestablePot: 45,
      pots: [{ amount: 45, eligiblePlayers: [HERO_ID, PERSON_1_ID] }],
      toCall: 15,
      currentBet: 15,
      minRaise: 15,
      lastRaise: 15,
      minRaiseTo: 30,
      maxRaiseTo: 185,
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      communityCards: parseCards('Ts 9c 8h 2d 3s'),
      players: players63869029,
      actionHistory: [
        act(1, HERO_ID, 'preflop', 'raise', 6, T0 - 30_000),
        act(4, PERSON_1_ID, 'preflop', 'call', 6, T0 - 29_000),
        act(4, PERSON_1_ID, 'flop', 'check', 0, T0 - 20_000),
        act(1, HERO_ID, 'flop', 'bet', 9, T0 - 19_000),
        act(4, PERSON_1_ID, 'flop', 'call', 9, T0 - 18_000),
        act(4, PERSON_1_ID, 'turn', 'check', 0, T0 - 10_000),
        act(1, HERO_ID, 'turn', 'check', 0, T0 - 9_000),
        act(4, PERSON_1_ID, 'river', 'bet', 15, T0 - 2_000),
      ],
    } as unknown as HorseGameStateV2;
    const res63869029 = runPipelineDecision({
      label: '#63869029 river nut-straight lead raised for value',
      hero: hero63869029,
      gs: gs63869029,
    });
    expect(['raise', 'all_in']).toContain(res63869029.decision.action);
    if (res63869029.decision.action === 'raise') {
      expect(res63869029.decision.amount!).toBeGreaterThanOrEqual(39);
    }

    // Scenario F: VPIP-floor `72o` UTG cushion folded on >= 2-hand cushion (Classic & Lightning) and limped at 1-hand cliff!
    const playersUtg72o: SeatPlayer[] = [1, 2, 3, 4, 5, 6].map((seat) => ({
      seat,
      user_id: seat === 1 ? HERO_ID : seat === 4 ? PERSON_1_ID : seat === 5 ? PERSON_5_ID : U(seat),
      username: `Seat-${seat}`,
      stack: seat === 5 ? 199 : seat === 6 ? 198 : 200,
      bet: seat === 5 ? 1 : seat === 6 ? 2 : 0,
      totalInvested: seat === 5 ? 1 : seat === 6 ? 2 : 0,
      cards: [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      is_horse: seat === 1,
    }));
    const heroUtg72o: SeatPlayer = { ...playersUtg72o[0]!, cards: parseCards('7c 2d') };
    const baseUtgFloorGs = {
      ...gs63868803,
      stage: 'preflop',
      dealerSeat: 4,
      heroSeat: 1,
      currentPlayerSeat: 1,
      blindSeats: { smallBlind: 5, bigBlind: 6 },
      pot: 3,
      contestablePot: 3,
      pots: [{ amount: 3, eligiblePlayers: playersUtg72o.map((p) => p.user_id) }],
      toCall: 2,
      currentBet: 2,
      minRaise: 2,
      lastRaise: 0,
      minRaiseTo: 4,
      maxRaiseTo: 200,
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      communityCards: [],
      players: playersUtg72o,
      actionHistory: [],
    } as unknown as HorseGameStateV2;

    const resClassicCushion = runPipelineDecision({
      label: 'Classic VPIP-floor UTG 72o cushion fold',
      hero: heroUtg72o,
      gs: {
        ...baseUtgFloorGs,
        vpipFloor: 40,
        vpipWindowHands: 30,
        ownVpip: { hands: 30, vpip: 46.7 },
      } as HorseGameStateV2,
    });
    expect(resClassicCushion.decision.action).toBe('fold');

    const resLightningCushion = runPipelineDecision({
      label: 'Lightning VPIP-floor UTG 72o cushion fold',
      hero: heroUtg72o,
      gs: {
        ...baseUtgFloorGs,
        publicMemoryDomain: { version: 1, speed: 'lightning', ante: 'none' },
        lightningVpipFloor: { floor: 40, windowHands: 30, own: { hands: 29, vpipHands: 13 } },
      } as HorseGameStateV2,
    });
    expect(resLightningCushion.decision.action).toBe('fold');

    const resLightningCliff = runPipelineDecision({
      label: 'Lightning VPIP-floor UTG 72o 1-hand cliff limp',
      hero: heroUtg72o,
      gs: {
        ...baseUtgFloorGs,
        publicMemoryDomain: { version: 1, speed: 'lightning', ante: 'none' },
        lightningVpipFloor: { floor: 40, windowHands: 30, own: { hands: 29, vpipHands: 12 } },
      } as HorseGameStateV2,
    });
    expect(resLightningCliff.decision.action).toBe('call');

    // Scenario G (W5C #15206): <= 33% small-bet probe protection vs Person-1's store-measured elevated
    // `raiseVsSmallBet` (jddev81 profile) + anti-station bluff restraint vs Person-1's sticky `foldToBet`!
    const flopPacket = opponentHudSnapshotField(
      { gameVariant: 'nlh', gameMode: 'cash', stage: 'flop', players: huPlayers, bigBlind: 2 },
      HERO_ID,
      T0
    );
    clearDecisionHud();
    installDecisionHud(flopPacket.opponentHud!);
    const person1RaiseSmallRead = decisionOpponentKnowledge(
      PERSON_1_ID,
      'holdem.cash.raiseVsSmallBet',
      { prior: 0.12, atMs: T0 }
    );
    const person1FoldToBetRead = decisionOpponentKnowledge(PERSON_1_ID, 'holdem.cash.foldToBet', {
      prior: 0.44,
      atMs: T0,
    });
    expect(person1RaiseSmallRead?.tier).not.toBe('prior');
    expect(person1RaiseSmallRead!.p).toBeGreaterThanOrEqual(0.12 * 1.35);
    expect(person1FoldToBetRead?.tier).not.toBe('prior');
    expect(person1FoldToBetRead!.p).toBeLessThanOrEqual(0.38);

    const playersFlopW5c = makeSixMaxPlayers({
      1: { userId: HERO_ID, stack: 194, bet: 0, totalInvested: 12.5, isHorse: true },
      4: { userId: PERSON_1_ID, stack: 194, bet: 0, totalInvested: 12.5, isHorse: false },
    });
    const baseFlopW5cGs = {
      ...gs63868803,
      stage: 'flop',
      dealerSeat: 1,
      heroSeat: 1,
      currentPlayerSeat: 1,
      pot: 25,
      contestablePot: 25,
      pots: [{ amount: 25, eligiblePlayers: [HERO_ID, PERSON_1_ID] }],
      toCall: 0,
      currentBet: 0,
      minRaise: 2,
      lastRaise: 0,
      minRaiseTo: 2,
      maxRaiseTo: 194,
      legalActions: ['check', 'bet', 'all_in'],
      communityCards: parseCards('Ks Qd 6h'),
      players: playersFlopW5c,
      actionHistory: [
        act(1, HERO_ID, 'preflop', 'raise', 6, T0 - 20_000),
        act(4, PERSON_1_ID, 'preflop', 'call', 6, T0 - 19_000),
        act(4, PERSON_1_ID, 'flop', 'check', 0, T0 - 4_000),
      ],
    } as unknown as HorseGameStateV2;

    const resW5cStrongValue = runPipelineDecision({
      label: 'W5C flop AhKd strong value vs Person-1 high raiseVsSmallBet',
      hero: { ...playersFlopW5c[0]!, cards: parseCards('Ah Kd') },
      gs: baseFlopW5cGs,
      opts: { ...EXPLICIT_LIVE_NLH_OPTS, horseCoreEvIsDeterministic: true },
    });
    expect(resW5cStrongValue.decision.action).toBe('bet');
    expect(resW5cStrongValue.decision.amount! / 25).toBeGreaterThanOrEqual(0.6);

    for (const s of [11, 29, 47, 101, 20261230, 100003, 777777, 42424242, 987654321]) {
      clearDecisionHud();
      installDecisionHud(flopPacket.opponentHud!);
      seedFastRandom(s);
      seedHorseBetSizeRandom(s);
      seedHorseTimingRandom(s);
      const liveW5c = HorseLogic.decide(
        { ...playersFlopW5c[0]!, cards: parseCards('Ah Kd') },
        baseFlopW5cGs,
        CASH_PROFILE.style,
        CASH_PROFILE.mods,
        { ...EXPLICIT_LIVE_NLH_OPTS, decisionTimeMs: T0, observeMind: false }
      );
      expect(liveW5c.action).toBe('bet');
      expect(liveW5c.amount! / 25).toBeGreaterThan(0.38);
    }

    let e2eSmallProbeChecked = 0;
    const candidateMediumSpots = [
      { heroCards: 'Td Qc', board: 'Ks Qd 6h', pot: 20, stage: 'flop' as const },
      { heroCards: 'Jd 9d', board: 'As Jh 5c', pot: 20, stage: 'flop' as const },
      { heroCards: 'Qd Ts', board: 'As Qh 7c', pot: 24, stage: 'flop' as const },
      { heroCards: '8h 8c', board: 'Ks 8s 7s 6d', pot: 24, stage: 'turn' as const },
      { heroCards: '9c 9d', board: 'As Td 4c', pot: 18, stage: 'flop' as const },
      { heroCards: 'Qc Jh', board: 'Ks Qd 5c 2h', pot: 22, stage: 'turn' as const },
    ];
    for (const c of candidateMediumSpots) {
      const medPlayers = makeSixMaxPlayers({
        1: {
          userId: HERO_ID,
          stack: 200 - c.pot / 2,
          bet: 0,
          totalInvested: c.pot / 2,
          isHorse: true,
        },
        4: {
          userId: PERSON_1_ID,
          stack: 200 - c.pot / 2,
          bet: 0,
          totalInvested: c.pot / 2,
          isHorse: false,
        },
      });
      const medHero: SeatPlayer = { ...medPlayers[0]!, cards: parseCards(c.heroCards) };
      const medHistory = [
        act(1, HERO_ID, 'preflop', 'raise', 6, T0 - 25_000),
        act(4, PERSON_1_ID, 'preflop', 'call', 6, T0 - 24_000),
        ...(c.stage === 'turn'
          ? [
              act(4, PERSON_1_ID, 'flop', 'check', 0, T0 - 14_000),
              act(1, HERO_ID, 'flop', 'check', 0, T0 - 13_000),
              act(4, PERSON_1_ID, 'turn', 'check', 0, T0 - 4_000),
            ]
          : [act(4, PERSON_1_ID, 'flop', 'check', 0, T0 - 4_000)]),
      ];
      const medGs = {
        ...baseFlopW5cGs,
        stage: c.stage,
        pot: c.pot,
        contestablePot: c.pot,
        pots: [{ amount: c.pot, eligiblePlayers: [HERO_ID, PERSON_1_ID] }],
        communityCards: parseCards(c.board),
        players: medPlayers,
        actionHistory: medHistory,
      } as unknown as HorseGameStateV2;

      const stageEmitted = opponentHudSnapshotField(medGs, HERO_ID, T0);
      expect(stageEmitted.opponentHud?.family).toBe('nlh');

      for (const seed of [11, 29, 47, 101, 20261230]) {
        clearDecisionHud();
        seedFastRandom(seed);
        seedHorseBetSizeRandom(seed);
        seedHorseTimingRandom(seed);
        const withoutHud = HorseLogic.decide(
          medHero,
          medGs,
          CASH_PROFILE.style,
          CASH_PROFILE.mods,
          {
            ...EXPLICIT_LIVE_NLH_OPTS,
            omahaOpponentLifetimeHud: false,
            decisionTimeMs: T0,
            observeMind: false,
          }
        );
        if (
          withoutHud.action === 'bet' &&
          typeof withoutHud.amount === 'number' &&
          withoutHud.amount / c.pot <= 0.38
        ) {
          clearDecisionHud();
          installDecisionHud(stageEmitted.opponentHud!);
          seedFastRandom(seed);
          seedHorseBetSizeRandom(seed);
          seedHorseTimingRandom(seed);
          const withStoreHud = HorseLogic.decide(
            medHero,
            medGs,
            CASH_PROFILE.style,
            CASH_PROFILE.mods,
            {
              ...EXPLICIT_LIVE_NLH_OPTS,
              decisionTimeMs: T0,
              observeMind: false,
            }
          );
          if (withStoreHud.action === 'check') {
            e2eSmallProbeChecked++;
            break;
          }
        }
      }
    }
    expect(e2eSmallProbeChecked).toBeGreaterThanOrEqual(1);

    const playersFlopMedW5c = makeSixMaxPlayers({
      1: { userId: HERO_ID, stack: 194, bet: 0, totalInvested: 9.5, isHorse: true },
      4: { userId: PERSON_1_ID, stack: 194, bet: 0, totalInvested: 9.5, isHorse: false },
    });
    const resW5cMedProbe = runPipelineDecision({
      label: 'W5C flop TdQc medium 1-pair probe protection vs Person-1 high raiseVsSmallBet',
      hero: { ...playersFlopMedW5c[0]!, cards: parseCards('Td Qc') },
      gs: {
        ...baseFlopW5cGs,
        pot: 19,
        contestablePot: 19,
        pots: [{ amount: 19, eligiblePlayers: [HERO_ID, PERSON_1_ID] }],
        players: playersFlopMedW5c,
      } as HorseGameStateV2,
      opts: { ...EXPLICIT_LIVE_NLH_OPTS, horseCoreEvIsDeterministic: true },
    });
    if (resW5cMedProbe.decision.action === 'bet') {
      expect(resW5cMedProbe.decision.amount! / 19).toBeGreaterThan(0.38);
    } else {
      expect(resW5cMedProbe.decision.action).toBe('check');
    }

    const playersFlopAirW5c = makeSixMaxPlayers({
      1: { userId: HERO_ID, stack: 170, bet: 0, totalInvested: 30, isHorse: true },
      4: { userId: PERSON_1_ID, stack: 170, bet: 0, totalInvested: 30, isHorse: false },
    });
    const resW5cStationAirOpen = runPipelineDecision({
      label: 'W5C flop 9dQd pure-air stab restrained vs Person-1 sticky station',
      hero: { ...playersFlopAirW5c[0]!, cards: parseCards('9d Qd') },
      gs: {
        ...baseFlopW5cGs,
        pot: 60,
        contestablePot: 60,
        pots: [{ amount: 60, eligiblePlayers: [HERO_ID, PERSON_1_ID] }],
        communityCards: parseCards('Ks 8h 4c'),
        players: playersFlopAirW5c,
      } as HorseGameStateV2,
    });
    expect(resW5cStationAirOpen.decision.action).toBe('check');

    const playersTurnBluffRaiseW5c = makeSixMaxPlayers({
      1: { userId: HERO_ID, stack: 190, bet: 0, totalInvested: 10, isHorse: true },
      4: { userId: PERSON_1_ID, stack: 185, bet: 5, totalInvested: 15, isHorse: false },
    });
    const resW5cStationBluffRaise = runPipelineDecision({
      label: 'W5C paired-turn 7cQc bluff-raise vetoed vs Person-1 sticky station',
      hero: { ...playersTurnBluffRaiseW5c[0]!, cards: parseCards('7c Qc') },
      gs: {
        ...baseFlopW5cGs,
        stage: 'turn',
        pot: 25,
        contestablePot: 25,
        pots: [{ amount: 25, eligiblePlayers: [HERO_ID, PERSON_1_ID] }],
        toCall: 5,
        currentBet: 5,
        minRaise: 5,
        lastRaise: 5,
        minRaiseTo: 10,
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        communityCards: parseCards('2c 2d Th Ts'),
        players: playersTurnBluffRaiseW5c,
        actionHistory: [
          act(1, HERO_ID, 'preflop', 'raise', 6, T0 - 20_000),
          act(4, PERSON_1_ID, 'preflop', 'call', 6, T0 - 19_000),
          act(4, PERSON_1_ID, 'flop', 'check', 0, T0 - 10_000),
          act(1, HERO_ID, 'flop', 'check', 0, T0 - 9_000),
          act(4, PERSON_1_ID, 'turn', 'bet', 5, T0 - 2_000),
        ],
      } as unknown as HorseGameStateV2,
      opts: { ...EXPLICIT_LIVE_NLH_OPTS, holdemCashSmallBetBluffRaiseIsPriced: true },
    });
    expect(resW5cStationBluffRaise.decision.action).not.toBe('raise');
    expect(resW5cStationBluffRaise.decision.action).not.toBe('all_in');

    // Step 4: Zero cross-game mutation on PLO4, PLO5, and PLO6 cash decisions when NLH cash switches toggle!
    const omahaSpecs: Array<{ variant: GameVariant; hole: string }> = [
      { variant: 'plo4', hole: 'As Ks Qh Jd' },
      { variant: 'plo5', hole: 'As Ks Qh Jd Tc' },
      { variant: 'plo6', hole: 'As Ks Qh Jd Tc 9d' },
    ];
    for (const om of omahaSpecs) {
      const omPlayers = makeSixMaxPlayers({
        1: { userId: HERO_ID, stack: 185, bet: 0, totalInvested: 15, isHorse: true },
        4: { userId: PERSON_1_ID, stack: 170, bet: 15, totalInvested: 30, isHorse: false },
      });
      const omHero: SeatPlayer = { ...omPlayers[0]!, cards: parseCards(om.hole) };
      const omGs = {
        ...gs63868803,
        gameVariant: om.variant,
        bettingStructure: 'pot_limit',
        variantRules: horseVariantRulesFor(om.variant),
        stage: 'turn',
        pot: 45,
        contestablePot: 45,
        toCall: 15,
        currentBet: 15,
        minRaise: 15,
        minRaiseTo: 30,
        maxRaiseTo: 75,
        communityCards: parseCards('Ah 9s 4d 2c'),
        players: omPlayers,
        actionHistory: [act(4, PERSON_1_ID, 'turn', 'bet', 15, T0 - 2_000)],
      } as unknown as HorseGameStateV2;

      clearDecisionHud();
      seedFastRandom(20261230);
      seedHorseBetSizeRandom(20261230);
      seedHorseTimingRandom(20261230);
      const withoutNlhSwitches = HorseLogic.decide(
        omHero,
        omGs,
        CASH_PROFILE.style,
        CASH_PROFILE.mods,
        {
          omahaOpponentLifetimeHud: true,
          tokenCallPrice: true,
          decisionTimeMs: T0,
          observeMind: false,
        }
      );

      clearDecisionHud();
      seedFastRandom(20261230);
      seedHorseBetSizeRandom(20261230);
      seedHorseTimingRandom(20261230);
      const withNlhSwitches = HorseLogic.decide(
        omHero,
        omGs,
        CASH_PROFILE.style,
        CASH_PROFILE.mods,
        {
          ...EXPLICIT_LIVE_NLH_OPTS,
          decisionTimeMs: T0,
          observeMind: false,
        }
      );

      expect(withNlhSwitches.action, `${om.variant} action unchanged`).toBe(
        withoutNlhSwitches.action
      );
      expect(withNlhSwitches.amount ?? null, `${om.variant} amount unchanged`).toBe(
        withoutNlhSwitches.amount ?? null
      );
    }

    store.stop();
  });
});
