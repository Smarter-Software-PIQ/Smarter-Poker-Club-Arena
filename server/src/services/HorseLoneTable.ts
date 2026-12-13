/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  NO LONE HORSE (CLAUDE.md 10.5, 2026-09-05)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Measured on production at 15:22 CDT: of 140 live cash-cluster tables, 47
 * held EXACTLY ONE horse (46 of them the only table of their game), seated for
 * 253 minutes on average, 39 of them with no hand dealt in thirty minutes. 26
 * more held two. The lobby therefore showed dozens of games with "1" player
 * where nothing was happening.
 *
 * Two mechanisms produced it, and neither was a rule anybody wrote down:
 *
 *  - the fleet's vibe target (`occupancyTargetFor`) can be 1 for a sparse
 *    table, and the 1-2 per cycle trickle can leave a table at 1. Once the
 *    target is met the fleet adds nobody, so the table sits at one forever;
 *  - the rotator's population floor (`tableSeats.length < 4 -> continue`)
 *    skips any table that would go to zero, so the lone horse is never stood.
 *
 * A lone player cannot deal a hand. A human alone at a table nobody has joined
 * for ten minutes leaves; the game goes dormant (OPORD 18.4) and its Main 1
 * stays open with 0, which is the designed state. Under 10.5 the fleet is the
 * horse's input device and may decide exactly what a human would decide - and
 * the OPORD asks the same of humans at the door (a one-buyer opening hold
 * waits for a partner; no ghost table).
 *
 * This file is the DECISION half, pure so it can be tested. The wiring is in
 * HorseFleetManager (seeding) and HorseSessionRotator (standing), and both go
 * through the doors a human uses: atomic_table_buyin and engine.leaveTable().
 */

/** A table needs this many to deal. Below it, it is a ghost table. */
export const DEALABLE_MINIMUM = 2;

/**
 * How long a horse sits alone at a cluster table with no hand dealt before it
 * leaves. Ten minutes is what a person gives an empty table before racking up:
 * long enough that a partner arriving from the lobby or a must-move finds them
 * still there, short enough that the lobby does not show a "1" for an hour.
 */
export const LONE_TABLE_MINUTES = 10;

/**
 * An `opening` feeder is being filled by the fleet on purpose; the controller
 * promotes it at two seated and abandons an empty one at six minutes (raised
 * from three on 2026-09-05 - three was shorter than one worst-case fleet
 * cycle, so the feeder was closed before the fleet could fill it). A horse
 * alone on one younger than this is waiting for a partner the fleet is about
 * to seat, not sitting at a dead table.
 *
 * This grace stays at THREE and is not the abandon window. It answers a
 * different question - how long a horse that already sat waits alone before
 * standing - and a horse seated on a feeder is exactly what stops the
 * controller abandoning it, so tying the two together would be circular.
 */
export const OPENING_FEEDER_GRACE_MINUTES = 3;

/**
 * A GAME IS NOT BROKEN RIGHT AWAY AFTER A HUMAN LEAVES (Dan 2026-11-11, and
 * 2026-11-29: "NOT A FLAT, A MINIMUM... IT SHOULD VARY FROM 30 MINUTES TO AN
 * HOUR"). A lone horse at a table a playing human left inside the table's
 * human-departure dwell stays seated, so the game is still there to rejoin
 * and the fleet has time to refill it. Callers pass the table's own
 * deterministic 30-60 minute dwell (HorseUnionCashPlan); the default is the
 * owner's minimum, never less.
 */
export const HUMAN_DEPARTURE_DEFAULT_DWELL_MINUTES = 30;

export interface SeedPlan {
  /** The table belongs to a must-move game (`tables.cluster_id` set). */
  clusterTable: boolean;
  /** Occupied seats plus pending arrivals (a planned arrival holds its seat). */
  currentCount: number;
  /** What the trickle / vibe / budget arithmetic wants to seat this cycle. */
  seatsNeeded: number;
  /** The most the target and the per-table cap allow this cycle. */
  seatsAllowed: number;
}

/**
 * THE SEEDING FLOOR. A cluster table at 0 or 1 is brought to DEALABLE_MINIMUM
 * this cycle if the cap allows it, whatever the trickle said - the same rule
 * the opening feeder already had, applied to every cluster table. A table
 * already at two or more keeps its trickle; a non-cluster table is untouched.
 * Never exceeds `seatsAllowed`, so a cap of one is still a cap of one (and the
 * refusal below then keeps the single seat empty).
 */
export function seatsToDealable(plan: SeedPlan): number {
  if (!plan.clusterTable) return plan.seatsNeeded;
  if (plan.currentCount >= DEALABLE_MINIMUM) return plan.seatsNeeded;
  const toDealable = Math.min(plan.seatsAllowed, DEALABLE_MINIMUM - plan.currentCount);
  return Math.max(plan.seatsNeeded, toDealable);
}

export interface LoneSeatAsk {
  clusterTable: boolean;
  /** Occupied seats plus pending arrivals at the moment of seating. */
  currentCount: number;
  /** Horses that passed the sit verdict for this table this cycle. */
  sittable: number;
}

/**
 * THE REFUSAL. An EMPTY cluster table is seated to two or not at all: one
 * horse alone on it could not deal, and would sit there as the "1" the lobby
 * showed for 253 minutes. A table already holding one (or with a partner
 * pending) is a different case - one more makes it dealable, so it is seated.
 */
export function refusesLoneSeat(ask: LoneSeatAsk): boolean {
  return ask.clusterTable && ask.currentCount === 0 && ask.sittable < DEALABLE_MINIMUM;
}

export interface LoneStandSituation {
  clusterTable: boolean;
  /** Open seats at the table right now, the horse included. */
  seatedCount: number;
  /** Somebody at the table is a person - then the horse is their opponent. */
  humanPresent: boolean;
  /** A must-move / seat-change INTO this table is pending - a partner is coming. */
  inboundPending: boolean;
  lifecycle: string | null | undefined;
  /** Minutes since the table row was created. */
  tableAgeMinutes: number;
  /** Minutes since this horse sat down here. */
  minutesSeated: number;
  /** Minutes since the last hand recorded at this table; null when none was. */
  minutesSinceLastHand: number | null;
  /** Minutes since a playing human was last seen here; null when never seen. */
  minutesSinceHumanLeft?: number | null;
  /** This table's human-departure dwell in minutes (30-60); default 30. */
  humanLeftDwellMinutes?: number;
}

export type LoneStandVerdict =
  | 'stand'
  | 'not_cluster'
  | 'not_alone'
  | 'human_present'
  | 'human_recently_left'
  | 'partner_inbound'
  | 'opening_grace'
  | 'too_soon'
  | 'hand_dealt_recently';

/**
 * THE STAND. A horse that has been the only player at a cluster table for
 * LONE_TABLE_MINUTES with no hand dealt in that time gets up, through the same
 * door a human uses. The population floor in the rotator does NOT veto this:
 * a table at one is already below any floor, and going to zero makes the game
 * dormant, which is the designed state.
 *
 * The exemptions are the ones a person would also honour: an opponent is
 * seated (then you are their game), a partner is on the way (a pending move
 * into the table), or the table only just opened and the fleet is filling it.
 */
export function loneStandVerdict(s: LoneStandSituation): LoneStandVerdict {
  if (!s.clusterTable) return 'not_cluster';
  if (s.seatedCount !== 1) return 'not_alone';
  if (s.humanPresent) return 'human_present';
  if (
    s.minutesSinceHumanLeft != null &&
    s.minutesSinceHumanLeft >= 0 &&
    s.minutesSinceHumanLeft < (s.humanLeftDwellMinutes ?? HUMAN_DEPARTURE_DEFAULT_DWELL_MINUTES)
  ) {
    return 'human_recently_left';
  }
  if (s.inboundPending) return 'partner_inbound';
  if (s.lifecycle === 'opening' && s.tableAgeMinutes < OPENING_FEEDER_GRACE_MINUTES) {
    return 'opening_grace';
  }
  if (s.minutesSeated < LONE_TABLE_MINUTES) return 'too_soon';
  if (s.minutesSinceLastHand !== null && s.minutesSinceLastHand < LONE_TABLE_MINUTES) {
    return 'hand_dealt_recently';
  }
  return 'stand';
}

/**
 * A FULLER TABLE FILLS FIRST (Dan 2026-10-23, PLO). The comparator the fleet's
 * seeding walk uses inside one rank: the table with more seated players sorts
 * first, so a scarce pool tops up games that are already running before it
 * starts another, and the lobby shows a few full games rather than many thin
 * ones. Negative when `aSeated` should come first. Non-finite counts read as
 * zero so an unreadable count never jumps the queue.
 */
export function fillFirstRank(aSeated: number, bSeated: number): number {
  const a = Number.isFinite(aSeated) ? aSeated : 0;
  const b = Number.isFinite(bSeated) ? bSeated : 0;
  return b - a;
}

/**
 * MINIMUM DELAY BEFORE A HORSE JOINS A NEW TABLE AFTER A HUMAN SITS DOWN
 * (Dan 2026-12-13):
 *   "INSIDE THE POKER ARENA, WHEN YOU SIT DOWN AT A NEW TABLE, A HORSE JOINS
 *    WAY TO FAST, IT SHOULD TAKE A MINIMUM OF 40 SECONDS FOR A PLAYER TO JOIN."
 *
 * Why this exists:
 *   1. PR #12831 (2026-12-06) wired event-driven lone-human rescue with a
 *      300ms debounce (`LONE_HUMAN_RESCUE_DEBOUNCE_MS = 300`), seating a horse
 *      0.3 seconds after a person sat down at a dormant/empty cash table.
 *   2. Even without the 300ms rescue timer, the periodic 30-second fleet
 *      seeding cycle (`seedTables`) and waitlist offer claimer
 *      (`claimOfferedSeats`) never checked `table_seats.joined_at`, so a human
 *      sitting 2 seconds before a cycle tick still got a horse in 2 seconds.
 *
 * One pure rule governs EVERY cash-table horse entry path (`rescueLoneHumanOnArrival`,
 * `performLoneHumanRescue`, `seedTables`, and `claimOfferedSeats`):
 *   - Whenever a table holds >= 1 human and 0 horses (a fresh/dormant table
 *     awaiting its first horse), NO horse may join until at least
 *     `NEW_TABLE_HUMAN_MIN_JOIN_DELAY_MS` (40,000 ms) — plus a deterministic
 *     per-sitting jitter in `[0, NEW_TABLE_HUMAN_JOIN_JITTER_MS)` (0–35 s) so
 *     arrivals read naturally instead of landing on a robotic 40.000s bell —
 *     has elapsed since the earliest seated human's `joined_at`.
 *   - Every path computes the exact same release instant from
 *     `(tableId, earliestHumanJoinedAtMs)`, so neither the rescue timer nor
 *     the periodic cycle nor a seat offer can race ahead of it.
 */
export const NEW_TABLE_HUMAN_MIN_JOIN_DELAY_MS = 40_000;
/**
 * Natural organic spread above the 40-second floor (`[40 s, 75 s)`).
 * Right-skewed via `u^1.35` so median arrival sits near ~51 s while avoiding a
 * narrow robotic 15-second arrival band across multi-table sessions.
 */
export const NEW_TABLE_HUMAN_JOIN_JITTER_MS = 35_000;
/**
 * After Horse #1 arrives at a newly human-opened table, Horses #2, #3, ...
 * trickle in one at a time during the first 5 minutes instead of bursting in
 * on a single seeding cycle.
 */
export const NEW_TABLE_RAMP_WINDOW_MS = 300_000;
export const NEW_TABLE_SUBSEQUENT_HORSE_MIN_GAP_MS = 25_000;
export const NEW_TABLE_SUBSEQUENT_HORSE_JITTER_MS = 20_000;

/**
 * REALISTIC SIT-DOWN + BUY-IN PACING (Dan 2026-12-13):
 *   "YOU SHOULD NEVER GET TWO PLAYERS SNAPPED INTO THE TABLE. ALSO, THEY NEED
 *    TO 'SIT DOWN' AND BUY IN, THAT TAKES A FEW SECONDS... IT SHOULD NEVER BE
 *    INSTANT THE WAY IT WAS."
 *
 * Every cash seating path (`performLoneHumanRescue`, `claimOfferedSeats`,
 * `seedTables`) seats at most ONE horse per cycle onto any table with a human,
 * and shows the horse's avatar sitting down as "Buying In" (`SeatArrivalDisplay`
 * `hold`) for 4–9 seconds before committing `atomic_table_buyin` and waking the
 * table to deal.
 */
export const MAX_HORSES_PER_HUMAN_TABLE_PER_CYCLE = 1;
export const HORSE_SIT_DOWN_BUYIN_MIN_MS = 4_000;
export const HORSE_SIT_DOWN_BUYIN_JITTER_MS = 5_000;

/**
 * Deterministic sit-down -> buy-in delay in `[4_000, 9_000)` ms so a horse
 * joining a human's table sits down visibly as "Buying In" for a few seconds
 * before chips commit and dealing begins.
 */
export function horseSitDownBuyInDelayMs(
  tableId: string,
  horseId: string,
  nowMs: number = Date.now()
): number {
  const bucket = Number.isFinite(nowMs) ? Math.floor(nowMs / 10_000) : 0;
  const jitter =
    fnv1a32(`${tableId}|${horseId}|sit-down-buyin|${bucket}`) % HORSE_SIT_DOWN_BUYIN_JITTER_MS;
  return HORSE_SIT_DOWN_BUYIN_MIN_MS + jitter;
}

function fnv1a32(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Deterministic target join delay in `[40_000, 75_000)` ms for a human sitting
 * down at a new table. Strictly `>= NEW_TABLE_HUMAN_MIN_JOIN_DELAY_MS` always.
 */
export function newTableHorseJoinTargetDelayMs(tableId: string, anchorSeatedAtMs: number): number {
  const bucket = Number.isFinite(anchorSeatedAtMs) ? Math.floor(anchorSeatedAtMs / 1000) : 0;
  const u = (fnv1a32(`${tableId}|new-table-join|${bucket}`) % 10_000) / 10_000;
  const jitter = Math.floor(Math.pow(u, 1.35) * NEW_TABLE_HUMAN_JOIN_JITTER_MS);
  return NEW_TABLE_HUMAN_MIN_JOIN_DELAY_MS + jitter;
}

/**
 * Deterministic stagger gap in `[25_000, 45_000)` ms between subsequent horses
 * arriving during a newly human-opened table's initial ramp window.
 */
export function newTableSubsequentHorseGapTargetMs(
  tableId: string,
  horseCount: number,
  latestHorseJoinedAtMs: number
): number {
  const bucket = Number.isFinite(latestHorseJoinedAtMs)
    ? Math.floor(latestHorseJoinedAtMs / 1000)
    : 0;
  const staggerJitter =
    fnv1a32(`${tableId}|new-table-stagger|${horseCount}|${bucket}`) %
    NEW_TABLE_SUBSEQUENT_HORSE_JITTER_MS;
  return NEW_TABLE_SUBSEQUENT_HORSE_MIN_GAP_MS + staggerJitter;
}

export interface NewTableHorseJoinCheck {
  tableId: string;
  seats: ReadonlyArray<{ user_id: string; joined_at?: string | null }>;
  horseIdSet: ReadonlySet<string>;
  nowMs: number;
  /** In-memory first-seen fallback used ONLY if no seated human carries a valid `joined_at`. */
  fallbackSeatedAtMs?: number | null;
  /** In-memory timestamp of the most recent horse buy-in committed to this table in this process. */
  recentHorseSeatedAtMs?: number | null;
}

/** Returns earliest valid human `joined_at` ms (or finite fallback), else `null`. */
export function earliestHumanSeatAnchorMs(
  seats: ReadonlyArray<{ user_id: string; joined_at?: string | null }>,
  horseIdSet: ReadonlySet<string>,
  fallbackSeatedAtMs?: number | null
): number | null {
  let earliest = Number.POSITIVE_INFINITY;
  for (const seat of seats) {
    const uid = String(seat.user_id ?? '');
    if (!uid || horseIdSet.has(uid)) continue;
    if (seat.joined_at) {
      const parsed = Date.parse(String(seat.joined_at));
      if (Number.isFinite(parsed) && parsed < earliest) earliest = parsed;
    }
  }
  if (Number.isFinite(earliest)) return earliest;
  return typeof fallbackSeatedAtMs === 'number' && Number.isFinite(fallbackSeatedAtMs)
    ? fallbackSeatedAtMs
    : null;
}

/**
 * Returns remaining milliseconds that horses MUST wait before joining `tableId`,
 * or `0` when a horse is eligible to join now.
 *
 * - `0` when no humans are seated (empty or horse-only table).
 * - `0` when at least one horse is already seated (table already has horses).
 * - When humans >= 1 and horses === 0:
 *     - Anchors on the earliest valid human `joined_at` (or `fallbackSeatedAtMs`).
 *     - If neither is finite (unknown arrival time), fails closed with
 *       `NEW_TABLE_HUMAN_MIN_JOIN_DELAY_MS` — never admits instantaneously.
 *     - If clock skew makes `elapsed < 0`, bounds remaining wait to
 *       `targetDelayMs` (40–75 s) so skew never strands a table.
 */
export function newTableHorseJoinRemainingMs(check: NewTableHorseJoinCheck): number {
  let humanCount = 0;
  let horseCount = 0;
  let earliestHumanJoinedAtMs = Number.POSITIVE_INFINITY;

  for (const seat of check.seats) {
    const uid = String(seat.user_id ?? '');
    if (!uid) continue;
    if (check.horseIdSet.has(uid)) {
      horseCount++;
    } else {
      humanCount++;
      if (seat.joined_at) {
        const parsed = Date.parse(String(seat.joined_at));
        if (Number.isFinite(parsed) && parsed < earliestHumanJoinedAtMs) {
          earliestHumanJoinedAtMs = parsed;
        }
      }
    }
  }

  if (humanCount === 0 || horseCount > 0) return 0;

  const anchorMs = Number.isFinite(earliestHumanJoinedAtMs)
    ? earliestHumanJoinedAtMs
    : typeof check.fallbackSeatedAtMs === 'number' && Number.isFinite(check.fallbackSeatedAtMs)
      ? check.fallbackSeatedAtMs
      : NaN;

  if (!Number.isFinite(anchorMs)) {
    return NEW_TABLE_HUMAN_MIN_JOIN_DELAY_MS;
  }

  const targetDelayMs = newTableHorseJoinTargetDelayMs(check.tableId, anchorMs);
  const elapsedMs = check.nowMs - anchorMs;
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) {
    return targetDelayMs;
  }
  return elapsedMs >= targetDelayMs ? 0 : targetDelayMs - elapsedMs;
}

export interface NewTableSubsequentHorsePace {
  /** True while the table is in its 5-minute post-human opening ramp (`humans >= 1 && horses >= 1`). */
  inRamp: boolean;
  /** Remaining ms before the next horse may join during the opening ramp (0 when eligible). */
  remainingMs: number;
}

/**
 * Stagger pacing for Horses #2, #3, ... joining a newly human-opened cash table.
 * Prevents a burst of 3–6 horses all landing in a single 30 s seeding cycle right
 * after Horse #1 arrives, even when DB hourly table pacing is disabled or absent.
 */
export function newTableSubsequentHorseRemainingMs(
  check: NewTableHorseJoinCheck
): NewTableSubsequentHorsePace {
  let humanCount = 0;
  let horseCount = 0;
  let earliestHumanJoinedAtMs = Number.POSITIVE_INFINITY;
  let earliestHorseJoinedAtMs = Number.POSITIVE_INFINITY;
  let latestHorseJoinedAtMs = Number.NEGATIVE_INFINITY;

  for (const seat of check.seats) {
    const uid = String(seat.user_id ?? '');
    if (!uid) continue;
    if (check.horseIdSet.has(uid)) {
      horseCount++;
      if (seat.joined_at) {
        const parsed = Date.parse(String(seat.joined_at));
        if (Number.isFinite(parsed)) {
          if (parsed < earliestHorseJoinedAtMs) earliestHorseJoinedAtMs = parsed;
          if (parsed > latestHorseJoinedAtMs) latestHorseJoinedAtMs = parsed;
        }
      }
    } else {
      humanCount++;
      if (seat.joined_at) {
        const parsed = Date.parse(String(seat.joined_at));
        if (Number.isFinite(parsed) && parsed < earliestHumanJoinedAtMs) {
          earliestHumanJoinedAtMs = parsed;
        }
      }
    }
  }

  if (humanCount === 0 || horseCount === 0) {
    return { inRamp: false, remainingMs: 0 };
  }

  const humanAnchorMs = Number.isFinite(earliestHumanJoinedAtMs)
    ? earliestHumanJoinedAtMs
    : typeof check.fallbackSeatedAtMs === 'number' && Number.isFinite(check.fallbackSeatedAtMs)
      ? check.fallbackSeatedAtMs
      : NaN;

  if (!Number.isFinite(humanAnchorMs)) {
    return { inRamp: false, remainingMs: 0 };
  }

  // An established running table that already had horses BEFORE the first human
  // arrived is NOT a newly human-opened table and must not enter opening ramp.
  if (Number.isFinite(earliestHorseJoinedAtMs) && earliestHorseJoinedAtMs < humanAnchorMs) {
    return { inRamp: false, remainingMs: 0 };
  }

  const sinceFirstHumanMs = check.nowMs - humanAnchorMs;
  if (!Number.isFinite(sinceFirstHumanMs) || sinceFirstHumanMs >= NEW_TABLE_RAMP_WINDOW_MS) {
    return { inRamp: false, remainingMs: 0 };
  }

  const recentHorseMs =
    typeof check.recentHorseSeatedAtMs === 'number' && Number.isFinite(check.recentHorseSeatedAtMs)
      ? check.recentHorseSeatedAtMs
      : Number.NEGATIVE_INFINITY;
  const effectiveLatestHorseMs = Math.max(latestHorseJoinedAtMs, recentHorseMs);

  // Fail closed during the opening ramp if no horse join timestamp is readable:
  // never burst additional horses when a row omitted `joined_at`.
  if (!Number.isFinite(effectiveLatestHorseMs)) {
    return { inRamp: true, remainingMs: NEW_TABLE_SUBSEQUENT_HORSE_MIN_GAP_MS };
  }

  const targetGapMs = newTableSubsequentHorseGapTargetMs(
    check.tableId,
    horseCount,
    effectiveLatestHorseMs
  );
  const sinceLastHorseMs = check.nowMs - effectiveLatestHorseMs;
  if (!Number.isFinite(sinceLastHorseMs) || sinceLastHorseMs < 0) {
    return { inRamp: true, remainingMs: targetGapMs };
  }
  return {
    inRamp: true,
    remainingMs: sinceLastHorseMs >= targetGapMs ? 0 : targetGapMs - sinceLastHorseMs,
  };
}

/**
 * SYNCHRONOUS CLUSTER SEAT-MOVE GUARD FOR NEW HUMAN TABLES (2026-12-13).
 *
 * A newly human-opened cash table holding a mandatory >= 40s first-horse delay
 * or opening-ramp stagger must not be bypassed by a cluster `balance` or
 * `seat_change` move transferring a horse in from another table.
 *
 * - Humans are NEVER delayed.
 * - `must_move`, `break`, and linked swaps (`swap_move_id != null`) are NEVER
 *   delayed, preserving feeder promotion, table breaks, and seat swaps.
 * - Bounded in-memory table-hold map (max 5,000 entries) published by
 *   `HorseFleetManager` and read synchronously by `ServerTableEngineBase.isSeatMoveRunnableNow`.
 */
const MAX_NEW_HUMAN_TABLE_HOLDS = 5_000;
let activeHorseIds: ReadonlySet<string> = new Set();
const newHumanTableHolds = new Map<string, number>();

export function publishActiveHorseIds(ids: ReadonlySet<string>): void {
  activeHorseIds = new Set(ids);
}

export function recordNewHumanTableHold(tableId: string, holdUntilMs: number): void {
  if (!tableId || !Number.isFinite(holdUntilMs)) return;
  const key = String(tableId);
  const prev = newHumanTableHolds.get(key) ?? 0;
  if (holdUntilMs <= prev) return;
  if (!newHumanTableHolds.has(key) && newHumanTableHolds.size >= MAX_NEW_HUMAN_TABLE_HOLDS) {
    const oldest = newHumanTableHolds.keys().next().value;
    if (oldest !== undefined) newHumanTableHolds.delete(oldest);
  }
  newHumanTableHolds.set(key, holdUntilMs);
}

export function clearNewHumanTableHold(tableId: string): void {
  if (!tableId) return;
  newHumanTableHolds.delete(String(tableId));
}

export function pruneNewHumanTableHolds(nowMs: number = Date.now()): void {
  for (const [tableId, holdUntilMs] of newHumanTableHolds.entries()) {
    if (!Number.isFinite(holdUntilMs) || holdUntilMs <= nowMs) {
      newHumanTableHolds.delete(tableId);
    }
  }
}

export function seatMoveWaitsForNewHumanTable(
  move: {
    player_id: string;
    to_table_id: string;
    reason?: string | null;
    swap_move_id?: string | null;
  },
  nowMs: number = Date.now()
): boolean {
  if (move.swap_move_id != null) return false;
  if (move.reason !== 'balance' && move.reason !== 'seat_change') return false;
  if (!activeHorseIds.has(String(move.player_id))) return false;
  const destId = String(move.to_table_id);
  const holdUntilMs = newHumanTableHolds.get(destId);
  if (holdUntilMs === undefined) return false;
  if (!Number.isFinite(holdUntilMs) || holdUntilMs <= nowMs) {
    newHumanTableHolds.delete(destId);
    return false;
  }
  return true;
}

export function resetNewHumanTableHoldsForTest(): void {
  activeHorseIds = new Set();
  newHumanTableHolds.clear();
}
