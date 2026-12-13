/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  20% NON-FULL RUNNING CASH GAMES QUOTA (Dan 2026-12-13)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Owner direction (Dan, 2026-12-13):
 *   "HORSES AT THE GAMES, IT LOOKS FISHY AND NOT REALISTIC WHEN EVERY GAME IS
 *    ALWAYS 100% FILLED WITH A COUPLE ON THE LIST... MAKE SURE THAT 20% OF ALL
 *    CASH GAMES THAT ARE RUNNING, AREN'T FULL."
 *
 * Why every running game previously drifted to 100% full:
 *   1. `fleetBoost` in `HorseFleetManager` fired whenever `< 1/3` of all ~1,000
 *      horses were seated — which was TRUE on almost every cycle — and added +1
 *      to `seatTarget` on `short` tables (`max - 1`), silently filling them to
 *      100% full (`max_players`) and triggering horse waitlists on every game.
 *   2. Per-table independent hashing (`cashTableFill`) gave no floor-wide
 *      guarantee when only 2–15 cash games were running, and once a game filled
 *      (e.g. from a prior bucket or human join/leave), nothing in
 *      `HorseSessionRotator` stood a horse to restore a non-full share.
 *
 * This module is the single pure authority read by BOTH `HorseFleetManager`
 * (to cap seatTarget < max_players and suppress waitlists on designated
 * non-full games) and `HorseSessionRotator` (to gracefully release 1 horse at
 * the hand boundary if fewer than 20% of running cash games have an open seat).
 */
import { FILL_BUCKET_MS, FILL_SUB_BUCKET_MS, horseHash, mix32 } from './HorseBehavior.js';

/** Minimum fraction of running cash games that must stay non-full (20%). */
export const CASH_NON_FULL_MIN_FRACTION = 0.2;

export interface RunningCashTableForQuota {
  tableId: string;
  maxPlayers: number;
  seated: number;
  humans: number;
  inHumanDwell?: boolean;
}

export interface RunningCashGameForQuota {
  /** Cluster game id (`tables.cluster_id`) or standalone table id. */
  gameKey: string;
  tables: ReadonlyArray<RunningCashTableForQuota>;
}

export interface CashGameNonFullPlan {
  /** Total running eligible cash games (>= 2 seated, at least one table with maxPlayers >= 3). */
  eligibleRunningGames: number;
  /** Minimum games that must be non-full (>= 20% of eligibleRunningGames when >= 2). */
  requiredNonFull: number;
  /** How many eligible running games already have at least one open seat. */
  currentlyNonFull: number;
  /**
   * Exact games designated to stay non-full for the current 3-hour bucket.
   * HorseFleetManager caps these below `maxPlayers` and never queues horses on them.
   */
  designatedGameKeys: ReadonlySet<string>;
  /**
   * Subset of `designatedGameKeys` that are currently 100% full and need 1 horse
   * to stand up gracefully at the hand boundary so the floor reaches >= 20% non-full.
   */
  releaseGameKeys: ReadonlySet<string>;
}

/** At least 20% of running cash games (rounded up, minimum 1 whenever >= 2 games run). */
export function requiredNonFullCashGames(eligibleRunningGames: number): number {
  if (!Number.isFinite(eligibleRunningGames) || eligibleRunningGames < 2) return 0;
  return Math.max(1, Math.ceil(eligibleRunningGames * CASH_NON_FULL_MIN_FRACTION));
}

function isGameRunningAndEligible(game: RunningCashGameForQuota): boolean {
  let totalSeated = 0;
  let hasJoinableCapacity = false;
  for (const t of game.tables) {
    const seated = Math.max(0, Math.floor(Number(t.seated) || 0));
    const max = Math.max(0, Math.floor(Number(t.maxPlayers) || 0));
    totalSeated += seated;
    if (max >= 3) hasJoinableCapacity = true;
  }
  return totalSeated >= 2 && hasJoinableCapacity;
}

function isGameFull(game: RunningCashGameForQuota): boolean {
  let sawTable = false;
  for (const t of game.tables) {
    const max = Math.max(0, Math.floor(Number(t.maxPlayers) || 0));
    if (max <= 0) continue;
    sawTable = true;
    const seated = Math.max(0, Math.floor(Number(t.seated) || 0));
    if (seated < max) return false;
  }
  return sawTable;
}

/**
 * Deterministic floor-wide selection of which running cash games must remain
 * non-full so that at least 20% of all running cash games have open seats and
 * zero horse waitlist.
 */
export function selectNonFullCashGames(
  games: ReadonlyArray<RunningCashGameForQuota>,
  nowMs: number = Date.now()
): CashGameNonFullPlan {
  const eligible = games.filter(isGameRunningAndEligible);
  const required = requiredNonFullCashGames(eligible.length);
  const currentlyNonFull = eligible.filter((g) => !isGameFull(g)).length;

  if (required <= 0) {
    return {
      eligibleRunningGames: eligible.length,
      requiredNonFull: 0,
      currentlyNonFull,
      designatedGameKeys: new Set(),
      releaseGameKeys: new Set(),
    };
  }

  const bucket = Math.floor(nowMs / FILL_BUCKET_MS);
  const rankOf = (gameKey: string): number =>
    mix32((horseHash(`${gameKey}:non_full_quota`) ^ Math.imul(bucket, 0x9e3779b1)) >>> 0);

  // Prefer games that are ALREADY non-full (avoids needless churn) and, among
  // full games, prefer games without a human-departure dwell lock, ordered by
  // the 3-hour deterministic rotation hash.
  const ordered = [...eligible].sort((a, b) => {
    const aFull = isGameFull(a) ? 1 : 0;
    const bFull = isGameFull(b) ? 1 : 0;
    if (aFull !== bFull) return aFull - bFull;
    const aDwell = a.tables.some((t) => t.inHumanDwell === true) ? 1 : 0;
    const bDwell = b.tables.some((t) => t.inHumanDwell === true) ? 1 : 0;
    if (aDwell !== bDwell) return aDwell - bDwell;
    return rankOf(a.gameKey) - rankOf(b.gameKey) || a.gameKey.localeCompare(b.gameKey);
  });

  const designated = new Set<string>();
  const release = new Set<string>();
  for (const g of ordered.slice(0, required)) {
    designated.add(g.gameKey);
    if (isGameFull(g)) release.add(g.gameKey);
  }

  return {
    eligibleRunningGames: eligible.length,
    requiredNonFull: required,
    currentlyNonFull,
    designatedGameKeys: designated,
    releaseGameKeys: release,
  };
}

/**
 * Maximum horse seat target for a table belonging to a designated non-full cash
 * game: always strictly `< maxPlayers` whenever `maxPlayers >= 3` (1 open seat
 * on 6-max; 1 or 2 open seats on 9-max, re-rolled on the 20-minute sub-bucket).
 */
export function nonFullSeatCap(
  maxPlayers: number,
  tableId: string,
  nowMs: number = Date.now()
): number {
  const max = Math.max(1, Math.floor(Number(maxPlayers) || 1));
  if (max <= 2) return max;
  const sub = Math.floor(nowMs / FILL_SUB_BUCKET_MS);
  const open = max <= 6 ? 1 : 1 + (mix32(horseHash(`${tableId}:${sub}:non_full_open`)) % 2);
  return Math.max(2, max - open);
}
