/**
 * THE RANDOMISED SPLIT TRIAL OF ONE HORSE OPTION (2026-12-03, PLO-OWNER lead-14 worker TRIAL; design
 * l14-ab/DESIGN.md sha256 a6040f3e..., lead ruling 2026-12-03 2:50 PM CST). SHIPS DARK: with no trial row nothing
 * here changes a decision.
 *
 * WHY. Four fixes in a row failed the fold-rate-versus-break-even bar while the realised chips of the calls they add
 * came out positive, and neither offline instrument can settle it (JOB C, 2026-12-03 20:35Z: the hand audit is NOT
 * validated, its "called too light" class has the wrong sign under all four prices; matched realised chips are
 * confounded by selection and by one dominant opponent). A split assigned before the hand removes the selection.
 *
 * WHAT.
 *  - A trial is ONE row of public.ca_horse_option_trial, read through its OWN call,
 *    fn_ca_horse_option_trial_effective(), and delivered to the workers in its OWN message (OPTION_TRIAL_STATE,
 *    optionTrialDelivery.ts). It is never a state in the switch configuration: optionSwitchStatesFrom voids the whole
 *    plain set on a state the build does not support, so a `trial` state would switch every ON option to its
 *    release default on any older build (a rollback included).
 *  - ARM. arm = ON iff uint32be(sha256("horse-trial-v1:" + trial_id + ":" + hand_key)[0..4]) mod 10000 < share_bp.
 *    hand_key is "<table uuid>:<hand number>" read from the decision fence: the hand's allocated number, fixed before
 *    the first decision of the hand and the same for every Horse in it (the hand's database UUID is only made at
 *    settlement, so it cannot be the key). No draw at decision time; nothing reads the seat, the Horse, or whether a
 *    person is in the hand.
 *  - SCOPE. The trial's option, game (plo4 / plo5 / plo45 = both / nlh_cash), the streets the row names (never Hold'em
 *    preflop) and the option's own shadow-stage streets, tables only (a Lightning decision is never in a trial: its
 *    hand save writes no trial receipts in this version), never an All-In Or Fold table, never a Diamond game, never PLO6 or a tournament.
 *  - DIRECTION (2026-12-25). `turn_on`: the option's switch row is `off`, a treated hand runs it on. `turn_off`: the row
 *    is `on`, a treated hand runs it off. Exactly that one option changes: no companion, no other option. The arm on a
 *    receipt is the OPTION'S STATE in that hand (`on` / `off`), so ON minus OFF is always the option's own effect.
 *  - WHAT IT IS FOR (lead ruling 2026-12-25): catching HARM. A trial never claims a gain and never passes an option.
 *  - THE VERDICT IN BOTH ARMS. A decision's sampler is already seeded from the request (rngBefore), so a re-decision
 *    with the option flipped, from the same seed, frozen state, effects discarded and RNG restored (the option shadow's
 *    own method), is the option's verdict, identical in both arms. An untreated hand: the acted decision is exactly today's;
 *    the treated verdict is computed after it. A treated hand: both are computed first, the change is screened, and only
 *    then is the option flipped. The receipt names arm, treated, before (today's verdict), after (the treated one) and
 *    applied (action kinds only).
 *  - CAPS, AGAIN IN THE ENGINE. share_bp 1..2000 (20% treated) and a horizon of at most 21 days; 1..5000 and 42 days
 *    only when the row says the lead's admission approved it (`extended`); ONE trial: a configuration
 *    with more than one trial, a share or horizon over the cap, a trial outside [starts_at, expires_at), or anything
 *    not exactly the documented shape reads as NO trial.
 *  - IMMEDIATE SELF-STOP PER WORKER. A changed decision of a kind the row does not declare, a stack-off change the row
 *    does not declare, or OPTION_TRIAL_SLOW_MAX verdicts slower than OPTION_TRIAL_HARD_MS among the last
 *    OPTION_TRIAL_SLOW_WINDOW disable the trial in that worker at once (every hand then acts as today) and counts option_trial_<option>_tripped_<why>_seen; the database stops the trial for every
 *    worker once three workers report a trip (fn_ca_horse_option_trial_effective).
 *
 * WHAT IT NEVER DOES. It never runs for an option the main thread's response validation or a main-thread reader gates
 * on (OPTION_TRIAL_REFUSED: those readers do not see the trial, so an ON-arm decision would be refused or misread), it
 * never relaxes another option's switch, and a result never turns the option on: ON still goes through the switch
 * set function and its Evidence MET authority check.
 */
import { createHash } from 'node:crypto';
import {
  OPTION_SHADOW_STAGE,
  optionShadowStageGameCode,
  optionShadowStageGameOf,
  type OptionShadowStageTable,
} from './HorseOptionShadowStage.js';
import {
  OPTION_SWITCH_PLAIN_NAMES,
  optionSwitchOffOnly,
  optionSwitchStatesOf,
  type OptionSwitchStates,
} from './HorseOptionSwitch.js';

/** 20% treated: the cap, also a CHECK in the database. */
export const OPTION_TRIAL_SHARE_BP_MAX = 2000;
/** The longest horizon a trial may have (also a CHECK in the database). */
export const OPTION_TRIAL_MAX_MS = 21 * 24 * 60 * 60 * 1000;
/** 50% treated and 42 days: only on a row the lead's admission marked `extended` (also a CHECK in the database). */
export const OPTION_TRIAL_EXTENDED_SHARE_BP_MAX = 5000;
export const OPTION_TRIAL_EXTENDED_MAX_MS = 42 * 24 * 60 * 60 * 1000;
/** What a treated hand does with the option. */
export const OPTION_TRIAL_DIRECTIONS = Object.freeze(['turn_on', 'turn_off'] as const);
export type OptionTrialDirection = (typeof OPTION_TRIAL_DIRECTIONS)[number];
/** The streets a trial may name. */
export const OPTION_TRIAL_STREETS = Object.freeze(['preflop', 'flop', 'turn', 'river'] as const);
export type OptionTrialStreet = (typeof OPTION_TRIAL_STREETS)[number];
/** The games a trial may run in: cash tables only. `plo45` is PLO4 and PLO5 in one trial (never PLO6). */
export const OPTION_TRIAL_GAMES = Object.freeze(['plo4', 'plo5', 'plo45', 'nlh_cash'] as const);
/** The game a receipt names: the one the hand was. */
export const OPTION_TRIAL_HAND_GAMES = Object.freeze(['plo4', 'plo5', 'nlh_cash'] as const);
export type OptionTrialHandGame = (typeof OPTION_TRIAL_HAND_GAMES)[number];
export type OptionTrialGame = (typeof OPTION_TRIAL_GAMES)[number];
/** One verdict (one re-decision) over this is slow. */
export const OPTION_TRIAL_HARD_MS = 150;
/**
 * This many slow verdicts among the last OPTION_TRIAL_SLOW_WINDOW disable the trial in this worker. One pause of the
 * process is not the option's cost: a trial of weeks computes hundreds of thousands of verdicts, so a rule that tripped
 * on the first slow one would end every trial for a reason that has nothing to do with it.
 */
export const OPTION_TRIAL_SLOW_MAX = 10;
export const OPTION_TRIAL_SLOW_WINDOW = 200;
/** The hash prefix of an arm. A new version of the rule needs a new prefix and a new trial. */
export const OPTION_TRIAL_HASH_PREFIX = 'horse-trial-v1:';
/** The action kinds a receipt and a declared change use. */
export const OPTION_TRIAL_KINDS = Object.freeze([
  'fold',
  'check',
  'call',
  'bet',
  'raise',
  'allin',
] as const);
export type OptionTrialKind = (typeof OPTION_TRIAL_KINDS)[number] | 'other';
/** The declared change that admits a stack-off change (an all-in, or a wager of a third of the stack or more). */
export const OPTION_TRIAL_STACKOFF_DECLARATION = 'stackoff';
/** Position side for side-scoped trial declarations (`ip:<from>><to>` / `oop:<from>><to>`). */
export type OptionTrialSide = 'ip' | 'oop';

/**
 * Options that can never be in a trial: the main thread's response validation reads their value from the switch
 * configuration it delivered (responseValidation.ts), or a main-thread reader decides on them (the opponent HUD
 * store, run-it-twice, the math core's worker-failure doors), or the worker's observer read view takes them from the
 * switch alone (readViewOpts: styleLongShownMemory, holdemProfileCompletenessCap, styleEvidenceIsTheSameOnEveryWorker,
 * observerEntryReadsTheFloorRecordWindowed, preflopRaiseReadsTheFloorRecordWindowed,
 * horseHoldsOneMemoryOfAnOpponent), or the main thread marks the request on it (aTournamentBreakKeepsTheHorsesMemory,
 * the tournament snapshot builder). Neither sees a trial, so an ON-arm decision would be
 * refused or misread. Kept equal to the names those readers use by optionTrialRefusedNamesAreComplete.law.test.ts,
 * and to the database's own list (the migration).
 */
export const OPTION_TRIAL_REFUSED: readonly string[] = Object.freeze([
  'aTournamentBreakKeepsTheHorsesMemory',
  'holdemOopReraiseRangeHoldsVsReraise',
  'holdemProfileCompletenessCap',
  'horseHoldsOneMemoryOfAnOpponent',
  'horseRunItTwiceIsPriced',
  'omahaBigBetCallsArePriced',
  'omahaBluffIsPricedAgainstTheTarget',
  'omahaMathCore',
  'omahaMathCorePlo4Flop',
  'omahaMathCorePlo4River',
  'omahaMathCorePlo4Turn',
  'omahaMathCorePlo5Flop',
  'omahaMathCorePlo5River',
  'omahaMathCorePlo5Turn',
  'omahaMathCorePreflop',
  'omahaMultiwayIsPricedInTournaments',
  'observerEntryReadsTheFloorRecordWindowed',
  'omahaOopReraiseRangeHoldsVsReraise',
  'omahaOpponentLifetimeHud',
  'omahaPricedInLightning',
  'omahaPricedRaiseNeverMakesNonNutRaise',
  'omahaSlowplayMixInLightning',
  'omahaStrategyInPlo6',
  'omahaTurnRiverRaiseIsPriced',
  'ownPublicHistoryIsAsOfItsRead',
  'plo6FacingBetIsLinePriced',
  'plo6FacingBetIsPriced',
  'plo6FacingBetIsPricedV2',
  'plo6RiverFacingBetIsCompositionPriced',
  'plo6RiverFacingBetIsPricedOnShownHands',
  'preflopRaiseReadsTheFloorRecordWindowed',
  'styleEvidenceIsTheSameOnEveryWorker',
  'styleLongShownMemory',
]);

/** One running trial as the engine applies it. */
export interface OptionTrial {
  readonly trialId: string;
  readonly option: string;
  readonly game: OptionTrialGame;
  readonly direction: OptionTrialDirection;
  readonly streets: readonly OptionTrialStreet[];
  readonly shareBp: number;
  /** The lead's admission approved more than 20% or 21 days. */
  readonly extended: boolean;
  readonly startsAtMs: number;
  readonly expiresAtMs: number;
  /** `<from>><to>` kinds the row declares (and `stackoff` when declared). Anything else trips. */
  readonly declaredChanges: readonly string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KIND_SET: ReadonlySet<string> = new Set(OPTION_TRIAL_KINDS);
const DECLARED =
  /^(?:(?:ip|oop):)?(fold|check|call|bet|raise|allin)>(fold|check|call|bet|raise|allin)$/;
const ENTRY_KEYS =
  'declared_changes,direction,expires_at,extended,game,option,share_bp,starts_at,streets,trial_id';

/** True when `option` may be in a trial at all: a registered plain option that takes both `on` and `off`, not off-only, not refused. */
export function optionTrialOptionAdmissible(option: unknown): option is string {
  if (typeof option !== 'string' || !OPTION_SWITCH_PLAIN_NAMES.includes(option)) return false;
  if (OPTION_TRIAL_REFUSED.includes(option)) return false;
  if (optionSwitchOffOnly(option) !== null) return false;
  const states = optionSwitchStatesOf(option);
  return !!states && states.includes('on') && states.includes('off') && !states.includes('canary');
}

const isoMs = (v: unknown): number => {
  if (typeof v !== 'string' || v.length > 40) return Number.NaN;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : Number.NaN;
};

/**
 * The configuration fn_ca_horse_option_trial_effective answers, { version: 1, trials: [] } with no trial and
 * { version: 2, trials: [one] } with one (an engine that only knows version 1 reads a running trial as none), as the
 * trial in force at `nowMs`, or null. Null for: no trial, more than one trial, any key or value off the documented shape, an
 * option that may not be in a trial, Hold'em preflop, a share or a horizon over the cap the row has, or a time outside [starts_at, expires_at). `invalid` is true when the answer was present but
 * not a usable configuration (the caller counts it). Never throws.
 */
export function parseOptionTrialConfig(
  raw: unknown,
  nowMs: number
): { trial: OptionTrial | null; invalid: boolean } {
  const none = (invalid: boolean) => ({ trial: null, invalid });
  try {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return none(true);
    const r = raw as Record<string, unknown>;
    if (Object.keys(r).sort().join(',') !== 'trials,version' || !Array.isArray(r.trials))
      return none(true);
    if (r.version !== 1 && r.version !== 2) return none(true);
    if (r.trials.length === 0) return none(false);
    if (r.version !== 2) return none(true);
    // ONE TRIAL AT A TIME (lead ruling): two rows read as none, never as the first
    if (r.trials.length !== 1) return none(true);
    const e = r.trials[0] as Record<string, unknown> | null;
    if (!e || typeof e !== 'object' || Array.isArray(e)) return none(true);
    if (Object.keys(e).sort().join(',') !== ENTRY_KEYS) return none(true);
    if (typeof e.trial_id !== 'string' || !UUID.test(e.trial_id)) return none(true);
    if (!optionTrialOptionAdmissible(e.option)) return none(true);
    if (!(OPTION_TRIAL_GAMES as readonly unknown[]).includes(e.game)) return none(true);
    if (!(OPTION_TRIAL_DIRECTIONS as readonly unknown[]).includes(e.direction)) return none(true);
    const streets = e.streets;
    if (
      !Array.isArray(streets) ||
      streets.length === 0 ||
      new Set(streets).size !== streets.length ||
      !streets.every((x) => (OPTION_TRIAL_STREETS as readonly unknown[]).includes(x))
    )
      return none(true);
    // the owner's hold: no Hold'em cash preflop decision is ever in a trial
    if (e.game === 'nlh_cash' && streets.includes('preflop')) return none(true);
    if (typeof e.extended !== 'boolean') return none(true);
    const shareMax = e.extended ? OPTION_TRIAL_EXTENDED_SHARE_BP_MAX : OPTION_TRIAL_SHARE_BP_MAX;
    const horizonMax = e.extended ? OPTION_TRIAL_EXTENDED_MAX_MS : OPTION_TRIAL_MAX_MS;
    const share = e.share_bp;
    if (typeof share !== 'number' || !Number.isInteger(share) || share < 1 || share > shareMax)
      return none(true);
    const startsAtMs = isoMs(e.starts_at);
    const expiresAtMs = isoMs(e.expires_at);
    if (!(expiresAtMs > startsAtMs) || expiresAtMs - startsAtMs > horizonMax) return none(true);
    const declared = e.declared_changes;
    if (
      !Array.isArray(declared) ||
      declared.length > 30 ||
      !declared.every(
        (d) =>
          typeof d === 'string' && (DECLARED.test(d) || d === OPTION_TRIAL_STACKOFF_DECLARATION)
      )
    )
      return none(true);
    // outside its window a trial applies nothing (expiry also ends it in the database)
    if (!(nowMs >= startsAtMs && nowMs < expiresAtMs)) return none(false);
    return {
      trial: Object.freeze({
        trialId: e.trial_id,
        option: e.option,
        game: e.game as OptionTrialGame,
        direction: e.direction as OptionTrialDirection,
        streets: Object.freeze([...(streets as OptionTrialStreet[])]),
        shareBp: share,
        extended: e.extended,
        startsAtMs,
        expiresAtMs,
        declaredChanges: Object.freeze([...(declared as string[])]),
      }),
      invalid: false,
    };
  } catch {
    return none(true);
  }
}

/**
 * "<table uuid>:<hand number>" from the decision fence (every producer writes `<table>:<hand>:<seat>:...`: the table
 * engine `<table>:<hand>:<seat>:<lease>:<turn>`, Lightning `<host table>:<hand>:<seat>:<generation>[:early]`). Fixed
 * before the hand and the same for every seat; the seat part is only checked against the deciding seat. Null when
 * unreadable or for a Lightning early look.
 */
export function optionTrialHandKeyOf(request: {
  fence: string;
  player: { seat: number };
}): string | null {
  try {
    const parts = typeof request.fence === 'string' ? request.fence.split(':') : [];
    const [table, hand, seat] = parts;
    if (parts.length < 4 || parts.includes('early')) return null;
    if (!UUID.test(String(table ?? '').toLowerCase())) return null;
    if (!/^[1-9][0-9]{0,15}$/.test(hand ?? '') || !Number.isSafeInteger(Number(hand))) return null;
    if (!/^[0-9]{1,2}$/.test(seat ?? '') || Number(seat) !== request.player?.seat) return null;
    return `${table!.toLowerCase()}:${Number(hand)}`;
  } catch {
    return null;
  }
}

/** Whether one hand is treated. Pure and deterministic; never over the largest cap (the parser holds the row's own). */
export function optionTrialTreatedOf(trialId: string, handKey: string, shareBp: number): boolean {
  if (
    typeof trialId !== 'string' ||
    typeof handKey !== 'string' ||
    !Number.isInteger(shareBp) ||
    shareBp < 1 ||
    shareBp > OPTION_TRIAL_EXTENDED_SHARE_BP_MAX
  )
    return false;
  const digest = createHash('sha256')
    .update(`${OPTION_TRIAL_HASH_PREFIX}${trialId}:${handKey}`, 'utf8')
    .digest();
  return digest.readUInt32BE(0) % 10000 < shareBp;
}

/** A decision inside a running trial. */
export interface OptionTrialDecision {
  readonly trial: OptionTrial;
  /** This hand runs with the option flipped (when the change passes the screen). */
  readonly treated: boolean;
  /** The option's state this hand is assigned: the switch's own when untreated, the other one when treated. */
  readonly arm: 'on' | 'off';
  readonly game: OptionTrialHandGame;
  readonly handKey: string;
}

/**
 * The trial this decision is in, or null (then nothing of the trial runs). In: the trial is in force, the option's
 * switch row is exactly the state the trial flips (`off` for turn_on, `on` for turn_off), for turn_on every companion
 * the option needs is already on (a trial changes one option, never two), the decision's game is the trial's, it is a
 * table decision (never Lightning, never an early look, never All-In Or Fold, never the Diamond Arena), on a street the row names and on one of
 * the option's stage streets, with a readable hand key. Never throws.
 */
export function optionTrialDecisionOf(
  trial: OptionTrial | null,
  switchStates: OptionSwitchStates | null | undefined,
  request: Parameters<typeof optionTrialHandKeyOf>[0] & { player: unknown; gameState: unknown },
  stage: OptionShadowStageTable = OPTION_SHADOW_STAGE
): OptionTrialDecision | null {
  try {
    if (!trial) return null;
    const live = trial.direction === 'turn_off' ? 'on' : 'off';
    if (switchStates?.[trial.option] !== live) return null;
    const gs = request.gameState as {
      stage?: unknown;
      allInOrFold?: unknown;
      asset?: unknown;
      publicMemoryDomain?: { speed?: unknown } | null;
    } | null;
    if (gs?.publicMemoryDomain?.speed !== 'table' || gs.allInOrFold === true) return null;
    // chips only: a Diamond game is another money, and its stakes would be counted as chips
    if (gs.asset === 'diamonds') return null;
    const read = optionShadowStageGameOf(request.player, request.gameState);
    const game = read === null ? null : optionShadowStageGameCode(read);
    if (!(OPTION_TRIAL_HAND_GAMES as readonly unknown[]).includes(game)) return null;
    if (trial.game === 'plo45' ? game !== 'plo4' && game !== 'plo5' : game !== trial.game)
      return null;
    const entry = Object.hasOwn(stage, trial.option) ? stage[trial.option] : undefined;
    const street = String(gs?.stage ?? '').toLowerCase();
    if (!(trial.streets as readonly string[]).includes(street)) return null;
    if (entry?.streets && !entry.streets.includes(street)) return null;
    if (
      trial.direction === 'turn_on' &&
      (entry?.companions ?? []).some(
        (c) => switchStates[c] !== 'on' && switchStates[c] !== 'on_shadow'
      )
    )
      return null;
    const handKey = optionTrialHandKeyOf(request);
    if (handKey === null) return null;
    const treated = optionTrialTreatedOf(trial.trialId, handKey, trial.shareBp);
    return Object.freeze({
      trial,
      treated,
      arm: treated === (live === 'off') ? ('on' as const) : ('off' as const),
      game: game as OptionTrialHandGame,
      handKey,
    });
  } catch {
    return null;
  }
}

/** The switch states a treated decision runs with: the trial's one option flipped, every other option untouched. */
export function optionTrialTreatedStates(
  states: OptionSwitchStates,
  trial: Pick<OptionTrial, 'option' | 'direction'>
): OptionSwitchStates {
  return Object.freeze({
    ...states,
    [trial.option]: trial.direction === 'turn_off' ? ('off' as const) : ('on' as const),
  });
}

/** An action kind of the receipt vocabulary. */
export function optionTrialKindOf(action: unknown): OptionTrialKind {
  const a = String(action ?? '').toLowerCase();
  if (a === 'all_in' || a === 'all-in') return 'allin';
  return KIND_SET.has(a) ? (a as OptionTrialKind) : 'other';
}

/** The per-decision receipt (action kinds only: no card, equity, seat or person). */
export interface OptionTrialReceipt {
  readonly trialId: string;
  readonly option: string;
  /** The option's state this hand is assigned. */
  readonly arm: 'on' | 'off';
  /** The hand is one the trial flips. */
  readonly treated: boolean;
  readonly game: OptionTrialHandGame;
  /** The verdict without the trial. */
  readonly before: OptionTrialKind;
  /** The verdict with the option flipped. */
  readonly after: OptionTrialKind;
  /** Same kind, different amount. */
  readonly sizeChanged: boolean;
  /** The flipped verdict was what the Horse acted on (a treated hand, screen passed). */
  readonly applied: boolean;
  /** The verdict could not be computed (a throw, a scale change): before/after are the acted kind. */
  readonly unread: boolean;
}

type Acted = { readonly action?: unknown; readonly amount?: unknown } | null | undefined;

/** Postflop action order relative to the dealer button: SB acts first (lowest), BTN acts last (highest). */
function postflopOrder(seat: number, dealerSeat: number): number {
  const d = seat - dealerSeat;
  return d <= 0 ? d + 1024 : d;
}

/**
 * Pure IP/OOP side of the deciding Horse from public seat/dealer/action state only, or null when
 * unreadable (fail-closed for side-scoped declarations). Facing a wager on the current street:
 * compares hero's postflop order against the last aggressor on that street. Otherwise: compares
 * hero's postflop order against all other live (non-folded, non-sitting-out-or-all-in) seats.
 */
export function optionTrialSideOf(
  player: { seat?: unknown } | null | undefined,
  gameState:
    | {
        stage?: unknown;
        dealerSeat?: unknown;
        players?: readonly {
          seat?: unknown;
          is_folded?: unknown;
          is_sitting_out?: unknown;
          is_all_in?: unknown;
        }[];
        actionHistory?: readonly {
          stage?: unknown;
          seat?: unknown;
          action?: unknown;
          amount?: unknown;
        }[];
      }
    | null
    | undefined
): OptionTrialSide | null {
  try {
    const heroSeat = Number(player?.seat);
    const dealerSeat = Number(gameState?.dealerSeat);
    if (!Number.isInteger(heroSeat) || !Number.isInteger(dealerSeat)) return null;
    const heroOrd = postflopOrder(heroSeat, dealerSeat);
    const stage = String(gameState?.stage ?? '').toLowerCase();
    let aggressorSeat: number | null = null;
    let streetMaxBet = 0;
    if (Array.isArray(gameState?.actionHistory)) {
      for (const a of gameState.actionHistory) {
        if (String(a?.stage ?? '').toLowerCase() !== stage) continue;
        const s = Number(a?.seat);
        if (!Number.isInteger(s)) continue;
        const kind = optionTrialKindOf(a?.action);
        const rawAmt = Number(a?.amount);
        const hasAmt = Number.isFinite(rawAmt) && rawAmt > 0;
        if (kind === 'bet' || kind === 'raise') {
          if (hasAmt && rawAmt > streetMaxBet) streetMaxBet = rawAmt;
          if (s !== heroSeat) aggressorSeat = s;
        } else if (kind === 'allin') {
          // A short all-in call (amount <= streetMaxBet) does not raise and must not steal aggressorSeat.
          if (!hasAmt) {
            if (streetMaxBet === 0 && s !== heroSeat) aggressorSeat = s;
          } else if (rawAmt > streetMaxBet + 1e-9) {
            streetMaxBet = rawAmt;
            if (s !== heroSeat) aggressorSeat = s;
          }
        } else if (kind === 'call') {
          if (hasAmt && rawAmt > streetMaxBet) streetMaxBet = rawAmt;
        } else {
          const rawAct = String(a?.action ?? '').toLowerCase();
          if (
            hasAmt &&
            (rawAct === 'sb' ||
              rawAct === 'bb' ||
              rawAct === 'post_sb' ||
              rawAct === 'post_bb' ||
              rawAct === 'straddle') &&
            rawAmt > streetMaxBet
          ) {
            streetMaxBet = rawAmt;
          }
        }
      }
    }
    if (aggressorSeat !== null) {
      return heroOrd > postflopOrder(aggressorSeat, dealerSeat) ? 'ip' : 'oop';
    }
    if (!Array.isArray(gameState?.players)) return null;
    let sawLiveOpp = false;
    let actsAfterAll = true;
    for (const p of gameState.players) {
      const s = Number(p?.seat);
      if (!Number.isInteger(s) || s === heroSeat) continue;
      if (p?.is_folded === true) continue;
      if (p?.is_sitting_out === true) continue;
      if (p?.is_all_in === true) continue;
      sawLiveOpp = true;
      if (!(heroOrd > postflopOrder(s, dealerSeat))) actsAfterAll = false;
    }
    if (!sawLiveOpp) return null;
    return actsAfterAll ? 'ip' : 'oop';
  } catch {
    return null;
  }
}

/**
 * The screen a treated change must pass before it is applied: null when it passes, else the trip reason
 * (`undeclared` or `stackoff`). An unchanged verdict always passes.
 *
 * Supports both bare declarations (`call>fold`, matching either side) and side-scoped declarations
 * (`ip:call>fold`, `oop:fold>call`, matching ONLY when `side` equals that side; unreadable `side`
 * fails closed as `undeclared` when only side-scoped declarations are present).
 *
 * Optional `toCall` resolves a `call` whose `amount` was omitted so it neither falsely trips `call>call`
 * nor bypasses the `stackoff` check (an unresolved `call` without `amount` or `toCall` fails closed on `stackoff`).
 */
export function optionTrialScreen(
  trial: OptionTrial,
  before: Acted,
  after: Acted,
  ownStack: number,
  side?: OptionTrialSide | null,
  toCall?: number
): 'undeclared' | 'stackoff' | null {
  const b = optionTrialKindOf(before?.action);
  const a = optionTrialKindOf(after?.action);
  const stack = Number(ownStack);
  const resolvedCall =
    typeof toCall === 'number' && Number.isFinite(toCall) && toCall > 0
      ? Number.isFinite(stack) && stack > 0
        ? Math.min(stack, toCall)
        : toCall
      : 0;
  const amountOf = (kind: OptionTrialKind, d: Acted): number => {
    const raw = Number(d?.amount);
    if (Number.isFinite(raw) && raw > 0) return raw;
    if (kind === 'call' && resolvedCall > 0) return resolvedCall;
    return 0;
  };
  const bAmt = amountOf(b, before);
  const aAmt = amountOf(a, after);
  if (b === a && bAmt === aAmt) return null;
  // On a single decision node, a `call` always matches the same wager; missing `amount` on one side is not `call>call`.
  if (
    b === 'call' &&
    a === 'call' &&
    (!(Number(before?.amount) > 0) || !(Number(after?.amount) > 0))
  )
    return null;
  const transition = `${b}>${a}`;
  const hasBare = trial.declaredChanges.includes(transition);
  const hasSideScoped =
    (side === 'ip' || side === 'oop') && trial.declaredChanges.includes(`${side}:${transition}`);
  if (!hasBare && !hasSideScoped) return 'undeclared';
  const stackOff =
    a === 'allin' ||
    !(Number.isFinite(stack) && stack > 0) ||
    (a === 'call' && !(aAmt > 0)) ||
    aAmt * 3 >= stack;
  if (
    stackOff &&
    (a === 'call' || a === 'bet' || a === 'raise' || a === 'allin') &&
    !trial.declaredChanges.includes(OPTION_TRIAL_STACKOFF_DECLARATION)
  )
    return 'stackoff';
  return null;
}

/** The receipt of one in-trial decision. */
export function optionTrialReceiptOf(
  d: OptionTrialDecision,
  before: Acted,
  after: Acted,
  applied: boolean
): OptionTrialReceipt {
  const unread = !before || !after;
  const b = optionTrialKindOf((before ?? after)?.action);
  const a = optionTrialKindOf((after ?? before)?.action);
  return Object.freeze({
    trialId: d.trial.trialId,
    option: d.trial.option,
    arm: d.arm,
    treated: d.treated,
    game: d.game,
    before: b,
    after: a,
    sizeChanged:
      !unread &&
      b === a &&
      (Number(before?.amount ?? 0) || 0) !== (Number(after?.amount ?? 0) || 0),
    applied: applied && !unread,
    unread,
  });
}

/** The verdict differs between the option's two states: the only decisions a trial can say anything about. */
export function optionTrialReceiptChanged(
  r: Pick<OptionTrialReceipt, 'before' | 'after' | 'sizeChanged' | 'unread'>
): boolean {
  return !r.unread && (r.before !== r.after || r.sizeChanged);
}

/** Feature counters of one receipt: option_trial_<option>_<on|off>_<changed|same|unread>_seen. */
export function optionTrialCounterKeys(r: OptionTrialReceipt): string[] {
  const what = r.unread ? 'unread' : optionTrialReceiptChanged(r) ? 'changed' : 'same';
  return [`option_trial_${r.option}_${r.arm}_${what}_seen`];
}

/**
 * The per-worker holder: the last delivered configuration, the same 60 s poll and 120 s strict staleness as the
 * switch holder; every failure (absent, unreadable, invalid, stale) reads as NO trial. A tripped trial id stays off in
 * this worker until the worker restarts.
 */
export type OptionTrialReading =
  | { kind: 'absent' }
  | { kind: 'present'; raw: unknown; receivedAtMs: number };
export type OptionTrialSource = (nowMs: number) => OptionTrialReading;
export const ABSENT_OPTION_TRIAL_SOURCE: OptionTrialSource = () => ({ kind: 'absent' });
export const OPTION_TRIAL_STALE_MS = 120_000;

export class OptionTrialHolder {
  private readonly tripped = new Set<string>();
  private slow: { trialId: string; recent: boolean[] } = { trialId: '', recent: [] };
  private last: OptionTrial | null = null;
  private capableNotedAtMs = Number.NEGATIVE_INFINITY;
  constructor(
    private readonly source: OptionTrialSource,
    private readonly note: (feature: string) => void,
    private readonly wallClock: () => number = () => Date.now()
  ) {}

  /** The trial in force now, or null. Never throws. */
  current(nowMs: number): OptionTrial | null {
    let trial: OptionTrial | null = null;
    // The database's entry check: this build reads harm trials (version 2). At most once a minute per worker. The
    // version 1 receipt (option_trial_capable_seen) is not sent any more: this build runs no version 1 trial.
    if (!(nowMs - this.capableNotedAtMs < 60_000) || nowMs < this.capableNotedAtMs) {
      this.capableNotedAtMs = nowMs;
      this.note('option_trial_harm_capable_seen');
    }
    try {
      const reading = this.source(nowMs);
      if (reading?.kind === 'present') {
        if (
          typeof reading.receivedAtMs !== 'number' ||
          !(nowMs - reading.receivedAtMs <= OPTION_TRIAL_STALE_MS)
        )
          this.note('option_trial_config_stale_seen');
        else {
          const parsed = parseOptionTrialConfig(reading.raw, this.wallClock());
          if (parsed.invalid) this.note('option_trial_config_invalid_seen');
          trial = parsed.trial;
        }
      }
    } catch {
      this.note('option_trial_config_unreadable_seen');
      trial = null;
    }
    if (trial && this.tripped.has(trial.trialId)) trial = null;
    if ((trial?.trialId ?? null) !== (this.last?.trialId ?? null))
      this.note(trial ? `option_trial_${trial.option}_running_seen` : 'option_trial_none_seen');
    this.last = trial;
    return trial;
  }

  /** Counts one verdict's time; trips on OPTION_TRIAL_SLOW_MAX slow ones among the last OPTION_TRIAL_SLOW_WINDOW. */
  noteVerdict(trial: OptionTrial, slow: boolean): void {
    if (this.slow.trialId !== trial.trialId) this.slow = { trialId: trial.trialId, recent: [] };
    const recent = this.slow.recent;
    recent.push(slow);
    if (recent.length > OPTION_TRIAL_SLOW_WINDOW) recent.shift();
    if (slow && recent.filter(Boolean).length >= OPTION_TRIAL_SLOW_MAX) this.trip(trial, 'slow');
  }

  /** Disables `trial` in this worker for its life. */
  trip(trial: OptionTrial, why: 'undeclared' | 'stackoff' | 'slow'): void {
    if (this.tripped.has(trial.trialId)) return;
    this.tripped.add(trial.trialId);
    this.note(`option_trial_${trial.option}_tripped_${why}_seen`);
    this.note(`option_trial_tripped_${trial.trialId.replace(/-/g, '')}_seen`);
  }
}
