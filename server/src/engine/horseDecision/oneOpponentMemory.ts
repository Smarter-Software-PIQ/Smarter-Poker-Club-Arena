/**
 * ONE MEMORY OF AN OPPONENT PER HORSE (horseHoldsOneMemoryOfAnOpponent, default OFF; PLO lead-24 worker membug25,
 * 2026-12-22; owner order of the same day: "THIS CAN NEVER HAPPEN").
 *
 * WHY. A Horse's memory of its opponents was its observer view (observerReads.ts), one per EXACT number of players
 * dealt, format, game and ante rules, emptied when a completion was learned after a decision's snapshot, dropped after
 * 20 idle minutes and rebuilt from 64 hands at a boot. Dec 20-22 a Horse read an opponent on fewer hands than it had
 * held on him earlier in the same boot on 45% of 1,291,809 decisions
 * (docs/horse-root-causes.d/a-horses-opponent-count-falls-inside-a-boot.md).
 *
 * WHAT. Each worker files every completed hand of the floor ONCE (its own tables' hands, the hands every other worker
 * mirrors to it, and the boot seed of the newest floor hands of the last 24 h) as that hand's counter deltas per
 * player, computed by the engine's own observer learning in a fresh sandbox. A Horse's memory of an opponent is the
 * sum over the hands HE was dealt into with him in one card family (Hold'em, Omaha, short deck), whatever the table
 * size, format or variant. It is a function of the hands only: the same on every worker, never emptied, never
 * shrinking inside a boot, and still there after one. The hands are public: each was played in front of the Horse.
 *
 * WHY EVERY HAND COUNTS IN FULL, UNMOVED. Rates do differ by table size (measured within players on 548,242 floor
 * hands Dec 4-12: Hold'em tournament VPIP 11.1 +/- 0.3 points lower at a full table than short-handed). Three reads were
 * then compared on the next eight days, on opponents who are people, each as a Horse would have held it: every hand
 * counted as it is, every hand moved by the measured difference, and moved plus weighted by its error. The plain sum
 * predicted people's next actions best in cash games (moving the rates was 2.5 to 3.3 standard errors worse on VPIP and
 * folds: the differences are the Horses', people do not change with the table size as Horses do) and tied in
 * tournaments; against today's view its error was 5.6% lower on Hold'em cash folds, 4.1% on VPIP, 5.3% on aggression.
 * The tables are in the root-cause record.
 *
 * Learned and seeded ONLY while the option is switched on (EntryReadFloorArming); off it holds nothing. Nothing here
 * awaits or reads the database on the decision path.
 */
import {
  freshStats,
  HorseMind,
  type HorseMindSandbox,
  type OpponentStats,
  type ReadScope,
} from '../HorseMind.js';
import { withBrainTelemetrySuspended } from '../BrainTelemetry.js';
import { bettingStructureFor } from '../BettingStructure.js';
import type { MemoryMode } from '../HorseOpponentMemory.js';
import { completedHandActionsForMind } from './completedHandActions.js';

/** One completed hand as the memory files it (the completed-hand observation; a boot row gives the same). */
export interface OneMemoryHand {
  handKey: string;
  actions: Parameters<typeof HorseMind.observeHandComplete>[1];
  bigBlind: number;
  scope?: ReadScope | null;
  riverCallContext?:
    | { variant: string; boardCount?: number }
    | Parameters<typeof HorseMind.observeHandComplete>[6];
  mode?: MemoryMode;
  showdown?: Parameters<typeof HorseMind.observeHandComplete>[3];
}

/** The counters a hand's delta carries (HorseMind's SCOPED_FIELDS: every lifetime counter a scope carries). */
export const ONE_MEMORY_FIELDS = [
  'hands',
  'vpip',
  'pfr',
  'threeBet',
  'aggr',
  'passive',
  'folds',
  'facedAggr',
  'cbetOpps',
  'cbetFolds',
  'f3bOpps',
  'f3bFolds',
  'bigBetSD',
  'bigBetSDStrong',
  'riverBetOpps',
  'riverBetFolds',
  'riverLastToActOpps',
  'riverLastToActBets',
  'riverTripleCheckRaiseOpps',
  'riverTripleCheckRaiseFolds',
  'checks',
  'postAggr',
  'postPassive',
  'snapBetSD',
  'snapBetSDStrong',
  'tankBetSD',
  'tankBetSDStrong',
  'riverCallSD',
  'riverCallSDWeak',
] as const satisfies ReadonlyArray<keyof OpponentStats>;
export type OneMemoryField = (typeof ONE_MEMORY_FIELDS)[number];
const W = ONE_MEMORY_FIELDS.length;
export type OneMemoryFamily = 'holdem' | 'omaha' | 'sixplus';
const FAMILIES: readonly OneMemoryFamily[] = ['holdem', 'omaha', 'sixplus'];
/** HorseMind's own card families (readScopeOf). */
export function oneMemoryFamilyOf(variant: string | null | undefined): OneMemoryFamily {
  const v = String(variant ?? '').toLowerCase();
  return v.startsWith('plo') || v === 'flo8' ? 'omaha' : v === 'short_deck' ? 'sixplus' : 'holdem';
}
export interface OneMemoryRead {
  /** hands of the opponent the Horse has seen in the card family: the record's `or` */
  readonly held: number;
  /** the counters the decision reads, in ONE_MEMORY_FIELDS order; null when the Horse has never seen him act. Read only. */
  readonly counters: Float64Array | null;
}

interface FiledHand {
  readonly family: OneMemoryFamily;
  readonly ids: readonly string[];
  /** ids.length x W counters */
  readonly d: Uint8Array;
}

/** One completed hand's counters per player: the engine's own observer learning in a fresh sandbox. Pure. */
export function oneMemoryDeltaOf(hand: OneMemoryHand): { ids: string[]; d: Uint8Array } | null {
  const variant = String(hand.riverCallContext?.variant ?? '');
  const scope = (hand.scope ?? null) as ReadScope | null;
  const acts = completedHandActionsForMind(hand.actions, scope ?? undefined);
  if (!variant || !scope || !acts) return null;
  const parts = String(hand.handKey).split(':');
  const handNumber = Number(parts[1]);
  const identity =
    parts.length === 2 && parts[0] && Number.isSafeInteger(handNumber)
      ? { version: 1 as const, tableId: parts[0], handNumber }
      : undefined;
  const sandbox = HorseMind.createSandbox();
  withBrainTelemetrySuspended(() =>
    HorseMind.runInSandbox(sandbox, () => {
      HorseMind.setDecisionScope(scope, variant, hand.mode ?? 'tournament');
      HorseMind.observe(
        acts.actions,
        [],
        identity,
        new Set(acts.actions.map((a) => a.userId)).size,
        hand.bigBlind,
        bettingStructureFor(variant)
      );
      HorseMind.observeHandComplete(
        hand.handKey,
        hand.actions,
        hand.bigBlind,
        hand.showdown ?? null,
        scope,
        false,
        hand.riverCallContext as Parameters<typeof HorseMind.observeHandComplete>[6]
      );
    })
  );
  const ids: string[] = [];
  const values: number[] = [];
  for (const [userId, s] of sandbox.stats) {
    const v = ONE_MEMORY_FIELDS.map((f) =>
      Math.min(255, Math.max(0, Math.round(Number(s[f]) || 0)))
    );
    if (!v.some((x) => x > 0)) continue;
    ids.push(userId);
    values.push(...v);
  }
  return ids.length ? { ids, d: Uint8Array.from(values) } : null;
}

/** Hands filed per worker; past it the oldest are shed (counted). Three hours of floor and the 60,000-hand seed fit. */
export const ONE_MEMORY_MAX_HANDS = 200_000;

export class HorseOneOpponentMemory {
  private readonly hands = new Map<string, FiledHand>();
  private readonly byPlayer = new Map<string, Set<FiledHand>>();
  /** Horse -> family -> opponent -> counters, built at the Horse's first decision and kept up to date */
  private readonly memories = new Map<string, Map<OneMemoryFamily, Map<string, Float64Array>>>();
  private counts = { filed: 0, seeded: 0, duplicate: 0, refused: 0, shed: 0 };
  private generation = 0;
  /** A seed started after READY is still running: decisions read today's view until it is done. */
  seeding = false;

  constructor(private readonly maxHands = ONE_MEMORY_MAX_HANDS) {}

  stats(): Readonly<typeof this.counts> & { hands: number; memories: number } {
    return { ...this.counts, hands: this.hands.size, memories: this.memories.size };
  }
  /** Heap estimate of the filed hands and built memories (the cost law's bound). */
  approxBytes(): number {
    let b = 0;
    for (const h of this.hands.values()) b += 220 + 8 * h.ids.length + h.d.byteLength;
    for (const s of this.byPlayer.values()) b += 120 + 40 * s.size;
    for (const f of this.memories.values())
      for (const o of f.values()) b += 100 + o.size * (180 + 8 * W);
    return b;
  }
  clear(): void {
    this.hands.clear();
    this.byPlayer.clear();
    this.memories.clear();
    this.generation++;
  }
  /** The record's view serial of a Horse's memory (HorseObserverViewNote.v): one per family and seeding generation. */
  viewSerial(variant: string): number {
    return 500_000_000 + this.generation * 4 + FAMILIES.indexOf(oneMemoryFamilyOf(variant));
  }

  private static addTo(memory: Map<string, Float64Array>, self: string, hand: FiledHand): void {
    hand.ids.forEach((id, at) => {
      if (id === self) return;
      let c = memory.get(id);
      if (!c) memory.set(id, (c = new Float64Array(W)));
      for (let i = 0; i < W; i++) c[i] = c[i]! + hand.d[at * W + i]!;
    });
  }

  /** File one completed hand once. Returns whether it was filed. */
  learn(hand: OneMemoryHand, seeded = false): boolean {
    if (!hand || typeof hand.handKey !== 'string' || !hand.handKey) return false;
    if (this.hands.has(hand.handKey)) {
      this.counts.duplicate++;
      return false;
    }
    const delta = oneMemoryDeltaOf(hand);
    if (!delta) {
      this.counts.refused++;
      return false;
    }
    const variant = String(hand.riverCallContext!.variant);
    const filed: FiledHand = {
      family: oneMemoryFamilyOf(variant),
      ids: delta.ids,
      d: delta.d,
    };
    this.hands.set(hand.handKey, filed);
    for (const id of filed.ids) {
      let own = this.byPlayer.get(id);
      if (!own) this.byPlayer.set(id, (own = new Set()));
      own.add(filed);
      const memory = this.memories.get(id)?.get(filed.family);
      if (memory) HorseOneOpponentMemory.addTo(memory, id, filed);
    }
    // Shedding frees the oldest hands' rows; a memory already built keeps what it counted, so no count falls.
    while (this.hands.size > this.maxHands) {
      const [key, old] = this.hands.entries().next().value!;
      this.hands.delete(key);
      for (const id of old.ids) {
        const own = this.byPlayer.get(id);
        own?.delete(old);
        if (own && own.size === 0) this.byPlayer.delete(id);
      }
      this.counts.shed++;
    }
    if (seeded) this.counts.seeded++;
    else this.counts.filed++;
    return true;
  }

  private memoryOf(horseId: string, family: OneMemoryFamily): Map<string, Float64Array> {
    let families = this.memories.get(horseId);
    if (!families) this.memories.set(horseId, (families = new Map()));
    let memory = families.get(family);
    if (!memory) {
      families.set(family, (memory = new Map()));
      for (const hand of this.byPlayer.get(horseId) ?? [])
        if (hand.family === family) HorseOneOpponentMemory.addTo(memory, horseId, hand);
    }
    return memory;
  }

  /** What `horseId` holds of each opponent asked for in the variant's card family. Every asked opponent answers. */
  read(horseId: string, opponents: readonly string[], variant: string): Map<string, OneMemoryRead> {
    const out = new Map<string, OneMemoryRead>();
    const memory = this.memoryOf(horseId, oneMemoryFamilyOf(variant));
    for (const id of opponents) {
      if (id === horseId || out.has(id)) continue;
      const c = memory.get(id);
      out.set(id, { held: c?.[0] ?? 0, counters: c ?? null });
    }
    return out;
  }
}

/** A detached copy of one counter row: flat numbers copied, a nested part (a window, a recency block) cloned. */
function copyRow<V>(row: V): V {
  const out = { ...row } as Record<string, unknown>;
  for (const k in out)
    if (typeof out[k] === 'object' && out[k] !== null) out[k] = structuredClone(out[k]);
  return out as V;
}
/** A detached copy of one opponent's row (its two nested parts by name) carrying the one memory's counters. */
function laidRow(view: OpponentStats | undefined, counters: Float64Array): OpponentStats {
  const out: OpponentStats = view ? { ...view } : freshStats();
  if (out.riverHu) out.riverHu = structuredClone(out.riverHu);
  if (out.sourceWindow) out.sourceWindow = { ...out.sourceWindow };
  for (let i = 0; i < W; i++) out[ONE_MEMORY_FIELDS[i]!] = counters[i]!;
  return out;
}

/**
 * A decision's state with the seated players' rows replaced, in a DETACHED copy, by what the Horse holds of them. The
 * hand in flight is observed into the copy, never into a memory: a hand is learned once, when it completes. Fields the
 * memory does not carry (recency, probe, limp and multiway tallies) and the Horse's own plans stay the view's own.
 * One function for the live worker (observerReads.run) and the grade replay (ReplayOneOpponentMemory).
 */
export function layOneMemory(
  state: HorseMindSandbox,
  seated: readonly string[],
  scope: string,
  reads: ReadonlyMap<string, OneMemoryRead>
): HorseMindSandbox {
  const ids = new Set(seated);
  const isSeated = (key: string): boolean => ids.has(key.slice(key.lastIndexOf('|') + 1));
  const copy = <V>(map: ReadonlyMap<string, V> | undefined): Map<string, V> => {
    const out = new Map<string, V>();
    for (const [k, v] of map ?? []) if (isSeated(k)) out.set(k, copyRow(v));
    return out;
  };
  // every seated player's rows are rebuilt from his memory; one the Horse has never seen act keeps the view's own copy
  const stats = new Map<string, OpponentStats>();
  const scoped = new Map<string, OpponentStats>();
  for (const id of ids) {
    const counters = reads.get(id)?.counters;
    const key = `${scope}|${id}`;
    const own = state.stats.get(id);
    const ownScoped = state.scoped.get(key);
    if (counters) {
      stats.set(id, laidRow(own, counters));
      scoped.set(key, laidRow(ownScoped, counters));
    } else {
      if (own) stats.set(id, copyRow(own));
      if (ownScoped) scoped.set(key, copyRow(ownScoped));
    }
  }
  return {
    ...state,
    stats,
    scoped,
    pairs: copy(state.pairs),
    exploit: copy(state.exploit),
    ...(state.flopStab ? { flopStab: copy(state.flopStab) } : {}),
    seenActions: new Set(),
    handFlags: new Set(),
    dirty: new Set(),
    dirtyPairs: new Set(),
    dirtyScoped: new Set(),
  };
}

/** This process's one-memory store: empty unless the option is switched on. */
export const liveOneOpponentMemory = new HorseOneOpponentMemory();
