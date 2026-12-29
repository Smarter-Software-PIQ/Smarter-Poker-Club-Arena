/**
 * MAY THIS CALL STILL BECOME ANOTHER ACTION WHEN IT IS EXECUTED? (2026-12-28)
 *
 * A policy pack, the tournament guard, the corrective kernel or a feature is checked once more at the moment the action
 * is executed. If its authority was withdrawn while the answer waited, the reference action it had replaced is executed
 * instead, and that can be a fold or a raise. A call that can still turn into one of those must not be released at a
 * snap's speed: it waits for the floor of a fold first. It reads which answer would be restored, never the hand, and
 * changes no action.
 */
import type { HorseDecision } from '../types.js';

const onlyCalls = (action: unknown): boolean => action === 'call';

export function aCallMayStillBeWithdrawn(d: HorseDecision): boolean {
  const packs = [
    d.tournamentPostflop,
    d.tournamentCatastropheGuard,
    d.plo4Policy,
    d.omahaVariantPolicy,
    d.remainingVariantPolicy,
    d.jointPolicy,
  ];
  if (packs.some((p) => p?.applied === true && !onlyCalls(p.baselineAction))) return true;
  if (d.correctivePolicy?.applied === true && !onlyCalls(d.correctivePolicy.baseline.action))
    return true;
  // A withdrawn feature has no reference answer: facing a wager it folds.
  return d.featureAuthority !== undefined && d.featureAuthority !== null;
}
