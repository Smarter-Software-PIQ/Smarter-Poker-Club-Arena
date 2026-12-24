/**
 * STYLE EVIDENCE ARMS IN THE MEMORY-ON REPLAY (styleEvidenceIsTheSameOnEveryWorker; PLO lead-23 worker styleA23,
 * 2026-12-18).
 *
 * The option changes an INPUT of a decision (which style maps it reads), not a rule, so the replay's arms cannot be
 * told apart by their option sets alone: each arm must be handed the style maps a production worker would have held.
 * This rebuilds them from EVERY hand of the floor (hand_history rows of every hand, public columns only), in time
 * order, as of each decision:
 *
 *  - an OWN-TABLES arm for W workers (today's engine): W sets of style maps; a hand is filed only into the maps of
 *    the worker that owns its table (the lane's hash, horseDecision/shard.ts); at every engine boot every worker's
 *    maps are emptied and rebuilt from the hands with a person of the 72 hours before the boot (the newest 12,000),
 *    as the boot rebuild does. A decision reads the maps of the worker that owns ITS table.
 *  - a FLOOR arm (the option on): one HorseStyleEvidenceFloor (the engine's own class): every hand filed once; at
 *    every boot it is emptied and seeded from the same hands with a person plus the newest 12,000 hands whoever was
 *    dealt. A decision reads floor.view() of its seated players as of its own time.
 *
 * Every hand's evidence is one run of the owner's own learner (HorseStyleEvidenceFloor.learnInto) into empty maps;
 * that one delta is filed into the floor and added to the owning worker's maps of every own-tables arm.
 *
 * As of: a hand is learned only when it was settled (created_at) strictly before the decision's time, never the hand
 * being decided; learnThrough only moves forward. Engine boots are the instants given (engine_lifecycle_logs), or,
 * without them, read off the hands themselves: a new engine build that holds more than 40 of the next 50 hands (the
 * rule of the lane's worker simulation, onerecord23/map/sim.py; it cannot see a restart of the same build).
 *
 * What it is not: mirror lag is not modelled (the floor arm holds a hand from its settlement), the own-tables boot
 * rebuild is the per-hand learner's sum (the production import builds the same rows from the same hands), a
 * Lightning hand's owner is taken from the table id hand_history stores (the pool's), and the first boot's history
 * reaches only as far back as the rows given.
 */
import { HorseMind, type HorseMindStyleMaps } from '../engine/HorseMind.js';
import { horseDecisionShard } from '../engine/horseDecision/shard.js';
import {
  HorseStyleEvidenceFloor,
  lastActionMsOf,
  type StyleEvidenceHand,
} from '../engine/horseDecision/styleEvidenceFloor.js';
import {
  addStreetAggression,
  type SizeBucketTallies,
  type StreetAggression,
} from '../engine/HorseOpponentStyle.js';
import type { MemoryMode } from '../engine/HorseOpponentMemory.js';
import {
  EXPLOIT_HYDRATION_MAX_HANDS,
  EXPLOIT_HYDRATION_WINDOW_HOURS,
  STYLE_EVIDENCE_SEED_MAX_HANDS,
  styleEvidenceHandOfRow,
} from '../services/HorseExploitHydrator.js';
import { EVERY_HAND_REFERENCE_MAX_HANDS } from '../services/HorseEveryHandBoot.js';
import { historyTimeMs } from './ReplayOpponentMemory.js';

/** One hand of the floor as the grade's pull writes it (hand_history, public columns only; no hole cards). */
export interface FloorHandRow {
  id: string;
  created_at: string;
  /** game_variant, table_id, hand_number, tournament_id is not null, public_memory_domain, big_blind, showdown */
  gv: string;
  tid: string | null;
  hn: number | string | null;
  tourney: boolean;
  pmd?: unknown;
  bb?: unknown;
  sd?: unknown;
  /** has_human, horse_exploit_dealt_count, jsonb_array_length(players), left(engine_build, 10) */
  hh: boolean;
  dc?: unknown;
  np: number;
  eb: string | null;
  /** the action log (userId, action, amount, stage, origin, timestamp, isFullRaise) */
  act: unknown[];
}

interface FloorHand {
  id: string;
  t: number;
  tid: string;
  hasHuman: boolean;
  build: string | null;
  hand: StyleEvidenceHand;
}

export interface StyleEvidenceArmNames {
  /** own-tables arms: arm name -> worker count */
  own: Readonly<Record<string, number>>;
  /** floor arms (the option on) */
  floor: readonly string[];
  /** opponentMemoryCountsEveryHand's part B: arm name -> worker count; an own-tables arm whose Horse reference also
   *  counts the hands with no person, live and from the newest ones at each boot (what the option's read adds up) */
  everyHandReference?: Readonly<Record<string, number>>;
}
export const STYLE_EVIDENCE_ARMS_DEFAULT: StyleEvidenceArmNames = {
  own: { off: 4, off8: 8 },
  floor: ['on'],
};

export interface StyleEvidenceBootReport {
  atMs: number;
  build: string | null;
  humanHandsSeeded: number;
  floorHandsSeeded: number;
  /** per game (variant|format): postflop actions the floor held just before the boot, right after the seed, and in
   *  one record that never restarted (since the first row given) */
  games: Record<string, { before: number; seeded: number; continuous: number }>;
}

const WINDOW_MS = EXPLOIT_HYDRATION_WINDOW_HOURS * 3600 * 1000;
const cap = (): number => HorseMind.STYLE_LIGHTNING_MAX_ROWS;

function addAggression(
  map: Map<string, StreetAggression>,
  from: Map<string, StreetAggression>,
  capped: boolean
): void {
  for (const [key, inc] of from) {
    const next = addStreetAggression(map.get(key), inc);
    map.delete(key);
    map.set(key, next);
    while (capped && map.size > cap()) map.delete(map.keys().next().value!);
  }
}
function addSizes(map: Map<string, SizeBucketTallies>, from: Map<string, SizeBucketTallies>): void {
  for (const [key, inc] of from) {
    const row: SizeBucketTallies = { ...(map.get(key) ?? {}) };
    for (const [bucket, cell] of Object.entries(inc) as Array<
      [keyof SizeBucketTallies, { bets: number; shown: number; strong: number }]
    >) {
      const base = row[bucket] ?? { bets: 0, shown: 0, strong: 0 };
      row[bucket] = {
        bets: base.bets + cell.bets,
        shown: base.shown + cell.shown,
        strong: base.strong + cell.strong,
      };
    }
    map.delete(key);
    map.set(key, row);
    while (map.size > cap()) map.delete(map.keys().next().value!);
  }
}
/** Add one hand's evidence to a worker's own style maps, as the live learner files it (same rows, same caps). */
export function addStyleEvidence(maps: HorseMindStyleMaps, delta: HorseMindStyleMaps): void {
  addAggression(maps.styleAggression, delta.styleAggression, true);
  addAggression(maps.styleHorseReference, delta.styleHorseReference, false);
  addAggression(maps.styleAggressionLightning, delta.styleAggressionLightning, true);
  addAggression(maps.styleHorseReferenceLightning, delta.styleHorseReferenceLightning, true);
  addSizes(maps.styleSizeShown, delta.styleSizeShown);
  addSizes(maps.styleSizeShownLightning, delta.styleSizeShownLightning);
}

/** What one hand with no person adds to the reference when it counts as a hand with one does; nothing else of it. */
function otherHandReference(h: FloorHand): HorseMindStyleMaps {
  const as = HorseMind.createStyleMaps();
  HorseStyleEvidenceFloor.learnInto(as, { ...h.hand, hasHuman: true });
  const out = HorseMind.createStyleMaps();
  out.styleHorseReference = as.styleHorseReference;
  out.styleHorseReferenceLightning = as.styleHorseReferenceLightning;
  return out;
}

function floorHandOf(row: FloorHandRow): FloorHand | null {
  const t = historyTimeMs(row.created_at);
  if (!row || typeof row.id !== 'string' || !Number.isFinite(t) || typeof row.tid !== 'string')
    return null;
  const hand = styleEvidenceHandOfRow(
    {
      id: row.id,
      created_at: new Date(t).toISOString(),
      table_id: row.tid,
      hand_number: row.hn,
      tournament_id: row.tourney === true ? 'tournament' : null,
      game_variant: row.gv,
      players: Array.from({ length: Number(row.np) || 0 }, () => ({})),
      actions: row.act,
      big_blind: row.bb,
      showdown: row.sd,
      horse_exploit_dealt_count: row.dc,
      public_memory_domain: row.pmd,
    },
    row.hh === true
  );
  if (!hand) return null;
  return {
    id: row.id,
    t,
    tid: row.tid,
    hasHuman: row.hh === true,
    build: typeof row.eb === 'string' && row.eb ? row.eb : null,
    hand,
  };
}

const actionsByGame = (floor: HorseStyleEvidenceFloor): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const [key, row] of Object.entries(floor.exportRows().styleAggression)) {
    const [variant, mode] = key.split('|');
    const a = row as StreetAggression;
    let n = 0;
    for (const st of ['flop', 'turn', 'river'] as const) n += a[st].aggr + a[st].passive;
    out[`${variant}|${mode}`] = (out[`${variant}|${mode}`] ?? 0) + n;
  }
  return out;
};

export class ReplayStyleEvidenceArms {
  private readonly hands: FloorHand[];
  private next = 0;
  private throughMs = -Infinity;
  private clock = 0;
  private build: string | null = null;
  private readonly own = new Map<
    string,
    { workers: number; maps: HorseMindStyleMaps[]; everyHandReference: boolean }
  >();
  private readonly floor = new HorseStyleEvidenceFloor(() => this.clock);
  /** one record that never restarts: only for the boot report (never read by a decision) */
  private readonly continuous = new HorseStyleEvidenceFloor(() => this.clock, {
    rows: 1_000_000,
    journal: 1,
    handKeys: 4_000_000,
  });
  readonly boots: StyleEvidenceBootReport[] = [];
  learned = 0;
  skipped: number;

  private readonly bootsMs: number[] | null;
  private nextBoot = 0;

  constructor(
    rows: readonly FloorHandRow[],
    readonly arms: StyleEvidenceArmNames = STYLE_EVIDENCE_ARMS_DEFAULT,
    /** the engine's boot instants (epoch ms; engine_lifecycle_logs event 'boot'); absent: read off the builds */
    bootsMs: readonly number[] | null = null
  ) {
    this.bootsMs = bootsMs ? [...bootsMs].sort((a, b) => a - b) : null;
    const hands: FloorHand[] = [];
    for (const row of rows) {
      const h = floorHandOf(row);
      if (h) hands.push(h);
    }
    this.skipped = rows.length - hands.length;
    this.hands = hands.sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const everyHand = arms.everyHandReference ?? {};
    for (const [arm, workers] of [...Object.entries(arms.own), ...Object.entries(everyHand)]) {
      if (!Number.isSafeInteger(workers) || workers < 1)
        throw new Error(`ReplayStyleEvidenceArms: arm ${arm} needs a worker count`);
      this.own.set(arm, {
        workers,
        maps: Array.from({ length: workers }, () => HorseMind.createStyleMaps()),
        everyHandReference: Object.hasOwn(everyHand, arm),
      });
    }
  }

  get size(): number {
    return this.hands.length;
  }
  get asOfMs(): number {
    return this.throughMs;
  }
  /** the floor arm's counters (rows shed at the cap, duplicates) */
  floorStats(): ReturnType<HorseStyleEvidenceFloor['stats']> {
    return this.floor.stats();
  }

  /**
   * A boot at hand index i. With engine boot instants given: the first hand settled at or after each instant.
   * Without: the build changes and holds more than 40 of the next 50 hands (the first build seen is no boot: the
   * rows before it are not known).
   */
  private bootsAt(i: number): boolean {
    const h = this.hands[i]!;
    if (this.bootsMs) {
      let due = false;
      while (this.nextBoot < this.bootsMs.length && this.bootsMs[this.nextBoot]! <= h.t) {
        this.nextBoot++;
        due = true;
      }
      return due;
    }
    const b = h.build;
    if (!b || b === this.build) return false;
    if (this.build === null) {
      this.build = b;
      return false;
    }
    let same = 0;
    for (let k = i; k < Math.min(this.hands.length, i + 50); k++)
      if (this.hands[k]!.build === b) same++;
    return same > 40;
  }

  private boot(i: number): void {
    const at = this.hands[i]!.t;
    const before = actionsByGame(this.floor);
    this.floor.clear();
    for (const arm of this.own.values())
      arm.maps = Array.from({ length: arm.workers }, () => HorseMind.createStyleMaps());
    const earlier = this.hands.slice(0, i);
    const human = earlier
      .filter((h) => h.hasHuman && h.t > at - WINDOW_MS)
      .slice(-EXPLOIT_HYDRATION_MAX_HANDS);
    const rebuilt = HorseMind.createStyleMaps();
    for (const h of human) {
      const delta = HorseMind.createStyleMaps();
      HorseStyleEvidenceFloor.learnInto(delta, h.hand);
      addStyleEvidence(rebuilt, delta);
      this.floor.file(h.hand.handKey, lastActionMsOf(h.hand.actions) ?? h.t, delta, false);
    }
    // every worker's boot read returns the same rows
    for (const arm of this.own.values())
      arm.maps = Array.from({ length: arm.workers }, () => structuredClone(rebuilt));
    if ([...this.own.values()].some((arm) => arm.everyHandReference)) {
      const others = HorseMind.createStyleMaps();
      for (const h of earlier
        .filter((x) => !x.hasHuman && x.t > at - WINDOW_MS)
        .slice(-EVERY_HAND_REFERENCE_MAX_HANDS))
        addStyleEvidence(others, otherHandReference(h));
      for (const arm of this.own.values())
        if (arm.everyHandReference) for (const maps of arm.maps) addStyleEvidence(maps, others);
    }
    const newest = earlier.slice(-STYLE_EVIDENCE_SEED_MAX_HANDS);
    let floorHandsSeeded = 0;
    for (const h of newest)
      if (this.floor.learn({ ...h.hand, fallbackAtMs: h.t }, false)) floorHandsSeeded++;
    const seeded = actionsByGame(this.floor);
    const continuous = actionsByGame(this.continuous);
    const games: StyleEvidenceBootReport['games'] = {};
    for (const game of new Set([
      ...Object.keys(before),
      ...Object.keys(seeded),
      ...Object.keys(continuous),
    ]))
      games[game] = {
        before: before[game] ?? 0,
        seeded: seeded[game] ?? 0,
        continuous: continuous[game] ?? 0,
      };
    this.boots.push({
      atMs: at,
      build: this.hands[i]!.build,
      humanHandsSeeded: human.length,
      floorHandsSeeded,
      games,
    });
    this.build = this.hands[i]!.build;
  }

  /**
   * Learn every floor hand settled strictly before tMs, except `excludeHandId` (the hand being decided). Forward
   * only: an earlier time than one already reached throws.
   */
  learnThrough(tMs: number, excludeHandId: string | null = null): number {
    if (!Number.isFinite(tMs))
      throw new Error('ReplayStyleEvidenceArms.learnThrough: time is not finite');
    if (tMs < this.throughMs)
      throw new Error(
        'ReplayStyleEvidenceArms.learnThrough: time went backwards (feed decisions in time order)'
      );
    this.throughMs = tMs;
    let n = 0;
    while (this.next < this.hands.length && this.hands[this.next]!.t < tMs) {
      const i = this.next++;
      const h = this.hands[i]!;
      if (this.bootsAt(i)) this.boot(i);
      if (h.id === excludeHandId) continue;
      this.clock = h.t;
      const delta = HorseMind.createStyleMaps();
      HorseStyleEvidenceFloor.learnInto(delta, h.hand);
      const at = lastActionMsOf(h.hand.actions) ?? h.t;
      this.floor.file(h.hand.handKey, at, delta, true);
      this.continuous.file(h.hand.handKey, at, delta, true);
      for (const arm of this.own.values()) {
        const maps = arm.maps[horseDecisionShard(h.tid, arm.workers)]!;
        addStyleEvidence(maps, delta);
        if (arm.everyHandReference && !h.hasHuman) addStyleEvidence(maps, otherHandReference(h));
      }
      n++;
    }
    this.learned += n;
    return n;
  }

  /**
   * The style maps an arm's decision reads, or null for an arm this does not cover (it then reads the replay
   * memory's own maps). A floor arm also says whether a row it was handed differs from each own-tables arm's rows
   * (what the option's style_evidence_floor_differs receipt says against the live worker's own maps).
   */
  mapsFor(
    arm: string,
    decision: {
      tableId: string | null | undefined;
      userIds: readonly string[];
      variant: string;
      mode: MemoryMode;
      atMs: number;
    }
  ): {
    maps: HorseMindStyleMaps;
    differs?: Record<string, boolean>;
    asOfComplete?: boolean;
  } | null {
    const own = this.own.get(arm);
    const isFloor = this.arms.floor.includes(arm);
    if (!own && !isFloor) return null;
    if (typeof decision.tableId !== 'string' || !decision.tableId)
      throw new Error(
        'style evidence arms: the decision has no table id (its owning worker is unknown)'
      );
    if (decision.atMs < this.throughMs)
      throw new Error(
        'style evidence arms: the decision is earlier than the hands already learned'
      );
    const ownMaps = (a: { workers: number; maps: HorseMindStyleMaps[] }): HorseMindStyleMaps =>
      a.maps[horseDecisionShard(decision.tableId!, a.workers)]!;
    if (own) return { maps: ownMaps(own) };
    let view: ReturnType<HorseStyleEvidenceFloor['view']> | null = null;
    const differs: Record<string, boolean> = {};
    for (const [name, a] of this.own) {
      view = this.floor.view(
        decision.userIds,
        decision.variant,
        decision.mode,
        decision.atMs,
        ownMaps(a)
      );
      differs[name] = view.differs;
    }
    view ??= this.floor.view(decision.userIds, decision.variant, decision.mode, decision.atMs);
    return { maps: view.maps, differs, asOfComplete: view.asOfComplete };
  }
}
