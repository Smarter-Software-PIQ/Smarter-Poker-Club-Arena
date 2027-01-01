/**
 * THE ONE OPPONENT RECORD, read by a decision (opponentRecordIsOnePerPlayer, default OFF; lane SEATJOIN stage 2;
 * extended 2026-12-29 with opt-in postflop & preflop shared-record + regime-shift posterior accessors).
 *
 * The decision worker installs the request's record field (every opponent's read for this decision's context, built
 * on the engine main thread from the one store) and the exploit reads take their counters from it: the posterior as
 * counts (his own cell, his other contexts and games, people; prior pseudo-counts included) for every statistic, and
 * his latest hands in this family for the fast window. No worker-local opponent row, no table size or speed key, no
 * hand-count step: the counts carry their own uncertainty into the read's existing credibility test.
 * Pure state per decision; installed and cleared by the worker around each decision.
 */
import { freshExploitCounters, type ExploitCounters } from '../HorseOpponentExploit.js';
import {
  SHARED_RECORD_DRIFT,
  effectiveSharedDriftCap,
  recordPeoplePrior,
  sharedLevelFastWindow,
  sharedLevelFromCounts,
  sharedLevelFromRecord,
  sharedPostflopSpotContextOf,
  sharedRateRead,
  type SharedPostflopSpotContext,
  type SharedRateRead,
  type SharedRegimeShiftConfig,
} from '../HorseOpponentSharedRead.js';
import type { PublicBoardCard } from './HorseOpponentRegimeShift.js';
import {
  SOFT_TENDENCY_RARE_STATS,
  evaluateSoftTendencyRareSpotFromSources,
  type SoftTendencyRareStat,
} from './HorseOpponentSoftTendencyPrior.js';
import { OPPONENT_RECORD_CONSTANTS } from './OpponentRecordConstants.js';
import {
  RECORD_STATS,
  RECORD_STAT_NAMES,
  type OpponentRecordPacket,
  type OpponentRecordRead,
  type RecordReadConstants,
  type RecordReadContext,
  type RecordStat,
} from './OpponentRecordRead.js';
import type { RecordPfRead, RecordStyleRead } from './OpponentRecordSections.js';

import { omahaBetReadSetRecordRows, type OmahaBetReadRecordRows } from '../HorseOmahaBetRead.js';
import { holdemBetReadSetRecordRows, type HoldemBetReadRecordRows } from '../HorseHoldemBetRead.js';

let installed: OpponentRecordPacket | null = null;

/**
 * R7/R8/R9 (bar SJ13): the decision's bet reads take each covered opponent's OWN shown-wager rows from his one record
 * (lifetime, every worker), never from this worker's 72-hour store. A covered opponent with no rows in the record has
 * no own record (the read falls to people). Uncovered (cold, or no packet): the store's read, as before.
 */
function installBetRows(p: OpponentRecordPacket | null): void {
  if (!p?.bet) {
    omahaBetReadSetRecordRows(null);
    holdemBetReadSetRecordRows(null);
    return;
  }
  const o: Record<string, Record<string, unknown>> = {};
  const h: Record<string, number[] | null> = {};
  for (const [u, rows] of Object.entries(p.bet)) {
    const low = u.toLowerCase();
    o[low] = (rows?.o ?? {}) as Record<string, unknown>;
    h[low] = rows?.h ?? null;
  }
  omahaBetReadSetRecordRows(o as unknown as OmahaBetReadRecordRows);
  holdemBetReadSetRecordRows(h as HoldemBetReadRecordRows);
}

function validPacket(x: unknown): x is OpponentRecordPacket {
  if (!x || typeof x !== 'object') return false;
  const p = x as OpponentRecordPacket;
  return p.v === 1 && !!p.ctx && typeof p.opponents === 'object' && p.opponents !== null;
}
export function installDecisionRecord(packet: unknown): void {
  installed = validPacket(packet) ? packet : null;
  countersMemo.clear();
  installBetRows(installed);
}
export function clearDecisionRecord(): void {
  installed = null;
  countersMemo.clear();
  installBetRows(null);
}
/** AGGREAD v2: his wager cells in every loaded game from the decision's record field; undefined when the field is
 *  absent or he is cold (the read is then people's). */
export function recordWagerCellsOf(
  userId: string
): NonNullable<OpponentRecordPacket['wag']>[string] | undefined {
  return installed?.opponents[userId] ? installed.wag?.[userId] : undefined;
}
/** True when this decision carries a record field (the option's switch row is not off). */
export function decisionRecordInstalled(): boolean {
  return installed !== null;
}

/**
 * THE SHARED RECORD'S READ OF ONE OPPONENT, AS RECEIVED (2026-12-27, shared memory swarm): what a reader of the
 * shared record starts from. Per statistic { mean, sd, post, fast, n } (OpponentRecordRead: people's rate, then his
 * other contexts and games, then his own cell). `undefined`: this decision carries no record, or he is not in it;
 * `null`: he is listed cold (the engine had not loaded his rows yet). A plain read of the installed packet.
 */
export function decisionRecordOf(userId: string): OpponentRecordRead | null | undefined {
  return installed ? installed.opponents[userId] : undefined;
}
/** The context the installed record was read for (game family, cash | tournament, table size, speed), or null. */
export function decisionRecordContext(): RecordReadContext | null {
  return installed ? installed.ctx : null;
}
/**
 * His preflop entry counts (opens, limps, raises and all-ins by size, answers to a raise and to an all-in) from the
 * shared record, lifetime, across every Horse: this exact context, this mode, the whole game. `undefined` when the
 * decision carries no record or he is cold; `null` when his record of this game holds no such count.
 */
export function decisionRecordPfOf(userId: string): RecordPfRead | null | undefined {
  return installed?.opponents[userId] ? (installed.pf?.[userId] ?? null) : undefined;
}

/** The installed packet itself (identity only): the style read's per-decision memo keys on it. */
export function decisionRecordIdentity(): object | null {
  return installed;
}

/**
 * R5 (bar SJ13): his style (postflop aggression by street, river size-shown buckets) for this decision from his ONE
 * record, or undefined when the decision carries no read of him (no record field, or cold): the caller then reads its
 * own store, as before. A covered opponent with no style in his record reads null fields (no own evidence: people).
 */
export function recordStyleOf(userId: string): RecordStyleRead | undefined {
  if (!installed?.opponents[userId]) return undefined;
  return installed.sty?.[userId] ?? { a: null, z: null };
}

/** The fast field of each long field (the exploit read's 8-hand window), as HorseOpponentExploit names them. */
const FAST: Partial<Record<keyof ExploitCounters, keyof ExploitCounters>> = {
  hands: 'fHands',
  pfr: 'fPfr',
  rfiOpp: 'fRfiOpp',
  rfi: 'fRfi',
  threeBetOpp: 'fThreeBetOpp',
  threeBet: 'fThreeBet',
  betCheckedToOpp: 'fBetCheckedToOpp',
  betCheckedTo: 'fBetCheckedTo',
  foldToBetOpp: 'fFoldToBetOpp',
  foldToBet: 'fFoldToBet',
  riverCallOpp: 'fRiverCallOpp',
  riverCall: 'fRiverCall',
};

/**
 * His counters for this decision from the one record, or undefined when the decision carries no read of him (cold:
 * his rows were not loaded; the caller then reads him as people, never as a presumption).
 */
export function recordExploitCounters(userId: string): ExploitCounters | undefined {
  const read = installed?.opponents[userId];
  if (!read) return undefined;
  let c = countersMemo.get(userId);
  if (!c) {
    c = countersOf(read);
    countersMemo.set(userId, c);
  }
  return { ...c };
}

/**
 * ONCE PER OPPONENT PER DECISION (2026-12-11, lane L4 flaky-timing). The counters are a pure function of his read in the
 * installed packet, and a decision reads the same opponent many times (every exploit read, every street price that
 * asks), so they are built once per installed packet and each caller gets its own copy. Measured on x86 (the
 * engine's hosts and the hosted runners), building them on every read was a quarter of a record read's own time and
 * put the read at 2.7-2.9x the presumption read it replaces against the 3x bar of
 * anOpponentIsReadFromHisOneRecordOnHandOne.law.test.ts (it read 3.10 and 3.14 on main's exact-engine qualification on
 * 2026-12-10 and 2026-12-11); with the memo it reads 1.75-2.0x. The memo is dropped whenever a packet is installed or
 * cleared, so no decision ever reads another decision's counters.
 */
const countersMemo = new Map<string, ExploitCounters>();

function countersOf(read: NonNullable<OpponentRecordPacket['opponents'][string]>): ExploitCounters {
  const c = freshExploitCounters();
  for (const stat of RECORD_STAT_NAMES) {
    const [hitF, oppF] = RECORD_STATS[stat];
    const r = read[stat];
    if (!r) continue;
    // vpip and pfr share 'hands': the larger posterior evidence stands for both opportunities
    c[oppF] = Math.max(c[oppF], r.post[1]);
    c[hitF] = r.post[0];
    const fo = FAST[oppF];
    const fh = FAST[hitF];
    if (fo) c[fo] = Math.max(c[fo], r.fast[1]);
    if (fh) c[fh] = r.fast[0];
  }
  // a hit never exceeds its opportunities (vpip/pfr scaled to the shared 'hands')
  for (const stat of RECORD_STAT_NAMES) {
    const [hitF, oppF] = RECORD_STATS[stat];
    const r = read[stat];
    if (r && c[oppF] > 0) c[hitF] = (r.post[0] / r.post[1]) * c[oppF];
    const fo = FAST[oppF];
    const fh = FAST[hitF];
    if (r && fo && fh && c[fo] > 0 && r.fast[1] > 0) c[fh] = (r.fast[0] / r.fast[1]) * c[fo];
  }
  return c;
}

/** The continuous weight n / (n + K) of his evidence on one statistic in this decision's record (0 when unread). */
export function recordEvidenceWeight(
  userId: string,
  stat: (typeof RECORD_STAT_NAMES)[number],
  K: number
): number {
  const r = installed?.opponents[userId]?.[stat];
  const n = r ? r.post[1] : 0;
  return n > 0 ? n / (n + Math.max(1e-9, K)) : 0;
}

/** The postflop statistics carried in every game's shared record (PLO4, PLO5, PLO6, NLH; cash & tournament). */
export const POSTFLOP_RECORD_STATS = ['betCheckedTo', 'foldToBet', 'riverCall'] as const;
export type PostflopRecordStat = (typeof POSTFLOP_RECORD_STATS)[number];

export interface DecisionSharedRateRead extends SharedRateRead {
  /** Effective shared-record drift cap applied after optional regime-shift evaluation. */
  readonly effectiveDrift: number;
  /** Variance-stabilized divergence z >= 0 (0 when regimeShift is disabled or samples agree). */
  readonly divergenceZ: number;
  /** Cross-table 8-hand decayed fast window [hits, chances] carried in the installed packet, or null when empty. */
  readonly fastWindow: { readonly hits: number; readonly chances: number } | null;
}

/**
 * Three-level shared-record posterior (`people -> shared record -> session`) for one opponent and statistic on the
 * installed `{ opponentRecord }` packet across PLO4, PLO5, PLO6, and NLH (cash & tournament).
 *
 * - Returns `undefined` when no `{ opponentRecord }` packet is installed or `userId` is absent (`off-is-off`).
 * - Returns `null` when the opponent is listed cold (`opponents[userId] === null`) or constants lack the stat.
 * - `regimeShift` is opt-in (default `false`): when `false` or omitted, uses the static `SHARED_RECORD_DRIFT[stat]`
 *   cap; when `true` or a `SharedRegimeShiftConfig`, dynamically lowers the drift cap via `HorseOpponentRegimeShift`
 *   when recent play (`session` and/or the cross-table `fast` ring) diverges from his lifetime shared record.
 */
export function decisionSharedRateOf(
  userId: string,
  stat: RecordStat,
  options?: {
    readonly session?: { readonly hits: number; readonly chances: number } | null;
    readonly sessionInShared?: boolean;
    readonly drift?: number;
    readonly regimeShift?: boolean | SharedRegimeShiftConfig;
    readonly softTendencyPrior?: boolean;
    readonly sessionCounters?: Partial<ExploitCounters> | null;
    readonly constants?: RecordReadConstants;
  }
): DecisionSharedRateRead | null | undefined {
  if (!installed || !(userId in installed.opponents)) return undefined;
  const opp = installed.opponents[userId];
  if (opp === null || opp === undefined) return null;
  const constants = options?.constants ?? OPPONENT_RECORD_CONSTANTS;
  const ctx = installed.ctx;
  const people = recordPeoplePrior(stat, ctx, constants);
  if (!people) return null;
  const rawLevel = sharedLevelFromRecord(opp[stat], stat, ctx, constants);
  const baseDrift = options?.drift ?? SHARED_RECORD_DRIFT[stat];
  const session = options?.session ?? null;
  const sessionInShared = options?.sessionInShared === true;
  const regimeShift = options?.regimeShift;
  let effectivePop = people.pop;
  let level = rawLevel;
  if (
    options?.softTendencyPrior === true &&
    (SOFT_TENDENCY_RARE_STATS as readonly string[]).includes(stat)
  ) {
    const sessOpps =
      session && Number.isFinite(session.chances) && session.chances > 0 ? session.chances : 0;
    const sessHits =
      sessOpps > 0 && session && Number.isFinite(session.hits) && session.hits > 0
        ? Math.min(sessOpps, session.hits)
        : 0;
    const soft = evaluateSoftTendencyRareSpotFromSources(stat as SoftTendencyRareStat, {
      rec: opp,
      ctx,
      pfRead: installed.pf?.[userId] ?? null,
      sessionCounters:
        options.sessionCounters ??
        (sessOpps > 0
          ? ({
              [`${stat}Opp`]: sessOpps,
              [stat]: sessHits,
            } as Partial<ExploitCounters>)
          : null),
      constants,
    });
    if (soft.read.shiftLogit !== 0) {
      effectivePop = soft.read.shiftedPrior;
      if (rawLevel && rawLevel.chances > 0) {
        const impliedHits = Math.max(
          0,
          Math.min(
            rawLevel.chances,
            rawLevel.mean * (rawLevel.chances + rawLevel.strength) -
              rawLevel.strength * rawLevel.pop
          )
        );
        level = sharedLevelFromCounts(
          impliedHits,
          rawLevel.chances,
          effectivePop,
          rawLevel.strength
        );
      } else {
        level = null;
      }
    }
  }
  const est = sharedRateRead({
    pop: effectivePop,
    popStrength: people.popStrength,
    shared: level,
    session: session ? { hits: session.hits, chances: session.chances } : null,
    sessionInShared,
    drift: baseDrift,
    regimeShift,
  });
  if (!est) return null;
  const evalDrift =
    regimeShift && rawLevel && est.sharedChances > 0
      ? effectiveSharedDriftCap({
          baseCap: baseDrift,
          lifetimeRate: est.prior,
          lifetimeOpps: est.sharedChances,
          session,
          shared: rawLevel,
          regimeShift,
        })
      : { effectiveDrift: baseDrift, divergenceZ: 0 };
  return Object.freeze({
    ...est,
    effectiveDrift: evalDrift.effectiveDrift,
    divergenceZ: evalDrift.divergenceZ,
    fastWindow: sharedLevelFastWindow(rawLevel),
  });
}

export interface DecisionSharedPostflopRead {
  readonly context: RecordReadContext;
  readonly spot: SharedPostflopSpotContext;
  readonly stats: Readonly<Record<PostflopRecordStat, DecisionSharedRateRead>>;
  readonly style: RecordStyleRead | undefined;
  readonly wagerCells: NonNullable<OpponentRecordPacket['wag']>[string] | undefined;
}

/**
 * Unified postflop shared-record + opt-in regime-shift + public board-texture/stack-depth reader across PLO4, PLO5,
 * PLO6, and NLH (cash & tournament).
 *
 * - Returns `undefined` when no `{ opponentRecord }` packet is installed or `userId` is not in the packet (`off-is-off`).
 * - Returns `null` when the opponent is listed cold (`opponents[userId] === null`).
 * - Pure, deterministic, public inputs only: zero unshown hole cards, zero player-identity flags, zero RNG.
 */
export function decisionSharedPostflopOf(
  userId: string,
  options?: {
    readonly boardCards?: readonly PublicBoardCard[] | null;
    readonly effectiveStackChips?: number | null;
    readonly bigBlind?: number | null;
    readonly effectiveBb?: number | null;
    readonly session?: Partial<
      Record<PostflopRecordStat, { readonly hits: number; readonly chances: number } | null>
    > | null;
    readonly sessionInShared?: boolean;
    readonly drift?: number;
    readonly regimeShift?: boolean | SharedRegimeShiftConfig;
    readonly softTendencyPrior?: boolean;
    readonly sessionCounters?: Partial<ExploitCounters> | null;
    readonly constants?: RecordReadConstants;
  }
): DecisionSharedPostflopRead | null | undefined {
  if (!installed || !(userId in installed.opponents)) return undefined;
  if (installed.opponents[userId] === null) return null;
  const betCheckedTo = decisionSharedRateOf(userId, 'betCheckedTo', {
    session: options?.session?.betCheckedTo ?? null,
    sessionInShared: options?.sessionInShared,
    drift: options?.drift,
    regimeShift: options?.regimeShift,
    constants: options?.constants,
  });
  const foldToBet = decisionSharedRateOf(userId, 'foldToBet', {
    session: options?.session?.foldToBet ?? null,
    sessionInShared: options?.sessionInShared,
    drift: options?.drift,
    regimeShift: options?.regimeShift,
    softTendencyPrior: options?.softTendencyPrior,
    sessionCounters: options?.sessionCounters,
    constants: options?.constants,
  });
  const riverCall = decisionSharedRateOf(userId, 'riverCall', {
    session: options?.session?.riverCall ?? null,
    sessionInShared: options?.sessionInShared,
    drift: options?.drift,
    regimeShift: options?.regimeShift,
    softTendencyPrior: options?.softTendencyPrior,
    sessionCounters: options?.sessionCounters,
    constants: options?.constants,
  });
  if (!betCheckedTo || !foldToBet || !riverCall) return null;
  return Object.freeze({
    context: installed.ctx,
    spot: sharedPostflopSpotContextOf({
      boardCards: options?.boardCards,
      effectiveStackChips: options?.effectiveStackChips,
      bigBlind: options?.bigBlind,
      effectiveBb: options?.effectiveBb,
    }),
    stats: Object.freeze({
      betCheckedTo,
      foldToBet,
      riverCall,
    }),
    style: recordStyleOf(userId),
    wagerCells: recordWagerCellsOf(userId),
  });
}
