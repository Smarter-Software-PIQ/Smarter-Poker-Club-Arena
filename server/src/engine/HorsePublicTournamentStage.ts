import type { HandConfig } from '../types.js';
import type {
  TournamentBrainContext,
  TournamentBrainContextSnapshot,
} from '../services/TournamentBrainContext.js';

// Public action nodes read only the public projection, never private Horse provenance.
export type HorsePublicTournamentReader = () => Pick<
  TournamentBrainContextSnapshot,
  'context' | 'status' | 'issues' | 'ageMs'
>;

export type HorsePublicTournamentStage =
  | Readonly<{ version: 1; status: 'not_applicable' }>
  | Readonly<{
      version: 1;
      status: 'unavailable';
      reason:
        | 'context_missing'
        | 'context_warming'
        | 'context_stale'
        | 'context_incomplete'
        | 'context_read_failed'
        | 'invalid_public_context'
        | 'hand_level_mismatch';
      /** Which validity check failed when reason is invalid_public_context. */
      detail?:
        | 'format'
        | 'age'
        | 'counts'
        | 'players_left'
        | 'capacity'
        | 'flags'
        | 'mystery_stage'
        | 'schema_version';
      /** context_incomplete only: the context's own issue names, so a hand says which input was missing. */
      issues?: readonly string[];
      /** context_incomplete only: what the table publicly knows while the final figure cannot exist yet (see below). */
      provisional?: HorsePublicProvisionalStage;
    }>
  | Readonly<{
      version: 1;
      status: 'captured';
      rules: 'tournament-stage-public-v1';
      ageMs: number;
      format: 'mtt' | 'sng' | 'spin' | 'hu_sng';
      entrants: number;
      playersLeft: number;
      spotsPaid: number;
      seatsPerTable: number;
      currentLevel: number;
      inMoney: boolean;
      nearBubble: boolean;
      finalTable: boolean;
      handForHand: boolean;
      onBreak: boolean;
      registrationOpen: boolean;
      lateRegistrationOpen: boolean;
      reentryOpen: boolean;
      rebuyOpen: boolean;
      addOnPeriodOpen: boolean;
      isPko: boolean;
      isBounty: boolean;
      isMysteryBounty: boolean;
      mysteryBountyStage: 'none' | 'pending' | 'active' | 'complete';
      satellite: boolean;
      satelliteSeats: number;
      /** Bounty events only (PKO, bounty, mystery; 2026-12-10). The bounty
       * figures the decision context held at this action: without them a
       * replay of a bounty event ran it as a regular event (finding of the
       * NLH lane, docs/horse-root-causes.d/a-replayed-bounty-node-carried-no-bounty-figures.md).
       * Absent on nodes recorded before the field existed: a replay must
       * rebuild them (benchmark/ReplayBountyAsOf.ts) or refuse the node. */
      bounty?: HorsePublicBountyFigures;
    }>;

/**
 * THE STAGE BEFORE ITS FINAL FIGURE EXISTS (satshort24, 2026-12-22; docs/horse-root-causes.d/
 * a-satellite-hand-had-no-stage-until-entry-closed.md). A satellite's award plan is written when entry closes, 30 to 80
 * minutes into play, so every hand before it was dealt with no public stage at all: 95,291 of 115,333 satellite hands, Dec 4-22. The other
 * case is a hand running through the hourly break, whose level clock is paused.
 *
 * DECLARED, never passed off as final: `status` stays 'unavailable', so no reader that asks for a captured stage takes
 * these numbers by accident. The seats are the ones the pool funds NOW (TournamentBrainContext.satelliteProvisionalPlan,
 * the award materializer's own arithmetic). Entries only add to the pool, so they are the fewest seats the plan can give,
 * and players left is today's field, not the final one. That is what every other tournament's stage already says while
 * its entry is open. No in-the-money or bubble flag: with entry open nobody can be on the bubble yet.
 */
export type HorsePublicProvisionalStage = Readonly<{
  rules: 'tournament-stage-provisional-v1';
  format: 'mtt' | 'sng' | 'spin' | 'hu_sng';
  entrants: number;
  playersLeft: number;
  spotsPaid: number;
  currentLevel: number;
  satellite: boolean;
  satelliteSeats: number;
  registrationOpen: boolean;
  lateRegistrationOpen: boolean;
  reentryOpen: boolean;
  rebuyOpen: boolean;
}>;
/** The issues a stage can be declared provisional over: the final figure cannot exist yet, and all the rest is known. */
const PROVISIONAL_STAGE_ISSUES: readonly string[] = [
  'satellite_award_depth_unavailable',
  'live_field_recovery_pending',
  'level_timing_paused',
];
const UMBRELLA_ISSUE = 'TOURNAMENT_CONTEXT_INCOMPLETE';

/**
 * AN OPEN REBUY OFFER NAMES TWO ISSUES, NEVER ONE (satprov27, PLO lead-27, 2026-12-26; docs/horse-root-causes.d/
 * a-satellite-hand-had-no-stage-until-entry-closed.md, second section). A busted player whose rebuy prompt has not
 * expired is counted in playersLeft and has no stack. In a satellite deriveContext keeps him in the count
 * (TournamentBrainContext.ts, `recoveryMovesTheMoney`: always true in a satellite), so the same context that says
 * `live_field_recovery_pending` also says `live_field_stack_cardinality_mismatch` (the two pushes onto `contextIssues`):
 * one stack fewer than players for each open offer. The list above allowed the first and not its companion, so every
 * hand dealt while any offer was open had no provisional stage: 777 of 8,336 satellite hands on Dec 25, all in 27
 * rebuy satellites, and 0 of 6,324 provisional hands ever carried an open offer.
 *
 * The companion is accepted ONLY as that pair: a satellite, `live_field_recovery_pending` in the same list, and as many
 * stacks missing as offers are open. A mismatch with no open offer, or with more stacks than players, is still a field
 * that cannot be counted and still refuses.
 *
 * THE GAP IS EXACTLY THE OPEN OFFERS (sat29, PLO lead-27, 2026-12-26; same root-cause file, third section). The first
 * repair accepted any positive gap, because the number of open offers was not on the context. "Fewer stacks than
 * players" is also what a field with a stack that failed to load looks like: one offer open and three stacks missing
 * was declared as if the offer explained all three. The context now carries the count the loader made
 * (`pendingRecoveryPlayers`, data only, present only above 0), and the companion is accepted only when
 * `playersLeft - stacks.length` equals it. A larger gap (a stack is missing for another reason), a smaller one (an
 * offer is counted that the field does not hold) and a context without the count all refuse.
 */
const PENDING_REBUY_ISSUE = 'live_field_recovery_pending';
const PENDING_REBUY_COMPANION_ISSUE = 'live_field_stack_cardinality_mismatch';
function anOpenRebuyOfferIsTheWholeGap(
  c: TournamentBrainContext,
  issues: readonly string[]
): boolean {
  return (
    c.satellite === true &&
    issues.includes(PENDING_REBUY_ISSUE) &&
    Array.isArray(c.stacks) &&
    Number.isSafeInteger(c.playersLeft) &&
    Number.isSafeInteger(c.pendingRecoveryPlayers) &&
    (c.pendingRecoveryPlayers as number) > 0 &&
    c.playersLeft - c.stacks.length === c.pendingRecoveryPlayers
  );
}

function provisionalStageOf(
  c: TournamentBrainContext,
  issues: readonly string[]
): HorsePublicProvisionalStage | undefined {
  const declared = (i: string) =>
    PROVISIONAL_STAGE_ISSUES.includes(i) ||
    (i === PENDING_REBUY_COMPANION_ISSUE && anOpenRebuyOfferIsTheWholeGap(c, issues));
  if (issues.length === 0 || !issues.every(declared)) return undefined;
  const needsPlan = issues.includes('satellite_award_depth_unavailable');
  const plan = needsPlan ? c.satelliteProvisional : null;
  if (needsPlan && (plan?.version !== 1 || !(plan.seats > 0))) return undefined;
  const seats = plan ? plan.seats : c.satelliteSeats;
  const spotsPaid = plan ? plan.paidLine : c.spotsPaid;
  const counts = [c.entrants, c.playersLeft, spotsPaid, c.currentLevel, seats];
  if (!counts.every((v) => Number.isSafeInteger(v) && v >= 0) || c.playersLeft < 1)
    return undefined;
  if (c.schemaVersion !== 1 || !['mtt', 'sng', 'spin', 'hu_sng'].includes(c.format))
    return undefined;
  const open = [c.registrationOpen, c.lateRegistrationOpen, c.reentryOpen, c.rebuyOpen];
  if (![c.satellite, ...open].every((v) => typeof v === 'boolean')) return undefined;
  return Object.freeze({
    rules: 'tournament-stage-provisional-v1' as const,
    format: c.format,
    entrants: c.entrants,
    playersLeft: c.playersLeft,
    spotsPaid,
    currentLevel: c.currentLevel,
    satellite: c.satellite,
    satelliteSeats: seats,
    registrationOpen: c.registrationOpen,
    lateRegistrationOpen: c.lateRegistrationOpen,
    reentryOpen: c.reentryOpen,
    rebuyOpen: c.rebuyOpen,
  });
}

/** What a bounty event's decision reads about bounties, counted at capture.
 * Heads are public (each seat's head is shown on the felt,
 * seatBountyHeads.ts); they are recorded by seat, never by user id, and only
 * for the seats dealt into this hand. */
export type HorsePublicBountyFigures = Readonly<{
  rules: 'tournament-bounty-public-v1';
  /** share of the funded pools sitting in bounties (TournamentBrainContext) */
  bountyFactor: number;
  prizePoolCents: number;
  bountyPoolCents: number;
  /** mean live head per remaining player, cents */
  meanBountyCents: number;
  mysteryChestsLeft: number;
  mysteryMeanCents: number;
  mysteryTopCents: number;
  mysteryTopLive: boolean;
  /** [seat, head in cents], ascending seat, only seats whose head is > 0 */
  headsBySeat: ReadonlyArray<readonly [number, number]>;
}>;

/** A dealt seat and the user on it, as the dealing layer holds them. */
export type HorsePublicSeatIdentity = Readonly<{ seat: number; user_id: string }>;

/** The bounty figures of a bounty event, or undefined (not a bounty event, or
 * a figure the cache holds is not a finite non-negative number: then nothing
 * is recorded and a replay treats the node as one it cannot price). */
function captureBountyFigures(
  c: Pick<TournamentBrainContextSnapshot, 'context'>['context'],
  seated: ReadonlyArray<HorsePublicSeatIdentity> | undefined
): HorsePublicBountyFigures | undefined {
  if (!c || !(c.isPko || c.isBounty || c.isMysteryBounty)) return undefined;
  const nums = [
    c.bountyFactor,
    c.prizePoolCents,
    c.bountyPoolCents,
    c.meanBountyCents,
    c.mysteryChestsLeft,
    c.mysteryMeanCents,
    c.mysteryTopCents,
  ];
  if (!nums.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)) return undefined;
  if (typeof c.mysteryTopLive !== 'boolean') return undefined;
  const heads: Array<readonly [number, number]> = [];
  const byUser = c.bountyByUser;
  if (byUser && typeof byUser === 'object')
    for (const p of seated ?? []) {
      if (!Number.isSafeInteger(p.seat) || typeof p.user_id !== 'string') continue;
      if (!Object.prototype.hasOwnProperty.call(byUser, p.user_id)) continue;
      const head = Number(byUser[p.user_id]);
      if (Number.isFinite(head) && head > 0) heads.push(Object.freeze([p.seat, head] as const));
    }
  heads.sort((a, b) => a[0] - b[0]);
  return Object.freeze({
    rules: 'tournament-bounty-public-v1' as const,
    bountyFactor: c.bountyFactor,
    prizePoolCents: c.prizePoolCents,
    bountyPoolCents: c.bountyPoolCents,
    meanBountyCents: c.meanBountyCents,
    mysteryChestsLeft: c.mysteryChestsLeft,
    mysteryMeanCents: c.mysteryMeanCents,
    mysteryTopCents: c.mysteryTopCents,
    mysteryTopLive: c.mysteryTopLive,
    headsBySeat: Object.freeze(heads),
  });
}

/** A context that is not complete: unavailable, with the missing inputs named and the declared provisional stage. */
function incompleteStage(s: ReturnType<HorsePublicTournamentReader>): HorsePublicTournamentStage {
  const base = {
    version: 1 as const,
    status: 'unavailable' as const,
    reason: 'context_incomplete' as const,
  };
  try {
    const named = [
      ...new Set([
        ...(Array.isArray(s.issues) ? s.issues : []),
        ...(Array.isArray(s.context?.contextIssues) ? s.context.contextIssues : []),
      ]),
    ].filter((i) => i !== UMBRELLA_ISSUE && /^[a-z0-9_]{1,64}$/.test(i));
    if (named.length === 0) return Object.freeze(base);
    const provisional = s.context ? provisionalStageOf(s.context, named) : undefined;
    return Object.freeze({
      ...base,
      issues: Object.freeze(named.slice(0, 8)),
      ...(provisional ? { provisional } : {}),
    });
  } catch {
    // Counting only: an unreadable field leaves the plain reason, it never refuses the action.
    return Object.freeze(base);
  }
}

/** Bounded public stage only. This is not a full Phase 7 utility context.
 * Never copy the cache's per-user wallets, recovery eligibility or stack maps.
 * The reader is owned by the dealing layer and performs a synchronous cache read.
 */
export function captureHorsePublicTournamentStage(
  config: HandConfig,
  read?: HorsePublicTournamentReader,
  /** The dealt seats, for the public per-seat bounty heads (bounty events only). */
  seated?: ReadonlyArray<HorsePublicSeatIdentity>
): HorsePublicTournamentStage {
  const unavailable = (
    reason: Extract<HorsePublicTournamentStage, { status: 'unavailable' }>['reason'],
    detail?: Extract<HorsePublicTournamentStage, { status: 'unavailable' }>['detail']
  ): HorsePublicTournamentStage =>
    Object.freeze(
      detail
        ? { version: 1 as const, status: 'unavailable' as const, reason, detail }
        : { version: 1 as const, status: 'unavailable' as const, reason }
    );
  if (!config.isTournament) return Object.freeze({ version: 1, status: 'not_applicable' });
  if (!read) return unavailable('context_missing');
  let s: ReturnType<HorsePublicTournamentReader>;
  try {
    s = read();
  } catch {
    return unavailable('context_read_failed');
  }
  if (!s) return unavailable('context_missing');
  if (s.status === 'warming') return unavailable('context_warming');
  if (s.status === 'stale') return unavailable('context_stale');
  if (
    s.status !== 'complete' ||
    !s.context ||
    s.context.contextStatus !== 'complete' ||
    !Array.isArray(s.issues) ||
    s.issues.length ||
    !Array.isArray(s.context.contextIssues) ||
    s.context.contextIssues.length
  )
    return incompleteStage(s);
  const c = s.context;
  const count = (v: number) => Number.isSafeInteger(v) && v >= 0;
  // The first failing check is NAMED (2026-10-19): 29% of sampled tournament
  // hands read invalid_public_context and the single reason could not say
  // which of these eight checks was refusing them.
  const invalid = (
    detail: NonNullable<Extract<HorsePublicTournamentStage, { status: 'unavailable' }>['detail']>
  ) => unavailable('invalid_public_context', detail);
  if (c.schemaVersion !== 1) return invalid('schema_version');
  if (!['mtt', 'sng', 'spin', 'hu_sng'].includes(c.format)) return invalid('format');
  if (s.ageMs === null || !Number.isFinite(s.ageMs) || s.ageMs < 0 || s.ageMs > 60_000)
    return invalid('age');
  if (![c.entrants, c.playersLeft, c.spotsPaid, c.currentLevel, c.satelliteSeats].every(count))
    return invalid('counts');
  if (c.playersLeft < 2) return invalid('players_left');
  // TournamentBrainContext and the persisted blind clock use zero-based levels.
  if (c.entrants < c.playersLeft || c.spotsPaid > c.entrants) return invalid('counts');
  if (!Number.isInteger(c.seatsPerTable) || c.seatsPerTable < 2 || c.seatsPerTable > 10)
    return invalid('capacity');
  if (
    ![
      c.inMoney,
      c.nearBubble,
      c.finalTable,
      c.handForHandExpected,
      c.onBreak,
      c.registrationOpen,
      c.lateRegistrationOpen,
      c.reentryOpen,
      c.rebuyOpen,
      c.addOnPeriodOpen,
      c.isPko,
      c.isBounty,
      c.isMysteryBounty,
      c.satellite,
    ].every((v) => typeof v === 'boolean')
  )
    return invalid('flags');
  if (!['none', 'pending', 'active', 'complete'].includes(c.mysteryBountyStage))
    return invalid('mystery_stage');
  // A hand retains its dealt stakes when the clock advances during play. The
  // decision projection already recognizes this exact previous-level case;
  // retain that hand's level here too, without inventing a missing snapshot.
  const sameHandStakes = (smallBlind: number, bigBlind: number, ante: number) =>
    smallBlind === config.smallBlind && bigBlind === config.bigBlind && ante === (config.ante ?? 0);
  const currentLevelMatches = sameHandStakes(c.currentSmallBlind, c.currentBigBlind, c.currentAnte);
  const previous = c.previousLevel;
  const previousLevelMatches =
    !currentLevelMatches &&
    previous != null &&
    Number.isSafeInteger(previous.level) &&
    previous.level >= 0 &&
    previous.level < c.currentLevel &&
    typeof previous.durationMin === 'number' &&
    Number.isFinite(previous.durationMin) &&
    previous.durationMin > 0 &&
    sameHandStakes(previous.smallBlind, previous.bigBlind, previous.ante);
  if (
    (!currentLevelMatches && !previousLevelMatches) ||
    ((config.ante ?? 0) > 0 && c.anteType !== (config.bigBlindAnte ? 'big_blind' : 'per_player'))
  )
    return unavailable('hand_level_mismatch');
  let bounty: HorsePublicBountyFigures | undefined;
  try {
    bounty = captureBountyFigures(c, seated);
  } catch {
    // Counting only: a figure that cannot be read leaves the node unpriced
    // for a replay; it never refuses the stage or the action.
    bounty = undefined;
  }
  return Object.freeze({
    version: 1,
    status: 'captured',
    rules: 'tournament-stage-public-v1',
    ageMs: s.ageMs,
    format: c.format,
    entrants: c.entrants,
    playersLeft: c.playersLeft,
    spotsPaid: c.spotsPaid,
    seatsPerTable: c.seatsPerTable,
    currentLevel: previousLevelMatches ? previous!.level : c.currentLevel,
    inMoney: c.inMoney,
    nearBubble: c.nearBubble,
    finalTable: c.finalTable,
    handForHand: c.handForHandExpected,
    onBreak: c.onBreak,
    registrationOpen: c.registrationOpen,
    lateRegistrationOpen: c.lateRegistrationOpen,
    reentryOpen: c.reentryOpen,
    rebuyOpen: c.rebuyOpen,
    addOnPeriodOpen: c.addOnPeriodOpen,
    isPko: c.isPko,
    isBounty: c.isBounty,
    isMysteryBounty: c.isMysteryBounty,
    mysteryBountyStage: c.mysteryBountyStage,
    satellite: c.satellite,
    satelliteSeats: c.satelliteSeats,
    ...(bounty ? { bounty } : {}),
  });
}
