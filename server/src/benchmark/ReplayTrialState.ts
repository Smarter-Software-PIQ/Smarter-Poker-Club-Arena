/**
 * THE TRIAL STATE OF EACH REPLAYED HAND (2026-12-26, PLO lead-27 worker trialsafe31).
 *
 * WHY. A randomised option trial (engine/HorseOptionTrial.ts) runs its one option flipped in the hands it treats. That
 * state belongs to the hand: it is never a switch row and the stored Horse decision record names no option state. The
 * replay decided every node with ONE switch set (--switch, the live rows), so a treated hand was replayed under a state
 * it never ran with: its recorded decision read as changed by nothing, and an arm's change was valued against a
 * decision production did not make. Found before the first trial was started.
 * Record: docs/horse-root-causes.d/a-replay-did-not-know-which-hands-a-trial-had-flipped.md
 *
 * WHAT. The replay is handed the exposed-hands list (scripts/ops/horse-trial-exposed-hands.mjs build: the hands of each
 * trial whose arm is the flipped one, recomputed by the engine's own rule, with the state its receipt gives) and a mode
 * named on the command line, never defaulted:
 *   honour   the list knows ONE decision of a hand, the receipt's own: that node is decided on EVERY arm with the
 *            trial's option in its flipped state when the receipt says the flip was acted on (the engine's own
 *            optionTrialTreatedStates; an arm that names that option itself keeps what it names); the trial-street
 *            nodes before it are decided as switched (the same decision under both states: the receipt is the hand's
 *            first changed one); EVERY other trial-street node of an exposed hand is refused by name
 *            (`trial_state_not_recorded`): a later decision the screen refused, or a hand with no receipt in a worker
 *            that had tripped, ran as switched and nothing per hand says so. The decision record's own field names it
 *            per decision; the replay mode that reads it is `honour-records`.
 *   exclude  every node of every exposed hand is refused (`trial_treated_hand`): the job's bars need hands a trial
 *            did not touch.
 * Either way the line says so (line.trial) and the meta line counts both. Measurement tooling only: no live path
 * imports this file.
 */
import { optionTrialTreatedStates, type OptionTrialDirection } from '../engine/HorseOptionTrial.js';
import { optionSwitchStatesFrom, type OptionSwitchStates } from '../engine/HorseOptionSwitch.js';

export const REPLAY_TRIAL_MODES = Object.freeze(['honour', 'exclude'] as const);
export type ReplayTrialMode = (typeof REPLAY_TRIAL_MODES)[number];

export const REPLAY_TRIAL_STATES = Object.freeze([
  'applied',
  'no_receipt',
  'not_applied',
  'boundary',
  'tripped',
  'scope_unknown',
  'unreached',
] as const);
export type ReplayTrialHandState = (typeof REPLAY_TRIAL_STATES)[number];
/** The one state in which the list itself names a flipped decision: the receipt's own (its ordinal `o`). */
export const REPLAY_TRIAL_HONOURED: readonly ReplayTrialHandState[] = Object.freeze(['applied']);

export interface ReplayTrial {
  trialId: string;
  option: string;
  direction: OptionTrialDirection;
  streets: readonly string[];
}

/** What the replay does with one node. */
export type ReplayTrialAt =
  | { do: 'refuse'; why: 'trial_treated_hand' | 'trial_state_not_recorded'; mark: ReplayTrialMark }
  | { do: 'flip'; trial: ReplayTrial; mark: ReplayTrialMark }
  /** an exposed hand, a street the trial does not act on: decided as every other node */
  | { do: 'keep'; mark: ReplayTrialMark };

/** What a replay line says of its hand's trial (ReplayLine.trial). */
export interface ReplayTrialMark {
  id: string;
  option: string;
  state: ReplayTrialHandState;
  /** the option's state this node was decided with on every arm; absent when the node was not flipped */
  ran?: 'on' | 'off';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PLAIN = /^[A-Za-z][A-Za-z0-9]{0,62}$/;

export class ReplayTrialHands {
  readonly counts = { flipped: 0, refused: 0, kept: 0, hands: new Set<string>() };

  private constructor(
    readonly mode: ReplayTrialMode,
    private readonly trials: ReadonlyMap<string, ReplayTrial>,
    private readonly hands: ReadonlyMap<string, { t: string; s: ReplayTrialHandState; o?: number }>
  ) {}

  /** The exposed-hands file, checked: anything that is not exactly its shape throws (never read as "no trial"). */
  static from(value: unknown, mode: unknown): ReplayTrialHands {
    if (!(REPLAY_TRIAL_MODES as readonly unknown[]).includes(mode))
      throw new Error(
        `trial hands: the mode must be named (${REPLAY_TRIAL_MODES.join(' | ')}), got ${JSON.stringify(mode)}`
      );
    const v = value as {
      version?: unknown;
      scope?: unknown;
      trials?: unknown;
      hands?: unknown;
    } | null;
    if (!v || typeof v !== 'object' || v.version !== 2)
      throw new Error('trial hands: not a version 2 exposed-hands file');
    if (v.scope !== 'reach' && v.scope !== 'whole-arm')
      throw new Error('trial hands: the file names no scope (reach | whole-arm)');
    if (
      !Array.isArray(v.trials) ||
      !v.hands ||
      typeof v.hands !== 'object' ||
      Array.isArray(v.hands)
    )
      throw new Error('trial hands: trials and hands are required');
    const trials = new Map<string, ReplayTrial>();
    for (const t of v.trials as Array<Record<string, unknown>>) {
      const id = String(t?.trialId ?? '');
      if (
        !UUID.test(id) ||
        typeof t.option !== 'string' ||
        !PLAIN.test(t.option) ||
        (t.direction !== 'turn_on' && t.direction !== 'turn_off') ||
        !Array.isArray(t.streets) ||
        t.streets.length === 0
      )
        throw new Error(`trial hands: unreadable trial ${JSON.stringify(t?.trialId)}`);
      trials.set(id, {
        trialId: id,
        option: t.option,
        direction: t.direction,
        streets: (t.streets as unknown[]).map(String),
      });
    }
    const hands = new Map<string, { t: string; s: ReplayTrialHandState; o?: number }>();
    for (const [id, e] of Object.entries(
      v.hands as Record<string, { t?: unknown; s?: unknown; o?: unknown }>
    )) {
      if (
        !UUID.test(id) ||
        typeof e?.t !== 'string' ||
        !trials.has(e.t) ||
        !(REPLAY_TRIAL_STATES as readonly unknown[]).includes(e.s)
      )
        throw new Error(`trial hands: unreadable hand entry ${id}`);
      if (e.o !== undefined && !(typeof e.o === 'number' && Number.isSafeInteger(e.o) && e.o >= 0))
        throw new Error(`trial hands: unreadable receipt ordinal of ${id}`);
      hands.set(id, {
        t: e.t,
        s: e.s as ReplayTrialHandState,
        ...(typeof e.o === 'number' ? { o: e.o } : {}),
      });
    }
    return new ReplayTrialHands(mode as ReplayTrialMode, trials, hands);
  }

  /**
   * What to do with one node; null for a hand no trial exposed. Counts what it answers. `ord`: the node's action
   * ordinal as the job numbers it (1-based: the stored record's and the receipt's ordinal plus one).
   */
  at(handId: string, street: string, ord?: number): ReplayTrialAt | null {
    const e = this.hands.get(String(handId).toLowerCase());
    if (!e) return null;
    const trial = this.trials.get(e.t)!;
    const mark: ReplayTrialMark = { id: trial.trialId, option: trial.option, state: e.s };
    this.counts.hands.add(String(handId).toLowerCase());
    if (this.mode === 'exclude') {
      this.counts.refused++;
      return { do: 'refuse', why: 'trial_treated_hand', mark };
    }
    // HONOUR BY THE LIST ALONE KNOWS ONE DECISION OF A HAND: the receipt's own (2026-12-26, after the review: the
    // first version flipped every trial-street node of an `applied` hand, although a later decision the screen
    // refused ran as switched, and flipped a hand with no receipt, although a tripped worker ran it as switched).
    const onTrialStreet = trial.streets.includes(String(street).toLowerCase());
    if (!onTrialStreet || e.s === 'unreached') {
      this.counts.kept++;
      return { do: 'keep', mark };
    }
    const receiptOrd = typeof e.o === 'number' ? e.o + 1 : null;
    const known = (e.s === 'applied' || e.s === 'not_applied') && receiptOrd !== null;
    if (known && typeof ord === 'number' && Number.isInteger(ord)) {
      if (ord === receiptOrd && e.s === 'applied') {
        this.counts.flipped++;
        return {
          do: 'flip',
          trial,
          mark: { ...mark, ran: trial.direction === 'turn_off' ? 'off' : 'on' },
        };
      }
      // the receipt's own decision when it was not flipped, and every trial-street decision before the hand's
      // first changed one (the same decision under both states): decided as switched
      if (ord <= receiptOrd) {
        this.counts.kept++;
        return { do: 'keep', mark };
      }
    }
    // anything else is not recorded per hand: the decision record's `tr` (honour-records) is what knows it
    this.counts.refused++;
    return { do: 'refuse', why: 'trial_state_not_recorded', mark };
  }

  /** The meta line's account of the run. */
  meta(): {
    mode: ReplayTrialMode;
    trials: string[];
    listed: number;
    handsSeen: number;
    nodesFlipped: number;
    nodesRefused: number;
    nodesKept: number;
  } {
    return {
      mode: this.mode,
      trials: [...this.trials.values()].map((t) => `${t.option}:${t.direction}:${t.trialId}`),
      listed: this.hands.size,
      handsSeen: this.counts.hands.size,
      nodesFlipped: this.counts.flipped,
      nodesRefused: this.counts.refused,
      nodesKept: this.counts.kept,
    };
  }
}

/**
 * One arm's option set for a flipped node: the trial's option in its treated state (the engine's own
 * optionTrialTreatedStates), unless the arm names that option itself. Throws when the registry refuses the set.
 */
export function replayTrialArmSet(
  set: Readonly<Record<string, 'on' | 'off'>>,
  trial: ReplayTrial,
  armNames: readonly string[] | undefined
): Record<string, 'on' | 'off'> {
  if ((armNames ?? []).some((o) => o === trial.option || o === `-${trial.option}`))
    return { ...set };
  const states = optionSwitchStatesFrom(set);
  if (states === null) throw new Error('trial hands: the registry refuses the arm set');
  const flipped = optionTrialTreatedStates(states as OptionSwitchStates, trial);
  const out: Record<string, 'on' | 'off'> = { ...set };
  const state = (flipped as Record<string, unknown>)[trial.option];
  if (state !== 'on' && state !== 'off')
    throw new Error(`trial hands: ${trial.option} has no flipped state`);
  out[trial.option] = state;
  if (optionSwitchStatesFrom(out) === null)
    throw new Error(`trial hands: the registry refuses the set with ${trial.option} ${state}`);
  return out;
}
