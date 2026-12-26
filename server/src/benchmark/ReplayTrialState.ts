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
 *   honour   a node on one of the trial's streets, in a hand whose state is recorded (`applied`, `no_receipt`), is
 *            decided on EVERY arm with the trial's option in its flipped state, by the engine's own
 *            optionTrialTreatedStates; an arm that names that option itself keeps what it names. A hand whose state is
 *            not recorded (`not_applied`, `boundary`, `tripped`, `scope_unknown`) is refused by name on every node.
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
] as const);
export type ReplayTrialHandState = (typeof REPLAY_TRIAL_STATES)[number];
/** The states whose option state is recorded: the replay flips the option. Every other state is refused. */
export const REPLAY_TRIAL_HONOURED: readonly ReplayTrialHandState[] = Object.freeze([
  'applied',
  'no_receipt',
]);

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
    private readonly hands: ReadonlyMap<string, { t: string; s: ReplayTrialHandState }>
  ) {}

  /** The exposed-hands file, checked: anything that is not exactly its shape throws (never read as "no trial"). */
  static from(value: unknown, mode: unknown): ReplayTrialHands {
    if (!(REPLAY_TRIAL_MODES as readonly unknown[]).includes(mode))
      throw new Error(
        `trial hands: the mode must be named (${REPLAY_TRIAL_MODES.join(' | ')}), got ${JSON.stringify(mode)}`
      );
    const v = value as { version?: unknown; trials?: unknown; hands?: unknown } | null;
    if (!v || typeof v !== 'object' || v.version !== 1)
      throw new Error('trial hands: not a version 1 exposed-hands file');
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
    const hands = new Map<string, { t: string; s: ReplayTrialHandState }>();
    for (const [id, e] of Object.entries(v.hands as Record<string, { t?: unknown; s?: unknown }>)) {
      if (
        !UUID.test(id) ||
        typeof e?.t !== 'string' ||
        !trials.has(e.t) ||
        !(REPLAY_TRIAL_STATES as readonly unknown[]).includes(e.s)
      )
        throw new Error(`trial hands: unreadable hand entry ${id}`);
      hands.set(id, { t: e.t, s: e.s as ReplayTrialHandState });
    }
    return new ReplayTrialHands(mode as ReplayTrialMode, trials, hands);
  }

  /** What to do with one node; null for a hand no trial exposed. Counts what it answers. */
  at(handId: string, street: string): ReplayTrialAt | null {
    const e = this.hands.get(String(handId).toLowerCase());
    if (!e) return null;
    const trial = this.trials.get(e.t)!;
    const mark: ReplayTrialMark = { id: trial.trialId, option: trial.option, state: e.s };
    this.counts.hands.add(String(handId).toLowerCase());
    if (this.mode === 'exclude') {
      this.counts.refused++;
      return { do: 'refuse', why: 'trial_treated_hand', mark };
    }
    if (!REPLAY_TRIAL_HONOURED.includes(e.s)) {
      this.counts.refused++;
      return { do: 'refuse', why: 'trial_state_not_recorded', mark };
    }
    if (!trial.streets.includes(String(street).toLowerCase())) {
      this.counts.kept++;
      return { do: 'keep', mark };
    }
    this.counts.flipped++;
    return {
      do: 'flip',
      trial,
      mark: { ...mark, ran: trial.direction === 'turn_off' ? 'off' : 'on' },
    };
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
