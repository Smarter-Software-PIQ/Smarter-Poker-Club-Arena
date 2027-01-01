/**
 * The live client's reading of late answers (HorseLateAnswer.ts). A decision without `lateAnswers` comes back as the same
 * object and is checked exactly as before. With them: the rows must chain from the action the decision had before the
 * first row to the action it returns, each by a known option that may have been on, and the returned action must be legal
 * in the hand. The decision as it stood BEFORE the first row is then handed to the unchanged receipt checks.
 */
import type { HorseDecision, SeatPlayer } from '../../types.js';
import type { HorseGameStateV2 } from '../HorseLogic.js';
import {
  HORSE_LATE_ANSWER_OPTIONS,
  HORSE_LATE_ANSWER_VERSION,
  type HorseLateAction,
} from '../HorseLateAnswer.js';
import { reconcileHorsePhaseReceipts } from '../HorsePhaseControllerWithdrawal.js';
import { switchedOptsOf } from './responseValidation.js';

const KNOWN: ReadonlySet<string> = new Set(HORSE_LATE_ANSWER_OPTIONS);
const ACTIONS: ReadonlySet<string> = new Set(['fold', 'check', 'call', 'bet', 'raise', 'all_in']);
const CENT = 0.005;
export type LateAnswerRefusal =
  | 'late_answer_shape'
  | 'late_answer_unknown_option'
  | 'late_answer_option_off'
  | 'late_answer_chain'
  | 'late_answer_illegal'
  | 'late_answer_part_chip';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const keysAre = (v: Record<string, unknown>, keys: string[]): boolean =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const isAction = (v: unknown): v is HorseLateAction =>
  isRecord(v) &&
  keysAre(v, ['action', 'amount']) &&
  ACTIONS.has(String(v.action)) &&
  (v.amount === null ||
    (typeof v.amount === 'number' && Number.isFinite(v.amount) && v.amount >= 0));
const same = (a: HorseLateAction, b: HorseLateAction): boolean =>
  a.action === b.action && a.amount === b.amount;

/** Whether the public state allows the action: offered, and for the exact chips of the call or inside the raise limits. */
function legal(after: HorseLateAction, player: SeatPlayer, gs: HorseGameStateV2): boolean {
  const offered = Array.isArray(gs.legalActions) ? gs.legalActions : null;
  if (offered === null || !(offered as readonly string[]).includes(after.action)) return false;
  const owed = Math.max(0, gs.currentBet - player.bet);
  if (after.action === 'fold') return owed > 0 && after.amount === null;
  if (after.action === 'check') return owed <= CENT && after.amount === null;
  if (after.action === 'all_in') return player.stack > 0 && after.amount === null;
  if (after.action === 'call')
    return (
      owed > 0 &&
      (after.amount === null || Math.abs(after.amount - Math.min(owed, player.stack)) <= CENT)
    );
  return (
    after.amount !== null &&
    typeof gs.minRaiseTo === 'number' &&
    typeof gs.maxRaiseTo === 'number' &&
    after.amount >= gs.minRaiseTo - CENT &&
    after.amount <= gs.maxRaiseTo + CENT
  );
}

/**
 * A wager that names a part of the hand's smallest chip: half a chip in a tournament or a diamond game, half a cent in a
 * cash game. The table refuses it; before 2026-12-28 this reading let it through and left it to the table's rounding
 * (found by gate3 with the real controller: 321 of 46,519 random late actions, every one of them this).
 */
function namesAPartChip(after: HorseLateAction, gs: HorseGameStateV2): boolean {
  if (after.amount === null) return false;
  const whole = gs.chipUnit === 1 || gs.asset === 'diamonds' || gs.gameMode === 'tournament';
  const units = whole ? after.amount : after.amount * 100;
  return Math.abs(units - Math.round(units)) > 1e-6;
}

/**
 * Whether the worker may have run this decision with the option on, read as the other gates of responseValidation read
 * theirs: the request's options, the switch row last delivered, or the one before it while it still counts.
 */
export function lateAnswerOptionGate(
  requestOpts: Readonly<Record<string, unknown>> | null | undefined,
  switchConfig: unknown,
  previousSwitchConfig?: unknown
): (option: string) => boolean {
  const on = (config: unknown, option: string): boolean => {
    try {
      const parsed = switchedOptsOf(config);
      return parsed.ok && (parsed.opts as Record<string, unknown>)[option] === true;
    } catch {
      return false;
    }
  };
  return (option) =>
    requestOpts?.[option] === true ||
    on(switchConfig, option) ||
    (previousSwitchConfig !== undefined && on(previousSwitchConfig, option));
}

/** The decision the unchanged receipt checks read, or why its late answers are refused. */
export function decisionBeforeLateAnswers(
  decision: HorseDecision,
  context: {
    player: SeatPlayer;
    gameState: HorseGameStateV2;
    optionMayBeOn: (option: string) => boolean;
  }
): { decision: HorseDecision; refusal: LateAnswerRefusal | null } {
  if (!isRecord(decision) || decision.lateAnswers === undefined) return { decision, refusal: null };
  const refuse = (refusal: LateAnswerRefusal) => ({ decision, refusal });
  const rows: unknown = decision.lateAnswers;
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > HORSE_LATE_ANSWER_OPTIONS.length)
    return refuse('late_answer_shape');
  let last: HorseLateAction | null = null;
  const seen = new Set<string>();
  for (const row of rows as unknown[]) {
    if (
      !isRecord(row) ||
      !keysAre(row, ['version', 'option', 'before', 'after']) ||
      row.version !== HORSE_LATE_ANSWER_VERSION ||
      typeof row.option !== 'string' ||
      !isAction(row.before) ||
      !isAction(row.after)
    )
      return refuse('late_answer_shape');
    if (!KNOWN.has(row.option)) return refuse('late_answer_unknown_option');
    if (!context.optionMayBeOn(row.option)) return refuse('late_answer_option_off');
    if (
      seen.has(row.option) ||
      same(row.before, row.after) ||
      (last !== null && !same(last, row.before))
    )
      return refuse('late_answer_chain');
    if (!legal(row.after, context.player, context.gameState)) return refuse('late_answer_illegal');
    if (namesAPartChip(row.after, context.gameState)) return refuse('late_answer_part_chip');
    seen.add(row.option);
    last = row.after;
  }
  if (!same(last!, { action: decision.action, amount: decision.amount ?? null }))
    return refuse('late_answer_chain');
  const first = (rows[0] as { before: HorseLateAction }).before;
  const before: HorseDecision = { ...decision, action: first.action };
  if (first.amount === null) delete before.amount;
  else before.amount = first.amount;
  delete before.lateAnswers;
  return { decision: before, refusal: null };
}

/**
 * AFTER every live check, before the execution witness: the phase receipts follow the late answer. Each was finalized on
 * the action before it. Left `selected` (or `applied`), the table would compare its old action with the late one, call
 * the honest play a coercion and withdraw that phase until the next restart (found by gate3, 2026-12-28), or, where its
 * authority had lapsed, put the old action back. So a superseded receipt is a `shadow_change` that is not applied, as
 * after the owner wager rules (HorsePhaseControllerWithdrawal.ts). Not in the hand-back itself: the checks bind each
 * receipt to the sealed record. A decision without late answers is not touched.
 */
export function phaseReceiptsFollowLateAnswer(decision: HorseDecision): void {
  if (!decision.lateAnswers?.length) return;
  const packs = [
    ['phase10', decision.plo4Policy],
    ['phase11', decision.omahaVariantPolicy],
    ['phase12', decision.remainingVariantPolicy],
    ['phase13', decision.jointPolicy],
  ] as const;
  reconcileHorsePhaseReceipts(packs, decision, 'late_answer');
  for (const [, receipt] of packs) if (receipt?.applied) receipt.applied = false;
  for (const receipt of [decision.tournamentPostflop, decision.tournamentCatastropheGuard]) {
    if (!receipt) continue;
    if (receipt.selection === 'selected') receipt.selection = 'shadow_change';
    receipt.applied = false;
  }
  if (decision.correctivePolicy) decision.correctivePolicy.applied = false;
}
