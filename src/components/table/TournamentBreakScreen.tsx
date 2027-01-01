/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * ⏸️ TOURNAMENT BREAK SCREEN — Break Timer Overlay
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Full-screen overlay during tournament breaks:
 * - Countdown timer
 * - Current standings
 * - Badge level info
 * - Average stack display
 */

import React, { useState, useEffect, useId, useMemo, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useMasterBusBroadcastChannel } from '../../hooks/useMasterBusBroadcastChannel';
import { serverNow } from '../../utils/serverClock';
import { BREAK_EXPIRED_RESYNC_EVENT } from '../../hooks/useEntryFreeze';
import { haptic, soundService } from '../../services/SoundService';
import {
  recordAddOnFunnelEvent,
  recordClockSkewSample,
  recordTournamentStandingsReadFailure,
} from '../../lib/tournamentDiagnostics';
import { boostTournamentCobaltArtPriority } from '../../lib/preloadTournamentCobaltArt';
import { formatTournamentBounty } from '../../lib/tournamentFormatting';
import {
  MysteryBountyService,
  type MysteryBountyInventory,
} from '../../services/MysteryBountyService';
import {
  clearResolvedAddOnReceipt,
  readResolvedAddOnReceipt,
} from '../../services/TournamentPurchaseIntent';
import { supabase } from '../../lib/supabase';
import { tournamentChipRanks } from '../../utils/tournamentChipRanks';
import { readTournamentStandings } from '../../services/readTournamentStandings';
import {
  STANDINGS_TTL_CACHE_MS,
  hasWarmTournamentStandingsCache,
  invalidateTournamentStandingsCache,
  pickBreakEntryStandingsJitterMs,
} from '../../services/tournamentStandingsCache';
import {
  hasWarmTournamentHudSummaryCache,
  invalidateTournamentHudSummaryCache,
  readTournamentHudSummary,
} from '../../services/readTournamentHudSummary';
import { subscribeTournamentStandings } from '../../services/tournamentStandingsUpdates';
import { runWithRequestDeadline } from '../../utils/requestDeadline';
import { reportError } from '../../utils/errorReporter';
import { TournamentHourVpip } from './TournamentHourVpip';
import { readCommittedTournamentBlinds } from '../../utils/committedTournamentBlinds';
import { parseJsonCached } from '../../utils/parseJsonCached';
import {
  compactChips,
  formatBigBlinds,
  formatPrizeCentsAtUnit,
  moneySuffixAtUnit,
} from '../../utils/format';
import { displayTotalPool, wholePrizePool } from '../../utils/tournamentPrizeFunding';
import { titleCase } from '../../utils/titleCase';
import {
  breakConsoleTitle,
  breakCountdownLabel,
  breakMiniState,
  breakWaitingLabel,
} from './breakScreenCopy';
import { hasShareSheet, shareButtonLabel, shareLink, tournamentShareUrl } from '../../lib/share';
import { useTournamentSenderInviteCode } from '../../hooks/useSenderInviteCode';
import {
  TournamentCobaltBrand,
  TournamentCobaltCloseArt,
  TournamentCobaltFrame,
  TournamentCobaltHeaderArt,
} from '../tournament/TournamentCobaltFrame';
import '../tournament/TournamentCobalt.css';
import './TournamentBreakScreen.css';

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export interface TournamentPlayer {
  playerId: string;
  playerName: string;
  avatar?: string;
  stack: number;
  rank: number;
  isCurrentUser?: boolean;
}

export interface BlindLevel {
  level: number;
  smallBlind: number;
  bigBlind: number;
  ante?: number;
  /**
   * OPTIONAL since 2026-08-27. The server's break payload has never carried
   * it (pauseForBreak broadcasts smallBlind, bigBlind and ante only), so
   * declaring it required did not make it present — it just meant the
   * component divided by `undefined` and rendered NaN into the progress ring
   * and the bar width on every single break. Nothing in this screen reads it
   * any more; the break's own length drives the progress.
   */
  duration?: number; // minutes
}

export interface TournamentBreakScreenProps {
  isVisible: boolean;
  /** Public notice for every player, including those who already purchased. */
  addOnNotice?: { cost: number; chips: number; asset?: 'chips' | 'diamonds' };
  /** The owning table canvas, so the minimized clock never covers its action bar. */
  tableAnchorRef?: React.RefObject<HTMLElement | null>;
  /** The table's chips / BB choice. Stacks follow it, at the blinds play resumes on. */
  showStacksInBB?: boolean;
  breakTimeRemaining: number; // seconds
  /**
   * THE BREAK HAS TWO PHASES AND THE SCREEN MUST SAY WHICH (2026-08-27).
   *
   * At :55 the server announces the LAST HAND. The five minutes do not start
   * until every table of THIS tournament has finished it (Dan 2026-10-25:
   * every tournament starts and stops its own five minutes), which is why a
   * break runs a little over five minutes end to end. The server deliberately
   * writes `break_ends_at` as NULL for that window.
   *
   * This screen used to be handed a flat 300 seconds at :55 and count it down
   * locally, so it hit 0:00 up to two minutes BEFORE play resumed and then sat
   * frozen at 0:00 under a full-screen opaque overlay. 'last_hand' renders the
   * honest thing instead: the break has started, the clock has not.
   */
  phase?: 'last_hand' | 'counting_down';
  /**
   * THE CARD WAITS FOR THIS TABLE'S OWN HAND (Dan 2026-11-01): "THE TOURNAMENT
   * BREAK CARD SHOULD NOT POP UP UNTIL THE HAND AT THE CURRENT TABLE IS
   * FINISHED, IT LITERALLY POPPED UP ON MY TABLE WHILE THERE WAS STILL A HAND
   * IN PROGRESS" and "FIRST CARD SHOULD ONLY APPEAR WHEN THE TABLE HAS
   * FINISHED ITS HAND AND IS WAITING FOR THE OTHER TABLE TO FINISH ... A
   * SMALLER POP UP SHOULD APPEAR". True while THIS table still has a hand in
   * play: during the last-hand window the full card stays down and a small
   * corner pill says the break (or add-on period) starts when every table
   * finishes. Once the countdown is running the engine has already parked
   * every table, so the full card shows regardless.
   */
  heroHandLive?: boolean;
  /**
   * Opens the add-on purchase offer (the same confirmed, price-bound modal the
   * persisted window uses). Rendered as the card's Add On button whenever an
   * add-on notice is up (Dan 2026-11-01: "WHERE IS THE ACTUAL 'ADD ON BUTTON'
   * ON THE CARD?! THERE IS NO WAY TO ACTUALLY ADD ON").
   */
  onAddOn?: () => void;
  /** True while the add-on quote/modal open or purchase RPC is currently in flight. */
  isAddOnSubmitting?: boolean;
  /**
   * Absolute end of the break, epoch ms, once the countdown has actually
   * started. Preferred over breakTimeRemaining when present: an absolute
   * instant survives a backgrounded tab, a slow render and a missed tick,
   * where a local decrement silently drifts.
   */
  breakEndsAtMs?: number | null;
  tournamentName: string;
  /**
   * THE SCREEN READS ITS OWN FACTS (final sweep 2026-09-08). TableModalsLayer
   * used to hand this `currentLevel={0}`, `topPlayers={[]}`, `prizePool={0}`
   * and no `myPlayer`, so every break announced "Coming Next: Level 1", a
   * prize pool of 0, an empty leader board and no hero line - on every
   * tournament, all the way to the final table. Given the tournament id the
   * screen reads the level, the pool, the field and the top stacks from the
   * same complete field and committed-event updates as the HUD. Every prop
   * below stays as an override for a caller that already knows better.
   */
  tournamentId?: string | null;
  /** The hero, to mark their line in the leaders and fill "Your Status". */
  heroUserId?: string | null;
  /** 0-based array index, as `tournaments.current_level` is stored. */
  currentLevel?: number;
  nextLevel?: BlindLevel | null;
  playersRemaining?: number;
  totalPlayers?: number;
  averageStack?: number;
  topPlayers?: TournamentPlayer[];
  myPlayer?: TournamentPlayer;
  prizePool?: number;
  currency?: string;
  /** Tables of this tournament still finishing their last hand (Dan 2026-11-07). */
  tablesFinishing?: number | null;
  /** The break overlaps the daily engine update and ends when it ends. */
  extendedForDailyUpdate?: boolean;
  /** True when the tournament has reached its final table. */
  isFinalTable?: boolean;
  /** Optional server-provided break title or reason (e.g. 'Synced Break'). */
  breakTitle?: string | null;
  /** Read-only tournament lobby drawer shortcuts (Payouts / Standings / Blinds). */
  onOpenTournamentLobby?: (tab?: 'rewards' | 'ranking' | 'blinds') => void;
  /** Read-only hand history drawer shortcut without leaving the table. */
  onOpenHandHistory?: () => void;
  /**
   * True when this table owns active keyboard focus (single view or focused
   * multi-table tile). Defaults to `true` for standalone mounts. Background
   * tiles never hijack Escape or steal focus from another table's active turn.
   */
  isActive?: boolean;
  /** Monotonic sequence incremented by desktop `Alt+B` shortcut to toggle minimize/expand. */
  breakMinimizeToggleSeq?: number;
  /** True when the player currently has Auto-Rebuy enabled for this tournament. */
  autoRebuyEnabled?: boolean;
  /** True when the player currently has Auto-Add-On enabled for this tournament. */
  autoAddOnEnabled?: boolean;
  /** Optional PKO / Mystery Bounty summary surfaced on bounty tournaments only. */
  bountySummary?: {
    heroHeadBounty?: number | null;
    bountiesWon?: number | null;
    bountyEarnings?: number | null;
    isMysteryBounty?: boolean;
    /** True once Mystery Bounty chests are live/chests-only so flat head is hidden. */
    hideFlatHeadBounty?: boolean;
    unitCents?: number;
  } | null;
  /** Optional callback triggered 3s after the break countdown hits 0:00 to resync without manual refresh. */
  onBreakExpiredSync?: () => void;
}

const TOURNAMENT_BREAK_EXPIRED_RECOVERY_MS = 3_000;

const MAX_BREAK_CUE_HISTORY = 32;
const firedBreakCues = new Set<string>();
const recordedCtaShownKeys = new Set<string>();

function recordBoundedCueKey(set: Set<string>, key: string): void {
  set.add(key);
  while (set.size > MAX_BREAK_CUE_HISTORY) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
}

/** Test-only seam to reset cross-mount break cue/CTA deduplication history. */
export function __resetBreakScreenCueHistoryForTests(): void {
  firedBreakCues.clear();
  recordedCtaShownKeys.clear();
}

interface BreakClockStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => number;
  notify: () => void;
}

function createBreakClockStore(): BreakClockStore {
  let version = 0;
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => version,
    notify: () => {
      version = (version + 1) % 1_000_000;
      for (const listener of Array.from(listeners)) listener();
    },
  };
}

function isReducedMotionPreferred(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches === true
  );
}

function hasVisibleModalDialog(): boolean {
  if (typeof document === 'undefined') return false;
  const modals = document.querySelectorAll(
    '[role="dialog"][aria-modal="true"], [aria-modal="true"], dialog[open]'
  );
  for (const el of Array.from(modals)) {
    if (el.closest('[hidden], [aria-hidden="true"]')) continue;
    let hiddenByDisplay = false;
    let node: Element | null = el;
    while (node && node !== document.body) {
      if (typeof window !== 'undefined' && window.getComputedStyle(node).display === 'none') {
        hiddenByDisplay = true;
        break;
      }
      node = node.parentElement;
    }
    if (!hiddenByDisplay) return true;
  }
  return false;
}

function isFocusInsideOtherTableOrInput(ownRoot: HTMLElement | null): boolean {
  if (typeof document === 'undefined') return false;
  const active = document.activeElement as HTMLElement | null;
  if (!active || active === document.body || active === document.documentElement) return false;
  if (ownRoot && ownRoot.contains(active)) return false;
  if (
    active.tagName === 'INPUT' ||
    active.tagName === 'TEXTAREA' ||
    active.tagName === 'SELECT' ||
    active.isContentEditable
  ) {
    return true;
  }
  const activeTable = active.closest('.table-page, .multitable-slot');
  if (activeTable) {
    const ownTable = ownRoot?.closest('.table-page, .multitable-slot') ?? null;
    if (!ownTable || activeTable !== ownTable) return true;
  }
  return false;
}

function formatAddOnConfirmedLabel(chips: number | undefined): string {
  if (typeof chips === 'number' && Number.isFinite(chips) && chips > 0) {
    const whole = Math.trunc(chips);
    return `Add-On Confirmed (+${whole.toLocaleString('en-US')} ${whole === 1 ? 'Chip' : 'Chips'})`;
  }
  return 'Add-On Confirmed';
}

/**
 * Isolated 1 Hz leaf for the minimized break badge so ticking every second
 * never re-renders the surrounding Cobalt 9-slice frames or standings tree.
 */
const BreakMiniBadge = React.memo(function BreakMiniBadge({
  clockStore,
  readDisplayTime,
  countingDown,
  isAddOn,
  breakTotalSeconds,
  urgent,
}: {
  clockStore: BreakClockStore;
  readDisplayTime: () => number;
  countingDown: boolean;
  isAddOn: boolean;
  breakTotalSeconds: number;
  urgent?: boolean;
}) {
  useSyncExternalStore(clockStore.subscribe, clockStore.getSnapshot, clockStore.getSnapshot);
  const displayTime = readDisplayTime();
  const isUrgent =
    urgent === true ||
    (countingDown && displayTime > 0 && (isAddOn ? displayTime <= 60 : displayTime <= 15));
  const label = isAddOn
    ? countingDown
      ? `Add-On Closes In ${formatTime(displayTime)}`
      : 'Add-On: Last Hand'
    : countingDown
      ? `Break: ${formatTime(displayTime)}`
      : 'Break: Waiting';
  return (
    <span
      className={`break-screen__clock-readout${isUrgent ? ' break-screen__mini-badge--urgent' : ''}`}
    >
      <span role="timer" aria-label={label}>
        {isAddOn ? label : countingDown ? formatTime(displayTime) : 'Waiting'}
      </span>
      {countingDown && (
        <progress aria-label="Break Time Remaining" max={breakTotalSeconds} value={displayTime} />
      )}
    </span>
  );
});

/**
 * Isolated 1 Hz leaf for the expanded break countdown + progress bar and
 * one-shot urgency audio/haptic cues (60s eligible add-on, 15s resume).
 */
const BreakCountdownDisplay = React.memo(function BreakCountdownDisplay({
  clockStore,
  readDisplayTime,
  countingDown,
  hasAddOnNotice,
  canPresentAddOnAction,
  breakTotalSeconds,
  cueScopeKey,
  isVisible,
  firedCuesRef,
  suppressStaleCueRef,
}: {
  clockStore: BreakClockStore;
  readDisplayTime: () => number;
  countingDown: boolean;
  hasAddOnNotice: boolean;
  canPresentAddOnAction: boolean;
  breakTotalSeconds: number;
  cueScopeKey: string;
  isVisible: boolean;
  firedCuesRef: React.MutableRefObject<Set<string>>;
  suppressStaleCueRef: React.MutableRefObject<boolean>;
}) {
  useSyncExternalStore(clockStore.subscribe, clockStore.getSnapshot, clockStore.getSnapshot);
  const displayTime = readDisplayTime();
  const prevDisplayTimeRef = useRef<number | null>(null);
  const lastTickWallMsRef = useRef<number>(Date.now());

  const addOnUrgent = canPresentAddOnAction && countingDown && displayTime > 0 && displayTime <= 60;
  const resumeUrgent = countingDown && displayTime > 0 && displayTime <= 15;
  const isUrgent = addOnUrgent || resumeUrgent;

  useEffect(() => {
    const prevTime = prevDisplayTimeRef.current;
    prevDisplayTimeRef.current = displayTime;
    const nowWall = Date.now();
    const wallGapMs = nowWall - lastTickWallMsRef.current;
    lastTickWallMsRef.current = nowWall;

    if (!isVisible || !countingDown || displayTime <= 0) return;
    if (typeof document !== 'undefined' && document.hidden) return;

    const addOnKey = `${cueScopeKey}:addon60`;
    const resumeKey = `${cueScopeKey}:resume15`;
    const wokeFromSuspend = suppressStaleCueRef.current || wallGapMs > 3_000;
    suppressStaleCueRef.current = false;

    // On wake after phone lock / background suspend (e.g. locked at 4:00,
    // unlocked at 0:05), evaluate stale <10s suppression FIRST so both regular
    // and Add-On breaks stay silent on expired wakes; also suppress surprise
    // chimes on a fresh mount already under 10s (e.g. expanding a minimized card).
    if (
      (wokeFromSuspend && prevTime !== null && prevTime - displayTime > 5 && displayTime < 10) ||
      (prevTime === null && displayTime < 10)
    ) {
      if (addOnUrgent) {
        firedCuesRef.current.add(addOnKey);
        recordBoundedCueKey(firedBreakCues, addOnKey);
      }
      if (resumeUrgent) {
        firedCuesRef.current.add(resumeKey);
        recordBoundedCueKey(firedBreakCues, resumeKey);
      }
      return;
    }
    if (wokeFromSuspend && resumeUrgent && addOnUrgent) {
      firedCuesRef.current.add(addOnKey);
      recordBoundedCueKey(firedBreakCues, addOnKey);
    }

    const reducedMotion = isReducedMotionPreferred();
    // Enforce at-most-one cue per tick, prioritizing the more urgent 15s resume cue.
    if (resumeUrgent && !firedCuesRef.current.has(resumeKey) && !firedBreakCues.has(resumeKey)) {
      firedCuesRef.current.add(resumeKey);
      recordBoundedCueKey(firedBreakCues, resumeKey);
      if (addOnUrgent) {
        firedCuesRef.current.add(addOnKey);
        recordBoundedCueKey(firedBreakCues, addOnKey);
      }
      try {
        if (soundService.isEnabled()) soundService.playTimerWarning();
      } catch {
        /* Audio optional */
      }
      if (!reducedMotion) {
        try {
          haptic.medium();
        } catch {
          /* Haptic optional */
        }
      }
      return;
    }
    if (addOnUrgent && !firedCuesRef.current.has(addOnKey) && !firedBreakCues.has(addOnKey)) {
      firedCuesRef.current.add(addOnKey);
      recordBoundedCueKey(firedBreakCues, addOnKey);
      try {
        if (soundService.isEnabled()) soundService.playTurnAlert();
      } catch {
        /* Audio optional */
      }
      if (!reducedMotion) {
        try {
          haptic.light();
        } catch {
          /* Haptic optional */
        }
      }
    }
  }, [
    isVisible,
    countingDown,
    displayTime,
    addOnUrgent,
    resumeUrgent,
    cueScopeKey,
    firedCuesRef,
    suppressStaleCueRef,
  ]);

  const progressPercent = !countingDown
    ? 100
    : Number.isFinite((displayTime / breakTotalSeconds) * 100)
      ? Math.min(100, Math.max(0, (displayTime / breakTotalSeconds) * 100))
      : 0;

  const timerColor =
    countingDown && displayTime <= 10
      ? 'var(--cobalt-text, #f4f7fb)'
      : isUrgent
        ? 'var(--sd-red, #ff8a93)'
        : 'var(--cobalt-accent, #45adff)';

  return (
    <>
      <span
        className={`break-screen__time ${!countingDown ? 'break-screen__time--waiting' : ''}${isUrgent ? ' break-screen__time--urgent' : ''}`}
        role="timer"
        aria-label={
          countingDown
            ? 'Time Until Play Resumes'
            : hasAddOnNotice
              ? 'Last Hand In Play'
              : 'Waiting For Tables To Finish'
        }
        style={{ color: timerColor }}
      >
        {countingDown ? formatTime(displayTime) : hasAddOnNotice ? 'Last Hand' : 'Waiting'}
      </span>
      <svg className="break-screen__progress" viewBox="0 0 200 4" aria-hidden="true">
        <path className="break-screen__progress-track" d="M0 2 H200" />
        <path
          d="M0 2 H200"
          pathLength="100"
          strokeDasharray={`${progressPercent} 100`}
          style={{ stroke: timerColor }}
        />
      </svg>
    </>
  );
});

// ═══════════════════════════════════════════════════════════════════════════════
// UTILITIES
// ═══════════════════════════════════════════════════════════════════════════════

function formatTime(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, Math.trunc(seconds)) : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

// This is the break summary, outside the felt. Full amounts remain available
// on the value's title; compactChips floors rather than overstating a stack.
function formatStack(amount: number): string {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return '--';
  return compactChips(amount);
}

function safeWholeChips(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;
}

/** The longest figure in a row, for the stylesheet to size the whole row by:
 *  a long number is printed smaller, never broken onto a second line. */
function longestFigure(...figures: string[]): React.CSSProperties {
  return {
    // "BB" is two capitals: as wide as four digits, so it is counted as four.
    '--figure-chars': Math.max(
      1,
      ...figures.map((figure) => figure.length + (figure.endsWith('BB') ? 2 : 0))
    ),
  } as React.CSSProperties;
}

function TournamentBreakBrand() {
  return (
    <span className="break-screen__brand">
      <TournamentCobaltBrand />
      <TournamentCobaltHeaderArt />
    </span>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT
// ═══════════════════════════════════════════════════════════════════════════════

function TournamentBreakScreenImpl({
  isVisible,
  addOnNotice,
  tableAnchorRef,
  showStacksInBB = false,
  breakTimeRemaining,
  phase = 'counting_down',
  heroHandLive = false,
  onAddOn,
  isAddOnSubmitting = false,
  breakEndsAtMs = null,
  tournamentName,
  tournamentId = null,
  heroUserId = null,
  currentLevel: currentLevelProp,
  nextLevel,
  playersRemaining: playersRemainingProp,
  totalPlayers: totalPlayersProp,
  averageStack: averageStackProp,
  topPlayers: topPlayersProp,
  myPlayer: myPlayerProp,
  prizePool: prizePoolProp,
  currency = '',
  tablesFinishing = null,
  extendedForDailyUpdate = false,
  isFinalTable = false,
  breakTitle = null,
  onOpenTournamentLobby,
  onOpenHandHistory,
  isActive = true,
  breakMinimizeToggleSeq = 0,
  autoRebuyEnabled = false,
  autoAddOnEnabled = false,
  bountySummary = null,
  onBreakExpiredSync,
}: TournamentBreakScreenProps) {
  const breakTitleId = useId();
  const hasAddOnNotice = Boolean(addOnNotice);
  const [minimized, setMinimized] = useState(false);
  const [retryingFacts, setRetryingFacts] = useState(false);
  const addOnClickLockRef = useRef(false);
  const [optimisticAddOnSubmitting, setOptimisticAddOnSubmitting] = useState(false);
  const prevAddOnSubmittingRef = useRef(isAddOnSubmitting);
  useEffect(() => {
    if (!isVisible || !hasAddOnNotice) {
      addOnClickLockRef.current = false;
      setOptimisticAddOnSubmitting(false);
    } else if (prevAddOnSubmittingRef.current && !isAddOnSubmitting) {
      addOnClickLockRef.current = false;
      setOptimisticAddOnSubmitting(false);
    }
    prevAddOnSubmittingRef.current = isAddOnSubmitting;
  }, [isVisible, hasAddOnNotice, isAddOnSubmitting]);
  const isAddOnBusy = Boolean(isAddOnSubmitting || optimisticAddOnSubmitting);
  const handleBreakAddOnClick = () => {
    if (!onAddOn || isAddOnBusy || addOnClickLockRef.current) return;
    addOnClickLockRef.current = true;
    setOptimisticAddOnSubmitting(true);
    try {
      const res = onAddOn() as unknown;
      if (res && typeof (res as Promise<unknown>).finally === 'function') {
        void (res as Promise<unknown>).finally(() => {
          addOnClickLockRef.current = false;
          setOptimisticAddOnSubmitting(false);
        });
      } else if (!isAddOnSubmitting) {
        queueMicrotask(() => {
          if (!prevAddOnSubmittingRef.current) {
            addOnClickLockRef.current = false;
            setOptimisticAddOnSubmitting(false);
          }
        });
      }
    } catch (err) {
      addOnClickLockRef.current = false;
      setOptimisticAddOnSubmitting(false);
      throw err;
    }
  };
  const [hydratedAddOnReceipt, setHydratedAddOnReceipt] = useState<{
    tournamentId: string;
    userId: string;
    chips: number;
  } | null>(() => {
    if (!tournamentId || !heroUserId) return null;
    const saved = readResolvedAddOnReceipt(tournamentId, heroUserId);
    return saved ? { tournamentId, userId: heroUserId, chips: saved.chips } : null;
  });
  const [mysteryInventory, setMysteryInventory] = useState<{
    tournamentId: string;
    inventory: MysteryBountyInventory;
  } | null>(null);
  const userToggledRef = useRef<'minimized' | 'expanded' | null>(null);
  const dialogRootRef = useRef<HTMLDivElement | null>(null);
  const minimizedBtnRef = useRef<HTMLButtonElement | null>(null);
  const dialogCloseRef = useRef<HTMLButtonElement | null>(null);
  const firedCuesRef = useRef<Set<string>>(new Set());
  const suppressStaleCueRef = useRef(false);
  const lastToggleSeqRef = useRef(breakMinimizeToggleSeq);
  // Key auto-expand strictly on break identity (not `isVisible`) so multi-table
  // tab switches preserve the player's explicit minimized choice while a new
  // break or add-on window opens expanded.
  const breakInstanceKey = `${tournamentId ?? ''}|${hasAddOnNotice ? 'addon' : 'break'}|${breakEndsAtMs ?? ''}`;
  const lastExpandedBreakKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isVisible) return;
    boostTournamentCobaltArtPriority();
    if (lastExpandedBreakKeyRef.current !== breakInstanceKey) {
      lastExpandedBreakKeyRef.current = breakInstanceKey;
      userToggledRef.current = null;
      setMinimized(false);
    }
  }, [isVisible, breakInstanceKey]);
  useEffect(() => {
    if (!tournamentId || !heroUserId) {
      setHydratedAddOnReceipt(null);
      return;
    }
    const saved = readResolvedAddOnReceipt(tournamentId, heroUserId);
    setHydratedAddOnReceipt(
      saved ? { tournamentId, userId: heroUserId, chips: saved.chips } : null
    );
  }, [tournamentId, heroUserId, isVisible]);
  useEffect(() => {
    if (breakMinimizeToggleSeq === lastToggleSeqRef.current) return;
    lastToggleSeqRef.current = breakMinimizeToggleSeq;
    if (!isActive || !isVisible || hasVisibleModalDialog()) return;
    setMinimized((prev) => {
      const next = !prev;
      userToggledRef.current = next ? 'minimized' : 'expanded';
      return next;
    });
  }, [breakMinimizeToggleSeq, isActive, isVisible]);
  useEffect(() => {
    if (!isVisible || !tournamentId || !bountySummary?.isMysteryBounty) return;
    let cancelled = false;
    void MysteryBountyService.getInventory(tournamentId)
      .then((inventory) => {
        if (!cancelled && inventory) setMysteryInventory({ tournamentId, inventory });
      })
      .catch(() => {
        /* optional mystery bounty break summary */
      });
    return () => {
      cancelled = true;
    };
  }, [isVisible, tournamentId, bountySummary?.isMysteryBounty]);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const sharing = useRef(false);
  const [shareMessage, setShareMessage] = useState('');
  const [shareFallbackUrl, setShareFallbackUrl] = useState('');
  const [addOnFeedFailed, setAddOnFeedFailed] = useState(false);
  useEffect(() => {
    setShareMessage('');
    setShareFallbackUrl('');
    setAddOnFeedFailed(false);
  }, [isVisible, tournamentId, hasAddOnNotice]);
  /* The link carries the sender's club code (2026-11-22), read while the
     break screen is up so the tap goes straight to the share sheet. */
  const shareInviteCode = useTournamentSenderInviteCode({ tournamentId }, heroUserId, isVisible);
  const shareTournament = async () => {
    if (sharing.current) return;
    if (!tournamentId) {
      setShareMessage('Tournament Link Unavailable');
      return;
    }
    sharing.current = true;
    setShareMessage('');
    setShareFallbackUrl('');
    const url = tournamentShareUrl(tournamentId, { inviteCode: shareInviteCode });
    try {
      /* src/lib/share.ts: sheet, then clipboard, then the link itself on
         screen. A sheet that refuses no longer ends the tap. */
      const outcome = await shareLink({
        source: 'TournamentBreakScreen.share',
        title: tournamentName,
        url,
      });
      if (!mountedRef.current) return;
      if (outcome === 'copied') setShareMessage('Tournament Link Copied');
      else if (outcome === 'failed') {
        setShareMessage('Could Not Share Tournament. Copy The Link Below.');
        setShareFallbackUrl(url);
      }
    } finally {
      sharing.current = false;
    }
  };

  const [factsFailed, setFactsFailed] = useState(false);

  /* One owned read at a time; events during a read require a fresh trailing read. */
  const [facts, setFacts] = useState<{
    scope: string;
    currentLevel: number | null;
    blinds: BlindLevel | null;
    prizePool: number;
    playersRemaining: number;
    totalPlayers: number;
    addOnsTaken: number;
    averageStack: number;
    topPlayers: TournamentPlayer[];
    myPlayer?: TournamentPlayer;
    heroIsEntrant: boolean;
    heroAddedOn: boolean;
  } | null>(null);
  const refreshFacts = useRef<(() => void) | null>(null);
  useMasterBusBroadcastChannel({
    channelName:
      isVisible && addOnNotice && tournamentId ? `tournament-purchases:${tournamentId}` : null,
    event: 'purchase_committed',
    private: true,
    onPayload: () => refreshFacts.current?.(),
    onSubscriptionStatus: (status) => {
      if (status === 'SUBSCRIBED') {
        setAddOnFeedFailed(false);
        refreshFacts.current?.();
      }
    },
    onSubscriptionError: () => setAddOnFeedFailed(true),
  });
  const manualRetryFactsRef = useRef<(() => void) | null>(null);
  const factsIdentity = JSON.stringify([tournamentId, heroUserId]);
  const prevFactsIdentityRef = useRef(factsIdentity);
  const factsScope = JSON.stringify([
    tournamentId,
    heroUserId,
    isVisible,
    phase,
    !!addOnNotice,
    breakEndsAtMs,
  ]);
  useEffect(() => {
    if (!isVisible || !tournamentId) return;
    let mounted = true;
    const controller = new AbortController();
    // Preserve loaded standings across `last_hand -> counting_down` transitions
    // for the same tournament+hero; clear immediately only on tournament/hero switch.
    if (prevFactsIdentityRef.current !== factsIdentity) {
      prevFactsIdentityRef.current = factsIdentity;
      setFacts(null);
    }
    setFactsFailed(false);
    let inFlight = false;
    let pending = false;
    const load = async () => {
      if (!mounted) return;
      if (inFlight) {
        pending = true;
        return;
      }
      inFlight = true;
      pending = false;
      try {
        const [tRes, summaryRes] = await Promise.all([
          runWithRequestDeadline(
            (signal) =>
              supabase
                .from('tournaments')
                .select(
                  'current_level, blind_level_state, blind_structure, prize_pool, guaranteed_prize, bounty_pool, total_rake, prize_pool_finalized, current_players, max_players'
                )
                .eq('id', tournamentId)
                .abortSignal(signal)
                .maybeSingle(),
            { signal: controller.signal }
          ),
          readTournamentHudSummary(tournamentId, {
            topN: 5,
            signal: controller.signal,
            maxAgeMs: STANDINGS_TTL_CACHE_MS,
          }),
        ]);
        if (!mounted || summaryRes.aborted || controller.signal.aborted) return;

        // Fast-path (#13b): O(1)-payload aggregate RPC avoids O(N) roster transfer.
        if (!tRes.error && tRes.data && summaryRes.data) {
          const t = (tRes.data ?? {}) as {
            current_level?: number | null;
            blind_level_state?: unknown;
            blind_structure?: unknown;
            prize_pool?: number | string | null;
            guaranteed_prize?: number | string | null;
            bounty_pool?: number | string | null;
            total_rake?: number | string | null;
            prize_pool_finalized?: boolean | null;
            current_players?: number | null;
            max_players?: number | null;
          };
          const index =
            typeof t.current_level === 'number' &&
            Number.isInteger(t.current_level) &&
            t.current_level >= 0
              ? t.current_level
              : null;
          const structure = Array.isArray(t.blind_structure)
            ? t.blind_structure
            : parseJsonCached(t.blind_structure);
          const scheduled = index !== null && Array.isArray(structure) ? structure[index] : null;
          const blinds =
            index === null
              ? null
              : readCommittedTournamentBlinds(
                  index,
                  t.blind_level_state ??
                    (scheduled && !scheduled.isBreak
                      ? {
                          index,
                          small_blind: scheduled.smallBlind ?? scheduled.small_blind,
                          big_blind: scheduled.bigBlind ?? scheduled.big_blind,
                          ante: scheduled.ante ?? 0,
                        }
                      : null)
                );
          const summary = summaryRes.data;
          setFactsFailed(false);
          setFacts({
            scope: factsScope,
            currentLevel: index,
            blinds,
            prizePool: displayTotalPool(
              Number(t.prize_pool) || 0,
              Number(t.guaranteed_prize) || 0,
              Number(t.bounty_pool) || 0,
              Number(t.total_rake) || 0,
              t.prize_pool_finalized === true
            ),
            playersRemaining: summary.active_count,
            totalPlayers: summary.total_count,
            addOnsTaken: summary.add_ons_taken,
            averageStack: summary.active_count > 0 ? Math.trunc(summary.avg_stack) : 0,
            topPlayers: summary.top_players.slice(0, 5).map((p) => ({
              playerId: p.user_id,
              playerName: p.username ?? 'Player',
              stack: p.chips,
              rank: p.rank,
              isCurrentUser: !!heroUserId && p.user_id === heroUserId,
            })),
            myPlayer:
              heroUserId && summary.hero && summary.hero.user_id === heroUserId
                ? {
                    playerId: summary.hero.user_id,
                    playerName: summary.hero.username ?? 'Player',
                    stack: summary.hero.chips,
                    rank: summary.hero.rank,
                    isCurrentUser: true,
                  }
                : undefined,
            heroIsEntrant: !!heroUserId && summary.hero_is_entrant === true,
            heroAddedOn: !!heroUserId && summary.hero_added_on === true,
          });
          return;
        }

        const pRes = await readTournamentStandings(
          tournamentId,
          'id, user_id, username, chips, status, add_on',
          false,
          controller.signal
        );
        // Publish progress even while purchases queue the next read. Reads are
        // serialized; only an obsolete effect owner must discard its answer.
        if (!mounted) return;
        if (tRes.error || pRes.error || !tRes.data || !pRes.data) {
          setFacts(null);
          setFactsFailed(true);
          recordTournamentStandingsReadFailure('break', tournamentId);
          reportError(
            tRes.error ?? pRes.error ?? new Error('Tournament Standings Unavailable'),
            'TournamentBreakScreen.load',
            { tournamentId }
          );
          return;
        }
        const t = (tRes.data ?? {}) as {
          current_level?: number | null;
          blind_level_state?: unknown;
          blind_structure?: unknown;
          prize_pool?: number | string | null;
          guaranteed_prize?: number | string | null;
          bounty_pool?: number | string | null;
          total_rake?: number | string | null;
          prize_pool_finalized?: boolean | null;
          current_players?: number | null;
          max_players?: number | null;
        };
        const active = (
          (pRes.data ?? []) as Array<{
            user_id?: string;
            username?: string | null;
            unlisted?: boolean;
            chips?: number | null;
            status?: string;
          }>
        )
          .filter((r) => r.status === 'playing' || r.status === 'registered')
          .map((r) => ({
            unlisted: r.unlisted,
            playerId: String(r.user_id ?? ''),
            playerName: String(r.username ?? 'Player'),
            stack: Number(r.chips) || 0,
          }));
        const sorted = active.filter((row) => !row.unlisted).sort((a, b) => b.stack - a.stack);
        /* Rank = 1 + players with strictly more chips; ties share the better
           rank, as every tournament lobby counts it. */
        const ranks = tournamentChipRanks(
          active.map((r) => ({ user_id: r.playerId, chips: r.stack }))
        );
        const ranked: TournamentPlayer[] = sorted.map((r) => ({
          ...r,
          rank: ranks.get(r.playerId)!,
          isCurrentUser: !!heroUserId && r.playerId === heroUserId,
        }));
        const totalChips = active.reduce((sum, r) => sum + r.stack, 0);
        const index =
          typeof t.current_level === 'number' &&
          Number.isInteger(t.current_level) &&
          t.current_level >= 0
            ? t.current_level
            : null;
        // Both pauses resume the already committed level, not the next schedule row.
        // Older engines have no snapshot; only their exact advertised index is usable.
        const structure = Array.isArray(t.blind_structure)
          ? t.blind_structure
          : parseJsonCached(t.blind_structure);
        const scheduled = index !== null && Array.isArray(structure) ? structure[index] : null;
        const blinds =
          index === null
            ? null
            : readCommittedTournamentBlinds(
                index,
                t.blind_level_state ??
                  (scheduled && !scheduled.isBreak
                    ? {
                        index,
                        small_blind: scheduled.smallBlind ?? scheduled.small_blind,
                        big_blind: scheduled.bigBlind ?? scheduled.big_blind,
                        ante: scheduled.ante ?? 0,
                      }
                    : null)
              );
        setFactsFailed(false);
        setFacts({
          scope: factsScope,
          currentLevel: index,
          blinds,
          // A guarantee moves no chips until registration closes (Dan,
          // 2026-11-04), and the pool is what the field has paid net of
          // rake, places plus bounties (Dan, 2026-11-06). A break during
          // late registration shows that collected figure, never the
          // guarantee as the pool; once finalized the stored pool already
          // holds any funded overlay.
          prizePool: displayTotalPool(
            Number(t.prize_pool) || 0,
            Number(t.guaranteed_prize) || 0,
            Number(t.bounty_pool) || 0,
            Number(t.total_rake) || 0,
            t.prize_pool_finalized === true
          ),
          playersRemaining: active.length,
          totalPlayers: pRes.data.length,
          addOnsTaken: new Set(
            pRes.data.filter((row) => row.add_on === true).map((row) => String(row.user_id))
          ).size,
          averageStack: active.length ? Math.trunc(totalChips / active.length) : 0,
          topPlayers: ranked.slice(0, 5),
          myPlayer: ranked.find((r) => r.isCurrentUser),
          /* "Your VPIP" belongs to the viewer's own seat in THIS event (Dan
             2026-11-05). A rail watcher, or an owner watching another
             account's table, has no hands here, so the card never labels an
             empty sample as theirs. Any entrant row counts, whatever its
             status, so a player between tables still sees their number. */
          heroIsEntrant:
            !!heroUserId &&
            (pRes.data as Array<{ user_id?: string }>).some(
              (r) => String(r.user_id ?? '') === heroUserId
            ),
          heroAddedOn:
            !!heroUserId &&
            (pRes.data as Array<{ user_id?: string; add_on?: boolean | null }>).some(
              (r) => String(r.user_id ?? '') === heroUserId && r.add_on === true
            ),
        });
      } catch (err) {
        if (mounted && !pending) {
          setFacts(null);
          setFactsFailed(true);
          recordTournamentStandingsReadFailure('break', tournamentId);
          reportError(err, 'TournamentBreakScreen.load', { tournamentId });
        }
      } finally {
        inFlight = false;
        setRetryingFacts(false);
        if (mounted && pending) void load();
      }
    };
    let jitterTimer: ReturnType<typeof setTimeout> | null = null;
    refreshFacts.current = () => {
      if (jitterTimer) {
        clearTimeout(jitterTimer);
        jitterTimer = null;
      }
      invalidateTournamentStandingsCache(tournamentId);
      invalidateTournamentHudSummaryCache(tournamentId);
      void load();
    };
    manualRetryFactsRef.current = () => {
      if (jitterTimer) {
        clearTimeout(jitterTimer);
        jitterTimer = null;
      }
      invalidateTournamentStandingsCache(tournamentId);
      invalidateTournamentHudSummaryCache(tournamentId);
      setRetryingFacts(true);
      void load();
    };
    const stop = subscribeTournamentStandings(
      tournamentId,
      () => {
        if (jitterTimer) {
          clearTimeout(jitterTimer);
          jitterTimer = null;
        }
        invalidateTournamentStandingsCache(tournamentId);
        invalidateTournamentHudSummaryCache(tournamentId);
        void load();
      },
      {
        minIntervalMs: 5_000,
      }
    );
    const onOnline = () => {
      if (!mounted) return;
      if (jitterTimer) {
        clearTimeout(jitterTimer);
        jitterTimer = null;
      }
      invalidateTournamentStandingsCache(tournamentId);
      invalidateTournamentHudSummaryCache(tournamentId);
      void load();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onOnline);
    }
    const alreadyWarm =
      hasWarmTournamentHudSummaryCache(tournamentId, 5) ||
      hasWarmTournamentStandingsCache(
        tournamentId,
        'id, user_id, username, chips, status, add_on',
        false
      );
    const jitterMs = alreadyWarm ? 0 : pickBreakEntryStandingsJitterMs();
    if (jitterMs > 0) {
      jitterTimer = setTimeout(() => {
        jitterTimer = null;
        void load();
      }, jitterMs);
    } else {
      void load();
    }
    return () => {
      mounted = false;
      refreshFacts.current = null;
      manualRetryFactsRef.current = null;
      if (jitterTimer) {
        clearTimeout(jitterTimer);
        jitterTimer = null;
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
      }
      controller.abort();
      stop();
    };
  }, [isVisible, tournamentId, heroUserId, phase, factsScope, factsIdentity]);

  const currentFacts = facts?.scope === factsScope ? facts : null;
  const currentLevel = tournamentId ? currentFacts?.currentLevel : currentLevelProp;
  const explicitIndex = currentLevelProp ?? (nextLevel ? nextLevel.level - 1 : -1);
  const resumedBlinds = tournamentId
    ? currentFacts?.blinds
    : readCommittedTournamentBlinds(
        explicitIndex,
        nextLevel
          ? {
              index: explicitIndex,
              small_blind: nextLevel.smallBlind,
              big_blind: nextLevel.bigBlind,
              ante: nextLevel.ante ?? 0,
            }
          : null
      );
  const bigBlind = resumedBlinds?.bigBlind;
  const knownBigBlind = typeof bigBlind === 'number' && Number.isFinite(bigBlind) && bigBlind > 0;
  const rawPlayersRemaining = playersRemainingProp ?? currentFacts?.playersRemaining ?? 0;
  const playersRemaining = safeWholeChips(rawPlayersRemaining);
  const rawTotalPlayers = totalPlayersProp ?? currentFacts?.totalPlayers ?? playersRemaining;
  const totalPlayers = safeWholeChips(rawTotalPlayers);
  // An average stack is whole chips whoever supplies it (Dan 2026-11-14).
  const rawAverageStack = averageStackProp ?? currentFacts?.averageStack ?? 0;
  const averageStack = Math.trunc(
    Number.isFinite(rawAverageStack) && rawAverageStack >= 0 ? rawAverageStack : 0
  );
  const topPlayers = topPlayersProp ?? currentFacts?.topPlayers ?? [];
  const myPlayer = myPlayerProp ?? currentFacts?.myPlayer;
  const rawPrizePool = prizePoolProp ?? currentFacts?.prizePool ?? 0;
  const prizePool = wholePrizePool(rawPrizePool);
  /* A stack in the table's own unit, and the same stack in the other one for the
     line under it. Blinds, the prize pool and add-on chips are never stacks. */
  const stacksInBB = showStacksInBB && knownBigBlind;
  const stackFigure = (chips: number) =>
    (stacksInBB && formatBigBlinds(chips, bigBlind)) || formatStack(chips);
  const otherStackFigure = (chips: number) =>
    stacksInBB ? `${formatStack(chips)} Chips` : (formatBigBlinds(chips, bigBlind) ?? 'N/A');
  const myPlayerStack =
    myPlayer && typeof myPlayer.stack === 'number' && Number.isFinite(myPlayer.stack)
      ? Math.max(0, Math.trunc(myPlayer.stack))
      : null;
  const factsPending = Boolean(tournamentId) && currentFacts === null;
  const unknownValue = factsFailed ? 'N/A' : '...';
  /* Every figure the card prints, spelled once: the row is sized by the
     longest of them, so no number is ever broken onto a second line. */
  const statFigures = [
    factsPending && playersRemainingProp === undefined ? unknownValue : String(playersRemaining),
    factsPending && averageStackProp === undefined ? unknownValue : stackFigure(averageStack),
    factsPending && prizePoolProp === undefined ? unknownValue : formatStack(prizePool),
  ];
  const blindFigure = resumedBlinds
    ? `${formatStack(resumedBlinds.smallBlind)} / ${formatStack(resumedBlinds.bigBlind)}`
    : factsPending && !factsFailed
      ? '...'
      : 'N/A';
  /* THE TALLY FOLLOWS THE PLAYER OFF THE CARD (Dan 2026-11-11): "IT SHOULD BE
     DISPLAYING THE REAL TIME TALLY OF ADD ONS ON THE TABLE IF YOU CLOSE THE
     POP UP." The purchase feed and standings reads above stay live while the
     card is minimized, so the small on-table presentations show the same
     number as the full card, updating as purchases commit. */
  const addOnsTakenDisplay = currentFacts
    ? currentFacts.addOnsTaken.toLocaleString('en-US')
    : unknownValue;
  const addOnFigures = addOnNotice
    ? [
        Number.isFinite(addOnNotice.cost) ? addOnNotice.cost.toLocaleString('en-US') : '--',
        formatStack(addOnNotice.chips),
        addOnsTakenDisplay,
      ]
    : [];
  const countingDown = phase === 'counting_down';
  const safeBreakTimeRemaining =
    typeof breakTimeRemaining === 'number' && Number.isFinite(breakTimeRemaining)
      ? Math.max(0, breakTimeRemaining)
      : 0;
  const hasValidEndTime =
    typeof breakEndsAtMs === 'number' && Number.isFinite(breakEndsAtMs) && breakEndsAtMs > 0;
  // Seed a wall-clock fallback deadline once per relative countdown entry so
  // `last_hand -> counting_down` never flashes a stale 0s unmount frame and
  // tab hide/restore subtracts real elapsed time instead of resetting.
  const fallbackKey = `${tournamentId ?? ''}|${hasAddOnNotice ? 'addon' : 'break'}|${safeBreakTimeRemaining}`;
  const fallbackEndMsRef = useRef<{ key: string; endsAtMs: number } | null>(null);
  if (!countingDown || hasValidEndTime) {
    fallbackEndMsRef.current = null;
  } else if (
    isVisible &&
    (fallbackEndMsRef.current === null || fallbackEndMsRef.current.key !== fallbackKey)
  ) {
    fallbackEndMsRef.current = {
      key: fallbackKey,
      endsAtMs: serverNow() + safeBreakTimeRemaining * 1000,
    };
  }
  const clockStoreRef = useRef<BreakClockStore | null>(null);
  if (!clockStoreRef.current) clockStoreRef.current = createBreakClockStore();
  const readDisplayTime = () =>
    !countingDown
      ? 0
      : hasValidEndTime
        ? Math.max(0, Math.round((breakEndsAtMs - serverNow()) / 1000))
        : fallbackEndMsRef.current !== null
          ? Math.max(0, Math.round((fallbackEndMsRef.current.endsAtMs - serverNow()) / 1000))
          : 0;
  const readDisplayTimeRef = useRef(readDisplayTime);
  readDisplayTimeRef.current = readDisplayTime;

  const initialDisplayTime = readDisplayTime();
  const isExpiredNow = countingDown && initialDisplayTime <= 0;
  const [, setExpiryEpoch] = useState(0);
  const expiredRef = useRef(isExpiredNow);
  expiredRef.current = isExpiredNow;

  useEffect(() => {
    if (isVisible && countingDown) recordClockSkewSample('break');
  }, [isVisible, countingDown]);

  /**
   * Tick against the wall clock, not by subtracting one.
   *
   * 1 Hz ticks notify only the leaf countdown/badge subscribers so the Cobalt
   * 9-slice frames, stats grid, leaders and VPIP meter stay idle; the parent
   * only re-renders when the break actually expires.
   */
  useEffect(() => {
    if (!isVisible || !countingDown) return;
    const bump = () => {
      const nextExpired = readDisplayTimeRef.current() <= 0;
      if (nextExpired !== expiredRef.current) {
        expiredRef.current = nextExpired;
        setExpiryEpoch((n) => (n + 1) % 1000000);
      } else {
        clockStoreRef.current?.notify();
      }
    };
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      bump();
    }, 1000);

    const onVisible = () => {
      if (!document.hidden) {
        suppressStaleCueRef.current = true;
        bump();
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [isVisible, countingDown, hasValidEndTime, breakEndsAtMs, safeBreakTimeRemaining]);

  const dialogOpen = isVisible && !isExpiredNow && !(!countingDown && heroHandLive) && !minimized;

  useEffect(() => {
    if (!dialogOpen || !isActive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // Do not dismiss the break screen underneath a visible modal dialog
      // (e.g. AddOnModal, HandHistoryPanel, or an open TournamentLobbyModal).
      if (hasVisibleModalDialog()) return;
      event.preventDefault();
      userToggledRef.current = 'minimized';
      setMinimized(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dialogOpen, isActive]);

  const prevMinimizedRef = useRef(minimized);
  useEffect(() => {
    const wasMinimized = prevMinimizedRef.current;
    prevMinimizedRef.current = minimized;
    if (!isActive || !isVisible || isExpiredNow || (!countingDown && heroHandLive)) return;
    if (hasVisibleModalDialog()) return;
    if (isFocusInsideOtherTableOrInput(dialogRootRef.current)) return;
    if (minimized && !wasMinimized) {
      userToggledRef.current = null;
      minimizedBtnRef.current?.focus();
    } else if (!minimized && wasMinimized && userToggledRef.current === 'expanded') {
      userToggledRef.current = null;
      dialogCloseRef.current?.focus();
    }
  }, [isActive, isVisible, minimized, countingDown, isExpiredNow, heroHandLive]);

  const minimizeScreen = () => {
    userToggledRef.current = 'minimized';
    setMinimized(true);
  };
  const expandScreen = () => {
    userToggledRef.current = 'expanded';
    setMinimized(false);
  };

  /**
   * The ring and the bar are a fraction of THIS BREAK, not of the next blind
   * level.
   */
  const breakTotalSeconds = useMemo(() => {
    const seeded = Math.max(0, Math.round(safeBreakTimeRemaining));
    return seeded > 0 ? seeded : 300;
  }, [safeBreakTimeRemaining]);

  const matchingHydratedReceipt =
    hydratedAddOnReceipt &&
    hydratedAddOnReceipt.tournamentId === tournamentId &&
    hydratedAddOnReceipt.userId === heroUserId
      ? hydratedAddOnReceipt
      : null;

  // Reconcile optimistic hard-refresh receipt against authoritative server facts.
  useEffect(() => {
    if (!currentFacts || !tournamentId || !heroUserId) return;
    if (currentFacts.heroIsEntrant && !currentFacts.heroAddedOn && matchingHydratedReceipt) {
      clearResolvedAddOnReceipt(tournamentId, heroUserId);
      setHydratedAddOnReceipt(null);
    }
  }, [currentFacts, tournamentId, heroUserId, matchingHydratedReceipt]);

  const heroAddedOn =
    currentFacts !== null ? currentFacts.heroAddedOn === true : matchingHydratedReceipt !== null;
  const heroIsRailSpectator =
    Boolean(heroUserId) &&
    currentFacts !== null &&
    currentFacts.playersRemaining > 0 &&
    !currentFacts.heroIsEntrant;
  const canPresentAddOnAction = Boolean(
    addOnNotice && onAddOn && !heroAddedOn && !heroIsRailSpectator
  );
  const ctaShownKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isVisible || !countingDown || !canPresentAddOnAction || isExpiredNow) return;
    const key = `${tournamentId ?? ''}|${breakEndsAtMs ?? fallbackEndMsRef.current?.endsAtMs ?? 0}`;
    if (ctaShownKeyRef.current === key || recordedCtaShownKeys.has(key)) return;
    ctaShownKeyRef.current = key;
    recordBoundedCueKey(recordedCtaShownKeys, key);
    recordAddOnFunnelEvent('cta_shown', {
      tournamentId: tournamentId ?? null,
      arenaAsset: addOnNotice?.asset ?? null,
    });
  }, [
    isVisible,
    countingDown,
    canPresentAddOnAction,
    isExpiredNow,
    tournamentId,
    breakEndsAtMs,
    addOnNotice?.asset,
  ]);

  const breakArt = addOnNotice ? 'addon' : extendedForDailyUpdate ? 'extended' : 'clock';
  const resolvedBreakTitle = breakConsoleTitle(!!addOnNotice, extendedForDailyUpdate, {
    isFinalTable,
    breakTitle,
  });
  const cueScopeKey = `${tournamentId ?? ''}|${hasAddOnNotice ? 'addon' : 'break'}|${
    hasValidEndTime ? breakEndsAtMs : (fallbackEndMsRef.current?.endsAtMs ?? safeBreakTimeRemaining)
  }`;

  const onBreakExpiredSyncRef = useRef(onBreakExpiredSync);
  onBreakExpiredSyncRef.current = onBreakExpiredSync;

  useEffect(() => {
    if (!isVisible || !countingDown || !isExpiredNow) return;
    const timer = setTimeout(() => {
      onBreakExpiredSyncRef.current?.();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent(BREAK_EXPIRED_RESYNC_EVENT, {
            detail: { source: 'tournament-break-screen', tournamentId },
          })
        );
      }
    }, TOURNAMENT_BREAK_EXPIRED_RECOVERY_MS);
    return () => clearTimeout(timer);
  }, [isVisible, countingDown, isExpiredNow, tournamentId]);

  // Expiry retires this presentation only. The engine still owns all play
  // and pause authority, including a delayed resume.
  if (!isVisible || isExpiredNow) return null;

  /* THE FULL CARD NEVER COVERS THIS TABLE'S OWN LIVE HAND (Dan 2026-11-01).
     While the last-hand window is open and THIS table is still playing, the
     only presentation is a small corner pill saying the break (or the add-on
     period) starts when every table finishes its current hand. The full card
     appears the moment this table's hand completes, while it waits for the
     rest of the field. */
  if (!countingDown && heroHandLive) {
    const tableAnchor = tableAnchorRef?.current;
    const notice = (
      <div
        className={`break-screen__minimized tournament-cobalt break-screen__minimized--notice${tableAnchor ? ' break-screen__minimized--on-table' : ''}`}
        role="status"
        data-break-art={addOnNotice ? 'addon' : 'hand'}
      >
        <TournamentCobaltFrame variant="break" />
        <span className="break-screen__mini-face">
          <TournamentBreakBrand />
          <span className="break-screen__mini-badge">
            {addOnNotice ? 'Add-On Period' : 'Tournament Break'}
          </span>
          <span className="break-screen__mini-state">
            Will Start When All Tables Finish Their Current Hand
          </span>
          {addOnNotice && (
            <span className="break-screen__mini-tally" aria-live="polite" aria-atomic="true">
              Add-Ons Taken: <strong>{addOnsTakenDisplay}</strong>
            </span>
          )}
        </span>
      </div>
    );
    return tableAnchor ? createPortal(notice, tableAnchor) : notice;
  }

  // A real button keeps the clock reachable by keyboard as well as touch.
  if (minimized) {
    const tableAnchor = tableAnchorRef?.current;
    const button = (
      <button
        ref={minimizedBtnRef}
        type="button"
        className={`break-screen__minimized tournament-cobalt break-screen__clock-card${addOnNotice ? ' break-screen__minimized--addon' : ''}${tableAnchor ? ' break-screen__minimized--on-table' : ''}`}
        data-break-art={breakArt}
        onClick={expandScreen}
        aria-label="Open Break Screen"
      >
        <span className="break-screen__clock-title" title={resolvedBreakTitle}>
          {addOnNotice ? 'Add-On Break' : resolvedBreakTitle}
        </span>
        <BreakMiniBadge
          clockStore={clockStoreRef.current!}
          readDisplayTime={() => readDisplayTimeRef.current()}
          countingDown={countingDown}
          isAddOn={!!addOnNotice}
          breakTotalSeconds={breakTotalSeconds}
        />
        {addOnNotice ? (
          <>
            <span className="break-screen__mini-state">
              {heroAddedOn
                ? 'Add-On Confirmed'
                : countingDown
                  ? 'All Tables Paused'
                  : 'Finishing Hands'}
            </span>
            <span className="break-screen__mini-tally" aria-live="polite" aria-atomic="true">
              Add-Ons Taken: <strong>{addOnsTakenDisplay}</strong>
            </span>
          </>
        ) : (
          (!countingDown || extendedForDailyUpdate) && (
            <span className="break-screen__mini-state">
              {breakMiniState(countingDown, extendedForDailyUpdate, tablesFinishing)}
            </span>
          )
        )}
        <span className="break-screen__mini-open">Open Break Details</span>
      </button>
    );
    /* THE ADD-ON IS NEVER UNREACHABLE (Dan 2026-11-02): "DURING THE ADD ON
       PERIOD, IT GIVES YOU TWO SCREENS TO 'ADD ON' BUT IF YOU CLOSE THEM BOTH
       THERE IS NO WAY TO 'ADD ON'. IT SHOULD BE ON THE TABLE AT THE BOTTOM OF
       THE TIMER." While the add-on period is counting down, the minimized
       clock carries an Add On button directly beneath it. It opens the same
       confirmed, price-bound offer modal as the break card's button. */
    if (canPresentAddOnAction && countingDown) {
      const stack = (
        <div
          className={`break-screen__minimized-stack tournament-cobalt${tableAnchor ? ' break-screen__minimized-stack--on-table' : ''}`}
        >
          {button}
          <button
            type="button"
            className="break-screen__addon-btn break-screen__mini-addon-btn"
            onClick={handleBreakAddOnClick}
            disabled={isAddOnBusy}
            aria-busy={isAddOnBusy || undefined}
          >
            <TournamentCobaltFrame variant="silver" />
            {isAddOnBusy ? 'Opening...' : 'Add On'}
          </button>
        </div>
      );
      return tableAnchor ? createPortal(stack, tableAnchor) : stack;
    }
    return tableAnchor ? createPortal(button, tableAnchor) : button;
  }

  return (
    <div
      ref={dialogRootRef}
      className="break-screen tournament-cobalt"
      role="dialog"
      data-popup-chassis="none"
      data-break-art={breakArt}
      aria-modal="false"
      aria-labelledby={breakTitleId}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && isActive && !hasVisibleModalDialog()) {
          event.stopPropagation();
          minimizeScreen();
        }
      }}
    >
      <div className="break-screen__frame">
        <TournamentCobaltFrame variant="break" />
        <div className="break-screen__content">
          <TournamentBreakBrand />
          <button
            ref={dialogCloseRef}
            type="button"
            className="break-screen__close"
            aria-label="Close"
            onClick={() => setMinimized(true)}
          >
            <span className="break-screen__close-fallback" aria-hidden="true">
              ×
            </span>
            <TournamentCobaltCloseArt />
          </button>
          <header className="break-screen__header">
            <h1 id={breakTitleId} className="break-screen__title">
              {resolvedBreakTitle}
            </h1>
            <button
              type="button"
              className="break-screen__share"
              aria-label={hasShareSheet() ? 'Share Tournament' : 'Copy Tournament Link'}
              onClick={shareTournament}
            >
              {shareButtonLabel()}
            </button>
          </header>
          <div className="break-screen__body">
            {shareMessage && (
              <p className="break-screen__share-message" role="alert">
                {shareMessage}
                {shareFallbackUrl && (
                  <span className="break-screen__share-link">{shareFallbackUrl}</span>
                )}
              </p>
            )}
            <p className="break-screen__event">{titleCase(tournamentName)}</p>

            <div className="break-screen__resumption">
              <div className="break-screen__timer-container">
                <span className="break-screen__time-label">
                  {/* "Last Hand" is the ADD-ON's word (Dan 2026-11-01): it names
                    the one hand left before the add-on period, after re-entry
                    has closed. A plain break's waiting card shows only once
                    THIS table's hand is done (heroHandLive gates it above), so
                    it is waiting on the field, not finishing a hand. */}
                  {addOnNotice
                    ? countingDown
                      ? 'Add-On Closes In'
                      : 'Finishing Current Hands'
                    : countingDown
                      ? breakCountdownLabel(extendedForDailyUpdate)
                      : breakWaitingLabel(tablesFinishing)}
                </span>
                <BreakCountdownDisplay
                  clockStore={clockStoreRef.current!}
                  readDisplayTime={() => readDisplayTimeRef.current()}
                  countingDown={countingDown}
                  hasAddOnNotice={!!addOnNotice}
                  canPresentAddOnAction={canPresentAddOnAction}
                  breakTotalSeconds={breakTotalSeconds}
                  cueScopeKey={cueScopeKey}
                  isVisible={isVisible}
                  firedCuesRef={firedCuesRef}
                  suppressStaleCueRef={suppressStaleCueRef}
                />
              </div>
              <div className="break-screen__next-level">
                <span className="break-screen__section-title">
                  Next: Level{' '}
                  {currentLevel == null
                    ? factsPending && !factsFailed
                      ? '...'
                      : 'N/A'
                    : currentLevel + 1}
                </span>
                <span
                  className="break-screen__blind-value"
                  style={longestFigure(blindFigure)}
                  title={
                    resumedBlinds
                      ? `${resumedBlinds.smallBlind.toLocaleString('en-US')} / ${resumedBlinds.bigBlind.toLocaleString('en-US')}`
                      : undefined
                  }
                >
                  {blindFigure}
                </span>
                {resumedBlinds &&
                typeof resumedBlinds.ante === 'number' &&
                Number.isFinite(resumedBlinds.ante) &&
                resumedBlinds.ante > 0 ? (
                  <span className="break-screen__ante">
                    {resumedBlinds.ante === resumedBlinds.bigBlind ? 'BBA' : 'Ante'}{' '}
                    <strong>{formatStack(resumedBlinds.ante)}</strong>
                  </span>
                ) : null}
              </div>
            </div>
            {addOnNotice && (
              <div
                className="break-screen__stats break-screen__stats--addon"
                style={longestFigure(...addOnFigures)}
                aria-label="Add-On Details"
              >
                <div className="break-screen__stat">
                  <span className="break-screen__stat-label">Add-On Cost</span>
                  <span className="break-screen__stat-value">
                    <span>
                      {Number.isFinite(addOnNotice.cost)
                        ? addOnNotice.cost.toLocaleString('en-US')
                        : '--'}
                    </span>
                    {addOnNotice.asset && (
                      <span className="break-screen__cost-unit">
                        {' '}
                        {addOnNotice.asset === 'diamonds'
                          ? addOnNotice.cost === 1
                            ? 'Diamond'
                            : 'Diamonds'
                          : addOnNotice.cost === 1
                            ? 'Chip'
                            : 'Chips'}
                      </span>
                    )}
                  </span>
                  {!addOnNotice.asset && <span className="break-screen__stat-sub">Total Cost</span>}
                </div>
                <div className="break-screen__stat">
                  <span className="break-screen__stat-label">Chips Received</span>
                  <span
                    className="break-screen__stat-value"
                    title={
                      Number.isFinite(addOnNotice.chips)
                        ? Math.trunc(addOnNotice.chips).toLocaleString('en-US')
                        : undefined
                    }
                  >
                    {formatStack(addOnNotice.chips)}
                  </span>
                </div>
                <div className="break-screen__stat" aria-live="polite" aria-atomic="true">
                  <span className="break-screen__stat-label">Add-Ons Taken</span>
                  <span className="break-screen__stat-value" aria-label="Players Who Took Add-On">
                    {currentFacts ? currentFacts.addOnsTaken.toLocaleString('en-US') : unknownValue}
                  </span>
                  {addOnFeedFailed && (
                    <span className="break-screen__stat-sub">Live Updates Unavailable</span>
                  )}
                </div>
              </div>
            )}

            {/* THE ADD ON BUTTON LIVES ON THE CARD (Dan 2026-11-01): "WHERE IS
              THE ACTUAL 'ADD ON BUTTON' ON THE CARD?! THERE IS NO WAY TO
              ACTUALLY ADD ON." It opens the same confirmed, price-bound offer
              modal the persisted window uses; it is enabled only while the
              60-second period is running, because the purchase window does not
              exist before every table has parked. */}
            {canPresentAddOnAction && isAddOnBusy && (
              <button
                type="button"
                className="break-screen__addon-btn"
                disabled
                aria-busy="true"
                aria-label="Opening Add-On"
              >
                <TournamentCobaltFrame variant="silver" />
                <span>{'Opening Add-On...'}</span>
              </button>
            )}
            {canPresentAddOnAction && !isAddOnBusy && (
              <button
                type="button"
                className="break-screen__addon-btn"
                onClick={handleBreakAddOnClick}
                disabled={!countingDown}
                aria-label={countingDown ? 'Add On Now' : 'Add-On Opens When Every Table Finishes'}
              >
                <TournamentCobaltFrame variant="silver" />
                <span>{countingDown ? 'Add On Now' : 'Waiting For All Tables'}</span>
              </button>
            )}
            {addOnNotice && !canPresentAddOnAction && (
              <div
                className={`break-screen__waiting${heroAddedOn ? ' break-screen__waiting--confirmed' : ''}`}
                role={heroAddedOn ? 'status' : undefined}
              >
                <TournamentCobaltFrame variant="silver" />
                <span>
                  {heroAddedOn
                    ? formatAddOnConfirmedLabel(addOnNotice.chips || matchingHydratedReceipt?.chips)
                    : countingDown
                      ? 'All Tables Paused'
                      : 'Waiting For All Tables'}
                </span>
              </div>
            )}
            {!heroIsRailSpectator && (autoAddOnEnabled || autoRebuyEnabled) && (
              <div className="break-screen__auto-badges" role="status">
                {autoAddOnEnabled && (
                  <span className="break-screen__auto-badge">Auto Add-On On</span>
                )}
                {autoRebuyEnabled && (
                  <span className="break-screen__auto-badge">Auto Rebuy On</span>
                )}
              </div>
            )}
            {!addOnNotice && (
              <button type="button" className="break-screen__view-table" onClick={minimizeScreen}>
                <TournamentCobaltFrame variant="silver" />
                View Table
              </button>
            )}
            {(onOpenTournamentLobby || onOpenHandHistory) && (
              <div className="break-screen__quick-links" role="group" aria-label="Tournament Tools">
                {onOpenTournamentLobby && (
                  <>
                    <button
                      type="button"
                      className="break-screen__quick-link"
                      onClick={() => onOpenTournamentLobby('rewards')}
                    >
                      Payouts
                    </button>
                    <button
                      type="button"
                      className="break-screen__quick-link"
                      onClick={() => onOpenTournamentLobby('ranking')}
                    >
                      Standings
                    </button>
                    <button
                      type="button"
                      className="break-screen__quick-link"
                      onClick={() => onOpenTournamentLobby('blinds')}
                    >
                      Blinds
                    </button>
                  </>
                )}
                {onOpenHandHistory && (
                  <button
                    type="button"
                    className="break-screen__quick-link"
                    onClick={onOpenHandHistory}
                  >
                    Hand History
                  </button>
                )}
              </div>
            )}

            <p className="break-screen__resume-note" role="status">
              {!countingDown
                ? addOnNotice
                  ? 'The Add-On Starts When All Tables Finish'
                  : 'Break Starts When Every Table Finishes'
                : 'Play Resumes Automatically'}
            </p>

            <div className="break-screen__stats" style={longestFigure(...statFigures)}>
              <div className="break-screen__stat">
                <span className="break-screen__stat-label">Players</span>
                <span className="break-screen__stat-value">{statFigures[0]}</span>
              </div>
              <div className="break-screen__stat">
                <span className="break-screen__stat-label">Avg Stack</span>
                <span
                  className="break-screen__stat-value"
                  title={
                    factsPending && averageStackProp === undefined
                      ? undefined
                      : averageStack.toLocaleString('en-US')
                  }
                >
                  {statFigures[1]}
                </span>
              </div>
              <div className="break-screen__stat">
                <span className="break-screen__stat-label">Prize Pool</span>
                <span
                  className="break-screen__stat-value"
                  title={
                    factsPending && prizePoolProp === undefined
                      ? undefined
                      : prizePool.toLocaleString('en-US')
                  }
                >
                  {statFigures[2]}
                </span>
              </div>
            </div>

            {myPlayer && (
              <div className="break-screen__my-position" role="group" aria-label="Your Status">
                <TournamentCobaltFrame variant="status" />
                <span className="break-screen__my-rank">
                  <span className="break-screen__hero-label">Your Rank</span>#
                  {Number.isFinite(myPlayer.rank) ? Math.trunc(myPlayer.rank) : '--'}
                </span>
                <span
                  className="break-screen__my-stack"
                  title={myPlayerStack !== null ? myPlayerStack.toLocaleString('en-US') : undefined}
                >
                  <span className="break-screen__hero-label">Your Stack</span>
                  {myPlayerStack !== null ? stackFigure(myPlayerStack) : '--'}
                </span>
              </div>
            )}

            <details className="break-screen__details">
              <summary className="break-screen__details-toggle">
                Player Stats &amp; Chip Leaders
              </summary>
              <div className="break-screen__context" aria-label="Tournament Field Details">
                <div>
                  <span className="break-screen__stat-label">Players</span>
                  <span className="break-screen__stat-sub">
                    {factsPending && totalPlayersProp === undefined
                      ? 'Remaining'
                      : `Of ${totalPlayers}`}
                  </span>
                </div>
                <div>
                  <span className="break-screen__stat-label">Avg Stack</span>
                  <span className="break-screen__stat-sub">
                    {factsPending && averageStackProp === undefined
                      ? 'Chips'
                      : otherStackFigure(averageStack)}
                  </span>
                </div>
                <div>
                  <span className="break-screen__stat-label">Prize Pool</span>
                  <span className="break-screen__stat-sub">
                    {currency ? titleCase(currency) + ' Total' : 'Total Chips'}
                  </span>
                </div>
              </div>
              {myPlayer && (
                <div className="break-screen__hero-context">
                  <span className="break-screen__stat-sub">
                    Your Rank: #{Number.isFinite(myPlayer.rank) ? Math.trunc(myPlayer.rank) : '--'}{' '}
                    Of {playersRemaining}
                  </span>
                  <span
                    className="break-screen__stat-sub"
                    aria-label={stacksInBB ? 'Your Stack In Chips' : 'Your Stack In Big Blinds'}
                  >
                    {myPlayerStack !== null ? otherStackFigure(myPlayerStack) : '--'}
                  </span>
                </div>
              )}
              {tournamentId && heroUserId && currentFacts?.heroIsEntrant && (
                <TournamentHourVpip tournamentId={tournamentId} userId={heroUserId} />
              )}
              {(() => {
                const inv =
                  bountySummary?.isMysteryBounty &&
                  mysteryInventory &&
                  mysteryInventory.tournamentId === tournamentId
                    ? mysteryInventory.inventory
                    : null;
                let remainingChests = 0;
                let topRemainingCents = 0;
                if (inv && Array.isArray(inv.tiers)) {
                  for (const tier of inv.tiers) {
                    if (tier.remaining > 0) {
                      remainingChests += tier.remaining;
                      if (tier.amountCents > topRemainingCents) {
                        topRemainingCents = tier.amountCents;
                      }
                    }
                  }
                }
                const unitCents = bountySummary?.unitCents;
                const unitSuffix =
                  typeof unitCents === 'number' ? moneySuffixAtUnit(unitCents) : '';
                const showHeadBounty =
                  Boolean(currentFacts?.heroIsEntrant) &&
                  typeof unitCents === 'number' &&
                  bountySummary?.hideFlatHeadBounty !== true &&
                  (bountySummary?.heroHeadBounty ?? 0) > 0;
                const showBountiesWon =
                  Boolean(currentFacts?.heroIsEntrant) && (bountySummary?.bountiesWon ?? 0) > 0;
                const showBountyEarnings =
                  Boolean(currentFacts?.heroIsEntrant) &&
                  typeof unitCents === 'number' &&
                  (bountySummary?.bountyEarnings ?? 0) > 0;
                const hasPersonalBounty = showHeadBounty || showBountiesWon || showBountyEarnings;
                const hasMysterySummary =
                  remainingChests > 0 && topRemainingCents > 0 && typeof unitCents === 'number';
                if (!hasPersonalBounty && !hasMysterySummary) return null;
                return (
                  <div className="break-screen__bounty-summary" aria-label="Bounty Summary">
                    {showHeadBounty && (
                      <span className="break-screen__stat-sub">
                        Your Bounty:{' '}
                        <strong>
                          {formatTournamentBounty(bountySummary!.heroHeadBounty, unitCents!)}
                          {unitSuffix}
                        </strong>
                      </span>
                    )}
                    {showBountiesWon && (
                      <span className="break-screen__stat-sub">
                        Bounties Won: <strong>{bountySummary!.bountiesWon}</strong>
                      </span>
                    )}
                    {showBountyEarnings && (
                      <span className="break-screen__stat-sub">
                        Bounty Earnings:{' '}
                        <strong>
                          {formatTournamentBounty(bountySummary!.bountyEarnings, unitCents!)}
                          {unitSuffix}
                        </strong>
                      </span>
                    )}
                    {hasMysterySummary && (
                      <span className="break-screen__stat-sub">
                        Top Envelope:{' '}
                        <strong>
                          {formatPrizeCentsAtUnit(topRemainingCents, unitCents!)}
                          {unitSuffix}
                        </strong>{' '}
                        ({remainingChests} Left)
                      </span>
                    )}
                  </div>
                );
              })()}

              <section className="break-screen__leaders" aria-label="Chip Leaders">
                <div className="break-screen__leader-heading">
                  <h2 className="break-screen__section-title">Chip Leaders</h2>
                  <span className="break-screen__stat-sub">
                    {stacksInBB ? 'Big Blinds' : 'Chips'}
                  </span>
                </div>
                <ol className="break-screen__leader-list">
                  {topPlayers.length > 0 ? (
                    topPlayers.slice(0, 5).map((player) => (
                      <li
                        key={player.playerId}
                        className={`break-screen__leader ${player.isCurrentUser ? 'break-screen__leader--me' : ''}`}
                      >
                        <span className="break-screen__leader-rank">{player.rank}</span>
                        <span className="break-screen__leader-player">
                          {player.avatar ? (
                            <img
                              className="break-screen__leader-avatar"
                              src={player.avatar}
                              alt=""
                              loading="lazy"
                            />
                          ) : null}
                          <span className="break-screen__leader-name">{player.playerName}</span>
                          {player.isCurrentUser && <span className="break-screen__you">You</span>}
                        </span>
                        <span
                          className="break-screen__leader-stack"
                          title={
                            Number.isFinite(player.stack)
                              ? Math.trunc(player.stack).toLocaleString('en-US')
                              : undefined
                          }
                        >
                          {Number.isFinite(player.stack)
                            ? stackFigure(Math.trunc(player.stack))
                            : '--'}
                        </span>
                      </li>
                    ))
                  ) : (
                    <li className="break-screen__leaders-empty" role="status">
                      {factsFailed ? (
                        <span className="break-screen__leaders-error">
                          <span>Standings Unavailable</span>
                          <button
                            type="button"
                            className="break-screen__retry-btn"
                            onClick={() => manualRetryFactsRef.current?.()}
                            disabled={retryingFacts}
                          >
                            {retryingFacts ? 'Retrying...' : 'Retry'}
                          </button>
                        </span>
                      ) : factsPending ? (
                        'Loading Standings'
                      ) : (
                        'Standings Update During The Break'
                      )}
                    </li>
                  )}
                </ol>
              </section>
            </details>
          </div>
        </div>
      </div>
    </div>
  );
}

export const TournamentBreakScreen = React.memo(TournamentBreakScreenImpl);
export default TournamentBreakScreen;
