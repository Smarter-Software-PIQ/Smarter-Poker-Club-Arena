import { markOwnHistoryAsOfReadHydrated } from './ownHistoryAsOfReadReceipt.js';
import { countedOpponentSeats } from './countedOpponentSeats.js';
import {
  liveStyleEvidenceFloor,
  markStyleEvidenceFloorRead,
  styleEvidenceFloorLagReceipt,
  type HorseStyleEvidenceFloor,
} from './styleEvidenceFloor.js';
import { liveEntryReadFloor, type HorseEntryReadFloor } from './entryReadFloor.js';
import {
  layOneMemory,
  liveOneOpponentMemory,
  type HorseOneOpponentMemory,
} from './oneOpponentMemory.js';
import { markOneMemoryRead, takeOneMemoryRead } from './oneOpponentMemoryReceipt.js';
import {
  markEntryFloorRead,
  takeEntryFloorRead,
  type EntryFloorRead,
} from './entryReadFloorReceipt.js';
import { markFloorPfrRead, takeFloorPfrRead, type FloorPfrRead } from './floorPfrReadReceipt.js';
import { publicMemoryDomainKey } from '../HorsePublicMemoryDomain.js';
import { bettingStructureFor } from '../BettingStructure.js';
import { riverPublicNode } from '../HorseMultiwayRiverRead.js';
import { PooledPublicProfiles, type PooledPublicProfileReceipt } from './pooledPublicProfiles.js';
import { durableProfileCounters, opponentMemoryKey } from '../HorseOpponentMemory.js';
import { shownRiverReadOf, type ShownRiverRead } from '../HorseLongShownMemory.js';
import {
  copyStreetRead,
  streetReadCarriedFor,
  validStreetRead,
  type StreetReadCounters,
} from '../HorseOmahaStreetRead.js';
import {
  copyOpenerResponse,
  openerResponseCarriedFor,
  validOpenerResponse,
  type OpenerResponseCounters,
} from '../HorseOpenerAnswersThreeBet.js';
import {
  copyReraiseResponse,
  reraiseResponseCarriedFor,
  validReraiseResponse,
  type ReraiseResponseCounters,
} from '../HorseOmahaReraiseResponse.js';
import {
  copyFlopShown,
  flopShownCarriedFor,
  validFlopShown,
  type FlopShownCounters,
} from '../HorseOmahaFlopShown.js';
import {
  copyStreetPrice,
  validStreetPrice,
  type StreetPriceCounters,
} from '../HorseOmahaStreetReadPrice.js';
import { observerParticipantsBind } from './observerParticipants.js';
import { ownPublicHistoryIsValid, type HorseOwnPublicHistoryPacket } from './ownPublicHistory.js';
import { completedHandActionsForMind } from './completedHandActions.js';
import { HorseMind, type HorseMindSandbox, type PooledRowProvenance } from '../HorseMind.js';
import {
  horseCompletedHandKey,
  anchorHorseDecisionHand,
  horseHandAnchorKey,
} from '../HorseDecisionHandBinding.js';
import {
  horseObserverReadContextFromRequest,
  horseObserverReadContextKey,
  tournamentBreakKeepsMemoryMarked,
  type HorseObserverReadContext,
} from '../HorseObserverReadContext.js';
import { markTournamentBreakMemoryKept } from './tournamentBreakMemoryReceipt.js';
import {
  createWinnerReadState,
  observeHandResults,
  winnerReadScopeOf,
  type HorseWinnerReadState,
} from '../HorseWinnerRead.js';
import type { FlopStabCounters } from '../HorseOpponentExploit.js';
import { profileQualification } from '../HorseOpponentStyle.js';
import type { FastHorseDecisionRequest, ObserveCompletedHandRequest } from './protocol.js';

export interface HorseObserverReadReceipt {
  readonly version: 1 | 2 | 3;
  readonly individualVersion?: 1 | 2;
  readonly pooledPublicProfiles?: PooledPublicProfileReceipt;
  readonly disposition:
    | 'independent'
    | 'pooled_public'
    | 'unknown_context'
    | 'unknown_hand'
    | 'cutoff_unavailable'
    | 'capacity_reset'
    | 'history_unavailable'
    | 'cutoff_carried';
  readonly context: HorseObserverReadContext | null;
  readonly cutoffMs: number;
  readonly learnedThroughMs: number;
  readonly history: 'volatile_only' | 'own_public_window';
  readonly historyDigest?: string;
  readonly historyAvailableAtMs?: number;
  readonly historyHands?: number;
  readonly historyCapped?: boolean;
}
/**
 * WHICH VIEW A DECISION READ (2026-12-22, PLO lead-24 worker membug25). RECORD ONLY: the decision record's `om`.
 * A Horse's memory of an opponent is the observer view its decision ran in, and nothing in the stored record said
 * which view that was or why it was empty, so a hand count that fell inside one boot could not be told from a new
 * view (docs/horse-root-causes.d/a-horses-opponent-count-falls-inside-a-boot.md). Built from values run() already
 * holds, after the view is chosen; nothing reads it to decide.
 *   v: the view's serial on this worker since the boot (0 = no resident view: the decision ran on an empty one)
 *   d: the read receipt's disposition
 *   n: the view's dealt count (0 when there is no context)
 *   h: the own public history window loaded into the view, in hands (-1 = none loaded, -2 = still pending)
 */
export interface HorseObserverViewNote {
  readonly v: number;
  readonly d: HorseObserverReadReceipt['disposition'] | 'one_memory';
  readonly n: number;
  readonly h: number;
}
type Entry = {
  readonly context: HorseObserverReadContext;
  /** RECORD ONLY: this view's serial on this worker since the boot (HorseObserverViewNote.v). */
  serial?: number;
  state: HorseMindSandbox;
  observedAt: number;
  /** Last time this horse actually decided through this entry (run), ms. */
  lastRunAtMs: number;
  historyPhase?: 'pending' | 'loaded' | 'unavailable';
  historyError?: boolean;
  history?: { digest: string; availableAtMs: number; hands: number; capped: boolean };
  historyAckDigest?: string;
  completedHandIds?: Set<string>;
  pendingCompletions?: ObserveCompletedHandRequest[];
  historyTailCapped?: boolean;
};
/** Individual memory with owner-authorized public aggregate notes.
 * Pooled notes carry separate provenance and are never labelled independent. A missing
 * original participation coordinate is an empty read, never another observer. */
export class HorseObserverReads {
  private readonly publicProfiles: PooledPublicProfiles;
  private floorBootstrap: {
    availableAtMs: number;
    winnerReads: HorseWinnerReadState;
    flopStab: Map<string, FlopStabCounters>;
  } | null = null;
  private readonly entries = new Map<string, Entry>();
  private readonly sharedWinnerBanks = new Map<
    string,
    { state: HorseWinnerReadState; observedAt: number }
  >();
  private readonly completed = new Set<string>();
  private readonly hands = new Map<
    string,
    { signature: string; entries: Set<Entry>; conflict: boolean }
  >();
  private readonly requests = new WeakMap<
    FastHorseDecisionRequest,
    {
      state: HorseMindSandbox;
      /** Exact sandbox executed by run() (equals temporary clone when historyPhase === 'pending'). */
      shadowState: HorseMindSandbox;
      boundary: { observedAt: number };
      receipt: HorseObserverReadReceipt;
      historyAckDigest: string | null;
      note: HorseObserverViewNote;
      /** horseHoldsOneMemoryOfAnOpponent: hands held on each seated opponent, every condition (the record's `or`) */
      held: ReadonlyMap<string, number> | null;
    }
  >();
  /** RECORD ONLY: the serial the next new view gets (HorseObserverViewNote.v); never read to decide. */
  private viewSerial = 0;
  /**
   * OBSERVER MEMORY IS BOUNDED BY USE, NOT BY ARRIVAL (2026-11-05).
   *
   * Production, engine 71087373 at 4.7 hours: the eight decision workers held
   * 583 to 937 MB of old space each (5.4 GB together), rising about 90 MB per
   * worker per hour with no plateau, while a 6-minute allocation sampling
   * profile showed the live-hand code retaining almost nothing. The growth
   * was this map. Every shard learns every completed hand on the floor into
   * every existing entry named by the hand's observer participants, and until
   * now:
   *
   *   1. the per-entry capacity caps were checked only in run(), so an entry
   *      whose horse stopped deciding on this shard (moved tables, changed
   *      dealt count, sat out, or was routed to another shard) kept learning
   *      through complete() with no cap at all - up to the live-mind caps of
   *      60k seen actions, 20k hand flags and 20k pairs, 10 MB and more each;
   *   2. eviction was first-in first-out by creation, never by use, so those
   *      departed entries were the ones that stayed longest;
   *   3. 2048 such entries per worker is exactly the 600 to 900 MB measured.
   *
   * Now an entry that has not decided a hand for `idleMs` (default 20 minutes,
   * longer than any tournament break or seat move) stops learning and is
   * evicted; complete() enforces the same capacity reset run() does; and the
   * map is least-recently-run, so pressure evicts the horse that stopped
   * deciding first. A horse that returns simply starts a fresh entry, which is
   * what it did after every eviction before.
   */
  static readonly DEFAULT_IDLE_MS = 20 * 60 * 1000;
  private completionsSinceSweep = 0;
  constructor(
    private readonly maxEntries = 2048,
    private readonly maxHands = 4096,
    private readonly now: () => number = Date.now,
    private readonly idleMs = HorseObserverReads.DEFAULT_IDLE_MS
  ) {
    if (
      !Number.isSafeInteger(maxEntries) ||
      maxEntries < 1 ||
      !Number.isSafeInteger(maxHands) ||
      maxHands < 1 ||
      !Number.isSafeInteger(idleMs) ||
      idleMs < 1
    )
      throw Error('Invalid observer memory bounds');
    this.publicProfiles = new PooledPublicProfiles(now);
  }
  /** styleEvidenceIsTheSameOnEveryWorker: the worker's style evidence floor (the process's own unless a test hands
   *  another). Read only by a decision whose options turn the option on. */
  private styleEvidenceFloor: HorseStyleEvidenceFloor = liveStyleEvidenceFloor;
  useStyleEvidenceFloor(floor: HorseStyleEvidenceFloor): this {
    this.styleEvidenceFloor = floor;
    return this;
  }
  private styleEvidenceNote: { lagMs: number; pastJournal: boolean; unavailable: boolean } | null =
    null;
  /** The last decision's style evidence floor conditions (its mirror lag; whether its view was older than the
   *  take-back journal; whether building the view failed), for the runtime's counters. Cleared by the take. */
  takeStyleEvidenceFloorNote(): {
    lagMs: number;
    pastJournal: boolean;
    unavailable: boolean;
  } | null {
    const note = this.styleEvidenceNote;
    this.styleEvidenceNote = null;
    return note;
  }
  /** observerEntryReadsTheFloorRecordWindowed: the worker's entry-read floor (the process's own unless a test hands
   *  another). Read only by a decision whose options turn the option on. */
  private entryReadFloor: HorseEntryReadFloor = liveEntryReadFloor;
  useEntryReadFloor(floor: HorseEntryReadFloor): this {
    this.entryReadFloor = floor;
    return this;
  }
  /** horseHoldsOneMemoryOfAnOpponent: the worker's one-memory store (the process's own unless a test hands another). */
  private oneMemory: HorseOneOpponentMemory = liveOneOpponentMemory;
  useOneMemory(memory: HorseOneOpponentMemory): this {
    this.oneMemory = memory;
    return this;
  }
  private oneMemoryUnavailable = false;
  /** Whether reading the last decision's one memory failed (the runtime's counter). Cleared by the take. */
  takeOneMemoryUnavailable(): boolean {
    const u = this.oneMemoryUnavailable;
    this.oneMemoryUnavailable = false;
    return u;
  }
  private entryReadFloorUnavailable = false;
  /** Whether building the last decision's entry-read floor windows failed (the runtime's counter). Cleared by the take. */
  takeEntryReadFloorUnavailable(): boolean {
    const u = this.entryReadFloorUnavailable;
    this.entryReadFloorUnavailable = false;
    return u;
  }
  /** Entries resident on this shard; diagnostics only. */
  size(): number {
    return this.entries.size;
  }
  private idle(entry: Entry, at: number): boolean {
    return at - entry.lastRunAtMs > this.idleMs;
  }
  /** Unlink evicted entries from every hand record in ONE pass over hands.
   *
   * SINGLE-PASS EVICTION (2026-11-06). Eviction used to walk every hand
   * record once PER evicted entry, so a sweep after boot or a break could run
   * up to maxEntries x maxHands (2048 x 4096) Set deletes inside a decision
   * worker on the hot path. Callers collect what they evict and unlink it here
   * once: O(hands + evicted). */
  private unlinkFromHands(evicted: ReadonlySet<Entry>): void {
    if (!evicted.size) return;
    for (const hand of this.hands.values()) {
      if (hand.entries.size <= evicted.size) {
        for (const entry of hand.entries) if (evicted.has(entry)) hand.entries.delete(entry);
      } else for (const entry of evicted) hand.entries.delete(entry);
    }
  }
  private static winnerBankKey(context: HorseObserverReadContext): string {
    return JSON.stringify([
      context.version,
      context.observerId,
      context.variant,
      context.format,
      ...(context.version === 2 ? [publicMemoryDomainKey(context.publicMemoryDomain)] : []),
    ]);
  }
  private winnerBankFor(context: HorseObserverReadContext): {
    state: HorseWinnerReadState;
    observedAt: number;
  } {
    const key = HorseObserverReads.winnerBankKey(context);
    let bank = this.sharedWinnerBanks.get(key);
    if (!bank) {
      bank = { state: createWinnerReadState(), observedAt: 0 };
      this.sharedWinnerBanks.set(key, bank);
    }
    return bank;
  }
  private pruneOrphanWinnerBanks(): void {
    if (this.sharedWinnerBanks.size === 0) return;
    const active = new Set<string>();
    for (const entry of this.entries.values()) {
      active.add(HorseObserverReads.winnerBankKey(entry.context));
    }
    for (const key of this.sharedWinnerBanks.keys()) {
      if (!active.has(key)) this.sharedWinnerBanks.delete(key);
    }
  }
  /** Drop every entry that has not decided within idleMs. O(entries + hands),
   * run at most once per 64 completions so the floor's hand rate never makes
   * it quadratic. Returns the number evicted. */
  sweepIdle(at: number = this.now()): number {
    const evicted = new Set<Entry>();
    for (const [key, entry] of this.entries) {
      if (!this.idle(entry, at)) continue;
      this.entries.delete(key);
      evicted.add(entry);
    }
    this.unlinkFromHands(evicted);
    if (evicted.size > 0) this.pruneOrphanWinnerBanks();
    return evicted.size;
  }
  private static overCapacity(entry: Entry | { state: HorseMindSandbox }): boolean {
    const historyEntry = 'context' in entry ? (entry as Entry) : null;
    return (
      entry.state.stats.size > 512 ||
      entry.state.seenActions.size > 8192 ||
      entry.state.handFlags.size > 8192 ||
      entry.state.pairs.size > 2048 ||
      entry.state.scoped.size > 1024 ||
      (entry.state.exploit?.size ?? 0) > 1024 ||
      (entry.state.flopStab?.size ?? 0) > 1024 ||
      entry.state.plans.size > 2048 ||
      entry.state.raisePlans.size > 2048 ||
      entry.state.outlooks.size > 2048 ||
      (entry.state.winnerReads?.rows.size ?? 0) > 512 ||
      (entry.state.winnerReads?.seen.size ?? 0) > 8192 ||
      (historyEntry?.completedHandIds?.size ?? 0) > 4096
    );
  }
  private static capacityReset(
    entry: Entry | { state: HorseMindSandbox; observedAt: number },
    winnerBank?: { state: HorseWinnerReadState; observedAt: number }
  ): void {
    const sharedWinner = entry.state.winnerReads;
    if (sharedWinner) {
      sharedWinner.rows.clear();
      sharedWinner.seen.clear();
    }
    if (winnerBank) winnerBank.observedAt = 0;
    entry.state = HorseMind.createSandbox();
    if (sharedWinner && 'context' in entry && entry.context) {
      entry.state.winnerReads = sharedWinner;
    }
    entry.observedAt = 0;
    if ('context' in entry) {
      const historyEntry = entry as Entry;
      historyEntry.history = undefined;
      historyEntry.historyPhase = undefined;
      historyEntry.historyAckDigest = undefined;
      historyEntry.historyError = false;
      historyEntry.historyTailCapped = false;
      historyEntry.completedHandIds = new Set();
      historyEntry.pendingCompletions = [];
    }
  }
  bootstrapPublicProfiles(snapshot: {
    availableAtMs: number;
    profiles: import('../HorseOpponentMemory.js').DurableOpponentProfile[];
  }): boolean {
    return this.publicProfiles.bootstrap(snapshot);
  }
  bootstrapFloorExploitReads(snapshot: {
    availableAtMs?: number;
    winnerReads?: HorseWinnerReadState;
    flopStab?: Map<string, FlopStabCounters>;
  }): boolean {
    if (
      !snapshot ||
      typeof snapshot.availableAtMs !== 'number' ||
      !Number.isFinite(snapshot.availableAtMs) ||
      snapshot.availableAtMs < 0
    ) {
      return false;
    }
    const wr = createWinnerReadState();
    if (snapshot.winnerReads?.rows) {
      for (const [k, row] of snapshot.winnerReads.rows) {
        if (row && Number.isFinite(row.w) && row.w > 0) wr.rows.set(k, { ...row });
      }
    }
    const fs = new Map<string, FlopStabCounters>();
    if (snapshot.flopStab) {
      for (const [k, row] of snapshot.flopStab) {
        if (row && Number.isFinite(row.flopCheckedToOpps) && row.flopCheckedToOpps > 0)
          fs.set(k, { ...row });
      }
    }
    this.floorBootstrap = {
      availableAtMs: snapshot.availableAtMs,
      winnerReads: wr,
      flopStab: fs,
    };
    return true;
  }
  private scope(context: HorseObserverReadContext): import('../HorseMind.js').ReadScope {
    const size = context.dealtCount <= 2 ? 'hu' : context.dealtCount <= 5 ? 'short' : 'full';
    return `${context.variant.startsWith('plo') || context.variant === 'flo8' ? 'omaha' : context.variant === 'short_deck' ? 'sixplus' : 'holdem'}:${size}`;
  }
  private learnPublic(
    entry: Entry,
    state: HorseMindSandbox,
    hand: ObserveCompletedHandRequest
  ): void {
    HorseMind.runInSandbox(state, () => {
      const scope = this.scope(entry.context);
      const mode = entry.context.format === 'cash' ? 'cash' : 'tournament';
      HorseMind.setDecisionScope(scope, entry.context.variant, mode);
      const actions = completedHandActionsForMind(hand.actions, scope);
      const parts = hand.handKey.split(':');
      if (actions)
        HorseMind.observe(
          actions.actions,
          [],
          {
            version: 1,
            tableId: parts[0]!,
            handNumber: Number(parts[1]),
          },
          entry.context.dealtCount,
          hand.bigBlind,
          bettingStructureFor(entry.context.variant)
        );
      HorseMind.observeHandComplete(
        hand.handKey,
        hand.actions,
        hand.bigBlind,
        hand.showdown,
        scope,
        false,
        hand.riverCallContext,
        hand.retainedRiverCalls
      );
      observeHandResults(
        hand.handKey,
        hand.results,
        hand.bigBlind,
        winnerReadScopeOf(entry.context.variant, mode),
        hand.committedHandId ? [hand.committedHandId.toLowerCase()] : undefined
      );
    });
  }
  /** Keep only public learning fields. No accepted roster, donor packet,
   * private cards or policy/financial authority is copied. Only the first four
   * explicitly projected public river structural snapshots may accompany actions. */
  private publicCopy(hand: ObserveCompletedHandRequest): ObserveCompletedHandRequest {
    let riverCount = 0;
    return {
      type: 'OBSERVE_COMPLETED_HAND',
      requestId: hand.requestId,
      generation: hand.generation,
      fence: hand.fence,
      handKey: hand.handKey,
      committedHandId: hand.committedHandId,
      bigBlind: hand.bigBlind,
      riverCallContext: hand.riverCallContext ? { ...hand.riverCallContext } : undefined,
      retainedRiverCalls: hand.retainedRiverCalls?.map((s) => ({ ...s })),
      scope: hand.scope,
      actions: hand.actions?.map((a) => {
        const publicNode =
          a.stage === 'river' && riverCount++ < 4 ? riverPublicNode(a.publicNode, true) : null;
        return {
          seat: a.seat,
          userId: a.userId,
          action: a.action,
          amount: a.amount,
          stage: a.stage,
          timestamp: a.timestamp,
          ...(a.origin === 'forced' ||
          (a.action === 'fold' &&
            (a.origin === 'player' ||
              a.origin === 'pre_action' ||
              a.origin === 'horse_policy' ||
              a.origin === 'unknown' ||
              a.origin === 'horse_fallback'))
            ? { origin: a.origin }
            : {}),
          ...(a.isFullRaise === undefined ? {} : { isFullRaise: a.isFullRaise }),
          ...(publicNode ? { publicNode } : {}),
        };
      }),
      results: hand.results?.map((r) => ({ user_id: r.user_id, net: r.net })),
      showdown:
        hand.showdown?.map((r) => ({
          user_id: r.user_id,
          mucked: r.mucked,
          ...(r.hand_name === undefined ? {} : { hand_name: r.hand_name }),
        })) ?? null,
    };
  }
  private mergeObservations(target: HorseMindSandbox, staged: HorseMindSandbox): void {
    const sharedWinner = target.winnerReads;
    Object.assign(target, {
      stats: staged.stats,
      seenActions: staged.seenActions,
      handFlags: staged.handFlags,
      dirty: staged.dirty,
      pairs: staged.pairs,
      dirtyPairs: staged.dirtyPairs,
      scoped: staged.scoped,
      dirtyScoped: staged.dirtyScoped,
      exploit: staged.exploit,
      flopStab: staged.flopStab,
    });
    if (sharedWinner && staged.winnerReads && sharedWinner !== staged.winnerReads) {
      sharedWinner.rows.clear();
      for (const [k, v] of staged.winnerReads.rows) sharedWinner.rows.set(k, v);
      sharedWinner.seen.clear();
      for (const s of staged.winnerReads.seen) sharedWinner.seen.add(s);
    } else {
      target.winnerReads = staged.winnerReads;
    }
  }
  private cloneWinnerReads(
    w: NonNullable<HorseMindSandbox['winnerReads']>
  ): NonNullable<HorseMindSandbox['winnerReads']> {
    const rows = new Map<string, import('../HorseWinnerRead.js').HorseWinnerReadRow>();
    for (const [k, v] of w.rows) rows.set(k, { ...v });
    return { rows, seen: new Set(w.seen) };
  }

  private cloneSandboxForObservation(state: HorseMindSandbox): HorseMindSandbox {
    const cloneStatsMap = (m: HorseMindSandbox['stats']): HorseMindSandbox['stats'] => {
      const out = new Map<string, import('../HorseMind.js').OpponentStats>();
      for (const [k, row] of m) {
        out.set(
          k,
          row.riverHu
            ? {
                ...row,
                riverHu: {
                  entries: row.riverHu.entries.map((e) => [e[0], e[1], e[2], e[3], e[4]]),
                  overflow: row.riverHu.overflow,
                },
              }
            : { ...row }
        );
      }
      return out;
    };
    const pairs = new Map<string, { n3: number; opp3: number; nR: number; oppR: number }>();
    for (const [k, v] of state.pairs) pairs.set(k, { ...v });
    const exploit = new Map<string, import('../HorseOpponentExploit.js').ExploitCounters>();
    for (const [k, v] of state.exploit) exploit.set(k, { ...v });
    let flopStab: HorseMindSandbox['flopStab'];
    if (state.flopStab) {
      flopStab = new Map();
      for (const [k, v] of state.flopStab) flopStab.set(k, { ...v });
    }
    let jam: HorseMindSandbox['jam'];
    if (state.jam) {
      jam = new Map();
      for (const [k, v] of state.jam) jam.set(k, { ...v });
    }
    return {
      ...state,
      stats: cloneStatsMap(state.stats),
      seenActions: new Set(state.seenActions),
      handFlags: new Set(state.handFlags),
      dirty: new Set(state.dirty),
      pairs,
      dirtyPairs: new Set(state.dirtyPairs),
      scoped: cloneStatsMap(state.scoped),
      dirtyScoped: new Set(state.dirtyScoped),
      exploit,
      ...(flopStab ? { flopStab } : {}),
      ...(jam ? { jam } : {}),
      ...(state.winnerReads ? { winnerReads: this.cloneWinnerReads(state.winnerReads) } : {}),
    };
  }

  private flushPending(entry: Entry): void {
    try {
      const staged = this.cloneSandboxForObservation(entry.state);
      for (const hand of entry.pendingCompletions ?? []) this.learnPublic(entry, staged, hand);
      this.mergeObservations(entry.state, staged);
    } catch {
      entry.historyError = true;
    }
  }
  private hydrate(entry: Entry, packet: HorseOwnPublicHistoryPacket): void {
    entry.historyAckDigest = packet.digest; // acknowledgement is not a loaded-history claim
    if (
      entry.historyPhase === 'loaded' ||
      !ownPublicHistoryIsValid(packet, entry.context, packet.availableAtMs)
    )
      return;
    // Pending turns retain plans in the real entry, but observe into temporary
    // views. Historical observations therefore precede live tails, and no
    // already-counted recent hand is reclassified as older data arriving last.
    // Rebuild observations in chronological order after a failed initial load.
    // Plans remain on the original state; only public observation fields merge.
    const staged = HorseMind.createSandbox();
    if (entry.state.winnerReads) {
      staged.winnerReads = this.cloneWinnerReads(entry.state.winnerReads);
    }
    const ids = new Set<string>();
    const observations: Array<{ at: number; hand: ObserveCompletedHandRequest }> = [];
    const pending = new Map(
      (entry.pendingCompletions ?? []).map((hand) => [hand.committedHandId!.toLowerCase(), hand])
    );
    for (const h of packet.hands) {
      ids.add(h.handId);
      const live = pending.get(h.handId);
      // Preserve the original bound live showdown evidence at its historical
      // position; optional history categories can contain less information.
      if (live?.handKey === `${h.tableId}:${h.handNumber}`) {
        observations.push({ at: h.playedAtMs, hand: live });
        continue;
      }
      observations.push({
        at: h.playedAtMs,
        hand: {
          type: 'OBSERVE_COMPLETED_HAND',
          requestId: 0,
          generation: h.handNumber,
          // Historical learning has no current lease or plan authority.
          fence: '',
          handKey: `${h.tableId}:${h.handNumber}`,
          committedHandId: h.handId,
          bigBlind: h.bigBlind,
          actions: h.actions,
          results: h.results ?? undefined,
          showdown: null,
          ...(h.riverCalls === undefined
            ? {}
            : {
                riverCallContext: { variant: h.variant, boardCount: 1 },
                retainedRiverCalls: h.riverCalls,
              }),
        },
      });
    }
    for (const hand of entry.pendingCompletions ?? []) {
      if (!ids.has(hand.committedHandId!))
        observations.push({
          at: Math.max(0, ...(hand.actions ?? []).map((a) => a.timestamp ?? 0)),
          hand,
        });
      ids.add(hand.committedHandId!);
    }
    observations.sort(
      (a, b) => a.at - b.at || a.hand.committedHandId!.localeCompare(b.hand.committedHandId!)
    );
    for (const { hand } of observations) this.learnPublic(entry, staged, hand);
    if (
      staged.stats.size > 512 ||
      staged.seenActions.size > 8192 ||
      staged.handFlags.size > 8192 ||
      staged.pairs.size > 2048 ||
      staged.scoped.size > 1024 ||
      staged.exploit.size > 1024 ||
      (staged.flopStab?.size ?? 0) > 1024 ||
      (staged.winnerReads?.rows.size ?? 0) > 512 ||
      (staged.winnerReads?.seen.size ?? 0) > 8192
    ) {
      if (entry.historyPhase === 'pending') this.flushPending(entry);
      entry.historyPhase = 'unavailable';
      return;
    }
    // Preserve the object and plan maps held by earlier issued requests.
    this.mergeObservations(entry.state, staged);
    entry.completedHandIds = ids;
    entry.pendingCompletions = [];
    entry.historyPhase = 'loaded';
    entry.historyError = false;
    entry.history = {
      digest: packet.digest,
      availableAtMs: packet.availableAtMs,
      hands: packet.hands.length,
      capped: packet.capped || entry.historyTailCapped === true,
    };
    entry.observedAt = Math.max(entry.observedAt, packet.availableAtMs);
    const wb = this.sharedWinnerBanks.get(HorseObserverReads.winnerBankKey(entry.context));
    if (wb) wb.observedAt = Math.max(wb.observedAt, packet.availableAtMs);
  }
  private entry(context: HorseObserverReadContext): Entry {
    const key = horseObserverReadContextKey(context)!;
    const at = this.now();
    let entry = this.entries.get(key);
    if (entry && this.idle(entry, at)) {
      // The horse is back after a long absence: its bank learned the floor
      // without it for longer than idleMs and starts fresh, as an evicted
      // entry always has.
      this.entries.delete(key);
      this.unlinkFromHands(new Set([entry]));
      this.pruneOrphanWinnerBanks();
      entry = undefined;
    }
    if (!entry) {
      const state = HorseMind.createSandbox();
      state.winnerReads = this.winnerBankFor(context).state;
      entry = {
        context: Object.freeze({ ...context }),
        serial: ++this.viewSerial,
        state,
        observedAt: 0,
        lastRunAtMs: at,
      };
      if (this.entries.size >= this.maxEntries) {
        if (this.sweepIdle(at) === 0) {
          // Pressure eviction of the least recently run entry unlinks it from
          // the hand records too, so no evicted bank stays reachable.
          const [lruKey, lru] = this.entries.entries().next().value!;
          this.entries.delete(lruKey);
          this.unlinkFromHands(new Set([lru]));
          this.pruneOrphanWinnerBanks();
        }
      }
      this.entries.set(key, entry);
    } else {
      // Least-recently-RUN order: a decision moves its entry to the tail.
      entry.lastRunAtMs = at;
      this.entries.delete(key);
      this.entries.set(key, entry);
    }
    return entry;
  }
  run<T>(
    request: FastHorseDecisionRequest,
    fn: () => T,
    // The EFFECTIVE options for what this view carries (the live option switch's value, read inside the worker).
    // The view itself stays keyed by the ORIGINAL request object: the receipt, the history acknowledgement and
    // every issued effect look it up by that object, so the request is never copied for the read view.
    carriedOpts: FastHorseDecisionRequest['opts'] = request.opts
  ): T {
    const context = horseObserverReadContextFromRequest(request);
    const anchor = anchorHorseDecisionHand(request);
    // aTournamentBreakKeepsTheHorsesMemory (default off): this decision read a context through the engine's mark on
    // a paused level clock. RECEIPT ONLY: the context above is what decides, from the request alone.
    if (context && tournamentBreakKeepsMemoryMarked(request.gameState.tournament))
      markTournamentBreakMemoryKept();
    let entry =
      context && anchor.status === 'anchored'
        ? this.entry(context)
        : { context: null, state: HorseMind.createSandbox(), observedAt: 0 };
    // horseHoldsOneMemoryOfAnOpponent (default off): a hand the worker learned after this snapshot no longer empties the
    // Horse's view. The view is carried forward; only his own plans, which may be later than the snapshot, are hidden.
    const oneMemoryOn = carriedOpts?.horseHoldsOneMemoryOfAnOpponent === true;
    const late = entry.observedAt > request.decisionTimeMs;
    const carried = late && oneMemoryOn && entry.context !== null;
    if (late && !carried)
      entry = { context: null, state: HorseMind.createSandbox(), observedAt: 0 };
    let disposition: HorseObserverReadReceipt['disposition'] = !context
      ? 'unknown_context'
      : anchor.status !== 'anchored'
        ? 'unknown_hand'
        : carried
          ? 'cutoff_carried'
          : entry.context
            ? 'independent'
            : 'cutoff_unavailable';
    const historyEntry = entry.context ? (entry as Entry) : null;
    const winnerBank = entry.context
      ? this.sharedWinnerBanks.get(HorseObserverReads.winnerBankKey(entry.context))
      : undefined;
    // Reset an entire over-capacity individual view; never retain counters
    // while losing the dedupe keys that made those counters meaningful.
    if (HorseObserverReads.overCapacity(entry)) {
      HorseObserverReads.capacityReset(entry, winnerBank);
      // RECORD ONLY: an emptied view is a new view to the decision record (HorseObserverViewNote.v).
      if (historyEntry) historyEntry.serial = ++this.viewSerial;
      disposition = 'capacity_reset';
    }
    if (historyEntry) {
      if (historyEntry.historyPhase === undefined) {
        const empty =
          historyEntry.state.stats.size === 0 && historyEntry.state.handFlags.size === 0;
        historyEntry.historyPhase =
          request.ownPublicHistoryState && request.ownPublicHistoryState !== 'unavailable' && empty
            ? 'pending'
            : 'unavailable';
      }
      if (
        request.ownPublicHistoryState === 'unavailable' &&
        historyEntry.historyPhase === 'pending'
      ) {
        this.flushPending(historyEntry);
        historyEntry.historyPhase = 'unavailable';
      }
      if (
        request.ownPublicHistory &&
        ownPublicHistoryIsValid(
          request.ownPublicHistory,
          historyEntry.context,
          request.decisionTimeMs
        )
      ) {
        try {
          const wasLoaded = historyEntry.historyPhase === 'loaded';
          this.hydrate(historyEntry, request.ownPublicHistory);
          // ownPublicHistoryIsAsOfItsRead (default off): this decision is the one that hydrated with the option on.
          if (
            !wasLoaded &&
            historyEntry.historyPhase === 'loaded' &&
            carriedOpts?.ownPublicHistoryIsAsOfItsRead === true
          )
            markOwnHistoryAsOfReadHydrated();
        } catch {
          if (historyEntry.historyPhase === 'pending') this.flushPending(historyEntry);
          historyEntry.historyError = true;
          historyEntry.historyPhase = 'unavailable';
        }
      }
      if (historyEntry.historyError) disposition = 'history_unavailable';
    }
    const history = historyEntry?.history;
    const pooled = entry.context ? this.publicProfiles.read(request) : null;
    const winnerAfterCutoff = !!winnerBank && winnerBank.observedAt > request.decisionTimeMs;
    const floorBootEligible =
      pooled !== null &&
      this.floorBootstrap !== null &&
      this.floorBootstrap.availableAtMs <= request.decisionTimeMs &&
      (this.floorBootstrap.winnerReads.rows.size > 0 || this.floorBootstrap.flopStab.size > 0);
    // THE PRE-REPAIR DISCOUNT REACHES THE DECISION (2026-11-14). The pooled rows are the opponent rows a
    // production decision reads, and their mode and public domain say whether the defective learner built them
    // (cash, table speed). That keying and the post-release counts supplied at boot travel with this decision's
    // own detached state, for the exact rows and the donors alike, exactly where their counters go: never a
    // process-wide map another decision could read. Rows that are not pre-repair keyed add nothing.
    const pooledProvenance = new Map<string, PooledRowProvenance>();
    if (pooled)
      for (const row of [...pooled.rows, ...pooled.donors.map((d) => d.profile)]) {
        const provenance = HorseMind.pooledRowProvenance(row);
        if (provenance)
          pooledProvenance.set(
            opponentMemoryKey(row.user_id, row.variant, row.mode, row.size),
            provenance
          );
      }
    // A LONG MEMORY OF SHOWN RIVER STRENGTH (2026-11-15). Each pooled exact row that carries a durable shown river
    // record (horse_exact_profiles.shown_river) brings the read of it at THIS decision's time into the decision's own
    // detached state, beside its counters, only when the decision's options turn styleLongShownMemory on. The row is
    // the one the pooled read already chose by availability (accepted at or before decisionTimeMs), so the record
    // holds only evidence accepted before the decision. Donor rows never carry one. With the option off nothing is
    // carried, so the state, the read frame and the decision are exactly what they were.
    const pooledShownRiver = new Map<string, ShownRiverRead>();
    if (pooled && carriedOpts?.styleLongShownMemory === true)
      for (const row of pooled.rows) {
        const read = shownRiverReadOf(row.shown_river, request.decisionTimeMs);
        if (read)
          pooledShownRiver.set(
            opponentMemoryKey(row.user_id, row.variant, row.mode, row.size),
            read
          );
      }
    // THE POSTFLOP READ BY STREET AND FLOP TEXTURE (2026-11-17). Each pooled exact row of an Omaha game that carries
    // a well-formed street read (horse_exact_profiles.street_counters) brings a detached copy of it into the
    // decision's own state, beside its counters. The row is the one the pooled read already chose by availability
    // (accepted at or before decisionTimeMs). Donor rows never carry one, and a Hold'em row carries nothing, so a
    // Hold'em decision's state and read frame are exactly what they were. No decision reads it yet
    // (HorseMind.omahaStreetReadOf has no caller): the action is the same with the record or without it.
    const pooledStreetRead = new Map<string, StreetReadCounters>();
    if (pooled)
      for (const row of pooled.rows)
        if (streetReadCarriedFor(row.variant) && validStreetRead(row.street_counters))
          pooledStreetRead.set(
            opponentMemoryKey(row.user_id, row.variant, row.mode, row.size),
            copyStreetRead(row.street_counters)
          );
    // HOW A RE-RAISER ANSWERS BEING RE-RAISED (2026-11-18). Each pooled exact row of an Omaha game that carries a
    // well-formed record (horse_exact_profiles.reraise_response) brings a detached copy of it into the decision's own
    // state, beside its counters: the same row the pooled read already chose by availability. Donor rows never carry
    // one and a Hold'em row carries nothing, so a Hold'em decision's state and read frame are exactly what they were.
    // Read only by the default-OFF option omahaReraisedCallVsRaisePriced (HorseMind.omahaReraiseResponseOf).
    const pooledReraiseResponse = new Map<string, ReraiseResponseCounters>();
    if (pooled)
      for (const row of pooled.rows)
        if (reraiseResponseCarriedFor(row.variant) && validReraiseResponse(row.reraise_response))
          pooledReraiseResponse.set(
            opponentMemoryKey(row.user_id, row.variant, row.mode, row.size),
            copyReraiseResponse(row.reraise_response)
          );
    // WHAT A FLOP BET SHOWED AND WHAT CALLING IT RETURNED (2026-11-19). Each pooled exact row of an Omaha game that
    // carries a well-formed record (horse_exact_profiles.flop_shown) brings a detached copy of it into the decision's
    // own state, beside its counters: the same row the pooled read already chose by availability. Donor rows never
    // carry one and a Hold'em row carries nothing, so a Hold'em decision's state and read frame are exactly what
    // they were. No decision reads it yet (HorseMind.omahaFlopShownOf has no caller): the action is the same with
    // the record or without it.
    const pooledFlopShown = new Map<string, FlopShownCounters>();
    if (pooled)
      for (const row of pooled.rows)
        if (flopShownCarriedFor(row.variant) && validFlopShown(row.flop_shown))
          pooledFlopShown.set(
            opponentMemoryKey(row.user_id, row.variant, row.mode, row.size),
            copyFlopShown(row.flop_shown)
          );
    // THE PRICE BEHIND A FOLD-TO-RAISE CELL (2026-11-19). The same rows bring a detached copy of a well-formed
    // price record (horse_exact_profiles.street_counters_price) under the same rule. Read only with the default-off
    // omahaReadIsByStreetAndTexture and omahaSampledRaiseIsPricedAtEverySize both on (HorseOmahaReadByStreetRule).
    const pooledStreetPrice = new Map<string, StreetPriceCounters>();
    if (pooled)
      for (const row of pooled.rows)
        if (flopShownCarriedFor(row.variant) && validStreetPrice(row.street_counters_price))
          pooledStreetPrice.set(
            opponentMemoryKey(row.user_id, row.variant, row.mode, row.size),
            copyStreetPrice(row.street_counters_price)
          );
    // HOW AN OPENER ANSWERS A 3-BET (2026-11-24). Each pooled exact row of an nlh, plo4 or plo5 game that carries a
    // well-formed record (horse_exact_profiles.opener_response) brings a detached copy of it into the decision's own
    // state, beside its counters: the same row the pooled read already chose by availability. Donor rows never carry
    // one. Read only by default-OFF options (HorseMind.openerResponseOf).
    const pooledOpenerResponse = new Map<string, OpenerResponseCounters>();
    if (pooled)
      for (const row of pooled.rows)
        if (openerResponseCarriedFor(row.variant) && validOpenerResponse(row.opener_response))
          pooledOpenerResponse.set(
            opponentMemoryKey(row.user_id, row.variant, row.mode, row.size),
            copyOpenerResponse(row.opener_response)
          );
    // THE PROFILE COMPLETENESS CAP (2026-11-15, option holdemProfileCompletenessCap, default off): a pooled exact or
    // donor row whose stored profile is not complete (back-fill pending, or no public domain on file) is named in
    // the decision's own detached state, so the style read caps its confidence. With the option off nothing is
    // carried, so the state, the read frame and the decision are exactly what they were.
    const pooledProfileIncomplete = new Map<string, true>();
    if (pooled && carriedOpts?.holdemProfileCompletenessCap === true)
      for (const row of [...pooled.rows, ...pooled.donors.map((d) => d.profile)])
        if (!profileQualification(row).complete)
          pooledProfileIncomplete.set(
            opponentMemoryKey(row.user_id, row.variant, row.mode, row.size),
            true
          );
    // Public counters use a detached map. Individual observations, dedupe
    // and private plans retain this horse's original ownership.
    const executionState =
      pooled || winnerAfterCutoff
        ? {
            ...entry.state,
            ...(pooled
              ? {
                  exploit: new Map(entry.state.exploit),
                  ...(pooled.donors.length ? { donorStaleness: new Map<string, number>() } : {}),
                  ...(pooledProvenance.size ? { pooledProvenance } : {}),
                  ...(pooledShownRiver.size ? { pooledShownRiver } : {}),
                  ...(pooledProfileIncomplete.size ? { pooledProfileIncomplete } : {}),
                  ...(pooledStreetRead.size ? { pooledStreetRead } : {}),
                  ...(pooledReraiseResponse.size ? { pooledReraiseResponse } : {}),
                  ...(pooledFlopShown.size ? { pooledFlopShown } : {}),
                  ...(pooledStreetPrice.size ? { pooledStreetPrice } : {}),
                  ...(pooledOpenerResponse.size ? { pooledOpenerResponse } : {}),
                  ...(floorBootEligible ? { flopStab: new Map(entry.state.flopStab ?? []) } : {}),
                }
              : {}),
            ...(winnerAfterCutoff || floorBootEligible
              ? {
                  winnerReads: (() => {
                    const wr = createWinnerReadState();
                    if (!winnerAfterCutoff && entry.state.winnerReads?.rows) {
                      for (const [k, v] of entry.state.winnerReads.rows) wr.rows.set(k, { ...v });
                    }
                    return wr;
                  })(),
                }
              : {}),
          }
        : entry.state;
    if (pooled) {
      for (const row of pooled.rows)
        // Its counters and, when the row has one, its long participation window (2026-11-15).
        executionState.exploit!.set(
          opponentMemoryKey(row.user_id, row.variant, row.mode, row.size),
          durableProfileCounters(row)
        );
      // The sibling table size of the same public-memory domain, for a thin
      // or missing exact row to borrow at its hand-clock staleness.
      for (const { profile: row, staleness } of pooled.donors) {
        const key = opponentMemoryKey(row.user_id, row.variant, row.mode, row.size);
        executionState.exploit!.set(key, durableProfileCounters(row));
        executionState.donorStaleness!.set(key, staleness);
      }
      if (floorBootEligible && entry.context && this.floorBootstrap) {
        const authorizedIds = new Set<string>();
        for (const r of pooled.rows) authorizedIds.add(r.user_id);
        for (const d of pooled.donors) authorizedIds.add(d.profile.user_id);
        const scope = this.scope(entry.context);
        const mode = entry.context.format === 'cash' ? 'cash' : 'tournament';
        const wScope = winnerReadScopeOf(entry.context.variant, mode);
        for (const uid of authorizedIds) {
          const fKey = `${scope}|${uid}`;
          const bootFlop = this.floorBootstrap.flopStab.get(fKey);
          if (bootFlop) {
            const curFlop = executionState.flopStab?.get(fKey);
            if (
              !curFlop ||
              (curFlop.flopCheckedToOpps < 8 &&
                bootFlop.flopCheckedToOpps > curFlop.flopCheckedToOpps)
            ) {
              executionState.flopStab!.set(fKey, { ...bootFlop });
            }
          }
          const bootWinner =
            (wScope ? this.floorBootstrap.winnerReads.rows.get(`${wScope}|${uid}`) : undefined) ??
            (mode === 'cash' ? this.floorBootstrap.winnerReads.rows.get(uid) : undefined);
          if (bootWinner && executionState.winnerReads) {
            const wKey = wScope ? `${wScope}|${uid}` : uid;
            const curWinner = executionState.winnerReads.rows.get(wKey);
            if (!curWinner || (curWinner.w < 50 && bootWinner.w > curWinner.w)) {
              executionState.winnerReads.rows.set(wKey, { ...bootWinner });
              if (mode === 'cash') {
                const bareCur = executionState.winnerReads.rows.get(uid);
                if (!bareCur || (bareCur.w < 50 && bootWinner.w > bareCur.w)) {
                  executionState.winnerReads.rows.set(uid, { ...bootWinner });
                }
              }
            }
          }
        }
      }
    }
    // styleEvidenceIsTheSameOnEveryWorker (default off; styleEvidenceFloor.ts, bar A3): the style rows of the players
    // seated at this table come from this worker's style evidence FLOOR as of the decision's own time, in a small
    // detached copy, never from the worker's own-table maps. Laid over the state after it is built and never cloned
    // or learned into. With the option off nothing below runs and both states are what they were. Memory only: no
    // await, no database read, no timer.
    let styleFloorMaps: HorseMindSandbox['styleMaps'];
    this.styleEvidenceNote = null;
    if (carriedOpts?.styleEvidenceIsTheSameOnEveryWorker === true) {
      // The floor's mirror lag at this decision is noted for the runtime's counters (bar B4 reads the share of
      // decisions over 15 s, measured with the option on); a number, nothing else.
      const styleFloorLagMs = this.styleEvidenceFloor.lagMs();
      const note = { lagMs: styleFloorLagMs, pastJournal: false, unavailable: false };
      this.styleEvidenceNote = note;
      try {
        // A seed started after READY is still running (styleEvidenceFloorArming.ts): the floor is not read yet.
        if (this.styleEvidenceFloor.seeding) throw new Error('style evidence floor seeding');
        const gs = request.gameState;
        const view = this.styleEvidenceFloor.view(
          (Array.isArray(gs.players) ? gs.players : []).map((p) => p.user_id),
          gs.gameVariant,
          gs.gameMode === 'tournament' || gs.tournament ? 'tournament' : 'cash',
          request.decisionTimeMs,
          HorseMind.styleMapsInPlace()
        );
        styleFloorMaps = view.maps;
        if (!view.asOfComplete) note.pastJournal = true;
        markStyleEvidenceFloorRead({
          lag: styleEvidenceFloorLagReceipt(styleFloorLagMs),
          differs: view.differs,
        });
      } catch {
        note.unavailable = true;
      }
    }
    // observerEntryReadsTheFloorRecordWindowed (default off; entryReadFloor.ts, BARS-B W3): each seated player's
    // windows from this worker's entry-read floor as of the decision's own time, in a small detached map laid beside the
    // state (never added to the entry's counters, never learned into). With the option off nothing below runs and the
    // states are what they were. Memory only: no await, no database read, no timer. While a seed started after READY
    // is running, nothing is laid (the decision reads today's values) and the receipt says so.
    // preflopRaiseReadsTheFloorRecordWindowed (default off; readsB2-24, BARS-B2 R2): the same floor's pfr windows, in
    // their own map, laid only when that option is on (so each option's reads act only under its own switch).
    let entryFloorReads: Map<string, EntryFloorRead> | undefined;
    let floorPfrReads: Map<string, FloorPfrRead> | undefined;
    takeEntryFloorRead();
    takeFloorPfrRead();
    const entryFloorOn = carriedOpts?.observerEntryReadsTheFloorRecordWindowed === true;
    const floorPfrOn = carriedOpts?.preflopRaiseReadsTheFloorRecordWindowed === true;
    if (entryFloorOn || floorPfrOn) {
      try {
        if (this.entryReadFloor.seeding) {
          if (entryFloorOn) markEntryFloorRead(true);
          if (floorPfrOn) markFloorPfrRead(true);
        } else {
          const gs = request.gameState;
          const seated = (Array.isArray(gs.players) ? gs.players : []).map((p) => p.user_id);
          const floorMode = gs.gameMode === 'tournament' || gs.tournament ? 'tournament' : 'cash';
          if (entryFloorOn) {
            entryFloorReads = this.entryReadFloor.view(
              seated,
              gs.gameVariant,
              floorMode,
              request.decisionTimeMs
            );
            markEntryFloorRead(false);
          }
          if (floorPfrOn) {
            floorPfrReads = this.entryReadFloor.pfrView(
              seated,
              gs.gameVariant,
              floorMode,
              request.decisionTimeMs
            );
            markFloorPfrRead(false);
          }
        }
      } catch {
        entryFloorReads = undefined;
        floorPfrReads = undefined;
        this.entryReadFloorUnavailable = true;
      }
    }
    const lay = <S extends HorseMindSandbox>(state: S): S =>
      entryFloorReads || floorPfrReads
        ? {
            ...state,
            ...(entryFloorReads ? { entryFloorReads } : {}),
            ...(floorPfrReads ? { floorPfrReads } : {}),
          }
        : state;
    const styleFloorState = lay(
      styleFloorMaps ? { ...executionState, styleMaps: styleFloorMaps } : executionState
    );
    let runState =
      historyEntry?.historyPhase === 'pending' && (historyEntry.pendingCompletions?.length ?? 0) > 0
        ? (() => {
            const temporary = this.cloneSandboxForObservation(executionState);
            for (const hand of historyEntry.pendingCompletions!)
              this.learnPublic(historyEntry, temporary, hand);
            return lay(styleFloorMaps ? { ...temporary, styleMaps: styleFloorMaps } : temporary);
          })()
        : styleFloorState;
    // horseHoldsOneMemoryOfAnOpponent (default off; oneOpponentMemory.ts): the decision reads what the Horse holds of
    // each seated opponent over all his hands with him, laid over the state it would have read. Off, nothing below
    // runs. Memory only: no await, no database read, no timer. While a seed started after READY is running nothing is
    // laid (the decision reads today's view) and the receipt says so.
    let held: Map<string, number> | null = null;
    takeOneMemoryRead();
    if (carried)
      runState = {
        ...runState,
        plans: new Map(),
        raisePlans: new Map(),
        outlooks: new Map(),
        planFingerprints: new Map(),
      };
    if (oneMemoryOn && context) {
      try {
        if (this.oneMemory.seeding) markOneMemoryRead({ seeding: true });
        else {
          const seated = (Array.isArray(request.gameState.players) ? request.gameState.players : [])
            .map((p) => p.user_id)
            .filter((id): id is string => typeof id === 'string');
          const reads = this.oneMemory.read(request.player.user_id, seated, context.variant);
          runState = layOneMemory(runState, seated, this.scope(context), reads);
          held = new Map([...reads].map(([id, r]) => [id, r.held]));
          markOneMemoryRead({ seeding: false });
        }
      } catch {
        held = null;
        this.oneMemoryUnavailable = true;
      }
    }
    this.requests.set(request, {
      state: styleFloorState,
      shadowState: runState,
      boundary: entry,
      receipt: Object.freeze({
        version: pooled ? 3 : history ? 2 : 1,
        ...(pooled
          ? {
              individualVersion: history ? (2 as const) : (1 as const),
              pooledPublicProfiles: pooled.receipt,
            }
          : {}),
        disposition: pooled && disposition === 'independent' ? 'pooled_public' : disposition,
        context: entry.context,
        cutoffMs: request.decisionTimeMs,
        learnedThroughMs: entry.observedAt,
        history: history ? 'own_public_window' : 'volatile_only',
        ...(history
          ? {
              historyDigest: history.digest,
              historyAvailableAtMs: history.availableAtMs,
              historyHands: history.hands,
              historyCapped: history.capped,
            }
          : {}),
      }),
      historyAckDigest: historyEntry?.historyAckDigest ?? null,
      note: Object.freeze(
        held
          ? {
              v: this.oneMemory.viewSerial(context!.variant),
              d: 'one_memory' as const,
              n: context!.dealtCount,
              h: -1,
            }
          : {
              v: historyEntry?.serial ?? 0,
              d: pooled && disposition === 'independent' ? 'pooled_public' : disposition,
              n: entry.context?.dealtCount ?? 0,
              h: history ? history.hands : historyEntry?.historyPhase === 'pending' ? -2 : -1,
            }
      ),
      held,
    });
    if (entry.context && anchor.status === 'anchored') {
      const key = horseHandAnchorKey(anchor);
      if (!this.hands.has(key)) {
        if (this.hands.size >= this.maxHands) this.hands.delete(this.hands.keys().next().value!);
        this.hands.set(key, {
          signature: JSON.stringify([
            context!.variant,
            context!.format,
            context!.dealtCount,
            ...(context!.version === 2 ? [publicMemoryDomainKey(context!.publicMemoryDomain)] : []),
          ]),
          entries: new Set(),
          conflict: false,
        });
      }
      const hand = this.hands.get(key)!;
      if (
        hand.signature !==
        JSON.stringify([
          context!.variant,
          context!.format,
          context!.dealtCount,
          ...(context!.version === 2 ? [publicMemoryDomainKey(context!.publicMemoryDomain)] : []),
        ])
      )
        hand.conflict = true;
      if (hand.entries.size >= 10 && !hand.entries.has(entry as Entry)) hand.conflict = true;
      else hand.entries.add(entry as Entry);
    }
    try {
      return HorseMind.runInSandbox(runState, fn);
    } finally {
      entry.observedAt = Math.max(entry.observedAt, request.decisionTimeMs);
    }
  }
  receipt(request: FastHorseDecisionRequest): HorseObserverReadReceipt | null {
    return this.requests.get(request)?.receipt ?? null;
  }
  /**
   * horseHoldsOneMemoryOfAnOpponent, RECORD ONLY: [seat, hands held] of each live opponent over every condition, for
   * the decision record's `or`. Null when the decision did not read the one memory (the caller reads its view).
   */
  heldRecords(request: FastHorseDecisionRequest): Array<[number, number]> | null {
    const held = this.requests.get(request)?.held;
    if (!held) return null;
    const out: Array<[number, number]> = [];
    for (const p of countedOpponentSeats(
      request.gameState.players,
      request.player.user_id,
      request.gameState.dealtSeatIds
    ))
      out.push([p.seat, held.get(p.userId) ?? 0]);
    return out;
  }
  /** RECORD ONLY: which view run(request, ...) read (the decision record's `om`); null when run() did not execute. */
  viewNote(request: FastHorseDecisionRequest): HorseObserverViewNote | null {
    return this.requests.get(request)?.note ?? null;
  }
  historyAcknowledgement(request: FastHorseDecisionRequest): string | null {
    return this.requests.get(request)?.historyAckDigest ?? null;
  }
  /**
   * Read-only re-entry into the exact observer sandbox used by run(request, ...) for deferred
   * staged option shadow re-decisions. Never mutates boundary.observedAt; falls back to fn()
   * when run() did not execute for this request (e.g. a unit test overriding runDecisionReadView).
   */
  runReadOnly<T>(request: FastHorseDecisionRequest, fn: () => T): T {
    const entry = this.requests.get(request);
    if (!entry) return fn();
    return HorseMind.runInSandbox(entry.shadowState, fn);
  }
  runIssued<T>(request: FastHorseDecisionRequest | null, fn: () => T): T {
    const entry = request ? this.requests.get(request) : undefined;
    if (!entry) throw Error('Original independent observer view unavailable');
    try {
      return HorseMind.runInSandbox(entry.state, fn);
    } finally {
      entry.boundary.observedAt = Math.max(entry.boundary.observedAt, this.now());
    }
  }
  runContext<T>(context: HorseObserverReadContext, fn: () => T): T {
    if (!horseObserverReadContextKey(context)) throw Error('Invalid independent observer context');
    const entry = this.entry(context);
    try {
      return HorseMind.runInSandbox(entry.state, fn);
    } finally {
      entry.observedAt = Math.max(entry.observedAt, this.now());
    }
  }
  complete(
    request: ObserveCompletedHandRequest,
    observe: (request: ObserveCompletedHandRequest) => void
  ): number {
    const key = horseCompletedHandKey(request);
    if (
      !key ||
      typeof request.committedHandId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        request.committedHandId
      )
    )
      return 0;
    if (this.completed.has(key)) return 0;
    const entries = this.hands.get(key);
    if (entries?.conflict) return 0;
    const pooledLearned = this.publicProfiles.observe(request);
    const targets = new Set<Entry>();
    if (request.observerParticipants !== undefined) {
      if (
        !observerParticipantsBind(request.observerParticipants, request) ||
        request.observerParticipants.status !== 'bound'
      )
        return 0;
      for (const context of request.observerParticipants.contexts) {
        const entry = this.entries.get(horseObserverReadContextKey(context)!);
        if (entry) targets.add(entry); // no creation of floor-wide observer banks
      }
    } else if (entries) for (const entry of entries.entries) targets.add(entry);
    if (!targets.size) return pooledLearned;
    this.hands.delete(key);
    if (this.completed.size >= this.maxHands)
      this.completed.delete(this.completed.values().next().value!);
    this.completed.add(key);
    const at = this.now();
    if (++this.completionsSinceSweep >= 64) {
      this.completionsSinceSweep = 0;
      this.sweepIdle(at);
    }
    let learned = 0;
    const idleEvicted = new Set<Entry>();
    for (const entry of targets) {
      if (this.idle(entry, at)) {
        // A bank whose horse has not decided here for idleMs does not keep
        // learning the floor; it leaves, and is unlinked from every hand
        // record (one pass, after the loop) so no hand can reach it again.
        const idleKey = horseObserverReadContextKey(entry.context)!;
        if (this.entries.get(idleKey) === entry) this.entries.delete(idleKey);
        idleEvicted.add(entry);
        continue;
      }
      const id = request.committedHandId.toLowerCase();
      if (entry.completedHandIds?.has(id)) continue;
      (entry.completedHandIds ??= new Set()).add(id);
      if (entry.historyPhase !== 'loaded') {
        const tail = this.publicCopy(request);
        (entry.pendingCompletions ??= []).push(tail);
        const wasPending = entry.historyPhase === 'pending';
        if (
          entry.pendingCompletions.length > 64 ||
          Buffer.byteLength(JSON.stringify(entry.pendingCompletions)) > 256 * 1024
        ) {
          if (entry.historyPhase === 'pending') this.flushPending(entry);
          entry.historyPhase = 'unavailable';
          while (
            entry.pendingCompletions.length > 64 ||
            Buffer.byteLength(JSON.stringify(entry.pendingCompletions)) > 256 * 1024
          )
            entry.pendingCompletions.shift();
          entry.historyTailCapped = true;
        }
        if (wasPending) {
          entry.observedAt = Math.max(entry.observedAt, this.now());
          learned++;
          continue;
        }
      }
      HorseMind.runInSandbox(entry.state, () => {
        const mode = entry.context.format === 'cash' ? 'cash' : 'tournament';
        const size =
          entry.context.dealtCount <= 2 ? 'hu' : entry.context.dealtCount <= 5 ? 'short' : 'full';
        HorseMind.setDecisionScope(
          `${entry.context.variant.startsWith('plo') || entry.context.variant === 'flo8' ? 'omaha' : entry.context.variant === 'short_deck' ? 'sixplus' : 'holdem'}:${size}`,
          entry.context.variant,
          mode
        );
        observeHandResults(
          request.handKey,
          request.results,
          request.bigBlind,
          winnerReadScopeOf(entry.context.variant, mode),
          [id]
        );
        entry.observedAt = Math.max(entry.observedAt, this.now());
        const wb = this.sharedWinnerBanks.get(HorseObserverReads.winnerBankKey(entry.context));
        if (wb) wb.observedAt = Math.max(wb.observedAt, entry.observedAt);
        const independent = { ...request, scope: HorseMind.currentScope() };
        delete independent.durableOpponentProfiles;
        observe(independent);
        learned++;
      });
      // The same cap run() applies, applied where the growth actually
      // happens. Before this, only a decision could trigger the reset, so an
      // entry that only ever completed grew without bound.
      if (HorseObserverReads.overCapacity(entry)) {
        const wb = this.sharedWinnerBanks.get(HorseObserverReads.winnerBankKey(entry.context));
        HorseObserverReads.capacityReset(entry, wb);
        entry.serial = ++this.viewSerial; // record only (HorseObserverViewNote.v)
      }
    }
    this.unlinkFromHands(idleEvicted);
    if (idleEvicted.size > 0) this.pruneOrphanWinnerBanks();
    return learned + pooledLearned;
  }
  clear(): void {
    this.publicProfiles.clear();
    this.floorBootstrap = null;
    this.entries.clear();
    this.sharedWinnerBanks.clear();
    this.hands.clear();
    this.completed.clear();
  }
}
