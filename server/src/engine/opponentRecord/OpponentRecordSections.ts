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
  omahaBetReadRowSum,
  omahaBetReadValidRow,
  type OmahaBetReadRecordRow,
} from '../HorseOmahaBetRead.js';
import { holdemBetReadValidRow } from '../HorseHoldemBetRead.js';
import type { RecordBetRows } from './RecordBetRead.js';
import {
  STYLE_STRONG_HAND_NAMES,
  postflopAggressionIncrements,
  riverFirstBetFractions,
  sizeBucketOf,
  type SizeBucket,
  type SizeBucketTallies,
  type StreetAggression,
} from '../HorseOpponentStyle.js';
import {
  JAM_SIZE_BANDS,
  JAM_SIZE_EDGES_BB,
  jamHandIncrements,
  type OpponentJamCounters,
} from '../HorseOpponentJamRate.js';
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
  /**
   * THE EARLIEST HAND THESE SECTIONS HOLD (2026-12-27, shared memory swarm): the smallest hand time (ms) applied to
   * the profile while the sections were kept. Every hand filed here is at or after it; a hand of his before it was
   * applied when the sections were not kept and is in none of them. The backfill reads it to add ONLY his older
   * hands to a live row (never a hand twice). A minimum over the set of hands: order-free like the sections. Absent
   * on sections written before this field existed.
   */
  since?: number;
  ctx: Partial<Record<RecordCtxKey, RecordCtxSection>>;
  /**
   * The bet-read section (RecordBetRead): his lifetime shown-wager rows, derived counts only (SJ17). Omaha rows by
   * `${variant}` / `${variant}|${speed}` (integer counts); the Hold'em row in units of 1/RECORD_BR_SCALE (integers, so
   * a sum is the same in any order: SJ3b bit-identity).
   */
  br?: { o?: Record<string, OmahaBetReadRecordRow>; h?: number[] };
  /**
   * R5 (bar SJ13): the style section, per context: his postflop aggression by street (HorseOpponentStyle's
   * StreetAggression) and his river first bets by size bucket with the shown / shown-strong split (SizeBucketTallies).
   * Integer sums of the production style learner's own per-hand functions: order-free (SJ3b). Replaces the per-worker,
   * per-size style maps for a covered opponent.
   */
  sty?: Partial<Record<RecordCtxKey, RecordStyleCell>>;
  /**
   * AGGREAD v2 (opponentWagerFrequencyPricesTheCall reads it): per `${t|r}.${stab|lead|raise}.${sm|bg}`,
   * [opportunities, non-value] of his wagers that closed the street, were called and were resolved at showdown;
   * non-value = mucked or shown below the vs.* value class. Lifetime integers, canonical key order (order-free).
   */
  vsl?: Record<string, [number, number]>;
  /**
   * PREFLOP ENTRY COUNTERS (2026-12-27, shared memory swarm): per context, how his FIRST voluntary preflop action of
   * each hand went: opens, limps, raises and all-ins by size, answers to a raise and to an all-in (RecordPfSection).
   * A section of its own, never part of RECORD_FIELDS (a longer `life` list would make every stored profile of the
   * old length invalid). Integer sums, canonical key order: order-free like `sty` and `vsl`.
   */
  pf?: RecordPfSection;
}
/** The vsl cell keys: street t|r x line x size. */
export const RECORD_VSL_KEY = /^[tr]\.(stab|lead|raise)\.(sm|bg)$/;
export interface RecordStyleCell {
  a?: StreetAggression;
  z?: SizeBucketTallies;
}
/** The Hold'em bet-read row's integer unit (its muck spread is fractional). */
export const RECORD_BR_SCALE = 1 << 20;
export const emptyRecordSections = (): OpponentRecordSections => ({
  v: RECORD_SECTIONS_VERSION,
  ctx: {},
});

/**
 * SIZE CEILING OF THE SECTIONS (2026-12-27, shared memory swarm). The sections are kept for every player since that
 * date, so the stored row's size bound (hudProfileBytesBound: the store sizes its save calls with it) must count
 * them. A ring entry is [13-digit time, 12-character id, at most RECORD_FIELDS.length (index, count) pairs]: at most
 * 124 bytes of JSON; a context's lifetime counts and its style cell are fixed sets of integers. The bet, shown-wager
 * and other fixed sections are a fixed set of counters per game. Measured on 4 hours of production public rows
 * (Dec 10 2026) and pinned by OpponentRecordSections.test.ts "size".
 */
export const RECORD_RING_ENTRY_MAX_BYTES = 128;
export const RECORD_CTX_FIXED_MAX_BYTES = 2_000;
export const RECORD_OTHER_SECTIONS_MAX_BYTES = 24_000;
/**
 * THE LARGEST THE SECTIONS OF ONE ROW CAN EVER BE: every context that exists (modes x sizes x speeds), each with a
 * full ring. A player who plays every situation for years (a busy Horse) stops here: the rings are capped at
 * RECORD_RING_HANDS and everything else is a fixed set of counters whose only growth is digits.
 */
export const RECORD_SECTIONS_MAX_BYTES =
  RECORD_OTHER_SECTIONS_MAX_BYTES +
  RECORD_MODES.length *
    RECORD_SIZES.length *
    RECORD_SPEEDS.length *
    (RECORD_CTX_FIXED_MAX_BYTES + RECORD_RING_ENTRY_MAX_BYTES * RECORD_RING_HANDS);
export function recordSectionsBytesBound(s: OpponentRecordSections | undefined): number {
  if (!s) return 0;
  let n = RECORD_OTHER_SECTIONS_MAX_BYTES;
  for (const sec of Object.values(s.ctx))
    n += RECORD_CTX_FIXED_MAX_BYTES + RECORD_RING_ENTRY_MAX_BYTES * (sec?.ring.length ?? 0);
  return n;
}

const ringOrder = (a: RecordRingEntry, b: RecordRingEntry): number =>
  a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);

/** Note one applied hand's time in the sections' `since` mark (the minimum over every hand applied while kept). */
export function noteRecordSince(s: OpponentRecordSections, at: number): void {
  if (!Number.isFinite(at)) return;
  if (s.since === undefined || at < s.since) s.since = at;
}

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

/** Lifetime hands of him these sections hold in their game, over every situation (each hand is filed in exactly one). */
export function recordSectionsHandsFiled(s: OpponentRecordSections): number {
  const at = RECORD_FIELDS.indexOf('hands');
  return Object.values(s.ctx).reduce((n, sec) => n + (sec?.life[at] ?? 0), 0);
}

export function validRecordSections(x: unknown): x is OpponentRecordSections {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
  const s = x as OpponentRecordSections;
  if (s.v !== RECORD_SECTIONS_VERSION || !s.ctx || typeof s.ctx !== 'object') return false;
  if (s.since !== undefined && !(typeof s.since === 'number' && Number.isFinite(s.since)))
    return false;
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
  if (s.br !== undefined && !validRecordBetSection(s.br)) return false;
  if (s.sty !== undefined && !validRecordStyleSection(s.sty)) return false;
  if (s.pf !== undefined && !validRecordPfSection(s.pf)) return false;
  if (s.vsl !== undefined) {
    if (!s.vsl || typeof s.vsl !== 'object' || Array.isArray(s.vsl)) return false;
    for (const [k, c] of Object.entries(s.vsl))
      if (
        !RECORD_VSL_KEY.test(k) ||
        !Array.isArray(c) ||
        c.length !== 2 ||
        !c.every((n) => Number.isSafeInteger(n) && n >= 0) ||
        c[1] > c[0]
      )
        return false;
  }
  return true;
}

/** AGGREAD v2: one hand's called, resolved wagers of this player into his record's vsl cells (integer sums). */
export function applyRecordVsl(
  s: OpponentRecordSections,
  rows: readonly (readonly [string, boolean])[]
): void {
  const v = (s.vsl ??= {});
  for (const [k, nonValue] of rows) {
    if (!RECORD_VSL_KEY.test(k)) continue;
    const c = (v[k] ??= [0, 0]);
    c[0] += 1;
    if (nonValue) c[1] += 1;
  }
  s.vsl = Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function validRecordBetSection(br: unknown): boolean {
  if (!br || typeof br !== 'object' || Array.isArray(br)) return false;
  const b = br as NonNullable<OpponentRecordSections['br']>;
  const ints = (x: unknown): boolean => {
    if (typeof x === 'number') return Number.isSafeInteger(x) && x >= 0;
    if (Array.isArray(x)) return x.every(ints);
    if (x && typeof x === 'object') return Object.values(x).every(ints);
    return false;
  };
  if (b.o !== undefined) {
    if (!b.o || typeof b.o !== 'object') return false;
    for (const [k, r] of Object.entries(b.o))
      if (!/^plo[45](\|(table|lightning))?$/.test(k) || !omahaBetReadValidRow(r) || !ints(r))
        return false;
  }
  if (b.h !== undefined && (!holdemBetReadValidRow(b.h) || !ints(b.h))) return false;
  return true;
}

/** One hand's derived bet-read rows of this player into his record (sums; integers, order-free). */
export function applyRecordBetRows(s: OpponentRecordSections, rows: RecordBetRows): void {
  if (rows.o) {
    const o = ((s.br ??= {}).o ??= {});
    for (const [k, r] of Object.entries(rows.o)) o[k] = omahaBetReadRowSum(o[k], r);
    // canonical key order, so the stored row is the same bytes whatever order the hands came in (SJ3b)
    s.br!.o = Object.fromEntries(
      Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    );
  }
  if (rows.h) {
    const br = (s.br ??= {});
    const h = (br.h ??= new Array<number>(rows.h.length).fill(0));
    while (h.length < rows.h.length) h.push(0);
    for (let i = 0; i < rows.h.length; i++)
      h[i] = (h[i] as number) + Math.round((rows.h[i] as number) * RECORD_BR_SCALE);
  }
}

/** His rows for a decision's read (Hold'em back in counts); null when the record holds none for this game. */
export function recordBetRowsForRead(
  s: OpponentRecordSections | undefined,
  variant: string
): RecordBetRows | null {
  const br = s?.br;
  if (!br) return null;
  if (variant === 'nlh') return br.h ? { h: br.h.map((x) => x / RECORD_BR_SCALE) } : null;
  const o: Record<string, OmahaBetReadRecordRow> = {};
  for (const [k, r] of Object.entries(br.o ?? {}))
    if (k === variant || k.startsWith(`${variant}|`)) o[k] = r;
  return Object.keys(o).length ? { o } : null;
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

// ---------------------------------------------------------------------------------------------------------------
// THE MERGE BACKFILL (2026-12-27): a player's OLDER hands added to the sections of a live row
// ---------------------------------------------------------------------------------------------------------------
/**
 * The sections of two DISJOINT sets of one player's hands, as one. `live` is what the stored row holds (hands at or
 * after its `since` mark); `older` was built by the same writer (applyHudHand) from hands BEFORE that mark. Every
 * part of a section is an integer sum or a ring in canonical order, so the result is the section the writer would
 * have produced had it applied both sets itself (law theMergeBackfillEqualsOneWriter). Neither input is changed.
 * The preflop entry counters are merged only when both sides are this build's version; a `live` section of
 * another version is kept as found.
 */
export function mergeRecordSections(
  live: OpponentRecordSections | undefined,
  older: OpponentRecordSections | undefined
): OpponentRecordSections | undefined {
  if (!older)
    return live ? (JSON.parse(JSON.stringify(live)) as OpponentRecordSections) : undefined;
  const out: OpponentRecordSections = live
    ? (JSON.parse(JSON.stringify(live)) as OpponentRecordSections)
    : emptyRecordSections();
  const add = JSON.parse(JSON.stringify(older)) as OpponentRecordSections;
  const sortKeys = <T>(o: Record<string, T>): Record<string, T> =>
    Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  if (add.since !== undefined) noteRecordSince(out, add.since);
  // context sections: lifetime counts add; the ring keeps the latest RECORD_RING_HANDS of both, once each
  for (const [k, sec] of Object.entries(add.ctx) as [RecordCtxKey, RecordCtxSection][]) {
    const cur = out.ctx[k];
    if (!cur) {
      out.ctx[k] = sec;
      continue;
    }
    for (let i = 0; i < cur.life.length; i++) cur.life[i]! += sec.life[i] ?? 0;
    const seen = new Set(cur.ring.map((e) => `${e[0]}|${e[1]}`));
    for (const e of sec.ring) if (!seen.has(`${e[0]}|${e[1]}`)) cur.ring.push(e);
    cur.ring.sort(ringOrder);
    if (cur.ring.length > RECORD_RING_HANDS)
      cur.ring.splice(0, cur.ring.length - RECORD_RING_HANDS);
  }
  out.ctx = sortKeys(out.ctx as Record<string, RecordCtxSection>) as OpponentRecordSections['ctx'];
  // bet-read rows
  if (add.br) {
    const rows: RecordBetRows = {
      ...(add.br.o ? { o: add.br.o } : {}),
      ...(add.br.h ? { h: add.br.h.map((x) => x / RECORD_BR_SCALE) } : {}),
    };
    applyRecordBetRows(out, rows);
  }
  // style cells
  if (add.sty)
    for (const [k, cell] of Object.entries(add.sty) as [RecordCtxKey, RecordStyleCell][]) {
      const sty = (out.sty ??= {});
      const cur: RecordStyleCell = (sty[k] ??= {});
      if (cell.a) {
        const a = (cur.a ??= {
          flop: { aggr: 0, passive: 0, raiseOpps: 0, raises: 0 },
          turn: { aggr: 0, passive: 0, raiseOpps: 0, raises: 0 },
          river: { aggr: 0, passive: 0, raiseOpps: 0, raises: 0 },
        });
        for (const st of STREETS) for (const f of AGG_FIELDS) a[st][f] += cell.a[st]?.[f] ?? 0;
      }
      if (cell.z) {
        const z = (cur.z ??= {});
        for (const b of SIZE_BUCKETS) {
          const t = cell.z[b];
          if (!t) continue;
          const c = (z[b] ??= { bets: 0, shown: 0, strong: 0 });
          c.bets += t.bets;
          c.shown += t.shown;
          c.strong += t.strong;
        }
        cur.z = Object.fromEntries(SIZE_BUCKETS.filter((x) => z[x]).map((x) => [x, z[x]!]));
      }
      out.sty = sortKeys(sty as Record<string, RecordStyleCell>) as OpponentRecordSections['sty'];
    }
  // shown-wager cells
  if (add.vsl) {
    const v = (out.vsl ??= {});
    for (const [k, c] of Object.entries(add.vsl)) {
      const cur = (v[k] ??= [0, 0]);
      cur[0] += c[0];
      cur[1] += c[1];
    }
    out.vsl = sortKeys(v);
  }
  // preflop entry counters
  if (recordPfIsCurrent(add.pf))
    for (const [k, cell] of Object.entries(add.pf.ctx) as [RecordCtxKey, RecordPfCell][]) {
      const parsed = parseRecordCtxKey(k);
      if (parsed) applyRecordPf(out, parsed, cell);
    }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// PREFLOP ENTRY COUNTERS (section `pf`, 2026-12-27): all-in by size, limp, call of a raise, per context
// ---------------------------------------------------------------------------------------------------------------
/**
 * WHY A SECTION OF ITS OWN. The readers of the shared record (shared memory swarm, worker shm-read; maniacjam28's
 * all-in / raise frequency reads) need counts the exploit counters do not hold: how often he moves all in by the
 * size of the all-in, how often he limps, how often he calls a raise, how he answers an all-in. They cannot be
 * appended to RECORD_FIELDS: validRecordSections requires life.length === RECORD_FIELDS.length, so one more field
 * would make every stored profile invalid. This section is optional, versioned, and carries the size-band edges it
 * was counted with: a profile without it is valid and reads as "no count"; a section written by another version or
 * with other edges is VALID, is never read and is never written to (kept as found), so a build that changes the
 * counting rule cannot mix two rules in one cell and a rollback cannot destroy the newer build's counts.
 *
 * ONE COUNTING RULE: HorseOpponentJamRate.jamHandIncrements (each player's FIRST voluntary preflop action of the
 * hand; an all-in above the level before it is a raise, at or under it a call). Two counts are added from the same
 * first action: limps (a call where nobody had raised: chances = open) and coldCalls (a call facing a raise that is
 * not all in, blinds included: chances = faced). Public actions only: no card, no stack, no identity.
 */
export const RECORD_PF_VERSION = 1 as const;
/** The size-band edges the cells were counted with (big blinds): a cell is read only under the same edges. */
export const RECORD_PF_EDGES = JAM_SIZE_EDGES_BB.join(',');
export const RECORD_PF_SCALARS = [
  'open',
  'openRaises',
  'limps',
  'faced',
  'reRaises',
  'coldCalls',
] as const;
export const RECORD_PF_BANDED = [
  'openRaiseSizes',
  'openJams',
  'reRaiseSizes',
  'reJams',
  'facedJam',
  'jamCalls',
] as const;
/** One context's counts: `s` in RECORD_PF_SCALARS order; `b` in RECORD_PF_BANDED order, each JAM_SIZE_BANDS long. */
export interface RecordPfCell {
  s: number[];
  b: number[][];
}
export interface RecordPfSection {
  v: number;
  /** the edges the cells were counted with */
  e: string;
  ctx: Partial<Record<RecordCtxKey, RecordPfCell>>;
}
export const emptyRecordPfCell = (): RecordPfCell => ({
  s: RECORD_PF_SCALARS.map(() => 0),
  b: RECORD_PF_BANDED.map(() => new Array<number>(JAM_SIZE_BANDS).fill(0)),
});
/** Is this section the one this build counts and reads (its version and its edges)? */
export const recordPfIsCurrent = (pf: RecordPfSection | undefined): pf is RecordPfSection =>
  !!pf && pf.v === RECORD_PF_VERSION && pf.e === RECORD_PF_EDGES;

function validRecordPfSection(x: unknown): boolean {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
  const pf = x as RecordPfSection;
  if (!Number.isSafeInteger(pf.v) || typeof pf.e !== 'string') return false;
  if (!pf.ctx || typeof pf.ctx !== 'object' || Array.isArray(pf.ctx)) return false;
  // another version or other edges: kept as found, never read (see above); only its outer shape is checked
  if (!recordPfIsCurrent(pf)) return true;
  const int = (n: unknown): boolean => Number.isSafeInteger(n) && (n as number) >= 0;
  for (const [k, c] of Object.entries(pf.ctx)) {
    if (!parseRecordCtxKey(k) || !c || typeof c !== 'object') return false;
    if (!Array.isArray(c.s) || c.s.length !== RECORD_PF_SCALARS.length || !c.s.every(int))
      return false;
    if (!Array.isArray(c.b) || c.b.length !== RECORD_PF_BANDED.length) return false;
    for (const band of c.b)
      if (!Array.isArray(band) || band.length !== JAM_SIZE_BANDS || !band.every(int)) return false;
  }
  return true;
}

const PF_VOLUNTARY = new Set(['fold', 'check', 'call', 'bet', 'raise', 'all_in']);
/** One hand's preflop entry counts per player (public actions; the big blind sizes the all-in bands). */
export function recordPfOfHand(
  actions: ReadonlyArray<{ userId?: string; action: string; amount?: number; stage: string }>,
  bigBlind: number
): Map<string, RecordPfCell> {
  const out = new Map<string, RecordPfCell>();
  const first = new Map<string, string>();
  for (const a of actions) {
    if (a.stage !== 'preflop' || !PF_VOLUNTARY.has(a.action)) continue;
    if (typeof a.userId !== 'string' || !a.userId || first.has(a.userId)) continue;
    first.set(a.userId, a.action);
  }
  for (const [user, inc] of jamHandIncrements(actions, bigBlind)) {
    const cell = emptyRecordPfCell();
    const called = first.get(user) === 'call' || first.get(user) === 'all_in';
    const scalar: Record<(typeof RECORD_PF_SCALARS)[number], number> = {
      open: inc.open,
      openRaises: inc.openRaises,
      limps: inc.open === 1 && inc.openRaises === 0 && called ? 1 : 0,
      faced: inc.faced,
      reRaises: inc.reRaises,
      coldCalls: inc.faced === 1 && inc.reRaises === 0 && called ? 1 : 0,
    };
    RECORD_PF_SCALARS.forEach((f, i) => (cell.s[i] = Math.max(0, Math.round(scalar[f]))));
    RECORD_PF_BANDED.forEach((f, i) => {
      const src = inc[f];
      for (let j = 0; j < JAM_SIZE_BANDS; j++) cell.b[i]![j] = Math.max(0, Math.round(src[j] ?? 0));
    });
    if (cell.s.some((n) => n !== 0) || cell.b.some((band) => band.some((n) => n !== 0)))
      out.set(user, cell);
  }
  return out;
}

/** One hand's preflop entry counts of one player into his context cell (integer sums; canonical key order). */
export function applyRecordPf(
  s: OpponentRecordSections,
  ctx: RecordContext,
  inc: RecordPfCell
): void {
  // a section of another version or other edges is kept as found: this build neither reads nor writes it
  if (s.pf !== undefined && !recordPfIsCurrent(s.pf)) return;
  const pf = (s.pf ??= { v: RECORD_PF_VERSION, e: RECORD_PF_EDGES, ctx: {} });
  const k = recordCtxKey(ctx);
  const cell = (pf.ctx[k] ??= emptyRecordPfCell());
  for (let i = 0; i < cell.s.length; i++) cell.s[i]! += inc.s[i] ?? 0;
  for (let i = 0; i < cell.b.length; i++)
    for (let j = 0; j < JAM_SIZE_BANDS; j++) cell.b[i]![j]! += inc.b[i]?.[j] ?? 0;
  pf.ctx = Object.fromEntries(
    Object.keys(pf.ctx)
      .sort()
      .map((key) => [key, pf.ctx[key as RecordCtxKey]!])
  ) as RecordPfSection['ctx'];
}

/** A cell as the reads of HorseOpponentJamRate take it, with the two added counts. */
export type RecordPfCounters = OpponentJamCounters & { limps: number; coldCalls: number };
function pfCountersOf(cells: readonly RecordPfCell[]): RecordPfCounters | null {
  if (!cells.length) return null;
  const sum = emptyRecordPfCell();
  for (const c of cells) {
    for (let i = 0; i < sum.s.length; i++) sum.s[i]! += c.s[i] ?? 0;
    for (let i = 0; i < sum.b.length; i++)
      for (let j = 0; j < JAM_SIZE_BANDS; j++) sum.b[i]![j]! += c.b[i]?.[j] ?? 0;
  }
  const s = (f: (typeof RECORD_PF_SCALARS)[number]) => sum.s[RECORD_PF_SCALARS.indexOf(f)]!;
  const b = (f: (typeof RECORD_PF_BANDED)[number]) => [...sum.b[RECORD_PF_BANDED.indexOf(f)]!];
  return {
    open: s('open'),
    openRaises: s('openRaises'),
    openRaiseSizes: b('openRaiseSizes'),
    openJams: b('openJams'),
    faced: s('faced'),
    reRaises: s('reRaises'),
    reRaiseSizes: b('reRaiseSizes'),
    reJams: b('reJams'),
    facedJam: b('facedJam'),
    jamCalls: b('jamCalls'),
    limps: s('limps'),
    coldCalls: s('coldCalls'),
  };
}
/**
 * His preflop entry counts for a decision's context, lifetime, across every Horse and table:
 *   x  this exact context (cash | tournament, table size, speed) of this game; null when he has none there
 *   m  every context of this game in the same mode (cash or tournament), all table sizes and speeds
 *   g  every context of this game
 * A reader starts from people's rate and takes these as his own evidence, narrowest first. Null when the record of
 * this game holds no current section (never played, kept before the section existed, another version).
 */
export interface RecordPfRead {
  x: RecordPfCounters | null;
  m: RecordPfCounters | null;
  g: RecordPfCounters | null;
}
export function recordPfForRead(
  s: OpponentRecordSections | undefined,
  ctx: RecordContext
): RecordPfRead | null {
  const pf = s?.pf;
  if (!recordPfIsCurrent(pf)) return null;
  const target = recordCtxKey(ctx);
  const exact: RecordPfCell[] = [];
  const mode: RecordPfCell[] = [];
  const all: RecordPfCell[] = [];
  for (const k of Object.keys(pf.ctx).sort()) {
    const parsed = parseRecordCtxKey(k);
    const cell = pf.ctx[k as RecordCtxKey];
    if (!parsed || !cell) continue;
    all.push(cell);
    if (parsed.mode === ctx.mode) mode.push(cell);
    if (k === target) exact.push(cell);
  }
  if (!all.length) return null;
  return { x: pfCountersOf(exact), m: pfCountersOf(mode), g: pfCountersOf(all) };
}

// ---------------------------------------------------------------------------------------------------------------
// R5: the style section (postflop aggression by street, river size buckets shown / strong)
// ---------------------------------------------------------------------------------------------------------------
const STREETS = ['flop', 'turn', 'river'] as const;
const AGG_FIELDS = ['aggr', 'passive', 'raiseOpps', 'raises'] as const;
const SIZE_BUCKETS: readonly SizeBucket[] = ['small', 'medium', 'large', 'overbet'];

/** One hand's style increments per player (public actions, showdown names only): the style learner's functions. */
export interface RecordStyleHand {
  agg: Map<string, StreetAggression>;
  river: Map<string, { bucket: SizeBucket; shown: boolean; strong: boolean }>;
}
export function recordStyleOfHand(
  actions: ReadonlyArray<{ userId?: string; action: string; amount?: number; stage: string }>,
  showdown: ReadonlyArray<{ userId: string; mucked: boolean; handName: string | null }>
): RecordStyleHand {
  const agg = new Map<string, StreetAggression>();
  for (const [u, inc] of postflopAggressionIncrements(actions)) agg.set(u.toLowerCase(), inc);
  const shownBy = new Map<string, { mucked: boolean; handName: string | null }>();
  for (const sd of showdown) if (sd?.userId) shownBy.set(sd.userId.toLowerCase(), sd);
  const river = new Map<string, { bucket: SizeBucket; shown: boolean; strong: boolean }>();
  for (const [u, frac] of riverFirstBetFractions(actions)) {
    const sd = shownBy.get(u.toLowerCase());
    river.set(u.toLowerCase(), {
      bucket: sizeBucketOf(frac),
      shown: !!sd,
      strong: !!sd && !sd.mucked && STYLE_STRONG_HAND_NAMES.has((sd.handName ?? '').toLowerCase()),
    });
  }
  return { agg, river };
}

/** One hand's style increments of one player into his context cell (integer sums; canonical key order). */
export function applyRecordStyle(
  s: OpponentRecordSections,
  ctx: RecordContext,
  agg: StreetAggression | undefined,
  river: { bucket: SizeBucket; shown: boolean; strong: boolean } | undefined
): void {
  if (!agg && !river) return;
  const k = recordCtxKey(ctx);
  const sty = (s.sty ??= {});
  const cell: RecordStyleCell = (sty[k] ??= {});
  if (agg) {
    const a = (cell.a ??= {
      flop: { aggr: 0, passive: 0, raiseOpps: 0, raises: 0 },
      turn: { aggr: 0, passive: 0, raiseOpps: 0, raises: 0 },
      river: { aggr: 0, passive: 0, raiseOpps: 0, raises: 0 },
    });
    for (const st of STREETS)
      for (const f of AGG_FIELDS) a[st][f] += Math.max(0, Math.round(agg[st]?.[f] ?? 0));
  }
  if (river) {
    const z = (cell.z ??= {});
    const b = (z[river.bucket] ??= { bets: 0, shown: 0, strong: 0 });
    b.bets++;
    if (river.shown) b.shown++;
    if (river.strong) b.strong++;
    cell.z = Object.fromEntries(SIZE_BUCKETS.filter((x) => z[x]).map((x) => [x, z[x]!]));
  }
  s.sty = Object.fromEntries(
    Object.keys(sty)
      .sort()
      .map((key) => [key, sty[key as RecordCtxKey]!])
  ) as OpponentRecordSections['sty'];
}

export function validRecordStyleSection(sty: unknown): boolean {
  if (!sty || typeof sty !== 'object' || Array.isArray(sty)) return false;
  const int = (n: unknown): boolean => Number.isSafeInteger(n) && (n as number) >= 0;
  for (const [k, c] of Object.entries(sty as Record<string, RecordStyleCell>)) {
    if (!parseRecordCtxKey(k) || !c || typeof c !== 'object') return false;
    if (c.a !== undefined)
      for (const st of STREETS)
        if (!c.a?.[st] || !AGG_FIELDS.every((f) => int(c.a![st][f]))) return false;
    if (c.z !== undefined) {
      if (!c.z || typeof c.z !== 'object') return false;
      for (const [b, t] of Object.entries(c.z))
        if (
          !SIZE_BUCKETS.includes(b as SizeBucket) ||
          !t ||
          !int(t.bets) ||
          !int(t.shown) ||
          !int(t.strong)
        )
          return false;
    }
  }
  return true;
}

/** The style read of one opponent for a decision: his cells, borrowed at the measured agreement (counts). */
export interface RecordStyleRead {
  a: StreetAggression | null;
  z: SizeBucketTallies | null;
}
/**
 * His style for this decision's context from his ONE record (every family loaded): his exact context cell at weight
 * 1; his other contexts of this game at the stage-1 measured same-game agreement; his other games at the measured
 * cross-game agreement; a cell of the other mode (cash <-> tournament) at half that (the WIDE prior of SJ14: the
 * mode offset of style is not measured). Aggression borrows at betCheckedTo's agreement (the postflop wager rate),
 * size buckets at riverCall's (the river showdown statistic). No count floor; null when nothing is held.
 */
export function recordStyleForRead(
  rows: Partial<Record<string, OpponentRecordSections | undefined>>,
  ctx: { family: string; mode: RecordMode; size: RecordSize; speed: RecordSpeed },
  rho: {
    rhoContext: { betCheckedTo: number; riverCall: number };
    rhoGame: { betCheckedTo: number; riverCall: number };
  }
): RecordStyleRead {
  const want = recordCtxKey(ctx);
  let a: StreetAggression | null = null;
  let z: SizeBucketTallies | null = null;
  for (const fam of Object.keys(rows).sort()) {
    const sty = rows[fam]?.sty;
    if (!sty) continue;
    for (const k of Object.keys(sty).sort() as RecordCtxKey[]) {
      const c = sty[k]!;
      const pk = parseRecordCtxKey(k);
      if (!pk) continue;
      const same = fam === ctx.family;
      const modeW = pk.mode === ctx.mode ? 1 : 0.5;
      const wa =
        (same ? (k === want ? 1 : rho.rhoContext.betCheckedTo) : rho.rhoGame.betCheckedTo) * modeW;
      const wz =
        (same ? (k === want ? 1 : rho.rhoContext.riverCall) : rho.rhoGame.riverCall) * modeW;
      if (c.a && wa > 0) {
        a ??= {
          flop: { aggr: 0, passive: 0, raiseOpps: 0, raises: 0 },
          turn: { aggr: 0, passive: 0, raiseOpps: 0, raises: 0 },
          river: { aggr: 0, passive: 0, raiseOpps: 0, raises: 0 },
        };
        for (const st of STREETS) for (const f of AGG_FIELDS) a[st][f] += wa * c.a[st][f];
      }
      if (c.z && wz > 0)
        for (const b of SIZE_BUCKETS) {
          const t = c.z[b];
          if (!t) continue;
          z ??= {};
          const o = (z[b] ??= { bets: 0, shown: 0, strong: 0 });
          o.bets += wz * t.bets;
          o.shown += wz * t.shown;
          o.strong += wz * t.strong;
        }
    }
  }
  return { a, z };
}
