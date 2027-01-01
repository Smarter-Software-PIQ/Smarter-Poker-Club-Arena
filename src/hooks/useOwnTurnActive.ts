import { useSyncExternalStore } from 'react';
import { ownTurnActive, subscribeOwnTurn } from '../lib/actionLane';

/**
 * True while some open table is waiting on the viewer's own decision.
 *
 * For anything that can stand over the action buttons: it gives them back
 * while this is true and stays open (Dan 2026-08-31: "IT SHOULD NEVER AUTO
 * CLOSE"). Never close a surface, or drop what was typed in it, from this.
 */
export function useOwnTurnActive(): boolean {
  return useSyncExternalStore(subscribeOwnTurn, ownTurnActive, () => false);
}
