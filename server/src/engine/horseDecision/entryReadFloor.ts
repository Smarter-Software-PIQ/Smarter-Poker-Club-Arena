/**
 * THE ENTRY-READ FLOOR (observerEntryReadsTheFloorRecordWindowed, default OFF; PLO lead-24 worker styleB24, 2026-12-20,
 * Half B of onerecord23's audit; Half A is styleEvidenceFloor.ts).
 *
 * WHY. A decision reads three opponent reads from the deciding Horse's OWN per-worker observer entry (observerReads.ts):
 * the fold-vs-aggression rate, the vpip rate and the probe tally. The entry holds only the hands that Horse shared with
 * the opponent in the exact dealt count since the entry was created (plus at most 64 hydrated own hands): median 6
 * hands, none for 12.6% of decision-opponent pairs on Dec 17, even when the floor saw the opponent many times. The
 * lifetime sum is not the cure (#12717 failed its grade: people change how they play). styleB24/MEASURE.md measured, on
 * every floor hand Dec 4-20 with a held-out half, that a RECENCY WINDOW of the floor-wide record predicts each of these
 * three reads' next behaviour better than today's entry (fold-vs-aggression +3.2 SE, vpip +4.5 SE, probe +2.5 SE) and no
 * window beat today's read for the other entry reads (left as they are). Root cause:
 * docs/horse-root-causes.d/the-observer-entry-reads-only-its-own-hands.md.
 *
 * WHAT. One floor per worker, a function of the hands the floor completed and never of the worker or its boot time:
 *  - every completed hand is filed exactly once (keyed by its hand key; own tables and mirrored hands through the
 *    worker's completed-hand learner, the boot seed's hands through the same learner) as that hand's DELTA of the
 *    ENTRY_READ_FLOOR_FIELDS counters per player, computed by the engine's own observer learning (HorseMind.observe on
 *    completedHandActionsForMind, as observerReads.learnPublic) in a fresh throwaway sandbox;
 *  - kept per player x game variant x format: the newest ENTRY_READ_FLOOR_HANDS hands within ENTRY_READ_FLOOR_WINDOW_MS;
 *  - a decision is handed, for each seated player, the window sums AS OF its own time (hands whose last action is later
 *    than the decision, or 24 h older, are left out): never the floor itself, never added to the entry's counters.
 * The floor learns, and its seed read runs, only while the option (or preflopRaiseReadsTheFloorRecordWindowed, which
 * reads the same floor's pfr window, BARS-B2) is switched on (EntryReadFloorArming below); both off it holds nothing. Nothing here awaits, reads a database, sets a timer or keys on person vs Horse.
 */
import { HorseMind, type ReadScope } from '../HorseMind.js';
import { withBrainTelemetrySuspended } from '../BrainTelemetry.js';
import { bettingStructureFor } from '../BettingStructure.js';
import type { MemoryMode } from '../HorseOpponentMemory.js';
import { completedHandActionsForMind } from './completedHandActions.js';
import type { EntryFloorRead } from './entryReadFloorReceipt.js';
import type { FloorPfrRead } from './floorPfrReadReceipt.js';

/** One completed hand as the floor files it (a subset of the completed-hand observation; the boot rows give the same). */
export interface EntryReadFloorHand {
  handKey: string;
  actions: Parameters<typeof HorseMind.observeHandComplete>[1];
  bigBlind: number;
  scope?: ReadScope | null;
  riverCallContext?:
    | { variant: string; boardCount?: number }
    | Parameters<typeof HorseMind.observeHandComplete>[6];
  mode?: MemoryMode;
  /** When the hand's actions carry no timestamp: the instant to file it under (a boot row's created_at). */
  fallbackAtMs?: number | null;
}

/** The instant of a hand's last action (the largest finite action timestamp), or null when it carries none. */
function lastActionMsOf(actions: EntryReadFloorHand['actions']): number | null {
  let last = 0;
  for (const a of actions ?? []) {
    const t = (a as { timestamp?: unknown })?.timestamp;
    if (typeof t === 'number' && Number.isFinite(t) && t > last) last = t;
  }
  return last > 0 ? last : null;
}

/** The counters a hand's delta carries, in this order (OpponentStats field names). The first six are
 *  observerEntryReadsTheFloorRecordWindowed's; `pfr` (appended, never reordered) is preflopRaiseReadsTheFloorRecordWindowed's. */
export const ENTRY_READ_FLOOR_FIELDS = [
  'hands',
  'vpip',
  'folds',
  'facedAggr',
  'ctBets',
  'ctProbes',
  'pfr',
] as const;
const W = ENTRY_READ_FLOOR_FIELDS.length;
/** Hands kept per player x game x format (the probe window, the widest). */
export const ENTRY_READ_FLOOR_HANDS = 400;
/** The windows' age limit (BARS-B W3): 24 h before the decision. */
export const ENTRY_READ_FLOOR_WINDOW_MS = 24 * 3_600_000;
/** fold-vs-aggression and vpip: the newest 100 hands within 24 h; probe tally: the newest 400 (MEASURE.md). */
export const ENTRY_READ_FOLD_WINDOW_HANDS = 100;
export const ENTRY_READ_VPIP_WINDOW_HANDS = 100;
export const ENTRY_READ_PROBE_WINDOW_HANDS = 400;
/** preflopRaiseReadsTheFloorRecordWindowed: the pfr rate's window, the newest 400 within 24 h (readsB2-24 step 1, held-out). */
export const FLOOR_PFR_WINDOW_HANDS = 400;
/** Player x game x format rows kept; the least recently filed row is shed past it (counted). */
export const ENTRY_READ_FLOOR_MAX_ROWS = 16_384;
/** Hand keys remembered so a hand is filed once (the 60,000-hand seed and the live tail). */
export const ENTRY_READ_FLOOR_HAND_KEYS = 131_072;

interface Row {
  at: number[];
  /** W counters per hand, in the order of `at` */
  d: number[];
}

/** One completed hand's delta per player (the engine's own observer learning in a fresh sandbox). Pure. */
export function entryReadFloorDeltaOf(hand: EntryReadFloorHand): Map<string, number[]> {
  const out = new Map<string, number[]>();
  const variant = String(hand.riverCallContext?.variant ?? '');
  const scope = (hand.scope ?? null) as ReadScope | null;
  const acts = completedHandActionsForMind(hand.actions, scope ?? undefined);
  if (!acts) return out;
  const sandbox = HorseMind.createSandbox();
  const parts = String(hand.handKey).split(':');
  const handNumber = Number(parts[1]);
  const identity =
    parts.length === 2 && parts[0] && Number.isSafeInteger(handNumber)
      ? { version: 1 as const, tableId: parts[0], handNumber }
      : undefined;
  const dealt = new Set(acts.actions.map((a) => a.userId)).size;
  withBrainTelemetrySuspended(() =>
    HorseMind.runInSandbox(sandbox, () => {
      HorseMind.setDecisionScope(scope, variant || null, hand.mode ?? 'tournament');
      HorseMind.observe(
        acts.actions,
        [],
        identity,
        dealt,
        hand.bigBlind,
        bettingStructureFor(variant)
      );
    })
  );
  for (const [userId, s] of sandbox.stats) {
    const v = ENTRY_READ_FLOOR_FIELDS.map(
      (f) => Number((s as unknown as Record<string, unknown>)[f]) || 0
    );
    if (v.some((x) => x !== 0)) out.set(userId, v);
  }
  return out;
}

const rowKey = (userId: string, variant: string, mode: MemoryMode): string =>
  `${String(variant).toLowerCase()}|${mode}|${userId}`;

/** Index of the first entry of `at` greater than t. */
function upper(at: readonly number[], t: number): number {
  let lo = 0;
  let hi = at.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (at[m]! <= t) lo = m + 1;
    else hi = m;
  }
  return lo;
}
/** Index of the first entry of `at` at or after t. */
function lower(at: readonly number[], t: number): number {
  let lo = 0;
  let hi = at.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (at[m]! < t) lo = m + 1;
    else hi = m;
  }
  return lo;
}

export class HorseEntryReadFloor {
  private readonly rows = new Map<string, Row>();
  private readonly learned = new Set<string>();
  private newestMs = -Infinity;
  private counts = { filed: 0, duplicate: 0, seeded: 0, shed: 0, refused: 0 };
  /** A seed started after READY is still running: decisions read today's values until it is done. */
  seeding = false;

  constructor(
    private readonly caps: { rows: number; handKeys: number } = {
      rows: ENTRY_READ_FLOOR_MAX_ROWS,
      handKeys: ENTRY_READ_FLOOR_HAND_KEYS,
    }
  ) {}

  get shed(): number {
    return this.counts.shed;
  }
  stats(): Readonly<typeof this.counts> & { rows: number; entries: number } {
    let entries = 0;
    for (const r of this.rows.values()) entries += r.at.length;
    return { ...this.counts, rows: this.rows.size, entries };
  }
  /** Heap estimate of the kept rows (numbers as doubles, array and key overhead included); bar B4. */
  approxBytes(): number {
    let b = 0;
    for (const [k, r] of this.rows) b += 96 + 2 * k.length + 8 * r.at.length * (1 + W);
    return b + 64 * this.learned.size;
  }
  clear(): void {
    this.rows.clear();
    this.learned.clear();
    this.newestMs = -Infinity;
  }

  /**
   * File one completed hand once. `seeded` marks a boot-read hand (counted apart). Returns whether it was filed (false:
   * already held, no timestamp, or nothing to learn).
   */
  learn(hand: EntryReadFloorHand, seeded = false): boolean {
    if (!hand || typeof hand.handKey !== 'string' || !hand.handKey) return false;
    if (this.learned.has(hand.handKey)) {
      this.counts.duplicate++;
      return false;
    }
    const at = lastActionMsOf(hand.actions) ?? hand.fallbackAtMs ?? null;
    const variant = String(hand.riverCallContext?.variant ?? '');
    if (at === null || !Number.isFinite(at) || !variant) {
      this.counts.refused++;
      return false;
    }
    const deltas = entryReadFloorDeltaOf(hand);
    this.learned.add(hand.handKey);
    while (this.learned.size > this.caps.handKeys)
      this.learned.delete(this.learned.values().next().value!);
    if (deltas.size === 0) return false;
    const mode: MemoryMode = hand.mode === 'cash' ? 'cash' : 'tournament';
    if (at > this.newestMs) this.newestMs = at;
    const horizon = this.newestMs - ENTRY_READ_FLOOR_WINDOW_MS - 3_600_000;
    for (const [userId, v] of deltas) {
      const key = rowKey(userId, variant, mode);
      let row = this.rows.get(key);
      if (row) this.rows.delete(key);
      else row = { at: [], d: [] };
      this.rows.set(key, row); // least recently filed first
      const i = upper(row.at, at);
      row.at.splice(i, 0, at);
      row.d.splice(i * W, 0, ...v);
      let drop = Math.max(0, row.at.length - ENTRY_READ_FLOOR_HANDS);
      while (drop < row.at.length && row.at[drop]! < horizon) drop++;
      if (drop > 0) {
        row.at.splice(0, drop);
        row.d.splice(0, drop * W);
      }
    }
    while (this.rows.size > this.caps.rows) {
      this.rows.delete(this.rows.keys().next().value!);
      this.counts.shed++;
    }
    if (seeded) this.counts.seeded++;
    else this.counts.filed++;
    return true;
  }

  /**
   * The windows of each player asked for (BARS-B W3) as of `decisionTimeMs`: hands whose last action is later than it,
   * or older than 24 h before it, are left out. A detached object per player; a player the floor holds nothing on in
   * the window is absent.
   */
  view(
    userIds: readonly string[],
    variant: string | null | undefined,
    mode: MemoryMode,
    decisionTimeMs: number
  ): Map<string, EntryFloorRead> {
    const out = new Map<string, EntryFloorRead>();
    const v = String(variant ?? '');
    if (!v || !Number.isFinite(decisionTimeMs)) return out;
    for (const userId of userIds) {
      if (typeof userId !== 'string' || !userId || out.has(userId)) continue;
      const row = this.rows.get(rowKey(userId, v, mode));
      if (!row) continue;
      const hi = upper(row.at, decisionTimeMs);
      const lo = lower(row.at, decisionTimeMs - ENTRY_READ_FLOOR_WINDOW_MS);
      if (hi <= lo) continue;
      const read: EntryFloorRead = {
        hands: 0,
        folds: 0,
        facedAggr: 0,
        vpip: 0,
        ctBets: 0,
        ctProbes: 0,
      };
      const fromFold = Math.max(lo, hi - ENTRY_READ_FOLD_WINDOW_HANDS);
      const fromProbe = Math.max(lo, hi - ENTRY_READ_PROBE_WINDOW_HANDS);
      for (let i = fromProbe; i < hi; i++) {
        const o = i * W;
        read.ctBets += row.d[o + 4]!;
        read.ctProbes += row.d[o + 5]!;
        if (i >= fromFold) {
          read.hands += row.d[o]!;
          read.vpip += row.d[o + 1]!;
          read.folds += row.d[o + 2]!;
          read.facedAggr += row.d[o + 3]!;
        }
      }
      out.set(userId, read);
    }
    return out;
  }
  /**
   * preflopRaiseReadsTheFloorRecordWindowed (BARS-B2 R2): each player's pfr window (the newest FLOOR_PFR_WINDOW_HANDS
   * hands within 24 h) as of `decisionTimeMs`, by the same as-of cut as view(). A detached object per player; a player
   * the floor holds nothing on in the window is absent. Reads only.
   */
  pfrView(
    userIds: readonly string[],
    variant: string | null | undefined,
    mode: MemoryMode,
    decisionTimeMs: number
  ): Map<string, FloorPfrRead> {
    const out = new Map<string, FloorPfrRead>();
    const v = String(variant ?? '');
    if (!v || !Number.isFinite(decisionTimeMs)) return out;
    const PFR = ENTRY_READ_FLOOR_FIELDS.indexOf('pfr');
    for (const userId of userIds) {
      if (typeof userId !== 'string' || !userId || out.has(userId)) continue;
      const row = this.rows.get(rowKey(userId, v, mode));
      if (!row) continue;
      const hi = upper(row.at, decisionTimeMs);
      const lo = lower(row.at, decisionTimeMs - ENTRY_READ_FLOOR_WINDOW_MS);
      if (hi <= lo) continue;
      const read: FloorPfrRead = { hands: 0, pfr: 0 };
      for (let i = Math.max(lo, hi - FLOOR_PFR_WINDOW_HANDS); i < hi; i++) {
        read.hands += row.d[i * W]!;
        read.pfr += row.d[i * W + PFR]!;
      }
      out.set(userId, read);
    }
    return out;
  }
}

/** This process's entry-read floor. */
export const liveEntryReadFloor = new HorseEntryReadFloor();

/**
 * The floor learns, and its seed read runs, ONLY WHILE ONE OF ITS OPTIONS IS SWITCHED ON (observerEntryReadsTheFloorRecordWindowed
 * or preflopRaiseReadsTheFloorRecordWindowed; the no-ungated-load rule of Half A, lead-23 2026-12-18): the runtime sets it from
 * the live switches at every job, the boot peeks the switch through its own
 * holder. Disarming clears the floor; an arming after READY seeds then (decisions read today's values until seeded).
 */
export interface SeededFloor<Hand> {
  seeding: boolean;
  clear(): void;
  learn(hand: Hand, seeded?: boolean): boolean;
}
export class EntryReadFloorArming<
  Hand extends EntryReadFloorHand = EntryReadFloorHand,
  Floor extends SeededFloor<Hand> = HorseEntryReadFloor,
> {
  private on = false;
  private bootDone = false;
  private seedState: 'none' | 'running' | 'done' = 'none';
  private probe: (() => boolean) | null = null;
  private generation = 0;

  constructor(
    readonly floor: Floor,
    private readonly seed: (learn: (hand: Hand) => boolean) => Promise<unknown> = async () =>
      undefined,
    private readonly onArmedAfterReady: () => void = () => {}
  ) {}

  get armed(): boolean {
    return this.on;
  }
  useSwitchProbe(probe: () => boolean): this {
    this.probe = probe;
    return this;
  }
  peek(): boolean {
    let on = false;
    try {
      on = this.probe?.() === true;
    } catch {
      on = false;
    }
    if (on !== this.on) this.set(on);
    return this.on;
  }
  set(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    if (!on) {
      this.generation++;
      this.floor.clear();
      this.floor.seeding = false;
      this.seedState = 'none';
      return;
    }
    if (this.bootDone) this.startSeed(true);
  }
  async seedAtBoot(): Promise<void> {
    if (!this.on || this.seedState !== 'none') return;
    this.seedState = 'running';
    const gen = this.generation;
    try {
      await this.seed((hand) => gen === this.generation && this.floor.learn(hand, true));
    } finally {
      if (gen === this.generation && this.seedState === 'running') this.seedState = 'done';
    }
  }
  bootFinished(): void {
    this.bootDone = true;
    if (this.on && this.seedState === 'none') this.startSeed(true);
  }
  private startSeed(afterReady: boolean): void {
    if (this.seedState !== 'none') return;
    this.seedState = 'running';
    this.floor.seeding = true;
    if (afterReady) this.onArmedAfterReady();
    const gen = this.generation;
    const done = (): void => {
      if (gen !== this.generation || this.seedState !== 'running') return;
      this.seedState = 'done';
      this.floor.seeding = false;
    };
    let started: Promise<unknown>;
    try {
      started = this.seed((hand) => gen === this.generation && this.floor.learn(hand, true));
    } catch {
      done();
      return;
    }
    void started.then(done).catch(done);
  }
}
