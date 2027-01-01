/**
 * THE TOURNAMENT CONTEXT A DECISION READ IS IN ITS RECORD (`tc`; 2026-12-25, PLO lead-26 worker tc40). RECORD ONLY.
 *
 * Why. A live tournament decision is handed the table engine's whole tournament projection (`gameState.tournament`,
 * ServerTableEngineTurns.horseTournamentContext): the payout curve, every live stack of the field, each seat's feed
 * stack, the average and median stack, the next blind level and the level clock, the pools, the entry terms and the
 * context status with its issues. The stored public stage keeps counts and flags only, and only when the context was
 * complete, so a replay rebuilt a decision's context from a fraction of what the brain read: replayed PLO tournament
 * decisions before the flop differed from live by +5.3% +/- 0.9 (n 882, Dec 21-25) and the guard could judge no
 * tournament cell (docs/horse-root-causes.d/a-replayed-tournament-decision-has-no-payout-curve-or-field-stacks.md).
 *
 * What is recorded, and in which form.
 *   - THE BLOCK (`k`): every field of the projection that is the same for every seat of the table while the hand reads
 *     one cache snapshot. Short keys, a value only where it differs from the field's declared default. EXACT: numbers
 *     as delivered, flags, closed labels, the stacks list and the payout curve whole. One hand reads one to three
 *     snapshots (the cache refreshes every 20 s), so the row step stores each distinct block ONCE, on the first
 *     decision that read it; every later decision of the hand that read the same block carries `r`, the action
 *     ordinal of that first decision (HorseDecisionRecord.shareTournamentContextBlocks).
 *   - THE DECISION PART (`h`): what differs per seat and per decision: the snapshot's age, the Horse's own recovery
 *     figures, and the two inputs of the M state the stored node does not hold (the zone the seat was in before, and
 *     the seats left out of the covering read because they sat out). The M state itself is NOT stored: it is a pure
 *     function of those inputs and of the block (buildTournamentMState); the builder proves it at record time and
 *     writes `mq: 0` when the rebuilt state would differ, so a replay never passes an M it could not rebuild.
 *
 * What is summarized, and said so.
 *   - Identities. A record holds no person id: the per-user maps (`stackByUser`, `bountyByUser`, the heads after
 *     knockouts) are stored by SEAT for the seats of this table. The field's bounty map also holds the heads of players
 *     at other tables; a decision can read a head only by the id of a player in its hand, so those are counted (`bn`),
 *     not listed. The projection's provenance (table id, hand number, cache id, digest) and the tournament id are
 *     identities, not inputs of a price: they are not stored (HORSE_TOURNAMENT_CONTEXT_NOT_RECORDED).
 *   - Caps. A stacks list longer than HORSE_TOURNAMENT_CONTEXT_STACKS_MAX or a payout curve longer than
 *     HORSE_TOURNAMENT_CONTEXT_PAYOUTS_MAX is cut and the cut is counted (`sx`, `px`); a label outside the closed
 *     alphabet is left out and counted (`lx`). Such a record is not exact and horseTournamentContextFromRecord says so.
 *   - Room. A block never costs a decision its record: when a hand's row would pass the table's 65,536 bytes, blocks
 *     are left out (last first) before any record is, and every decision that read a left-out block carries `x: 1`.
 *
 * NEVER IN THE WAY. Pure, synchronous, bounded, total (never throws). Nothing reads a record to decide or to act.
 * Pinned by aTournamentDecisionRecordsTheContextItRead.law.test.ts.
 */
import {
  TOURNAMENT_M_ZONES,
  buildTournamentMState,
  type TournamentMState,
  type TournamentMZone,
} from './HorseTournamentPreflop.js';

/** The most live stacks of a field one block keeps (the largest field of Dec 15-25 2026 held 419 players). */
export const HORSE_TOURNAMENT_CONTEXT_STACKS_MAX = 1500;
/** The most paid places one block keeps. */
export const HORSE_TOURNAMENT_CONTEXT_PAYOUTS_MAX = 400;
/** The most context issues one block keeps. */
export const HORSE_TOURNAMENT_CONTEXT_ISSUES_MAX = 12;
/** The seats of one table. */
export const HORSE_TOURNAMENT_CONTEXT_SEAT_MAX = 15;
/** A chip, cent or count figure above this is not a figure of this platform; the value is left out and counted. */
export const HORSE_TOURNAMENT_CONTEXT_NUMBER_MAX = 1e15;

/**
 * A label a record may hold: a letter, then letters, digits and underscores. It can never read as a card: the table's
 * check refuses any string that starts with a rank and a suit letter, so such a label is refused here first.
 */
const LABEL = /^[A-Za-z][A-Za-z0-9_]{0,47}$/;
const CARD_LIKE = /^[2-9TJQKA][shdc]/;
function label(value: unknown): string | undefined {
  return typeof value === 'string' && LABEL.test(value) && !CARD_LIKE.test(value)
    ? value
    : undefined;
}
function figure(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    Math.abs(value) <= HORSE_TOURNAMENT_CONTEXT_NUMBER_MAX
    ? value
    : undefined;
}
function seatNumber(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= HORSE_TOURNAMENT_CONTEXT_SEAT_MAX
    ? value
    : undefined;
}

type Kind = 'flag' | 'tri' | 'num' | 'label';
type Default = number | boolean | string | null;
type FieldSpec = readonly [short: string, kind: Kind, standard: Default];

/**
 * THE BLOCK'S SCALAR FIELDS: the projection's key, its short key in the record, its kind and the value that is not
 * written (the projection's own default when the cache holds no context). `flag` is stored 1 when true; `tri` is a
 * yes / no / unknown stored 1 / 0 / absent; `num` is stored as delivered (null when the default is a number and the
 * value is unknown); `label` is a closed-alphabet string.
 */
export const HORSE_TOURNAMENT_CONTEXT_BLOCK_FIELDS = Object.freeze({
  contextStatus: ['cs', 'label', 'complete'],
  tournamentType: ['tt', 'label', ''],
  tournamentStatus: ['ts', 'label', ''],
  gameVariant: ['gv', 'label', ''],
  entrants: ['en', 'num', 0],
  nearBubble: ['nb', 'flag', false],
  inMoney: ['im', 'flag', false],
  playersLeft: ['pl', 'num', 0],
  spotsPaid: ['sp', 'num', 0],
  avgStackChips: ['av', 'num', 0],
  medianStackChips: ['md', 'num', 0],
  seatsPerTable: ['st', 'num', 0],
  playersAtTable: ['pa', 'num', 0],
  currentLevel: ['lv', 'num', 0],
  currentSmallBlind: ['sb', 'num', 0],
  currentBigBlind: ['bb', 'num', 0],
  currentAnte: ['an', 'num', 0],
  anteType: ['at', 'label', 'none'],
  nextSmallBlind: ['ns', 'num', null],
  nextBigBlind: ['nx', 'num', null],
  nextAnte: ['na', 'num', null],
  levelDurationMin: ['ld', 'num', null],
  levelElapsedMin: ['le', 'num', null],
  registrationOpen: ['ro', 'flag', false],
  lateRegistrationOpen: ['lr', 'flag', false],
  registrationRequiresAuthorization: ['ra', 'flag', false],
  isPko: ['pk', 'flag', false],
  isBounty: ['bo', 'flag', false],
  isMysteryBounty: ['mb', 'flag', false],
  mysteryBountyStage: ['ms', 'label', 'none'],
  reentryAllowed: ['ea', 'flag', false],
  reentryOpen: ['eo', 'flag', false],
  rebuyAllowed: ['ya', 'flag', false],
  rebuyOpen: ['yo', 'flag', false],
  addOnAvailable: ['aa', 'flag', false],
  addOnPeriodOpen: ['ao', 'flag', false],
  addOnCost: ['ac', 'num', null],
  addOnChips: ['ah', 'num', null],
  addOnLevels: ['al', 'num', null],
  onBreak: ['ob', 'flag', false],
  handForHand: ['hh', 'flag', false],
  handForHandExpected: ['he', 'flag', false],
  bountyFactor: ['bf', 'num', 0],
  mysteryChestsLeft: ['mc', 'num', 0],
  mysteryMeanCents: ['mm', 'num', 0],
  mysteryTopCents: ['mt', 'num', 0],
  mysteryTopLive: ['ml', 'flag', false],
  meanBountyCents: ['mn', 'num', 0],
  prizePoolCents: ['pp', 'num', 0],
  bountyPoolCents: ['bq', 'num', 0],
  committedPrizePoolCents: ['cp', 'num', null],
  dueAddOnPricingPoolCents: ['dp', 'num', null],
  dueAddOnChips: ['dc', 'num', null],
  finalPoolCentsPerChip: ['fp', 'num', null],
  buyInCents: ['bi', 'num', null],
  startingStackChips: ['ss', 'num', null],
  rebuyCostCents: ['rc', 'num', null],
  rebuyChips: ['rh', 'num', null],
  rebuyPrizeContributionCents: ['rp', 'num', null],
  rebuyBountyContributionCents: ['rb', 'num', null],
  finalTable: ['ft', 'flag', false],
  nextBlindInMin: ['ni', 'num', null],
  nextBlindMult: ['nm', 'num', 1],
  satellite: ['sa', 'flag', false],
  satelliteSeats: ['se', 'num', 0],
} as const satisfies Record<string, FieldSpec>);

/**
 * THE BLOCK'S OPTIONAL FIELDS: keys the projection carries only under a condition (an option's mark, the payout
 * terms of a capture that read them, a satellite's entry state). Absent in the record when absent in the projection.
 */
export const HORSE_TOURNAMENT_CONTEXT_OPTIONAL_FIELDS = Object.freeze({
  breakKeepsMemory: ['bk', 'tri'],
  satelliteEntryStillOpen: ['sy', 'tri'],
  payoutTermsVersion: ['pt', 'num'],
  prizePoolFinalized: ['pf', 'tri'],
  bubbleProtection: ['bp', 'tri'],
  prizeUnitCents: ['pu', 'num'],
  // the open rebuy offers the loader counted (sat29, 2026-12-26): on the projection only above 0, so a record written
  // before the key existed, or with no offer open, has no `pr` and rebuilds a projection without the field
  pendingRecoveryPlayers: ['pr', 'num'],
  // whether the field held this table's own stacks, was corrected, or was left as read (TABLE_STACKS_IN_FIELD,
  // 2026-12-28): on every decision of a complete snapshot since then, absent before
  tableStacksInField: ['tf', 'num'],
} as const satisfies Record<string, readonly [string, 'tri' | 'num']>);

/** The block's list and structured fields, each with its own short key (see the builder). */
export const HORSE_TOURNAMENT_CONTEXT_STRUCTURED_FIELDS = Object.freeze({
  contextIssues: 'ci',
  stacks: 'sk',
  payoutPct: 'pc',
  stackByUser: 'su',
  bountyByUser: 'bu',
  bountyByUserAfterKnockouts: 'bx',
  finalizedPrizeLadder: 'fl',
  satelliteProvisional: 'sv',
} as const);

/** The decision part: the projection's fields that are the deciding seat's own. `m` is stored as its two inputs. */
export const HORSE_TOURNAMENT_CONTEXT_DECISION_FIELDS = Object.freeze({
  sourceAgeMs: ['ag', 'num', null],
  maxReentries: ['me', 'num', null],
  maxRebuys: ['mr', 'num', null],
  reloadsUsed: ['ru', 'num', null],
  addOnTaken: ['ad', 'tri', null],
  rebuyAffordable: ['rf', 'tri', null],
  addOnAffordable: ['af', 'tri', null],
} as const satisfies Record<string, FieldSpec>);

/**
 * What the record does NOT hold, by name and reason. `schemaVersion` is the constant 1. `m` is rebuilt from the block,
 * the stored node and the decision part (`mz`, `mx`). The other two are identities: the tournament id, and the
 * projection's provenance (which table, hand and seat it was built for, which cache read it came from, the digest of
 * that read). They key caches and bind a snapshot to its request; they are not inputs of a price, and a record holds
 * no id. A replay gives the rebuilt context its own tournament id and no provenance (the engine reads an absent
 * provenance as a legacy snapshot: HorseTournamentContextProvenance.horseTournamentProvenanceMatchesSnapshot).
 */
export const HORSE_TOURNAMENT_CONTEXT_NOT_RECORDED = Object.freeze({
  schemaVersion: 'the constant 1',
  m: 'rebuilt by buildTournamentMState from the block, the node and the decision part (mz, mx); mq: 0 when it would differ',
  tournamentId: 'an identity, not an input of a price; a record holds no id',
  contextProvenance: 'identities of the table, hand, seat and cache read; a record holds no id',
} as const);

/** The stored block: short keys of the tables above. */
export type HorseTournamentContextBlock = Readonly<Record<string, unknown>>;
/** The stored decision part. */
export type HorseTournamentContextDecisionPart = Readonly<Record<string, unknown>>;

/**
 * The record field `tc` of one decision. Exactly one of `k` (the block), `r` (the action ordinal of the decision of
 * this hand whose record carries the same block) and `x` (the block was left out so that every record fits) is set.
 */
export interface HorseDecisionRecordTournamentContext {
  readonly v: 1;
  /** the table format the decision read (gameState.format): mtt, sng, spin, hu_sng */
  readonly f?: string;
  readonly k?: HorseTournamentContextBlock;
  readonly r?: number;
  readonly x?: 1;
  readonly h?: HorseTournamentContextDecisionPart;
}

const FORMATS = new Set(['mtt', 'sng', 'spin', 'hu_sng']);
const ZONE_CODE = new Map<unknown, number>(TOURNAMENT_M_ZONES.map((z, i) => [z, i + 1]));
const BLOCK_BY_SHORT = new Map<string, readonly [string, Kind, Default]>(
  Object.entries(HORSE_TOURNAMENT_CONTEXT_BLOCK_FIELDS).map(([k, s]) => [s[0], [k, s[1], s[2]]])
);
const OPTIONAL_BY_SHORT = new Map<string, readonly [string, 'tri' | 'num']>(
  Object.entries(HORSE_TOURNAMENT_CONTEXT_OPTIONAL_FIELDS).map(([k, s]) => [s[0], [k, s[1]]])
);
const DECISION_BY_SHORT = new Map<string, readonly [string, Kind, Default]>(
  Object.entries(HORSE_TOURNAMENT_CONTEXT_DECISION_FIELDS).map(([k, s]) => [s[0], [k, s[1], s[2]]])
);

/** One scalar as stored, or `undefined` when it is the default (not written), or `'refused'` when it is not storable. */
function storedScalar(kind: Kind, standard: Default, value: unknown): unknown {
  if (kind === 'flag')
    return value === true ? 1 : value === false || value === undefined ? undefined : 'refused';
  if (kind === 'tri')
    return value === true ? 1 : value === false ? 0 : value == null ? undefined : 'refused';
  if (kind === 'num') {
    if (value === undefined || value === standard) return undefined;
    if (value === null) return null;
    return figure(value) ?? 'refused';
  }
  if (value === undefined || value === standard) return undefined;
  return label(value) ?? 'refused';
}

function numberList(value: unknown, max: number): { list: number[]; cut: number } | null {
  if (!Array.isArray(value)) return null;
  const list: number[] = [];
  let cut = 0;
  for (const v of value) {
    const n = figure(v);
    if (n === undefined || list.length >= max) cut += 1;
    else list.push(n);
  }
  return { list, cut };
}

/** A per-user map as [seat, figure] pairs of the seats of this table, in seat order, and how many entries are not of it. */
function bySeat(
  value: unknown,
  seatOf: ReadonlyMap<string, number>
): { pairs: Array<[number, number]>; others: number } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const pairs: Array<[number, number]> = [];
  let others = 0;
  for (const [user, raw] of Object.entries(value as Record<string, unknown>)) {
    const seat = seatOf.get(user);
    const n = figure(raw);
    if (seat === undefined || n === undefined) others += 1;
    else pairs.push([seat, n]);
  }
  pairs.sort((a, b) => a[0] - b[0]);
  return { pairs, others };
}

interface SeatOfTable {
  readonly seat: number;
  readonly userId: string;
  readonly stack: number;
  readonly sittingOut: boolean;
}
function seatsOf(players: unknown): SeatOfTable[] {
  if (!Array.isArray(players)) return [];
  const out: SeatOfTable[] = [];
  for (const p of players as Array<Record<string, unknown> | null>) {
    const seat = seatNumber(p?.seat);
    if (seat === undefined || typeof p?.user_id !== 'string' || p.user_id.length === 0) continue;
    out.push({
      seat,
      userId: p.user_id,
      stack: Math.max(0, Number(p.stack) || 0),
      sittingOut: p.is_sitting_out === true,
    });
  }
  return out;
}

/** The M state a block, a decision part and the seats rebuild: the engine's own function on the recorded inputs. */
function rebuiltM(
  t: Record<string, unknown>,
  seats: readonly SeatOfTable[],
  heroUserId: string,
  previousZone: TournamentMZone | null,
  leftOut: ReadonlySet<number>
): TournamentMState {
  const hero = seats.find((s) => s.userId === heroUserId);
  return buildTournamentMState({
    stackChips: hero ? hero.stack : 0,
    smallBlind: Number(t.currentSmallBlind) || 0,
    bigBlind: Number(t.currentBigBlind) || 0,
    ante: Number(t.currentAnte) || 0,
    anteType: t.anteType as never,
    playersAtTable: Number(t.playersAtTable) || 0,
    nextSmallBlind: (t.nextSmallBlind as number | null | undefined) ?? null,
    nextBigBlind: (t.nextBigBlind as number | null | undefined) ?? null,
    nextAnte: (t.nextAnte as number | null | undefined) ?? null,
    minutesToNextLevel: (t.nextBlindInMin as number | null | undefined) ?? null,
    opponentStacks: seats
      .filter((s) => s.userId !== heroUserId && !leftOut.has(s.seat))
      .map((s) => ({ userId: s.userId, stackChips: s.stack })),
    previousZone,
  });
}

/**
 * THE RECORD OF ONE DECISION'S TOURNAMENT CONTEXT, from the game state the table engine hands the decision worker
 * (after the decision key is built; the state is only read). Undefined for a cash decision. Pure, total.
 */
export function horseTournamentContextRecordOf(
  gameState: unknown,
  heroUserId: unknown
): HorseDecisionRecordTournamentContext | undefined {
  try {
    const gs = gameState as { tournament?: unknown; format?: unknown; players?: unknown } | null;
    const t = gs?.tournament as Record<string, unknown> | null | undefined;
    if (!t || typeof t !== 'object' || typeof heroUserId !== 'string') return undefined;
    const seats = seatsOf(gs?.players);
    const seatOf = new Map(seats.map((s) => [s.userId, s.seat]));
    const k: Record<string, unknown> = {};
    let refused = 0;
    for (const [key, [short, kind, standard]] of Object.entries(
      HORSE_TOURNAMENT_CONTEXT_BLOCK_FIELDS
    ) as Array<[string, FieldSpec]>) {
      const stored = storedScalar(kind, standard, t[key]);
      if (stored === 'refused') refused += 1;
      else if (stored !== undefined) k[short] = stored;
    }
    for (const [key, [short, kind]] of Object.entries(
      HORSE_TOURNAMENT_CONTEXT_OPTIONAL_FIELDS
    ) as Array<[string, readonly [string, 'tri' | 'num']]>) {
      if (!Object.hasOwn(t, key) || t[key] === undefined) continue;
      // an optional key that is present and unknown (null) is stored as -1: present is not absent
      const stored = t[key] === null ? -1 : storedScalar(kind, null, t[key]);
      if (stored === 'refused' || stored === undefined) refused += 1;
      else k[short] = stored;
    }
    if (Array.isArray(t.contextIssues) && t.contextIssues.length > 0) {
      const issues: string[] = [];
      for (const issue of t.contextIssues) {
        const l = label(issue);
        if (l === undefined || issues.length >= HORSE_TOURNAMENT_CONTEXT_ISSUES_MAX) refused += 1;
        else issues.push(l);
      }
      if (issues.length > 0) k.ci = issues;
    }
    const stacks = numberList(t.stacks, HORSE_TOURNAMENT_CONTEXT_STACKS_MAX);
    if (stacks && stacks.list.length > 0) k.sk = stacks.list;
    if (stacks && stacks.cut > 0) k.sx = stacks.cut;
    const payouts = numberList(t.payoutPct, HORSE_TOURNAMENT_CONTEXT_PAYOUTS_MAX);
    if (payouts && payouts.list.length > 0) k.pc = payouts.list;
    if (payouts && payouts.cut > 0) k.px = payouts.cut;
    const feed = bySeat(t.stackByUser, seatOf);
    if (feed && feed.pairs.length > 0) k.su = feed.pairs;
    if (feed && feed.others > 0) refused += 1; // the engine hands this table's identities only
    if (t.stackByUser === undefined) k.sn = 1; // the map itself was absent
    const heads = bySeat(t.bountyByUser, seatOf);
    if (heads && heads.pairs.length > 0) k.bu = heads.pairs;
    if (heads && heads.others > 0) k.bn = heads.others;
    if (
      Object.hasOwn(t, 'bountyByUserAfterKnockouts') &&
      t.bountyByUserAfterKnockouts !== undefined
    ) {
      const after = bySeat(t.bountyByUserAfterKnockouts, seatOf);
      k.bx = after ? after.pairs : [];
      if (after && after.others > 0) k.by = after.others;
    }
    const ladder = t.finalizedPrizeLadder as Record<string, unknown> | undefined;
    if (ladder && typeof ladder === 'object') {
      const prizes = numberList(ladder.prizesCents, HORSE_TOURNAMENT_CONTEXT_PAYOUTS_MAX);
      const pool = figure(ladder.poolCents);
      const unit = figure(ladder.unitCents);
      const reserve = figure(ladder.bubbleReserveCents);
      if (
        prizes &&
        prizes.cut === 0 &&
        pool !== undefined &&
        unit !== undefined &&
        reserve !== undefined
      )
        k.fl = [pool, unit, reserve, ladder.bubbleProtection === true ? 1 : 0, prizes.list];
      else refused += 1;
    }
    const sat = t.satelliteProvisional as Record<string, unknown> | null | undefined;
    if (sat && typeof sat === 'object') {
      const curve = numberList(sat.payoutPct, HORSE_TOURNAMENT_CONTEXT_PAYOUTS_MAX);
      const nums = [sat.seats, sat.paidLine, sat.handForHandLine, sat.pool, sat.ticketValue].map(
        figure
      );
      if (curve && curve.cut === 0 && nums.every((n) => n !== undefined))
        k.sv = [...nums, sat.inMoney === true ? 1 : 0, sat.nearBubble === true ? 1 : 0, curve.list];
      else refused += 1;
    } else if (sat === null && Object.hasOwn(t, 'satelliteProvisional')) k.sv = 0;
    if (refused > 0) k.lx = refused;

    const h: Record<string, unknown> = {};
    for (const [key, [short, kind, standard]] of Object.entries(
      HORSE_TOURNAMENT_CONTEXT_DECISION_FIELDS
    ) as Array<[string, FieldSpec]>) {
      const stored = storedScalar(kind, standard, t[key]);
      if (stored === 'refused') h.hx = 1;
      else if (stored !== undefined) h[short] = stored;
    }
    const m = t.m as TournamentMState | undefined;
    if (m && typeof m === 'object') {
      const zone = ZONE_CODE.get(m.previousZone);
      if (zone !== undefined) h.mz = zone;
      const leftOut = seats
        .filter((s) => s.sittingOut && s.userId !== heroUserId)
        .map((s) => s.seat);
      if (leftOut.length > 0) h.mx = leftOut;
      // proven here, where the delivered state is still in hand: the recorded inputs rebuild this M exactly
      const again = rebuiltM(t, seats, heroUserId, m.previousZone ?? null, new Set(leftOut));
      if (JSON.stringify(again) !== JSON.stringify(m)) h.mq = 0;
    } else h.mq = 0;
    const f = typeof gs?.format === 'string' && FORMATS.has(gs.format) ? gs.format : undefined;
    return {
      v: 1,
      ...(f ? { f } : {}),
      k,
      ...(Object.keys(h).length > 0 ? { h } : {}),
    };
  } catch {
    return undefined;
  }
}

function cleanPairs(value: unknown): Array<[number, number]> | undefined {
  if (!Array.isArray(value) || value.length > HORSE_TOURNAMENT_CONTEXT_SEAT_MAX + 1)
    return undefined;
  const out: Array<[number, number]> = [];
  for (const p of value) {
    if (!Array.isArray(p) || p.length !== 2) return undefined;
    const seat = seatNumber(p[0]);
    const n = figure(p[1]);
    if (seat === undefined || n === undefined) return undefined;
    out.push([seat, n]);
  }
  return out;
}
function cleanNumbers(value: unknown, max: number): number[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) return undefined;
  const out: number[] = [];
  for (const v of value) {
    const n = figure(v);
    if (n === undefined) return undefined;
    out.push(n);
  }
  return out;
}
function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 9_999_999
    ? value
    : undefined;
}
function cleanScalar(kind: Kind | 'tri', value: unknown, optional: boolean): unknown {
  if (kind === 'flag') return value === 1 ? 1 : undefined;
  if (kind === 'tri')
    return value === 1 || value === 0 || (optional && value === -1) ? value : undefined;
  if (kind === 'num') return value === null ? null : optional && value === -1 ? -1 : figure(value);
  return label(value);
}

function cleanBlock(value: unknown): HorseTournamentContextBlock | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const k: Record<string, unknown> = {};
  for (const [short, raw] of Object.entries(v)) {
    if (raw === undefined) continue;
    const scalar = BLOCK_BY_SHORT.get(short);
    const optional = OPTIONAL_BY_SHORT.get(short);
    let kept: unknown;
    if (scalar) kept = cleanScalar(scalar[1], raw, false);
    else if (optional) kept = cleanScalar(optional[1], raw, true);
    else if (short === 'ci') {
      const issues = Array.isArray(raw) ? raw.map(label) : [];
      kept =
        issues.length > 0 &&
        issues.length <= HORSE_TOURNAMENT_CONTEXT_ISSUES_MAX &&
        issues.every((l) => l !== undefined)
          ? issues
          : undefined;
    } else if (short === 'sk') kept = cleanNumbers(raw, HORSE_TOURNAMENT_CONTEXT_STACKS_MAX);
    else if (short === 'pc') kept = cleanNumbers(raw, HORSE_TOURNAMENT_CONTEXT_PAYOUTS_MAX);
    else if (short === 'su' || short === 'bu' || short === 'bx') kept = cleanPairs(raw);
    else if (short === 'sx' || short === 'px' || short === 'lx' || short === 'bn' || short === 'by')
      kept = count(raw);
    else if (short === 'sn') kept = raw === 1 ? 1 : undefined;
    else if (short === 'fl') {
      const a = Array.isArray(raw) && raw.length === 5 ? raw : null;
      const prizes = a ? cleanNumbers(a[4], HORSE_TOURNAMENT_CONTEXT_PAYOUTS_MAX) : undefined;
      const head = a ? a.slice(0, 4).map(figure) : [];
      kept = a && prizes && head.every((n) => n !== undefined) ? [...head, prizes] : undefined;
    } else if (short === 'sv') {
      if (raw === 0) kept = 0;
      else {
        const a = Array.isArray(raw) && raw.length === 8 ? raw : null;
        const curve = a
          ? Array.isArray(a[7]) && a[7].length === 0
            ? []
            : cleanNumbers(a[7], HORSE_TOURNAMENT_CONTEXT_PAYOUTS_MAX)
          : undefined;
        const head = a ? a.slice(0, 7).map(figure) : [];
        kept = a && curve && head.every((n) => n !== undefined) ? [...head, curve] : undefined;
      }
    }
    // an unknown key or an unreadable value is dropped and counted: the block is then not exact
    if (kept === undefined) k.lx = (count(k.lx) ?? 0) + 1;
    else if (short === 'lx') k.lx = (count(k.lx) ?? 0) + (kept as number);
    else k[short] = kept;
  }
  return k;
}

function cleanDecisionPart(value: unknown): HorseTournamentContextDecisionPart | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const h: Record<string, unknown> = {};
  for (const [short, raw] of Object.entries(v)) {
    if (raw === undefined) continue;
    const scalar = DECISION_BY_SHORT.get(short);
    let kept: unknown;
    if (scalar) kept = cleanScalar(scalar[1], raw, false);
    else if (short === 'mz')
      kept =
        typeof raw === 'number' &&
        Number.isInteger(raw) &&
        raw >= 1 &&
        raw <= TOURNAMENT_M_ZONES.length
          ? raw
          : undefined;
    else if (short === 'mx') {
      const seats = Array.isArray(raw) ? raw.map(seatNumber) : [];
      kept =
        seats.length > 0 &&
        seats.length <= HORSE_TOURNAMENT_CONTEXT_SEAT_MAX &&
        seats.every((s) => s !== undefined)
          ? seats
          : undefined;
    } else if (short === 'mq') kept = raw === 0 ? 0 : undefined;
    else if (short === 'hx') kept = raw === 1 ? 1 : undefined;
    if (kept === undefined) h.hx = 1;
    else h[short] = kept;
  }
  return Object.keys(h).length > 0 ? h : undefined;
}

/** A `tc` value cleaned to its closed form (as built, or as stored: `k`, `r` or `x`), or undefined. Pure, total. */
export function cleanHorseTournamentContextRecord(
  value: unknown
): HorseDecisionRecordTournamentContext | undefined {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const v = value as Record<string, unknown>;
    if (v.v !== 1) return undefined;
    const f = typeof v.f === 'string' && FORMATS.has(v.f) ? v.f : undefined;
    const h = cleanDecisionPart(v.h);
    const k = cleanBlock(v.k);
    const r =
      k === undefined && typeof v.r === 'number' && Number.isInteger(v.r) && v.r >= 0 && v.r <= 9999
        ? v.r
        : undefined;
    return {
      v: 1,
      ...(f ? { f } : {}),
      ...(k !== undefined ? { k } : r !== undefined ? { r } : { x: 1 as const }),
      ...(h ? { h } : {}),
    };
  } catch {
    return undefined;
  }
}

/** The identity of a block inside one hand: its printed form. Two decisions that read one snapshot print the same. */
export function horseTournamentContextBlockKey(block: HorseTournamentContextBlock): string {
  return JSON.stringify(block);
}

/** A seat of the replayed state: the id the replayed decision will read for it, and its chips behind. */
export interface HorseTournamentContextSeat {
  readonly seat: number;
  readonly userId: string;
  readonly stack: number;
}

export interface RebuiltHorseTournamentContext {
  /** the table format the decision read, when recorded */
  readonly format?: string;
  /** the projection as the decision read it, without the fields of HORSE_TOURNAMENT_CONTEXT_NOT_RECORDED but `m` */
  readonly tournament: Record<string, unknown>;
  /** true when every recorded input is exact; false names why in `inexact` */
  readonly exact: boolean;
  readonly inexact: readonly string[];
}

function unstored(kind: Kind | 'tri', standard: Default, stored: unknown): unknown {
  if (stored === undefined) return standard;
  if (kind === 'flag') return stored === 1;
  if (kind === 'tri') return stored === 1 ? true : stored === 0 ? false : null;
  return stored;
}

/**
 * THE CONTEXT A DECISION READ, REBUILT FROM ITS RECORD (the replay's side). `tc` must carry its block (`k`): a caller
 * resolves `r` first (resolveHorseTournamentContextRecords). `seats` are the dealt seats of the replayed state with
 * the ids that state uses; `heroSeat` is the deciding seat. Null when there is no block to rebuild from. Pure, total.
 */
export function horseTournamentContextFromRecord(
  tc: unknown,
  seats: readonly HorseTournamentContextSeat[],
  heroSeat: number,
  tournamentId: string
): RebuiltHorseTournamentContext | null {
  try {
    const clean = cleanHorseTournamentContextRecord(tc);
    if (!clean || !clean.k) return null;
    const k = clean.k as Record<string, unknown>;
    const h = (clean.h ?? {}) as Record<string, unknown>;
    const inexact: string[] = [];
    const idOf = new Map(seats.map((s) => [s.seat, s.userId]));
    const t: Record<string, unknown> = { schemaVersion: 1, tournamentId };
    for (const [key, [short, kind, standard]] of Object.entries(
      HORSE_TOURNAMENT_CONTEXT_BLOCK_FIELDS
    ) as Array<[string, FieldSpec]>)
      t[key] = unstored(kind, standard, k[short]);
    for (const [key, [short, kind]] of Object.entries(
      HORSE_TOURNAMENT_CONTEXT_OPTIONAL_FIELDS
    ) as Array<[string, readonly [string, 'tri' | 'num']]>)
      if (k[short] !== undefined) t[key] = k[short] === -1 ? null : unstored(kind, null, k[short]);
    t.contextIssues = Array.isArray(k.ci) ? [...(k.ci as string[])] : [];
    t.stacks = Array.isArray(k.sk) ? [...(k.sk as number[])] : [];
    t.payoutPct = Array.isArray(k.pc) ? [...(k.pc as number[])] : [];
    const fromSeats = (pairs: unknown, what: string): Record<string, number> => {
      const out: Record<string, number> = {};
      for (const [seat, n] of (Array.isArray(pairs) ? pairs : []) as Array<[number, number]>) {
        const id = idOf.get(seat);
        if (id === undefined) inexact.push(`${what}: seat ${seat} is not in the replayed hand`);
        else out[id] = n;
      }
      return out;
    };
    if (k.sn !== 1) t.stackByUser = fromSeats(k.su, 'feed stack');
    const heads = fromSeats(k.bu, 'bounty head');
    // the heads of players at other tables are counted, not listed: no decision of this hand can read one by id
    for (let i = 0; i < (count(k.bn) ?? 0); i++)
      heads[`other-table:${i + 1}`] =
        Number(t.meanBountyCents) > 0 ? (t.meanBountyCents as number) : 1;
    t.bountyByUser = heads;
    if (k.bx !== undefined) {
      const after = fromSeats(k.bx, 'bounty head after knockouts');
      for (let i = 0; i < (count(k.by) ?? 0); i++)
        after[`other-table:${i + 1}`] =
          Number(t.meanBountyCents) > 0 ? (t.meanBountyCents as number) : 1;
      t.bountyByUserAfterKnockouts = after;
    }
    if (Array.isArray(k.fl)) {
      const [poolCents, unitCents, bubbleReserveCents, bubble, prizesCents] = k.fl as [
        number,
        number,
        number,
        number,
        number[],
      ];
      // version, source and the id are constants of the capture; the digest binds them and is rebuilt by the caller
      t.finalizedPrizeLadder = {
        version: 'horse-finalized-prize-ladder-v1',
        finalized: true,
        tournamentId,
        source: 'tournaments+clubs/canonical-payout-v1',
        poolCents,
        unitCents,
        prizesCents: [...prizesCents],
        bubbleProtection: bubble === 1,
        bubbleReserveCents,
      };
    }
    if (k.sv === 0) t.satelliteProvisional = null;
    else if (Array.isArray(k.sv)) {
      const [
        seatsAwarded,
        paidLine,
        handForHandLine,
        pool,
        ticketValue,
        inMoney,
        nearBubble,
        curve,
      ] = k.sv as [number, number, number, number, number, number, number, number[]];
      t.satelliteProvisional = {
        version: 1,
        seats: seatsAwarded,
        paidLine,
        handForHandLine,
        payoutPct: [...curve],
        inMoney: inMoney === 1,
        nearBubble: nearBubble === 1,
        pool,
        ticketValue,
      };
    }
    for (const [key, [short, kind, standard]] of Object.entries(
      HORSE_TOURNAMENT_CONTEXT_DECISION_FIELDS
    ) as Array<[string, FieldSpec]>)
      t[key] = unstored(kind, standard, h[short]);
    const hero = seats.find((s) => s.seat === heroSeat);
    if (!hero) inexact.push('the deciding seat is not in the replayed hand');
    else {
      const zone =
        typeof h.mz === 'number' ? (TOURNAMENT_M_ZONES[h.mz - 1] as TournamentMZone) : null;
      const leftOut = new Set(Array.isArray(h.mx) ? (h.mx as number[]) : []);
      t.m = rebuiltM(
        t,
        seats.map((s) => ({ ...s, sittingOut: false })),
        hero.userId,
        zone,
        leftOut
      );
    }
    if (h.mq === 0)
      inexact.push('the M state did not rebuild from its recorded inputs at record time');
    if (h.hx === 1) inexact.push('a figure of the deciding seat was not storable');
    if (count(k.sx)) inexact.push(`${k.sx} stacks of the field are past the cap or unreadable`);
    if (count(k.px)) inexact.push(`${k.px} paid places are past the cap or unreadable`);
    if (count(k.lx)) inexact.push(`${k.lx} values of the block were not storable`);
    return {
      ...(clean.f ? { format: clean.f } : {}),
      tournament: t,
      exact: inexact.length === 0,
      inexact,
    };
  } catch {
    return null;
  }
}

/**
 * A hand's stored decisions with every `tc.r` replaced by the block it points to (the block of the decision of the same
 * hand whose action ordinal `o` is `r`). A reference that points nowhere becomes `x: 1`. Entries are copied, never
 * changed. For readers of a stored row (the replay's pull, the read-back). Pure, total.
 */
export function resolveHorseTournamentContextRecords<T extends { o?: unknown; tc?: unknown }>(
  decisions: readonly T[]
): T[] {
  try {
    const blocks = new Map<number, unknown>();
    for (const d of decisions) {
      const k = (d?.tc as { k?: unknown } | undefined)?.k;
      if (typeof d?.o === 'number' && k && typeof k === 'object') blocks.set(d.o, k);
    }
    return decisions.map((d) => {
      const tc = d?.tc as Record<string, unknown> | undefined;
      if (!tc || typeof tc !== 'object' || tc.k !== undefined || typeof tc.r !== 'number') return d;
      const { r, ...rest } = tc;
      const k = blocks.get(r as number);
      return { ...d, tc: k !== undefined ? { ...rest, k } : { ...rest, x: 1 } };
    });
  } catch {
    return [...decisions];
  }
}
