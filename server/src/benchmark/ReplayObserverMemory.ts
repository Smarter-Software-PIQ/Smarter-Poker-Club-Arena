/**
 * THE REPLAY READS WHAT THE DECIDING HORSE HELD (2026-12-21, PLO lead-24 worker inputs24).
 *
 * WHY. A live Horse does not decide from one floor-wide memory. The decision worker runs each decision inside the
 * deciding Horse's OWN observer view (horseDecision/observerReads.ts, HorseObserverReads.run): one HorseMind sandbox per
 * observer context (the Horse, the game, cash or tournament, the hands dealt, the public memory domain), started at the
 * Horse's first decision in that context after an engine boot from its own public history window (the last
 * OWN_PUBLIC_HISTORY_WINDOW_HANDS hands of the Horse in that context: horseDecision/ownPublicHistory.ts MAX_HANDS) and
 * learning every hand the Horse completes in it afterwards; at the top of the decision the hand in flight is observed
 * into it. The durable public profile rows (horse_exact_profiles, PooledPublicProfiles) are laid over its `exploit`
 * map only. The memory-on replay (MemoryOnRealNodeReplay) gave every Horse ONE sandbox of every people hand of the
 * last 18 days instead. Measured Dec 21 01:01Z-15:30Z on 4,287 people cash decisions with the decision record's `or`
 * (hands of each live opponent the deciding memory held): live median 4 hands on a person, 6 on a Horse; the floor
 * replay 47 and 323; exactly equal on every opponent at 32 decisions (0.7%). Record:
 * docs/horse-root-causes.d/the-replay-did-not-hold-what-the-live-worker-held.md.
 *
 * WHAT THIS IS. The observer views rebuilt from the retained history, as of each decision:
 *  - one sandbox per observer context, emptied at every engine boot (production's observer views live in worker
 *    memory and die with the process);
 *  - created at the observer's first hand in the context after the boot (or the decision, if earlier), preloaded with
 *    his last OWN_PUBLIC_HISTORY_WINDOW_HANDS context hands settled before that instant, then learning every context
 *    hand he was dealt into, settled before the decision, never the hand being decided (the floor memory's rule);
 *  - the learner is the floor memory's own (learnHistoryHand), so a hand counts the same way in both.
 * composeObserverDecisionView then lays the floor memory's per-opponent `exploit` rows of the seated players over a
 * copy of the view (the live pooled public profile overlay) and observes the hand in flight up to the decision into
 * the copy (the live fast decision's observeMind), so the arms and seeds of one node read the same and nothing leaks
 * to the next node.
 *
 * LIMITS (stated, and checked per node against the recorded `or` by the guard's input check, never assumed):
 *  - the retained history holds hands with a person dealt in only: an observer's Horse-only hands are missing, so
 *    his preload window can reach further back than live's and a Horse opponent's record lacks those hands;
 *  - a live view evicted (least recently run) or reset over capacity inside a boot is not modelled;
 *  - tournament formats (mtt, sng, spin, hu_sng) are one context here.
 */
import { HorseMind, readScopeOf, type HorseMindSandbox } from '../engine/HorseMind.js';
import { publicMemoryDomainKey } from '../engine/HorsePublicMemoryDomain.js';
import { bettingStructureFor } from '../engine/BettingStructure.js';
import { learnHistoryHand, type HistoryHand } from './ReplayOpponentMemory.js';

/** The live observer's own public history window, in hands (horseDecision/ownPublicHistory.ts MAX_HANDS). */
export const OWN_PUBLIC_HISTORY_WINDOW_HANDS = 64;

/**
 * HOW A VIEW IS KEYED (2026-12-22, PLO lead-24 worker membug25). `exact` is the live worker's key: the exact number
 * of players dealt. `table-size` keys the view by HorseMind's table-size class instead (heads-up, 3-5, 6 and more:
 * readScopeOf), so a six-max table dealt five-handed for a hand does not read another, emptier view. `one` is ONE view
 * per Horse, game and cash-or-tournament, whatever the dealt count and the public memory domain (each hand is still
 * learned at its own table-size scope, so HorseMind's scoped reads keep their classes). No live Horse holds a
 * `table-size` or a `one` view: they exist to MEASURE what the exact key costs
 * (docs/horse-root-causes.d/a-horses-opponent-count-falls-inside-a-boot.md) and is never a default.
 */
export type ReplayObserverViewKey = 'exact' | 'table-size' | 'one';
const tableSizeClass = (dealt: number): string =>
  dealt <= 2 ? 'hu' : dealt <= 5 ? 'short' : 'full';

/** The observer context a hand or a decision belongs to (HorseObserverReadContext's partition, format coarsened). */
export function observerContextKey(
  observerId: string,
  hand: { variant: string; tournament: boolean; dealt: number; publicMemoryDomain?: unknown },
  viewKey: ReplayObserverViewKey = 'exact'
): string {
  return JSON.stringify([
    observerId.toLowerCase(),
    hand.variant,
    hand.tournament ? 'tournament' : 'cash',
    viewKey === 'exact' ? hand.dealt : viewKey === 'one' ? 'any' : tableSizeClass(hand.dealt),
    viewKey === 'one' ? 'any' : (publicMemoryDomainKey(hand.publicMemoryDomain) ?? 'none'),
  ]);
}

interface ObserverEntry {
  sandbox: HorseMindSandbox;
  /** the boot epoch the view belongs to (index of the last boot at or before its creation; -1 before every boot) */
  epoch: number;
  /** next index in the context's hand list to learn */
  next: number;
  learned: number;
}

export class ReplayObserverMemory {
  /** context key -> that observer's context hands, by settlement time */
  private readonly byContext = new Map<string, HistoryHand[]>();
  private readonly entries = new Map<string, ObserverEntry>();
  private readonly boots: readonly number[];
  readonly window: number;
  readonly viewKey: ReplayObserverViewKey;
  views = 0;
  rebuilds = 0;

  constructor(
    hands: readonly HistoryHand[],
    opts: {
      boots?: readonly number[] | null;
      window?: number;
      /** measurement only: see ReplayObserverViewKey. Default `exact`, the live worker's key. */
      viewKey?: ReplayObserverViewKey;
    } = {}
  ) {
    this.boots = [...(opts.boots ?? [])].sort((a, b) => a - b);
    this.window = opts.window ?? OWN_PUBLIC_HISTORY_WINDOW_HANDS;
    this.viewKey = opts.viewKey ?? 'exact';
    const sorted = [...hands].sort(
      (a, b) => a.settledAtMs - b.settledAtMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );
    for (const h of sorted)
      for (const u of new Set(h.players.map((p) => p.userId))) {
        const key = observerContextKey(u, h, this.viewKey);
        let list = this.byContext.get(key);
        if (!list) this.byContext.set(key, (list = []));
        list.push(h);
      }
  }

  private epochOf(tMs: number): number {
    let lo = 0;
    let hi = this.boots.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.boots[mid]! <= tMs) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  }

  /**
   * The observer's view as of tMs (hands settled strictly before tMs, never `excludeHandId`), built forward. Feed the
   * decisions of one observer context in time order (the replay sorts its work by decision time).
   */
  viewAt(
    observerId: string,
    context: { variant: string; tournament: boolean; dealt: number; publicMemoryDomain: unknown },
    tMs: number,
    excludeHandId: string | null
  ): { sandbox: HorseMindSandbox; learned: number } {
    const key = observerContextKey(observerId, context, this.viewKey);
    const list = this.byContext.get(key) ?? [];
    const epoch = this.epochOf(tMs);
    let entry = this.entries.get(key);
    if (!entry || entry.epoch !== epoch) {
      // created at his first context hand after the boot (that hand's start is unknown: its settlement bounds it), or
      // at this decision when earlier; preloaded with his last `window` context hands settled before that instant
      const bootMs = epoch >= 0 ? this.boots[epoch]! : -Infinity;
      let first = lowerBound(list, bootMs);
      const created = first < list.length ? Math.min(list[first]!.settledAtMs, tMs) : tMs;
      first = lowerBound(list, created);
      entry = { sandbox: HorseMind.createSandbox(), epoch, next: first, learned: 0 };
      if (this.entries.has(key)) this.rebuilds++;
      this.entries.set(key, entry);
      // the own history window is per EXACT dealt count (ownPublicHistory.ts): the last `window` hands of each
      // dealt count the view covers (one count under the exact key, so exactly the last `window` hands as before)
      const perDealt = new Map<number, number>();
      let from = first;
      const classes = this.viewKey === 'exact' ? 1 : this.viewKey === 'one' ? 9 : 5;
      let full = 0;
      while (from > 0 && full < classes) {
        const h = list[from - 1]!;
        const n = perDealt.get(h.dealt) ?? 0;
        if (n === this.window) break;
        perDealt.set(h.dealt, n + 1);
        if (n + 1 === this.window) full++;
        from--;
      }
      const taken = new Map<number, number>();
      const keep: HistoryHand[] = [];
      for (let i = first - 1; i >= from; i--) {
        const h = list[i]!;
        const n = taken.get(h.dealt) ?? 0;
        if (n < this.window) {
          taken.set(h.dealt, n + 1);
          keep.push(h);
        }
      }
      for (let i = keep.length - 1; i >= 0; i--) {
        const h = keep[i]!;
        if (h.id !== excludeHandId && learnHistoryHand(entry.sandbox, h)) entry.learned++;
      }
    }
    while (entry.next < list.length && list[entry.next]!.settledAtMs < tMs) {
      const h = list[entry.next++]!;
      if (h.id !== excludeHandId && learnHistoryHand(entry.sandbox, h)) entry.learned++;
    }
    this.views++;
    return { sandbox: entry.sandbox, learned: entry.learned };
  }
}

function lowerBound(list: readonly HistoryHand[], tMs: number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]!.settledAtMs < tMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * The sandbox one decision reads, as the live worker composes it (observerReads.ts run: executionState): a copy of
 * the observer's view, with the floor memory's per-opponent `exploit` rows of the seated players laid over it (the
 * pooled public profile overlay), the floor's street reads, style maps and winner reads, and the hand in flight up
 * to the decision observed into it (the live fast decision observes gameState.actionHistory before it decides).
 */
export function composeObserverDecisionView(
  view: HorseMindSandbox,
  floor: HorseMindSandbox,
  decision: {
    seatedIds: readonly string[];
    variant: string;
    dealt: number;
    actionHistory: unknown;
    players: unknown;
    bigBlind: number;
  }
): HorseMindSandbox {
  const out = structuredClone(view);
  const seated = new Set(decision.seatedIds);
  for (const [key, row] of floor.exploit) {
    const bar = key.lastIndexOf('|');
    if (bar >= 0 && seated.has(key.slice(bar + 1))) out.exploit.set(key, structuredClone(row));
  }
  if (floor.pooledStreetRead) out.pooledStreetRead = floor.pooledStreetRead;
  if (floor.pooledReraiseResponse) out.pooledReraiseResponse = floor.pooledReraiseResponse;
  if (floor.pooledOpenerResponse) out.pooledOpenerResponse = floor.pooledOpenerResponse;
  if (floor.styleMaps) out.styleMaps = floor.styleMaps;
  if (floor.winnerReads) out.winnerReads = floor.winnerReads;
  if (Array.isArray(decision.actionHistory) && decision.actionHistory.length > 0)
    HorseMind.runInSandbox(out, () => {
      const previous = HorseMind.currentScope();
      HorseMind.setDecisionScope(readScopeOf(decision.variant, decision.dealt));
      try {
        HorseMind.observe(
          decision.actionHistory as never,
          decision.players as never,
          undefined,
          undefined,
          decision.bigBlind,
          bettingStructureFor(decision.variant)
        );
      } catch {
        /* the live observation is best-effort too (HorseLogic.decide) */
      } finally {
        HorseMind.setDecisionScope(previous);
      }
    });
  return out;
}
