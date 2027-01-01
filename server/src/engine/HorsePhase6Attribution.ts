/** Private observational Phase6 receipt. No full decision, I/O, RNG or clock read.
 * Captures the lookup actually performed; does not certify causal influence. */
import type { HorseDecision, SeatPlayer } from '../types.js';
import { isDeepStrictEqual as samePhase6Provenance } from 'node:util';
import {
  lightningVpipFloorLimpOnlyInputs,
  vpipFloorCallDown,
  vpipFloorLimpOnlyApplies,
  vpipFloorLimpOnlyStep,
  SHORT_STACK_NO_FLAT_BB,
  type HorseDecideOpts,
  type HorseGameStateV2,
} from './HorseLogic.js';
import {
  horseTournamentProvenanceIsValid,
  horseTournamentProvenanceMatchesSnapshot,
  type HorseTournamentDecisionProvenance,
} from './HorseTournamentContextProvenance.js';
import {
  TOURNAMENT_ANTE_TYPES,
  TOURNAMENT_CONTEXT_STATUSES,
  TOURNAMENT_FALLBACK_PRECEDENCE,
  TOURNAMENT_GAME_FAMILIES,
  TOURNAMENT_PREFLOP_ATLAS_REVISION,
  TOURNAMENT_POSITIONS,
  TOURNAMENT_PREFLOP_BRANCHES,
  interpolateTournamentDepth,
  tournamentCoordinateIsValid,
  tournamentPositionForSeat,
  tournamentPreflopCell,
  tournamentVelocityUrgency,
  classifyTournamentPreflopBranch,
  tournamentMZone,
  tournamentNextLevelProjectionApplies,
  type TournamentPreflopPolicy,
  type TournamentPreflopPolicyInput,
} from './HorseTournamentPreflop.js';
import { horsePolicyDealtPlayers } from './multiway/DealtSeatCensus.js';
import { headsUpTournamentStackInPlay } from './HorseHeadsUpStackInPlay.js';
import {
  holeCardCount,
  isHiLoVariant,
  isOmahaVariant,
  isShortDeckVariant,
} from './VariantRules.js';
import { isFixedLimitVariant, isPotLimitVariant } from './BettingStructure.js';
import { NASH_V2_CALL_MAX_BB } from './HorseNashPushFoldV2.js';
import {
  deadSmallBlindRing,
  seatRing,
  seatRolesReadThePosts,
  type PostedBlindSeats,
} from './HorseSeatRoles.js';

export type Phase6ReferenceRoute =
  | 'legacy_preflop'
  | 'chart_open_jam'
  | 'chart_bb_defend'
  | 'variant_price'
  | 'intent_engine';
export interface Phase6LookupObservation {
  coordinate: Omit<TournamentPreflopPolicyInput, 'm'> & { mVelocityMPerMinute: number };
  policy: TournamentPreflopPolicy;
}
export interface HorsePhase6Attribution {
  version: 'horse-phase6-attribution-v1' | 'horse-phase6-attribution-v2';
  status: 'bypassed' | 'unavailable' | 'atlas_evaluated';
  route: Phase6ReferenceRoute;
  reason:
    | 'legacy_preflop_owner'
    | 'outside_tournament'
    | 'tournament_schema_unavailable'
    | 'm_unavailable'
    | 'lookup_unavailable'
    | 'chart_return'
    | 'variant_price_return'
    | 'atlas_forwarded'
    | 'unsupported_variant'
    | 'incomplete_context'
    | 'invalid_coordinate';
  inputSource: {
    basis: 'provided_decision_snapshot';
    stateSchemaVersion: number | null;
    tournamentSchemaVersion: number | null;
    tournamentMode: boolean;
    /** Present together only on v2. Missing v1 data is historical, not reconstructed. */
    tournamentContext?: HorseTournamentDecisionProvenance;
    atlasRevision?: typeof TOURNAMENT_PREFLOP_ATLAS_REVISION;
  };
  atlasEvaluated: boolean;
  forwardedToIntentEngine: boolean;
  lookup: Phase6LookupObservation | null;
  referenceProposal: { action: HorseDecision['action']; amount: number | null };
  causalInfluence: 'not_established';
  gtoOptimality: 'not_established';
}
type Phase6Snapshot = {
  fence?: string;
  gameState: HorseGameStateV2;
  player: SeatPlayer;
  opts?: {
    v7?: boolean;
    v7Preflop?: boolean;
    v13?: boolean;
    v18Squeeze?: boolean;
    v18Straddle?: boolean;
    v27GtoCharts?: boolean;
    v38Ev?: boolean;
    v53Pressure?: boolean;
    nashCallVsJam?: boolean;
    mind?: boolean;
    vpipFloorLimpOnly?: boolean;
    vpipFloorLimpOnlyTenHandWindow?: boolean;
    vpipFloorLimpOnlyTenHandWindowGames?: readonly string[];
    omahaOpponentLifetimeHud?: boolean;
    lightningVpipFloorLimpOnly?: boolean;
  };
};
export interface Phase6ReferenceObservation {
  route: Phase6ReferenceRoute;
  lookup: Phase6LookupObservation | null;
}
const routes = [
  'legacy_preflop',
  'chart_open_jam',
  'chart_bb_defend',
  'variant_price',
  'intent_engine',
];
const actions = ['fold', 'check', 'call', 'bet', 'raise', 'all_in'];
// The receipt validator reads the atlas domain it validates against; it keeps
// no second copy of the families, statuses, ante types or fallback names.
const gameFamilies: readonly string[] = [
  ...TOURNAMENT_GAME_FAMILIES.supported,
  ...TOURNAMENT_GAME_FAMILIES.labeled,
];
const contextStatuses: readonly string[] = TOURNAMENT_CONTEXT_STATUSES;
const anteTypes: readonly string[] = TOURNAMENT_ANTE_TYPES;
const fallbackReasons: readonly (string | null)[] = [null, ...TOURNAMENT_FALLBACK_PRECEDENCE];
const obj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const exact = (v: unknown, keys: string[]): v is Record<string, unknown> =>
  obj(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const schema = (v: unknown) => v === null || (Number.isSafeInteger(v) && Number(v) >= 0);
const freeze = <T>(v: T): T => {
  if (v && typeof v === 'object') {
    for (const x of Object.values(v)) freeze(x);
    Object.freeze(v);
  }
  return v;
};

/** The worker transport removes Object.freeze. Own and freeze the receipt again
 * before an executor witness can outlive the returned decision object. */
export function copyPhase6Attribution(value: HorsePhase6Attribution): HorsePhase6Attribution {
  return freeze(structuredClone(value));
}

/** Own only the finite public coordinate and already-computed policy fields.
 * M covering-opponent arrays and private cards are deliberately not copied. */
export function observePhase6Lookup(
  input: TournamentPreflopPolicyInput,
  policy: TournamentPreflopPolicy
): Phase6LookupObservation {
  return freeze({
    coordinate: {
      gameFamily: input.gameFamily,
      contextStatus: input.contextStatus,
      tableSize: input.tableSize,
      heroPosition: input.heroPosition,
      raiserPosition: input.raiserPosition,
      anteType: input.anteType,
      branch: input.branch,
      stackBB: input.stackBB,
      mVelocityMPerMinute: input.m?.velocityMPerMinute ?? 0,
    },
    policy: {
      schemaVersion: policy.schemaVersion,
      cell: policy.cell,
      source: policy.source,
      fallbackReason: policy.fallbackReason,
      branch: policy.branch,
      depth: { ...policy.depth },
      shifts: { ...policy.shifts },
    },
  });
}
function expectedStatus(
  route: Phase6ReferenceRoute,
  lookup: Phase6LookupObservation | null
): HorsePhase6Attribution['status'] {
  if (route !== 'intent_engine') return 'bypassed';
  return lookup?.policy.source === 'deterministic_baseline' ? 'atlas_evaluated' : 'unavailable';
}
function expectedReason(
  r: Pick<HorsePhase6Attribution, 'route' | 'lookup' | 'inputSource'>,
  mPresent?: boolean
): HorsePhase6Attribution['reason'] {
  if (r.route === 'legacy_preflop') return 'legacy_preflop_owner';
  if (r.route === 'chart_open_jam' || r.route === 'chart_bb_defend') return 'chart_return';
  if (r.route === 'variant_price') return 'variant_price_return';
  if (!r.inputSource.tournamentMode) return 'outside_tournament';
  if (r.inputSource.tournamentSchemaVersion !== 1) return 'tournament_schema_unavailable';
  if (!r.lookup) return mPresent === false ? 'm_unavailable' : 'lookup_unavailable';
  return r.lookup.policy.fallbackReason ?? 'atlas_forwarded';
}
export function createPhase6Attribution(
  observation: Phase6ReferenceObservation,
  gs: HorseGameStateV2,
  tournamentMode: boolean,
  reference: HorseDecision
): HorsePhase6Attribution | undefined {
  // Diagnostics cannot turn a successful reference decision into an exception.
  try {
    const receipt: HorsePhase6Attribution = {
      version:
        gs.tournament?.contextProvenance === undefined
          ? 'horse-phase6-attribution-v1'
          : 'horse-phase6-attribution-v2',
      status: expectedStatus(observation.route, observation.lookup),
      route: observation.route,
      reason: 'lookup_unavailable',
      inputSource: {
        basis: 'provided_decision_snapshot',
        stateSchemaVersion: gs.stateSchemaVersion ?? null,
        tournamentSchemaVersion: gs.tournament?.schemaVersion ?? null,
        tournamentMode,
        ...(gs.tournament?.contextProvenance === undefined
          ? {}
          : {
              tournamentContext: gs.tournament.contextProvenance,
              atlasRevision: TOURNAMENT_PREFLOP_ATLAS_REVISION,
            }),
      },
      atlasEvaluated: observation.lookup !== null,
      forwardedToIntentEngine: observation.route === 'intent_engine' && observation.lookup !== null,
      lookup: observation.lookup,
      referenceProposal: { action: reference.action, amount: reference.amount ?? null },
      causalInfluence: 'not_established',
      gtoOptimality: 'not_established',
    };
    receipt.reason = expectedReason(receipt, !!gs.tournament?.m);
    return horsePhase6AttributionIsValid(receipt) ? copyPhase6Attribution(receipt) : undefined;
  } catch {
    return undefined;
  }
}
export function horsePhase6AttributionIsValid(value: unknown): value is HorsePhase6Attribution {
  try {
    if (
      !exact(value, [
        'version',
        'status',
        'route',
        'reason',
        'inputSource',
        'atlasEvaluated',
        'forwardedToIntentEngine',
        'lookup',
        'referenceProposal',
        'causalInfluence',
        'gtoOptimality',
      ]) ||
      !['horse-phase6-attribution-v1', 'horse-phase6-attribution-v2'].includes(
        value.version as string
      ) ||
      !routes.includes(value.route as string) ||
      value.causalInfluence !== 'not_established' ||
      value.gtoOptimality !== 'not_established' ||
      !exact(value.inputSource, [
        'basis',
        'stateSchemaVersion',
        'tournamentSchemaVersion',
        'tournamentMode',
        ...(value.version === 'horse-phase6-attribution-v2'
          ? ['tournamentContext', 'atlasRevision']
          : []),
      ]) ||
      value.inputSource.basis !== 'provided_decision_snapshot' ||
      !schema(value.inputSource.stateSchemaVersion) ||
      !schema(value.inputSource.tournamentSchemaVersion) ||
      typeof value.inputSource.tournamentMode !== 'boolean' ||
      !exact(value.referenceProposal, ['action', 'amount']) ||
      !actions.includes(value.referenceProposal.action as string) ||
      !(
        value.referenceProposal.amount === null ||
        (finite(value.referenceProposal.amount) && value.referenceProposal.amount >= 0)
      )
    )
      return false;
    const r = value as unknown as HorsePhase6Attribution;
    if (
      r.version === 'horse-phase6-attribution-v2' &&
      (!r.inputSource.tournamentMode ||
        r.inputSource.atlasRevision !== TOURNAMENT_PREFLOP_ATLAS_REVISION ||
        !horseTournamentProvenanceIsValid(r.inputSource.tournamentContext))
    )
      return false;
    if (
      r.atlasEvaluated !== (r.lookup !== null) ||
      r.forwardedToIntentEngine !== (r.route === 'intent_engine' && r.lookup !== null) ||
      r.status !== expectedStatus(r.route, r.lookup)
    )
      return false;
    if (r.lookup !== null) {
      if (!exact(r.lookup, ['coordinate', 'policy'])) return false;
      const c = r.lookup.coordinate,
        p = r.lookup.policy;
      if (
        !exact(c, [
          'gameFamily',
          'contextStatus',
          'tableSize',
          'heroPosition',
          'raiserPosition',
          'anteType',
          'branch',
          'stackBB',
          'mVelocityMPerMinute',
        ]) ||
        !gameFamilies.includes(c.gameFamily) ||
        !contextStatuses.includes(c.contextStatus) ||
        !finite(c.tableSize) ||
        !finite(c.stackBB) ||
        c.stackBB < 0 ||
        !finite(c.mVelocityMPerMinute) ||
        !TOURNAMENT_POSITIONS.includes(c.heroPosition) ||
        !(c.raiserPosition === null || TOURNAMENT_POSITIONS.includes(c.raiserPosition)) ||
        !anteTypes.includes(c.anteType) ||
        !TOURNAMENT_PREFLOP_BRANCHES.includes(c.branch) ||
        !exact(p, [
          'schemaVersion',
          'cell',
          'source',
          'fallbackReason',
          'branch',
          'depth',
          'shifts',
        ]) ||
        p.schemaVersion !== 1 ||
        typeof p.cell !== 'string' ||
        p.cell.length > 512 ||
        p.branch !== c.branch ||
        !['deterministic_baseline', 'labeled_fallback'].includes(p.source) ||
        !fallbackReasons.includes(p.fallbackReason) ||
        (p.source === 'deterministic_baseline') !== (p.fallbackReason === null) ||
        !exact(p.depth, ['lower', 'upper', 'weight']) ||
        !exact(p.shifts, ['open', 'jam', 'call', 'threeBet', 'fourBet']) ||
        Object.values(p.shifts).some((x) => !finite(x) || Math.abs(x) > 1)
      )
        return false;
      const validCoordinate = tournamentCoordinateIsValid(
        c.tableSize,
        c.heroPosition,
        c.raiserPosition
      );
      const expectedFallback = !validCoordinate
        ? 'invalid_coordinate'
        : !(TOURNAMENT_GAME_FAMILIES.supported as readonly string[]).includes(c.gameFamily)
          ? 'unsupported_variant'
          : c.contextStatus !== 'complete'
            ? 'incomplete_context'
            : null;
      if (p.fallbackReason !== expectedFallback) return false;
      const depth = interpolateTournamentDepth(c.stackBB);
      if (
        p.depth.lower !== depth.lower ||
        p.depth.upper !== depth.upper ||
        p.depth.weight !== depth.weight ||
        (p.source === 'labeled_fallback' && Object.values(p.shifts).some((x) => x !== 0))
      )
        return false;
      // Cell is the exact source format, rebuilt by the atlas's own builder,
      // not a parsed string used as authority.
      const cell = tournamentPreflopCell({
        gameFamily: c.gameFamily,
        source: p.source,
        tableSize: c.tableSize,
        validCoordinate: p.fallbackReason !== 'invalid_coordinate',
        heroPosition: c.heroPosition,
        raiserPosition: c.raiserPosition,
        anteType: c.anteType,
        branch: c.branch,
        depth,
        velocityUrgency: tournamentVelocityUrgency(c.mVelocityMPerMinute),
      });
      if (
        p.cell !== cell ||
        !r.inputSource.tournamentMode ||
        r.inputSource.tournamentSchemaVersion !== 1 ||
        r.route === 'legacy_preflop'
      )
        return false;
    }
    const reason = expectedReason(r);
    return r.reason === reason || (reason === 'lookup_unavailable' && r.reason === 'm_unavailable');
  } catch {
    return false;
  }
}
/** Exactly the four variant facts used by the source preflop route. Importing
 * the pure rule modules avoids HorseEval's RNG/governor initialization closure. */
function sourceVariantFacts(s: HorseGameStateV2) {
  const v = (s.gameVariant || 'nlh').toLowerCase(),
    rules = s.variantRules;
  return {
    omaha: rules
      ? rules.holeCardsUse === 'exactly_two' && rules.boardCardsUse === 'exactly_three'
      : isOmahaVariant(v),
    short: rules ? rules.deckSize === 36 : isShortDeckVariant(v),
    holes: rules ? rules.holeCardsDealt : holeCardCount(v),
    fixed:
      rules && s.bettingStructure !== undefined
        ? s.bettingStructure === 'fixed_limit'
        : isFixedLimitVariant(v),
  };
}
/** Source classifier's public-census path. Null is a legacy cash ring whose
 * old classifier may depend on private card presence; do not read or infer it.
 * This duplicates routing, not strategy thresholds or atlas shift arithmetic. */
/** The posts the recorded decision read its seat roles from: its own opts say whether the option was on. */
const snapshotPosts = (snapshot: Phase6Snapshot): PostedBlindSeats | undefined =>
  seatRolesReadThePosts(snapshot.opts) && snapshot.gameState.blindSeats?.smallBlind === null
    ? snapshot.gameState.blindSeats
    : undefined;
function publicReferencePosition(heroSeat: number, snapshot: Phase6Snapshot) {
  const s = snapshot.gameState,
    v13 = snapshot.opts?.v13 !== false;
  const hasCensus = s.dealtSeatIds !== undefined;
  const allPlayersDealt = hasCensus || s.tournament?.schemaVersion === 1;
  if (v13 && !allPlayersDealt) return null;
  const players = hasCensus
    ? horsePolicyDealtPlayers(s.players, heroSeat, s.dealtSeatIds)
    : s.players;
  const inHand = players
    .filter((p) => v13 || !p.is_folded || p.seat === heroSeat)
    .map((p) => p.seat)
    .sort((a, b) => a - b);
  if (s.dealerSeat === undefined || inHand.length < 2) return 'middle';
  const order = seatRing(s.dealerSeat, inHand, snapshotPosts(snapshot));
  const index = order.indexOf(heroSeat),
    n = order.length;
  if (index === -1) return 'middle';
  if (n === 2) return heroSeat === s.dealerSeat ? 'sb' : 'bb';
  if (index === 0) return 'sb';
  if (index === 1) return 'bb';
  const nonBlind = n - 2,
    position = index - 2;
  if (position >= nonBlind - 2) return 'late';
  return position < Math.max(1, Math.ceil((nonBlind - 2) / 2)) ? 'early' : 'middle';
}
/** Necessary source-input gates only. Chart hydration, adherence/mixed draws
 * and successful equity work remain worker observations, never replayed here. */
export function necessaryReferenceRouteGates(
  route: Phase6ReferenceRoute,
  snapshot: Phase6Snapshot,
  /** false: as if no option could have moved a line (referenceRouteOnlyByOption asks the difference) */
  anOptionCouldMoveIt = true
): boolean {
  if (route === 'legacy_preflop' || route === 'intent_engine') return true;
  const s = snapshot.gameState,
    p = snapshot.player,
    o = snapshot.opts ?? {};
  const { omaha, short, holes, fixed } = sourceVariantFacts(s);
  const movedStack = anOptionCouldMoveIt ? headsUpTournamentStackInPlay(p, s) : null;
  const bb = s.bigBlind > 0 ? s.bigBlind : 2,
    toCall = Math.max(0, s.currentBet - p.bet);
  const history = (s.actionHistory || []).filter((a) => a.stage === 'preflop');
  let raises = 0,
    limpers = 0,
    callers = 0,
    last = -1;
  for (const a of history) {
    if (
      a.action === 'raise' ||
      a.action === 'bet' ||
      (a.action === 'all_in' && a.isFullRaise !== undefined)
    ) {
      raises++;
      callers = 0;
      last = a.seat;
    } else if (a.action === 'call' || a.action === 'all_in') {
      if (raises === 0) limpers++;
      else callers++;
    }
  }
  const straddle =
    (o.v18Straddle ?? true) !== false &&
    s.straddleActive === true &&
    raises === 0 &&
    s.currentBet > bb * 1.05 &&
    s.currentBet <= bb * 2.2;
  if (!straddle && history.length === 0 && s.currentBet > bb * 1.05)
    raises = s.currentBet > bb * 4.5 ? 2 : 1;
  if (route === 'variant_price') {
    if ((o.v38Ev ?? true) === false || toCall <= 0 || last < 0 || s.allInOrFold === true)
      return false;
    const raiser = s.players.find((x) => x.seat === last),
      call = Math.min(toCall, p.stack);
    if (!raiser) return false;
    // The solverless variants price a shove or a 40%-of-stack wager here.
    // HEADS-UP OMAHA THE 40% IS OF THE STACK IN PLAY TOO (2026-12-28; omahaTournamentHeadsUpCommitZoneReadsTheStackInPlay).
    // The switch reaches the worker after this request was built, so the request cannot say whether the option was on: the
    // question is whether this price COULD have answered, at the Horse's own stack or, in an Omaha high tournament hand
    // with two dealt in, at what is left of the stack in play. The one definition of that stack is the option's own.
    const hiLo = s.variantRules
      ? s.variantRules.splitLow8OrBetter === true
      : isHiLoVariant(s.gameVariant);
    const inPlay =
      omaha && !hiLo && holes >= 4 && holes <= 6 && s.bombPot !== true ? movedStack : null;
    const shareStack = inPlay === null ? p.stack : Math.max(0, Math.min(p.stack, inPlay - p.bet));
    const variantShape =
      (omaha || short || holes !== 2 || fixed) &&
      (raiser.is_all_in === true || call >= shareStack * 0.4);
    // MANIAC PRESSURE (#7683, 2026-10-22): every variant, hold'em included,
    // prices a maniac's shove, re-raise or quarter-stack raise on this route
    // (HorseLogic maniacPrice38). The maniac read itself is private to
    // HorseMind, so the gate admits the public shape of that price. Without
    // it every hold'em maniac price was refused as route_gate, and a refused
    // receipt is fatal: release 0bbe3ebd restarted the engine 8 times between
    // 20:29 and 22:28 UTC on 2,810 such refusals.
    const maniacShape = raiser.is_all_in === true || raises >= 2 || call >= p.stack * 0.25;
    if (!variantShape && !maniacShape) return false;
    const committed = s.players.filter(
      (x) =>
        !x.is_folded &&
        (!x.is_sitting_out || x.is_all_in) &&
        x.seat !== p.seat &&
        (x.is_all_in || (Number.isFinite(x.bet) && x.bet >= s.currentBet - 0.005))
    );
    const perOpponent = omaha ? holes : p.cards.length;
    return (
      committed.length > 0 &&
      perOpponent >= 2 &&
      committed.length * perOpponent <=
        (short ? 36 : 52) - p.cards.length - (p.knownDeadCards?.length ?? 0) - 5
    );
  }
  if (
    (o.v27GtoCharts ?? true) === false ||
    p.cards.length !== 2 ||
    omaha ||
    short ||
    fixed ||
    s.straddleActive === true
  )
    return false;
  const position = publicReferencePosition(p.seat, snapshot),
    depth = (p.stack + p.bet) / bb;
  if (route === 'chart_open_jam') {
    // THE CHART IS ASKED AT THE STACK IN PLAY HEADS-UP (2026-12-28; holdemTournamentHeadsUpPushFoldLineReadsTheStackInPlay).
    // The switch reaches the worker after this request was built, so the request cannot say whether the option was on: the
    // question is whether the chart COULD have been asked, at the Horse's own stack or, with two dealt in to a
    // tournament hand, at the stack in play. The one definition of that stack is the option's own.
    const inPlay = movedStack;
    const askedAt = inPlay === null ? depth : Math.min(depth, inPlay / bb);
    return (
      raises === 0 &&
      limpers === 0 &&
      callers === 0 &&
      !history.some((a) => a.action === 'all_in') &&
      position !== 'bb' &&
      toCall <= bb &&
      askedAt > 0 &&
      askedAt <= 15
    );
  }
  // NASH CALL VS JAM IS A chart_bb_defend RETURN (2026-11-09). #10010 made
  // every hold'em seat facing a lone open-jam at NASH_V2_CALL_MAX_BB or less
  // call or fold from the Nash table's caller side (HorseLogic, nash_call_vs_jam)
  // and stamped it as the solver call-off it is, on this route. This gate still
  // admitted only the sb_push chart's big blind against a small-blind jam with
  // one opponent, so every other seat's receipt was refused as route_gate and
  // the engine folded the horse on the fallback: release bff6eed3, 19:36 to
  // 19:51Z, 3,843 fallback folds in 730 of 1,788 tournament hands. The hand
  // class and the Nash probability are private; this admits exactly the public
  // shape of that one return: the first and only raise is an all-in, nobody has
  // called or limped, hero has not acted, and the effective depth is inside the
  // solved table.
  if (route === 'chart_bb_defend' && (o.nashCallVsJam ?? true) !== false) {
    const jammer = last >= 0 ? s.players.find((x) => x.seat === last) : undefined;
    const effectiveNash =
      jammer && p.stack + p.bet > 0 ? Math.min(p.stack + p.bet, jammer.stack + jammer.bet) / bb : 0;
    if (
      raises === 1 &&
      callers === 0 &&
      limpers === 0 &&
      jammer !== undefined &&
      jammer.is_all_in === true &&
      history.some((a) => a.seat === last && a.action === 'all_in') &&
      !history.some((a) => a.seat === p.seat) &&
      toCall > 0 &&
      s.allInOrFold !== true &&
      effectiveNash > 0 &&
      effectiveNash <= NASH_V2_CALL_MAX_BB
    )
      return true;
  }
  const raiserPosition = last >= 0 ? publicReferencePosition(last, snapshot) : null;
  const opponents = s.players.filter(
    (x) =>
      !x.is_folded && x.seat !== p.seat && (o.v13 === false || !x.is_sitting_out || x.is_all_in)
  ).length;
  const effective = Math.min(depth, s.currentBet / bb);
  return (
    (position === null || position === 'bb') &&
    raises === 1 &&
    (raiserPosition === null || raiserPosition === 'sb') &&
    opponents === 1 &&
    history.some((a) => a.seat === last && a.action === 'all_in') &&
    toCall > 0 &&
    effective > 0 &&
    effective <= 25
  );
}
/**
 * THE OPTION A ROUTE WAS ADMITTED THROUGH (2026-12-28). The gates above admit a route an option COULD have produced,
 * because the switch reaches the worker after the request was built. So a stray route with the option off would pass
 * them unseen. This names the option where the public state admits the route ONLY because of it, and null everywhere
 * else; the client counts a decision whose own per-hand receipts do not name that option
 * (phase6_route_admitted_by_an_unnamed_option_seen) and reports it. Any value above 0 is a fault.
 */
export function referenceRouteOnlyByOption(
  route: Phase6ReferenceRoute,
  snapshot: Phase6Snapshot
): string | null {
  if (
    !necessaryReferenceRouteGates(route, snapshot) ||
    necessaryReferenceRouteGates(route, snapshot, false)
  )
    return null;
  return route === 'chart_open_jam'
    ? 'holdemTournamentHeadsUpPushFoldLineReadsTheStackInPlay'
    : 'omahaTournamentHeadsUpCommitZoneReadsTheStackInPlay';
}
/**
 * A STRAY ROUTE: the decision's route is admitted only through an option its own per-hand receipts do not name. Null for
 * every other decision. The client counts and reports it; it refuses nothing.
 */
export function strayOptionRoute(
  decision: Pick<HorseDecision, 'tournamentPreflopAttribution'>,
  snapshot: Phase6Snapshot,
  receipts: ReadonlyArray<{ option: string }> | undefined
): { route: Phase6ReferenceRoute; option: string } | null {
  const route = decision.tournamentPreflopAttribution?.route;
  if (route === undefined) return null;
  const option = referenceRouteOnlyByOption(route, snapshot);
  if (option === null || (receipts ?? []).some((r) => r.option === option)) return null;
  return { route, option };
}
/** Check only literal returns of the named source route; no equity or draw
 * is repeated. These are raw reference proposals, before legalizer/controller. */
/** V53 PRESSURE 4-BET IS A VARIANT_PRICE RETURN (2026-10-26).
 * HorseLogic's variant_price route also returns a raise: hero opened, a
 * pressure target re-raised without going all in, hero still has chips
 * behind, and hero is clear of the price (v53_pressure_four_bet). The shape
 * check knew only fold, call and all-in, so every such tournament 4-bet was
 * refused as reference_shape and the horse folded on the fallback. The
 * opponent read and the equity gap are private; this admits exactly the
 * public shape and the deterministic target of that one return. */
function v53PressureFourBetShape(amount: number | null, snapshot: Phase6Snapshot): boolean {
  const s = snapshot.gameState,
    p = snapshot.player,
    o = snapshot.opts ?? {};
  if ((o.v53Pressure ?? true) === false || o.mind === false) return false;
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return false;
  if (
    !s.legalActions?.includes('raise') ||
    s.minRaiseTo == null ||
    s.maxRaiseTo == null ||
    s.maxRaiseTo < s.minRaiseTo
  )
    return false;
  const history = (s.actionHistory || []).filter((a) => a.stage === 'preflop');
  let raises = 0,
    last = -1;
  for (const a of history)
    if (
      a.action === 'raise' ||
      a.action === 'bet' ||
      (a.action === 'all_in' && a.isFullRaise !== undefined)
    ) {
      raises++;
      last = a.seat;
    }
  if (raises !== 2) return false;
  const raiser = s.players.find((x) => x.seat === last);
  if (!raiser || raiser.is_all_in === true) return false;
  const toCall = Math.max(0, s.currentBet - p.bet);
  if (Math.min(toCall, p.stack) >= p.stack) return false;
  if (
    !history.some((a) => a.userId === p.user_id && (a.action === 'raise' || a.action === 'all_in'))
  )
    return false;
  const potLimit =
    s.variantRules && s.bettingStructure !== undefined
      ? s.bettingStructure === 'pot_limit'
      : isPotLimitVariant((s.gameVariant || 'nlh').toLowerCase());
  const target = potLimit
    ? s.maxRaiseTo
    : Math.min(s.maxRaiseTo, Math.max(s.minRaiseTo, s.currentBet * 2.3));
  return amount === Math.round(target * 100) / 100;
}
/** V58 A SHORT TOURNAMENT STACK DOES NOT FLAT (HorseLogic, Dan 2026-10-25):
 * a no-limit hold'em tournament stack of at most SHORT_STACK_NO_FLAT_BB big
 * blinds, facing a raise that leaves it chips behind, answers with the JAM or
 * the fold - from the V38 variant price and from the reference's maniac
 * call-down alike, on every seat including a big blind heads-up against the
 * opener. That jam is a reference proposal: before this shape was admitted
 * the big-blind and heads-up jams were refused as reference_shape, and the
 * engine's liveness fallback folded the hand the brain had chosen to jam.
 * Public facts only; no strategy or equity is re-run here. */
function v58ShortStackJamShape(snapshot: Phase6Snapshot): boolean {
  const s = snapshot.gameState,
    p = snapshot.player;
  if (snapshot.opts?.mind === false || s.stage !== 'preflop') return false;
  const tournament = s.gameMode
    ? s.gameMode === 'tournament'
    : s.tournament != null || (s.bigBlind ?? 0) >= 10;
  if (!tournament) return false;
  const f = sourceVariantFacts(s);
  const potLimit =
    s.variantRules && s.bettingStructure !== undefined
      ? s.bettingStructure === 'pot_limit'
      : isPotLimitVariant((s.gameVariant || 'nlh').toLowerCase());
  if (f.omaha || f.short || f.fixed || potLimit || f.holes !== 2) return false;
  const bb = s.bigBlind > 0 ? s.bigBlind : 0;
  if (!(bb > 0) || (p.stack + (p.bet || 0)) / bb > SHORT_STACK_NO_FLAT_BB) return false;
  const toCall = Math.max(0, s.currentBet - (p.bet || 0));
  if (!(toCall > 0) || !(p.stack > toCall)) return false;
  return (s.actionHistory || []).some(
    (a) =>
      a.stage === 'preflop' &&
      a.seat !== p.seat &&
      (a.action === 'raise' ||
        a.action === 'bet' ||
        (a.action === 'all_in' && a.isFullRaise !== undefined))
  );
}
/** THE FLOOR'S LIMP IS A REFERENCE RETURN ON EVERY ROUTE (2026-11-19).
 * With vpipFloorLimpOnly (a floored cash table) or lightningVpipFloorLimpOnly
 * (a floored fast-table pool) the reference node turns a preflop fold in an
 * unraised pot into the limp or the small blind's completion AFTER the named
 * source route has returned (HorseLogic, reference node, vpipFloorLimpOnlyStep).
 * The shape check knew only the older floor call-down, which a pool never
 * arms (a pool snapshot carries no table vpipFloor) and which a table arms on
 * another line and only for a call of at most 15% of the stack. So the limp
 * of a hold'em stack of 15 big blinds or less, folded to on the chart_open_jam
 * route (jam, check or fold only), was refused as reference_shape and the
 * engine folded the seat on the liveness fallback: build dfaa9717, Lightning
 * NLH 0.50/1.00, 2026-11-19 18:37-18:38Z, hands 60140196, 60140303 and
 * 60140317, one Horse on 6.92 to 8.92 big blinds, 8 refusals in the 28
 * minutes the pool option was on.
 *
 * This asks the one bounded owner of that limp whether a fold could become
 * exactly this call, in the reference node's own order (the table option
 * first, else the pool option). Selection 'every' tests that the limp is
 * possible without pricing it: no equity draw, no RNG, no chart replay.
 * Public facts only. The table half asks possibility (see below): the option
 * reaches the worker through the switch, not through the request. */
function vpipFloorLimpOnlyShape(amount: number | null, snapshot: Phase6Snapshot): boolean {
  if (typeof amount !== 'number') return false;
  const s = snapshot.gameState,
    p = snapshot.player,
    o: HorseDecideOpts = snapshot.opts ?? {};
  const tournament = s.gameMode
    ? s.gameMode === 'tournament'
    : s.tournament != null || (s.bigBlind ?? 0) >= 10;
  const fold: HorseDecision = { action: 'fold', thinkTime: 0 };
  let limp: HorseDecision;
  // The switch delivers vpipFloorLimpOnly (and vpipFloorLimpOnlyTenHandWindow)
  // inside the worker, after this request was built, exactly as it delivers
  // the pool option (#11491): the request's opts cannot say whether the table
  // option was on. So the question asked is whether the table floor COULD
  // limp this hand - a floored cash table in the option's scope, short of its
  // line, an unraised pot - and whether this call is exactly that limp.
  // Without that a table floor limp on a jam/check/fold chart route was
  // refused as reference_shape and the seat folded on the liveness fallback.
  const possible: HorseDecideOpts = {
    ...o,
    vpipFloorLimpOnly: true,
    vpipFloorLimpOnlyTenHandWindow: true,
    omahaOpponentLifetimeHud: true,
  };
  if (vpipFloorLimpOnlyApplies(s, possible, tournament)) {
    limp = vpipFloorLimpOnlyStep(fold, p, s, () => 0, 'every').decision;
  } else {
    const pool = lightningVpipFloorLimpOnlyInputs(s, o, tournament);
    if (pool === null || !(pool.shortfallHands > 0 || pool.preempt)) return false;
    limp = vpipFloorLimpOnlyStep(
      fold,
      p,
      {
        stage: s.stage,
        currentBet: s.currentBet,
        bigBlind: s.bigBlind,
        straddleActive: s.straddleActive,
        actionHistory: s.actionHistory,
      },
      () => 0,
      'every',
      pool.shortfallHands > 0 ? pool.shortfallHands : 1
    ).decision;
  }
  return limp.action === 'call' && amount === limp.amount;
}
/** A LIGHTNING POOL'S FLOOR LIMP IS A REFERENCE RETURN (2026-11-19).
 * lightningVpipFloorLimpOnly turns an unraised preflop fold of a floored
 * Lightning pool into the limp (HorseLogic lightningVpipFloorLimpOnlyInputs +
 * vpipFloorLimpOnlyStep), inside the reference, after the named source route
 * returned - exactly like the table floor's call-down above. The pool floor is
 * not the table floor (gs.lightningVpipFloor, never vpipFloor), so the
 * call-down question above answers no, and every such limp on chart_open_jam
 * (a short stack's jam/check/fold chart) was refused as reference_shape: 8 of
 * 8 refusals on dfaa9717f826 between 18:27Z and 18:55Z 2026-11-19, all with
 * the option on, 0 before and 0 after its rollback (Lightning NLH 0.50/1,
 * route chart_open_jam, call 1 = the big blind, hero 8.92 behind). The switch
 * delivers the option inside the worker, after this request was built, so the
 * request cannot say whether it was on: the question asked is whether the pool
 * floor COULD limp this hand - a floored pool short of its window (or one hand
 * early), an unraised pot at most the big blind, chips behind - and whether
 * this call is exactly that limp. Public facts and the pool count only; no
 * equity drawn (the forced selection is 'every', the preempt is tested at its
 * one-hand bar with a constant zero price, positive probability). */
function lightningPoolFloorLimpShape(amount: number | null, snapshot: Phase6Snapshot): boolean {
  const s = snapshot.gameState,
    p = snapshot.player;
  if (s.stage !== 'preflop') return false;
  const tournament = s.gameMode
    ? s.gameMode === 'tournament'
    : s.tournament != null || (s.bigBlind ?? 0) >= 10;
  const pool = lightningVpipFloorLimpOnlyInputs(
    s,
    { lightningVpipFloorLimpOnly: true },
    tournament
  );
  if (pool === null || !(pool.shortfallHands > 0 || pool.preempt)) return false;
  const forced = pool.shortfallHands > 0;
  const limp = vpipFloorLimpOnlyStep(
    { action: 'fold', thinkTime: 0 },
    p,
    {
      stage: s.stage,
      currentBet: s.currentBet,
      bigBlind: s.bigBlind,
      straddleActive: s.straddleActive,
      actionHistory: s.actionHistory,
    },
    () => 0,
    forced ? 'every' : 'priced',
    forced ? pool.shortfallHands : 1
  );
  return limp.decision.action === 'call' && amount === limp.decision.amount;
}
export function referenceReturnShape(r: HorsePhase6Attribution, snapshot: Phase6Snapshot): boolean {
  if (r.route === 'intent_engine' || r.route === 'legacy_preflop') return true;
  const s = snapshot.gameState,
    p = snapshot.player,
    { action, amount } = r.referenceProposal;
  const toCall = Math.max(0, s.currentBet - p.bet),
    call = Math.min(toCall, p.stack);
  // The reference node applies the VPIP-floor call-down AFTER the named
  // source route returns. Its call is therefore a valid reference proposal
  // even when the chart itself only returns jam/check/fold. Ask that one
  // bounded owner whether a fold could become exactly this call. A constant
  // zero tests positive probability, without drawing RNG, replaying a chart
  // or changing any strategy. All source-route and graph binding checks stay.
  if (action === 'call') {
    const floorCall = vpipFloorCallDown({ action: 'fold', thinkTime: 0 }, p, s, () => 0);
    if (floorCall.action === 'call' && amount === floorCall.amount) return true;
    // The limp-only floors act at the same place (see vpipFloorLimpOnlyShape).
    if (vpipFloorLimpOnlyShape(amount, snapshot)) return true;
    // A pool floor delivered by the switch after the request was built (#11491).
    if (lightningPoolFloorLimpShape(amount, snapshot)) return true;
  }
  if (action === 'all_in' && amount === null && v58ShortStackJamShape(snapshot)) return true;
  // The reference's maniac call-down answers a call that is the whole stack
  // with the unsized all-in (HorseLogic maniacCallDown, allInCall). That
  // call-off is the call itself, on this route, in cash and deep alike.
  if (
    r.route === 'variant_price' &&
    action === 'all_in' &&
    amount === null &&
    p.stack > 0 &&
    toCall >= p.stack
  )
    return true;
  if (r.route === 'chart_open_jam')
    return (
      amount === null &&
      (action === 'all_in' ||
        (action === 'check' && toCall <= 0) ||
        (action === 'fold' && toCall > 0))
    );
  if (action === 'fold') return amount === null;
  // THE MANIAC CALL-DOWN'S CALL IS ROUNDED TO CENTS (2026-11-07). The route
  // returns the raw `min(toCall, stack)`, but the reference's maniac call-down
  // (HorseLogic maniacCallDown) turns this route's fold into
  // `Math.round(call * 100) / 100`. At cent stakes the subtraction is not
  // exact - Lightning NLH 0.25/0.50, a 1.15 raise over a 0.25 small blind owes
  // 0.8999999999999999 - so the rounded call missed this strict equality by
  // one ulp and the decision was refused as reference_shape (hand cc8a59bb).
  // Admit exactly that one deterministic rounding, on the one route it runs.
  if (action === 'call')
    return (
      amount === call || (r.route === 'variant_price' && amount === Math.round(call * 100) / 100)
    );
  if (r.route === 'variant_price' && action === 'raise')
    return v53PressureFourBetShape(amount, snapshot);
  if (r.route === 'chart_bb_defend') return false;
  const last = (s.actionHistory || [])
    .filter(
      (a) =>
        a.stage === 'preflop' &&
        (a.action === 'raise' ||
          a.action === 'bet' ||
          (a.action === 'all_in' && a.isFullRaise !== undefined))
    )
    .at(-1)?.seat;
  return (
    action === 'all_in' &&
    amount === null &&
    p.stack > call * 1.5 &&
    s.players.some(
      (x) =>
        !x.is_folded &&
        !x.is_sitting_out &&
        !x.is_all_in &&
        x.stack > 0 &&
        x.seat !== p.seat &&
        x.seat !== last
    )
  );
}
/** Every way a returned receipt can disagree with the snapshot it claims to
 * describe. A refusal always carries one of these names; nothing is refused
 * silently and nothing mismatched is accepted. */
export type Phase6AttributionMismatch =
  | 'provenance_snapshot'
  | 'attribution_missing'
  | 'receipt_invalid'
  | 'fallback_lineage'
  | 'reference_owner'
  | 'version_provenance'
  | 'route_gate'
  | 'reference_shape'
  | 'stage_or_schema'
  | 'context_status'
  | 'm_velocity'
  | 'm_unavailable_claim'
  | 'm_missing'
  | 'coordinate_table_size'
  | 'coordinate_hero_position'
  | 'coordinate_raiser_position'
  | 'coordinate_stack_bb'
  | 'coordinate_branch'
  | 'coordinate_game_family'
  | 'coordinate_ante_type'
  | 'reference_graph'
  | 'reference_transition'
  | 'exception';

/** Structural/source-input binding only. This does not rerun a mixed strategy
 * or certify each shift's economic correctness or final causal influence.
 * Returns null when the receipt matches the snapshot, otherwise the first
 * named reason it does not. The declared lookup coordinate is recomputed from
 * the public snapshot and every axis that disagrees is refused by name. */
export function horsePhase6AttributionMismatch(
  decision: HorseDecision,
  snapshot: Phase6Snapshot
): Phase6AttributionMismatch | null {
  try {
    const s = snapshot.gameState;
    const provenance = s.tournament?.contextProvenance;
    if (!horseTournamentProvenanceMatchesSnapshot(snapshot)) return 'provenance_snapshot';
    const r = decision.tournamentPreflopAttribution;
    if (r === undefined)
      return provenance === undefined ||
        s.stage !== 'preflop' ||
        decision.policyFallback === 'brain_exception'
        ? null
        : 'attribution_missing';
    if (!horsePhase6AttributionIsValid(r)) return 'receipt_invalid';
    if (decision.policyFallback !== undefined) return 'fallback_lineage';
    const usesIntentReference = snapshot.opts?.v7Preflop ?? snapshot.opts?.v7 !== false;
    if ((r.route === 'legacy_preflop') === usesIntentReference) return 'reference_owner';
    if (
      provenance === undefined
        ? r.version !== 'horse-phase6-attribution-v1'
        : r.version !== 'horse-phase6-attribution-v2' ||
          !samePhase6Provenance(r.inputSource.tournamentContext, provenance)
    )
      return 'version_provenance';
    if (!necessaryReferenceRouteGates(r.route, snapshot)) return 'route_gate';
    if (!referenceReturnShape(r, snapshot)) return 'reference_shape';
    if (
      s.stage !== 'preflop' ||
      r.inputSource.stateSchemaVersion !== (s.stateSchemaVersion ?? null) ||
      r.inputSource.tournamentSchemaVersion !== (s.tournament?.schemaVersion ?? null) ||
      r.inputSource.tournamentMode !==
        (s.gameMode ? s.gameMode === 'tournament' : s.tournament != null || (s.bigBlind ?? 0) >= 10)
    )
      return 'stage_or_schema';
    if (
      r.lookup &&
      r.lookup.coordinate.contextStatus !== (s.tournament?.contextStatus ?? 'incomplete')
    )
      return 'context_status';
    if (
      r.lookup &&
      r.lookup.coordinate.mVelocityMPerMinute !== (s.tournament?.m?.velocityMPerMinute ?? 0)
    )
      return 'm_velocity';
    if (!r.lookup && r.reason === 'm_unavailable' && !!s.tournament?.m)
      return 'm_unavailable_claim';
    if (r.lookup) {
      if (!s.tournament?.m) return 'm_missing';
      const hero = snapshot.player,
        options = snapshot.opts ?? {},
        c = r.lookup.coordinate;
      const bb = s.bigBlind > 0 ? s.bigBlind : 2;
      const seats =
        s.dealtSeatIds === undefined
          ? s.players.map((p) => p.seat)
          : horsePolicyDealtPlayers(s.players, hero.seat, s.dealtSeatIds).map((p) => p.seat);
      const history = (s.actionHistory ?? []).filter((a) => a.stage === 'preflop');
      let raises = 0,
        limpers = 0,
        callers = 0,
        priorCallers = 0,
        last = -1,
        first = -1;
      for (const a of history) {
        if (
          a.action === 'raise' ||
          a.action === 'bet' ||
          (a.action === 'all_in' && a.isFullRaise !== undefined)
        ) {
          raises++;
          priorCallers = callers;
          callers = 0;
          if (first < 0) first = a.seat;
          last = a.seat;
        } else if (a.action === 'call' || a.action === 'all_in') {
          if (raises === 0) limpers++;
          else callers++;
        }
      }
      const straddle =
        (options.v18Straddle ?? true) !== false &&
        s.straddleActive === true &&
        raises === 0 &&
        s.currentBet > bb * 1.05 &&
        s.currentBet <= bb * 2.2;
      if (!straddle && history.length === 0 && s.currentBet > bb * 1.05)
        raises = s.currentBet > bb * 4.5 ? 2 : 1;
      const posted = snapshotPosts(snapshot);
      const heroPosition = tournamentPositionForSeat(hero.seat, s.dealerSeat, seats, posted);
      const raiserPosition =
        last >= 0 ? tournamentPositionForSeat(last, s.dealerSeat, seats, posted) : null;
      const opponent =
        last >= 0
          ? s.players.find(
              (p) => p.seat === last && !p.is_folded && (!p.is_sitting_out || p.is_all_in)
            )
          : undefined;
      const heroDepth = Math.max(0, hero.stack + hero.bet);
      const depth = opponent
        ? Math.min(heroDepth, Math.max(0, opponent.stack + opponent.bet)) / bb
        : heroDepth / bb;
      const m = s.tournament.m,
        imminent = tournamentNextLevelProjectionApplies(
          s.tournament.nextBlindInMin,
          s.tournament.nextBlindMult
        );
      const priorActed = history.some(
        (a) => a.seat === hero.seat && a.action !== 'fold' && a.action !== 'check'
      );
      const voluntaryAllIn = new Set(
        history.filter((a) => a.action === 'all_in').map((a) => a.seat)
      );
      const branch = classifyTournamentPreflopBranch({
        raises,
        limpers,
        callers,
        callersOfPreviousRaise: priorCallers,
        opponentsAllIn: s.players.filter(
          (p) => p.seat !== hero.seat && !p.is_folded && p.is_all_in && voluntaryAllIn.has(p.seat)
        ).length,
        opponentsLeft: s.players.filter(
          (p) =>
            !p.is_folded &&
            p.seat !== hero.seat &&
            (options.v13 === false || !p.is_sitting_out || p.is_all_in)
        ).length,
        stackBB: hero.stack / bb,
        mZone: imminent
          ? tournamentMZone(Math.min(m.effectiveM, m.projectedEffectiveM), m.zone)
          : m.zone,
        heroPosition,
        raiserPosition,
        heroPreviouslyActed: priorActed,
        heroWasInitialRaiser: first === hero.seat,
        squeezed:
          (options.v18Squeeze ?? true) !== false &&
          raises === 2 &&
          priorCallers >= 1 &&
          first === hero.seat,
      });
      const { omaha, short, holes, fixed } = sourceVariantFacts(s);
      const family = omaha ? 'omaha' : !short && holes === 2 && !fixed ? 'nlh' : 'other';
      const anteType =
        s.tournament.anteType ??
        (s.bigBlindAnte === true ? 'big_blind' : (s.ante ?? 0) > 0 ? 'per_player' : 'none');
      if (
        c.tableSize !==
        (deadSmallBlindRing(posted, seats)?.length ?? s.tournament.playersAtTable ?? seats.length)
      )
        return 'coordinate_table_size';
      if (c.heroPosition !== heroPosition) return 'coordinate_hero_position';
      if (c.raiserPosition !== raiserPosition) return 'coordinate_raiser_position';
      if (c.stackBB !== depth) return 'coordinate_stack_bb';
      if (c.branch !== branch) return 'coordinate_branch';
      if (c.gameFamily !== family) return 'coordinate_game_family';
      if (c.anteType !== anteType) return 'coordinate_ante_type';
    }
    // New producer receipts are attached immediately before graph.finish. A
    // missing reference graph is not a legacy receipt when attribution exists.
    const graph = decision.policyGraph,
      first = graph?.transitions?.[0];
    if (
      (graph?.version !== 'horse-policy-order-v1' &&
        graph?.version !== 'horse-policy-order-v2' &&
        graph?.version !== 'horse-policy-order-v3') ||
      !Array.isArray(graph.transitions) ||
      !exact(first, ['node', 'before', 'after', 'changed', 'elapsedMs']) ||
      first.node !== 'reference' ||
      first.before !== null ||
      first.changed !== false ||
      !finite(first.elapsedMs) ||
      first.elapsedMs < 0 ||
      !exact(first.after, ['action', 'amount'])
    )
      return 'reference_graph';
    return first.after.action === r.referenceProposal.action &&
      first.after.amount === r.referenceProposal.amount
      ? null
      : 'reference_transition';
  } catch {
    return 'exception';
  }
}
/** Boolean form of `horsePhase6AttributionMismatch` for callers that only
 * need to know whether the receipt binds to the snapshot. */
export function horsePhase6AttributionMatchesSnapshot(
  decision: HorseDecision,
  snapshot: Phase6Snapshot
): boolean {
  return horsePhase6AttributionMismatch(decision, snapshot) === null;
}

/** PUBLIC SHAPE OF A REFUSED REFERENCE RETURN (2026-11-07).
 *
 * A `reference_shape` refusal used to carry nothing but its name: 1 of
 * 789,282 eligible decisions (Lightning NLH 0.25/0.50, hand cc8a59bb) could
 * not be explained because neither the returned shape nor the shape the
 * validator expected was recorded. This is the bounded diagnostic context the
 * refusal now carries: the route, the returned action and amount, and every
 * public input the shape check reads (prices, the hero's own stack and bet,
 * the legal raise bounds, the V53 target, live player counts, mode).
 *
 * Public facts only. No hole card, no opponent read, no equity and no other
 * player's identity is included; every field is a finite number, a boolean,
 * null, or a short enumerated string. Flat, so a log line shows all of it. */
export interface Phase6RefusalShape {
  route: string | null;
  action: string | null;
  amount: number | null;
  /** The call the strict check expects: min(currentBet - heroBet, heroStack). */
  expectedCall: number | null;
  /** That call rounded to cents, as the maniac call-down returns it. */
  expectedCallCents: number | null;
  /** The deterministic V53 4-bet target, rounded to cents. */
  expectedRaiseTo: number | null;
  minRaiseTo: number | null;
  maxRaiseTo: number | null;
  currentBet: number | null;
  heroBet: number | null;
  heroStack: number | null;
  bigBlind: number | null;
  /** Players not folded and not sitting out (all-in players count). */
  livePlayers: number;
  /** Other seats that could still answer a jam: live, not all in, chips behind,
   * not the last raiser (the generic all-in check needs at least one). */
  liveResponders: number;
  preflopRaises: number;
  lastRaiserIsAllIn: boolean | null;
  legalRaise: boolean;
  stage: string | null;
  mode: 'tournament' | 'cash';
  variant: string | null;
  structure: string | null;
}

const short = (v: unknown): string | null =>
  typeof v === 'string' && v.length > 0 ? v.slice(0, 32) : null;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function horsePhase6RefusalShape(
  decision: HorseDecision,
  snapshot: Phase6Snapshot
): Phase6RefusalShape | null {
  try {
    const s = snapshot.gameState,
      p = snapshot.player,
      r = decision.tournamentPreflopAttribution;
    const history = (s.actionHistory || []).filter((a) => a.stage === 'preflop');
    let raises = 0,
      last = -1;
    for (const a of history)
      if (
        a.action === 'raise' ||
        a.action === 'bet' ||
        (a.action === 'all_in' && a.isFullRaise !== undefined)
      ) {
        raises++;
        last = a.seat;
      }
    const toCall = Math.max(0, s.currentBet - p.bet),
      call = Math.min(toCall, p.stack);
    const potLimit =
      s.variantRules && s.bettingStructure !== undefined
        ? s.bettingStructure === 'pot_limit'
        : isPotLimitVariant((s.gameVariant || 'nlh').toLowerCase());
    const bounds = s.minRaiseTo != null && s.maxRaiseTo != null && s.maxRaiseTo >= s.minRaiseTo;
    const target = bounds
      ? potLimit
        ? s.maxRaiseTo!
        : Math.min(s.maxRaiseTo!, Math.max(s.minRaiseTo!, s.currentBet * 2.3))
      : null;
    const raiser = last >= 0 ? s.players.find((x) => x.seat === last) : undefined;
    const tournament = s.gameMode
      ? s.gameMode === 'tournament'
      : s.tournament != null || (s.bigBlind ?? 0) >= 10;
    return {
      route: short(r?.route),
      action: short(r?.referenceProposal?.action),
      amount: num(r?.referenceProposal?.amount),
      expectedCall: num(call),
      expectedCallCents: num(Math.round(call * 100) / 100),
      expectedRaiseTo: target === null ? null : num(Math.round(target * 100) / 100),
      minRaiseTo: num(s.minRaiseTo),
      maxRaiseTo: num(s.maxRaiseTo),
      currentBet: num(s.currentBet),
      heroBet: num(p.bet),
      heroStack: num(p.stack),
      bigBlind: num(s.bigBlind),
      livePlayers: s.players.filter((x) => !x.is_folded && (!x.is_sitting_out || x.is_all_in))
        .length,
      liveResponders: s.players.filter(
        (x) =>
          !x.is_folded &&
          !x.is_sitting_out &&
          !x.is_all_in &&
          x.stack > 0 &&
          x.seat !== p.seat &&
          x.seat !== last
      ).length,
      preflopRaises: raises,
      lastRaiserIsAllIn: raiser ? raiser.is_all_in === true : null,
      legalRaise: s.legalActions?.includes('raise') === true,
      stage: short(s.stage),
      mode: tournament ? 'tournament' : 'cash',
      variant: short(s.gameVariant),
      structure: short(s.bettingStructure),
    };
  } catch {
    return null;
  }
}
