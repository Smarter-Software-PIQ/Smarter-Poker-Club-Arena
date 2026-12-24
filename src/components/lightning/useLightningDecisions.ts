/** LIGHTNING PHASE 8: the decision queue, for components (see lightning/lightningDecisionQueue). */
import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  lightningDecisions,
  pruneLightningDecisions,
  subscribeLightningDecisions,
  type LightningDecisionEntry,
} from '../../lightning/lightningDecisionQueue';
import { serverNow } from '../../utils/serverClock';

export function useLightningDecisions(): LightningDecisionEntry[] {
  return useSyncExternalStore(subscribeLightningDecisions, lightningDecisions, lightningDecisions);
}

/**
 * 1-second display tick while any Lightning decision is open, pruning expired
 * deadlines cleanly so MultiTablePage tab urgency transitions live without
 * adding a raw setInterval beside its realtime channels.
 */
export function useLightningDecisionTick(active: boolean): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(() => {
      pruneLightningDecisions(serverNow());
      setTick((n) => n + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return tick;
}
