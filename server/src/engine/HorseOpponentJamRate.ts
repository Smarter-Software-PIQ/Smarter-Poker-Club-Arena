/**
 * HOW OFTEN THIS OPPONENT MOVES ALL IN OR RAISES BEFORE THE FLOP (shared, game-neutral; PLO/NLH lane worker
 * maniacjam28, 2026-12-27). Root cause:
 * docs/horse-root-causes.d/a-player-who-moves-all-in-every-hand-was-priced-like-everyone-else.md.
 *
 * The owner's order of 2026-10-22, for all games: a player who moves all in (or pots and raises) every hand is
 * recognised in real time, called lighter, and never raised into with the intention of folding. The layer built for it
 * reads a raise WIDTH from the decayed exploit counters behind engagement lines (and, in no-limit hold'em, behind a
 * gate of 15 decayed hands), so a short heads-up match ends before it speaks. This module is the missing measurement:
 * his own count of all-ins and raises over his chances, readable from the first counted event, with no hand floor.
 *
 * THE RECORD (public actions only). HorseMind keeps one row per (scope, player) beside the exploit counters, in the
 * deciding Horse's own memory: the hands that Horse was dealt into with him, the table in progress included
 * (HorseMind.jamRecordOf). It is learned from every completed hand of every game (hold'em, Omaha, short deck; any
 * betting structure), from each player's FIRST voluntary preflop action of the hand:
 *   open      chances with no raise before him      openRaises  raises there (an all-in raise included)
 *                                                   openRaiseSizes  the same raises by size band
 *                                                   openJams    the all-in raises among them, by size band
 *   faced     chances facing a raise not all in     reRaises    raises there (an all-in raise included)
 *                                                   reRaiseSizes    the same raises by size band
 *                                                   reJams      the all-in raises among them, by size band
 *   facedJam  chances facing an all-in raise, by the size band of that all-in
 *   jamCalls  those he called, by the same band
 * A size is a street total in big blinds. Bands (JAM_SIZE_EDGES_BB) exist because a 4 big blind all-in says nothing
 * about a 20 big blind one. No decay: the memory itself is bounded (a Horse's own recent hands with him).
 *
 * THE READ (jamRateRead, raiseRateRead, jamCallRateRead). At a decision of effective depth D, a past raise counts
 * for jamRateRead only when its size band starts at JAM_DEPTH_SHARE of D or more (an all-in that large, or a raise
 * to half the stacks in play); every chance counts. So a change of depth can only
 * UNDER-read his rate. Then
 *   rate = (counted + K x prior) / (chances + K)
 * `prior` is supplied by the CALLER, per game: the rate that game's own price assumes for the spot today (its
 * people-measured rate where the game has one, else the engine's own width), so with nothing counted the read is the
 * identity and the caller's game owns where people's rate comes from. K defaults to the opponent read's own prior
 * strength (EXPLOIT_PRIOR_STRENGTH pseudo-chances) and may be passed by a game that has measured its own. With no
 * counted event there is no read (null). `direction` says which side the caller may use: 'above' returns a read only
 * where his rate is over the prior (he does it more than assumed), 'below' only where under, 'either' both.
 *
 * One rule for every player: nothing here reads who he is. Pure: no clock, no random draw, no identity, no card.
 */
import { EXPLOIT_PRIOR_STRENGTH } from './HorseOpponentExploit.js';

/** Upper edges (big blinds) of the size bands an all-in is kept in; the last band is open. */
export const JAM_SIZE_EDGES_BB: readonly number[] = [3, 4.5, 6.5, 9, 13, 18, 25, 36, 50];
export const JAM_SIZE_BANDS = JAM_SIZE_EDGES_BB.length + 1;
/** A past all-in counts at a decision when its band starts at this share of the depth now, or more. */
export const JAM_DEPTH_SHARE = 0.5;
/** Default pseudo-chances at the caller's prior: the opponent read's prior strength. */
export const JAM_RATE_PRIOR_CHANCES = EXPLOIT_PRIOR_STRENGTH;
/** Rows a memory keeps (this record is per opponent of one Horse). */
export const JAM_RECORD_ROW_CAP = 4096;

export interface OpponentJamCounters {
  open: number;
  openRaises: number;
  openRaiseSizes: number[];
  openJams: number[];
  faced: number;
  reRaises: number;
  reRaiseSizes: number[];
  reJams: number[];
  facedJam: number[];
  jamCalls: number[];
}

const bands = (): number[] => new Array<number>(JAM_SIZE_BANDS).fill(0);
export function emptyJamCounters(): OpponentJamCounters {
  return {
    open: 0,
    openRaises: 0,
    openRaiseSizes: bands(),
    openJams: bands(),
    faced: 0,
    reRaises: 0,
    reRaiseSizes: bands(),
    reJams: bands(),
    facedJam: bands(),
    jamCalls: bands(),
  };
}
export function copyJamCounters(c: OpponentJamCounters): OpponentJamCounters {
  return {
    open: c.open,
    openRaises: c.openRaises,
    openRaiseSizes: [...c.openRaiseSizes],
    openJams: [...c.openJams],
    faced: c.faced,
    reRaises: c.reRaises,
    reRaiseSizes: [...c.reRaiseSizes],
    reJams: [...c.reJams],
    facedJam: [...c.facedJam],
    jamCalls: [...c.jamCalls],
  };
}

export function jamSizeBand(sizeBB: number): number {
  for (let i = 0; i < JAM_SIZE_EDGES_BB.length; i++) if (sizeBB < JAM_SIZE_EDGES_BB[i]!) return i;
  return JAM_SIZE_EDGES_BB.length;
}
/** The size a band starts at (0 for the first). */
export function jamBandStart(band: number): number {
  return band <= 0 ? 0 : JAM_SIZE_EDGES_BB[Math.min(band, JAM_SIZE_EDGES_BB.length) - 1]!;
}

/** A public log entry as the learner reads it. */
export interface JamHandAction {
  userId?: string;
  action: string;
  origin?: string;
  amount?: number;
  stage: string;
}
const VOLUNTARY = new Set(['fold', 'check', 'call', 'bet', 'raise', 'all_in']);

/**
 * What one completed hand adds, per player, from each player's FIRST voluntary preflop action. `amount` is the
 * street total the action made (the engine's ActionRecord). A raise is a bet, a raise, or an all-in above the level
 * before it; an all-in at or under the level is a call.
 */
export function jamHandIncrements(
  actions: readonly JamHandAction[] | null | undefined,
  bigBlind: number
): Map<string, OpponentJamCounters> {
  const out = new Map<string, OpponentJamCounters>();
  if (!Array.isArray(actions) || !(bigBlind > 0) || !Number.isFinite(bigBlind)) return out;
  let level = bigBlind;
  let raises = 0;
  let allInRaiseSize = 0;
  const acted = new Set<string>();
  for (const a of actions) {
    if (!a || a.stage !== 'preflop') continue;
    if (a.origin === 'forced' || !VOLUNTARY.has(a.action)) continue;
    if (typeof a.userId !== 'string' || !a.userId) continue;
    const amount = typeof a.amount === 'number' && Number.isFinite(a.amount) ? a.amount : 0;
    const isRaise =
      a.action === 'bet' ||
      a.action === 'raise' ||
      (a.action === 'all_in' && amount > level + 1e-9);
    if (!acted.has(a.userId)) {
      acted.add(a.userId);
      const inc = emptyJamCounters();
      const jam = a.action === 'all_in' && isRaise;
      if (raises === 0) {
        inc.open = 1;
        if (isRaise) {
          inc.openRaises = 1;
          inc.openRaiseSizes[jamSizeBand(amount / bigBlind)] = 1;
        }
        if (jam) inc.openJams[jamSizeBand(amount / bigBlind)] = 1;
      } else if (allInRaiseSize > 0) {
        const band = jamSizeBand(allInRaiseSize / bigBlind);
        inc.facedJam[band] = 1;
        if (a.action === 'call' || a.action === 'all_in') inc.jamCalls[band] = 1;
      } else {
        inc.faced = 1;
        if (isRaise) {
          inc.reRaises = 1;
          inc.reRaiseSizes[jamSizeBand(amount / bigBlind)] = 1;
        }
        if (jam) inc.reJams[jamSizeBand(amount / bigBlind)] = 1;
      }
      out.set(a.userId, inc);
    }
    if (isRaise) {
      raises++;
      level = amount;
      if (a.action === 'all_in') allInRaiseSize = amount;
    }
  }
  return out;
}

/** Add one hand's increments to a row (a new row where there is none). */
export function addJamEvidence(
  row: OpponentJamCounters | undefined,
  inc: OpponentJamCounters
): OpponentJamCounters {
  const r = row ?? emptyJamCounters();
  r.open += inc.open;
  r.openRaises += inc.openRaises;
  r.faced += inc.faced;
  r.reRaises += inc.reRaises;
  for (let i = 0; i < JAM_SIZE_BANDS; i++) {
    r.openJams[i] = (r.openJams[i] ?? 0) + (inc.openJams[i] ?? 0);
    r.openRaiseSizes[i] = (r.openRaiseSizes[i] ?? 0) + (inc.openRaiseSizes[i] ?? 0);
    r.reRaiseSizes[i] = (r.reRaiseSizes[i] ?? 0) + (inc.reRaiseSizes[i] ?? 0);
    r.reJams[i] = (r.reJams[i] ?? 0) + (inc.reJams[i] ?? 0);
    r.facedJam[i] = (r.facedJam[i] ?? 0) + (inc.facedJam[i] ?? 0);
    r.jamCalls[i] = (r.jamCalls[i] ?? 0) + (inc.jamCalls[i] ?? 0);
  }
  return r;
}

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
function countedFrom(row: readonly number[], depthBB: number): number {
  let n = 0;
  for (let i = 0; i < JAM_SIZE_BANDS; i++)
    if (jamBandStart(i) >= JAM_DEPTH_SHARE * depthBB) n += fin(row[i]) ? Math.max(0, row[i]!) : 0;
  return n;
}

export type JamRateDirection = 'above' | 'below' | 'either';
export interface JamRateRead {
  /** his events that count, and the chances they are a share of */
  readonly counted: number;
  readonly chances: number;
  /** the caller's prior for the spot, the pseudo-chances behind it, and the rate his record gives */
  readonly prior: number;
  readonly priorChances: number;
  readonly rate: number;
}

function shrunk(
  counted: number,
  chances: number,
  prior: number,
  priorChances: number | undefined,
  direction: JamRateDirection,
  needs: 'event' | 'chance'
): JamRateRead | null {
  if (!fin(prior) || !(prior > 0) || !(prior < 1) || !fin(chances) || !fin(counted)) return null;
  const k = priorChances === undefined ? JAM_RATE_PRIOR_CHANCES : priorChances;
  if (!fin(k) || !(k > 0)) return null;
  const c = Math.max(0, Math.min(chances, counted));
  if (needs === 'event' ? !(c >= 1) : !(chances >= 1)) return null;
  const rate = Math.max(0, Math.min(1, (c + k * prior) / (chances + k)));
  if (direction === 'above' && !(rate > prior)) return null;
  if (direction === 'below' && !(rate < prior)) return null;
  return { counted: c, chances, prior, priorChances: k, rate };
}

/**
 * His COMMITTING-RAISE rate at a depth: first in (`open`) or facing a raise that is not all in (`rejam`). What counts
 * is every raise of his, all in or not, whose size band starts at JAM_DEPTH_SHARE of the depth now or more: an
 * all-in for that much, and a raise to half the stacks in play, which commits him as an all-in does. Null with no
 * such raise, or where the rate is not on the side asked for (default 'above').
 */
export function jamRateRead(
  record: OpponentJamCounters | null | undefined,
  kind: 'open' | 'rejam',
  depthBB: number,
  prior: number,
  options: { priorChances?: number; direction?: JamRateDirection } = {}
): JamRateRead | null {
  if (!record || !fin(depthBB) || !(depthBB > 0)) return null;
  return shrunk(
    countedFrom(kind === 'open' ? record.openRaiseSizes : record.reRaiseSizes, depthBB),
    Math.max(0, kind === 'open' ? record.open : record.faced),
    prior,
    options.priorChances,
    options.direction ?? 'above',
    'event'
  );
}

/**
 * His RAISE rate of any size (an all-in raise included): first in (`open`) or facing a raise that is not all in
 * (`reraise`). Depth is not read (a raise is a raise at any depth). Null with no raise counted, or where the rate is
 * not on the side asked for (default 'above'). The pot-limit games read this one: a preflop all-in is rare there.
 */
export function raiseRateRead(
  record: OpponentJamCounters | null | undefined,
  kind: 'open' | 'reraise',
  prior: number,
  options: { priorChances?: number; direction?: JamRateDirection } = {}
): JamRateRead | null {
  if (!record) return null;
  return shrunk(
    Math.max(0, kind === 'open' ? record.openRaises : record.reRaises),
    Math.max(0, kind === 'open' ? record.open : record.faced),
    prior,
    options.priorChances,
    options.direction ?? 'above',
    'event'
  );
}

/**
 * How often he CALLS an all-in of this depth or more (both the chances and the calls are all-ins he faced whose band
 * starts at JAM_DEPTH_SHARE of the depth or more). Null where he never faced one of that size, or where the rate is
 * not on the side asked for (default 'below': a caller who folds more than assumed).
 */
export function jamCallRateRead(
  record: OpponentJamCounters | null | undefined,
  depthBB: number,
  prior: number,
  options: { priorChances?: number; direction?: JamRateDirection } = {}
): JamRateRead | null {
  if (!record || !fin(depthBB) || !(depthBB > 0)) return null;
  return shrunk(
    countedFrom(record.jamCalls, depthBB),
    countedFrom(record.facedJam, depthBB),
    prior,
    options.priorChances,
    options.direction ?? 'below',
    'chance'
  );
}
