/**
 * THE KNOCKOUT HEAD, EXACT, AND THE JAMMER READ BY HIS ROLE
 * (holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole, default OFF; lane lead-23 worker bounty4, 2026-12-18).
 * The successor of holdemTournamentBountyHeadIsPricedOnTheDueAddOnPool (#13386, graded NOT MET on two bars).
 *
 * Root causes (docs/horse-root-causes.d/the-bounty-call-read-a-weak-re-jam-table-and-a-noisy-draw.md):
 *  1. its added calls of re-jams sat below the measured price (9 of 38): the re-jam table it read gave the caller 1.9
 *     points more equity than the measured re-jam range (ten strength bins cannot hold domination; old, shown-only data);
 *  2. its added calls of first-in jams sat below it too (5 of 101): a 3,000-draw Monte Carlo, and a call was added exactly
 *     where the draw came out high;
 *  3. its head was a median 1.09 times the true head: the bounty money was spread over add-on chips that did not exist
 *     yet (1.28 too large) while the regular pool was forecast from every entry seated now (2.38 times the final per chip);
 *  4. it cost 0.91 ms where the chart alone answered (one Monte Carlo) and 0.15 ms on a first-in jam (the Nash caller
 *     range built class by class for every player behind).
 *
 * What this file holds (pure: no clock, no random draw, no identity read, no I/O):
 *
 *   head in chips = cash the knockout pays now / (regular pool per final chip + bounty money in play now / chips in play now)
 *
 *  - the regular pool per final chip: the committed-pool rule (HorseTournamentCommittedPool, unchanged) at the purchases
 *    taken, with the add-on count raised, while the add-on is offered and not over, to the MEASURED final add-ons per
 *    entry-or-rebuy of the event class (HorseTournamentFinalAddOnShare.data.ts) times the entries and rebuys so far,
 *    over the chips those purchases put in play. A derived pricing figure: never credited, never paid;
 *  - the measured jam range of a role (HorseHoldemTournamentJamByRole.data.ts): the equity of the Horse's hand class
 *    against it, its standard error, and the lower bound a fold has to clear to become a call;
 *  - one rule for every jammer: nothing reads who he is, and his own record is not read.
 *
 * A figure that cannot be read gives NO head and no read: the decision is then exactly the option-off decision.
 */
import {
  HOLDEM_CLASSES,
  STRENGTH_ORDER,
  holdemClassComboCount,
  holdemClassVsClassEquity,
  holdemOpenJamRange,
  holdemTopRange,
  isHoldemAllInCallIsoFrameActive,
  noteAllInCallExactHeadContext,
  noteAllInCallHeroClass,
  type HoldemClassRange,
} from './HorseHoldemTournamentAllInCall.js';
import { decisionHudOpponent } from './opponentHud/OpponentHud.js';
import { decisionOpponentKnowledge } from './opponentKnowledge/decisionOpponentKnowledge.js';
import { decisionRecordOf, decisionRecordPfOf } from './opponentRecord/OpponentRecordDecision.js';
import {
  dueHeadKind,
  type DueHeadContext,
  type DueHeadKind,
} from './HorseHoldemTournamentDueAddOnPoolHead.js';
import {
  HOLDEM_TOURNAMENT_JAM_BY_ROLE_CELLS,
  HOLDEM_TOURNAMENT_JAM_BY_ROLE_DEPTH_EDGES,
  type JamByRoleCell,
} from './HorseHoldemTournamentJamByRole.data.js';
import {
  committedPrizePoolCents,
  type CommittedPoolCounts,
  type CommittedPoolTerms,
} from './HorseTournamentCommittedPool.js';
import {
  HOLDEM_TOURNAMENT_FINAL_ADD_ON_SHARE_CELLS,
  type FinalAddOnShareCell,
} from './HorseTournamentFinalAddOnShare.data.js';

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

// ------------------------------------------------------------------ the regular pool per final chip

/** A class is read only with this many events of its own... */
export const FINAL_ADD_ON_SHARE_MIN_EVENTS = 8;
/** ...and no single event above this share of its purchases. */
export const FINAL_ADD_ON_SHARE_MAX_EVENT_SHARE = 0.3;

export interface FinalAddOnShareTerms {
  readonly freeBuy: boolean;
  readonly isPko: boolean;
  readonly isBounty: boolean;
  readonly isMysteryBounty: boolean;
}

const usableShare = (c: FinalAddOnShareCell | undefined): c is FinalAddOnShareCell =>
  !!c &&
  fin(c.share) &&
  c.share >= 0 &&
  c.share <= 1 &&
  c.events >= FINAL_ADD_ON_SHARE_MIN_EVENTS &&
  c.maxShare <= FINAL_ADD_ON_SHARE_MAX_EVENT_SHARE;

/** The measured final add-ons per entry-or-rebuy of the event class: its own cell, else its group, else null. */
export function measuredFinalAddOnShare(
  t: FinalAddOnShareTerms
): { share: number; cell: string } | null {
  const group = t.freeBuy ? 'fb' : 'paid';
  const kind = t.isMysteryBounty ? 'mystery' : t.isPko ? 'pko' : t.isBounty ? 'flat' : 'regular';
  const key = `${group}_${kind}`;
  const own = HOLDEM_TOURNAMENT_FINAL_ADD_ON_SHARE_CELLS[key];
  if (usableShare(own)) return { share: own.share, cell: key };
  const groupKey = `${group}_all`;
  const all = HOLDEM_TOURNAMENT_FINAL_ADD_ON_SHARE_CELLS[groupKey];
  if (usableShare(all)) return { share: all.share, cell: groupKey };
  return null;
}

export interface FinalPoolChipTerms {
  /** The event offers an add-on. */
  readonly addOnAvailable: boolean;
  /** The add-on period has ended, or the prize pool is final: no add-on is forecast, the count taken stands. */
  readonly addOnOver: boolean;
  /** Chips of one entry, one rebuy or re-entry, one add-on. */
  readonly startingChips: number | null;
  readonly recoveryChips: number | null;
  readonly addOnChips: number | null;
}

/**
 * The regular prize pool per final chip, cents: the committed pool at (entries, rebuys, final add-ons) over the chips
 * those purchases put in play. Final add-ons: the count taken, raised while the add-on is offered and not over to the
 * measured share of entries plus rebuys. Null where a figure it needs is unreadable (the reader then prices no head).
 */
export function finalPoolCentsPerChip(
  terms: CommittedPoolTerms,
  counts: CommittedPoolCounts,
  chips: FinalPoolChipTerms
): number | null {
  const { entries, recoveries, addOns } = counts;
  if (!fin(entries) || !fin(recoveries) || !fin(addOns)) return null;
  if (!(entries > 0) || recoveries < 0 || addOns < 0) return null;
  let finalAddOns = addOns;
  if (chips.addOnAvailable && !chips.addOnOver && !terms.finalized) {
    const measured = measuredFinalAddOnShare(terms);
    if (measured === null) return null;
    finalAddOns = Math.max(addOns, measured.share * (entries + recoveries));
  }
  if (!fin(chips.startingChips) || !(chips.startingChips > 0)) return null;
  let total = entries * chips.startingChips;
  if (recoveries > 0) {
    if (!fin(chips.recoveryChips) || !(chips.recoveryChips > 0)) return null;
    total += recoveries * chips.recoveryChips;
  }
  if (finalAddOns > 0) {
    if (!fin(chips.addOnChips) || !(chips.addOnChips > 0)) return null;
    total += finalAddOns * chips.addOnChips;
  }
  const pool = committedPrizePoolCents(terms, { entries, recoveries, addOns: finalAddOns });
  if (pool === null || !fin(pool) || pool < 0 || !(total > 0)) return null;
  return pool / total;
}

// ------------------------------------------------------------------ the head

/** What the head reads of the tournament context (a replay installs the same fields). */
export interface ExactHeadContext extends DueHeadContext {
  /** finalPoolCentsPerChip above, computed into the context (TournamentBrainContext.finalPoolPerChipOfRow). */
  readonly finalPoolCentsPerChip?: number | null;
}

export interface ExactHeadValue {
  readonly kind: DueHeadKind;
  /** The cash the knockout pays now, cents. */
  readonly cashCents: number;
  /** regular pool per final chip + bounty money in play now / chips in play now. */
  readonly centsPerChip: number;
  /** cashCents / centsPerChip. */
  readonly chips: number;
}

/** Chips in play now: every live stack the context lists, else the average stack times the players left; 0 = unreadable. */
function chipsInPlayNow(t: ExactHeadContext): number {
  if (Array.isArray(t.stacks) && t.stacks.length > 0) {
    let sum = 0;
    for (const s of t.stacks) if (fin(s) && s > 0) sum += s;
    if (sum > 0) return sum;
  }
  if (fin(t.avgStackChips) && t.avgStackChips > 0 && fin(t.playersLeft) && t.playersLeft > 0)
    return t.avgStackChips * t.playersLeft;
  return 0;
}

/** The cash value of one chip, cents. Null when a figure is unreadable. */
export function exactHeadCentsPerChip(t: ExactHeadContext | null | undefined): number | null {
  const kind = dueHeadKind(t);
  if (!t || kind === null) return null;
  const pool = t.finalPoolCentsPerChip;
  if (!fin(pool) || pool < 0) return null;
  let remaining: number;
  if (kind === 'mystery') {
    if (!fin(t.mysteryChestsLeft) || !fin(t.mysteryMeanCents)) return null;
    remaining = Math.max(0, t.mysteryChestsLeft) * Math.max(0, t.mysteryMeanCents);
  } else {
    if (!fin(t.meanBountyCents) || !fin(t.playersLeft)) return null;
    remaining = Math.max(0, t.meanBountyCents) * Math.max(0, t.playersLeft);
  }
  const live = chipsInPlayNow(t);
  if (!(live > 0)) return null;
  const perChip = pool + remaining / live;
  return perChip > 0 && Number.isFinite(perChip) ? perChip : null;
}

/**
 * The head the Horse wins by knocking `target` out, in chips. Null: no head (not a live-bounty event, the Horse does
 * not cover him, he carries no head, or a figure is unreadable).
 */
let lastExactHeadTargetUserId: string | null = null;

export function exactHeadChips(input: {
  readonly tournament: ExactHeadContext | null | undefined;
  readonly targetUserId: string | undefined;
  readonly heroTotalChips: number;
  readonly targetTotalChips: number;
}): ExactHeadValue | null {
  if (isHoldemAllInCallIsoFrameActive()) {
    lastExactHeadTargetUserId = input.targetUserId ?? null;
    noteAllInCallExactHeadContext({
      heroTotalChips: input.heroTotalChips,
      jammerEquityRatio: 1,
      loneLower: null,
    });
  }
  const t = input.tournament;
  const kind = dueHeadKind(t);
  if (!t || kind === null) return null;
  if (!fin(input.heroTotalChips) || !fin(input.targetTotalChips) || !(input.targetTotalChips > 0))
    return null;
  if (!(input.heroTotalChips >= input.targetTotalChips - 1e-9)) return null;
  let cashCents: number;
  if (kind === 'mystery') {
    if (!fin(t.mysteryChestsLeft) || !(t.mysteryChestsLeft > 0)) return null;
    cashCents = fin(t.mysteryMeanCents) ? Math.max(0, t.mysteryMeanCents) : 0;
  } else {
    const head =
      input.targetUserId !== undefined &&
      t.bountyByUser &&
      Object.prototype.hasOwnProperty.call(t.bountyByUser, input.targetUserId)
        ? t.bountyByUser[input.targetUserId]
        : undefined;
    if (!fin(head) || !(head > 0)) return null;
    cashCents = kind === 'pko' ? head * 0.5 : head;
  }
  if (!(cashCents > 0)) return null;
  const centsPerChip = exactHeadCentsPerChip(t);
  if (centsPerChip === null) return null;
  const chips = cashCents / centsPerChip;
  if (!fin(chips) || !(chips > 0)) return null;
  return { kind, cashCents, centsPerChip, chips };
}

// ------------------------------------------------------------------ the jammer, read by his role

/** first-in jam with no caller before it / re-jam over one raise / jam over a 3-bet. */
export type JamRole = 'open' | 'rejam' | 'over3';

/** A cell is read only with this many players... (the data file holds only cells that passed; checked again here) */
export const JAM_BY_ROLE_MIN_PLAYERS = 20;
/** A fold becomes a call only where the price holds at the measured equity less this many standard errors. */
export const JAM_BY_ROLE_EQUITY_SE = 2;

const depthBucket = (depthBB: number): number => {
  const edges = HOLDEM_TOURNAMENT_JAM_BY_ROLE_DEPTH_EDGES;
  for (let i = 0; i < edges.length; i++) if (depthBB <= edges[i]) return i;
  return edges.length;
};

const usableCell = (c: JamByRoleCell | undefined): c is JamByRoleCell =>
  !!c &&
  c.known >= JAM_BY_ROLE_MIN_PLAYERS &&
  c.shares.length === 169 &&
  c.eq.length === 169 &&
  c.se.length === 169;

/** The measured cell of a jam: its own (role, depth, players behind for a first-in jam), else the role pooled, else null. */
export function jamByRoleKey(role: JamRole, depthBB: number, behind: number): string | null {
  if (!fin(depthBB) || !(depthBB > 0)) return null;
  const d = depthBucket(depthBB);
  let own: string;
  if (role === 'open') {
    if (!fin(behind) || behind < 1) return null;
    own = `open|${d}|${behind <= 1 ? 1 : behind === 2 ? 2 : 3}`;
  } else own = `${role}|${d}`;
  if (usableCell(HOLDEM_TOURNAMENT_JAM_BY_ROLE_CELLS[own])) return own;
  if (usableCell(HOLDEM_TOURNAMENT_JAM_BY_ROLE_CELLS[role])) return role;
  return null;
}

export interface JamByRoleRead {
  /** The data cell read. */
  readonly cell: string;
  /** The equity of the Horse's hand class against the cell (class table, card removal left out). */
  readonly equity: number;
  /** Its standard error (player bootstrap of the cell). */
  readonly se: number;
  /** equity - JAM_BY_ROLE_EQUITY_SE x se, not below 0: what a fold has to clear the price at to become a call. */
  readonly lower: number;
}

function hasInstalledSharedOpponentData(userId: string): boolean {
  try {
    return Boolean(
      decisionHudOpponent(userId, 'nlh') || decisionRecordOf(userId) || decisionRecordPfOf(userId)
    );
  } catch {
    return false;
  }
}

function readJammerSharedMemoryScale(userId: string | null, role: JamRole): number {
  if (!userId || !hasInstalledSharedOpponentData(userId)) return 1;
  try {
    const vpipPrior = 0.26;
    const pfrPrior = 0.17;
    const threeBetPrior = 0.075;
    if (role === 'open') {
      const pfr = decisionOpponentKnowledge(userId, 'holdem.tournament.preflopRaise', {
        prior: pfrPrior,
        atMs: 0,
      });
      const vpip = decisionOpponentKnowledge(userId, 'holdem.tournament.vpip', {
        prior: vpipPrior,
        atMs: 0,
      });
      const hasPfr = Boolean(pfr && pfr.tier !== 'prior' && fin(pfr.p) && pfr.n >= 3);
      const hasVpip = Boolean(vpip && vpip.tier !== 'prior' && fin(vpip.p) && vpip.n >= 3);
      if (!hasPfr && !hasVpip) return 1;
      const pfrRatio = hasPfr ? pfr!.p / pfrPrior : 1;
      const vpipRatio = hasVpip ? vpip!.p / vpipPrior : 1;
      const raw =
        hasPfr && hasVpip ? 0.65 * pfrRatio + 0.35 * vpipRatio : hasPfr ? pfrRatio : vpipRatio;
      return Math.max(0.42, Math.min(1.8, raw));
    }
    const threeBet = decisionOpponentKnowledge(userId, 'holdem.tournament.threeBet', {
      prior: threeBetPrior,
      atMs: 0,
    });
    const pfr = decisionOpponentKnowledge(userId, 'holdem.tournament.preflopRaise', {
      prior: pfrPrior,
      atMs: 0,
    });
    const has3b = Boolean(
      threeBet && threeBet.tier !== 'prior' && fin(threeBet.p) && threeBet.n >= 3
    );
    const hasPfr = Boolean(pfr && pfr.tier !== 'prior' && fin(pfr.p) && pfr.n >= 3);
    if (!has3b && !hasPfr) return 1;
    const r3 = has3b ? threeBet!.p / threeBetPrior : 1;
    const rPfr = hasPfr ? pfr!.p / pfrPrior : 1;
    const raw = has3b && hasPfr ? 0.7 * r3 + 0.3 * rPfr : has3b ? r3 : rPfr;
    return Math.max(0.4, Math.min(1.8, raw));
  } catch {
    return 1;
  }
}

function scaledCellEquity(
  shares: readonly number[],
  scale: number,
  heroClass: number
): number | null {
  const adjusted = new Float64Array(169);
  if (scale < 1) {
    let remaining = Math.max(0.05, scale);
    let keptMass = 0;
    for (const idx of STRENGTH_ORDER) {
      if (remaining <= 0) break;
      const s = Math.max(0, shares[idx] ?? 0);
      if (!(s > 0)) continue;
      const take = Math.min(s, remaining);
      adjusted[idx] = take;
      keptMass += take;
      remaining -= take;
    }
    if (!(keptMass > 0)) return null;
    let eq = 0;
    for (let v = 0; v < 169; v++) {
      if (adjusted[v] > 0) {
        eq += (adjusted[v] / keptMass) * holdemClassVsClassEquity(heroClass, v);
      }
    }
    return eq;
  }
  // Loose/maniac jammer (`scale > 1`): estimate base effective combo width from peak per-combo density
  // and widen into a broader `W_wide = min(0.85, W_base * scale)` prefix of STRENGTH_ORDER so weaker
  // tail hands are added rather than re-weighting AA/KK/QQ at the top.
  let peakPerCombo = 0;
  for (let i = 0; i < 169; i++) {
    const s = Math.max(0, shares[i] ?? 0);
    if (!(s > 0)) continue;
    const perCombo = (s * 1326) / holdemClassComboCount(HOLDEM_CLASSES[i]);
    if (perCombo > peakPerCombo) peakPerCombo = perCombo;
  }
  const estBaseWidth = peakPerCombo > 0 ? Math.max(0.08, Math.min(0.65, 1 / peakPerCombo)) : 0.3;
  const targetWideWidth = Math.min(0.88, Math.max(estBaseWidth + 0.08, estBaseWidth * scale));
  const blendAlpha = Math.min(0.65, (scale - 1) * 0.85);
  let wideCombosLeft = targetWideWidth * 1326;
  const wideTotalCombos = wideCombosLeft;
  let totalMass = 0;
  for (const idx of STRENGTH_ORDER) {
    const baseS = Math.max(0, shares[idx] ?? 0);
    const combos = holdemClassComboCount(HOLDEM_CLASSES[idx]);
    const takeCombos = wideCombosLeft > 0 ? Math.min(combos, wideCombosLeft) : 0;
    wideCombosLeft -= takeCombos;
    const wideShare = wideTotalCombos > 0 ? takeCombos / wideTotalCombos : 0;
    const w = (1 - blendAlpha) * baseS + blendAlpha * wideShare;
    adjusted[idx] = w;
    totalMass += w;
  }
  if (!(totalMass > 0)) return null;
  let eq = 0;
  for (let v = 0; v < 169; v++) {
    if (adjusted[v] > 0) {
      eq += (adjusted[v] / totalMass) * holdemClassVsClassEquity(heroClass, v);
    }
  }
  return eq;
}

function classEquityVsRangeTable(heroClass: number, range: HoldemClassRange): number | null {
  let num = 0;
  let den = 0;
  for (let v = 0; v < 169; v++) {
    const w = range[v] * holdemClassComboCount(HOLDEM_CLASSES[v]);
    if (!(w > 0)) continue;
    num += w * holdemClassVsClassEquity(heroClass, v);
    den += w;
  }
  return den > 0 ? num / den : null;
}

/** The Horse's class (index in HOLDEM_CLASSES) against the measured jam of a role. Null: nothing measured. */
export function jamByRoleRead(
  role: JamRole,
  depthBB: number,
  behind: number,
  heroClass: number
): JamByRoleRead | null {
  if (!Number.isInteger(heroClass) || heroClass < 0 || heroClass >= 169) return null;
  if (isHoldemAllInCallIsoFrameActive()) {
    noteAllInCallHeroClass(heroClass);
  }
  const key = jamByRoleKey(role, depthBB, behind);
  if (key === null) return null;
  const cell = HOLDEM_TOURNAMENT_JAM_BY_ROLE_CELLS[key];
  const rawCellEquity = cell.eq[heroClass];
  const se = cell.se[heroClass];
  if (!fin(rawCellEquity) || !fin(se) || se < 0 || !(rawCellEquity > 0) || !(rawCellEquity < 1))
    return null;

  if (isHoldemAllInCallIsoFrameActive()) {
    let baseEquity = rawCellEquity;
    // When the depth-specific cell had < 20 jams (`key === role`, e.g. deep > 15bb open-jams like Hand c25126dd 20.6bb),
    // never let the pooled short-stack cell overstate caller equity above the depth-matched equilibrium jam range:
    if (key === role && depthBB > 12) {
      const clampedDepth = Math.max(12, Math.min(25, depthBB));
      const depthEqRange =
        role === 'open'
          ? holdemOpenJamRange(Math.max(1, behind), depthBB, 0.125)
          : role === 'rejam'
            ? holdemTopRange(0.14 - ((clampedDepth - 12) / 13) * 0.08)
            : holdemTopRange(0.05 - ((clampedDepth - 12) / 13) * 0.015);
      const depthEq = classEquityVsRangeTable(heroClass, depthEqRange);
      if (depthEq !== null && fin(depthEq) && depthEq > 0 && depthEq < baseEquity) {
        baseEquity = depthEq;
      }
    }
    let equity = baseEquity;
    const scale = readJammerSharedMemoryScale(lastExactHeadTargetUserId, role);
    if (Math.abs(scale - 1) > 0.03) {
      const shifted = scaledCellEquity(cell.shares, scale, heroClass);
      if (shifted !== null && fin(shifted) && shifted > 0 && shifted < 1) {
        equity =
          baseEquity < rawCellEquity
            ? Math.max(0.01, Math.min(0.99, shifted * (baseEquity / rawCellEquity)))
            : shifted;
      }
    }
    const lowerVal = Math.max(0, equity - JAM_BY_ROLE_EQUITY_SE * se);
    noteAllInCallExactHeadContext({
      jammerEquityRatio: equity / Math.max(1e-6, rawCellEquity),
      loneLower: lowerVal,
    });
    return { cell: key, equity, se, lower: lowerVal };
  }

  return {
    cell: key,
    equity: rawCellEquity,
    se,
    lower: Math.max(0, rawCellEquity - JAM_BY_ROLE_EQUITY_SE * se),
  };
}

const rangeCache = new Map<string, HoldemClassRange>();

/** The cell as a class range the multiway draw reads (weight per combo of each class, the largest = 1). Null: no cell. */
export function jamByRoleRange(key: string): HoldemClassRange | null {
  const hit = rangeCache.get(key);
  if (hit) return hit;
  const cell = HOLDEM_TOURNAMENT_JAM_BY_ROLE_CELLS[key];
  if (!usableCell(cell)) return null;
  const out = new Float64Array(169);
  let max = 0;
  for (let i = 0; i < 169; i++) {
    const w = cell.shares[i] / holdemClassComboCount(HOLDEM_CLASSES[i]);
    out[i] = w;
    if (w > max) max = w;
  }
  if (!(max > 0)) return null;
  for (let i = 0; i < 169; i++) out[i] /= max;
  rangeCache.set(key, out);
  return out;
}
