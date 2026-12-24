/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  TOP BANNER SLOT — single coordinated top-edge notification slot
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Ensures at most ONE top-edge table banner displays at a time so simultaneous
 * banners (connection warnings, maintenance/break holds, hand-for-hand status,
 * bounty knockouts, and desktop Auto-Fit hints) never stack down onto Seat 1/2
 * nameplates or cards.
 *
 * Strict priority ordering:
 *   connection (100)
 *   > maintenance-break (80)
 *   > tournament-status (60)
 *   > bounty (40)
 *   > desktop-fit-hint (20)
 */

import { useEffect, useSyncExternalStore } from 'react';

export type TopBannerCategory =
  | 'connection'
  | 'maintenance-break'
  | 'tournament-status'
  | 'bounty'
  | 'desktop-fit-hint';

export const TOP_BANNER_PRIORITY: Readonly<Record<TopBannerCategory, number>> = {
  connection: 100,
  'maintenance-break': 80,
  'tournament-status': 60,
  bounty: 40,
  'desktop-fit-hint': 20,
};

export interface TopBannerSlotEntry {
  readonly id: string;
  readonly category: TopBannerCategory;
  readonly priority: number;
  readonly claimedSeq: number;
}

const claims = new Map<string, TopBannerSlotEntry>();
const listeners = new Set<() => void>();
let seqCounter = 0;
let activeSnapshot: TopBannerSlotEntry | null = null;

function computeActiveSlot(): TopBannerSlotEntry | null {
  let winner: TopBannerSlotEntry | null = null;
  for (const entry of claims.values()) {
    if (
      !winner ||
      entry.priority > winner.priority ||
      (entry.priority === winner.priority && entry.claimedSeq < winner.claimedSeq)
    ) {
      winner = entry;
    }
  }
  return winner;
}

function notify(): void {
  const next = computeActiveSlot();
  const changed =
    next?.id !== activeSnapshot?.id ||
    next?.category !== activeSnapshot?.category ||
    next?.priority !== activeSnapshot?.priority;
  activeSnapshot = next;
  if (changed) {
    for (const listener of listeners) listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getActiveSnapshot(): TopBannerSlotEntry | null {
  return activeSnapshot;
}

function getServerSnapshot(): TopBannerSlotEntry | null {
  return null;
}

/**
 * Claim the top-edge banner slot for `id` with the priority of `category`
 * (or an explicit priority override). Returns an idempotent release function.
 */
export function claimTopBannerSlot(
  id: string,
  category: TopBannerCategory,
  priorityOverride?: number
): () => void {
  const priority =
    typeof priorityOverride === 'number' && Number.isFinite(priorityOverride)
      ? priorityOverride
      : TOP_BANNER_PRIORITY[category];
  const existing = claims.get(id);
  if (existing && existing.category === category && existing.priority === priority) {
    return () => releaseTopBannerSlot(id);
  }
  claims.set(id, {
    id,
    category,
    priority,
    claimedSeq: existing ? existing.claimedSeq : ++seqCounter,
  });
  notify();
  return () => releaseTopBannerSlot(id);
}

/**
 * Release a previously claimed top-edge banner slot by `id`.
 */
export function releaseTopBannerSlot(id: string): void {
  if (!claims.delete(id)) return;
  notify();
}

/**
 * Synchronous read of the currently active top-edge banner slot (or `null`).
 */
export function getActiveTopBannerSlot(): TopBannerSlotEntry | null {
  return activeSnapshot;
}

/**
 * Subscribe to the currently active top-edge banner slot.
 */
export function useActiveTopBannerSlot(): TopBannerSlotEntry | null {
  return useSyncExternalStore(subscribe, getActiveSnapshot, getServerSnapshot);
}

/**
 * React hook that claims the top-edge banner slot while `active` is true,
 * releases it automatically on unmount or deactivation, and returns `true`
 * only when this caller currently holds the highest-priority active slot.
 */
export function useTopBannerSlotClaim(
  id: string,
  category: TopBannerCategory,
  active: boolean
): boolean {
  useEffect(() => {
    if (!active) return undefined;
    const release = claimTopBannerSlot(id, category);
    return release;
  }, [id, category, active]);

  const current = useActiveTopBannerSlot();
  return active && current?.id === id;
}

/** Tests only: clear all active top banner slot claims. */
export function _resetTopBannerSlotForTests(): void {
  claims.clear();
  seqCounter = 0;
  activeSnapshot = null;
  for (const listener of listeners) listener();
}
