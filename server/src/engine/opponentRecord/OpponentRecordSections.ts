/**
 * THE ONE OPPONENT RECORD: per-context sections of the lifetime HUD profile (option opponentRecordIsOnePerPlayer,
 * default OFF; lane SEATJOIN, lead-15, 2026-12-05; l14-seatjoin/RECORD-SCHEMA.md).
 *
 * Owner, Dec 3 11:12-11:13 PM: "new players to the TABLE that already have an established history" and "Horses have a
 * shared memory, and should be picked up from the very first hand". The audit found every opponent read filed by
 * context (game, cash/tournament, table size, speed/ante) in per-worker or per-row stores, so a known player was a
 * stranger at a new size, game or speed. This module is the per-context part of ONE record kept inside the player's
 * lifetime HUD profile (one main-thread store, keyed by player and family only).
 *
 * BIT-IDENTICAL BY CONSTRUCTION: a section is a function of the SET of hands applied, never of the order they
 * arrived in. The lifetime layer is integer counts (sums commute). The recency layer is a ring of the latest
 * RECORD_RING_HANDS hands' integer increments kept in canonical order (time, then hand-id prefix); its decayed windows
 * are computed when read, in that order. A hand older than the ring's oldest, with the ring full, enters the lifetime
 * layer only, which is also set-determined. So a live process and a process rebuilt from hand_history after a crash
 * hold the same section, bit for bit.
 *
 * Public information only: the action log (who acted, what, on which street). No card, no stack, no identity flag.
 * Pure: no IO, no clock, no random draw.
 */
import {
  EXPLOIT_COUNTER_FIELDS,
  EXPLOIT_FAST_FIELDS,
  exploitHandIncrements,
  freshExploitCounters,
  type ExploitCounters,
  type ExploitHandAction,
} from '../HorseOpponentExploit.js';

export const OPPONENT_RECORD_OPTION = 'opponentRecordIsOnePerPlayer' as const;
export const RECORD_SECTIONS_VERSION = 1 as const;
/** Hands kept per context in the recency ring (the 30-hand window's weight past it is below 0.23). */
export const RECORD_RING_HANDS = 64;
export const RECORD_HALF_LIFE_HANDS = 30;
export const RECORD_FAST_HALF_LIFE_HANDS = 8;

export type RecordMode = 'cash' | 'tournament';
export type RecordSize = 'hu' | 'short' | 'full';
export type RecordSpeed = 'table' | 'lightning';
export const RECORD_MODES: readonly RecordMode[] = ['cash', 'tournament'];
export const RECORD_SIZES: readonly RecordSize[] = ['hu', 'short', 'full'];
export const RECORD_SPEEDS: readonly RecordSpeed[] = ['table', 'lightning'];

/** The long-window (lifetime) exploit fields a section counts; the fast fields are derived when read. */
export const RECORD_FIELDS = EXPLOIT_COUNTER_FIELDS.filter(
  (f) => !(Object.values(EXPLOIT_FAST_FIELDS) as string[]).includes(f)
) as readonly (keyof ExploitCounters)[];
const FIELD_INDEX = new Map<string, number>(RECORD_FIELDS.map((f, i) => [f, i]));

export interface RecordContext {
  mode: RecordMode;
  size: RecordSize;
  speed: RecordSpeed;
}
export type RecordCtxKey = `${RecordMode}.${RecordSize}.${RecordSpeed}`;
export const recordCtxKey = (c: RecordContext): RecordCtxKey => `${c.mode}.${c.size}.${c.speed}`;
export function parseRecordCtxKey(k: string): RecordContext | null {
  const [mode, size, speed, extra] = k.split('.');
  if (
    extra !== undefined ||
    !RECORD_MODES.includes(mode as RecordMode) ||
    !RECORD_SIZES.includes(size as RecordSize) ||
    !RECORD_SPEEDS.includes(speed as RecordSpeed)
  )
    return null;
  return { mode: mode as RecordMode, size: size as RecordSize, speed: speed as RecordSpeed };
}
/** Table size from the count of dealt seats (the production rule everywhere: <= 2 hu, <= 5 short). */
export const recordSizeOf = (dealt: number): RecordSize =>
  dealt <= 2 ? 'hu' : dealt <= 5 ? 'short' : 'full';

/** One ring entry: [time ms, hand-id prefix, sparse increments as [field index, count] pairs flattened]. */
export type RecordRingEntry = [number, string, number[]];
export interface RecordCtxSection {
  /** lifetime integer counts, RECORD_FIELDS order */
  life: number[];
  /** the latest hands' increments, canonical order (oldest first) */
  ring: RecordRingEntry[];
}
export interface OpponentRecordSections {
  v: typeof RECORD_SECTIONS_VERSION;
  ctx: Partial<Record<RecordCtxKey, RecordCtxSection>>;
}
export const emptyRecordSections = (): OpponentRecordSections => ({
  v: RECORD_SECTIONS_VERSION,
  ctx: {},
});

const ringOrder = (a: RecordRingEntry, b: RecordRingEntry): number =>
  a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);

/** Per-user integer increments of one hand (the production exploit learner's definitions, public actions only). */
export function recordHandIncrements(actions: readonly ExploitHandAction[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  // HUD hand records carry no action origin; a fold without one is the player's own (the individual observer's rule).
  for (const [user, inc] of exploitHandIncrements(actions, true)) {
    const v = RECORD_FIELDS.map((f) => Number(inc[f]) || 0);
    if (v.some((x) => x !== 0)) out.set(user, v);
  }
  return out;
}

/**
 * Apply one hand's increments for one player to his sections. The caller guarantees the hand is applied once (the
 * profile's own idempotency: applyHudHand refuses a duplicate before this runs). Returns false on a malformed input.
 */
export function applyRecordHand(
  s: OpponentRecordSections,
  ctx: RecordContext,
  at: number,
  idPrefix: string,
  inc: readonly number[]
): boolean {
  if (inc.length !== RECORD_FIELDS.length || !Number.isFinite(at) || !idPrefix) return false;
  const k = recordCtxKey(ctx);
  let sec = s.ctx[k];
  if (!sec) {
    sec = { life: RECORD_FIELDS.map(() => 0), ring: [] };
    s.ctx[k] = sec;
    // Canonical key order too: the serialized record must not depend on which context arrived first.
    const sorted = Object.keys(s.ctx).sort() as RecordCtxKey[];
    const ctx: OpponentRecordSections['ctx'] = {};
    for (const key of sorted) ctx[key] = s.ctx[key];
    s.ctx = ctx;
  }
  for (let i = 0; i < inc.length; i++) sec.life[i] += inc[i]!;
  const sparse: number[] = [];
  for (let i = 0; i < inc.length; i++) if (inc[i]) sparse.push(i, inc[i]!);
  const entry: RecordRingEntry = [at, idPrefix, sparse];
  if (sec.ring.length >= RECORD_RING_HANDS && ringOrder(entry, sec.ring[0]!) < 0) return true;
  sec.ring.push(entry);
  sec.ring.sort(ringOrder);
  if (sec.ring.length > RECORD_RING_HANDS) sec.ring.splice(0, sec.ring.length - RECORD_RING_HANDS);
  return true;
}

export function validRecordSections(x: unknown): x is OpponentRecordSections {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
  const s = x as OpponentRecordSections;
  if (s.v !== RECORD_SECTIONS_VERSION || !s.ctx || typeof s.ctx !== 'object') return false;
  for (const [k, sec] of Object.entries(s.ctx)) {
    if (!parseRecordCtxKey(k) || !sec || typeof sec !== 'object') return false;
    if (
      !Array.isArray(sec.life) ||
      sec.life.length !== RECORD_FIELDS.length ||
      !sec.life.every((n) => Number.isSafeInteger(n) && n >= 0)
    )
      return false;
    if (!Array.isArray(sec.ring) || sec.ring.length > RECORD_RING_HANDS) return false;
    for (const e of sec.ring)
      if (
        !Array.isArray(e) ||
        e.length !== 3 ||
        !Number.isFinite(e[0]) ||
        typeof e[1] !== 'string' ||
        !Array.isArray(e[2]) ||
        e[2].length % 2 !== 0 ||
        !e[2].every((n) => Number.isSafeInteger(n))
      )
        return false;
  }
  return true;
}

/**
 * The exploit counters of one context, built from the record: the 30-hand window and the 8-hand fast window from the
 * ring in canonical order (newest hand weight 1), and the lifetime counts apart.
 */
export function recordCountersOf(sec: RecordCtxSection | undefined): {
  life: ExploitCounters;
  window: ExploitCounters;
} | null {
  if (!sec) return null;
  const life = freshExploitCounters();
  RECORD_FIELDS.forEach((f, i) => (life[f] = sec.life[i]!));
  for (const [long, fast] of Object.entries(EXPLOIT_FAST_FIELDS) as [
    keyof ExploitCounters,
    keyof ExploitCounters,
  ][])
    life[fast] = life[long];
  const window = freshExploitCounters();
  const n = sec.ring.length;
  for (let r = 0; r < n; r++) {
    const [, , sparse] = sec.ring[n - 1 - r]!;
    const w = Math.pow(0.5, r / RECORD_HALF_LIFE_HANDS);
    const wf = Math.pow(0.5, r / RECORD_FAST_HALF_LIFE_HANDS);
    for (let j = 0; j < sparse.length; j += 2) {
      const f = RECORD_FIELDS[sparse[j]!]!;
      window[f] += w * sparse[j + 1]!;
      const fast = (EXPLOIT_FAST_FIELDS as Partial<Record<string, keyof ExploitCounters>>)[f];
      if (fast) window[fast] += wf * sparse[j + 1]!;
    }
  }
  return { life, window };
}

export const recordFieldIndex = (f: keyof ExploitCounters): number | undefined =>
  FIELD_INDEX.get(f);
