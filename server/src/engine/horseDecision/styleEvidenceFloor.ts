/**
 * THE STYLE EVIDENCE FLOOR (styleEvidenceIsTheSameOnEveryWorker, default OFF; PLO lead-23 worker styleA23 from
 * onerecord23's audit, 2026-12-18).
 *
 * WHY. The style learner (HorseMind.observeHandComplete: postflop aggression, river size buckets, the Horse
 * reference, and their Lightning copies) records only outside a sandbox, so a decision worker filed style evidence
 * only for the hands of the tables it OWNS. The completed-hand mirror (mindMirror.ts) carried stats, scoped stats,
 * pairs and exploit rows to every other worker and never the style evidence, and the boot rebuild read only hands
 * with a person, so every release reset every Horse opponent's style record. What a Horse read of an opponent's
 * postflop style therefore depended on which worker hosted the table and how long ago it booted. Root causes:
 * docs/horse-root-causes.d/the-mirror-never-carried-style-evidence.md and
 * docs/horse-root-causes.d/the-boot-rebuild-forgets-horses.md.
 *
 * WHAT. One FLOOR record of style evidence per worker, a function of the hands the floor completed and never of the
 * worker:
 *  - every completed hand is filed exactly once, keyed by its hand key: a hand of a table this worker owns by a second
 *    run of the same learner, every other hand inside the mirror's sandbox, the boot reads' hands by the same learner;
 *  - each hand's evidence is kept as its own DELTA in a bounded journal ordered by the hand's last action instant, so
 *    a decision reads the floor AS OF its own time: the evidence of hands whose last action is later than the
 *    decision's time is taken back out of the rows the decision is handed;
 *  - a decision is handed a small detached copy of the rows of the players seated at its table (never the floor maps
 *    themselves), so nothing a decision does can write the floor.
 * The floor learns, and its boot read runs, only while the option is switched on (styleEvidenceFloorArming.ts).
 * The worker's own style maps are never touched: with the option off every read is what it was. Same learner, same
 * classifier and thresholds; nothing here awaits, reads a database, sets a timer or keys on person vs Horse.
 */
import { HorseMind, type HorseMindStyleMaps, type ReadScope } from '../HorseMind.js';
import { withBrainTelemetrySuspended } from '../BrainTelemetry.js';
import type { MemoryMode, MemorySize } from '../HorseOpponentMemory.js';
import {
  SIZE_BUCKETS,
  type SizeBucketTallies,
  type StreetAggression,
} from '../HorseOpponentStyle.js';

/** Rows kept per floor map. Three days of the floor hold about 3,300 keys (Dec 15-17, 149,359 hands); a row shed at
 *  this cap is counted (style_evidence_floor_rows_shed) because past it two workers may shed different rows. */
export const STYLE_EVIDENCE_FLOOR_MAX_ROWS = 8_192;
/** Hands whose deltas are kept for the as-of take-back (about an hour of the floor at the Dec 17 peak). */
export const STYLE_EVIDENCE_FLOOR_JOURNAL_HANDS = 2_048;
/** Hand keys remembered so a hand is filed once: both boot reads (12,000 each) and the live tail. */
export const STYLE_EVIDENCE_FLOOR_HAND_KEYS = 32_768;
/** The hands whose mirror lag a decision reports the largest of. */
export const STYLE_EVIDENCE_FLOOR_LAG_WINDOW = 64;

export const STYLE_EVIDENCE_FLOOR_LAG_RECEIPTS = [
  'style_evidence_floor_lag_under_1s',
  'style_evidence_floor_lag_1_to_5s',
  'style_evidence_floor_lag_5_to_15s',
  'style_evidence_floor_lag_over_15s',
] as const;
export type StyleEvidenceFloorLagReceipt = (typeof STYLE_EVIDENCE_FLOOR_LAG_RECEIPTS)[number];

export function styleEvidenceFloorLagReceipt(lagMs: number): StyleEvidenceFloorLagReceipt {
  return lagMs < 1_000
    ? 'style_evidence_floor_lag_under_1s'
    : lagMs < 5_000
      ? 'style_evidence_floor_lag_1_to_5s'
      : lagMs <= 15_000
        ? 'style_evidence_floor_lag_5_to_15s'
        : 'style_evidence_floor_lag_over_15s';
}

/** The six style maps, in the order every row and delta names them. */
const MAPS = [
  'styleAggression',
  'styleSizeShown',
  'styleHorseReference',
  'styleAggressionLightning',
  'styleSizeShownLightning',
  'styleHorseReferenceLightning',
] as const;
/** Maps keyed by player (the others are keyed by the context's reference key). */
const PLAYER_MAPS = [0, 1, 3, 4] as const;
const REFERENCE_MAPS = [2, 5] as const;
const IS_SIZE = [false, true, false, false, true, false] as const;
const STREETS = ['flop', 'turn', 'river'] as const;
const FIELDS = ['aggr', 'passive', 'raiseOpps', 'raises'] as const;
const CELL = ['bets', 'shown', 'strong'] as const;
const SIZES: readonly MemorySize[] = ['hu', 'short', 'full'];
/** Twelve counters per row (3 streets x 4, or 4 size buckets x 3) and, on a floor row, the hands that fed it. */
const WIDTH = 12;
const HANDS = 12;

function encodeAggression(row: StreetAggression): number[] {
  const out: number[] = [];
  for (const st of STREETS) for (const f of FIELDS) out.push(Number(row?.[st]?.[f]) || 0);
  return out;
}
function encodeSize(row: SizeBucketTallies): number[] {
  const out: number[] = [];
  for (const b of SIZE_BUCKETS) for (const c of CELL) out.push(Number(row?.[b]?.[c]) || 0);
  return out;
}
function decodeAggression(a: readonly number[]): StreetAggression {
  const out = {} as Record<string, Record<string, number>>;
  let i = 0;
  for (const st of STREETS) {
    const cell: Record<string, number> = {};
    for (const f of FIELDS) cell[f] = a[i++]!;
    out[st] = cell;
  }
  return out as unknown as StreetAggression;
}
function decodeSize(a: readonly number[]): SizeBucketTallies {
  const out: SizeBucketTallies = {};
  let i = 0;
  for (const b of SIZE_BUCKETS) {
    const bets = a[i++]!;
    const shown = a[i++]!;
    const strong = a[i++]!;
    // the learner creates a bucket's cell with its first bet, so a bucket with no bet has no cell
    if (bets > 0 || shown > 0 || strong > 0) out[b] = { bets, shown, strong };
  }
  return out;
}

/** One completed hand as the style learner receives it (the arguments of HorseMind.observeHandComplete). */
export interface StyleEvidenceHand {
  handKey: string;
  actions: Parameters<typeof HorseMind.observeHandComplete>[1];
  bigBlind: number;
  showdown?: Array<{ user_id: string; mucked: boolean; hand_name?: string }> | null;
  scope?: ReadScope | null;
  durable?: boolean;
  riverCallContext?: Parameters<typeof HorseMind.observeHandComplete>[6];
  retainedRiverCalls?: Parameters<typeof HorseMind.observeHandComplete>[7];
  mode?: MemoryMode;
  hasHuman?: boolean;
  speed?: 'table' | 'lightning';
  /** When the hand's actions carry no timestamp: the instant to file it under (a boot row's created_at). */
  fallbackAtMs?: number | null;
}

/**
 * One hand's evidence, packed (a nine-handed hand files up to 38 rows and the journal keeps thousands of hands):
 * `keys` holds each distinct key once (a player's key is the same in the four player maps), `item` holds one
 * (map, key index) pair per row and `inc` that row's twelve counters.
 */
interface JournalEntry {
  at: number;
  keys: string[];
  item: Uint8Array;
  inc: Uint16Array;
}

/** The instant of a hand's last action (the largest finite action timestamp), or null when it carries none. */
export function lastActionMsOf(actions: StyleEvidenceHand['actions']): number | null {
  let last = 0;
  for (const a of actions ?? []) {
    const t = (a as { timestamp?: unknown })?.timestamp;
    if (typeof t === 'number' && Number.isFinite(t) && t > last) last = t;
  }
  return last > 0 ? last : null;
}

export interface StyleEvidenceFloorView {
  /** Detached maps holding only the rows of the players asked for and their contexts' Horse reference. */
  maps: HorseMindStyleMaps;
  /** A row asked for differs between this view and the worker's own maps in place. */
  differs: boolean;
  /** False when a hand that had to be taken back had already left the journal (the view then holds it). */
  asOfComplete: boolean;
  /** Hands whose evidence was taken back out of this view. */
  takenBack: number;
}

export class HorseStyleEvidenceFloor {
  private readonly rows: Array<Map<string, number[]>> = MAPS.map(() => new Map());
  private journal: JournalEntry[] = [];
  private readonly learned = new Set<string>();
  /** The latest last-action instant among hands that have left the journal: no view older than it is complete. */
  private horizonMs = -Infinity;
  private readonly lags: number[] = [];
  private counts = { filed: 0, duplicate: 0, seeded: 0, shed: 0 };
  /** True while a seed started after READY is running (styleEvidenceFloorArming.ts): the read view does not read
   *  the floor then. */
  seeding = false;

  constructor(
    private readonly now: () => number = Date.now,
    private readonly caps: { rows: number; journal: number; handKeys: number } = {
      rows: STYLE_EVIDENCE_FLOOR_MAX_ROWS,
      journal: STYLE_EVIDENCE_FLOOR_JOURNAL_HANDS,
      handKeys: STYLE_EVIDENCE_FLOOR_HAND_KEYS,
    }
  ) {
    if (!(caps.rows > 0 && caps.journal > 0 && caps.handKeys > 0))
      throw new Error('HorseStyleEvidenceFloor: invalid bounds');
  }

  /** Whether this hand's evidence is already in the floor. */
  has(handKey: string): boolean {
    return this.learned.has(handKey);
  }

  /**
   * Empty style maps for ONE hand's learner run, or undefined when the hand is already filed (or has no key). The
   * learner, run inside a sandbox holding these maps, leaves exactly that hand's evidence in them: its delta.
   */
  begin(handKey: string | null | undefined): HorseMindStyleMaps | undefined {
    return handKey && !this.learned.has(handKey) ? HorseMind.createStyleMaps() : undefined;
  }

  /**
   * File one hand's delta (the maps `begin` handed out, after the learner ran). False when the hand was already
   * filed. `live` hands (owned or mirrored, never a boot row) also record the mirror lag.
   */
  file(
    handKey: string,
    lastActionMs: number | null,
    scratch: HorseMindStyleMaps,
    live: boolean
  ): boolean {
    if (!handKey) return false;
    if (this.learned.has(handKey)) {
      this.counts.duplicate++;
      return false;
    }
    this.learned.add(handKey);
    while (this.learned.size > this.caps.handKeys)
      this.learned.delete(this.learned.values().next().value!);
    const learnedAt = this.now();
    const at = lastActionMs ?? learnedAt;
    if (live) {
      this.counts.filed++;
      if (lastActionMs !== null) {
        this.lags.push(Math.max(0, learnedAt - lastActionMs));
        if (this.lags.length > STYLE_EVIDENCE_FLOOR_LAG_WINDOW) this.lags.shift();
      }
    } else this.counts.seeded++;
    const keys: string[] = [];
    const keyIndex = new Map<string, number>();
    const items: number[] = [];
    const incs: number[] = [];
    for (let m = 0; m < MAPS.length; m++) {
      const from = scratch[MAPS[m]!] as Map<string, StreetAggression | SizeBucketTallies>;
      for (const [key, row] of from) {
        let k = keyIndex.get(key);
        if (k === undefined) {
          k = keys.length;
          keys.push(key);
          keyIndex.set(key, k);
        }
        items.push(m, k);
        const inc = IS_SIZE[m]
          ? encodeSize(row as SizeBucketTallies)
          : encodeAggression(row as StreetAggression);
        for (let i = 0; i < WIDTH; i++) incs.push(inc[i]!);
      }
    }
    if (items.length === 0) return true;
    const entry: JournalEntry = {
      at,
      keys,
      item: Uint8Array.from(items),
      inc: Uint16Array.from(incs),
    };
    for (let n = 0; n * 2 < entry.item.length; n++) {
      const map = this.rows[entry.item[n * 2]!]!;
      const key = keys[entry.item[n * 2 + 1]!]!;
      let row = map.get(key);
      if (row) map.delete(key);
      else row = new Array<number>(WIDTH + 1).fill(0);
      for (let i = 0; i < WIDTH; i++) row[i]! += entry.inc[n * WIDTH + i]!;
      row[HANDS]!++;
      map.set(key, row);
      while (map.size > this.caps.rows) {
        map.delete(map.keys().next().value!);
        this.counts.shed++;
      }
    }
    this.journalInsert(entry);
    return true;
  }

  private journalInsert(entry: JournalEntry): void {
    const j = this.journal;
    if (j.length >= this.caps.journal && entry.at <= j[0]!.at) {
      // older than everything kept: it can never be taken back
      if (entry.at > this.horizonMs) this.horizonMs = entry.at;
      return;
    }
    if (j.length === 0 || j[j.length - 1]!.at <= entry.at) j.push(entry);
    else {
      let lo = 0;
      let hi = j.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (j[mid]!.at <= entry.at) lo = mid + 1;
        else hi = mid;
      }
      j.splice(lo, 0, entry);
    }
    if (j.length > this.caps.journal) {
      const drop = j.length - this.caps.journal;
      const last = j[drop - 1]!.at;
      if (last > this.horizonMs) this.horizonMs = last;
      this.journal = j.slice(drop);
    }
  }

  /**
   * Run the style learner on one completed hand into its own empty maps and file what it left. The learner is the
   * owner's own (HorseMind.observeHandComplete), run inside a throwaway sandbox with every counter paused, so
   * nothing but the hand's style evidence leaves the run. False: already filed. Throws what runInSandbox throws
   * (it is called outside every sandbox: the completed-hand path and the boot).
   */
  learn(hand: StyleEvidenceHand, live: boolean): boolean {
    const scratch = this.begin(hand.handKey);
    if (!scratch) {
      if (hand.handKey) this.counts.duplicate++;
      return false;
    }
    HorseStyleEvidenceFloor.learnInto(scratch, hand);
    return this.file(
      hand.handKey,
      lastActionMsOf(hand.actions) ?? hand.fallbackAtMs ?? null,
      scratch,
      live
    );
  }

  /**
   * Run the owner's style learner (HorseMind.observeHandComplete) on one completed hand INTO the given style maps,
   * inside a throwaway sandbox with every counter paused. With empty maps what it leaves is that hand's evidence
   * alone. Also the replay's way to file one hand into an arm's maps (benchmark/ReplayStyleEvidenceArms.ts).
   */
  static learnInto(maps: HorseMindStyleMaps, hand: StyleEvidenceHand): void {
    HorseMind.runInSandbox({ ...HorseMind.createSandbox(), styleMaps: maps }, () =>
      withBrainTelemetrySuspended(() =>
        HorseMind.observeHandComplete(
          hand.handKey,
          hand.actions,
          hand.bigBlind,
          hand.showdown,
          hand.scope,
          hand.durable === true,
          hand.riverCallContext,
          hand.retainedRiverCalls,
          hand.mode,
          hand.hasHuman === true,
          hand.speed
        )
      )
    );
  }

  /** The largest mirror lag among the last hands this worker learned live; 0 before the first. */
  lagMs(): number {
    let max = 0;
    for (const lag of this.lags) if (lag > max) max = lag;
    return max;
  }

  /**
   * The rows a decision's style read can take for the players seated at its table, AS OF `asOfMs`: for each player
   * the aggression and river size rows of the decision's variant and format at every table size (pooled and
   * Lightning), and the Horse reference of those contexts. The evidence of journal hands whose last action is later
   * than `asOfMs` is taken back out. `own` (the worker's own maps in place) is only compared, for the receipt.
   */
  view(
    userIds: readonly string[],
    variant: string | null | undefined,
    mode: MemoryMode,
    asOfMs: number,
    own: Readonly<HorseMindStyleMaps> | null = null
  ): StyleEvidenceFloorView {
    const picked: Array<Map<string, number[] | null>> = MAPS.map(() => new Map());
    for (const size of SIZES) {
      let reference: string | null = null;
      for (const id of userIds) {
        if (typeof id !== 'string' || !id) continue;
        const keys = HorseMind.styleEvidenceKeysOf(id, variant, mode, size);
        if (!keys) continue;
        reference = keys.reference;
        for (const m of PLAYER_MAPS) {
          const row = this.rows[m]!.get(keys.player);
          picked[m]!.set(keys.player, row ? row.slice() : null);
        }
      }
      if (reference)
        for (const m of REFERENCE_MAPS) {
          const row = this.rows[m]!.get(reference);
          picked[m]!.set(reference, row ? row.slice() : null);
        }
    }
    let takenBack = 0;
    const j = this.journal;
    for (let i = j.length - 1; i >= 0 && j[i]!.at > asOfMs; i--) {
      takenBack++;
      const e = j[i]!;
      for (let n = 0; n * 2 < e.item.length; n++) {
        const m = e.item[n * 2]!;
        const key = e.keys[e.item[n * 2 + 1]!]!;
        const row = picked[m]!.get(key);
        if (!row) continue;
        for (let k = 0; k < WIDTH; k++) row[k] = Math.max(0, row[k]! - e.inc[n * WIDTH + k]!);
        if (--row[HANDS]! <= 0) picked[m]!.set(key, null);
      }
    }
    const maps = HorseMind.createStyleMaps();
    let differs = false;
    for (let m = 0; m < MAPS.length; m++) {
      const target = maps[MAPS[m]!] as Map<string, StreetAggression | SizeBucketTallies>;
      const ownMap = own
        ? (own[MAPS[m]!] as ReadonlyMap<string, StreetAggression | SizeBucketTallies>)
        : null;
      for (const [key, row] of picked[m]!) {
        if (row) target.set(key, IS_SIZE[m] ? decodeSize(row) : decodeAggression(row));
        if (!ownMap || differs) continue;
        const ownRow = ownMap.get(key);
        if (!ownRow !== !row) differs = true;
        else if (ownRow && row) {
          const o = IS_SIZE[m]
            ? encodeSize(ownRow as SizeBucketTallies)
            : encodeAggression(ownRow as StreetAggression);
          for (let k = 0; k < WIDTH; k++)
            if (o[k] !== row[k]) {
              differs = true;
              break;
            }
        }
      }
    }
    return { maps, differs, asOfComplete: asOfMs >= this.horizonMs, takenBack };
  }

  /** Every floor row as the learner's own row shape, for tests and the grade's report (never a decision). */
  exportRows(): Record<(typeof MAPS)[number], Record<string, unknown>> {
    const out = {} as Record<(typeof MAPS)[number], Record<string, unknown>>;
    for (let m = 0; m < MAPS.length; m++) {
      const rows: Record<string, unknown> = {};
      for (const key of [...this.rows[m]!.keys()].sort()) {
        const row = this.rows[m]!.get(key)!;
        rows[key] = IS_SIZE[m] ? decodeSize(row) : decodeAggression(row);
      }
      out[MAPS[m]!] = rows;
    }
    return out;
  }

  /** Postflop actions (aggressive + passive, all streets) the pooled floor aggression map holds under one key. */
  aggressionActionsOf(key: string): number {
    const row = this.rows[0]!.get(key);
    if (!row) return 0;
    let n = 0;
    for (let s = 0; s < STREETS.length; s++) n += row[s * 4]! + row[s * 4 + 1]!;
    return n;
  }

  /** Rows shed at the row cap since the floor was created or cleared. */
  get shed(): number {
    return this.counts.shed;
  }

  stats(): {
    filed: number;
    duplicate: number;
    seeded: number;
    shed: number;
    rows: number;
    journal: number;
    handKeys: number;
  } {
    let rows = 0;
    for (const map of this.rows) rows += map.size;
    return { ...this.counts, rows, journal: this.journal.length, handKeys: this.learned.size };
  }

  clear(): void {
    for (const map of this.rows) map.clear();
    this.journal = [];
    this.learned.clear();
    this.horizonMs = -Infinity;
    this.lags.length = 0;
    this.counts = { filed: 0, duplicate: 0, seeded: 0, shed: 0 };
  }
}

/** This process's floor: learned only while the option is switched on (styleEvidenceFloorArming.ts), read only by
 *  a decision whose options turn the option on. */
export const liveStyleEvidenceFloor = new HorseStyleEvidenceFloor();

/**
 * PER-HAND RECEIPT MARK (the input-option pattern of ownHistoryAsOfReadReceipt.ts): observerReads marks the decision
 * that read the floor view; HorseLogic's outermost decision takes the mark and names the action it left. Synchronous
 * and worker-local; never affects the action.
 */
export interface StyleEvidenceFloorMark {
  lag: StyleEvidenceFloorLagReceipt;
  differs: boolean;
}
let pending: StyleEvidenceFloorMark | null = null;
export function markStyleEvidenceFloorRead(mark: StyleEvidenceFloorMark): void {
  pending = mark;
}
export function takeStyleEvidenceFloorRead(): StyleEvidenceFloorMark | null {
  const was = pending;
  pending = null;
  return was;
}
