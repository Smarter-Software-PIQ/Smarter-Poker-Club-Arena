import type { IsolateMemorySample } from '../../observability/isolateMemory.js';
import type {
  HorsePlanBatchBinding,
  HorsePlanContext,
  HorsePlanIssueDisposition,
  HorsePlanRefusal,
  HorsePlanRetirementReason,
  HorsePlanCommitDisposition,
  HorsePlanRetirementDisposition,
} from '../HorsePlanHandIdentity.js';
import type { HorsePlanAcceptance } from '../HorsePlanEffectReceipt.js';
/**
 * Structured-clone-safe messages for the one live HorseLogic compute lane.
 *
 * Every decision carries both the engine lifecycle generation and its exact
 * hand/turn fence.  They are echoed unchanged in every terminal response so
 * the table can discard work that finished after ownership, hand or turn
 * authority moved.  A request id orders the process-wide FIFO; it is not an
 * authority token by itself.
 */

import { createHash } from 'node:crypto';
import { HORSE_REVIEW_SIGNAL_KEYS } from '../HorseReviewSignals.js';
import { keptImmutable } from '../../lib/keptImmutable.js';

import type { HorseDecideOpts, HorseGameStateV2, HorseProfileMods } from '../HorseLogic.js';
import type { HorseMindDecisionEffect, ReadScope } from '../HorseMind.js';
import type { GovernorSnapshot } from '../EquityLoadGovernor.js';
import type { Card, HorseDecision, HorseStyle, SeatPlayer } from '../../types.js';
import type { solverPolicyArtifactStatus } from '../../gto/SolverPolicyArtifactLoader.js';
import type { HorseSolverStoreIdentity } from '../../gto/SolverStoreIdentity.js';
import type { HorseJournalHealth } from '../../services/HorseDecisionJournal.js';

export interface HorseDecisionFence {
  generation: number;
  fence: string;
}

/** Options the live caller may pass. Worker ownership fixes telemetry/depth. */
export type LiveHorseDecideOpts = Omit<
  HorseDecideOpts,
  | 'telemetry'
  | 'phase8PolicyFamily'
  | 'deepEquity'
  | 'decisionTimeMs'
  | 'observeMind'
  | 'mindObservationHand'
  | 'mindPlanContext'
  | 'gtoV31DatasetChecksum'
  | 'onGtoV31Decision'
>;

export interface LiveHorseDecisionSnapshot extends HorseDecisionFence {
  /** Private original-seat classification. Omitted legacy snapshots cannot prove eligibility. */
  savedProfileHumanIds?: string[];
  /** Private accepted-history prefix captured beside the live turn. Diagnostic
   * binding only; excluded from strategy sampling, included in input validation. */
  handJournalContext?: import('../HorseDecisionHandBinding.js').HorseHandJournalContext | null;
  handJournalCoordinate?:
    | import('../HorseDecisionHandBinding.js').HorseHandJournalCoordinate
    | null;
  /** Epoch captured while this turn snapshot was authoritative, before FIFO wait. */
  decisionTimeMs: number;
  /** Full input digest, including diagnostic evidence, validated by the worker. */
  decisionKey: string;
  player: SeatPlayer;
  gameState: HorseGameStateV2;
  style?: HorseStyle;
  mods?: HorseProfileMods;
  opts?: LiveHorseDecideOpts;
  /** OPPONENT HUD (2026-11-20, lane OPPONENT-HUD, option omahaOpponentLifetimeHud, default off): the lifetime public
   *  profile of every live opponent, attached by the engine only while the option is armed for a PLO4/PLO5 cash
   *  decision (services/OpponentHudStore.packetFor). Absent: the request and its key are exactly as before. */
  opponentHud?: import('../opponentHud/OpponentHud.js').OpponentHudPacket;
  /** THE ONE OPPONENT RECORD (opponentRecordIsOnePerPlayer): every opponent's read for this context (main thread) */
  opponentRecord?: import('../opponentRecord/OpponentRecordRead.js').OpponentRecordPacket;
  /** THE JAMMER'S SHOWN RE-JAM RECORD (holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams, default off): the
   *  18 derived counts of the ONE all-in opponent, attached by the engine only while the option is not off and only
   *  at its node (services/OpponentHudStore.shownJamsSnapshotField). Absent: the request and its key are as before. */
  shownJams?: import('../opponentHud/ShownJamDecision.js').ShownJamsField;
}

type HorseDecisionKeyInput = Pick<
  LiveHorseDecisionSnapshot,
  | 'fence'
  | 'decisionTimeMs'
  | 'player'
  | 'gameState'
  | 'style'
  | 'mods'
  | 'opts'
  | 'handJournalContext'
  | 'handJournalCoordinate'
  | 'opponentHud'
  | 'opponentRecord'
  | 'shownJams'
>;

function formatDecisionPath(segments: readonly (string | number)[]): string {
  let out = String.fromCharCode(36);
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    out += typeof seg === 'number' ? `[${seg}]` : `.${seg}`;
  }
  return out;
}

const CANONICAL_HASH_CHUNK_CHARS = 16 * 1024;

interface CanonicalHashWriter {
  readonly hash: { update(text: string | Uint8Array): unknown };
  chunk: string;
}

function appendCanonicalChunk(writer: CanonicalHashWriter, text: string): void {
  writer.chunk += text;
  if (writer.chunk.length >= CANONICAL_HASH_CHUNK_CHARS) {
    writer.hash.update(writer.chunk);
    writer.chunk = '';
  }
}

function flushCanonicalChunk(writer: CanonicalHashWriter): void {
  if (writer.chunk.length > 0) {
    writer.hash.update(writer.chunk);
    writer.chunk = '';
  }
}

/**
 * Stream canonical JSON into a SHA-256 hash using 16 KiB string chunks so we
 * neither allocate intermediate sorted-key object trees nor pay thousands of
 * per-token JS->C++ OpenSSL hash.update crossings per horse decision
 * (incident 1e532243). Byte-identical to
 * `JSON.stringify(canonicalDecisionValue(value))` for every valid input. The
 * text of a value kept immutable (lib/keptImmutable.ts) is written from what
 * this same walk produced the first time.
 */
function streamCanonicalDecisionJson(
  writer: CanonicalHashWriter,
  value: unknown,
  path: (string | number)[],
  keptRoot = false
): void {
  if (value === null) {
    appendCanonicalChunk(writer, 'null');
    return;
  }
  const type = typeof value;
  if (type === 'string') {
    appendCanonicalChunk(writer, JSON.stringify(value));
    return;
  }
  if (type === 'boolean') {
    appendCanonicalChunk(writer, value ? 'true' : 'false');
    return;
  }
  if (type === 'number') {
    const num = value as number;
    if (!Number.isFinite(num)) {
      throw new Error(`decision key contains non-finite number at ${formatDecisionPath(path)}`);
    }
    appendCanonicalChunk(writer, Object.is(num, -0) ? '0' : String(num));
    return;
  }
  if (!keptRoot && type === 'object') {
    const kept = keptImmutable(value as object);
    if (kept !== undefined) {
      if (kept.canonical === null) {
        // Kept as its UTF-8 bytes, outside the collected heap. A string built by appending stays a chain of every
        // piece appended until something flattens it, and join('') of one piece hands that same chain back: kept,
        // it held about 700 KB of small objects per opponent (2026-12-31, 700 MB live on the serving engine).
        const parts: Uint8Array[] = [];
        const own: CanonicalHashWriter = {
          hash: {
            update: (text) => parts.push(typeof text === 'string' ? Buffer.from(text) : text),
          },
          chunk: '',
        };
        streamCanonicalDecisionJson(own, value, path, true);
        flushCanonicalChunk(own);
        kept.canonical = Buffer.concat(parts);
      }
      flushCanonicalChunk(writer);
      writer.hash.update(kept.canonical);
      return;
    }
  }
  if (Array.isArray(value)) {
    appendCanonicalChunk(writer, '[');
    for (let i = 0; i < value.length; i++) {
      if (i > 0) appendCanonicalChunk(writer, ',');
      path.push(i);
      streamCanonicalDecisionJson(writer, value[i], path);
      path.pop();
    }
    appendCanonicalChunk(writer, ']');
    return;
  }
  if (type === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    appendCanonicalChunk(writer, '{');
    let wrote = false;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const item = record[key];
      // Structured clone cannot carry functions or symbols. Undefined object
      // fields are behaviorally identical to omission when options are spread.
      if (item === undefined) continue;
      if (wrote) appendCanonicalChunk(writer, ',');
      wrote = true;
      appendCanonicalChunk(writer, JSON.stringify(key));
      appendCanonicalChunk(writer, ':');
      path.push(key);
      streamCanonicalDecisionJson(writer, item, path);
      path.pop();
    }
    appendCanonicalChunk(writer, '}');
    return;
  }
  throw new Error(`decision key contains unsupported value at ${formatDecisionPath(path)}`);
}

/**
 * Bind worker validation to every supplied decision input, including diagnostics.
 * The raw millisecond clock is reduced to the exact hour bucket used by
 * moodOf(), so same-hour replay is stable while an actual strategy input is
 * not omitted. The digest keeps hero cards and public hand history out of log
 * keys without weakening worker-side equality validation.
 */
export function buildHorseDecisionKey(input: HorseDecisionKeyInput): string {
  const hash = createHash('sha256');
  const material: Record<string, unknown> = {
    ...(input.handJournalCoordinate !== undefined
      ? { handJournalCoordinate: input.handJournalCoordinate }
      : {}),
    schemaVersion: 1,
    fence: input.fence,
    decisionHour: Math.floor(input.decisionTimeMs / 3_600_000),
    player: input.player,
    gameState: input.gameState,
    style: input.style ?? null,
    mods: input.mods ?? null,
    opts: input.opts ?? null,
    ...(input.handJournalContext !== undefined
      ? { handJournalContext: input.handJournalContext }
      : {}),
    // OPPONENT HUD: bound only when attached (absent leaves every key byte-identical)
    ...(input.opponentHud !== undefined ? { opponentHud: input.opponentHud } : {}),
    // THE ONE OPPONENT RECORD: bound only when attached (absent leaves every key byte-identical)
    ...(input.opponentRecord !== undefined ? { opponentRecord: input.opponentRecord } : {}),
    // THE JAMMER'S SHOWN RE-JAM RECORD: bound only when attached (absent leaves every key byte-identical)
    ...(input.shownJams !== undefined ? { shownJams: input.shownJams } : {}),
  };
  const writer: CanonicalHashWriter = { hash, chunk: '' };
  streamCanonicalDecisionJson(writer, material, []);
  flushCanonicalChunk(writer);
  return `phase5-v1:${hash.digest('hex')}`;
}

/**
 * WHICH FIELDS OF THE TOURNAMENT PROJECTION MOVE THE STRATEGY DRAW (sat29, PLO lead-27, 2026-12-26).
 *
 * A Horse's mixed strategy is sampled from a key built over the game state the table engine hands the decision
 * (protocol.validatedHorsePolicySamplingKey). Every field of `gameState.tournament` is in that key unless it is left
 * out by name. So a field ADDED to the projection, data-only or not, changes the key of every decision that carries
 * it, and each of those decisions draws a different random number than it did the day before: no rule changed and
 * the hands did. On 2026-12-26 the count of open rebuy offers was one line away from doing that to every decision of
 * every tournament with an offer open; it was caught by reading, not by a test.
 *
 * Every key the table engine writes into the projection (ServerTableEngineTurns.horseTournamentContext) is therefore
 * in exactly ONE of the lists below, and aTournamentFieldNeverMovesTheStrategyDrawUnseen.law.test.ts fails when one is
 * in neither, when a listed name is no longer written, and when a list says something the key does not do.
 *
 * THE LISTS LIVE IN THIS FILE ON PURPOSE (2026-12-26). They were first put in a module of their own, which this file
 * imported: a file whose content decides what the strategy draw sees, bound by NO policy digest (this file is a
 * reference decision source, hashed into all four phase digests; a new file beside it is not, and the list of such
 * sources is frozen: HorseReferenceDecisionSources.test.ts refused the push). Here they are bound by the digests that
 * already bind the key they describe.
 *   - EXCLUDED: carried and bound by the full request key, left out of the draw. The place for a data-only field.
 *   - BOUND: in the draw. The baseline is what the key held when this file was written. Adding a name here resamples
 *     every decision that carries the field: it needs the lane lead and a stated reason (ADDED, below).
 */

/** Left out of the strategy draw's key; the full request key still binds each of them. */
export const HORSE_DRAW_KEY_EXCLUDED_TOURNAMENT_FIELDS = Object.freeze([
  'contextProvenance',
  'payoutTermsVersion',
  'prizePoolFinalized',
  'bubbleProtection',
  'prizeUnitCents',
  'finalizedPrizeLadder',
  // The number of open rebuy offers (sat29, 2026-12-26): newly captured data, read only by the satellite context
  // completion under options that are OFF. Carrying it resamples nothing: every decision of a tournament with an
  // offer open keeps the strategy draw it had before the field existed.
  'pendingRecoveryPlayers',
  // What the engine did with this table's own stacks (nashfin3, 2026-12-28): a mark for the record and the replays.
  'tableStacksInField',
] as const);

/** In the strategy draw's key since before this list existed (2026-12-26). Never add here: use ADDED with a reason. */
export const HORSE_DRAW_KEY_BASELINE_TOURNAMENT_FIELDS = Object.freeze([
  'schemaVersion',
  'contextStatus',
  'contextIssues',
  'sourceAgeMs',
  'tournamentId',
  'tournamentType',
  'tournamentStatus',
  'gameVariant',
  'entrants',
  'nearBubble',
  'inMoney',
  'playersLeft',
  'spotsPaid',
  'avgStackChips',
  'medianStackChips',
  'seatsPerTable',
  'playersAtTable',
  'currentLevel',
  'currentSmallBlind',
  'currentBigBlind',
  'currentAnte',
  'anteType',
  'nextSmallBlind',
  'nextBigBlind',
  'nextAnte',
  'levelDurationMin',
  'levelElapsedMin',
  'registrationOpen',
  'lateRegistrationOpen',
  'registrationRequiresAuthorization',
  'isPko',
  'isBounty',
  'isMysteryBounty',
  'mysteryBountyStage',
  'reentryAllowed',
  'reentryOpen',
  'maxReentries',
  'rebuyAllowed',
  'rebuyOpen',
  'maxRebuys',
  'addOnAvailable',
  'addOnPeriodOpen',
  'addOnCost',
  'addOnChips',
  'addOnLevels',
  'onBreak',
  'breakKeepsMemory',
  'handForHand',
  'handForHandExpected',
  'm',
  'bountyFactor',
  'stacks',
  'stackByUser',
  'payoutPct',
  'mysteryChestsLeft',
  'mysteryMeanCents',
  'mysteryTopCents',
  'mysteryTopLive',
  'meanBountyCents',
  'prizePoolCents',
  'committedPrizePoolCents',
  'dueAddOnPricingPoolCents',
  'dueAddOnChips',
  'finalPoolCentsPerChip',
  'bountyPoolCents',
  'buyInCents',
  'startingStackChips',
  'rebuyCostCents',
  'rebuyChips',
  'rebuyPrizeContributionCents',
  'rebuyBountyContributionCents',
  'reloadsUsed',
  'addOnTaken',
  'rebuyAffordable',
  'addOnAffordable',
  'finalTable',
  'nextBlindInMin',
  'nextBlindMult',
  'satellite',
  'satelliteSeats',
  'satelliteProvisional',
  'bountyByUser',
  'bountyByUserAfterKnockouts',
] as const);

/**
 * Fields put in the strategy draw's key on purpose after 2026-12-26: name -> why the decisions that carry it may be
 * resampled (the option it lands with, or the lead's ruling). Empty today.
 */
export const HORSE_DRAW_KEY_ADDED_TOURNAMENT_FIELDS: Readonly<Record<string, string>> =
  Object.freeze({});

/**
 * WHAT IS INSIDE THE FIELDS THAT ARE NOT ONE VALUE (n08, 2026-12-26). The lists above name the projection's own keys.
 * A field added INSIDE one of them (`m.newFigure`, an entry of `stackByUser` that is not a player) is in the draw's
 * key just the same, and no list named it. Every field of the projection that is in the draw and is not a single
 * number, string, flag or null is one of these, and aTournamentDecisionRecordsTheContextItRead holds each delivered
 * projection to it:
 *   - LISTS: every element is one value;
 *   - MAPS: number by player id; the delivered ids are never more than the ids of the context the engine read;
 *   - SHAPES: the exact nested keys (`*` stands for every element of a list).
 * A field of the excluded list is not held to a shape: nothing inside it reaches the draw.
 */
export const HORSE_DRAW_KEY_LIST_TOURNAMENT_FIELDS = Object.freeze([
  'contextIssues',
  'stacks',
  'payoutPct',
] as const);
export const HORSE_DRAW_KEY_MAP_TOURNAMENT_FIELDS = Object.freeze([
  'stackByUser',
  'bountyByUser',
  'bountyByUserAfterKnockouts',
] as const);
export const HORSE_DRAW_KEY_SHAPED_TOURNAMENT_FIELDS: Readonly<Record<string, readonly string[]>> =
  Object.freeze({
    m: Object.freeze([
      'schemaVersion',
      'orbitCostChips',
      'realM',
      'effectiveM',
      'projectedOrbitCostChips',
      'projectedM',
      'projectedEffectiveM',
      'projectedStackBB',
      'velocityMPerMinute',
      'coveringOpponentM',
      'coveringOpponents',
      'coveringOpponents.*',
      'coveringOpponents.*.userId',
      'coveringOpponents.*.stackChips',
      'coveringOpponents.*.realM',
      'coveringOpponents.*.effectiveM',
      'zone',
      'previousZone',
    ]),
    satelliteProvisional: Object.freeze([
      'version',
      'seats',
      'paidLine',
      'handForHandLine',
      'payoutPct',
      'payoutPct.*',
      'inMoney',
      'nearBubble',
      'pool',
      'ticketValue',
    ]),
  });

/**
 * Sampling excludes observational evidence; the FULL decision key above still
 * validates it. Empty option/modifier bags normalize to absent, so adding only
 * review metadata cannot choose another mixed strategy. Authored modifiers,
 * persona, state, fence, decision hour and all other options remain bound.
 * Reuse the digest only after the caller has validated the full request key.
 */
export function validatedHorsePolicySamplingKey(
  input: HorseDecisionKeyInput & { decisionKey: string }
): string {
  function project<T extends object>(
    value: T | undefined,
    excluded: readonly string[]
  ): T | undefined {
    if (!value) return undefined;
    const entries = Object.entries(value).filter(
      ([key, item]) => item !== undefined && !excluded.includes(key)
    );
    if (!entries.length) return undefined;
    return entries.length === Object.keys(value).length
      ? value
      : (Object.fromEntries(entries) as T);
  }
  const mods = project(input.mods, HORSE_REVIEW_SIGNAL_KEYS);
  // Legacy v41Leaks now controls diagnostic telemetry only.
  const opts = project(input.opts, ['v41Leaks']);
  const tournament = input.gameState.tournament;
  // Which tournament fields are left out of the draw, and why every other one is in it: the lists above.
  const captureKeys: readonly string[] = HORSE_DRAW_KEY_EXCLUDED_TOURNAMENT_FIELDS;
  const capturedState =
    !tournament ||
    !captureKeys.some((key) => (tournament as Record<string, unknown>)[key] !== undefined)
      ? input.gameState
      : { ...input.gameState, tournament: project(tournament, captureKeys) };
  // Exact SB is admission/read context, newly captured without resampling the
  // existing baseline strategy. The full request key still binds its bytes.
  // lightningVpipFloor (2026-11-18) is likewise newly captured: a pool's floor and the Horse's own
  // count are read only with lightningVpipFloorLimpOnly on, so carrying them resamples nothing.
  // ownVpipFloorLimpThisHand (vpipFloorLimpFoldsToARaise, 2026-11-27) likewise: read only with that option on,
  // and then only to fold; carrying it resamples nothing.
  const gameState = project(capturedState, [
    'smallBlind',
    'lightningVpipFloor',
    'ownVpipFloorLimpThisHand',
  ])!;
  return mods === input.mods &&
    opts === input.opts &&
    gameState === input.gameState &&
    input.handJournalContext === undefined &&
    input.handJournalCoordinate === undefined &&
    input.opponentHud === undefined &&
    input.opponentRecord === undefined &&
    input.shownJams === undefined
    ? input.decisionKey
    : buildHorseDecisionKey({
        ...input,
        gameState,
        mods,
        opts,
        handJournalContext: undefined,
        handJournalCoordinate: undefined,
        // the opponent profiles are read through the accessor, never a source of the strategy draw
        opponentHud: undefined,
        // the one record is read through its accessor, never a source of the strategy draw
        opponentRecord: undefined,
        // the jammer's shown record is read through its accessor, never a source of the strategy draw
        shownJams: undefined,
      });
}

export interface FastHorseDecisionRequest extends LiveHorseDecisionSnapshot {
  /** Private diagnostic on the original journal snapshot, never a strategy input. */
  savedProfilePresence?: import('./savedProfilePresence.js').SavedPresenceReceipt;
  /** Private individual read hydration, not a caller policy control or action authority. */
  ownPublicHistory?: import('./ownPublicHistory.js').HorseOwnPublicHistoryPacket;
  ownPublicHistoryState?: 'pending' | 'available' | 'unavailable';
  /** Original request-bound cache diagnostic, not a loaded-history qualification. */
  ownPublicHistoryProvenance?: import('./ownPublicHistoryProvenance.js').HorseHistoryReadProvenance;
  /** Existing nearest-size evidence, separately validated at the same <=10 cap. */
  durableOpponentDonorProfiles?: import('../HorseOpponentMemory.js').DurableOpponentProfile[];
  durableOpponentProfiles?: import('../HorseOpponentMemory.js').DurableOpponentProfile[];
  type: 'DECIDE_FAST';
  requestId: number;
}

export interface DeepHorseDecisionRequest extends LiveHorseDecisionSnapshot {
  type: 'DECIDE_DEEP';
  requestId: number;
  /** RNG snapshot returned by the corresponding fast decision. */
  rngBefore: number;
  /** V44 sample multiplier. Must be finite and greater than one. */
  deepEquity: number;
}

export interface CompletedHandObservation extends HorseDecisionFence {
  /** Accepted durable original terminal only: never learn, mirror, or replay effects. */
  terminalOnlySourceRelease?: string;
  horseTurnClocks?: Array<
    import('../HorseTurnClockReceipt.js').HorseTurnClockReceipt & { actionIndex: number }
  >;
  /** Public rules captured in the original accepted hand, never current table config. */
  publicMemoryDomain?: import('../HorsePublicMemoryDomain.js').HorsePublicMemoryDomain | null;
  /** STYLE READ learner (2026-11-13): the hand's format, set for every hand that carries a public memory domain,
   *  so the in-format style evidence is learned whether or not any durable profile row exists. */
  styleMemoryMode?: 'cash' | 'tournament';
  /** STYLE READ Horse reference (F2): the same value the hand_history row stores as has_human, so the live Horse
   *  reference counts exactly the hands the boot rebuild can read (has_human hands). Absent: not counted. */
  styleHasHuman?: boolean;
  /** Pool-owned original observer routing; separate from the accepted Phase 14 roster. */
  observerParticipants?: import('./observerParticipants.js').HorseObserverParticipants;
  /** Validated public-action profiles from the accepted hand path, back-filled or not
   * (HorseOpponentMemory.opponentProfileVersion).
   * Empty means unavailable; presence suppresses non-durable family pooling. */
  durableOpponentProfiles?: import('../HorseOpponentMemory.js').DurableOpponentProfile[];
  /** 'failed' only when the completed-hand profile read itself failed (busy, timeout, query error or
   * an invalid receipt). An empty durableOpponentProfiles is then not a successful read that found no
   * saved row, and pooledPublicProfiles keeps a briefly stale shared row instead of dropping it.
   * Absent: the read succeeded or was not attempted. */
  durableOpponentProfilesRead?: 'failed';
  /** UUID returned by the accepted hand transaction; absent on legacy replay. */
  committedHandId?: string;
  handKey: string;
  actions:
    | Array<{
        seat?: number;
        userId?: string;
        action: string;
        amount?: number;
        stage: string;
        timestamp?: number;
        isFullRaise?: boolean;
        publicNode?: import('../HorsePublicActionNode.js').HorsePublicActionNode;
        origin?: import('../../types.js').AcceptedActionOrigin;
        historyEvent?: 'uncalled_bet_returned';
        observationIdentity?: import('../HorseObservationIdentity.js').HorseObservationIdentity;
      }>
    | undefined;
  bigBlind: number;
  showdown?: Array<{ user_id: string; mucked: boolean; hand_name?: string }> | null;
  /** omahaBetReadIsPerOpponent's learner (HorseOmahaBetRead), one-board non-bomb hands only: the holdings
   *  revealed at showdown by user id (the same public reveal hand_history.hole_cards stores; never a mucked or
   *  folded hand) and the final board. */
  betReadShown?: Record<string, ReadonlyArray<{ rank: string; suit: string }>>;
  betReadBoard?: ReadonlyArray<{ rank: string; suit: string } | string>;
  riverCallContext?: import('../HorseRiverCallEvidence.js').RiverCallContext;
  retainedRiverCalls?: import('../HorseRiverCallEvidence.js').RiverCallSample[];
  /** Every dealt player's net (chips out less chips in), for the winner read
   *  (HorseWinnerRead). Absent on legacy callers and replay. */
  results?: Array<{ user_id: string; net: number }>;
  scope?: ReadScope | null;
  /**
   * P14.2: the private accepted actor roster the settlement transaction built
   * on first acceptance (or returned unchanged on replay), copied from the
   * door's success receipt. Absent means unknown. Private: journal and worker
   * only, never a public, projection, broadcast or client path. The worker
   * re-validates it (readReturnedRosterTransport, 16 KiB capsule bound) and
   * observes without it when it does not bind to this hand.
   */
  acceptedActorRoster?: import('../../services/horseAcceptedRoster/contract.js').ReturnedRosterTransport;
  /** Main-thread pool invalidation metadata for dealt Horses (stripped before worker IPC). */
  dealtHorseIds?: string[];
  dealtHorseFormat?: 'cash' | 'mtt' | 'sng' | 'spin' | 'hu_sng';
  dealtHorseCount?: number;
}

export interface ObserveCompletedHandRequest extends CompletedHandObservation {
  type: 'OBSERVE_COMPLETED_HAND';
  requestId: number;
}

export interface CommitDecisionEffectsRequest extends HorseDecisionFence {
  type: 'COMMIT_DECISION_EFFECTS';
  requestId: number;
  /** Original FAST issue identity; this requestId is only the new FIFO job. */
  planBinding: HorsePlanBatchBinding;
  effects: HorseMindDecisionEffect[];
  /** The exact controller-accepted wager. It must equal the issued decision's
   * final action; it becomes part of the durable accepted-effect receipt. */
  acceptance: HorsePlanAcceptance;
}

/** Ends only this original FAST's volatile ownership; never authorizes a wager. */
export interface RetireDecisionEffectsRequest extends HorseDecisionFence {
  type: 'RETIRE_DECISION_EFFECTS';
  requestId: number;
  planBinding: HorsePlanBatchBinding;
  reason: HorsePlanRetirementReason;
}

export interface ObserveHorseExecutionRequest extends HorseDecisionFence {
  type: 'OBSERVE_EXECUTION';
  requestId: number;
  witness: import('../HorseExecutionWitness.js').HorseExecutionWitness;
}

export interface ObserveHorseDiscardExecutionRequest extends HorseDecisionFence {
  type: 'OBSERVE_DISCARD_EXECUTION';
  requestId: number;
  execution: import('../../services/horseDecisionJournal/discard.js').HorseDiscardExecutionObservation;
}

/** Private client queue retirement only. The worker revalidates the original
 * snapshot without running its policy. This cannot authorize a live action. */
export interface ObserveHorseRequestRetirement extends HorseDecisionFence {
  type: 'OBSERVE_REQUEST_RETIREMENT';
  requestId: number;
  retiredRequest:
    | FastHorseDecisionRequest
    | DeepHorseDecisionRequest
    | DecidePineappleDiscardRequest;
  outcome: 'cancelled' | 'expired';
}

export interface HorseDecisionStatusRequest extends HorseDecisionFence {
  type: 'STATUS';
  requestId: number;
}

/** Private evidence only. This context must never enter a public table event
 * or alter the discard fence / policy sampling seed. */
export interface PineappleDiscardJournalContext {
  version: 1;
  tableId: string;
  handNumber: number;
  leaseGeneration: string;
  actorId: string;
  seat: number;
  requestedAtMs: number;
  lane: 'choice' | 'forced_runout';
  priorActions: import('../HorseDecisionHandBinding.js').HorseHandJournalContext;
}

export interface PineappleDiscardSnapshot extends HorseDecisionFence {
  /** Null means attribution was unavailable; gameplay still uses its original fence. */
  journalContext?: PineappleDiscardJournalContext | null;
  cards: Card[];
  communityCards: Card[];
  gameVariant: string;
}

export interface DecidePineappleDiscardRequest extends PineappleDiscardSnapshot {
  type: 'DECIDE_DISCARD';
  requestId: number;
}

export type HorseDecisionJobRequest =
  | ObserveHorseRequestRetirement
  | ObserveHorseDiscardExecutionRequest
  | ObserveHorseExecutionRequest
  | FastHorseDecisionRequest
  | DeepHorseDecisionRequest
  | ObserveCompletedHandRequest
  | CommitDecisionEffectsRequest
  | RetireDecisionEffectsRequest
  | HorseDecisionStatusRequest
  | DecidePineappleDiscardRequest;

export interface PrewarmStreetWorkerRequest {
  type: 'PREWARM_STREET';
  fence: string;
  street: 'flop' | 'turn' | 'river';
  board: ReadonlyArray<{ rank: string; suit: string }>;
  variant?: string;
  mode?: 'cash' | 'tournament';
  effectiveStackBB?: number;
}

export type HorseDecisionWorkerRequest =
  | HorseDecisionJobRequest
  | PrewarmStreetWorkerRequest
  | { type: 'CANCEL'; requestId: number; reason?: 'cancelled' | 'expired' }
  | { type: 'SHUTDOWN' };

export interface HorseDecisionWorkerReady {
  phase8GuardAuthority?: import('../HorseQualifiedAuthority.js').HorseAuthorityReceipt;
  upgradeManifest?: import('../HorseUpgradeActivationManifest.js').HorseUpgradeActivationManifest;
  watchcounterDeltas?: import('../BrainTelemetry.js').HorseWatchcounterEntry[];
  type: 'READY';
  solverStores: {
    charts: number;
    postflop: number;
    postflopV31: number;
    /** Exact promoted corpus currently owned by this worker; null iff empty. */
    postflopV31Dataset: { id: string; checksum: string } | null;
  };
  /**
   * Content identity (entry count, digest, source revision) of the chart and
   * open-node stores this worker decides with. Journaled beside every decision
   * so a replay can load the exact store, not merely one of the same size
   * (Phase 6C G4). Optional on the wire: a worker built before it omits it.
   */
  solverStoreIdentity?: HorseSolverStoreIdentity;
  /** Worker-owned snapshot; the main-thread module store is intentionally empty. */
  solverPolicyArtifact: ReturnType<typeof solverPolicyArtifactStatus>;
  /** Governor for the worker event loop where live Monte Carlo actually runs. */
  governor: GovernorSnapshot;
}

const SOLVER_STORE_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SOLVER_STORE_CHECKSUM = /^[0-9a-f]{64}$/;

/**
 * Runtime guard for the structured-clone boundary.
 *
 * TypeScript types disappear before a worker message arrives. In particular,
 * a positive V31 cell count without the exact promoted dataset identity must
 * never leave the engine in READY or let nightly evidence compare two
 * anonymous stores that merely have the same size.
 */
export function horseDecisionSolverStoresAreValid(
  value: unknown
): value is HorseDecisionWorkerReady['solverStores'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const stores = value as Record<string, unknown>;
  if (
    Object.keys(stores).length !== 4 ||
    !['charts', 'postflop', 'postflopV31', 'postflopV31Dataset'].every((key) =>
      Object.prototype.hasOwnProperty.call(stores, key)
    ) ||
    !['charts', 'postflop', 'postflopV31'].every(
      (key) => Number.isSafeInteger(stores[key]) && (stores[key] as number) >= 0
    )
  ) {
    return false;
  }

  const count = stores.postflopV31 as number;
  const dataset = stores.postflopV31Dataset;
  if (count === 0) return dataset === null;
  if (!dataset || typeof dataset !== 'object' || Array.isArray(dataset)) return false;
  const identity = dataset as Record<string, unknown>;
  return (
    Object.keys(identity).length === 2 &&
    typeof identity.id === 'string' &&
    SOLVER_STORE_UUID.test(identity.id) &&
    typeof identity.checksum === 'string' &&
    SOLVER_STORE_CHECKSUM.test(identity.checksum) &&
    identity.checksum !== '0'.repeat(64)
  );
}

export type HorseDecisionWorkerReadiness = Omit<HorseDecisionWorkerReady, 'type'>;

export interface FastHorseDecisionResult extends HorseDecisionFence {
  type: 'FAST_RESULT';
  /** A payload acknowledgement only; the journal read receipt says whether it loaded. */
  observerHistoryAckDigest?: string | null;
  requestId: number;
  planBinding: HorsePlanBatchBinding;
  planIssueDisposition: HorsePlanIssueDisposition;
  decision: HorseDecision;
  rngBefore: number;
  rngAfter: number;
  computeMs: number;
  governorScale: number;
  /** Applied only after this exact intended action is accepted at the table. */
  effects: HorseMindDecisionEffect[];
  /** The worker's Phase 8 authority after this decision. Optional only for
   * injected test workers; absent is never usable authority. */
  phase8Authority?: import('../HorseQualifiedAuthority.js').HorseAuthorityReceipt;
  phase8GuardAuthority?: import('../HorseQualifiedAuthority.js').HorseAuthorityReceipt;
  /** P10.3: the worker's Phase 10 (PLO4) authority after this decision; the
   * same receipt shape and laws as Phase 8. Absent is never usable authority. */
  phase10Authority?: import('../HorseQualifiedAuthority.js').HorseAuthorityReceipt;
  featureAuthority?: import('../HorseQualifiedAuthority.js').HorseAuthorityReceipt;
  /** P11.3: the worker's authority receipt for each Phase 11 pack after this
   * decision (one holder per pack, the Phase 8 shape and laws). Absent is
   * never usable authority. */
  phase11Authority?: HorsePhase11AuthorityReceipts;
  /** P12.3: the worker's authority receipt for each Phase 12 pack after this
   * decision (one holder per pack, the Phase 8 shape and laws). Absent is
   * never usable authority. */
  phase12Authority?: HorsePhase12AuthorityReceipts;
  /** P13.3: the worker's authority receipt for each joint variant after this
   * decision (one holder per variant, the Phase 8 shape and laws). Absent is
   * never usable authority. */
  phase13Authority?: HorsePhase13AuthorityReceipts;
  phase14OriginalBinding?: Readonly<{ inputDigest: string; readFrameDigest: string }>;
  phase14Authority?: Readonly<
    Record<string, import('../HorseQualifiedAuthority.js').HorseAuthorityReceipt>
  >;
  /**
   * PER-HAND OPTION RECEIPTS (2026-11-25, HorseHandOptionReceipts): each listed option that changed THIS
   * decision, as its name and the kind of action before and after. Action kinds only: never a card, a strength,
   * an equity or an amount. Absent when none changed it, so every other reply is byte for byte what it was.
   * Measurement only; the table counts them into the hand it saves.
   */
  optionReceipts?: readonly import('../HorseHandOptionReceipts.js').HandOptionReceipt[]; /**
   * THE TRIAL (2026-12-03, HorseOptionTrial.ts): this decision's trial receipt (trial, arm, the option's verdict
   * before and after, applied), action kinds only. Absent with no trial. The table keeps it with the action's ordinal
   * and writes it to ca_horse_trial_receipts after the hand is saved (one row a hand, Horse-only hands included).
   */
  trialReceipt?: import('../HorseOptionTrial.js').OptionTrialReceipt;
  /**
   * EVERY HORSE DECISION KEEPS ITS RECORD (2026-12-13, HorseDecisionRecord.ts): the deciding route, its trail and the
   * EV of the chosen action and the best priced alternative where the engine priced them. Labels, action words and
   * EVs only: never a card or a person. Built after the decision is final; the table keeps it with the accepted
   * action's ordinal and writes it after the hand is saved. Nothing reads it to decide.
   */
  decisionRecord?: import('../HorseDecisionRecord.js').HorseDecisionRecordCore;
}

/** P13.3: one worker authority receipt per Phase 13 joint variant. */
export type HorsePhase13AuthorityReceipts = Readonly<
  Record<
    import('../multiway/JointInputBinding.js').JointVariant,
    import('../HorseQualifiedAuthority.js').HorseAuthorityReceipt
  >
>;

/** P12.3: one worker authority receipt per Phase 12 pack. */
export type HorsePhase12AuthorityReceipts = Readonly<
  Record<
    import('../remainingVariants/RemainingVariantPolicyPack.js').RemainingPolicyVariant,
    import('../HorseQualifiedAuthority.js').HorseAuthorityReceipt
  >
>;

/** P11.3: one worker authority receipt per Phase 11 pack. */
export type HorsePhase11AuthorityReceipts = Readonly<
  Record<
    import('../omaha/OmahaVariantPolicyPack.js').OmahaPolicyVariant,
    import('../HorseQualifiedAuthority.js').HorseAuthorityReceipt
  >
>;

export interface DeepHorseDecisionResult extends HorseDecisionFence {
  type: 'DEEP_RESULT';
  requestId: number;
  planContext: HorsePlanContext;
  decision: HorseDecision;
  computeMs: number;
  governorScale: number;
  phase8Authority?: import('../HorseQualifiedAuthority.js').HorseAuthorityReceipt;
  phase8GuardAuthority?: import('../HorseQualifiedAuthority.js').HorseAuthorityReceipt;
  phase10Authority?: import('../HorseQualifiedAuthority.js').HorseAuthorityReceipt;
  featureAuthority?: import('../HorseQualifiedAuthority.js').HorseAuthorityReceipt;
  phase11Authority?: HorsePhase11AuthorityReceipts;
  phase12Authority?: HorsePhase12AuthorityReceipts;
  phase13Authority?: HorsePhase13AuthorityReceipts;
  phase14Authority?: Readonly<
    Record<string, import('../HorseQualifiedAuthority.js').HorseAuthorityReceipt>
  >;
  /** As FastHorseDecisionResult.optionReceipts, for the second look's own decision. Absent when none. */
  optionReceipts?: readonly import('../HorseHandOptionReceipts.js').HandOptionReceipt[];
  /** As FastHorseDecisionResult.trialReceipt, for the second look's own two verdicts. Absent without a trial. */
  trialReceipt?: import('../HorseOptionTrial.js').OptionTrialReceipt;
  /** As FastHorseDecisionResult.decisionRecord, for the second look's own decision. */
  decisionRecord?: import('../HorseDecisionRecord.js').HorseDecisionRecordCore;
}

export interface HorseDecisionWorkerAck extends HorseDecisionFence {
  type: 'ACK';
  requestId: number;
  /** FIFO acceptance only. Journal durability has its own private writer ACK. */
  operation:
    | 'OBSERVE_REQUEST_RETIREMENT'
    | 'OBSERVE_COMPLETED_HAND'
    | 'COMMIT_DECISION_EFFECTS'
    | 'RETIRE_DECISION_EFFECTS'
    | 'OBSERVE_EXECUTION'
    | 'OBSERVE_DISCARD_EXECUTION';
  /** Only effect operations carry this; it never means durable application. */
  planDisposition?: HorsePlanCommitDisposition | HorsePlanRetirementDisposition;
}

export interface HorseDecisionWorkerStatusResult extends HorseDecisionFence {
  type: 'STATUS_RESULT';
  /** Optional diagnostic, independent of readiness and policy authority. */
  isolateMemory?: IsolateMemorySample | null;
  requestId: number;
  solverStores: HorseDecisionWorkerReady['solverStores'];
  solverPolicyArtifact: HorseDecisionWorkerReady['solverPolicyArtifact'];
  governor: GovernorSnapshot;
  /** The decision journal's own report. Its publisher lives in this worker, so
   * this reply is how /health on the main thread learns what it is doing.
   * Diagnostics only: a missing or malformed report never fails the worker. */
  horseJournal?: HorseJournalHealth | null;
}

export interface PineappleDiscardResult extends HorseDecisionFence {
  type: 'DISCARD_RESULT';
  requestId: number;
  cardIndex: number;
  computeMs: number;
  governorScale: number;
}

export interface HorseDecisionWorkerCancelled extends HorseDecisionFence {
  type: 'CANCELLED';
  requestId: number;
}

export interface HorseDecisionWorkerError {
  type: 'ERROR';
  requestId: number | null;
  generation?: number;
  fence?: string;
  message: string;
  /**
   * The worker rejected this one request at its structured-clone validation
   * boundary and remains safe to use. Missing means terminal runtime failure.
   */
  recoverable?: true;
  planRefusal?: HorsePlanRefusal;
}

export interface WatchcounterDeltaWorkerMessage {
  type: 'WATCHCOUNTER_DELTA';
  watchcounterDeltas: import('../BrainTelemetry.js').HorseWatchcounterEntry[];
}

export type HorseDecisionWorkerResponse =
  | HorseDecisionWorkerReady
  | FastHorseDecisionResult
  | DeepHorseDecisionResult
  | HorseDecisionWorkerAck
  | HorseDecisionWorkerStatusResult
  | PineappleDiscardResult
  | HorseDecisionWorkerCancelled
  | HorseDecisionWorkerError
  | WatchcounterDeltaWorkerMessage
  | { type: 'STOPPED' };

/** Administrative control is separate from fenced action/FIFO request types. */
export type { V31ControlRequest, V31ControlAck } from './v31ReloadControl.js';
