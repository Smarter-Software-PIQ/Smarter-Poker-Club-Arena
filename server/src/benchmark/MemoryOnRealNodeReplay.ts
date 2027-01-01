/**
 * THE PRODUCTION-SHAPED, MEMORY-ON REAL-NODE REPLAY (2026-12-01, PLO-OWNER lead-12 worker HARDEN; first built as lane
 * tooling by lead-10 lane PLX, plo-lead7-01TLQer8/l10-plx/src/replayD.mts; record:
 * docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md, "P6").
 *
 * WHY. Production Horses decide with opponent memory: HorseMind learns every opponent's public actions and the Omaha
 * bet-read learner learns EVERY completed hand (HorseExploitHydrator / workerRuntime): a bet given up later and a
 * showdown muck count as such, not only the bets whose cards were shown. Grades that replayed recorded decisions with
 * memory OFF, or with a bet-read record built from SHOWN hands only, missed real leaks (the PLO flop c-bet over-fold
 * +2.69 / +2.30 bb per bet; E's double count; E's re-raised-pot key) and passed options that over-called with
 * memory on. The replay lived outside the repository and imported the engine from a path in an environment
 * variable, so nothing in the build could require it or check what it ran.
 *
 * WHAT. One module the repository owns: the as-of opponent history (AsOfOpponentMemory), the as-of bet-read learner
 * fed the way production feeds it (productionBetReadHandOf: every hand, the showdown list built from the players who
 * never folded, a player not shown counted as mucked), and the replay of a job of recorded decisions per arm. It
 * refuses to run without both memories unless memory-off is asked for by name, and every output names what it ran
 * with (meta.memory, meta.betRead). Public actions, people's shown cards and the deciding Horse's own cards only.
 * CLI: server/scripts/horse-memory-replay.ts.
 *
 * THE AS-OF LIFETIME HUD PACKET (2026-12-08, PLO lead-16 worker hud-decides): production attaches to every PLO decision
 * a packet of each live opponent's lifetime public profile (OpponentHudStore.packetFor; `opponent_hud_packet_attached`
 * about 44,000 on 2026-12-08), and the options that read a player's own record decide from it. This replay installed
 * no packet, so a grade of such an option replayed it with no data about the player (the option read nothing, or the
 * population prior). With `memory.hud` (an OpponentHudAsOf over hand_history rows) every arm of every node decides with
 * the packet production would have attached: the profiles of the live opponents (every seat not folded, the decider
 * excluded) from every hand that ended before the decision, the population priors of the hand's stake when given, the
 * same buildHudPacket. It is installed only around each arm's decisions and cleared after. meta.hud names the mode.
 */
import type { GtoChartRow } from '../engine/GtoCharts.js';
import type { GtoPostflopRow } from '../engine/GtoPostflop.js';
import { earlyLookNode } from './ReplayEarlyLookState.js';
import {
  ReplayHandPlans,
  installReplayPushFoldCharts,
  installReplaySolverStore,
  replayPhaseModeOpts,
  withLiveChipState,
  replayTournamentContextUsed,
  withRecordedTournamentContext,
  replayPlanContext,
  type ReplaySolverStore,
  type ReplayStoredHudProfiles,
} from './ReplayLiveDecisionInputs.js';
import { performance } from 'node:perf_hooks';
import { HAND_OPTION_RECEIPT_OPTIONS } from '../engine/HorseHandOptionReceipts.js';
import {
  actionKind,
  isLiveDrawSeed,
  recordedBountyEvent,
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
  type ReplayBountyFigures,
  type ReplayBountyState,
} from '../engine/HorseComplaintReplay.js';
import type { ReplayBountyAsOf } from './ReplayBountyAsOf.js';
import {
  OPTION_SWITCH_PLAIN_NAMES,
  optionSwitchDecisionOpts,
  optionSwitchOffOnly,
  optionSwitchStatesFrom,
} from '../engine/HorseOptionSwitch.js';
import {
  STYLE_SWITCH_OPTIONS,
  styleSwitchBrainOpts,
  styleSwitchDecisionOpts,
} from '../engine/HorseStyleSwitch.js';
import {
  replayTrialArmSet,
  type ReplayTrialHands,
  type ReplayTrialMark,
} from './ReplayTrialState.js';
import {
  OMAHA_BET_READ_EVERY_HAND_GAMES,
  OPPONENT_RECORD_RECENT_HOURS,
  omahaBetReadEveryHandBuilder,
  omahaBetReadLearn,
  omahaBetReadLongBuilder,
  omahaBetReadReset,
  type OmahaBetReadHand,
} from '../engine/HorseOmahaBetRead.js';
import {
  holdemBetReadLearn,
  holdemBetReadLongBuilder,
  holdemBetReadReset,
} from '../engine/HorseHoldemBetRead.js';
import {
  ownRecordRowOf,
  ownRecordStoredHandsOf,
  type OwnRecordRow,
} from '../engine/HorseOwnRecordLongWindow.js';
import {
  AsOfOpponentMemory,
  decisionTimeMs,
  replayAtWithMemory,
  withSeatIds,
} from './ReplayOpponentMemory.js';
import type {
  ReplayStyleEvidenceArms,
  StyleEvidenceArmNames,
  StyleEvidenceBootReport,
} from './ReplayStyleEvidenceArms.js';
import type { ReplayEntryReadFloor } from './ReplayEntryReadFloor.js';
import { HorseMind, type HorseMindDecisionEffect } from '../engine/HorseMind.js';
import { opponentRecordSizesBySeat } from '../engine/horseDecision/opponentRecordSizes.js';
import { horseDecideOptsFromRuntimeSettings } from '../engine/runtimeSettings/apply.js';
import type { RuntimeSettingsSnapshot } from '../engine/runtimeSettings/snapshot.js';
import { installOmahaTurn4bHudProviders } from '../engine/opponentHud/OmahaTurn4bHudProviders.js';
import { horseDecisionOwnVpipGameState } from '../engine/HorseDecisionRecord.js';
import { composeObserverDecisionView, type ReplayObserverMemory } from './ReplayObserverMemory.js';
import type { ReplayOneOpponentMemory } from './ReplayOneOpponentMemory.js';
import type { ReplayMemoryArm } from './ReplayMemoryArm.js';
import { takeEntryFloorRead } from '../engine/horseDecision/entryReadFloorReceipt.js';
import { takeFloorPfrRead } from '../engine/horseDecision/floorPfrReadReceipt.js';
import { OpponentHudAsOf } from '../engine/opponentHud/OpponentHudAsOf.js';
import {
  clearDecisionHud,
  installDecisionHud,
  priorsForStake,
  type HudPopulation,
  type OpponentHudPacket,
} from '../engine/opponentHud/OpponentHud.js';
import { familyForVariant, type HudStreet } from '../engine/opponentHud/OpponentHudProfile.js';
import {
  decisionTrafficBand,
  type NodeTrafficBand,
  type TrafficBandMaps,
} from './ReplayTrafficBand.js';

/** One hand of the people export (public actions; `shown` = cards a player SHOWED at showdown). */
export interface PeopleExportHand {
  id: string;
  gv: string;
  /** a hand of two boards or a bomb pot (NLH rows of the guard's pull carry both): the NLH learner reads neither */
  cc2?: boolean;
  bomb?: boolean;
  cc?: unknown[] | null;
  players?: Array<{ seat: number; userId: string }>;
  shown?: Record<string, unknown[] | null>;
  actions?: Array<{
    seat: number;
    action: string;
    amount?: number | null;
    stage: string;
    origin?: string;
    dead?: boolean;
    pot?: number | null;
    toCall?: number | null;
  }>;
}

/**
 * The hand as production's bet-read learner receives it: EVERY hand. The showdown list is the players who never
 * folded when two or more reached the end (a live player whose cards were not shown is listed as mucked: his bet
 * is a hidden bet, not a missing hand); otherwise the players who showed. Null for a game no bet-read learner reads.
 * NLH (2026-12-21, replayaudit24): the worker hands every completed hand to holdemBetReadLearn too (what a heads-up
 * river first bet was shown to be, read by holdemRiverFacingBetPriorIsPeopleMeasured), and the boot rebuild feeds it the
 * same 72 h; the replay fed it nothing, so that option's own-record read was always empty in a replay.
 */
export function productionBetReadHandOf(h: PeopleExportHand): OmahaBetReadHand | null {
  if (!h || (h.gv !== 'plo4' && h.gv !== 'plo5' && h.gv !== 'nlh')) return null;
  const P = new Map((h.players ?? []).map((p) => [p.seat, p]));
  const shown = new Map<string, unknown[]>(
    Object.entries(h.shown ?? {}).filter((e): e is [string, unknown[]] => Array.isArray(e[1]))
  );
  const folded = new Set<string>();
  const inHand = new Set<string>();
  for (const a of h.actions ?? []) {
    const u = P.get(a.seat)?.userId;
    if (!u) continue;
    if (a.action === 'fold') folded.add(u);
    else if (!a.dead) inHand.add(u);
  }
  const live = [...inHand].filter((u) => !folded.has(u));
  const showdown =
    live.length >= 2
      ? live.map((u) => ({ user_id: u, mucked: !shown.has(u) }))
      : [...shown.keys()].map((u) => ({ user_id: u, mucked: false }));
  return {
    handKey: h.id,
    variant: h.gv,
    mode: 'cash',
    board: h.cc ?? null,
    shown,
    showdown,
    actions: (h.actions ?? [])
      .filter((a) => P.get(a.seat)?.userId)
      .map((a) => ({
        userId: P.get(a.seat)!.userId,
        action: a.action,
        amount: a.amount ?? null,
        stage: a.stage,
        origin: a.origin,
        publicNode: a.pot != null ? { pot: a.pot, toCall: a.toCall ?? 0 } : null,
      })),
  };
}

/** One day of the people export: every hand of that UTC day. */
export interface PeopleExportDay {
  dayMs: number;
  hands: PeopleExportHand[];
}

/** The process-wide bet-read learner fed as of a decision time. DEFAULT (day rule): a day is learned once the decision
 *  is at least two UTC days after it (every hand in it is then earlier than the decision), so the record a decision
 *  reads lags the player by 24-48 h. HAND AS-OF (opt-in, `handTimes` given; horse-memory-replay.ts
 *  --betread-hand-asof; docs/horse-root-causes.d/replay-betread-learns-whole-days-two-days-late.md): every export hand
 *  whose settled time is known is learned the way production learns it (workerRuntime.observeCompletedHandInMind at
 *  hand completion, HorseExploitHydrator at boot): one hand at a time, in settled order, only when it settled strictly
 *  before the decision, never the hand being decided, with its settled time as the learner's hand time (the time the
 *  fast-decay layer ages on). Hands with no known time keep the day rule. Forward only.
 *  ENGINE BOOTS (opt-in, `boots` given with `handTimes`; horse-memory-replay.ts --betread-boots;
 *  docs/horse-root-causes.d/the-replayed-bet-read-record-never-restarted-with-the-engine.md): production's record is
 *  memory only. At every engine boot each worker rebuilds it from the hands created in the last
 *  OPPONENT_RECORD_RECENT_HOURS (72; HorseExploitHydrator) and learns live after that. With the boot instants given, the
 *  record a decision reads is reset at the latest boot at or before it and holds exactly the timed hands settled later
 *  than that boot minus the window and strictly before the decision (never the decided hand). A decision before the
 *  first boot given keeps the whole record (counted in `nodesBeforeFirstBoot` by the caller's meta). Export hands with
 *  no known time are never learned while boots are given (their count is `dayRuleHands`): the window needs a time.
 *  THE HANDS THE BOOT READ DOES NOT LOAD (opt-in, `others` given with `boots`; horse-memory-replay.ts
 *  --betread-every-hand; option omahaBettorRecordCoversRaisesAndEveryHand): production's live learner learns EVERY hand
 *  a worker completes, but the boot read loads only the hands a person was dealt into. With these hands given (each
 *  with its own time), the replayed record holds them the way a worker does: a hand later than the installed boot and
 *  strictly before the decision is learned into the record (the live learner), and at each boot the hands of the 72 h
 *  before it go to the every-hand layer, one game at a time, newest first up to its cap
 *  (HorseOmahaBetRead.omahaBetReadEveryHandBuilder), which a decision reads only with that option on.
 *  A HAND'S SPEED (opt-in, `handSpeeds` given; horse-memory-replay.ts passes the history's own, 2026-12-25 sweepD;
 *  docs/horse-root-causes.d/the-replayed-bet-read-record-had-no-speed-and-no-long-layer.md): production's learner is told
 *  each hand's public speed (table or Lightning) at the boot read and at completion, and files the hand into that mode's
 *  rows too; omahaBetReadIsModeSplit reads only those. The export hand carries no speed, so the replayed mode rows were
 *  empty and that option read nothing of its own. With the speeds given a timed hand is learned with its speed.
 *  THE LONG LAYER (opt-in, `longWindow` given with `boots`; horse-memory-replay.ts --betread-long-window): production
 *  with horse.opponentRecordWindowDays above 3 loads, once per boot, the stored increments of the hands accepted in
 *  (boot - longDays, boot - 72 h], each at its age weight (workerRuntime.loadOwnRecordLongLayer), which a decision
 *  reads only with omahaOwnRecordReadsLongWindow / holdemOwnRecordReadsLongWindow on. Here the stored row of a timed
 *  export hand is the learner's own (the `sink` of omahaBetReadLearn / holdemBetReadLearn through ownRecordRowOf and
 *  ownRecordStoredHandsOf: the writer's and the reader's code), computed once, and the layer is rebuilt at each boot
 *  with the boot as its clock. No table is read and no setting is changed: the window is the caller's. */
export class AsOfBetRead {
  private readonly days: PeopleExportDay[];
  private at = 0;
  /** hands offered to the learner, hands it learned, and how many of those showed no card at all */
  hands = 0;
  learned = 0;
  learnedWithoutAShownCard = 0;
  /** NLH hands the Hold'em bet-read learner learned (its own store; counted apart from the PLO figures above) */
  nlhLearned = 0;
  /** true when built with hand times (the hand as-of rule); false = the day rule only (default) */
  readonly handAsOf: boolean;
  /** hand as-of: export hands learned by their own time, and those with no known time left on the day rule */
  readonly timedHands: number;
  readonly dayRuleHands: number;
  private readonly timed: Array<{ h: PeopleExportHand; atMs: number }> = [];
  private nextTimed = 0;
  /** hand as-of: a timed hand that came due while it was the hand being decided, learned at the next decision of
   *  another hand (production learns it at its completion; it is never dropped) */
  private held: { h: PeopleExportHand; atMs: number } | null = null;
  private throughMs = -Infinity;
  /** engine boots (ms, ascending) the record restarts at, or null (one record from the first export hand on) */
  readonly bootsMs: readonly number[] | null;
  /** the boot rebuild's window in ms (OPPONENT_RECORD_RECENT_HOURS) */
  readonly bootWindowMs = OPPONENT_RECORD_RECENT_HOURS * 3_600_000;
  /** boots: the index of the boot the installed record was rebuilt at (-1 = before the first boot given) */
  private bootAt = -1;
  /** boots: how many times the record was rebuilt, the hands in the installed record, and the decisions fed before
   *  the first boot given (they read a record that never restarted) */
  rebuilds = 0;
  inRecord = 0;
  beforeFirstBoot = 0;
  /** the hands the boot read does not load (ascending by time), or null (not given: the record of before) */
  private readonly others: Array<{ h: PeopleExportHand; atMs: number }> | null;
  private nextOther = 0;
  /** those hands: how many were given, how many the live learner learned, and how many the every-hand layer of the
   *  installed boot holds */
  readonly otherHands: number;
  othersLearnedLive = 0;
  everyHandLayerHands = 0;
  /** every history hand's public speed, or null (the record of before: pooled rows only) */
  private readonly handSpeeds: ReadonlyMap<string, 'table' | 'lightning' | null> | null;
  /** timed hands learned with a known speed (the mode rows hold exactly these) */
  learnedWithSpeed = 0;
  /** the long layer's window, or null (no layer: the record of before) */
  readonly longWindow: { longDays: number; halfLifeDays: number } | null;
  /** the stored row of each timed hand (ascending by time; null = the hand adds nothing), built once */
  private longRows: Array<{ atMs: number; row: OwnRecordRow }> | null = null;
  /** true when the hands' speeds were given */
  get speedsGiven(): boolean {
    return this.handSpeeds !== null;
  }
  /** the hands in the installed long layer (PLO4/PLO5 and NLH), and how many times it was rebuilt */
  longLayerOmahaHands = 0;
  longLayerHoldemHands = 0;
  longLayerRebuilds = 0;
  constructor(
    days: readonly PeopleExportDay[],
    handTimes: ReadonlyMap<string, number> | null = null,
    boots: readonly number[] | null = null,
    others: ReadonlyArray<{ h: PeopleExportHand; atMs: number }> | null = null,
    more: {
      handSpeeds?: ReadonlyMap<string, 'table' | 'lightning' | null> | null;
      longWindow?: { longDays: number; halfLifeDays: number } | null;
    } = {}
  ) {
    this.handSpeeds = more.handSpeeds ?? null;
    this.longWindow = more.longWindow ?? null;
    if (this.longWindow !== null) {
      if (boots === null)
        throw new Error(
          'AsOfBetRead: the long layer needs the engine boots (it is loaded once per boot)'
        );
      const { longDays, halfLifeDays } = this.longWindow;
      if (!Number.isInteger(longDays) || longDays * 24 <= OPPONENT_RECORD_RECENT_HOURS)
        throw new Error('AsOfBetRead: the long window must be whole days above the boot read');
      if (!(halfLifeDays > 0)) throw new Error('AsOfBetRead: the half-life must be above 0');
    }
    if (others !== null && boots === null)
      throw new Error('AsOfBetRead: the hands the boot read does not load need the engine boots');
    this.others =
      others === null
        ? null
        : [...others]
            .filter((x) => Number.isFinite(x.atMs))
            .sort((a, b) => a.atMs - b.atMs || (a.h.id < b.h.id ? -1 : a.h.id > b.h.id ? 1 : 0));
    this.otherHands = this.others?.length ?? 0;
    if (boots !== null) {
      if (handTimes === null)
        throw new Error('AsOfBetRead: engine boots need the hand times (hand as-of)');
      if (boots.length === 0 || boots.some((b) => !Number.isFinite(b)))
        throw new Error('AsOfBetRead: engine boots must be one or more finite instants');
    }
    this.bootsMs = boots === null ? null : [...boots].sort((a, b) => a - b);
    const sorted = [...days].sort((a, b) => a.dayMs - b.dayMs);
    this.handAsOf = handTimes !== null;
    if (handTimes) {
      const known = (h: PeopleExportHand) => {
        const t = handTimes.get(h.id);
        return t !== undefined && Number.isFinite(t);
      };
      this.days = sorted.map((d) => ({ dayMs: d.dayMs, hands: d.hands.filter((h) => !known(h)) }));
      for (const d of sorted)
        for (const h of d.hands) if (known(h)) this.timed.push({ h, atMs: handTimes.get(h.id)! });
      this.timed.sort(
        (a, b) => a.atMs - b.atMs || (a.h.id < b.h.id ? -1 : a.h.id > b.h.id ? 1 : 0)
      );
    } else this.days = sorted;
    this.timedHands = this.timed.length;
    this.dayRuleHands = this.days.reduce((n, d) => n + d.hands.length, 0);
    omahaBetReadReset();
    holdemBetReadReset();
    if (this.longWindow !== null) this.buildLongRows();
  }
  /** The hand as the learner is told it: with its time and, when the speeds were given, its public speed. */
  private learnerHandOf(h: PeopleExportHand, atMs: number | null): OmahaBetReadHand | null {
    const hand = productionBetReadHandOf(h);
    if (!hand) return null;
    const speed = this.handSpeeds?.get(h.id) ?? null;
    return {
      ...hand,
      ...(atMs !== null ? { handTimestampMs: atMs } : {}),
      ...(speed !== null ? { speed } : {}),
    };
  }
  /** The stored row of every timed hand, once: each hand is learned into a scratch record with the writer's sink and
   *  the record is reset after (the constructor's state). The rows are what production's writer would have stored. */
  private buildLongRows(): void {
    const rows: Array<{ atMs: number; row: OwnRecordRow }> = [];
    for (const { h, atMs } of this.timed) {
      const hand = this.learnerHandOf(h, atMs);
      if (!hand) continue;
      if (h.gv === 'nlh') {
        if (h.cc2 === true || h.bomb === true) continue;
        holdemBetReadLearn(hand, (incs) => {
          const row = ownRecordRowOf(h.id, 'nlh', atMs, this.handSpeeds?.get(h.id) ?? null, incs);
          if (row) rows.push({ atMs, row });
        });
      } else if (h.gv === 'plo4' || h.gv === 'plo5') {
        const family = h.gv;
        omahaBetReadLearn(hand, (incs, speed) => {
          const row = ownRecordRowOf(h.id, family, atMs, speed, incs);
          if (row) rows.push({ atMs, row });
        });
      }
    }
    omahaBetReadReset();
    holdemBetReadReset();
    this.longRows = rows;
  }
  /** A boot with a long window: the stored hands of (boot - longDays, boot - 72 h] become the long layer of the record
   *  just reset, weighted by their age at the boot (production's loadOwnRecordLongLayer with the boot as `now`). */
  private rebuildLongLayer(from: number, bootMs: number): void {
    const w = this.longWindow!;
    const since = bootMs - w.longDays * 86_400_000;
    const stored = ownRecordStoredHandsOf(
      this.longRows!.filter((x) => x.atMs > since && x.atMs <= from).map((x) => x.row)
    );
    const window = { ...w, throughMs: from, nowMs: bootMs };
    const ob = omahaBetReadLongBuilder(window);
    const hb = holdemBetReadLongBuilder(window);
    this.longLayerOmahaHands = ob ? ob.add(stored.omaha) : 0;
    this.longLayerHoldemHands = hb ? hb.add(stored.holdem) : 0;
    ob?.commit();
    hb?.commit();
    this.longLayerRebuilds++;
  }
  /** A boot: the hands of (from, boot] the boot read does not load become the every-hand layer (the reset dropped the
   *  one before), one game at a time, newest first; the live learner goes on from the boot. */
  private rebuildEveryHand(from: number, bootMs: number): void {
    const others = this.others!;
    let lo = 0;
    while (lo < others.length && others[lo]!.atMs <= from) lo++;
    let hi = lo;
    while (hi < others.length && others[hi]!.atMs <= bootMs) hi++;
    this.nextOther = hi;
    this.everyHandLayerHands = 0;
    for (const game of OMAHA_BET_READ_EVERY_HAND_GAMES) {
      const b = omahaBetReadEveryHandBuilder(game, {
        sinceMs: from,
        throughMs: bootMs,
        nowMs: bootMs,
      });
      if (!b) continue;
      const hands: OmahaBetReadHand[] = [];
      for (let i = hi - 1; i >= lo; i--) {
        const x = others[i]!;
        if (x.h.gv !== game) continue;
        const hand = productionBetReadHandOf(x.h);
        if (hand) hands.push({ ...hand, handTimestampMs: x.atMs });
      }
      this.everyHandLayerHands += b.add(hands);
      b.commit();
    }
  }
  private learnOne(h: PeopleExportHand, atMs: number | null): void {
    const hand = this.learnerHandOf(h, atMs);
    if (!hand) return;
    if (h.gv === 'nlh') {
      // the Hold'em learner of the same worker call (workerRuntime, HorseExploitHydrator.hydrateOmahaBetRead)
      if (
        h.cc2 !== true &&
        h.bomb !== true &&
        holdemBetReadLearn({ ...hand, handTimestampMs: atMs })
      )
        this.nlhLearned++;
      return;
    }
    this.hands++;
    if (omahaBetReadLearn(hand)) {
      this.learned++;
      this.inRecord++;
      if (hand.shown.size === 0) this.learnedWithoutAShownCard++;
      if (hand.speed === 'table' || hand.speed === 'lightning') this.learnedWithSpeed++;
    }
  }
  /** Learn everything due at `tMs`; `excludeHandId` is the hand being decided (hand as-of only: it is never learned
   *  into its own decision). Returns the running learned count. */
  learnThrough(tMs: number, excludeHandId: string | null = null): number {
    if (this.handAsOf) {
      if (!Number.isFinite(tMs)) throw new Error('AsOfBetRead.learnThrough: time is not finite');
      if (tMs < this.throughMs)
        throw new Error(
          'AsOfBetRead.learnThrough: time went backwards (feed decisions in time order)'
        );
      this.throughMs = tMs;
      if (this.bootsMs) {
        // the latest engine boot at or before the decision: the record restarts there, from the window before it
        let b = this.bootAt;
        while (b + 1 < this.bootsMs.length && this.bootsMs[b + 1]! <= tMs) b++;
        if (b !== this.bootAt) {
          this.bootAt = b;
          this.rebuilds++;
          omahaBetReadReset();
          holdemBetReadReset();
          this.inRecord = 0;
          this.held = null;
          const from = this.bootsMs[b]! - this.bootWindowMs;
          let i = 0;
          while (i < this.timed.length && this.timed[i]!.atMs <= from) i++;
          this.nextTimed = i;
          if (this.others) this.rebuildEveryHand(from, this.bootsMs[b]!);
          if (this.longWindow !== null) this.rebuildLongLayer(from, this.bootsMs[b]!);
        }
        if (this.bootAt < 0) this.beforeFirstBoot++;
      }
      if (this.held && this.held.h.id !== excludeHandId) {
        const { h, atMs } = this.held;
        this.held = null;
        this.learnOne(h, atMs);
      }
      while (this.nextTimed < this.timed.length && this.timed[this.nextTimed]!.atMs < tMs) {
        const x = this.timed[this.nextTimed++]!;
        if (x.h.id === excludeHandId) this.held = x;
        else this.learnOne(x.h, x.atMs);
      }
      // the live learner: every hand a worker completed since the installed boot, the boot read's kind or not
      if (this.others)
        while (this.nextOther < this.others.length && this.others[this.nextOther]!.atMs < tMs) {
          const x = this.others[this.nextOther++]!;
          const before = this.learned;
          this.learnOne(x.h, x.atMs);
          if (this.learned !== before) this.othersLearnedLive++;
        }
    }
    if (this.bootsMs) return this.inRecord;
    while (this.at < this.days.length && tMs >= this.days[this.at]!.dayMs + 2 * 86_400_000) {
      for (const h of this.days[this.at]!.hands) this.learnOne(h, null);
      this.at++;
    }
    return this.learned;
  }
}

/**
 * The engine boot instants of a --betread-boots file: a non-empty array of ISO instants WITH a zone (a Postgres
 * timestamptz text such as `2026-12-10 22:00:41.882607+00` is accepted) or epoch milliseconds, returned ascending.
 * Anything else throws: an instant read in the wrong zone would restart the record at the wrong hand.
 */
export function engineBootInstantsOf(raw: unknown): number[] {
  if (!Array.isArray(raw) || raw.length === 0)
    throw new Error('engine boots: a JSON array of one or more boot instants is required');
  return raw
    .map((x) => {
      const text = typeof x === 'string' ? x.trim() : '';
      const t =
        typeof x === 'number'
          ? x
          : /(Z|[+-]\d{2}(:?\d{2})?)$/.test(text)
            ? Date.parse(text.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00'))
            : NaN;
      if (!Number.isFinite(t))
        throw new Error(`engine boots: not an instant with a zone: ${String(x)}`);
      return t;
    })
    .sort((a, b) => a - b);
}

export interface MemoryInputs {
  history: AsOfOpponentMemory | null;
  betRead: AsOfBetRead | null;
  /** Only by name: a memory-off run is never the default and is stamped as such in every output. */
  allowMemoryOff?: boolean;
  /**
   * The as-of lifetime HUD (horse-memory-replay.ts --hud-asof): when given, every decision is made with the packet
   * production would have attached (hudPacketAsOf). Absent: no packet is installed (meta.hud 'none').
   */
  hud?: ReplayHudAsOf | null;
  /**
   * The bounty figures of bounty-event nodes recorded without them (horse-memory-replay.ts --bounty-asof;
   * ReplayBountyAsOf). A node in a bounty event that neither recorded its figures nor gets them here is REFUSED
   * (line.refused 'bounty_figures_missing'), never replayed as a regular event.
   */
  bounty?: ReplayBountyAsOf | null;
  /**
   * The style maps each arm reads (horse-memory-replay.ts --style-evidence-every-hand; ReplayStyleEvidenceArms): an
   * own-tables arm reads the maps of the worker that owns the decision's table, a floor arm
   * (styleEvidenceIsTheSameOnEveryWorker on) the floor's view as of the decision. Needs `history`. Absent: every
   * arm reads the replay memory's own style maps, as before.
   */
  styleEvidence?: ReplayStyleEvidenceArms | null;
  /**
   * observerEntryReadsTheFloorRecordWindowed (horse-memory-replay.ts --entry-floor; ReplayEntryReadFloor): an arm whose
   * options turn the option on reads the entry-read floor's windows as of the decision, laid beside the replay memory's
   * sandbox. Needs `history`. Absent: no arm reads a floor window.
   */
  entryFloor?: ReplayEntryReadFloor | null;
  /** horseHoldsOneMemoryOfAnOpponent: the one-memory store as of each decision, read by an arm with the option on. */
  oneMemory?: ReplayOneOpponentMemory | null;
  /**
   * The deciding Horse's own observer view (horse-memory-replay.ts --observer-memory; ReplayObserverMemory): each
   * decision reads the view the live worker decides in (observerReads.ts), the floor memory's per-opponent exploit
   * rows laid over it and the hand in flight observed into it (composeObserverDecisionView). Needs `history`. Absent:
   * every Horse reads the one floor memory, as before (meta.observer 'none').
   */
  observer?: ReplayObserverMemory | null;
}
export interface MemoryMode {
  memory: 'on' | 'off';
  betRead: 'production' | 'none';
  /** 'asof' = the as-of lifetime HUD packet was installed for every decision; 'none' = no packet */
  hud: 'asof' | 'none';
  /** the population priors of the packets: 'file' = the stored population rows given, 'none' = empty priors */
  hudPriors: 'file' | 'none';
  /** 'asof' = bounty-event nodes without recorded figures were rebuilt as of the decision; 'none' = only recorded figures */
  bounty: 'asof' | 'none';
  /** present only with --betread-hand-asof: the bet-read record was learned hand by hand as of each decision
   *  (absent = the default day rule, a record 24-48 h late) */
  betReadAsOf?: 'hand';
  /** present only with --betread-boots: how many engine boots the bet-read record restarts at (each rebuilt from the
   *  72 h before it, as production's workers rebuild it); absent = one record that never restarts */
  betReadBoots?: number;
  /** the hands the boot read does not load were given (--betread-every-hand): their count */
  betReadEveryHand?: number;
  /** the bet-read learner was told each hand's public speed (the mode rows are filled as production fills them) */
  betReadSpeed?: 'history';
  /** the long layer was rebuilt at each boot from the export hands (--betread-long-window): its window in days */
  betReadLongWindowDays?: number;
}

/** The as-of HUD input: hand_history rows (OpponentHudAsOf) and, optionally, the stored population of each family. */
export interface ReplayHudAsOf {
  asOf: OpponentHudAsOf;
  /** the stored '*' population row of each family (parseHudPopulation); absent family = empty priors */
  population?: Partial<Record<string, HudPopulation>> | null;
}

/**
 * The packet production would have attached to this decision: the live opponents' (every seat not folded with a user
 * id, the decider excluded; OpponentHudStore's opponentIds) lifetime profiles from every hand that ended before
 * `atMs`, the hand's own hand never counted, priors of the hand's stake. Null outside a HUD family.
 */
export function hudPacketAsOf(
  hud: ReplayHudAsOf,
  input: {
    handId: string;
    variant: string;
    street: string;
    atMs: number;
    heroId: string;
    players: ReadonlyArray<{ user_id?: unknown; is_folded?: unknown }>;
    bigBlind: number | null;
  }
): OpponentHudPacket | null {
  const family = familyForVariant(input.variant);
  if (!family) return null;
  const opponents = [
    ...new Set(
      input.players
        .filter((p) => p && p.is_folded !== true && typeof p.user_id === 'string')
        .map((p) => p.user_id as string)
    ),
  ]
    .filter((u) => u !== input.heroId)
    .sort();
  const pop = hud.population?.[family];
  const street: HudStreet =
    input.street === 'flop' || input.street === 'turn' || input.street === 'river'
      ? input.street
      : 'preflop';
  return hud.asOf.packetAt(
    input.atMs,
    family,
    opponents,
    pop ? priorsForStake(pop, input.bigBlind) : {},
    street,
    input.handId
  );
}

/** What the replay runs with; refuses a run without both memories unless memory-off is asked for by name. */
export function memoryModeOf(inputs: MemoryInputs): MemoryMode {
  const mode: MemoryMode = {
    memory: inputs.history ? 'on' : 'off',
    betRead: inputs.betRead ? 'production' : 'none',
    hud: inputs.hud ? 'asof' : 'none',
    hudPriors: inputs.hud?.population ? 'file' : 'none',
    bounty: inputs.bounty ? 'asof' : 'none',
  };
  if (inputs.betRead?.handAsOf) mode.betReadAsOf = 'hand';
  if (inputs.betRead?.bootsMs) mode.betReadBoots = inputs.betRead.bootsMs.length;
  if (inputs.betRead && inputs.betRead.otherHands > 0)
    mode.betReadEveryHand = inputs.betRead.otherHands;
  if (inputs.betRead?.speedsGiven) mode.betReadSpeed = 'history';
  if (inputs.betRead?.longWindow) mode.betReadLongWindowDays = inputs.betRead.longWindow.longDays;
  if ((mode.memory === 'off' || mode.betRead === 'none') && inputs.allowMemoryOff !== true)
    throw new Error(
      'memory-on replay: opponent history and the production bet-read learner are both required (a memory-off grade missed the leaks of 2026-11-28); pass allowMemoryOff to run without them, and the output says so'
    );
  return mode;
}

export interface SwitchRow {
  option: string;
  state: string;
}
export interface ReplayJob {
  hands: Array<{
    hand: ExtractedHand;
    nodes: Array<{
      seat: number;
      street: string;
      ord: number;
      tag?: string | null;
      /**
       * The live decision record of this node (the stored Horse decision record, record-only fields; the guard's pull step
       * attaches it, inputs24 2026-12-21): `ov` is PINNED into the replayed state (the Horse's own judged VPIP, which
       * the stored public node leaves out), `or` is compared with the replay memory's own (line.inputs), `a` is the
       * action the live decision took. Absent on hands dealt before the fields existed.
       */
      record?: {
        a?: string;
        or?: Array<[number, number]>;
        ov?: unknown;
        w?: number;
        hi?: unknown;
        /** an early look's action count (HorseDecisionRecord `el`): the stored node is the state at the turn */
        el?: unknown;
        /** the live decision's own draw seed (HorseDecisionRecord `rs`): the live arm is replayed once more on it */
        rs?: unknown;
        /** the tournament context the live decision read (HorseDecisionRecord `tc`, its block resolved by the job) */
        tc?: unknown;
      };
    }>;
  }>;
}
export interface ReplayLine {
  hand: string;
  seat: number;
  street: string;
  ord: number;
  tag: string | null;
  /** the hand is one an option trial flipped (ReplayTrialState; --trial-hands): the trial, the hand's recorded state and,
   *  on a flipped node, the option's state every arm was decided with. Absent for every other hand. */
  trial?: ReplayTrialMark;
  learned?: number;
  /** with --observer-memory: the hands the deciding Horse's observer view has learned */
  observerLearned?: number;
  /** the own-VPIP floor read: 'recorded' = pinned from the live record's `ov`; 'none_recorded' = the record has none
   *  (no floor, or a record from before the field); 'no_record' = the node carries no live record; 'unreadable' = the
   *  record carries an `ov` the pin refuses (the job altered it: never replayed as if the table had no figure) */
  ownVpip?: 'recorded' | 'none_recorded' | 'no_record' | 'unreadable';
  /** tournament nodes: how the replayed decision got its tournament context (ReplayLiveDecisionInputs, record `tc`) */
  tournamentContext?: import('./ReplayLiveDecisionInputs.js').ReplayTournamentContext;
  /** which context the decision read: the recorded one, the rebuilt incomplete form, or the captured stage alone */
  tournamentContextUsed?: import('./ReplayLiveDecisionInputs.js').ReplayTournamentContextUsed;
  /** the status the read context states of itself (`complete`, `incomplete`, ...); absent on the captured stage alone */
  tournamentContextStatus?: string;
  /** recorded_inexact only: which recorded input is past a cap or was not storable */
  tournamentContextInexact?: string[];
  /** with a live record: whether the live decision carried an opponent HUD packet (its record's `hi`) */
  liveHud?: boolean;
  /** the live decision was a Lightning early look (record `el`): the actions it saw and the actions the replayed state
   *  holds; when they differ the replay did not decide on the state the live decision read */
  earlyLook?: {
    saw: number;
    /** the actions the replayed state holds: equal to `saw` once the early state is rebuilt */
    replayed: number;
    /** rebuilt only: the actions the stored node (the state at the seat's turn) held */
    atTurn?: number;
    /** rebuilt only: the stored nodes of the hand the engine reproduced on the way */
    checked?: number;
    /** why the early state could not be rebuilt; the stored state was replayed and the guard names the node */
    refused?: string;
  };
  betReadLearned?: number;
  recorded?: string;
  /** the Horse carried a plan from an earlier decision of this hand into this one (ReplayHandPlans) */
  planCarried?: boolean;
  /** the pot at the decision in big blinds (the unit a size change is judged in) */
  potBb?: number;
  /**
   * The opponent's traffic band (ReplayTrafficBand.ts; adapt-audit build 1): top1 / top3 / rest by contribution to the
   * game's Omaha people fit data, `horse` with no person left in the hand, `unbanded` when the run had no band file.
   * On every line whose node was found, so every grade splits by it mechanically. Measurement only.
   */
  opponentBand?: NodeTrafficBand;
  /** people still in the hand at the decision (the decider excluded) */
  opponentPeople?: number;
  /** with the as-of HUD: how many live opponents had a lifetime profile in the installed packet */
  hudOpponents?: number;
  /** what the replayed state knew about bounties (HorseComplaintReplay.stateAt): never absent on a found node */
  bounty?: ReplayBountyState;
  /** the node was not replayed, and why ('bounty_figures_missing': a bounty event replayed without its figures) */
  refused?: string;
  /**
   * Per arm: the kind counts, the receipts, and per seed (in seed order) the kind and the amount of every wager in big
   * blinds. The amounts are required: a grade that compares arms by kind only is blind to a size change
   * (replayArmChanges; law aGradedReplayRecordsAmountsWhenBothArmsBet).
   */
  /** with style evidence arms: the floor hands learned so far, and for each floor arm whether a row it read
   *  differs from each own-tables arm's rows (and whether its view was complete as of the decision) */
  styleEvidenceLearned?: number;
  /** with the entry-read floor: the floor hands learned so far, and for each arm that read it the players with a
   *  window and whether any of the three reads differs from the replay memory's own (the change marker, bar B8) */
  entryFloorLearned?: number;
  entryFloor?: Record<string, { players: number; differs: boolean }>;
  /** horseHoldsOneMemoryOfAnOpponent: hands held on the seated opponents, summed, that an arm with it on read */
  oneMemoryHeld?: Record<string, number>;
  /** preflopRaiseReadsTheFloorRecordWindowed: for each arm that read the floor's pfr windows, the players with a window
   *  and whether the pfr rate differs from the replay memory's own (the change marker, BARS-B2 B8) */
  floorPfr?: Record<string, { players: number; differs: boolean }>;
  styleEvidence?: Record<string, { differs: Record<string, boolean>; asOfComplete: boolean }>;
  /**
   * WHAT THE REPLAY HELD AT THE NODE (2026-12-21, inputs24), read by the live worker's own reader
   * (opponentRecordSizesBySeat) from the replay memory before any arm decides: `or` = [opponent seat, hands of him
   * the replay memory holds], the field the live decision record stores as `or`. The guard replay compares the two
   * (scripts/ops/horse-replay-inputs-check.mjs). Measurement only: nothing decides on it.
   */
  inputs?: {
    or: Array<[number, number]>;
    memory: 'observer' | 'floor';
    /** the live record's own `or` at this node, when the job carries the record */
    recordedOr?: Array<[number, number]>;
  };
  arms?: Record<
    string,
    {
      kinds: Record<string, number>;
      receipts: string[];
      /** per seed, the option receipt texts the live hand would have kept: decisions an option CHANGED (memory on) */
      handReceipts?: string[][];
      seeds: Array<{ k: string; bb: number | null; br?: unknown }>;
      /** the decision on the LIVE decision's own draw seed (record `rs`), when the job carries one: with the inputs the
       *  live worker held it is the live action, whatever the decision rolls (replay35, 2026-12-25) */
      exact?: { k: string; bb: number | null };
      /** wall milliseconds per decision (mean over the seeds) of this arm at this node: the cost figure */
      ms?: number;
    }
  >;
  error?: string;
}

/** The arms' option sets: `off` = the switch rows as production holds them; each arm adds options on (`-name`: off). */
export function armsOf(
  rows: readonly SwitchRow[],
  armSpecs: Readonly<Record<string, readonly string[]>> = {}
): {
  style: Record<string, string>;
  arms: Record<string, Record<string, 'on' | 'off'>>;
  dropped: string[];
} {
  const style: Record<string, string> = Object.fromEntries(
    STYLE_SWITCH_OPTIONS.map((o: string) => [o, 'off'])
  );
  const base: Record<string, 'on' | 'off'> = {};
  const dropped: string[] = [];
  for (const r of rows) {
    if ((STYLE_SWITCH_OPTIONS as readonly string[]).includes(r.option)) style[r.option] = r.state;
    else if (!OPTION_SWITCH_PLAIN_NAMES.includes(r.option)) dropped.push(`${r.option}:${r.state}`);
    else if (r.state === 'on' && optionSwitchOffOnly(r.option)) {
      base[r.option] = 'off';
      dropped.push(`${r.option}:on>off`);
    } else if (r.state === 'on' || r.state === 'off') base[r.option] = r.state;
    else dropped.push(`${r.option}:${r.state}`);
  }
  const arms: Record<string, Record<string, 'on' | 'off'>> = { off: base };
  for (const [arm, list] of Object.entries(armSpecs)) {
    const set = { ...base };
    for (const o of list) {
      if (!o.startsWith('-')) {
        set[o] = 'on';
        continue;
      }
      // `-name` turns a registered option OFF in this arm: what one rule of the production set forces is the decision
      // with it off (sweepH, 2026-12-25). An unknown name is refused, never read as "nothing changed".
      const name = o.slice(1);
      if (!OPTION_SWITCH_PLAIN_NAMES.includes(name))
        throw new Error(`arm ${arm}: ${name} is not a registered option to turn off`);
      set[name] = 'off';
    }
    if (optionSwitchStatesFrom(set) === null)
      throw new Error(`arm ${arm}: the registry refuses the set`);
    arms[arm] = set;
  }
  return { style, arms, dropped };
}

/** The brain options of one arm for one deciding Horse, exactly as replayJob builds them (laws and cost laws). */
export function armDecisionOpts(
  rows: readonly SwitchRow[],
  armSpecs: Readonly<Record<string, readonly string[]>>
): (arm: string, horseId: string) => Record<string, unknown> {
  const { style, arms } = armsOf(rows, armSpecs);
  return (arm, horseId) => ({
    ...styleSwitchBrainOpts(styleSwitchDecisionOpts(style as never, horseId, false)),
    ...optionSwitchDecisionOpts(optionSwitchStatesFrom(arms[arm]!)!),
  });
}

/**
 * THE PUBLISHED RUNTIME SETTINGS, AS THE WORKER READS THEM (2026-12-21, replayaudit24). Every live decision carries the
 * decision options its hand's settings snapshot sets (the game an omaha* option is confined to, the games of the
 * ten-hand VPIP window, a tuned constant). The replay passed none, so an option published for one game acted in both:
 * omahaFlopRaiseIsPriced (PLO5 only) raised or folded PLO4 flops and omahaRiverBetPriorReadsHisFrequency (PLO4 only)
 * called PLO5 rivers no live Horse called. One function for both: the worker's own horseDecideOptsFromRuntimeSettings.
 */
export function replayRuntimeSettingOpts(
  values: Readonly<Record<string, number>> | null | undefined
): Record<string, unknown> {
  if (!values) return {};
  return { ...(horseDecideOptsFromRuntimeSettings({ values } as RuntimeSettingsSnapshot) ?? {}) };
}

/**
 * Replays every node of the job, in decision-time order, on every arm: the memories learn up to each decision first.
 * Calls `onLine` per node. Returns the meta line every output begins with.
 */
export function replayJob(
  job: ReplayJob,
  rows: readonly SwitchRow[],
  opts: {
    seeds: readonly number[];
    armSpecs?: Readonly<Record<string, readonly string[]>>;
    memory: MemoryInputs;
    onLine: (line: ReplayLine) => void;
    /** the band file's maps (horse-memory-replay.ts --bands); absent: every line says `unbanded` */
    bands?: TrafficBandMaps | null;
    /** what a live decision holds besides hand and memory (ReplayLiveDecisionInputs.ts); each absent part is named in
     *  the output's meta: the solver open-node store and the stored lifetime profiles of the opponents who have one */
    liveInputs?: {
      solverStore?: readonly GtoPostflopRow[] | null;
      pushFoldCharts?: readonly GtoChartRow[] | null;
      storedProfiles?: ReplayStoredHudProfiles | null;
    } | null;
    /** the published runtime settings (horse-memory-replay.ts --runtime-settings); absent: the compiled defaults */
    runtimeSettings?: Readonly<Record<string, number>> | null;
    /** the hands an option trial flipped and what to do with them (ReplayTrialState; --trial-hands with
     *  --trial-treated honour | exclude); absent: every hand is decided with the one switch set, as before */
    trial?: ReplayTrialHands | null;
  }
): {
  meta: MemoryMode & {
    seeds: number[];
    arms: string[];
    dropped: string[];
    bands: 'file' | 'none';
    /** 'published' = the decision options of the settings given; 'compiled' = none given: every scoped option acts in
     *  every game it can, which production does not do */
    runtimeSettings: 'published' | 'compiled';
    /** 'loaded' = the solver open-node store a live Hold'em decision with nothing to call reads; 'none' = empty */
    solverStore: ReplaySolverStore;
    /** 'rebuilt' = the platform's shared row of every seated player was rebuilt from the history as of each decision
     *  (--platform-rows), as the live worker holds it; 'none' = the decisions read no such row (replay35, 2026-12-25) */
    platformRows: 'rebuilt' | 'none';
    /** the opponents' own answers to a re-raise and to a 3-bet (learnHistoryAnswerRecords), rebuilt with the platform rows */
    answerRecords: 'rebuilt' | 'none';
    /** 'loaded' = the no-ante push/fold charts a short live Hold'em stack answers from before the flop; 'none' = empty */
    pushFoldCharts: ReplaySolverStore;
    /** stored lifetime profiles laid over the as-of HUD packet (players); 0 = none given */
    storedHudProfiles: number;
    /** decisions whose Horse carried a plan from an earlier street of the hand (memory on only) */
    planCarried: number;
    /** 'live-writer' = arms.<arm>.handReceipts holds the texts the live worker writes for the hand (memory on) */
    handReceipts: 'live-writer' | 'none';
    /** the options whose changes the live writer records; any other option is silent on both sides */
    handReceiptOptions: readonly string[];
    /** which opponent memory every decision read (ReplayMemoryArm.ts); a verdict copies it */
    memoryArm: ReplayMemoryArm;
    /** 'none' = every Horse read the one floor memory; else the observer views' window and counts (ReplayObserverMemory) */
    observer: 'none' | { window: number; views: number; rebuilds: number; viewKey?: string };
    /** present only with --trial-hands: the mode, the trials, and the nodes flipped, refused and kept */
    trial?: ReturnType<ReplayTrialHands['meta']>;
    /** present only with style evidence arms: the floor hands given and learned, the arms, the floor arm's
     *  counters and every engine boot's seed report */
    styleEvidence?: {
      hands: number;
      learned: number;
      skipped: number;
      arms: StyleEvidenceArmNames;
      floor: ReturnType<ReplayStyleEvidenceArms['floorStats']>;
      boots: StyleEvidenceBootReport[];
    };
  };
} {
  const mode = memoryModeOf(opts.memory);
  const { style, arms, dropped } = armsOf(rows, opts.armSpecs);
  // THE LIFETIME-HUD RULE PROVIDERS, AS THE WORKER INSTALLS THEM (inputs24, 2026-12-21). The decision worker installs
  // them at start and before every decision (workerRuntime: installOmahaTurn4bHudProviders); they read the installed
  // decision HUD packet, so with no packet every read is null exactly as in a worker without one. The replay never
  // installed them, so every lifetime record a river opening reads (his first-wager fold record, stab defence, strong-
  // hand check, c-bet raise) was null even with --hud-asof: Dec 21, river openings with a person disagreed with live
  // 16-18% beyond their own draws (NLH, PLO4). Installed here by the worker's own function.
  installOmahaTurn4bHudProviders();
  const solverRows = opts.liveInputs?.solverStore ?? null;
  if (solverRows) installReplaySolverStore(solverRows);
  const chartRows = opts.liveInputs?.pushFoldCharts ?? null;
  if (chartRows) installReplayPushFoldCharts(chartRows);
  const storedProfiles = opts.liveInputs?.storedProfiles ?? null;
  const plans = new ReplayHandPlans();
  let planCarried = 0;
  const settingOpts = replayRuntimeSettingOpts(opts.runtimeSettings);
  const brainOpts = (set: Record<string, 'on' | 'off'>, horseId: string) => ({
    ...styleSwitchBrainOpts(styleSwitchDecisionOpts(style as never, horseId, false)),
    ...optionSwitchDecisionOpts(optionSwitchStatesFrom(set)!),
    ...settingOpts,
  });
  const work: Array<{
    hand: ExtractedHand;
    n: ReplayJob['hands'][number]['nodes'][number];
    node: ComplaintAction | undefined;
    t: number | null;
  }> = [];
  for (const item of job.hands)
    for (const n of item.nodes) {
      const node = item.hand.actions.find((a) => a.ord === n.ord);
      work.push({ hand: item.hand, n, node, t: node ? decisionTimeMs(node) : null });
    }
  if (mode.memory === 'on') work.sort((a, b) => (a.t ?? Infinity) - (b.t ?? Infinity));
  let nodeIndex = 0;
  for (const { hand, n, node, t } of work) {
    const line: ReplayLine = {
      hand: hand.handId,
      seat: n.seat,
      street: n.street,
      ord: n.ord,
      tag: n.tag ?? null,
    };
    try {
      if (!node) throw new Error(`no action ord ${n.ord}`);
      // THE HAND'S OWN TRIAL STATE (trialsafe31, 2026-12-26; ReplayTrialState.ts). A hand an option trial flipped ran
      // with that option in its other state, which no switch row says. Named mode: `exclude` refuses the hand,
      // `honour` flips the one decision the hand's receipt names and refuses every trial-street node it cannot
      // know. The memories still learn the hand in its turn: it was played.
      const trialAt = opts.trial ? opts.trial.at(hand.handId, n.street, n.ord) : null;
      if (trialAt) {
        line.trial = trialAt.mark;
        if (trialAt.do === 'refuse') {
          line.refused = trialAt.why;
          opts.onLine(line);
          continue;
        }
      }
      const ob = decisionTrafficBand(
        opts.bands ?? null,
        hand.variant,
        hand.players,
        hand.actions,
        node.ord,
        n.seat
      );
      line.opponentBand = ob.band;
      line.opponentPeople = ob.people;
      const bountyAt = bountyOptsAt(opts.memory.bounty ?? null, hand, node, t);
      let stRaw = stateAt(hand, node, bountyAt);
      // AN EARLY LOOK (Lightning; record `el`): the live decision read the hand as of `el` actions, before the seats in
      // between acted; the stored node is the state at its turn. The state the decision read is rebuilt by the engine
      // itself (ReplayEarlyLookState: a HandController plays the recorded actions and is checked against every stored
      // node on the way) and the decision is replayed on THAT state. A hand the engine cannot reproduce is refused: the
      // stored state is kept and the line says why, so the guard still names the node (replay35, 2026-12-25).
      if (n.record && typeof n.record.el === 'number' && Number.isInteger(n.record.el)) {
        const held = ((stRaw.gs as unknown as { actionHistory?: unknown[] }).actionHistory ?? [])
          .length;
        line.earlyLook = { saw: n.record.el, replayed: held };
        if (n.record.el < held) {
          const rebuilt = earlyLookNode(hand, node, n.record.el);
          if (rebuilt.ok) {
            stRaw = stateAt(hand, rebuilt.node, bountyAt);
            line.earlyLook = {
              saw: n.record.el,
              replayed: ((stRaw.gs as unknown as { actionHistory?: unknown[] }).actionHistory ?? [])
                .length,
              atTurn: held,
              checked: rebuilt.checked,
            };
          } else line.earlyLook.refused = rebuilt.reason;
        }
      }
      // THE RECORDED OWN-VPIP READ IS PINNED (inputs24, 2026-12-21): the floor table's own judged VPIP (or the Lightning
      // pool floor read) the live decision received, from its record `ov`; the stored public node never carries it.
      const pinnedOwnVpip = n.record ? horseDecisionOwnVpipGameState(n.record.ov) : null;
      const st0 = pinnedOwnVpip
        ? ({ ...stRaw, gs: { ...stRaw.gs, ...pinnedOwnVpip } } as typeof stRaw)
        : stRaw;
      // A record that HAS an `ov` the pin refuses is not "none recorded": the figure the live decision read was lost
      // between the record and this job (replay33, 2026-12-25: the guard's pull stripped the null of `{ h: 0, v: null }`,
      // 195 of 17,232 nodes replayed with no own figure and were counted as tables without one).
      line.ownVpip = pinnedOwnVpip
        ? 'recorded'
        : !n.record
          ? 'no_record'
          : n.record.ov !== undefined && n.record.ov !== null
            ? 'unreadable'
            : 'none_recorded';
      if (n.record) line.liveHud = Array.isArray(n.record.hi) && n.record.hi.length > 0;
      // A record that carries the tournament context block holds the bounty figures the decision read (tc40).
      const tcBlock =
        !!n.record?.tc &&
        typeof (n.record.tc as { k?: unknown }).k === 'object' &&
        (n.record.tc as { k?: unknown }).k !== null;
      line.bounty = st0.bounty === 'missing' && tcBlock ? 'recorded' : st0.bounty;
      if (st0.bounty === 'missing' && !tcBlock) {
        line.refused = 'bounty_figures_missing';
        opts.onLine(line);
        continue;
      }
      const history = opts.memory.history;
      if (history) {
        if (t === null)
          throw new Error('no action time: a memory-on replay needs the decision time');
        history.learnThrough(t, hand.handId);
        line.learned = history.learned.length;
      }
      if (opts.memory.betRead && t !== null)
        line.betReadLearned = opts.memory.betRead.learnThrough(t, hand.handId);
      const entryFloor = opts.memory.entryFloor ?? null;
      if (entryFloor) {
        if (!history || t === null)
          throw new Error('the entry-read floor needs the memory-on replay and the decision time');
        entryFloor.learnThrough(t, hand.handId);
        line.entryFloorLearned = entryFloor.learned;
      }
      const styleEvidence = opts.memory.styleEvidence ?? null;
      if (styleEvidence) {
        if (!history || t === null)
          throw new Error('style evidence arms need the memory-on replay and the decision time');
        styleEvidence.learnThrough(t, hand.handId);
        line.styleEvidenceLearned = styleEvidence.learned;
      }
      const hud = opts.memory.hud ?? null;
      // the chip fields a live snapshot carries and the stored node does not, rebuilt by the engine's own functions
      // THE RECORDED TOURNAMENT CONTEXT IS PINNED (tc40, 2026-12-25): the projection the live decision read, from its
      // record `tc`, replaces the context stateAt built from the stored stage (counts and flags only).
      const tcPin =
        st0.pn.mode === 'tournament'
          ? withRecordedTournamentContext(
              history || hud ? withSeatIds(st0, hand) : st0,
              n.record,
              hand.tournamentId
            )
          : null;
      if (tcPin) {
        line.tournamentContext = tcPin.context;
        line.tournamentContextUsed = replayTournamentContextUsed(tcPin.st.gs, tcPin.context);
        const status = (tcPin.st.gs as { tournament?: { contextStatus?: unknown } | null })
          .tournament?.contextStatus;
        if (typeof status === 'string') line.tournamentContextStatus = status;
        if (tcPin.inexact) line.tournamentContextInexact = [...tcPin.inexact];
      }
      const st = withLiveChipState(
        tcPin ? tcPin.st : history || hud ? withSeatIds(st0, hand) : st0
      );
      const prof = replayProfiles(st.pn.mode).find((p) => p.live)!;
      // the memory this decision reads: the deciding Horse's own observer view composed as the live worker composes
      // it, or (without --observer-memory) the one floor memory
      const observer = opts.memory.observer ?? null;
      let decisionSandbox = history ? history.sandbox : null;
      const oneMemory = opts.memory.oneMemory ?? null;
      let oneSandbox: typeof decisionSandbox = null;
      let oneHeld = 0;
      if (oneMemory) {
        if (t === null) throw new Error('no action time: the one memory needs the decision time');
        oneMemory.learnThrough(t, hand.handId);
      }
      if (observer && history) {
        if (t === null)
          throw new Error('no action time: the observer view needs the decision time');
        const gs = st.gs as unknown as {
          players: Array<{ user_id: string }>;
          actionHistory?: unknown;
          bigBlind?: number;
        };
        const view = observer.viewAt(
          node.userId ?? '',
          {
            variant: hand.variant,
            tournament: !!hand.tournamentId,
            dealt: hand.players.length,
            publicMemoryDomain: hand.publicMemoryDomain ?? null,
          },
          t,
          hand.handId
        );
        const composed = {
          seatedIds: gs.players.map((p) => p.user_id),
          variant: hand.variant,
          dealt: hand.players.length,
          actionHistory: gs.actionHistory,
          players: gs.players,
          bigBlind: Number(gs.bigBlind ?? st.pn.bigBlind),
        };
        decisionSandbox = composeObserverDecisionView(view.sandbox, history.sandbox, composed);
        // horseHoldsOneMemoryOfAnOpponent: the same view with the one memory laid over it, as observerReads.run lays it
        if (oneMemory) {
          const laid = oneMemory.lay(view.sandbox, node.userId ?? '', composed);
          oneSandbox = composeObserverDecisionView(laid.sandbox, history.sandbox, composed);
          oneHeld = laid.held;
        }
        line.observerLearned = view.learned;
      }
      if (decisionSandbox)
        line.inputs = {
          or: HorseMind.runInSandbox(decisionSandbox, () =>
            opponentRecordSizesBySeat({
              player: { user_id: node.userId ?? '' },
              gameState: st.gs as unknown as { players?: unknown },
            })
          ),
          memory: observer && history ? 'observer' : 'floor',
          ...(n.record?.or ? { recordedOr: n.record.or } : {}),
        };
      let packet: OpponentHudPacket | null = null;
      if (hud) {
        if (t === null) throw new Error('no action time: the as-of HUD needs the decision time');
        packet = hudPacketAsOf(hud, {
          handId: hand.handId,
          variant: hand.variant,
          street: n.street,
          atMs: t,
          heroId: node.userId ?? '',
          players: (
            st.gs as unknown as { players: Array<{ user_id?: unknown; is_folded?: unknown }> }
          ).players,
          bigBlind: Number.isFinite(st.pn.bigBlind) ? st.pn.bigBlind : null,
        });
        if (packet && storedProfiles)
          packet = storedProfiles.over(
            packet,
            (
              st.gs as unknown as {
                players: Array<{ user_id: string; is_folded?: unknown }>;
              }
            ).players
              .filter((p) => p.is_folded !== true && p.user_id !== node.userId)
              .map((p) => p.user_id),
            t,
            n.street
          );
        line.hudOpponents = packet ? Object.keys(packet.opp).length : 0;
      }
      line.recorded = actionKind(node.action, node.amount, node.publicNode as never);
      line.potBb = Math.round((st.pn.pot / st.pn.bigBlind) * 100) / 100;
      line.arms = {};
      const phaseOpts = history
        ? replayPhaseModeOpts(st.gs as unknown as Record<string, unknown>)
        : {};
      const planContext = replayPlanContext(hand);
      if (history && planContext && plans.has(hand.handId, n.seat)) {
        planCarried++;
        line.planCarried = true;
      }
      // the arms decide in turn; the first arm of every other node is the last of the one before, so a warm cache
      // favours no arm in the cost figures (ms). Each decision is seeded per node and arm, so the order changes no
      // decision (aReplayArmOrderChangesNoDecision in ReplayInstallsTheAsOfHud.law.test.ts).
      const order = Object.entries(arms);
      if (nodeIndex++ % 2 === 1) order.reverse();
      const done: NonNullable<ReplayLine['arms']> = {};
      for (const [arm, armSet] of order) {
        const set =
          trialAt?.do === 'flip'
            ? replayTrialArmSet(armSet, trialAt.trial, opts.armSpecs?.[arm])
            : armSet;
        const o = {
          ...brainOpts(set, node.userId ?? ''),
          ...phaseOpts,
          ...(history && planContext ? { mindPlanContext: planContext } : {}),
          // THE DECISION'S OWN TIME (replay33, 2026-12-25). Every live decision carries decisionTimeMs (the worker hands
          // it to the brain): the mood hour and every Omaha / Hold'em recency read are taken at it. The replay passed
          // none and stateAt keeps no action timestamps, so the mood was the hour the REPLAY ran in and the recency
          // clock was 0. The node's own recorded time (the same `t` the as-of memory is cut at) is handed over.
          ...(t !== null ? { decisionTimeMs: t } : {}),
        };
        if (packet) installDecisionHud(packet);
        let r: ReturnType<typeof replayAt>;
        const t0 = performance.now();
        // the arm's own style maps, laid over the replay memory's sandbox for this decision only
        const styleArm =
          styleEvidence && history
            ? styleEvidence.mapsFor(arm, {
                tableId: hand.tableId,
                userIds: (st.gs as unknown as { players: Array<{ user_id: string }> }).players.map(
                  (p) => p.user_id
                ),
                variant: hand.variant,
                mode: st.pn.mode === 'cash' ? 'cash' : 'tournament',
                atMs: t!,
              })
            : null;
        if (styleArm?.differs)
          (line.styleEvidence ??= {})[arm] = {
            differs: styleArm.differs,
            asOfComplete: styleArm.asOfComplete !== false,
          };
        // observerEntryReadsTheFloorRecordWindowed: an arm with the option on reads the floor windows as of the decision
        const entryArm =
          entryFloor && history && set.observerEntryReadsTheFloorRecordWindowed === 'on'
            ? entryFloor.viewFor(
                (st.gs as unknown as { players: Array<{ user_id: string }> }).players.map(
                  (p) => p.user_id
                ),
                hand.variant,
                st.pn.mode === 'cash' ? 'cash' : 'tournament',
                t!
              )
            : null;
        if (entryArm && history) {
          const ids = (st.gs as unknown as { players: Array<{ user_id: string }> }).players.map(
            (p) => p.user_id
          );
          const differs = HorseMind.runInSandbox(
            { ...(decisionSandbox ?? history.sandbox), entryFloorReads: entryArm },
            () => HorseMind.entryFloorReadDiffersFor(ids)
          );
          takeEntryFloorRead();
          (line.entryFloor ??= {})[arm] = { players: entryArm.size, differs };
        }
        // preflopRaiseReadsTheFloorRecordWindowed: an arm with that option on reads the same floor's pfr windows as of
        // the decision, in their own map (each option's reads act only under its own switch).
        const pfrArm =
          entryFloor && history && set.preflopRaiseReadsTheFloorRecordWindowed === 'on'
            ? entryFloor.pfrViewFor(
                (st.gs as unknown as { players: Array<{ user_id: string }> }).players.map(
                  (p) => p.user_id
                ),
                hand.variant,
                st.pn.mode === 'cash' ? 'cash' : 'tournament',
                t!
              )
            : null;
        if (pfrArm && history) {
          const ids = (st.gs as unknown as { players: Array<{ user_id: string }> }).players.map(
            (p) => p.user_id
          );
          const differs = HorseMind.runInSandbox(
            { ...(decisionSandbox ?? history.sandbox), floorPfrReads: pfrArm },
            () => HorseMind.floorPfrReadDiffersFor(ids)
          );
          takeFloorPfrRead();
          (line.floorPfr ??= {})[arm] = { players: pfrArm.size, differs };
        }
        const oneArm = set.horseHoldsOneMemoryOfAnOpponent === 'on';
        if (oneArm && !oneSandbox)
          throw new Error(
            'horseHoldsOneMemoryOfAnOpponent on needs the floor hands (--entry-floor)'
          );
        if (oneArm) (line.oneMemoryHeld ??= {})[arm] = oneHeld;
        const readSandbox = oneArm ? oneSandbox : decisionSandbox;
        const armSandbox = readSandbox
          ? {
              ...(planContext ? plans.view(readSandbox, arm, hand.handId, n.seat) : readSandbox),
              ...(styleArm ? { styleMaps: styleArm.maps } : {}),
              ...(entryArm ? { entryFloorReads: entryArm } : {}),
              ...(pfrArm ? { floorPfrReads: pfrArm } : {}),
            }
          : null;
        const effects: Array<readonly HorseMindDecisionEffect[]> = [];
        // the live decision's own draw seed, when its record carries one (HorseDecisionRecord `rs`)
        const liveSeed = isLiveDrawSeed(n.record?.rs) ? n.record.rs : undefined;
        try {
          r = history
            ? replayAtWithMemory(
                { sandbox: armSandbox! },
                st,
                prof,
                opts.seeds,
                o,
                (e) => effects.push(e),
                liveSeed
              )
            : replayAt(st, prof, opts.seeds, o, undefined, liveSeed);
        } finally {
          clearDecisionHud();
        }
        if (history && planContext)
          plans.commit(arm, hand.handId, n.seat, line.recorded, r.decisions, effects);
        const ms = (performance.now() - t0) / Math.max(1, opts.seeds.length + (r.exact ? 1 : 0));
        done[arm] = {
          kinds: r.kinds,
          receipts: Object.keys(r.receipts),
          ...(r.handReceipts?.some((x) => x.length > 0) ? { handReceipts: r.handReceipts } : {}),
          seeds: r.decisions.map((x) => ({
            k: x.kind,
            bb: x.amountBb,
            ...(x.branch?.code ? { br: x.branch } : {}),
          })),
          ...(r.exact ? { exact: { k: r.exact.kind, bb: r.exact.amountBb } } : {}),
          ms: Math.round(ms * 1000) / 1000,
        };
      }
      for (const arm of Object.keys(arms)) line.arms[arm] = done[arm]!;
    } catch (e) {
      line.error = String((e as Error).message ?? e).slice(0, 300);
    }
    opts.onLine(line);
  }
  return {
    meta: {
      ...mode,
      seeds: [...opts.seeds],
      arms: Object.keys(arms),
      dropped,
      bands: opts.bands ? 'file' : 'none',
      runtimeSettings: opts.runtimeSettings ? 'published' : 'compiled',
      solverStore: solverRows ? 'loaded' : 'none',
      // the platform's shared rows the live worker holds (ReplayOpponentMemory learnHistoryPlatformRows; --platform-rows)
      platformRows: opts.memory.history?.platformRows === true ? 'rebuilt' : 'none',
      answerRecords: opts.memory.history?.platformRows === true ? 'rebuilt' : 'none',
      pushFoldCharts: chartRows ? 'loaded' : 'none',
      handReceipts: opts.memory.history ? 'live-writer' : 'none',
      handReceiptOptions: [...HAND_OPTION_RECEIPT_OPTIONS],
      storedHudProfiles: storedProfiles?.size ?? 0,
      planCarried,
      memoryArm: !opts.memory.history ? 'off' : opts.memory.observer ? 'per-horse' : 'pooled',
      ...(opts.trial ? { trial: opts.trial.meta() } : {}),
      observer: opts.memory.observer
        ? {
            window: opts.memory.observer.window,
            views: opts.memory.observer.views,
            rebuilds: opts.memory.observer.rebuilds,
            // measurement runs only (ReplayObserverViewKey): absent = the live worker's exact key
            ...(opts.memory.observer.viewKey !== 'exact'
              ? { viewKey: opts.memory.observer.viewKey }
              : {}),
          }
        : 'none',
      ...(opts.memory.styleEvidence
        ? {
            styleEvidence: {
              hands: opts.memory.styleEvidence.size,
              learned: opts.memory.styleEvidence.learned,
              skipped: opts.memory.styleEvidence.skipped,
              arms: opts.memory.styleEvidence.arms,
              floor: opts.memory.styleEvidence.floorStats(),
              boots: opts.memory.styleEvidence.boots,
            },
          }
        : {}),
    },
  };
}

/**
 * The stateAt bounty option of one node: for a node in a bounty event (by its recorded flags or by the event source),
 * the figures rebuilt as of the decision time, or null when they cannot be (the node is then refused). Nothing for a
 * node outside a bounty event. Recorded figures always win inside stateAt.
 */
export function bountyOptsAt(
  source: ReplayBountyAsOf | null,
  hand: ExtractedHand,
  node: ComplaintAction,
  t: number | null
): { bountyAsOf?: ReplayBountyFigures | null } {
  const inEvent =
    recordedBountyEvent(node.publicNode) || !!source?.isBountyEvent(hand.tournamentId);
  if (!inEvent) return {};
  return { bountyAsOf: source ? source.figuresAt(hand.tournamentId, t) : null };
}

/** A size change is a difference of more than this share of the pot between two wagers at the same seed. */
export const REPLAY_SIZE_CHANGE_POT_SHARE = 0.005;
const WAGER_KINDS = new Set(['raise', 'jam']);

/**
 * The changes from arm `base` to arm `arm` on one replay line, seed by seed: `kind` (the action kind differs), `size`
 * (both wager and the amounts differ by more than REPLAY_SIZE_CHANGE_POT_SHARE of the pot), `bothBet` (both wager).
 * Throws when both arms wager at a seed and an amount is missing: a grade must never count such a seed as unchanged.
 */
export function replayArmChanges(
  line: ReplayLine,
  base: string,
  arm: string
): { seeds: number; kind: number; size: number; bothBet: number } {
  const a = line.arms?.[base];
  const b = line.arms?.[arm];
  const out = { seeds: 0, kind: 0, size: 0, bothBet: 0 };
  if (!a || !b) return out;
  const n = Math.min(a.seeds?.length ?? 0, b.seeds?.length ?? 0);
  const pot = line.potBb !== undefined && line.potBb > 0 ? line.potBb : null;
  for (let i = 0; i < n; i++) {
    const x = a.seeds[i]!;
    const y = b.seeds[i]!;
    out.seeds++;
    if (x.k !== y.k) {
      out.kind++;
      continue;
    }
    if (!WAGER_KINDS.has(x.k)) continue;
    out.bothBet++;
    if (x.bb === null || y.bb === null || pot === null)
      throw new Error(
        `replay line ${line.hand}#${line.ord}: arms ${base} and ${arm} both wager at seed index ${i} without an amount or a pot; a size change would be invisible`
      );
    if (Math.abs(x.bb - y.bb) > REPLAY_SIZE_CHANGE_POT_SHARE * pot) out.size++;
  }
  return out;
}
