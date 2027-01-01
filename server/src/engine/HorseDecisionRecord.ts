/**
 * EVERY HORSE DECISION KEEPS ITS RECORD (2026-12-13, PLO lead-20 worker evidence20). RECORD ONLY.
 *
 * Why. The December 13 audits could prove only 42% of this week's Horse tournament preflop decisions hand by hand
 * (agent-work nlh7-trn-pre REPORT section 2 and fix design F6): nothing kept which rule made a decision unless an
 * option changed it, and no per-decision EV was kept anywhere a reader could open (nlh7-cash REPORT coverage (b);
 * evoverride20: per-hand receipts exist only for options). This module builds one compact record per accepted Horse
 * decision, for cash and tournament hands of every game:
 *
 *   - WHERE: the accepted action's ordinal in the hand's saved action list (hand_history.actions, zero based, the
 *     same pointer the option receipt pointers use) and the Horse's seat. Street, amount and the public action
 *     itself are in hand_history.actions at that ordinal; they are not repeated.
 *   - WHICH RULE: the deciding route (`r`) and the trail it came through (`rt`): the preflop reference route
 *     (PreflopAuthorityReceipt intent, receipt and branch; the tournament Phase 6 route), the tournament decision
 *     sources, each receipted rule that changed the action (BrainTelemetry rule receipts), each outer policy node
 *     that changed it, a continuation guard, a policy owner that computed it, the math core, a fallback.
 *   - WHETHER AN OPTION CHANGED IT: the decision's option receipts (`op`), the same texts the per-hand option receipts
 *     counts.
 *   - THE PRICE: where the engine computed EVs for this decision, the EV of the chosen action and of the best priced
 *     alternative (`ev`), per pricing site, in chips (or pool percent for the tournament utility).
 *
 * CARDS ARE NOT IN IT. A Horse's own dealt cards are already kept for every Horse seat of every hand by
 * the private Horse dealt-card table (migration 20261120014240; measured 2026-12-13: 14,354 of 14,354 Horse seats
 * in one hour of hands), joined on (hand_id, seat). This record repeats none: no card, no person id, no opponent's
 * holding, only labels from a closed alphabet, ordinals, a seat, action words, EVs and (since 2026-12-22, `in`) the
 * Horse's own estimated equity with the price it was compared to. horseDecisionRecordLabel
 * refuses any label that reads as a card, and the table's CHECK refuses any string that starts like one.
 *
 * HORSES ONLY. Noted only on the Horse decision path; the row keeps a record only when the hand's roster says that
 * seat's player is a Horse, and keeps no record when the roster is unknown.
 *
 * NEVER IN THE WAY. Every function here is synchronous, pure, bounded and total (never throws); the worker builds
 * the core after its decision is final, the table notes it after the action was accepted, and nothing reads a record
 * to decide or to act. Pinned by everyHorseDecisionKeepsItsRecord.law.test.ts.
 */
import type { HorseDecision } from '../types.js';
import { isHorseDecisionBranch, isHorseDecisionStep } from './HorseDecisionBranch.js';
import type {
  DecisionBranchNote,
  DecisionEvSite,
  DecisionRuleReceipt,
  DecisionTournamentNote,
} from './BrainTelemetry.js';
import {
  cleanHorseTournamentContextRecord,
  horseTournamentContextBlockKey,
  type HorseDecisionRecordTournamentContext,
} from './HorseTournamentContextRecord.js';

export const HORSE_DECISION_RECORDS_TABLE = 'ca_horse_decision_records';
/** One hand keeps at most this many decision records (a hand has far fewer Horse decisions). */
export const HORSE_DECISION_RECORDS_PER_HAND_MAX = 400;
/**
 * THE STORED ROW FITS ITS TABLE, AND WHAT DOES NOT FIT IS COUNTED (2026-12-20, PLO lead-24 worker harden24). RECORD ONLY.
 *
 * The table's check (migration 20261214035854) holds `decisions` to 1..400 elements and
 * `octet_length(decisions::text) <= 65536`. Before this date the row step kept the first 400 records and sent the
 * row whatever its size: a hand whose records came to more than 65,536 bytes as the database prints them was
 * refused whole (write_failed: every decision of that hand lost), and records past the 400th were dropped with no
 * trace, in the hand's list (noteHorseDecisionRecord) and in the row step. Measured 2026-12-20 on the build with
 * #13805: the largest entry 559 bytes, the largest hand 37 decisions (373,362 stored hands since Dec 14), so about
 * 117 decisions of that size, or fewer of larger ones (route trail 12 labels, 8 receipts, 15 HUD seats each), would
 * have lost a whole hand. No-limit and pot-limit hands have no raise cap, so such a hand is rare, not impossible.
 *
 * NOW: the row keeps the hand's records in order while they fit both limits as Postgres will print them
 * (horseDecisionJsonbTextBytes, pinned against the database's own octet_length), and when any record is left out
 * (past the 400th, or past the byte limit) the LAST element is the marker `{ "cut": n }`: n Horse decisions of this
 * hand are not stored. A record is never shortened and no field is dropped from a kept record.
 */
export const HORSE_DECISION_RECORDS_ROW_BYTES_MAX = 65_536;
/** The last element of a row that could not keep every record: how many of the hand's Horse decisions it left out. */
export interface HorseDecisionRecordCutMarker {
  readonly cut: number;
}
/** Room kept for the marker and its separator: `, {"cut": 99999}` is 16 bytes. */
const CUT_MARKER_RESERVE_BYTES = 24;

/**
 * The bytes of `value` as Postgres prints it as jsonb text (`decisions::text`, which the table's check measures):
 * `": "` after a key and `", "` between elements, strings escaped as JSON escapes them, a number in plain decimal
 * (jsonb never prints an exponent). Undefined object values are skipped as JSON.stringify skips them.
 */
export function horseDecisionJsonbTextBytes(value: unknown): number {
  if (value === null || value === undefined) return 4;
  if (typeof value === 'boolean') return value ? 4 : 5;
  if (typeof value === 'number') return jsonbNumberBytes(value);
  if (typeof value === 'string') return Buffer.byteLength(JSON.stringify(value), 'utf8');
  if (Array.isArray(value)) {
    if (value.length === 0) return 2;
    let n = 2 + 2 * (value.length - 1);
    for (const v of value) n += horseDecisionJsonbTextBytes(v === undefined ? null : v);
    return n;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value as object).filter(
      (k) => (value as Record<string, unknown>)[k] !== undefined
    );
    if (keys.length === 0) return 2;
    let n = 2 + 2 * (keys.length - 1);
    for (const k of keys)
      n +=
        Buffer.byteLength(JSON.stringify(k), 'utf8') +
        2 +
        horseDecisionJsonbTextBytes((value as Record<string, unknown>)[k]);
    return n;
  }
  return 4;
}

function jsonbNumberBytes(v: number): number {
  if (!Number.isFinite(v)) return 4; // JSON.stringify writes null
  const text = String(v);
  const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
  if (!m) return text.length;
  // plain decimal of mantissa x 10^exp, as numeric prints it
  const sign = m[1].length;
  const digits = m[2] + (m[3] ?? '');
  const exp = Number(m[4]) - (m[3] ?? '').length; // value = digits x 10^exp
  if (exp >= 0) return sign + digits.length + exp;
  const frac = -exp;
  return sign + (digits.length > frac ? digits.length + 1 : 2 + frac);
}
/** The route trail of one decision. */
export const HORSE_DECISION_ROUTE_TRAIL_MAX = 12;
/** The option receipts of one decision. */
export const HORSE_DECISION_OPTION_RECEIPTS_MAX = 8;
/** The EV entries of one decision. */
export const HORSE_DECISION_EV_ENTRIES_MAX = 4;
export const HORSE_DECISION_RECORD_ORDINAL_MAX = 9999;
export const HORSE_DECISION_RECORD_SEAT_MAX = 15;
/** The opponent HUD read instants of one decision (one per live opponent seat). */
export const HORSE_DECISION_HUD_READ_INSTANTS_MAX = 15;
/** WHAT THE DECISION HAD (2026-12-18): the opponent record sizes of one decision (one per live opponent seat). */
export const HORSE_DECISION_OPPONENT_RECORDS_MAX = 15;
/** A record size is a count of hands; anything above this is stored as this. */
export const HORSE_DECISION_OPPONENT_RECORD_HANDS_MAX = 9_999_999;
/** The utility sites whose evaluation a budget can stop, and the stop reasons kept (a clock, or the work count). */
export const HORSE_DECISION_BUDGET_STOP_SITES = [
  'phase13',
  'omaha_variant',
  'remaining_variant',
  'plo4',
] as const;
export const HORSE_DECISION_BUDGET_STOP_REASONS = ['operation_budget', 'work_budget'] as const;
/** The acted decision time above which the worker skips the option shadow stage
 *  (HorseOptionShadowStage OPTION_SHADOW_STAGE_ACTED_BUDGET_MS; the law pins the two equal). */
export const HORSE_DECISION_SHADOW_ACTED_BUDGET_MS = 50;
/** A decision-worker shard index (lane.ts MAX_HORSE_DECISION_WORKERS is 8). */
export const HORSE_DECISION_WORKER_SHARD_MAX = 63;

export const HORSE_DECISION_ACTION_KINDS = [
  'fold',
  'check',
  'call',
  'bet',
  'raise',
  'all_in',
] as const;
export type HorseDecisionActionKind = (typeof HORSE_DECISION_ACTION_KINDS)[number];
const KINDS: ReadonlySet<string> = new Set(HORSE_DECISION_ACTION_KINDS);

/** One EV entry: a pricing site, the chosen action's EV there and the best priced alternative's. */
export interface HorseDecisionRecordEv {
  /** pricing site label */
  readonly k: string;
  readonly u: 'chips' | 'pool_pct';
  /** EV of the chosen action at this site; null when the site did not price the chosen action */
  readonly c: number | null;
  /** EV of the best priced alternative (another action or size); null when the site priced no other */
  readonly b: number | null;
  /** that alternative's action kind */
  readonly ba: HorseDecisionActionKind | null;
}

/** Where an equity estimate came from: all are sampled runouts; the range the opponents' hands were drawn from differs. */
export const HORSE_DECISION_EQUITY_SOURCES = [
  /** any two (or four, five, six) cards */
  'mc_random',
  /** the opponents' preflop bands */
  'mc_range',
  /** those bands weighed by how each opponent has bet this hand */
  'mc_reads',
  /** the mean over two or three boards */
  'mc_boards',
  /** a preflop call priced against the raisers' bands */
  'mc_preflop',
] as const;

/**
 * What the deciding branch compared, each share rounded to 4 decimals: s the source of e, e the equity estimate, q the
 * equity the call was judged on when a cap or shade moved it, p the price of the call with rake (absent with nothing to
 * call), n the equity that branch required when it computed one. A branch whose code names a chart or a table read the
 * table instead; its `in` is only what was estimated before it.
 */
export interface HorseDecisionRecordInputs {
  readonly s: (typeof HORSE_DECISION_EQUITY_SOURCES)[number];
  readonly e: number;
  readonly q?: number;
  readonly p?: number;
  readonly n?: number;
}

/** What the worker knows of one decision, built after it is final (no seat, no ordinal: the table adds those). */
export interface HorseDecisionRecordCore {
  /** the deciding route */
  readonly r: string;
  /** the route trail, in order */
  readonly rt?: readonly string[];
  readonly ev?: readonly HorseDecisionRecordEv[];
  /**
   * THE BRANCH THAT DECIDED (2026-12-22, PLO lead-24 worker branchrec24; HorseDecisionBranch.ts). RECORD ONLY.
   *   b:  the reference exit this decision was made at, a code of HORSE_DECISION_BRANCHES.
   *   ba: that exit's own action word, only when the final action is another (a later rule or policy node changed it).
   *   in: what that exit had to compare, where it was computed (HorseDecisionRecordInputs).
   */
  readonly b?: string;
  readonly ba?: HorseDecisionActionKind;
  readonly in?: HorseDecisionRecordInputs;
  /**
   * WHAT THE DECISION HAD (2026-12-18, PLO lead-23 worker reraise22). RECORD ONLY: built by the worker AFTER its
   * decision is final, from values the decision already produced; nothing reads them to decide, and they are in no
   * decision input and no decision key.
   *   or: [opponent seat, hands] pairs: how many hands of each live opponent the deciding worker's memory held
   *       (HorseMind.getStats(...).hands; 0 = it knew nothing of him). Seats, never person ids.
   *   cs: the utility evaluations a budget stopped in this decision, `<site>:<reason>` (phase13:operation_budget is
   *       the 4 ms clock; :work_budget is horseTournamentUtilityBudgetIsWork's count). A stopped evaluation is
   *       unavailable and the reference action stood.
   *   gs: the equity load governor's scale the decision ran at, kept only when under 1 (a smaller Monte Carlo sample).
   *   sk: 1 when the acted decision took longer than the option shadow stage's acted budget, so every staged
   *       shadow evaluation of this decision was skipped for budget.
   *   om: WHICH MEMORY VIEW THE DECISION READ (2026-12-22, PLO lead-24 worker membug25; HorseDecisionRecordView). A
   *       Horse's `or` counts fell inside one boot on 45% of decisions Dec 20-22 and the record could not say why
   *       (docs/horse-root-causes.d/a-horses-opponent-count-falls-inside-a-boot.md). Read by
   *       scripts/ops/horse-opponent-memory-continuity.mjs: one view per Horse per hand, and a count that falls
   *       inside one view is a defect.
   */
  readonly or?: ReadonlyArray<readonly [number, number]>;
  readonly cs?: readonly string[];
  readonly gs?: number;
  readonly sk?: 1;
  readonly om?: HorseDecisionRecordView;
  /**
   * THE DRAW SEED THE DECISION RAN ON (2026-12-25, PLO lead-26 worker replay35). RECORD ONLY. The decision worker
   * restores its random stream to one unsigned 32-bit value before every decision (workerRuntime `rngBefore`: a hash of
   * the request's sampling key, so it is already a function of the decision's own inputs and adds no input) and every
   * roll and every Monte Carlo sample of the decision reads that stream. The stored record never carried it, so a
   * replay could only draw its own seeds and compare RATES: whether one live decision is reproduced was unknowable
   * (docs/horse-root-causes.d/the-live-draw-seed-was-in-no-record.md). `rs` is that value; a replay that restores it
   * takes the live decision's own draws, and any difference left is an input the replay does not hold. The second
   * look runs on the same value (its request carries the fast look's). Absent when the worker did not hand one.
   */
  readonly rs?: number;
  /**
   * WHAT THE WORKER RECEIVED OF THE SHARED RECORD (2026-12-27, shm-store), record only:
   * [seat, exact, otherContexts, otherGames] per counted opponent, from the one opponent record's packet on the
   * decision's request (horseDecision/opponentRecordReceived.ts); -1 = listed cold. Absent when no packet was
   * attached. Read beside `kh` (what the engine held) and `or` (the deciding Horse's own view). Nothing reads it to
   * decide; it is in no decision input and no decision key.
   */
  readonly rk?: ReadonlyArray<readonly [number, number, number, number]>;
}

/**
 * RECORD ONLY: the observer view a decision ran in (horseDecision/observerReads.ts HorseObserverViewNote).
 *   v: the view's serial on the deciding worker since its boot (0 = no resident view: an empty one)
 *   d: why, one of HORSE_DECISION_RECORD_VIEW_DISPOSITIONS' codes
 *   n: the view's dealt count (0 = none)
 *   h: own public history window hands loaded into the view (-1 none, -2 still pending)
 */
export interface HorseDecisionRecordView {
  readonly v: number;
  readonly d: string;
  readonly n: number;
  readonly h: number;
}
/** The stored code of each observer read disposition (observerReads.ts HorseObserverReadReceipt.disposition). */
export const HORSE_DECISION_RECORD_VIEW_DISPOSITIONS: Readonly<Record<string, string>> =
  Object.freeze({
    independent: 'i',
    pooled_public: 'p',
    unknown_context: 'uc',
    unknown_hand: 'uh',
    cutoff_unavailable: 'cu',
    capacity_reset: 'cr',
    cutoff_carried: 'cc',
    one_memory: 'one',
    history_unavailable: 'hu',
  });
const VIEW_CODES = new Set(Object.values(HORSE_DECISION_RECORD_VIEW_DISPOSITIONS));
export const HORSE_DECISION_RECORD_VIEW_SERIAL_MAX = 1_000_000_000;
/** The observer view as the record may hold it; a worker's note (long disposition) or a stored one (code). */
export function cleanHorseDecisionRecordView(value: unknown): HorseDecisionRecordView | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const x = value as Record<string, unknown>;
  const d =
    typeof x.d !== 'string'
      ? undefined
      : VIEW_CODES.has(x.d)
        ? x.d
        : Object.hasOwn(HORSE_DECISION_RECORD_VIEW_DISPOSITIONS, x.d)
          ? HORSE_DECISION_RECORD_VIEW_DISPOSITIONS[x.d]
          : undefined;
  const int = (n: unknown, lo: number, hi: number): n is number =>
    typeof n === 'number' && Number.isInteger(n) && n >= lo && n <= hi;
  if (
    d === undefined ||
    !int(x.v, 0, HORSE_DECISION_RECORD_VIEW_SERIAL_MAX) ||
    !int(x.n, 0, 10) ||
    !int(x.h, -2, 4096)
  )
    return undefined;
  return { v: x.v, d, n: x.n, h: x.h };
}

/** One stored record (one element of ca_horse_decision_records.decisions). */
export interface HorseDecisionRecordEntry {
  /** ordinal of the accepted action in hand_history.actions */
  readonly o: number;
  /** the Horse's seat */
  readonly s: number;
  /** the action the table executed */
  readonly a: HorseDecisionActionKind;
  /** the action the decision asked for, only when the table executed another */
  readonly d?: HorseDecisionActionKind;
  /** 1 when the executed action was the table's fallback (the decision's own action was refused) */
  readonly fb?: 1;
  readonly r: string;
  readonly rt?: readonly string[];
  /** the option receipts this decision carried (an option changed it) */
  readonly op?: readonly string[];
  readonly ev?: readonly HorseDecisionRecordEv[];
  /**
   * RECORD ONLY (2026-12-18): for a decision that carried an opponent HUD packet, [opponent seat, epoch ms] pairs:
   * when the engine process last read or wrote that opponent's stored profile (OpponentHudStore.profileReadInstants,
   * #13605). It says how old the profile behind the packet was. Seats, never person ids. The table engine adds it
   * after the action was accepted; the worker never sees it and it is in no decision input or decision key.
   */
  readonly hi?: ReadonlyArray<readonly [number, number]>;
  /** WHAT THE DECISION HAD (2026-12-18), record only: see HorseDecisionRecordCore. */
  readonly or?: ReadonlyArray<readonly [number, number]>;
  readonly cs?: readonly string[];
  readonly gs?: number;
  readonly sk?: 1;
  /** WHICH MEMORY VIEW THE DECISION READ (2026-12-22), record only: see HorseDecisionRecordCore. */
  readonly om?: HorseDecisionRecordView;
  /** the decision-worker shard that decided (lane.ts routes a table to one shard); added by the table engine */
  readonly w?: number;
  /**
   * RECORD ONLY (2026-12-21, PLO lead-24 worker inputs24): the deciding Horse's OWN judged VPIP as the decision received
   * it at a VPIP-floor table (HorseDecisionRecordOwnVpip). The decision reads it (HorseLogic vpipFloorMul /
   * vpipFloorCallDown / lightningVpipFloorLimpOnly) and the stored public node deliberately leaves it out
   * (HorsePublicActionNode.withHorseVpipInputs: hand_history is readable by every player dealt in), so a replay never
   * had it: Dec 21 01:01Z-15:30Z, 224 of 823 PLO cash preflop decisions with a person (27%) took an action the replay
   * never drew in 15 seeds, every one a call at a floored table. This table is service-role only. Added by the table
   * engine and the Lightning hand host from the snapshot they decided on; the worker never sees it; no decision input
   * or key names it.
   */
  readonly ov?: HorseDecisionRecordOwnVpip;
  /**
   * RECORD ONLY (2026-12-22, adapt25): WHAT THE PLATFORM HELD. [seat, hands] of each live opponent whose lifetime
   * public profile was warm on the engine main thread when this decision was asked (OpponentHudStore
   * opponentKnowledgeHeldBySeat): the hands the platform holds on that player in this game family. Read beside `or`
   * (the hands the deciding Horse's own memory held), it shows every decision that read a thin record while the
   * platform's was not. Carried whether or not a packet was attached; absent for a game with no lifetime profile.
   * Read after the decision key is built, kept beside the snapshot, never in the snapshot, the worker request or the
   * key; by seat, never by a person id; no decision reads it.
   */
  readonly kh?: Array<[number, number]>;
  /**
   * RECORD ONLY (2026-12-28, shared memory swarm): HOW MANY OF THOSE HANDS ARE FILED BY SITUATION. [seat, hands] of each
   * `kh` opponent whose warm profile holds the shared record's sections: the most the decision worker could have been
   * handed of him in this game (`rk` exact + other contexts). `kh` counts every hand the platform ever counted, and many
   * of those can never be filed (no recorded speed before November 2026; hands with no person are deleted after 7
   * days), so "was he handed the whole record" is read against this field, never against `kh`. A `kh` seat absent here
   * has nothing filed. Same rules as `kh`: read after the decision key is built, by seat, no decision reads it.
   */
  readonly kf?: Array<[number, number]>;
  /** THE BRANCH THAT DECIDED (2026-12-22), record only: see HorseDecisionRecordCore. */
  readonly b?: string;
  readonly ba?: HorseDecisionActionKind;
  readonly in?: HorseDecisionRecordInputs;
  /**
   * RECORD ONLY (2026-12-25, PLO lead-26 worker replay33): THE DECISION WAS AN EARLY LOOK. In a Lightning pool a Horse
   * that is not on the turn looks early (LightningHandHost: decideLightningHorse with earlyLook), and a fold it is
   * already making is pressed off the turn; the fold lands when the seat's turn comes, after the seats in between have
   * acted. The stored public node of that fold is the state AT ITS TURN, not the state the decision read, so a replay
   * priced it against fewer opponents (Dec 21-25, PLO4 pool folds under 50 ms after the action before them: 153 of
   * 153 live folds, excess +12.4% +/- 2.8). `el` is the number of actions the hand's action list held in the snapshot
   * the early decision was asked on (0 = none yet): a reader rebuilds the hand as of that many actions, and a replay
   * that cannot must not count the node. Absent on every decision taken on its turn. No decision reads it.
   */
  readonly el?: number;
  /**
   * RECORD ONLY (2026-12-25, PLO lead-26 worker seat37): THE OPPONENTS THE ENGINE WAS ACTING FOR. The seats of the
   * opponents still in the hand that were sat out with chips behind and not all in when the decision was asked
   * (HorseEveryOpponentSatOut.satOutOpponentSeats of the snapshot's game state), ascending. Such a seat is dealt in
   * and the engine checks and folds for it; since #14409 the record's `or` counts it like any opponent, so nothing
   * else in the record says the Horse was facing a seat that folds to any bet (the grade of
   * horseBetsWhenEveryOpponentIsSatOut and the refit of HorseSatOutSeatFoldShare.json read it). Public state of the
   * hand, by seat, never by a person id. Absent when there is none. No decision reads it.
   * STORED AS ONE NUMBER, a bit per seat (seat 3 and seat 5 = 2^3 + 2^5 = 40; `(so >> seat) & 1` reads a seat), so the
   * largest record keeps the sixteen decisions a row holds whole (a list of ten seats cost one of them).
   */
  readonly so?: number;
  /** THE DRAW SEED THE DECISION RAN ON (2026-12-25, replay35), record only: see HorseDecisionRecordCore `rs`. */
  readonly rs?: number;
  /** WHAT THE WORKER RECEIVED OF THE SHARED RECORD (2026-12-27), record only: see HorseDecisionRecordCore `rk`. */
  readonly rk?: Array<[number, number, number, number]>;
  /**
   * THE TOURNAMENT CONTEXT THE DECISION READ (2026-12-25, PLO lead-26 worker tc40). RECORD ONLY; tournament decisions
   * only. The projection the table engine handed the decision (payout curve, field stacks, feed stacks, average stack,
   * next blinds, level clock, pools, status and issues) in the form of HorseTournamentContextRecord.ts: the block `k`
   * once per distinct snapshot of the hand, `r` (the action ordinal of the decision that carries the same block) on the
   * others, `x: 1` when the block was left out so that every record fits the row. No decision reads it.
   */
  readonly tc?: HorseDecisionRecordTournamentContext;
  /**
   * THE TRIAL STATE THE DECISION RAN UNDER (2026-12-26, PLO lead-27 worker trialsafe31). RECORD ONLY; only a decision
   * inside a running randomised option trial (HorseOptionTrial.ts) carries it: `[trial, applied, treated]`.
   *   trial    "t-" + the trial id (the prefix keeps the string clear of the row's no-card CHECK, which refuses any JSON
   *            string that starts with a rank and a suit: a bare id may start "7d");
   *   applied  1 = the Horse ACTED on the decision made with the trial's option flipped; 0 = it acted with the option as
   *            switched (an untreated hand, or a treated one whose change the screen refused or whose verdict was unread);
   *   treated  1 = the hand's arm is the flipped one.
   * It is the worker's own trial receipt of the acted answer (after a second look: the receipt
   * trialReceiptAfterSecondLook keeps), so it names what was acted on, decision by decision. Before it the applied
   * state was kept per HAND only (ca_horse_trial_receipts, one detached row for a hand the option changed), so a replay
   * could not tell which decisions of a treated hand ran flipped, and a lost receipt hid a treated hand. A decision
   * outside a trial (every decision while none runs) has none. No decision reads it.
   * Record: docs/horse-root-causes.d/a-decision-record-did-not-name-the-trial-state-it-ran-under.md
   */
  readonly tr?: HorseDecisionRecordTrialState;
}

/** `tr`: "t-<trial uuid>", applied (0 | 1), treated (0 | 1). */
export type HorseDecisionRecordTrialState = readonly [string, 0 | 1, 0 | 1];

const TRIAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const HORSE_DECISION_TRIAL_ID_PREFIX = 't-';

/**
 * `tr` from the worker's trial receipt of the acted answer ({ trialId, treated, applied }: the table side) or from a
 * stored `tr`; undefined when there is none or anything is malformed (a record never guesses a trial state).
 */
function cleanTrialState(value: unknown): HorseDecisionRecordTrialState | undefined {
  try {
    if (Array.isArray(value)) {
      const [t, ap, tr] = value as unknown[];
      if (
        value.length !== 3 ||
        typeof t !== 'string' ||
        !t.startsWith(HORSE_DECISION_TRIAL_ID_PREFIX) ||
        !TRIAL_UUID.test(t.slice(HORSE_DECISION_TRIAL_ID_PREFIX.length)) ||
        (ap !== 0 && ap !== 1) ||
        (tr !== 0 && tr !== 1) ||
        // an untreated hand is never flipped
        (ap === 1 && tr === 0)
      )
        return undefined;
      return [t, ap, tr];
    }
    if (!value || typeof value !== 'object') return undefined;
    const v = value as { trialId?: unknown; treated?: unknown; applied?: unknown };
    if (
      typeof v.trialId !== 'string' ||
      !TRIAL_UUID.test(v.trialId) ||
      typeof v.treated !== 'boolean' ||
      typeof v.applied !== 'boolean' ||
      (v.applied && !v.treated)
    )
      return undefined;
    return [`${HORSE_DECISION_TRIAL_ID_PREFIX}${v.trialId}`, v.applied ? 1 : 0, v.treated ? 1 : 0];
  } catch {
    return undefined;
  }
}

/** A stored `tr` read back: the trial id, whether the acted decision ran flipped, whether the hand was treated. */
export function horseDecisionTrialStateOf(
  tr: unknown
): { trialId: string; applied: boolean; treated: boolean } | null {
  const clean = Array.isArray(tr) ? cleanTrialState(tr) : undefined;
  return clean
    ? {
        trialId: clean[0].slice(HORSE_DECISION_TRIAL_ID_PREFIX.length),
        applied: clean[1] === 1,
        treated: clean[2] === 1,
      }
    : null;
}

/** The largest draw seed a record may hold: the worker's stream state is one unsigned 32-bit value, never 0. */
export const HORSE_DECISION_RNG_SEED_MAX = 0xffffffff;

/** A draw seed as the record may hold it (an integer 1..2^32-1), or undefined. Pure, total. */
export function cleanHorseDecisionRngSeed(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= HORSE_DECISION_RNG_SEED_MAX
    ? value
    : undefined;
}

/** The most actions an early look's snapshot may have held (a hand's own action list is far shorter). */
export const HORSE_DECISION_EARLY_LOOK_ACTIONS_MAX = 512;

/**
 * `el` of an early look from the game state it was asked on: the length of its action list. Pure, total; undefined when
 * the state carries no list.
 */
export function horseDecisionEarlyLookActionsOf(gameState: unknown): number | undefined {
  try {
    const h = (gameState as { actionHistory?: unknown } | null | undefined)?.actionHistory;
    return Array.isArray(h) ? cleanEarlyLookActions(h.length) : undefined;
  } catch {
    return undefined;
  }
}

function cleanEarlyLookActions(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= HORSE_DECISION_EARLY_LOOK_ACTIONS_MAX
    ? value
    : undefined;
}

/**
 * The own-VPIP floor read of one decision (record field `ov`): `{ h, v }` at a table (gameState.ownVpip: hands judged,
 * VPIP percent or null), `{ f, w, h, vh, le?, ff? }` in a Lightning pool (gameState.lightningVpipFloor: floor percent,
 * window, hands, voluntary hands, leaving entered, judged from the first hand).
 *
 * `fl: 1` (replay33, 2026-12-25), on either form or alone: the decision received gameState.ownVpipFloorLimpThisHand
 * (this Horse's accepted limp of this hand was the VPIP floor's own: vpipFloorLimpFoldsToARaise). The table engine and
 * the Lightning hand host remember that mark in memory only and the stored public node never carries it, so a replay
 * decided the Horse's next preflop decision of the hand without it (docs/horse-root-causes.d/
 * the-replay-never-had-the-floor-limp-mark-or-the-decision-time.md). Absent when the decision did not receive the mark.
 */
export type HorseDecisionRecordOwnVpip =
  | { readonly h: number; readonly v: number | null; readonly fl?: 1 }
  | {
      readonly f: number;
      readonly w: number;
      readonly h: number;
      readonly vh: number;
      readonly le?: 1;
      readonly ff?: 1;
      readonly fl?: 1;
    }
  | { readonly fl: 1 };

/**
 * The `ov` of a decision from the game state it was decided on: the table form when the state carries a floor above 0
 * and the seat's own figure, the pool form when it carries a Lightning pool floor; undefined otherwise. Pure, total.
 */
export function horseDecisionOwnVpipOf(gameState: unknown): HorseDecisionRecordOwnVpip | undefined {
  try {
    if (!gameState || typeof gameState !== 'object') return undefined;
    const gs = gameState as {
      vpipFloor?: unknown;
      ownVpipFloorLimpThisHand?: unknown;
      ownVpip?: { hands?: unknown; vpip?: unknown } | null;
      lightningVpipFloor?: {
        floor?: unknown;
        windowHands?: unknown;
        own?: {
          hands?: unknown;
          vpipHands?: unknown;
          leavingEntered?: unknown;
          fromFirstHand?: unknown;
        };
      } | null;
    };
    // the floor's own limp of this hand, as the decision received it; kept even where no figure can be (mark only)
    const mark = gs.ownVpipFloorLimpThisHand === true ? ({ fl: 1 } as const) : undefined;
    const lf = gs.lightningVpipFloor;
    if (lf && typeof lf === 'object')
      return (
        cleanOwnVpip({
          f: lf.floor,
          w: lf.windowHands,
          h: lf.own?.hands,
          vh: lf.own?.vpipHands,
          ...(lf.own?.leavingEntered === true ? { le: 1 } : {}),
          ...(lf.own?.fromFirstHand === true ? { ff: 1 } : {}),
          ...mark,
        }) ?? mark
      );
    if (!(Number(gs.vpipFloor) > 0) || !gs.ownVpip || typeof gs.ownVpip !== 'object') return mark;
    return cleanOwnVpip({ h: gs.ownVpip.hands, v: gs.ownVpip.vpip, ...mark }) ?? mark;
  } catch {
    return undefined;
  }
}

/** The game-state fields an `ov` stands for (the replay pins them back): the inverse of horseDecisionOwnVpipOf. */
export function horseDecisionOwnVpipGameState(ov: unknown):
  | { ownVpip: { hands: number; vpip: number | null }; ownVpipFloorLimpThisHand?: true }
  | {
      lightningVpipFloor: {
        floor: number;
        windowHands: number;
        own: {
          hands: number;
          vpipHands: number;
          leavingEntered?: boolean;
          fromFirstHand?: boolean;
        };
      };
      ownVpipFloorLimpThisHand?: true;
    }
  | { ownVpipFloorLimpThisHand: true }
  | null {
  const c = cleanOwnVpip(ov);
  if (!c) return null;
  const mark = c.fl === 1 ? ({ ownVpipFloorLimpThisHand: true } as const) : {};
  if ('f' in c)
    return {
      lightningVpipFloor: {
        floor: c.f,
        windowHands: c.w,
        own: {
          hands: c.h,
          vpipHands: c.vh,
          ...(c.le === 1 ? { leavingEntered: true } : {}),
          ...(c.ff === 1 ? { fromFirstHand: true } : {}),
        },
      },
      ...mark,
    };
  if ('h' in c) return { ownVpip: { hands: c.h, vpip: c.v }, ...mark };
  return { ownVpipFloorLimpThisHand: true };
}

const OWN_VPIP_COUNT_MAX = 1_000_000;
const count = (v: unknown): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= OWN_VPIP_COUNT_MAX ? v : null;
const percent = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100
    ? Math.round(v * 1000) / 1000
    : null;

/** An `ov` value cleaned to one of its two forms, or undefined. */
function cleanOwnVpip(value: unknown): HorseDecisionRecordOwnVpip | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const fl = v.fl === 1 ? { fl: 1 as const } : {};
  // the mark alone: a decision that received the floor-limp mark and no figure
  if (v.h === undefined && v.f === undefined && v.v === undefined)
    return v.fl === 1 ? { fl: 1 } : undefined;
  const h = count(v.h);
  if (h === null) return undefined;
  if (v.f !== undefined) {
    const f = percent(v.f);
    const w = count(v.w);
    const vh = count(v.vh);
    if (f === null || w === null || w === 0 || vh === null || vh > h) return undefined;
    return {
      f,
      w,
      h,
      vh,
      ...(v.le === 1 ? { le: 1 as const } : {}),
      ...(v.ff === 1 ? { ff: 1 as const } : {}),
      ...fl,
    };
  }
  if (v.v === null) return { h, v: null, ...fl };
  const pv = percent(v.v);
  return pv === null ? undefined : { h, v: pv, ...fl };
}

/** A record kept in memory until the hand is saved: the stored entry and the deciding player, never written. */
export interface PendingHorseDecisionRecord {
  readonly userId: string;
  readonly entry: HorseDecisionRecordEntry;
  /**
   * On the hand's last kept record only: how many more Horse decisions of this hand were noted after its list was
   * full (HORSE_DECISION_RECORDS_PER_HAND_MAX). The row step adds them to its own cut count; never written as is.
   */
  readonly cut?: number;
}

/** One row of public.ca_horse_decision_records. */
export interface HorseDecisionRecordRow {
  hand_id: string;
  played_at: string;
  has_human: boolean;
  tournament: boolean;
  game_variant: string;
  big_blind: number;
  /** the hand's records in order; when any was left out, the last element is the cut marker */
  decisions: Array<HorseDecisionRecordEntry | HorseDecisionRecordCutMarker>;
}

const LABEL = /^[a-z][A-Za-z0-9_:>./-]{0,95}$/;
/** A card token standing alone or in a run (As, AsKd, Th9c...), delimited by anything that is not a letter or digit. */
const CARD_TOKEN = /(^|[^A-Za-z0-9])(?:[2-9TJQKA][shdc])+(?=$|[^A-Za-z0-9])/;

/** True when text holds a card token anywhere (a label holding one is refused). */
export function horseDecisionTextHasCard(text: string): boolean {
  return CARD_TOKEN.test(text);
}

/** A label as the record may hold it, or null: closed alphabet, lowercase first, at most 96 characters, never a card. */
export function horseDecisionRecordLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (!LABEL.test(value)) return null;
  if (CARD_TOKEN.test(value)) return null;
  return value;
}

/** The engine action word of a kind (jam is all_in; raiseTo is raise), or null. */
export function horseDecisionActionKind(value: unknown): HorseDecisionActionKind | null {
  if (typeof value !== 'string') return null;
  if (value === 'jam' || value === 'allin') return 'all_in';
  if (value === 'raiseTo') return 'raise';
  return KINDS.has(value) ? (value as HorseDecisionActionKind) : null;
}

const round = (n: number, unit: 'chips' | 'pool_pct'): number =>
  unit === 'chips' ? Math.round(n * 100) / 100 : Math.round(n * 10000) / 10000;

const wager = (k: HorseDecisionActionKind): boolean => k === 'bet' || k === 'raise';

interface PricedCandidate {
  kind: HorseDecisionActionKind;
  amount: number | null;
  ev: number;
}

/**
 * One site's EV entry against the decided action: the chosen action's EV is the candidate of the same kind (a bet
 * and a raise are one wager family; an all-in may be priced as the largest wager) nearest the decided amount; the
 * best alternative is the highest-EV candidate of another kind or, for a wager, another size. Null when nothing fits.
 */
export function horseDecisionEvEntry(
  site: string,
  unit: 'chips' | 'pool_pct',
  candidates: ReadonlyArray<{ action: unknown; amount?: unknown; ev: unknown }>,
  decided: { action: unknown; amount?: unknown }
): HorseDecisionRecordEv | null {
  try {
    const k = horseDecisionRecordLabel(site);
    const kind = horseDecisionActionKind(decided.action);
    if (k === null || kind === null) return null;
    const amount =
      typeof decided.amount === 'number' && Number.isFinite(decided.amount) ? decided.amount : null;
    const priced: PricedCandidate[] = [];
    for (const c of candidates.slice(0, 16)) {
      const ck = horseDecisionActionKind(c?.action);
      if (ck === null || typeof c.ev !== 'number' || !Number.isFinite(c.ev)) continue;
      priced.push({
        kind: ck,
        amount: typeof c.amount === 'number' && Number.isFinite(c.amount) ? c.amount : null,
        ev: c.ev,
      });
    }
    if (priced.length === 0) return null;
    let same = priced.filter((p) => (wager(kind) ? wager(p.kind) : p.kind === kind));
    if (same.length === 0 && kind === 'all_in') {
      const wagers = priced.filter((p) => wager(p.kind) && p.amount !== null);
      if (wagers.length > 0) {
        const top = Math.max(...wagers.map((p) => p.amount as number));
        same = wagers.filter((p) => p.amount === top);
      }
    }
    let chosen: PricedCandidate | null = null;
    for (const p of same) {
      if (chosen === null) chosen = p;
      else if (amount !== null && p.amount !== null && chosen.amount !== null) {
        if (Math.abs(p.amount - amount) < Math.abs(chosen.amount - amount)) chosen = p;
      }
    }
    let best: PricedCandidate | null = null;
    for (const p of priced) {
      if (p === chosen) continue;
      if (chosen !== null && p.kind === chosen.kind && p.amount === chosen.amount) continue;
      if (best === null || p.ev > best.ev) best = p;
    }
    if (chosen === null && best === null) return null;
    return {
      k,
      u: unit,
      c: chosen === null ? null : round(chosen.ev, unit),
      b: best === null ? null : round(best.ev, unit),
      ba: best === null ? null : best.kind,
    };
  } catch {
    return null;
  }
}

function pushLabel(list: string[], value: unknown): void {
  if (list.length >= HORSE_DECISION_ROUTE_TRAIL_MAX) return;
  const label = horseDecisionRecordLabel(value);
  if (label !== null && !list.includes(label)) list.push(label);
}

const kindWord = (a: { action?: unknown } | null | undefined): string =>
  a === null || a === undefined ? 'none' : (horseDecisionActionKind(a.action) ?? 'other');

/** The EV entries the decision's own receipts carry, most specific first. */
function receiptEvEntries(d: HorseDecision): HorseDecisionRecordEv[] {
  const out: HorseDecisionRecordEv[] = [];
  const decided = { action: d.action, amount: d.amount };
  const add = (e: HorseDecisionRecordEv | null): void => {
    if (e !== null && out.length < HORSE_DECISION_EV_ENTRIES_MAX) out.push(e);
  };
  try {
    const core = d.omahaMathCore?.core;
    if (core && Array.isArray(core.evs))
      add(horseDecisionEvEntry('omaha_math_core', 'chips', core.evs, decided));
  } catch {
    /* evidence only */
  }
  try {
    const t = d.tournamentUtility;
    if (t && Array.isArray(t.candidates)) {
      add(
        horseDecisionEvEntry(
          'tournament_utility',
          'pool_pct',
          t.candidates.map((c) => ({ action: c.action, amount: c.amount, ev: c.combinedUtility })),
          decided
        )
      );
      add(
        horseDecisionEvEntry(
          'tournament_utility_chips',
          'chips',
          t.candidates.map((c) => ({ action: c.action, amount: c.amount, ev: c.chipEv })),
          decided
        )
      );
    }
  } catch {
    /* evidence only */
  }
  try {
    const r = d.omahaReraisedRaise;
    if (r)
      add(
        horseDecisionEvEntry(
          'omaha_reraised_raise',
          'chips',
          [
            { action: 'fold', ev: 0 },
            { action: 'call', ev: r.evCall },
            { action: 'raise', ev: r.evRaise },
          ],
          decided
        )
      );
  } catch {
    /* evidence only */
  }
  try {
    const r = d.omahaPreflopThreeWay;
    if (r)
      add(
        horseDecisionEvEntry(
          'omaha_preflop_three_way',
          'chips',
          [
            { action: 'fold', ev: 0 },
            { action: 'call', ev: r.evCall },
            ...(r.evRaise === null ? [] : [{ action: 'raise', ev: r.evRaise }]),
          ],
          decided
        )
      );
  } catch {
    /* evidence only */
  }
  try {
    const r = d.oopReraiseRangeHolds;
    if (r?.ev)
      add(
        horseDecisionEvEntry(
          'oop_reraise',
          'chips',
          [
            { action: 'fold', ev: 0 },
            ...(r.ev.call === null ? [] : [{ action: 'call', ev: r.ev.call }]),
            { action: 'raise', ev: r.ev.threeBet },
          ],
          decided
        )
      );
  } catch {
    /* evidence only */
  }
  return out;
}

/**
 * The worker's part of a decision's record, built after the decision is final from what it already carries and what
 * its scope recorded (rule receipts, tournament sources, priced sites). Synchronous, pure, bounded, total: on any
 * failure the record says `unrecorded`, and nothing here writes to the decision.
 */
export function buildHorseDecisionRecordCore(
  decision: HorseDecision,
  scope: {
    ruleReceipts?: readonly DecisionRuleReceipt[] | null;
    tournamentNote?: DecisionTournamentNote | null;
    evSites?: readonly DecisionEvSite[] | null;
    /** RECORD ONLY: the reference exit taken and what it compared (BrainTelemetry decisionBranchSoFar) */
    branch?: DecisionBranchNote | null;
    /** RECORD ONLY: [seat, hands] of each live opponent in the deciding worker's memory, read after the decision */
    opponentRecords?: unknown;
    /** RECORD ONLY: the observer view the decision ran in (observerReads.ts viewNote) */
    observerView?: unknown;
    /** RECORD ONLY: what the worker received of the shared record (opponentRecordReceivedBySeat of its request) */
    recordReceived?: unknown;
    /** RECORD ONLY: the equity load governor's scale this decision ran at */
    governorScale?: unknown;
    /** RECORD ONLY: the acted decision's compute time, ms */
    computeMs?: unknown;
    /** RECORD ONLY: the value the worker restored its random stream to before this decision (`rngBefore`) */
    rngSeed?: unknown;
  } = {}
): HorseDecisionRecordCore {
  try {
    const d = decision;
    const rt: string[] = [];
    let preflopRoute: string | null = null;
    const pa = d.preflopAuthority;
    if (pa && typeof pa === 'object') {
      const intent = pa.intent;
      if (intent?.receipt) {
        preflopRoute = `pf_receipt:${intent.receipt}`;
        pushLabel(rt, preflopRoute);
      }
      const events = Array.isArray(pa.events) ? pa.events : [];
      const last = events.length > 0 ? events[events.length - 1] : null;
      if (last?.branch) {
        const label = `pf_branch:${last.branch}`;
        pushLabel(rt, label);
        preflopRoute ??= label;
      }
      if (intent?.a) {
        const label = `pf_intent:${intent.a}`;
        pushLabel(rt, label);
        preflopRoute ??= label;
      }
      if (pa.intentSwap?.by) pushLabel(rt, `pf_swap:${pa.intentSwap.by}`);
    }
    const t6 = d.tournamentPreflopAttribution;
    if (t6 && typeof t6 === 'object' && t6.route) {
      const label = `t6:${t6.route}:${t6.reason}`;
      pushLabel(rt, label);
      if (t6.route !== 'legacy_preflop') preflopRoute = label;
    }
    const sources = scope.tournamentNote?.sources ?? [];
    for (const s of sources) pushLabel(rt, `src:${s}`);
    const rules = scope.ruleReceipts ?? [];
    let lastRule: string | null = null;
    for (const r of rules) {
      const label = horseDecisionRecordLabel(
        `rule:${r.receipt}:${kindWord(r.before)}>${kindWord(r.after)}`
      );
      if (label === null) continue;
      pushLabel(rt, label);
      lastRule = `rule:${r.receipt}`;
    }
    // the rules after the reference exit that replaced its action or size, by name (HorseDecisionBranch namedStep)
    let lastStep: string | null = null;
    for (const st of scope.branch?.steps ?? []) {
      if (!isHorseDecisionStep(st.step)) continue;
      pushLabel(
        rt,
        `step:${st.step}:${kindWord({ action: st.before })}>${kindWord({ action: st.after })}`
      );
      lastStep = `step:${st.step}`;
    }
    let lastNode: string | null = null;
    const transitions = d.policyGraph?.transitions;
    if (Array.isArray(transitions))
      for (const t of transitions)
        if (t?.changed === true && t.node !== 'timing') {
          pushLabel(rt, `node:${t.node}`);
          lastNode = `node:${t.node}`;
        }
    // an option that answered after the graph was sealed: the last thing that changed the action
    let lastLate: string | null = null;
    for (const row of d.lateAnswers ?? []) {
      pushLabel(rt, `late:${row.option}:${kindWord(row.before)}>${kindWord(row.after)}`);
      lastLate = `late:${row.option}`;
    }
    if (d.continuationGuard) pushLabel(rt, `guard:${d.continuationGuard}`);
    const own = d.policyOwnership;
    if (own && own.outcome === 'computed') pushLabel(rt, `owner:${own.owner}:${own.mode}`);
    const coreApplied = d.omahaMathCore?.applied === true && d.omahaMathCore.owned !== false;
    if (coreApplied) pushLabel(rt, 'core:omaha_math_core');
    if (d.tournamentUtility?.overrodeBaseline === true) pushLabel(rt, 'utility:overrode_baseline');
    if (d.policyFallback) pushLabel(rt, `fallback:${d.policyFallback}`);

    const r =
      (d.policyFallback ? horseDecisionRecordLabel(`fallback:${d.policyFallback}`) : null) ??
      (lastLate !== null ? horseDecisionRecordLabel(lastLate) : null) ??
      (lastRule !== null ? horseDecisionRecordLabel(lastRule) : null) ??
      (lastStep !== null ? horseDecisionRecordLabel(lastStep) : null) ??
      (lastNode !== null && lastNode !== 'node:reference'
        ? horseDecisionRecordLabel(lastNode)
        : null) ??
      (coreApplied ? 'core:omaha_math_core' : null) ??
      (sources.length > 0
        ? horseDecisionRecordLabel(`src:${sources[sources.length - 1]}`)
        : null) ??
      (preflopRoute !== null ? horseDecisionRecordLabel(preflopRoute) : null) ??
      'reference';

    const ev = receiptEvEntries(d);
    // The engine's priced sites: the last one that priced the decided action, else the last one.
    const sites = scope.evSites ?? [];
    if (sites.length > 0 && ev.length < HORSE_DECISION_EV_ENTRIES_MAX) {
      const decided = { action: d.action, amount: d.amount };
      let entry: HorseDecisionRecordEv | null = null;
      for (let i = sites.length - 1; i >= 0 && entry === null; i--) {
        const e = horseDecisionEvEntry(sites[i].site, 'chips', sites[i].candidates, decided);
        if (e !== null && e.c !== null) entry = e;
      }
      entry ??= horseDecisionEvEntry(
        sites[sites.length - 1].site,
        'chips',
        sites[sites.length - 1].candidates,
        decided
      );
      if (entry !== null) ev.push(entry);
    }
    const or = cleanOpponentRecords(scope.opponentRecords);
    const om = cleanHorseDecisionRecordView(scope.observerView);
    const cs = budgetStopsOf(d);
    const gs = cleanGovernorScale(scope.governorScale);
    const sk =
      typeof scope.computeMs === 'number' &&
      Number.isFinite(scope.computeMs) &&
      scope.computeMs > HORSE_DECISION_SHADOW_ACTED_BUDGET_MS;
    const rs = cleanHorseDecisionRngSeed(scope.rngSeed);
    const rk = cleanRecordReceived(scope.recordReceived);
    return {
      r,
      ...(rt.length > 0 ? { rt } : {}),
      ...(ev.length > 0 ? { ev } : {}),
      ...branchFields(scope.branch, d.action),
      ...(or ? { or } : {}),
      ...(cs ? { cs } : {}),
      ...(gs !== undefined ? { gs } : {}),
      ...(sk ? { sk: 1 as const } : {}),
      ...(om ? { om } : {}),
      ...(rs !== undefined ? { rs } : {}),
      ...(rk ? { rk } : {}),
    };
  } catch {
    return { r: 'unrecorded' };
  }
}

/** What the worker received as the record may hold it: [seat, exact, other, games], one per seat, bounded. */
function cleanRecordReceived(value: unknown): Array<[number, number, number, number]> | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: Array<[number, number, number, number]> = [];
  const seen = new Set<number>();
  const hands = (x: unknown): number | null =>
    typeof x === 'number' && Number.isFinite(x) && x >= 0
      ? Math.min(HORSE_DECISION_OPPONENT_RECORD_HANDS_MAX, Math.floor(x))
      : null;
  for (const e of value) {
    if (out.length >= HORSE_DECISION_OPPONENT_RECORDS_MAX) break;
    if (!Array.isArray(e) || e.length !== 4) continue;
    const seat: unknown = e[0];
    if (
      typeof seat !== 'number' ||
      !Number.isInteger(seat) ||
      seat < 0 ||
      seat > HORSE_DECISION_RECORD_SEAT_MAX ||
      seen.has(seat)
    )
      continue;
    const exact = e[1] === -1 ? -1 : hands(e[1]);
    const other = hands(e[2]);
    const games = hands(e[3]);
    if (exact === null || other === null || games === null) continue;
    seen.add(seat);
    out.push(exact === -1 ? [seat, -1, 0, 0] : [seat, exact, other, games]);
  }
  return out.length > 0 ? out : undefined;
}

/** The opponent record sizes as the record may hold them: [seat, hands] pairs, one per seat, bounded; or undefined. */
function cleanOpponentRecords(value: unknown): Array<[number, number]> | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: Array<[number, number]> = [];
  const seen = new Set<number>();
  for (const pair of value) {
    if (out.length >= HORSE_DECISION_OPPONENT_RECORDS_MAX) break;
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const seat: unknown = pair[0];
    const hands: unknown = pair[1];
    if (
      typeof seat !== 'number' ||
      !Number.isInteger(seat) ||
      seat < 0 ||
      seat > HORSE_DECISION_RECORD_SEAT_MAX ||
      seen.has(seat)
    )
      continue;
    if (typeof hands !== 'number' || !Number.isFinite(hands) || hands < 0) continue;
    seen.add(seat);
    out.push([seat, Math.min(HORSE_DECISION_OPPONENT_RECORD_HANDS_MAX, Math.floor(hands))]);
  }
  return out.length > 0 ? out : undefined;
}

/** The governor scale as the record may hold it: a number in (0, 1), two decimals; undefined at 1 or unreadable. */
function cleanGovernorScale(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || !(value > 0) || !(value < 1))
    return undefined;
  const rounded = Math.round(value * 100) / 100;
  return rounded > 0 && rounded < 1 ? rounded : undefined;
}

const BUDGET_STOP_REASONS: ReadonlySet<string> = new Set(HORSE_DECISION_BUDGET_STOP_REASONS);
const BUDGET_STOP_LABELS: ReadonlySet<string> = new Set(
  HORSE_DECISION_BUDGET_STOP_SITES.flatMap((site) =>
    HORSE_DECISION_BUDGET_STOP_REASONS.map((reason) => `${site}:${reason}`)
  )
);

/** The utility evaluations a budget stopped, read from the receipts the decision already carries. */
function budgetStopsOf(d: HorseDecision): string[] | undefined {
  const out: string[] = [];
  const add = (site: (typeof HORSE_DECISION_BUDGET_STOP_SITES)[number], receipt: unknown): void => {
    try {
      const reason = (receipt as { utilityUnavailableReason?: unknown } | null | undefined)
        ?.utilityUnavailableReason;
      if (typeof reason === 'string' && BUDGET_STOP_REASONS.has(reason))
        out.push(`${site}:${reason}`);
    } catch {
      /* evidence only */
    }
  };
  add('phase13', d.jointPolicy);
  add('omaha_variant', d.omahaVariantPolicy);
  add('remaining_variant', d.remainingVariantPolicy);
  add('plo4', d.plo4Policy);
  return out.length > 0 ? out : undefined;
}

/** The budget stops as a stored record may hold them (the closed `<site>:<reason>` set), or undefined. */
function cleanBudgetStops(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const v of value) {
    if (out.length >= BUDGET_STOP_LABELS.size) break;
    if (typeof v === 'string' && BUDGET_STOP_LABELS.has(v) && !out.includes(v)) out.push(v);
  }
  return out.length > 0 ? out : undefined;
}

function cleanEv(value: unknown): HorseDecisionRecordEv[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: HorseDecisionRecordEv[] = [];
  for (const e of value.slice(0, HORSE_DECISION_EV_ENTRIES_MAX)) {
    if (!e || typeof e !== 'object') continue;
    const k = horseDecisionRecordLabel((e as { k?: unknown }).k);
    const u = (e as { u?: unknown }).u;
    if (k === null || (u !== 'chips' && u !== 'pool_pct')) continue;
    const num = (n: unknown): number | null =>
      typeof n === 'number' && Number.isFinite(n) ? round(n, u) : null;
    const c = num((e as { c?: unknown }).c);
    const b = num((e as { b?: unknown }).b);
    const ba = horseDecisionActionKind((e as { ba?: unknown }).ba);
    if (c === null && b === null) continue;
    out.push({ k, u, c, b, ba: b === null ? null : ba });
  }
  return out.length > 0 ? out : undefined;
}

function cleanLabels(value: unknown, max: number): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const v of value) {
    if (out.length >= max) break;
    const label = horseDecisionRecordLabel(v);
    if (label !== null && !out.includes(label)) out.push(label);
  }
  return out.length > 0 ? out : undefined;
}

/** The HUD read instants as the record may hold them: [seat, epoch ms] pairs, one per seat, bounded; or undefined. */
function cleanHudReadInstants(value: unknown): Array<[number, number]> | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: Array<[number, number]> = [];
  const seen = new Set<number>();
  for (const pair of value) {
    if (out.length >= HORSE_DECISION_HUD_READ_INSTANTS_MAX) break;
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const seat: unknown = pair[0];
    const at: unknown = pair[1];
    if (
      typeof seat !== 'number' ||
      !Number.isInteger(seat) ||
      seat < 0 ||
      seat > HORSE_DECISION_RECORD_SEAT_MAX ||
      seen.has(seat)
    )
      continue;
    if (typeof at !== 'number' || !Number.isSafeInteger(at) || at <= 0) continue;
    seen.add(seat);
    out.push([seat, at]);
  }
  return out.length > 0 ? out : undefined;
}

/** The option receipt texts of a decision (`<option>:<before|none>><after>`), as labels. */
function optionReceiptLabels(receipts: unknown): string[] | undefined {
  if (!Array.isArray(receipts)) return undefined;
  const out: string[] = [];
  for (const r of receipts.slice(0, HORSE_DECISION_OPTION_RECEIPTS_MAX)) {
    if (!r || typeof r !== 'object') continue;
    const option = (r as { option?: unknown }).option;
    const before = (r as { before?: unknown }).before;
    const after = (r as { after?: unknown }).after;
    const b = before === null ? 'none' : horseDecisionActionKind(before);
    const a = horseDecisionActionKind(after);
    if (typeof option !== 'string' || b === null || a === null) continue;
    const label = horseDecisionRecordLabel(`${option}:${b}>${a}`);
    if (label !== null && !out.includes(label)) out.push(label);
  }
  return out.length > 0 ? out : undefined;
}

const EQUITY_SOURCES: ReadonlySet<string> = new Set(HORSE_DECISION_EQUITY_SOURCES);
/** A share kept to 4 decimals. A bar can sit a little outside 0..1 (premiums added to a price); beyond 2 it is refused. */
const share = (v: unknown, lo: number, hi: number): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi
    ? Math.round(v * 10000) / 10000 + 0
    : undefined;

/** An `in` value cleaned to its closed form, or undefined. */
function cleanInputs(value: unknown): HorseDecisionRecordInputs | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const e = share(v.e, 0, 1);
  if (e === undefined || typeof v.s !== 'string' || !EQUITY_SOURCES.has(v.s)) return undefined;
  const q = share(v.q, -1, 2);
  const p = share(v.p, 0, 2);
  const n = share(v.n, -1, 2);
  return {
    s: v.s as HorseDecisionRecordInputs['s'],
    e,
    ...(q !== undefined && q !== e ? { q } : {}),
    ...(p !== undefined ? { p } : {}),
    ...(n !== undefined ? { n } : {}),
  };
}

/** The record fields of a decision's branch note against the action it finally took. Pure; never throws. */
function branchFields(
  note: DecisionBranchNote | null | undefined,
  finalAction: unknown
): Pick<HorseDecisionRecordCore, 'b' | 'ba' | 'in'> {
  if (!note || !isHorseDecisionBranch(note.code)) return {};
  const at = horseDecisionActionKind(note.action);
  const inputs = cleanInputs({
    s: note.source,
    e: note.equity,
    q: note.judged ?? undefined,
    p: note.price ?? undefined,
    n: note.bar ?? undefined,
  });
  return {
    b: note.code,
    ...(at !== null && at !== horseDecisionActionKind(finalAction) ? { ba: at } : {}),
    ...(inputs ? { in: inputs } : {}),
  };
}

/** One stored entry rebuilt from closed fields only, or null. Never throws. */
export function horseDecisionRecordEntry(
  core: unknown,
  node: {
    seat: unknown;
    actionOrdinal: unknown;
    executed: unknown;
    decided?: unknown;
    fallback?: unknown;
    optionReceipts?: unknown;
    /** RECORD ONLY: OpponentHudStore opponentHudReadInstantsBySeat of this decision's snapshot, kept beside it */
    hudReadInstants?: unknown;
    /** RECORD ONLY: the decision-worker shard that owns this table (horseDecisionShard of the turn's fence) */
    workerShard?: unknown;
    /** RECORD ONLY: the own-VPIP floor read of this decision (horseDecisionOwnVpipOf of its snapshot's game state) */
    ownVpip?: unknown;
    /** RECORD ONLY: the actions the hand held when an early look was asked (horseDecisionEarlyLookActionsOf) */
    earlyLookActions?: unknown;
    /** RECORD ONLY: OpponentHudStore opponentKnowledgeHeldBySeat of this decision's snapshot, kept beside it */
    knowledgeHeld?: unknown;
    /** RECORD ONLY: the sat-out opponents still in the hand (HorseEveryOpponentSatOut.satOutOpponentSeats) */
    satOutSeats?: unknown;
    /** RECORD ONLY: the tournament context this decision read (horseTournamentContextRecordOf of its game state) */
    tournamentContext?: unknown;
    /** RECORD ONLY: the worker's trial receipt of the acted answer, when the decision was inside a running trial */
    trial?: unknown;
  }
): HorseDecisionRecordEntry | null {
  try {
    const o = node.actionOrdinal;
    const s = node.seat;
    if (
      typeof o !== 'number' ||
      !Number.isInteger(o) ||
      o < 0 ||
      o > HORSE_DECISION_RECORD_ORDINAL_MAX
    )
      return null;
    if (
      typeof s !== 'number' ||
      !Number.isInteger(s) ||
      s < 0 ||
      s > HORSE_DECISION_RECORD_SEAT_MAX
    )
      return null;
    const a = horseDecisionActionKind(node.executed);
    if (a === null) return null;
    const d = horseDecisionActionKind(node.decided);
    const c = core && typeof core === 'object' ? (core as Record<string, unknown>) : null;
    const r = horseDecisionRecordLabel(c?.r) ?? (c === null ? 'no_worker_record' : 'unrecorded');
    const rt = cleanLabels(c?.rt, HORSE_DECISION_ROUTE_TRAIL_MAX);
    const ev = cleanEv(c?.ev);
    const op = optionReceiptLabels(node.optionReceipts);
    const hi = cleanHudReadInstants(node.hudReadInstants);
    const or = cleanOpponentRecords(c?.or);
    const cs = cleanBudgetStops(c?.cs);
    const gs = cleanGovernorScale(c?.gs);
    const sk = c?.sk === 1;
    const om = cleanHorseDecisionRecordView(c?.om);
    const w =
      typeof node.workerShard === 'number' &&
      Number.isInteger(node.workerShard) &&
      node.workerShard >= 0 &&
      node.workerShard <= HORSE_DECISION_WORKER_SHARD_MAX
        ? node.workerShard
        : undefined;
    const ov = cleanOwnVpip(node.ownVpip);
    const el = cleanEarlyLookActions(node.earlyLookActions);
    const rs = cleanHorseDecisionRngSeed(c?.rs);
    const rk = cleanRecordReceived(c?.rk);
    const tc = cleanHorseTournamentContextRecord(node.tournamentContext);
    const held = Array.isArray(node.knowledgeHeld) ? (node.knowledgeHeld as unknown[]) : [];
    const kh = cleanOpponentRecords(
      held.map((p) => (Array.isArray(p) && p.length === 3 ? p.slice(0, 2) : p))
    );
    const kf = cleanOpponentRecords(
      held.map((p) => (Array.isArray(p) && p.length === 3 ? [p[0], p[2]] : null))
    );
    const so = cleanSatOutSeats(node.satOutSeats);
    const tr = cleanTrialState(node.trial);
    const b = isHorseDecisionBranch(c?.b) ? c.b : undefined;
    const ba = b === undefined ? null : horseDecisionActionKind(c?.ba);
    const inputs = b === undefined ? undefined : cleanInputs(c?.in);
    return {
      o,
      s,
      a,
      ...(d !== null && d !== a ? { d } : {}),
      ...(node.fallback === true ? { fb: 1 as const } : {}),
      r,
      ...(rt ? { rt } : {}),
      ...(op ? { op } : {}),
      ...(ev ? { ev } : {}),
      ...(hi ? { hi } : {}),
      ...(or ? { or } : {}),
      ...(cs ? { cs } : {}),
      ...(gs !== undefined ? { gs } : {}),
      ...(sk ? { sk: 1 as const } : {}),
      ...(om ? { om } : {}),
      ...(w !== undefined ? { w } : {}),
      ...(ov ? { ov } : {}),
      ...(kh ? { kh } : {}),
      ...(kf ? { kf } : {}),
      ...(b !== undefined ? { b } : {}),
      ...(ba !== null ? { ba } : {}),
      ...(inputs ? { in: inputs } : {}),
      ...(el !== undefined ? { el } : {}),
      ...(so !== undefined ? { so } : {}),
      ...(rs !== undefined ? { rs } : {}),
      ...(rk ? { rk } : {}),
      ...(tc !== undefined ? { tc } : {}),
      ...(tr !== undefined ? { tr } : {}),
    };
  } catch {
    return null;
  }
}

/** The widest table seat a sat-out seat can hold (`so` is a bit per seat, 1 to 10). */
export const HORSE_DECISION_SAT_OUT_SEAT_MAX = 10;

/**
 * `so` from a list of seats (the table side) or from a stored number: one bit per distinct whole seat
 * 1..HORSE_DECISION_SAT_OUT_SEAT_MAX; undefined when there is none or anything is malformed.
 */
function cleanSatOutSeats(value: unknown): number | undefined {
  const max = HORSE_DECISION_SAT_OUT_SEAT_MAX;
  if (typeof value === 'number')
    return Number.isInteger(value) && value >= 2 && value < 2 ** (max + 1) && value % 2 === 0
      ? value
      : undefined;
  if (!Array.isArray(value) || value.length === 0 || value.length > max) return undefined;
  let bits = 0;
  for (const v of value) {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > max) return undefined;
    if ((bits >> v) & 1) return undefined;
    bits |= 1 << v;
  }
  return bits;
}

/** The seats a stored `so` names, ascending ([] for anything that is not one). Pure, total. */
export function horseDecisionSatOutSeatsOf(so: unknown): number[] {
  const bits = cleanSatOutSeats(so);
  if (bits === undefined) return [];
  const out: number[] = [];
  for (let s = 1; s <= HORSE_DECISION_SAT_OUT_SEAT_MAX; s++) if ((bits >> s) & 1) out.push(s);
  return out;
}

/**
 * Keep one accepted Horse decision's record in the hand's list. Called by the table engine and the Lightning hand
 * host after the action was accepted; in memory, bounded, synchronous; never throws, never reads or changes the
 * decision beyond copying closed fields.
 */
export function noteHorseDecisionRecord(
  list: PendingHorseDecisionRecord[],
  userId: unknown,
  core: unknown,
  node: Parameters<typeof horseDecisionRecordEntry>[1]
): void {
  try {
    if (!Array.isArray(list)) return;
    if (typeof userId !== 'string' || userId.length === 0) return;
    const entry = horseDecisionRecordEntry(core, node);
    if (entry === null) return;
    if (list.length < HORSE_DECISION_RECORDS_PER_HAND_MAX) {
      list.push({ userId, entry });
      return;
    }
    // full: the decision is not kept, and it is counted on the last kept record (the row writes the count)
    const last = list[list.length - 1];
    list[list.length - 1] = { ...last, cut: cutCount(last?.cut) + 1 };
  } catch {
    /* a record is evidence; it never endangers the action being taken */
  }
}

/** The hand's records as the settlement snapshot carries them: a plain copy, or undefined when there is none. */
export function horseDecisionRecordsCopy(list: unknown): PendingHorseDecisionRecord[] | undefined {
  try {
    if (!Array.isArray(list) || list.length === 0) return undefined;
    return (list as PendingHorseDecisionRecord[])
      .slice(0, HORSE_DECISION_RECORDS_PER_HAND_MAX)
      .map((p) =>
        cutCount(p.cut) > 0
          ? { userId: p.userId, entry: p.entry, cut: cutCount(p.cut) }
          : { userId: p.userId, entry: p.entry }
      );
  } catch {
    return undefined;
  }
}

/** A cut count read back from a pending record: a whole number of at least 0, else 0. */
function cutCount(v: unknown): number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : 0;
}

const VARIANT = /^[a-z0-9_]{1,32}$/;
const OPTION_TEXT = /^([A-Za-z][A-Za-z0-9]{0,63}):([a-z_]+)>([a-z_]+)$/;

/** What horseDecisionRecordEntry is called with: the worker's core and the table's node. */
export interface HorseDecisionRecordEntryInputs {
  core: Record<string, unknown>;
  node: Parameters<typeof horseDecisionRecordEntry>[1];
}

const toCore =
  (key: string) =>
  (value: unknown, into: HorseDecisionRecordEntryInputs): void => {
    into.core[key] = value;
  };

/**
 * THE ONE DECLARED FIELD LIST OF A STORED ENTRY (2026-12-20, PLO lead-24 worker recrow24). RECORD ONLY.
 *
 * Every key a stored entry may carry, and where horseDecisionRecordEntry reads it from (the worker's core or the
 * table's node). The row step (horseDecisionRecordRow) re-cleans each entry by turning it back into those inputs
 * through THIS table and calling horseDecisionRecordEntry again, so the row carries exactly what the entry carried.
 *
 * WHY: until this date the row step rebuilt each entry from a hand-written list ({ r, rt, ev } plus seat, ordinal,
 * action and option receipts). #13692 (or, cs, gs, sk, w) and #13676 (hi) added fields to the entry and not to that
 * list, so from December 19 1:01 AM every one of them was dropped just before the write: 0 of 101,348 stored records
 * carried any. The laws tested the entry, not the written row.
 *
 * GUARD: the table is mapped over every key of HorseDecisionRecordEntry (`-?`), so a field added to the entry type and
 * not here fails the type check; and the law aStoredDecisionRecordKeepsEveryEntryField takes a full entry through
 * entry -> row -> the exact JSON handed to the database (and the spill) and fails on any declared field missing.
 */
const ENTRY_FIELD_INPUTS: {
  readonly [K in keyof HorseDecisionRecordEntry]-?: (
    value: unknown,
    into: HorseDecisionRecordEntryInputs
  ) => void;
} = {
  o: (v, into) => {
    into.node.actionOrdinal = v;
  },
  s: (v, into) => {
    into.node.seat = v;
  },
  a: (v, into) => {
    into.node.executed = v;
  },
  d: (v, into) => {
    into.node.decided = v;
  },
  fb: (v, into) => {
    into.node.fallback = v === 1;
  },
  r: toCore('r'),
  rt: toCore('rt'),
  op: (v, into) => {
    into.node.optionReceipts = Array.isArray(v)
      ? (v as unknown[]).map((t) => {
          const m = typeof t === 'string' ? OPTION_TEXT.exec(t) : null;
          return m ? { option: m[1], before: m[2] === 'none' ? null : m[2], after: m[3] } : null;
        })
      : undefined;
  },
  ev: toCore('ev'),
  hi: (v, into) => {
    into.node.hudReadInstants = v;
  },
  or: toCore('or'),
  cs: toCore('cs'),
  gs: toCore('gs'),
  sk: toCore('sk'),
  om: toCore('om'),
  w: (v, into) => {
    into.node.workerShard = v;
  },
  ov: (v, into) => {
    into.node.ownVpip = v;
  },
  kh: (v, into) => {
    into.node.knowledgeHeld = v;
  },
  // the third count of the same triples; `kh` stands before `kf` in this table, so its pairs are already there
  kf: (v, into) => {
    const filed = new Map((cleanOpponentRecords(v) ?? []).map(([seat, n]) => [seat, n]));
    if (Array.isArray(into.node.knowledgeHeld))
      into.node.knowledgeHeld = (into.node.knowledgeHeld as [number, number][]).map((p) =>
        filed.has(p[0]) ? [p[0], p[1], filed.get(p[0])] : p
      );
  },
  b: toCore('b'),
  ba: toCore('ba'),
  in: toCore('in'),
  el: (v, into) => {
    into.node.earlyLookActions = v;
  },
  so: (v, into) => {
    into.node.satOutSeats = v;
  },
  rs: toCore('rs'),
  rk: toCore('rk'),
  tc: (v, into) => {
    into.node.tournamentContext = v;
  },
  tr: (v, into) => {
    into.node.trial = v;
  },
};

/**
 * WHICH DECLARED FIELDS EVERY STORED ENTRY CARRIES (2026-12-20, harden24). RECORD ONLY; read by the production
 * read-back scripts/ops/horse-decision-record-readback.mjs, which a record-field PR must pass on the live build before
 * it is called done (docs/horse-root-causes.d/a-record-field-pr-stored-nothing-for-two-days.md):
 *   always           every Horse decision record carries it (o, s, a, r; or: the deciding worker's opponent record
 *                    sizes, one pair per live opponent; w: the deciding shard, passed by every call site). The
 *                    read-back FAILS when one of these is stored on 0 decisions since the build booted.
 *   when_it_applies  carried only when the decision had it (a fallback, a route trail, a receipt, an EV, a HUD
 *                    packet, a stopped evaluation, a governor scale, a skipped shadow stage). Reported, never failed.
 * Mapped over every key of the entry, so a new field does not compile until it is classed here.
 * `rs` (2026-12-25): every decision a worker made carries it; a table fallback with no worker record has none, so it
 * is classed when_it_applies and its share is read by the read-back plan of the PR that added it.
 * `tc` (2026-12-25): tournament decisions only (a cash decision has no tournament context), so when_it_applies; the
 * read-back judges it on tournament hands alone.
 * `tr` (2026-12-26): only a decision inside a running option trial carries it, so when_it_applies; with no trial
 * running it is stored on no decision, and that is not a fault.
 * No comment line inside the object: the read-back parses it line by line.
 */
export const HORSE_DECISION_RECORD_FIELD_PRESENCE: {
  readonly [K in keyof HorseDecisionRecordEntry]-?: 'always' | 'when_it_applies';
} = Object.freeze({
  o: 'always',
  s: 'always',
  a: 'always',
  d: 'when_it_applies',
  fb: 'when_it_applies',
  r: 'always',
  rt: 'when_it_applies',
  op: 'when_it_applies',
  ev: 'when_it_applies',
  hi: 'when_it_applies',
  or: 'always',
  cs: 'when_it_applies',
  gs: 'when_it_applies',
  sk: 'when_it_applies',
  om: 'when_it_applies',
  w: 'always',
  ov: 'when_it_applies',
  kh: 'when_it_applies',
  kf: 'when_it_applies',
  b: 'when_it_applies',
  ba: 'when_it_applies',
  in: 'when_it_applies',
  el: 'when_it_applies',
  so: 'when_it_applies',
  rs: 'when_it_applies',
  rk: 'when_it_applies',
  tc: 'when_it_applies',
  tr: 'when_it_applies',
});

/** Every key a stored entry may carry, in the order they are declared. */
export const HORSE_DECISION_RECORD_ENTRY_FIELDS = Object.freeze(
  Object.keys(ENTRY_FIELD_INPUTS)
) as readonly (keyof HorseDecisionRecordEntry)[];

/**
 * A stored entry turned back into the inputs horseDecisionRecordEntry takes, through ENTRY_FIELD_INPUTS, or null when
 * it is not an object. Every declared field is carried; nothing else is. Never throws.
 */
export function horseDecisionRecordEntryInputs(
  entry: unknown
): HorseDecisionRecordEntryInputs | null {
  try {
    if (!entry || typeof entry !== 'object') return null;
    const e = entry as Record<string, unknown>;
    const into: HorseDecisionRecordEntryInputs = {
      core: {},
      node: { seat: undefined, actionOrdinal: undefined, executed: undefined },
    };
    for (const key of HORSE_DECISION_RECORD_ENTRY_FIELDS)
      if (e[key] !== undefined) ENTRY_FIELD_INPUTS[key](e[key], into);
    return into;
  } catch {
    return null;
  }
}

/**
 * The hand's records as the row stores them: all of them when they fit the table's check (at most 400 elements and
 * HORSE_DECISION_RECORDS_ROW_BYTES_MAX bytes as Postgres prints them) and nothing was cut before; otherwise the
 * records that fit, in order, and the cut marker `{ cut: n }` as the last element (n = every record of the hand not
 * stored: left out here plus `cutBefore`, noted after the hand's list was full). Never shortens a record.
 */
export function horseDecisionRecordsThatFit(
  entries: readonly HorseDecisionRecordEntry[],
  cutBefore = 0
): Array<HorseDecisionRecordEntry | HorseDecisionRecordCutMarker> {
  const sizes = entries.map((e) => horseDecisionJsonbTextBytes(e));
  const total = 2 + sizes.reduce((a, b) => a + b, 0) + 2 * Math.max(0, entries.length - 1);
  if (
    cutBefore === 0 &&
    entries.length <= HORSE_DECISION_RECORDS_PER_HAND_MAX &&
    total <= HORSE_DECISION_RECORDS_ROW_BYTES_MAX
  )
    return [...entries];
  const kept: Array<HorseDecisionRecordEntry | HorseDecisionRecordCutMarker> = [];
  let bytes = 2;
  for (let i = 0; i < entries.length; i++) {
    if (kept.length >= HORSE_DECISION_RECORDS_PER_HAND_MAX - 1) break;
    const add = sizes[i] + (kept.length > 0 ? 2 : 0);
    if (bytes + add > HORSE_DECISION_RECORDS_ROW_BYTES_MAX - CUT_MARKER_RESERVE_BYTES) break;
    kept.push(entries[i]);
    bytes += add;
  }
  kept.push({ cut: entries.length - kept.length + cutBefore });
  return kept;
}

/** `tc` with its block replaced by a reference to the decision that carries it, or by the left-out mark. */
function tcWithout(
  tc: HorseDecisionRecordTournamentContext,
  instead: { r: number } | { x: 1 }
): HorseDecisionRecordTournamentContext {
  return { v: 1, ...(tc.f ? { f: tc.f } : {}), ...instead, ...(tc.h ? { h: tc.h } : {}) };
}

/**
 * ONE SNAPSHOT OF THE TOURNAMENT CONTEXT IS STORED ONCE A HAND, AND NEVER COSTS A DECISION ITS RECORD (2026-12-25, tc40).
 *
 * Every tournament decision's entry arrives with the whole block it read (`tc.k`). The decisions of one hand read one
 * to three cache snapshots, so the first entry that read a block keeps it and each later entry that read the same one
 * (the same printed block) carries `tc.r`, that first entry's action ordinal. If the row would then cut a record for
 * bytes (horseDecisionRecordsThatFit), blocks are left out instead, the last one first, each with every reference to
 * it marked `tc.x: 1`, until every record fits or no block is left; only then does the ordinary cut apply. So `tc`
 * can cost a hand a block, counted on each decision that read it, and never a decision. Pure, total; entries are
 * copied, never changed.
 */
export function shareTournamentContextBlocks(
  entries: readonly HorseDecisionRecordEntry[],
  cutBefore = 0
): HorseDecisionRecordEntry[] {
  try {
    if (!entries.some((e) => e.tc?.k !== undefined)) return [...entries];
    const carrier = new Map<string, number>();
    const out = entries.map((e) => {
      if (!e.tc?.k) return e;
      const key = horseTournamentContextBlockKey(e.tc.k);
      const first = carrier.get(key);
      if (first === undefined) {
        carrier.set(key, e.o);
        return e;
      }
      return { ...e, tc: tcWithout(e.tc, { r: first }) };
    });
    const fits = (list: readonly HorseDecisionRecordEntry[]): boolean => {
      const kept = horseDecisionRecordsThatFit(list, cutBefore);
      const last = kept[kept.length - 1] as { cut?: unknown } | undefined;
      return (typeof last?.cut === 'number' ? last.cut : 0) <= cutBefore;
    };
    const carriers = [...carrier.values()];
    while (carriers.length > 0 && !fits(out)) {
      const leave = carriers.pop() as number;
      for (let i = 0; i < out.length; i++) {
        const tc = out[i].tc;
        if (tc && ((tc.k !== undefined && out[i].o === leave) || tc.r === leave))
          out[i] = { ...out[i], tc: tcWithout(tc, { x: 1 }) };
      }
    }
    return out;
  } catch {
    return entries.map((e) => (e.tc?.k ? { ...e, tc: tcWithout(e.tc, { x: 1 }) } : e));
  }
}

/**
 * The one row a hand writes, or null. HORSES ONLY: a record is kept only when the roster names its player a Horse
 * (isHorse === true); an unknown roster keeps nothing. Each entry is rebuilt from its closed fields again, every declared
 * field through ENTRY_FIELD_INPUTS (none is dropped); the player id never leaves this function. Never throws.
 */
export function horseDecisionRecordRow(
  handId: unknown,
  meta: {
    playedAt: unknown;
    hasHuman: unknown;
    tournament: unknown;
    gameVariant: unknown;
    bigBlind: unknown;
  },
  records: readonly PendingHorseDecisionRecord[] | null | undefined,
  roster: ReadonlyArray<{ userId: string; isHorse: boolean }> | null | undefined
): HorseDecisionRecordRow | null {
  try {
    if (typeof handId !== 'string' || handId.length === 0) return null;
    if (!Array.isArray(records) || records.length === 0 || !Array.isArray(roster)) return null;
    const horses = new Set(roster.filter((p) => p && p.isHorse === true).map((p) => p.userId));
    if (horses.size === 0) return null;
    const variant = typeof meta.gameVariant === 'string' ? meta.gameVariant.toLowerCase() : '';
    if (!VARIANT.test(variant)) return null;
    const bb = meta.bigBlind;
    if (typeof bb !== 'number' || !Number.isFinite(bb) || bb <= 0) return null;
    const played =
      typeof meta.playedAt === 'string' || typeof meta.playedAt === 'number'
        ? new Date(meta.playedAt)
        : null;
    if (played === null || !Number.isFinite(played.getTime())) return null;
    const rebuiltAll: HorseDecisionRecordEntry[] = [];
    const ordinals = new Set<number>();
    let cut = 0;
    for (const p of records) {
      if (!p || typeof p !== 'object' || !horses.has(p.userId)) continue;
      cut += cutCount(p.cut);
      const inputs = horseDecisionRecordEntryInputs(p.entry);
      const rebuilt = inputs === null ? null : horseDecisionRecordEntry(inputs.core, inputs.node);
      if (rebuilt === null || ordinals.has(rebuilt.o)) continue;
      ordinals.add(rebuilt.o);
      rebuiltAll.push(rebuilt);
    }
    if (rebuiltAll.length === 0) return null;
    const decisions = horseDecisionRecordsThatFit(
      shareTournamentContextBlocks(rebuiltAll, cut),
      cut
    );
    return {
      hand_id: handId,
      played_at: played.toISOString(),
      has_human: meta.hasHuman === true,
      tournament: meta.tournament === true,
      game_variant: variant,
      big_blind: bb,
      decisions,
    };
  } catch {
    return null;
  }
}
