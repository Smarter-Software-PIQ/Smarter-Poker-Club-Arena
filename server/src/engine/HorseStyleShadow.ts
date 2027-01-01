/**
 * STYLE READ SHADOW (2026-11-13): an option in shadow computes what it would have done and changes nothing.
 *
 * A consumer asks `opts.<option> === true ? 'on' : styleShadowArm(opts, option)`: 'on' (explicitly true: it acts,
 * as before), 'shadow' (listed in opts.styleShadow: it computes its adjustment and does NOT apply it; when the adjustment is not
 * neutral it records that the option ENGAGED), or null (off: nothing is computed). The worker then re-decides the
 * same request with that one option on (same RNG position, effects captured and discarded) and records a shadow
 * receipt only when the would-be action differs from the committed one.
 *
 * Shadow never draws from the random stream (the style read is deterministic) and never writes Horse memory.
 * Allocation is bounded per decision: at most one entry per option (seven).
 */
import type { StyleSwitchOption } from './HorseStyleSwitch.js';

export type StyleArm = 'on' | 'shadow' | null;

/**
 * 'shadow' when the option is listed in opts.styleShadow, else null. A consumer keeps its own explicit gate first:
 * `opts.<option> === true ? 'on' : styleShadowArm(opts, '<option>')`, so on stays the explicit true it always was.
 */
export function styleShadowArm(
  opts: { readonly styleShadow?: readonly string[] },
  option: StyleSwitchOption
): 'shadow' | null {
  const list = opts.styleShadow;
  return Array.isArray(list) && list.includes(option) ? 'shadow' : null;
}

/** What one engaged option recorded: the read confidence (confidenceCap of the read it used). */
export interface StyleShadowEngagement {
  option: StyleSwitchOption;
  confidence: number;
}

const engaged = new Map<StyleSwitchOption, StyleShadowEngagement>();

/** Record that an option in shadow would have changed its input to the decision. First note per option wins. */
export function noteStyleShadowEngaged(option: StyleSwitchOption, confidence: number): void {
  if (engaged.has(option)) return;
  engaged.set(option, {
    option,
    confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0,
  });
}

/** Take (and clear) what the last decision recorded. */
export function takeStyleShadowEngaged(): StyleShadowEngagement[] {
  const out = [...engaged.values()];
  engaged.clear();
  return out;
}

export function clearStyleShadowEngaged(): void {
  engaged.clear();
  liveEngaged.clear();
}

/**
 * LIVE ENGAGEMENT RECEIPTS (2026-11-15): what an option that is ON recorded when its adjustment actually applied (the
 * same non-neutral condition its shadow arm records under). Kept apart from the shadow record, so the shadow
 * re-decision is exactly what it was. The worker reads it after the committed decision only to count engagement by
 * format (style_engaged_*); nothing re-decides because of it. Telemetry only: recording reads nothing new and changes
 * nothing in the decision. Bounded: at most one entry per option (seven).
 */
const liveEngaged = new Map<StyleSwitchOption, StyleShadowEngagement>();

/**
 * Record that a style option engaged in the arm it ran in: 'on' (it applied its adjustment) or 'shadow' (exactly
 * noteStyleShadowEngaged). First note per option and arm wins.
 */
export function noteStyleEngaged(
  option: StyleSwitchOption,
  confidence: number,
  arm: 'on' | 'shadow'
): void {
  if (arm === 'shadow') {
    noteStyleShadowEngaged(option, confidence);
    return;
  }
  if (liveEngaged.has(option)) return;
  liveEngaged.set(option, {
    option,
    confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0,
  });
}

/** Take (and clear) what the last decision recorded for the options that are ON. */
export function takeStyleLiveEngaged(): StyleShadowEngagement[] {
  const out = [...liveEngaged.values()];
  liveEngaged.clear();
  return out;
}

/** The style read's own time inside one decision (HorseMind.styleRead), in ms, for the latency budget. */
let styleReadMs = 0;
export function addStyleReadMs(ms: number): void {
  if (Number.isFinite(ms) && ms > 0) styleReadMs += ms;
}
export function takeStyleReadMs(): number {
  const v = styleReadMs;
  styleReadMs = 0;
  return v;
}

/** The pre-registered latency budget of the style read per decision (EVALUATION-PREREGISTRATION.md). */
export const STYLE_READ_BUDGET_MS = 0.25;

const OPTION_CODE: Record<StyleSwitchOption, string> = {
  styleValueBettorNotManiac: 'vb',
  styleBigBetHonesty: 'bb',
  styleRaiseRespect: 'rr',
  styleTightReRaiserRespect: 'tr',
  styleFoldRatePreRepair: 'fr',
  styleValueExtraction: 've',
  styleFoldBluff: 'fb',
};
export const STYLE_SHADOW_OPTION_CODES: Readonly<Record<string, StyleSwitchOption>> = Object.freeze(
  Object.fromEntries(Object.entries(OPTION_CODE).map(([o, c]) => [c, o as StyleSwitchOption]))
);
const ACTION_CODE: Record<string, string> = {
  fold: 'f',
  check: 'k',
  call: 'c',
  bet: 'b',
  raise: 'r',
  all_in: 'a',
  allin: 'a',
};
const STREET_CODE: Record<string, string> = { preflop: 'p', flop: 'f', turn: 't', river: 'r' };
/** The variants a shadow receipt names; any other variant is counted as `other` (a fixed key set). */
export const STYLE_SHADOW_VARIANTS = Object.freeze([
  'nlh',
  'plo4',
  'plo5',
  'plo6',
  'plo8',
  'flo8',
  'flh',
  'pineapple',
  'short_deck',
] as const);

/** The engagement receipt format: tournament, else Lightning (publicMemoryDomain.speed), else Classic cash. */
export type StyleReceiptFormat = 'cash' | 'tournament' | 'lightning';

/**
 * The format an engagement receipt (style_engaged_*) names for a game state: `tournament` for a tournament, `lightning`
 * for a game whose public memory domain is Lightning speed, `cash` otherwise. Lightning is cash, so the shadow receipt
 * (styleShadowAggregateKey, c|t) counts it under `c`; the engagement receipt tells it apart from Classic cash.
 */
export function styleReceiptFormat(gs: {
  readonly gameMode?: unknown;
  readonly tournament?: unknown;
  readonly publicMemoryDomain?: { readonly speed?: unknown } | null;
}): StyleReceiptFormat {
  if (gs.gameMode === 'tournament' || gs.tournament) return 'tournament';
  return gs.publicMemoryDomain?.speed === 'lightning' ? 'lightning' : 'cash';
}

const FORMAT_CODE: Record<StyleReceiptFormat, string> = {
  cash: 'c',
  tournament: 't',
  lightning: 'l',
};
/** The format code of an engagement receipt: c (Classic cash), t (tournament), l (Lightning). */
export function styleReceiptFormatCode(format: StyleReceiptFormat): string {
  return FORMAT_CODE[format] ?? 'c';
}

/** What a changed shadow decision is counted under. */
export interface StyleShadowReceipt {
  option: StyleSwitchOption;
  format: 'cash' | 'tournament';
  variant: string;
  street: string;
  actualAction: string;
  wouldBeAction: string;
  /** 'canary' when THIS option is in canary for the Horse (it is then in its shadow arm), else 'shadow' */
  arm: 'shadow' | 'canary';
}

/**
 * H1 (review 64466c83): the receipt is an AGGREGATE counter over a fixed key set, never one key per decision:
 *
 *   style_shadow.<opt>.<c|t>.<variant>.<p|f|t|r>.<actual>.<wouldBe>.<s|c>_seen
 *
 * opt: vb bb rr tr fr ve fb; variant: one of STYLE_SHADOW_VARIANTS or `other`; actions: the action class only
 * (f k c b r a, x for anything else), no amount; the street is p f t r, or x for anything else. At most
 7 x 2 x 10 x 5 x 7 x 7 x 2 = 68,600 keys exist, whatever the volume (above the writer's 4,096 per batch, so the
 publisher splits batches: phase1-verify/telemetry-publisher-bounded-batches.patch).
 * The per-decision detail (hand, seat, amounts) is not in telemetry: the evaluation reconstructs it from the decision
 * journal, whose record carries the switch state the decision ran with (M3), joined to ca_hand_facts
 * (phase1-verify/style-evaluation.sql).
 */
export function styleShadowAggregateKey(r: StyleShadowReceipt): string {
  const variant = (STYLE_SHADOW_VARIANTS as readonly string[]).includes(r.variant)
    ? r.variant
    : 'other';
  return (
    [
      'style_shadow',
      OPTION_CODE[r.option],
      r.format === 'tournament' ? 't' : 'c',
      variant,
      STREET_CODE[r.street] ?? 'x',
      ACTION_CODE[r.actualAction] ?? 'x',
      ACTION_CODE[r.wouldBeAction] ?? 'x',
      r.arm === 'canary' ? 'c' : 's',
    ].join('.') + '_seen'
  );
}

/**
 * M2: the cap on the shadow re-decision. One re-decision per decision at most; it is skipped (with a receipt) when
 * the committed decision itself took longer than this, since the re-decision costs about the same.
 */
export const STYLE_SHADOW_REDECIDE_BUDGET_MS = 15;

/**
 * M2: the one engaged option a decision re-decides, chosen deterministically from the decision key (a 32-bit FNV-1a
 * hash), so every option is sampled across decisions and a replay picks the same one.
 */
export function styleShadowPick(
  engaged: readonly StyleShadowEngagement[],
  decisionKey: string
): StyleShadowEngagement | null {
  if (engaged.length === 0) return null;
  let h = 0x811c9dc5;
  const key = String(decisionKey);
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return engaged[h % engaged.length]!;
}

/** The receipt codes, for the offline re-run (styleShadowRerun) and the evaluation CSV. */
export function styleShadowOptionCode(option: StyleSwitchOption): string {
  return OPTION_CODE[option];
}
export function styleShadowActionCode(action: string): string {
  return ACTION_CODE[action] ?? 'x';
}
export function styleShadowStreetCode(street: string): string {
  return STREET_CODE[street] ?? 'x';
}

// ─────────────────────────────────────────────────────────────────────────
// STYLE ACTION-CHANGE RECEIPTS (2026-11-15, R1). A read-time receipt says an
// option's read was made or an input moved; it does not say the committed
// action changed. Here an option that is ON records that it APPLIED a
// non-neutral adjustment in this decision, and the worker re-decides the same
// request once with that one option off (same RNG position, telemetry
// suspended, Horse-memory effects discarded) to see whether the final action
// handed to the validator differs. The registry is deterministic (no clock,
// no telemetry), so an exact replay re-derives the same receipt.
// ─────────────────────────────────────────────────────────────────────────

/** The options an action-change receipt covers: the seven style options and the tight-player response. */
export const STYLE_ACTION_RECEIPT_OPTIONS = Object.freeze([
  'styleValueBettorNotManiac',
  'styleBigBetHonesty',
  'styleRaiseRespect',
  'styleTightReRaiserRespect',
  'styleFoldRatePreRepair',
  'styleValueExtraction',
  'styleFoldBluff',
  'styleTightPlayerExploit',
  'styleStealTightBlinds',
] as const);
export type StyleActionReceiptOption = (typeof STYLE_ACTION_RECEIPT_OPTIONS)[number];

const applied = new Set<StyleActionReceiptOption>();

/** An ON option applied a non-neutral adjustment in the decision being made (first note per option wins). */
export function noteStyleOptionApplied(option: StyleActionReceiptOption): void {
  applied.add(option);
}

/** Take (and clear) the options applied in the last decision, in the fixed option order. */
export function takeStyleOptionsApplied(): StyleActionReceiptOption[] {
  const out = STYLE_ACTION_RECEIPT_OPTIONS.filter((o) => applied.has(o));
  applied.clear();
  return out;
}

export function clearStyleOptionsApplied(): void {
  applied.clear();
}

/**
 * Run fn, then put the per-decision style records (shadow engagements, live engagements, applied options) back
 * exactly as they were before it, also on a throw. For a side ask whose style engagement must not be reported by
 * the decision around it (the Lightning fold-through frame ask in HorseLogic.decide). Telemetry records only.
 */
export function withStyleRecordsKept<T>(fn: () => T): T {
  const wasEngaged = [...engaged];
  const wasLive = [...liveEngaged];
  const wasApplied = [...applied];
  try {
    return fn();
  } finally {
    engaged.clear();
    for (const [k, v] of wasEngaged) engaged.set(k, v);
    liveEngaged.clear();
    for (const [k, v] of wasLive) liveEngaged.set(k, v);
    applied.clear();
    for (const o of wasApplied) applied.add(o);
  }
}

/**
 * The decision-level receipt (journal field HorseDecision.styleActionReceipt, version 1). `option` is the one
 * applied option the decision re-decided without (chosen from `applied` by the decision key, like the shadow pick);
 * `changed` is true exactly when the final action or amount differs. `without` is null when the re-decision failed
 * or ran at another governor scale (then `changed` is false and nothing is counted).
 */
export interface StyleActionReceipt {
  version: 1;
  option: StyleActionReceiptOption;
  applied: StyleActionReceiptOption[];
  changed: boolean;
  actual: { action: string; amount: number | null };
  without: { action: string; amount: number | null } | null;
}

/** The one applied option a decision re-decides without: FNV-1a of the decision key, as styleShadowPick. */
export function styleActionReceiptPick(
  options: readonly StyleActionReceiptOption[],
  decisionKey: string
): StyleActionReceiptOption | null {
  if (options.length === 0) return null;
  let h = 0x811c9dc5;
  const key = String(decisionKey);
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return options[h % options.length]!;
}

/** Build the receipt from the committed decision and the re-decision without the option. */
export function styleActionReceiptOf(
  option: StyleActionReceiptOption,
  appliedOptions: readonly StyleActionReceiptOption[],
  actual: { action: string; amount?: number },
  without: { action: string; amount?: number } | null
): StyleActionReceipt {
  const amt = (d: { amount?: number }): number | null =>
    typeof d.amount === 'number' && Number.isFinite(d.amount) ? d.amount : null;
  const a = { action: String(actual.action), amount: amt(actual) };
  const w = without ? { action: String(without.action), amount: amt(without) } : null;
  return {
    version: 1,
    option,
    applied: [...appliedOptions],
    changed: w !== null && (w.action !== a.action || (w.amount ?? 0) !== (a.amount ?? 0)),
    actual: a,
    without: w,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// OFF-TURN POST-DECISION SHADOW PRIORITY QUEUE & SHALLOW SCRATCH ISOLATION
// (W4A, 2026-12-30). Eliminates synchronous turn-path shadow re-decisions and
// redundant structuredClone allocations on read-only decision inputs while
// prioritizing hands with a real person dealt in over Horse-only hands so
// post-answer commit / observation bookkeeping never drops human shadow coverage.
// ─────────────────────────────────────────────────────────────────────────

/** Expanded capacity for queued person-seen shadow evaluations across transient post-answer bookkeeping traffic. */
export const POST_DECISION_SHADOW_PERSON_CAPACITY = 24;
/** Bounded capacity for queued Horse-only shadow evaluations when no live turn decision is waiting. */
export const POST_DECISION_SHADOW_HORSE_CAPACITY = 4;

/**
 * Shallowly clones only the top-level decision options record with telemetry and mind observation disabled
 * (`telemetry: false, observeMind: false`) and the counterfactual overrides applied, avoiding deep `structuredClone`
 * on frozen read-only `player` / `gameState` / `style` / `mods` inputs.
 */
export function isolateShadowDecisionOpts<T extends object>(
  base: T,
  overrides: Readonly<Record<string, unknown>>
): T {
  return {
    ...base,
    ...overrides,
    telemetry: false,
    observeMind: false,
  } as T;
}

export interface PrioritizedShadowTask {
  readonly personDealt: boolean;
  readonly eligible?: boolean;
}

/**
 * Priority rank for post-decision shadow tasks:
 *  2 = person-seen hand (`personDealt === true`), highest priority
 *  1 = rare-spot eligible Horse-only hand (`eligible === true`)
 *  0 = standard Horse-only hand
 */
export function shadowTaskPriorityRank(task: PrioritizedShadowTask): 0 | 1 | 2 {
  if (task.personDealt) return 2;
  if (task.eligible) return 1;
  return 0;
}

/**
 * Bounded off-turn shadow evaluation queue that prioritizes person-seen hands strictly ahead of Horse-only hands
 * (FIFO within each priority tier) and evicts Horse-only tasks first before ever dropping a person-seen hand.
 */
export class PostDecisionShadowQueue<T extends PrioritizedShadowTask> {
  private readonly items: T[] = [];
  private readonly personCapacity: number;
  private readonly horseCapacity: number;

  constructor(
    personCapacity = POST_DECISION_SHADOW_PERSON_CAPACITY,
    horseCapacity = POST_DECISION_SHADOW_HORSE_CAPACITY
  ) {
    this.personCapacity = Math.max(1, Math.floor(personCapacity));
    this.horseCapacity = Math.max(0, Math.floor(horseCapacity));
  }

  get size(): number {
    return this.items.length;
  }

  get personCount(): number {
    let n = 0;
    for (const item of this.items) if (item.personDealt) n += 1;
    return n;
  }

  get horseOnlyCount(): number {
    return this.items.length - this.personCount;
  }

  /**
   * Enqueues `task` in priority-preserving FIFO order. Returns any task evicted due to capacity (`null` when none).
   * A Horse-only task can never evict a person-seen task.
   */
  enqueue(task: T): { accepted: boolean; evicted: T | null } {
    const rank = shadowTaskPriorityRank(task);
    if (!task.personDealt && this.horseCapacity === 0) {
      return { accepted: false, evicted: task };
    }
    let evicted: T | null = null;
    if (task.personDealt) {
      if (this.personCount >= this.personCapacity) {
        // Evict oldest person-seen task only when person capacity itself is full (Horse-only tasks are separate).
        const idx = this.items.findIndex((x) => x.personDealt);
        if (idx >= 0) evicted = this.items.splice(idx, 1)[0]!;
      }
    } else if (this.horseOnlyCount >= this.horseCapacity) {
      // Evict oldest lowest-rank Horse-only task; if incoming rank is lower than all held Horse-only tasks, drop incoming.
      const lowestIdx = this.items.findIndex(
        (x) => !x.personDealt && shadowTaskPriorityRank(x) <= rank
      );
      if (lowestIdx >= 0) {
        evicted = this.items.splice(lowestIdx, 1)[0]!;
      } else {
        return { accepted: false, evicted: task };
      }
    }
    // Insert after all existing items with priority >= rank (stable FIFO per priority tier).
    let insertAt = this.items.length;
    for (let i = 0; i < this.items.length; i++) {
      if (shadowTaskPriorityRank(this.items[i]!) < rank) {
        insertAt = i;
        break;
      }
    }
    this.items.splice(insertAt, 0, task);
    return { accepted: true, evicted };
  }

  shift(): T | undefined {
    return this.items.shift();
  }

  drainAll(): T[] {
    return this.items.splice(0);
  }
}
