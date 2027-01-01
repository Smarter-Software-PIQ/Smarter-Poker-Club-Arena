/**
 * A SPIN BOARD NO REAL PLAYER ENTERS CAN BE RETIRED (owner, 2026-12-31).
 *
 * Shown a fourteen-day audit of real players in Midway and told that retiring a board reverses his 2026-11-22
 * ruling ("THERE SHOULD BE EVERY OPTION OF SPIN AVAILABLE AS 0 OF 3"), the owner ordered it built: "FULLY BUILD,
 * FIX AND ENHANCE ALL OF THESE". The full catalogue stays the COMPILED behaviour; a board leaves it only when its
 * own setting is published.
 *
 * WHY THERE WAS NO WAY TO RETIRE ONE. The house Spin board is a cross product generated in code (two speeds, four
 * games, eight buy-ins: 64 boards), and ensureBoardOpen has one rule: a board in the list with no joinable
 * REGISTERING game is opened. Nothing read demand, and the only way to take a board off the list was to delete it
 * from the code. That would have stopped the re-post and left the board that was already open sitting at 0/3 for
 * ever: an empty seat-first board is deliberately never cancelled (emptyPastStartEvent.ts), the 3:00 AM close
 * parks an unused board instead of closing it, and the unfilled-Spin expiry only acts on a board holding a seat.
 *
 * WHAT THIS FILE DECIDES (pure; TournamentRecurringService.checkAndLaunchSpins does the reads and the one call):
 *
 *  1. WHICH BOARDS ARE RETIRED. One live setting per house board, `spinBoard.retired.<speed>.<game>.<buyIn>`
 *     (engine/runtimeSettings/registry.ts, read every 30 s, no cutover), 0 or 1, compiled 0. With nothing
 *     published no board is retired and every function here answers what the engine did before this file existed.
 *  2. A RETIRED BOARD IS NEVER RE-POSTED and never given an opening Horse (spinConfigsStillOffered and the name set
 *     passed to ensureBoardOpen).
 *  3. A RETIRED BOARD THAT IS ALREADY OPEN (retiredOpenBoardAction):
 *       - nobody on it (a COMPLETE seat read found no live seat and the row counts no player): closed through
 *         atomic_cancel_tournament, the platform's own cancellation door. It writes the receipt and closes the
 *         table; there is no entry, so no chip moves.
 *       - anybody on it, Horse or person alike (CLAUDE.md 10.5: the rule reads a seat count and never who holds
 *         the seat): LEFT TO FINISH. The seat-first ladder fills it exactly as it fills any board, it deals, it
 *         pays, and it is simply not opened again. Chosen over cancel-and-refund because it cannot strand a buy-in
 *         and takes nothing away from a player who has just sat down: every exit that board already had still
 *         applies (the ladder, the 3:00 AM lobby close and fn_spin_expire_unfilled, each of which refunds through
 *         the same door).
 *       - a seat count that could not be read, a private held copy, a satellite feeder, a started game: never
 *         closed (CLAUDE.md 10.86: could-not-tell is not empty).
 *     If a person sits between the read and the close, the door that closes the board is the one that refunds:
 *     atomic_cancel_tournament returns every entry in full, once, and a second call on a cancelled game returns the
 *     recorded receipt.
 *
 * SCOPE. The house (Midway) board only. An activated owner's board is still the full list under its stake cap:
 * the measurement behind a retirement is the house's players, not theirs.
 *
 * This is not a sweep or a repair (CLAUDE.md 10.12): nothing here corrects a wrong outcome. Closing an empty
 * retired board is the retirement itself, decided from the board's current row on each board tick until it is done.
 */

/** The board speeds, games and buy-ins the house Spin board is generated from (TournamentRecurringService). */
export const SPIN_BOARD_SPEED_KEYS = ['turbo', 'deep'] as const;
export const SPIN_BOARD_VARIANT_KEYS = ['nlh', 'plo4', 'plo5', 'plo6'] as const;
/** Every price point the spin board is open at. Whole chips, from the ladder. */
export const SPIN_BOARD_BUYIN_LADDER = [1, 2, 3, 5, 10, 20, 50, 100] as const;

export type SpinBoardSpeedKey = (typeof SPIN_BOARD_SPEED_KEYS)[number];

export const SPIN_BOARD_RETIRED_SETTING_PREFIX = 'spinBoard.retired.' as const;
/** Ships off for every board: nothing is retired until a setting is published as 1. */
export const SPIN_BOARD_RETIRED_COMPILED = 0 as const;

/** `turbo.nlh.50`: the part of the setting key that names one board. */
export function spinBoardRetirementSlug(speed: string, variant: string, buyIn: number): string {
  return `${speed}.${String(variant).toLowerCase()}.${buyIn}`;
}

/** Every board slug, in catalogue order (speed, then game, then buy-in). */
export const SPIN_BOARD_RETIREMENT_SLUGS: readonly string[] = Object.freeze(
  SPIN_BOARD_SPEED_KEYS.flatMap((speed) =>
    SPIN_BOARD_VARIANT_KEYS.flatMap((variant) =>
      SPIN_BOARD_BUYIN_LADDER.map((buyIn) => spinBoardRetirementSlug(speed, variant, buyIn))
    )
  )
);

const NO_SLUGS: ReadonlySet<string> = Object.freeze(new Set<string>());

/**
 * The board slugs a settings snapshot retires: exactly the ones whose setting is 1. A missing snapshot, a missing
 * key or any other value retires nothing. Returns the same empty set every time nothing is retired.
 */
export function retiredSpinBoardSlugs(
  snapshot: { values?: Readonly<Record<string, number>> } | null | undefined
): ReadonlySet<string> {
  const v = snapshot?.values;
  if (!v) return NO_SLUGS;
  let out: Set<string> | undefined;
  for (const slug of SPIN_BOARD_RETIREMENT_SLUGS)
    if (v[SPIN_BOARD_RETIRED_SETTING_PREFIX + slug] === 1) (out ??= new Set()).add(slug);
  return out ?? NO_SLUGS;
}

/** What the filter reads of a board config. */
export interface RetirableSpinConfig {
  name: string;
  /** spinBoardRetirementSlug of the board; a config without one can never be retired. */
  retirementSlug?: string;
}

/**
 * The configs still posted. With nothing retired the SAME array is returned, so the compiled engine passes
 * ensureBoardOpen exactly what it passed before.
 */
export function spinConfigsStillOffered<T extends RetirableSpinConfig>(
  configs: T[],
  retired: ReadonlySet<string>
): T[] {
  if (retired.size === 0) return configs;
  return configs.filter((c) => !(c.retirementSlug && retired.has(c.retirementSlug)));
}

/** The names of the retired configs: how an open board is matched to its retired config. */
export function retiredSpinBoardNames<T extends RetirableSpinConfig>(
  configs: readonly T[],
  retired: ReadonlySet<string>
): ReadonlySet<string> {
  if (retired.size === 0) return NO_SLUGS;
  const names = new Set<string>();
  for (const c of configs)
    if (c.retirementSlug && retired.has(c.retirementSlug)) names.add(String(c.name));
  return names;
}

/** What is known of one open board whose config is retired. */
export interface RetiredOpenBoard {
  status?: unknown;
  started_at?: unknown;
  tournament_type?: unknown;
  satellite_target_id?: unknown;
  satellite_target?: unknown;
  current_players?: unknown;
  /** A private held copy of the board (privateGameHolds.ts): it belongs to its inviter. */
  isPrivateHold: boolean;
  /** Live seats from a COMPLETE read; null or undefined when the count could not be read. */
  liveSeats: number | null | undefined;
}

export type RetiredOpenBoardAction =
  /** Nobody is on it: close it through the cancellation door. */
  | 'close_empty'
  /** Somebody is on it: it fills, deals and pays as any board does, and is not opened again. */
  | 'leave_to_finish'
  /** Could not tell, or not an open-board Spin lobby: do nothing. */
  | 'leave_unknown';

/**
 * The one decision for an open board whose config is retired. It never reads who holds a seat: a Horse's seat and a
 * person's seat keep the board alive identically.
 */
export function retiredOpenBoardAction(board: RetiredOpenBoard): RetiredOpenBoardAction {
  if (board.status !== 'REGISTERING' || board.started_at != null) return 'leave_unknown';
  if (board.tournament_type !== 'SPIN') return 'leave_unknown';
  if (board.satellite_target_id != null || board.satellite_target != null) return 'leave_unknown';
  if (board.isPrivateHold) return 'leave_unknown';
  const seats = board.liveSeats;
  if (typeof seats !== 'number' || !Number.isFinite(seats) || seats < 0) return 'leave_unknown';
  const players = board.current_players;
  if (typeof players !== 'number' || !Number.isFinite(players) || players < 0)
    return 'leave_unknown';
  if (seats > 0 || players > 0) return 'leave_to_finish';
  return 'close_empty';
}

/** At most this many empty retired boards are closed per board tick, so a tick stays short. */
export const RETIRED_BOARD_CLOSES_PER_TICK = 2;
/** After a close is refused for any reason but a busy lane, that board is not asked again for this long. */
export const RETIRED_BOARD_CLOSE_BACKOFF_MS = 10 * 60 * 1000;
