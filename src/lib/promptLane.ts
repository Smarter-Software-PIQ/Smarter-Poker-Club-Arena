/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  PROMPT LANE - one ask on screen at a time
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Found on the first device walkthrough, 2026-09-29. A player signing in met
 * every first-run question at once. The notifications sheet armed its timer at
 * sign-in and rose while the terms were still up; the analytics question rose
 * 2.5 seconds after sign-in underneath the age gate; the two sheets then sat
 * on top of each other at the bottom of the screen, and after an under-18
 * refusal signed the account out, both were still there on the sign-in form.
 * Every prompt had its own timer and none of them knew the others existed.
 *
 * The rule now lives here, in one place:
 *
 *   GATES hold the lane while an answer is owed: the terms, the age gate, the
 *   first-run welcome and the profile gate. A gate renders itself exactly as
 *   before; holding the lane only tells everything else to wait.
 *
 *   SOFT ASKS take turns, in SOFT_ASK_ORDER, and only while no gate holds:
 *   a finished game its player never saw, then the daily bonus sheet, then the analytics question, then notifications,
 *   the VIP card at the end of the free week, the staff two-factor enrolment prompt and the poker tutorial. One at a time. The ask on
 *   screen keeps its turn until it is answered - a later ask never pushes it
 *   off - and a gate that appears mid-way hides it until the gate is answered.
 *
 *   An ask's own "let the player land first" delay should count only while
 *   the lane is CLEAR for it (`clear` below), so a sheet never lands the
 *   instant the player finishes the previous one.
 *
 * Module state, not React context, on purpose: the prompts are mounted in
 * different subtrees (the app root, inside the terms guard, inside the
 * layout) and none of them should have to be moved to share a provider.
 */

import { useEffect, useSyncExternalStore } from 'react';

export type PromptGate = 'terms' | 'age' | 'welcome' | 'profile' | 'notice' | 'live-hand';

/** Cross-tab active hero turn lease key (multi-table focus & modal guard). */
export const ACTIVE_HERO_TURN_LEASE_KEY = 'ca_active_hero_turn_v1';
/** Short TTL so a crashed or force-closed tab never permanently leaks a turn lock. */
export const ACTIVE_HERO_TURN_LEASE_TTL_MS = 45_000;
const ACTIVE_HERO_TURN_HEARTBEAT_MS = 20_000;

export interface ActiveHeroTurnLease {
  readonly tabId: string;
  readonly tableId: string;
  readonly expiresAt: number;
}

let tabInstanceId = `tab_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
let storageListenerAttached = false;

export function getPromptLaneTabId(): string {
  return tabInstanceId;
}

export function readActiveHeroTurnLease(nowMs = Date.now()): ActiveHeroTurnLease | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(ACTIVE_HERO_TURN_LEASE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ActiveHeroTurnLease> | null;
    if (
      !parsed ||
      typeof parsed.tabId !== 'string' ||
      typeof parsed.tableId !== 'string' ||
      typeof parsed.expiresAt !== 'number' ||
      !Number.isFinite(parsed.expiresAt)
    ) {
      return null;
    }
    if (parsed.expiresAt <= nowMs) {
      try {
        window.localStorage.removeItem(ACTIVE_HERO_TURN_LEASE_KEY);
      } catch {
        // Ignore storage errors.
      }
      return null;
    }
    return {
      tabId: parsed.tabId,
      tableId: parsed.tableId,
      expiresAt: parsed.expiresAt,
    };
  } catch {
    return null;
  }
}

export function isAnyTabHoldingHeroTurn(nowMs = Date.now()): boolean {
  return readActiveHeroTurnLease(nowMs) !== null;
}

export function isAnotherTabHoldingHeroTurn(nowMs = Date.now(), excludeTableId?: string): boolean {
  const lease = readActiveHeroTurnLease(nowMs);
  if (!lease) return false;
  if (lease.tabId !== tabInstanceId) return true;
  if (excludeTableId && lease.tableId !== excludeTableId) return true;
  return false;
}

function ensureCrossTabLeaseListener(): void {
  if (storageListenerAttached || typeof window === 'undefined') return;
  storageListenerAttached = true;
  window.addEventListener('storage', (event: StorageEvent) => {
    if (event.key === null || event.key === ACTIVE_HERO_TURN_LEASE_KEY) {
      publish();
    }
  });
}

export function acquireActiveHeroTurnLease(tableId: string, nowMs = Date.now()): void {
  if (!tableId || typeof window === 'undefined') return;
  ensureCrossTabLeaseListener();
  const lease: ActiveHeroTurnLease = {
    tabId: tabInstanceId,
    tableId,
    expiresAt: nowMs + ACTIVE_HERO_TURN_LEASE_TTL_MS,
  };
  try {
    window.localStorage.setItem(ACTIVE_HERO_TURN_LEASE_KEY, JSON.stringify(lease));
  } catch {
    // Ignore storage quota / private-mode failures.
  }
  publish();
}

export function releaseActiveHeroTurnLease(tableId?: string): void {
  if (typeof window === 'undefined') return;
  const current = readActiveHeroTurnLease();
  if (current && current.tabId === tabInstanceId && (!tableId || current.tableId === tableId)) {
    try {
      window.localStorage.removeItem(ACTIVE_HERO_TURN_LEASE_KEY);
    } catch {
      // Ignore storage errors.
    }
  }
  publish();
}

/** Hold a cross-tab active-turn lease while hero is acting on `tableId`. */
export function useActiveHeroTurnLease(tableId: string | undefined, active: boolean): void {
  useEffect(() => {
    if (!active || !tableId) return undefined;
    acquireActiveHeroTurnLease(tableId);
    const heartbeat = window.setInterval(() => {
      acquireActiveHeroTurnLease(tableId);
    }, ACTIVE_HERO_TURN_HEARTBEAT_MS);
    return () => {
      window.clearInterval(heartbeat);
      releaseActiveHeroTurnLease(tableId);
    };
  }, [tableId, active]);
}

/** The order soft asks are shown in when more than one is waiting. */
export const SOFT_ASK_ORDER = [
  // A result card that comes back after the app was closed. On 2026-12-30 it
  // rose outside this lane, under the poker tutorial, and could not be closed.
  'unseen-finish',
  'daily-bonus',
  'analytics-consent',
  'push',
  'vip-week',
  'staff-2fa',
  'poker-tutorial',
] as const;
export type SoftAsk = (typeof SOFT_ASK_ORDER)[number];

/* Counted, not flags: a host can mount the same prompt twice in passing (the
   daily bonus lives in two hosts), and one unmount must not release a hold
   the other still has. Kept deliberately small - TOSGuard and AppLayout hold
   the lane, so this module is in the chunk every player downloads first. */
let gates = 0;
const ready: Partial<Record<SoftAsk, number>> = {};
/** The soft ask on screen (or waiting behind a gate to come back), '' for none. */
let owner: SoftAsk | '' = '';
let version = 0;
const listeners = new Set<() => void>();

function publish(): void {
  const blocked = gates > 0 || isAnyTabHoldingHeroTurn();
  if (owner && !ready[owner]) owner = '';
  if (!owner && !blocked) owner = SOFT_ASK_ORDER.find((ask) => ready[ask]) || '';
  version++;
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  ensureCrossTabLeaseListener();
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const getVersion = () => version;

/** Hold the lane while `holding` - for a gate that owes the player a question. */
export function useHoldPromptLane(gate: PromptGate, holding: boolean): void {
  useEffect(() => {
    if (!holding) return undefined;
    gates++;
    publish();
    return () => {
      gates--;
      publish();
    };
  }, [gate, holding]);
}

export interface PromptTurn {
  /** This ask holds the turn and may render now. */
  onScreen: boolean;
  /** Nothing else is asking: no gate holds, and no other soft ask is on screen. */
  clear: boolean;
}

/**
 * For a soft ask. `isReady` means it has something to show right now. Render
 * only while `onScreen`; arm any "let the player land" delay only while
 * `clear`.
 */
export function usePromptTurn(ask: SoftAsk, isReady: boolean): PromptTurn {
  useEffect(() => {
    if (!isReady) return undefined;
    ready[ask] = (ready[ask] || 0) + 1;
    publish();
    return () => {
      ready[ask] = (ready[ask] || 1) - 1;
      publish();
    };
  }, [ask, isReady]);
  useSyncExternalStore(subscribe, getVersion, getVersion);
  const blocked = gates > 0 || isAnyTabHoldingHeroTurn();
  return {
    onScreen: isReady && !blocked && owner === ask,
    clear: !blocked && (!owner || owner === ask),
  };
}

/** Tests only: forget every hold, turn, and cross-tab hero turn lease. */
export function resetPromptLaneForTests(): void {
  gates = 0;
  for (const ask of SOFT_ASK_ORDER) delete ready[ask];
  owner = '';
  tabInstanceId = `tab_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(ACTIVE_HERO_TURN_LEASE_KEY);
    } catch {
      // Ignore storage errors.
    }
  }
  publish();
}
