import { displayTotalPool, wholePrizePool } from '../../utils/tournamentPrizeFunding';
import { ADD_ON_BREAK_MS, addOnBreakMs } from '../../../server/src/tournament/addOnBreakLength';
import { LEVEL_HELD_CLOCK_TEXT, levelIsHeld } from './heldLevelClock';
import { readTournamentStandings } from '../../services/readTournamentStandings';
import { STANDINGS_TTL_CACHE_MS } from '../../services/tournamentStandingsCache';
import { maintenanceClockFrozen } from '../../utils/maintenanceLevelClock';
import {
  exactChips,
  formatBigBlinds,
  formatPrizeCentsAtUnit,
  moneySuffixAtUnit,
  cutNumberFormat,
} from '../../utils/format';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  TOURNAMENT HUD — the tournament info dock UNDER the action bar
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The seated player's tournament status: level, blinds, ante, the live
 * countdown to the next level, their rank, players remaining and average stack.
 *
 * WHERE IT LIVES (Dan 2026-10-04, binding): "THE TOURNAMENT INFO BOX MUST NEVER
 * BE DISPLAYED OVER THE TOP LIKE IT CURRENTLY IS. IT SHOULD BE A COLLAPSABLE
 * BOX, UNDER THE 'ACTION BAR' ON THE BOTTOM OF THE PAGE (UNDER FOLD CHECK BET).
 * IN THE UPPER RIGHT HAND CORNER WHERE '36 LEFT' IS SHOULD BE THE LOBBY BUTTON
 * THAT OPENS UP TO THE TOURNAMENT LOBBY PAGE."
 *
 * Until that day this was a bar in the felt's upper-right corner, drawn over
 * the top seats (on a phone it sat on the top two players and the pot clock).
 * It is now a dock pinned to the foot of the page, beneath Fold / Check / Bet,
 * and tapping it collapses it to one line or opens it again. The lobby button
 * is a separate control in the corner the bar used to occupy (TablePage,
 * `.tournament-lobby-corner-btn`). Do not put this box back on the felt.
 *
 * The geometry is in TournamentHUD.css: the felt reserves the current dock
 * height (`--sp-tdock-reserve: var(--sp-tdock-now)`), so only the player's
 * explicit collapse/close preference reclaims table space and lowers the
 * action bar; hand and turn states never resize the table.
 *
 * DESIGN GOALS
 *   • Drop-in: self-fetches by tournamentId. TablePage passes the id and
 *     `hidden` when its table is not the one on screen.
 *   • Server-authoritative: the level and countdown come from the engine-persisted
 *     tournaments.current_level / level_started_at via
 *     tournamentService.getCurrentLevelState(), measured on the ENGINE's clock
 *     (serverNow) rather than this device's. A real break (on_break /
 *     break_ends_at, or the add-on break at the end of the persisted add-on
 *     window) shows its own countdown, because the engine suspends the level
 *     clock for it.
 *
 * ═══════════════════════════════════════════════════════════════════════════════
 *  IT LISTENS, AND CATCHES UP WHEN IT MAY HAVE MISSED SOMETHING (2026-09-22)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * This bar used to re-read the whole tournament row (~95 columns plus the club
 * embed) every 45 seconds, per open table, hidden or not, and again on every
 * elimination anywhere in the field - plus the whole field of player rows on
 * every level. Its failure handling never engaged: getTournament was called
 * without `throwOnError`, so a failed read came back as null, the bar vanished
 * and the failure count reset. And it held its own binding on `t-break-<id>`,
 * which cannot be removed while TablePage still holds the channel, so every
 * remount left one more live listener firing reads.
 *
 * Now:
 *   • EVENTS. TablePage already joins `t-break-<id>` and relays every broadcast
 *     onto MasterBus (tournamentEventBridge). This bar only subscribes to the
 *     bus, and unsubscribes on unmount, on an account or tournament switch and
 *     once the event is over. A level change also arrives from the engine's
 *     table socket (TOURNAMENT_LEVEL_UP); either carrier triggers one read.
 *   • ONE READER. One read in flight plus one trailing, owned by this
 *     (tournament, account, mount). A response for any other owner is
 *     dropped, so a late answer can never paint another account or event.
 *   • A FAILED READ KEEPS THE LAST CONFIRMED ROW. Real failures (a thrown
 *     PostgREST error, or no row) count, report the first two, and retry at
 *     5s, 10s, 20s ... up to five minutes. A success resets the ladder.
 *   • BOUNDED CATCH-UP where the broadcast could have been missed: on mount;
 *     when the shared channel (re)joins; when the tab or the table comes back
 *     on screen; when the engine link reconnects; when a level, break or
 *     start time passes with no event (a few reads, then it stops); and on a
 *     level_up that skips a level.
 *   • A FIVE-MINUTE SAFETY READ, only while the bar is on screen. The
 *     broadcasts carry no sequence number and are never replayed, and a
 *     failed engine broadcast is not retried, so late registration, the
 *     add-on window and the prize pool have no deadline to notice a lost
 *     event by. Five minutes bounds how long one can go unseen.
 *   • LEFT / RANK / AVG read the committed field after every settled hand on
 *     the tournament channel, including hands at other tables. Legacy bust
 *     events retain their trailing read; bubble_burst counts show at once.
 */

import {
  memo,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type TouchEvent,
} from 'react';
import { useAuthUser } from '../../hooks/useAuthUser';
import { useTournamentHandForHand } from '../../hooks/useTournamentHandForHand';
import { tournamentService } from '../../services/TournamentService';
import {
  engineChannelClient,
  type TournamentEngineHudSnapshot,
} from '../../services/EngineStateClient';
import {
  MysteryBountyService,
  type MysteryBountyInventory,
} from '../../services/MysteryBountyService';
import type { Tournament } from '../../types/database.types';
import { masterBus } from '../../core/MasterBus';
import { supabase } from '../../lib/supabase';
import { subscribeTournamentStandings } from '../../services/tournamentStandingsUpdates';
import { readTournamentHudSummary } from '../../services/readTournamentHudSummary';
import { tournamentChipRanks } from '../../utils/tournamentChipRanks';
import { reportError } from '../../utils/errorReporter';
import { serverNow } from '../../utils/serverClock';
import { addOnClockHold } from '../../utils/addOnLevelClock';
import { tournamentPaidPlaces } from '../../lib/tournamentPaidPlaces';
import { isSatelliteEvent } from '../../../server/src/tournament/isSatelliteEvent';
import { isSpinTournament } from '../../lib/payoutStructure';
import { isMysteryBountyTableRow } from '../../utils/mysteryBountyTable';
import { isLastRebuyLevel } from '../../lib/tournamentRebuyNotice';
import {
  recordClockSkewSample,
  recordTournamentStandingsReadFailure,
} from '../../lib/tournamentDiagnostics';
import {
  formatTournamentBounty,
  formatTournamentBreakCountdown,
  formatTournamentPrize,
} from '../../lib/tournamentFormatting';
import { boostTournamentCobaltArtPriority } from '../../lib/preloadTournamentCobaltArt';
import { FitTextPauseContext, useFitText } from '../lobby/game-cards/useFitText';
import './TournamentCobalt.css';
import './TournamentHUD.css';
import { ordinal } from '../../utils/format';
import { lazyWithRetry } from '../../utils/lazyWithRetry';
import { placeLadder } from './placeLadder';
import type { LadderFact, LadderTab, TournamentLadderSheetProps } from './TournamentLadderSheet';
import {
  tournamentEntryWindow,
  tournamentEntryWindowOpen,
} from '../../utils/tournamentEntryWindow';
import {
  satelliteBubbleLine,
  satellitePlanMoney,
  useSatellitePlanFor,
} from './details/useSatelliteAwardPlan';
import { tournamentUnitCents } from '../../../server/src/tournament/tournamentUnit';
import { mayTakeSynchronizedBreak } from '../../../server/src/tournament/breakEligibility';

/* The pop-up is its own chunk. It is fetched once the bar has its figures, so
   the first tap snaps open instead of waiting on the network. */
const loadLadderSheet = () => import('./TournamentLadderSheet');
const TournamentLadderSheet = lazyWithRetry(() =>
  loadLadderSheet().then((m) => ({ default: m.TournamentLadderSheet }))
);

/** Fit long live numeric values without reducing the other dashboard figures. */
const DockFitText = memo(
  function DockFitText({
    className,
    children,
    fitKey,
    minRatio = 0.35,
  }: {
    className: string;
    children: ReactNode;
    fitKey: string;
    minRatio?: number;
  }) {
    const ref = useFitText<HTMLSpanElement>(fitKey, 1, minRatio);
    return (
      <span className={`${className} tournament-dock__fit-zone`}>
        <span ref={ref} className="tournament-dock__fit-text">
          {children}
        </span>
      </span>
    );
  },
  (prev, next) =>
    prev.className === next.className &&
    prev.fitKey === next.fitKey &&
    prev.minRatio === next.minRatio
);

interface HudClockStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => number;
  notify: () => void;
}

function createHudClockStore(): HudClockStore {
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

interface HudClockSnapshot {
  clockText: string;
  clockColor: string;
  paused: boolean;
  isWordClock: boolean;
  windowBanner: string;
  /** The one state the bar itself must say, in place of the next blinds. */
  urgent: string | null;
}

function formatMttBubbleLabel(
  shownPaid: number | null,
  shownPlayers: number | undefined,
  hasSatellite: boolean,
  hasSpinPrize: boolean
): { label: string | null; state: 'itm' | 'bubble' | 'near' | undefined } {
  if (hasSatellite || hasSpinPrize || shownPaid === null || shownPlayers === undefined) {
    return { label: null, state: undefined };
  }
  const paid = Math.floor(shownPaid);
  const left = Math.floor(shownPlayers);
  if (paid <= 0 || left <= 0) return { label: null, state: undefined };
  const offMoney = Math.max(0, left - paid);
  if (offMoney === 0) return { label: 'In The Money', state: 'itm' };
  if (offMoney === 1) return { label: 'On The Bubble', state: 'bubble' };
  const nearThreshold = Math.max(5, Math.ceil(paid * 0.25));
  if (offMoney <= nearThreshold) return { label: `${offMoney} Off Money`, state: 'near' };
  return { label: null, state: undefined };
}

/**
 * Isolated 1 Hz header toggle/status leaf so ticking clocks in collapsed mode
 * or minutes-mode late registration banners never re-render the full dock.
 */
const TournamentDockHeader = memo(function TournamentDockHeader({
  clockStore,
  readClock,
  collapsed,
  levelText,
  blindsText,
  handForHand,
  hasToggle,
}: {
  clockStore: HudClockStore;
  readClock: () => HudClockSnapshot;
  collapsed: boolean;
  levelText: string;
  blindsText: string;
  handForHand: boolean | null;
  hasToggle: boolean;
}) {
  useSyncExternalStore(clockStore.subscribe, clockStore.getSnapshot, clockStore.getSnapshot);
  const { clockText, windowBanner } = readClock();
  const statusLine = collapsed
    ? [levelText, blindsText, clockText, handForHand === true ? 'Hand For Hand' : null]
        .filter(Boolean)
        .join(' · ')
    : '';
  const collapsedAccessibleSummary = [
    levelText,
    blindsText !== '-' ? `Blinds ${blindsText}` : null,
    handForHand === true ? 'Hand For Hand' : null,
  ]
    .filter(Boolean)
    .join(', ');
  const toggleAriaDescription = collapsed
    ? collapsedAccessibleSummary || undefined
    : windowBanner || undefined;

  if (hasToggle) {
    return (
      <button
        type="button"
        className="tournament-dock__line tournament-dock__line--toggle"
        aria-expanded={!collapsed}
        aria-label={collapsed ? 'Show Tournament Info' : 'Hide Tournament Info'}
        aria-description={toggleAriaDescription}
        /* No onClick of its own: the click (Enter and Space included)
           bubbles to the dock, so it toggles exactly once. */
      >
        {collapsed && (
          <>
            <span className="tournament-dock__status" aria-hidden="true">
              {statusLine}
            </span>
            <span className="tournament-dock__chevron" aria-hidden="true">
              {'\u25B4'}
            </span>
          </>
        )}
      </button>
    );
  }
  if (!collapsed) return null;
  return (
    <div className="tournament-dock__line">
      <span className="tournament-dock__status" aria-hidden="true">
        {statusLine}
      </span>
    </div>
  );
});

/**
 * Isolated 1 Hz countdown leaf: the clock, with the level printed under it
 * (Dan, 2027-01-01).
 */
const TournamentDockClock = memo(function TournamentDockClock({
  clockStore,
  readClock,
  levelText,
}: {
  clockStore: HudClockStore;
  readClock: () => HudClockSnapshot;
  levelText: string;
}) {
  useSyncExternalStore(clockStore.subscribe, clockStore.getSnapshot, clockStore.getSnapshot);
  const { clockText, clockColor, isWordClock } = readClock();
  return (
    <div className="tournament-dock__seg tournament-dock__seg--clock">
      <span
        className="tournament-dock__value tournament-dock__value--clock"
        data-word-clock={isWordClock ? 'true' : undefined}
        style={{ color: clockColor }}
        /* Changes every second; announcing it is noise. The level and
         blinds beside it carry the information that actually matters. */
        aria-hidden="true"
      >
        {clockText}
      </span>
      <DockFitText className="tournament-dock__label" fitKey={levelText}>
        {levelText}
      </DockFitText>
    </div>
  );
});

/** The line under the blinds: what comes next, unless something cannot wait. */
const TournamentDockNotice = memo(function TournamentDockNotice({
  clockStore,
  readClock,
  nextText,
}: {
  clockStore: HudClockStore;
  readClock: () => HudClockSnapshot;
  nextText: string | null;
}) {
  useSyncExternalStore(clockStore.subscribe, clockStore.getSnapshot, clockStore.getSnapshot);
  const { urgent } = readClock();
  if (urgent)
    return (
      <DockFitText className="tournament-dock__label tournament-dock__notice" fitKey={urgent}>
        {urgent}
      </DockFitText>
    );
  return (
    <>
      <DockFitText
        className="tournament-dock__label tournament-dock__only-narrow"
        fitKey={nextText ?? 'blinds'}
      >
        {nextText ?? 'Blinds'}
      </DockFitText>
      <span className="tournament-dock__label tournament-dock__only-wide">Blinds</span>
    </>
  );
});

/** Late registration, add-on and the rest of the running windows, for the sheet. */
const TournamentLadderSheetLive = memo(function TournamentLadderSheetLive({
  clockStore,
  readClock,
  extras,
  ...sheet
}: Omit<TournamentLadderSheetProps, 'notice'> & {
  clockStore: HudClockStore;
  readClock: () => HudClockSnapshot;
  extras: string;
}) {
  useSyncExternalStore(clockStore.subscribe, clockStore.getSnapshot, clockStore.getSnapshot);
  const notice = [readClock().windowBanner, extras].filter(Boolean).join(' \u00b7 ') || null;
  return (
    <Suspense fallback={null}>
      <TournamentLadderSheet {...sheet} notice={notice} />
    </Suspense>
  );
});

/** One raised key on the bar. It opens the sheet on its own tab. */
function LadderKey({
  label,
  value,
  open,
  onPress,
  testId,
  describe,
}: {
  label: string;
  value: string;
  open: boolean;
  onPress: () => void;
  testId?: string;
  describe: string;
}) {
  return (
    <button
      type="button"
      className="tournament-dock__key"
      aria-expanded={open}
      aria-label={describe}
      data-testid={testId}
      onClick={(event) => {
        // The rest of the bar folds it away; a key never does.
        event.stopPropagation();
        onPress();
      }}
    >
      <span className="tournament-dock__label">
        {label}
        <svg className="tournament-dock__key-chevron" aria-hidden="true" viewBox="0 0 16 12">
          <path
            d="M2 9l6-6 6 6"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
      <DockFitText className="tournament-dock__value" fitKey={value}>
        {value}
      </DockFitText>
    </button>
  );
}

const TournamentDockArt = memo(function TournamentDockArt() {
  return <span className="tournament-dock__art" aria-hidden="true" />;
});

export interface TournamentHudSnapshot {
  tournamentId: string;
  lastRebuyLevel: boolean;
  levelNumber: number | null;
  isBreak: boolean;
  currentBlindsLabel: string | null;
  nextBlindsLabel: string | null;
  levelEndsAtMs: number | null;
  isClockPaused: boolean;
  playersRemaining: number | null;
  averageStack: number | null;
  heroRank: number | null;
  currentSmallBlind: number | null;
  currentBigBlind: number | null;
  currentAnte: number | null;
  /** Tri-state from `/ws/channel`: boolean when authoritative, null when not yet received. */
  handForHand?: boolean | null;
  /** True only when the tournament row status is `'RUNNING'`. */
  isRunning?: boolean;
  heroBountiesWon?: number | null;
  heroBountyEarnings?: number | null;
  /** Minimum chip stack to qualify for the tournament top 10% blue highlight (null if <2 players or all stacks tied). */
  topTenPercentStackCutoff?: number | null;
}

/**
 * Computes the minimum stack threshold for the top 10% of active tournament
 * players from an `fn_tournament_hud_summary` payload (`top_players` sorted
 * descending). Returns `null` when fewer than 2 active players exist or all
 * stacks are equal (e.g. start of tournament before stacks diverge).
 */
export function computeTopTenPercentStackCutoffFromSummary(summary: {
  active_count: number;
  largest_stack: number;
  smallest_stack: number;
  top_players?: ReadonlyArray<{ chips: number }>;
}): number | null {
  const activeCount = summary.active_count;
  if (!Number.isFinite(activeCount) || activeCount < 2) return null;
  if (!Number.isFinite(summary.largest_stack) || summary.largest_stack <= 0) return null;
  if (Number.isFinite(summary.smallest_stack) && summary.largest_stack <= summary.smallest_stack) {
    return null;
  }
  const topPlayers = summary.top_players;
  if (!Array.isArray(topPlayers) || topPlayers.length === 0) return null;
  const topCount = Math.max(1, Math.ceil(activeCount * 0.1));
  const cutoffIdx = Math.min(topCount, topPlayers.length) - 1;
  const cutoff = Number(topPlayers[cutoffIdx]?.chips ?? 0);
  return Number.isFinite(cutoff) && cutoff > 0 ? cutoff : null;
}

/**
 * Computes the minimum stack threshold for the top 10% of active tournament
 * players from raw active player chip counts using a bounded min-heap (no full
 * field sort). Returns `null` when fewer than 2 active players exist or all
 * stacks are equal.
 */
export function computeTopTenPercentStackCutoffFromStacks(
  stacks: ReadonlyArray<number>
): number | null {
  const n = stacks.length;
  if (n < 2) return null;
  const k = Math.max(1, Math.ceil(n * 0.1));
  let largest = 0;
  let smallest = Infinity;
  const heap: number[] = [];

  for (let i = 0; i < n; i += 1) {
    const raw = stacks[i];
    const v = Number.isFinite(raw) && raw > 0 ? raw : 0;
    if (v > largest) largest = v;
    if (v < smallest) smallest = v;

    if (heap.length < k) {
      heap.push(v);
      let idx = heap.length - 1;
      while (idx > 0) {
        const parent = (idx - 1) >> 1;
        if (heap[parent] <= heap[idx]) break;
        const tmp = heap[parent];
        heap[parent] = heap[idx];
        heap[idx] = tmp;
        idx = parent;
      }
    } else if (v > heap[0]) {
      heap[0] = v;
      let idx = 0;
      const len = heap.length;
      while (true) {
        const left = (idx << 1) + 1;
        const right = left + 1;
        let minIdx = idx;
        if (left < len && heap[left] < heap[minIdx]) minIdx = left;
        if (right < len && heap[right] < heap[minIdx]) minIdx = right;
        if (minIdx === idx) break;
        const tmp = heap[idx];
        heap[idx] = heap[minIdx];
        heap[minIdx] = tmp;
        idx = minIdx;
      }
    }
  }

  if (largest <= 0 || largest <= smallest) return null;
  const cutoff = heap[0] ?? 0;
  return Number.isFinite(cutoff) && cutoff > 0 ? cutoff : null;
}

export interface TournamentHudExtraOptions {
  /** The decision is the player's: the pop-up shuts so nothing covers it. */
  heroToAct?: boolean;
  /** Optional directional setter for touch swipe-down / swipe-up gestures. */
  onSetCollapsed?: (next: boolean) => void;
  /** Mirror hero's BB chip-display toggle onto Avg Stack in the Cobalt dock. */
  showStackInBB?: boolean;
  /** True only while the table websocket is reconnecting/failed (never initial connect). */
  connectionStale?: boolean;
  /** Table-channel Hand-For-Hand fallback merged with `/ws/channel` state. */
  handForHandFallback?: boolean;
  /** Recent table-move arrival timestamp for zero-flash balancer handoff. */
  arrivedByMoveAtMs?: number;
  /** Live sync-break phase from the table's break broadcast channel. */
  breakPhase?: 'last_hand' | 'counting_down' | null;
  /** Count of sibling tables still finishing their last hand before break. */
  breakTablesFinishing?: number | null;
  /** True while this table currently has an active hand in progress. */
  tableHandLive?: boolean;
  /** Optional shared tournament HUD snapshot pushed on the Engine WebSocket. */
  engineHudSnapshot?: TournamentEngineHudSnapshot | null;
}

interface TournamentHUDProps extends TournamentHudExtraOptions {
  tournamentId: string;
  /** Optional override; if omitted the HUD derives it from live player rows. */
  playersRemaining?: number;
  /** Optional override for average stack display. */
  averageStack?: number;
  /** Spin prize pool replaces the low-value average stack readout. */
  spinPrizePool?: number;
  /**
   * The table is not on screen (a background slot in single view, or the
   * whole table layer while the player is elsewhere in the app). The bar
   * renders nothing, stops its clock and asks nothing until it is shown again.
   */
  hidden?: boolean;
  /**
   * Dan 2026-10-04: the dock is collapsible. `collapsed` shows one line
   * (level, blinds, countdown); open shows every figure. The page owns the
   * flag so the bars above the dock can stand on the right line.
   */
  collapsed?: boolean;
  /** Hide the bottom dock while keeping mandatory tournament notices alive. */
  closed?: boolean;
  /** Tapping the dock asks the page to flip `collapsed`. */
  onToggleCollapsed?: () => void;
  onClose?: () => void;
  onRestore?: () => void;
  /** Optional structural snapshot callback so DesktopLeftDock shares the exact
   *  same server-authoritative tournament data without issuing duplicate reads. */
  onSnapshot?: (snapshot: TournamentHudSnapshot | null) => void;
  /** Compact memoized options bag for TablePage mount ergonomics. */
  dockOptions?: TournamentHudExtraOptions;
}

/**
 * Nothing left to ask once the event is over. A DENY-list of terminal states:
 * an allow-list of live ones once stopped the bar on ANNOUNCED, a perfectly
 * live status, and it never started again. Anything unrecognised stays live.
 */
const TERMINAL = ['COMPLETED', 'CANCELLED', 'FINISHED', 'ABORTED'];
/** The long safety read, only while the bar is on screen. See the header. */
const SAFETY_READ_MS = 300_000;
/** The first retry after a failed read; each further failure doubles it. */
const RETRY_BASE_MS = 5_000;
/** Where the retry ladder stops widening: a sustained fault reads every 5 min. */
const BACKOFF_MS = 300_000;
/** The first failures of a run are information; the rest are noise. */
const REPORT_LIMIT = 2;
/** Left / Rank / Avg trail the busts that moved them by this much. */
const FIELD_READ_DELAY_MS = 10_000;
/** Minimum interval between settled-hand standings reads on a busy multi-table
 * MTT: the first notification after a quiet window refreshes immediately (100ms
 * leading edge), while sustained multi-table bursts coalesce into one trailing
 * read every 5 seconds instead of hammering PostgREST continuously (2026-12-14). */
const STANDINGS_READ_MIN_INTERVAL_MS = 5_000;
/**
 * A level, break or start time has passed and no event said so. Read at these
 * offsets after it passed, then stop: four reads, not a poll.
 */
const DEADLINE_CATCH_UP_MS = [5_000, 15_000, 45_000, 120_000];
/** A hung original cannot consume the interval between the first two catch-ups. */
const ROW_READ_TIMEOUT_MS = DEADLINE_CATCH_UP_MS[1] - DEADLINE_CATCH_UP_MS[0];
const TICK_MS = 1_000;
/** While an add-on drain holds the clock, one catch-up read per slot. */
const ADD_ON_DRAIN_REREAD_MS = 10_000;
/** Passive catchUp / standings wake signals within 1s of an active in-flight read coalesce onto it. */
const PASSIVE_IN_FLIGHT_COALESCE_MS = 1_000;
/** Bounded warm-snapshot cache so table-move remounts paint the dock immediately without a loading flash. */
const TOURNAMENT_HUD_CACHE_TTL_MS = 30_000;
const TOURNAMENT_HUD_CACHE_MAX = 16;
/** Short-lived unmount handoff cache for balancer table moves after >30s quiet levels. */
const TOURNAMENT_HUD_MOVE_HANDOFF_TTL_MS = 15_000;

interface CachedTournamentHudEntry {
  row: Tournament | null;
  rowUpdatedAt: number | null;
  field: HudField | null;
  fieldUpdatedAt: number | null;
}

const tournamentHudWarmCache = new Map<string, CachedTournamentHudEntry>();
const tournamentHudMoveHandoffCache = new Map<
  string,
  { row: Tournament | null; field: HudField | null; handedOffAt: number }
>();

function writeMoveHandoff(
  tournamentId: string,
  userId: string | undefined,
  row: Tournament | null,
  field: HudField | null
): void {
  if (!tournamentId || (!row && !field)) return;
  if (row && isTerminal(row.status)) return;
  const key = hudWarmCacheKeyOf(tournamentId, userId);
  if (tournamentHudMoveHandoffCache.has(key)) tournamentHudMoveHandoffCache.delete(key);
  tournamentHudMoveHandoffCache.set(key, { row, field, handedOffAt: Date.now() });
  while (tournamentHudMoveHandoffCache.size > TOURNAMENT_HUD_CACHE_MAX) {
    const oldest = tournamentHudMoveHandoffCache.keys().next().value;
    if (oldest === undefined) break;
    tournamentHudMoveHandoffCache.delete(oldest);
  }
}

function readMoveHandoff(
  tournamentId: string,
  userId: string | undefined,
  arrivedByMoveAtMs: number | undefined
): { row: Tournament | null; field: HudField | null } | null {
  if (!tournamentId || typeof arrivedByMoveAtMs !== 'number') return null;
  const now = Date.now();
  if (now - arrivedByMoveAtMs > TOURNAMENT_HUD_MOVE_HANDOFF_TTL_MS) return null;
  const key = hudWarmCacheKeyOf(tournamentId, userId);
  const entry = tournamentHudMoveHandoffCache.get(key);
  if (!entry) return null;
  if (now - entry.handedOffAt > TOURNAMENT_HUD_MOVE_HANDOFF_TTL_MS) {
    tournamentHudMoveHandoffCache.delete(key);
    return null;
  }
  if (entry.row && isTerminal(entry.row.status)) {
    tournamentHudMoveHandoffCache.delete(key);
    return null;
  }
  return { row: entry.row, field: entry.field };
}

const hudWarmCacheKeyOf = (tournamentId: string, userId: string | undefined) =>
  `${tournamentId}:${userId ?? ''}`;

function readWarmHudCache(
  tournamentId: string,
  userId: string | undefined
): { row: Tournament | null; field: HudField | null } | null {
  if (!tournamentId) return null;
  const key = hudWarmCacheKeyOf(tournamentId, userId);
  const entry = tournamentHudWarmCache.get(key);
  if (!entry) return null;
  if (entry.row && isTerminal(entry.row.status)) {
    tournamentHudWarmCache.delete(key);
    return null;
  }
  const now = Date.now();
  const rowFresh =
    entry.row !== null &&
    entry.rowUpdatedAt !== null &&
    now - entry.rowUpdatedAt <= TOURNAMENT_HUD_CACHE_TTL_MS;
  const fieldFresh =
    entry.field !== null &&
    entry.fieldUpdatedAt !== null &&
    now - entry.fieldUpdatedAt <= TOURNAMENT_HUD_CACHE_TTL_MS;
  if (!rowFresh && !fieldFresh) {
    tournamentHudWarmCache.delete(key);
    return null;
  }
  if (!rowFresh && entry.row !== null) {
    entry.row = null;
    entry.rowUpdatedAt = null;
  }
  if (!fieldFresh && entry.field !== null) {
    entry.field = null;
    entry.fieldUpdatedAt = null;
  }
  return {
    row: rowFresh ? entry.row : null,
    field: fieldFresh ? entry.field : null,
  };
}

function writeWarmHudRow(tournamentId: string, userId: string | undefined, row: Tournament): void {
  if (!tournamentId) return;
  const key = hudWarmCacheKeyOf(tournamentId, userId);
  if (isTerminal(row.status)) {
    tournamentHudWarmCache.delete(key);
    return;
  }
  const now = Date.now();
  const existing = tournamentHudWarmCache.get(key);
  const existingFieldFresh =
    existing !== undefined &&
    existing.field !== null &&
    existing.fieldUpdatedAt !== null &&
    now - existing.fieldUpdatedAt <= TOURNAMENT_HUD_CACHE_TTL_MS;
  tournamentHudWarmCache.delete(key);
  if (tournamentHudWarmCache.size >= TOURNAMENT_HUD_CACHE_MAX) {
    const oldest = tournamentHudWarmCache.keys().next().value;
    if (oldest !== undefined) tournamentHudWarmCache.delete(oldest);
  }
  tournamentHudWarmCache.set(key, {
    row,
    rowUpdatedAt: now,
    field: existingFieldFresh ? existing.field : null,
    fieldUpdatedAt: existingFieldFresh ? existing.fieldUpdatedAt : null,
  });
}

function writeWarmHudField(
  tournamentId: string,
  userId: string | undefined,
  field: HudField
): void {
  if (!tournamentId) return;
  const key = hudWarmCacheKeyOf(tournamentId, userId);
  const existing = tournamentHudWarmCache.get(key);
  if (existing?.row && isTerminal(existing.row.status)) {
    tournamentHudWarmCache.delete(key);
    return;
  }
  const now = Date.now();
  const existingRowFresh =
    existing !== undefined &&
    existing.row !== null &&
    existing.rowUpdatedAt !== null &&
    now - existing.rowUpdatedAt <= TOURNAMENT_HUD_CACHE_TTL_MS;
  tournamentHudWarmCache.delete(key);
  if (tournamentHudWarmCache.size >= TOURNAMENT_HUD_CACHE_MAX) {
    const oldest = tournamentHudWarmCache.keys().next().value;
    if (oldest !== undefined) tournamentHudWarmCache.delete(oldest);
  }
  tournamentHudWarmCache.set(key, {
    row: existingRowFresh ? existing.row : null,
    rowUpdatedAt: existingRowFresh ? existing.rowUpdatedAt : null,
    field,
    fieldUpdatedAt: now,
  });
}

function writeWarmHudRemaining(
  tournamentId: string,
  userId: string | undefined,
  remaining: number
): void {
  if (!tournamentId) return;
  const key = hudWarmCacheKeyOf(tournamentId, userId);
  const existing = tournamentHudWarmCache.get(key);
  if (existing?.row && isTerminal(existing.row.status)) {
    tournamentHudWarmCache.delete(key);
    return;
  }
  const now = Date.now();
  const existingFieldFresh =
    existing !== undefined &&
    existing.field !== null &&
    existing.fieldUpdatedAt !== null &&
    now - existing.fieldUpdatedAt <= TOURNAMENT_HUD_CACHE_TTL_MS;
  const nextField: HudField = existingFieldFresh
    ? { ...existing.field!, remaining }
    : { remaining, avgStack: null, rank: null };
  writeWarmHudField(tournamentId, userId, nextField);
}

/** Test-only reset for the bounded TournamentHUD warm-snapshot cache. */
export function __resetTournamentHudCacheForTests(): void {
  tournamentHudWarmCache.clear();
  tournamentHudMoveHandoffCache.clear();
}

const isTerminal = (status: unknown) => TERMINAL.includes(String(status ?? '').toUpperCase());

const documentHidden = () => typeof document !== 'undefined' && document.hidden === true;

const scopeKeyOf = (tournamentId: string, userId: string | undefined) =>
  `${tournamentId}|${userId ?? ''}`;

/** Epoch ms, or null for absent/unparseable. Never NaN, never a silent zero. */
function epochMs(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const t = typeof value === 'number' ? value : Date.parse(String(value));
  return Number.isFinite(t) ? t : null;
}

/** A non-negative integer, or null. `Number(null)` is 0, and 0 is a real level. */
function wholeNumberOf(value: unknown): number | null {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN;
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

function fmtClock(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds)) return '--:--';
  const s = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${sec.toString().padStart(2, '0')}`;
}

// Only the bottom dock's average is approximate; blinds and prizes stay exact.
const dockAverage = cutNumberFormat('en-US', { notation: 'compact' });

function fmtChips(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '-';
  // Exact, never K/M (Dan 2026-11-13).
  return exactChips(n);
}

/**
 * Is play stopped for a break, and until when?
 *
 * `on_break` / `break_ends_at` are the synchronized break's own columns
 * (TournamentManagerBase.pauseForBreak, beginBreakCountdown, and the release
 * that clears both with the credited level anchor in one row version).
 * `break_ends_at` is NULL while the last hand is still being played, so
 * there is no clock to show yet. As TournamentClock does, a stamped end still
 * in the future counts on its own.
 *
 * The add-on break is not a column: it is the end of the persisted add-on
 * window, 60 or 90 seconds long (server addOnBreakLength.ts). A Free Buy's longer
 * early offer is not a break.
 */
type HudPause =
  | { kind: 'none' }
  | { kind: 'break'; endsAtMs: number | null }
  | { kind: 'addon'; endsAtMs: number };

function hudPause(row: Tournament, nowMs: number): HudPause {
  if (String(row.status ?? '').toUpperCase() !== 'RUNNING') return { kind: 'none' };
  const breakEndsAt = epochMs(row.break_ends_at);
  if (row.on_break === true || (breakEndsAt !== null && breakEndsAt > nowMs)) {
    return { kind: 'break', endsAtMs: breakEndsAt };
  }
  const addOnStarts = epochMs(row.addon_period_started_at);
  const addOnEnds = epochMs(row.addon_period_ends_at);
  if (
    addOnStarts !== null &&
    addOnEnds !== null &&
    !(row.addon_from_start === true && addOnEnds - addOnStarts > ADD_ON_BREAK_MS) &&
    nowMs < addOnEnds &&
    nowMs >= Math.max(addOnStarts, addOnEnds - addOnBreakMs(row))
  ) {
    return { kind: 'addon', endsAtMs: addOnEnds };
  }
  // Dan 2026-11-18: the add-on's drain is a pause too. Entry has reached its
  // boundary and every table is finishing its hand before the paid minute;
  // the level clock is stopped (utils/addOnLevelClock) and the dock says so
  // the same way it says the last hand before a break.
  const addOn = addOnClockHold(row, nowMs);
  if (addOn.phase === 'drain') return { kind: 'break', endsAtMs: null };
  return { kind: 'none' };
}

/**
 * The instant this row stops describing the event, and the event that should
 * have arrived by then: the start time (pre-start), the break's end, or the
 * level's end. Null when nothing is due.
 */
function rowDeadline(row: Tournament, nowMs: number): { key: string; atMs: number } | null {
  const status = String(row.status ?? '').toUpperCase();
  if (isTerminal(status)) return null;
  // Multi-day, between days: live (not terminal) but nothing on the row is
  // due; the resume arrives as a status change, not at a predictable instant.
  if (status === 'BAGGED') return null;
  // Tables can be opened with RUNNING already persisted before the first
  // deal stamps both clock anchors. That row still owes the bounded start
  // catch-up; otherwise its full-duration clock waits for the five-minute
  // safety read because the opening level index has not changed.
  if (
    status !== 'RUNNING' ||
    epochMs(row.started_at) === null ||
    epochMs(row.level_started_at) === null
  ) {
    const startsAt = epochMs(row.start_time);
    return startsAt === null ? null : { key: `start:${startsAt}`, atMs: startsAt };
  }
  const pause = hudPause(row, nowMs);
  // The add-on drain ends when the engine opens the paid minute. That arrives
  // as an event; a viewer who missed it re-reads on this cadence, and only
  // while the drain lasts (Dan 2026-11-18). A synchronized break's last hand
  // (on_break) keeps its own event-driven end.
  if (pause.kind === 'break' && pause.endsAtMs === null && row.on_break !== true) {
    const slot = Math.floor(nowMs / ADD_ON_DRAIN_REREAD_MS);
    return { key: `addon-drain:${slot}`, atMs: slot * ADD_ON_DRAIN_REREAD_MS };
  }
  if (pause.kind === 'break') {
    return pause.endsAtMs === null
      ? null
      : { key: `break:${pause.endsAtMs}`, atMs: pause.endsAtMs };
  }
  if (pause.kind === 'addon') return { key: `addon:${pause.endsAtMs}`, atMs: pause.endsAtMs };
  // No anchor means the countdown is the whole level; nothing can expire.
  if (!row.level_started_at) return null;
  const state = tournamentService.getCurrentLevelState(row, nowMs);
  if (!Number.isFinite(state.timeRemainingSeconds)) return null;
  return {
    key: `level:${String(row.current_level)}:${String(row.level_started_at)}`,
    atMs: nowMs + Math.max(0, state.timeRemainingSeconds) * 1000,
  };
}

/** Same arithmetic the lobby uses: only events that actually sell a rebuy say so. */
function sellsRebuys(row: Tournament): boolean {
  return (
    Number(row.rebuy_cost ?? 0) > 0 || Number(row.rebuy_chips ?? 0) > 0 || row.is_reentry === true
  );
}

/**
 * Late registration, from the same projection of fn_tournament_late_registration_open
 * every lobby uses (utils/tournamentEntryWindow): a finalized prize pool, a
 * malformed column or a closed minutes window all read Closed, and Closed
 * shows nothing.
 *
 * Dan 2026-08-30: "WHEN ITS THE LAST LEVEL FOR REBUYS, OR THE ADD ON PERIOD IT
 * SHOULD BE SHOWN AND DISPLAYED IN THE LEVEL BAR." Rebuys close with the entry
 * window, so the last level of that window is the last rebuy level.
 */
function lateRegBanner(row: Tournament, nowMs: number): string | null {
  if (!tournamentEntryWindowOpen(row, nowMs)) return null;
  if (row.add_on_available === true)
    return addOnWindowOpen(row, nowMs) ? null : 'Late Reg Open Through Add-On';
  const entry = tournamentEntryWindow(row);
  if (entry.mode === 'levels') {
    if (entry.current < entry.cap - 1) return `Late Reg Through Level ${entry.cap}`;
    return sellsRebuys(row) ? 'Last Rebuy Level' : 'Last Late Reg Level';
  }
  if (entry.mode === 'minutes') {
    const startedAtMs = epochMs(row.started_at);
    if (startedAtMs === null) return null;
    const closesAt = startedAtMs + entry.minutes * 60_000;
    return `Late Reg Closes In ${fmtClock((closesAt - nowMs) / 1000)}`;
  }
  return null;
}

/** The persisted add-on window, the one the purchase path itself checks. */
function addOnWindowOpen(row: Tournament, nowMs: number): boolean {
  const startsAt = epochMs(row.addon_period_started_at);
  const endsAt = epochMs(row.addon_period_ends_at);
  return startsAt !== null && endsAt !== null && nowMs >= startsAt && nowMs < endsAt;
}

/**
 * Has the shared `t-break-<id>` channel (re)joined since we last looked?
 *
 * TablePage owns that subscription, and a Realtime channel reports SUBSCRIBED
 * only to the component whose subscribe() opened it - a second subscribe() on
 * a joined channel is a no-op that never registers its callback. So this
 * looks rather than listens: the channel's own join reference changes on every
 * successful (re)join, and reading it binds nothing that could outlive us.
 */
function tBreakJoinMarker(
  tournamentId: string,
  cache?: { channel: ReturnType<typeof supabase.getChannels>[number] | null }
): string | null {
  const topic = `realtime:t-break-${tournamentId}`;
  let channel = cache?.channel ?? null;
  if (!channel || channel.topic !== topic || !supabase.getChannels().includes(channel)) {
    channel = supabase.getChannels().find((c) => c.topic === topic) ?? null;
    if (cache) cache.channel = channel;
  }
  if (!channel || String(channel.state) !== 'joined') return null;
  return channel.joinPush?.ref || 'joined';
}

interface HudField {
  remaining: number | null;
  avgStack: number | null;
  rank: number | null;
  heroRebuys?: number | null;
  heroBounty?: number | null;
  heroBountiesWon?: number | null;
  heroBountyEarnings?: number | null;
  topTenPercentStackCutoff?: number | null;
}

interface HudPaint {
  row(key: string, row: Tournament): void;
  field(key: string, field: HudField): void;
  left(key: string, remaining: number): void;
  clearHero(key: string): void;
}

/**
 * Seconds until the next platform UTC `:55:00` synchronized break for an
 * eligible running MTT, or `null` when the event never takes synced breaks
 * or is already inside the `:55..:00` break window.
 */
function nextSynchronizedBreakSeconds(row: Tournament | null, nowMs: number): number | null {
  if (!row || !Number.isFinite(nowMs)) return null;
  try {
    if (!mayTakeSynchronizedBreak(row)) return null;
  } catch {
    return null;
  }
  const d = new Date(nowMs);
  const minute = d.getUTCMinutes();
  const second = d.getUTCSeconds();
  if (minute >= 55) return null;
  const remainingSec = (55 - minute) * 60 - second;
  return remainingSec > 0 ? remainingSec : null;
}

const ENGINE_HUD_SNAPSHOT_MAX_AGE_MS = 30_000;

/**
 * Compute concise ITM / Bubble payout summary (`Min Cash` on the bubble, or
 * guaranteed cash when ITM) from the authoritative payout ladder.
 * Applies `prizePoolAvailableToPlaces` for bubble protection and appends the
 * Diamond noun suffix when playing in a Diamond arena.
 */
function formatPayoutSummary(
  row: Tournament,
  shownPaid: number | null,
  shownPlayers: number | undefined,
  unitCents: number,
  isBubble: boolean,
  overridePrizePool?: number,
  overrideFinalized?: boolean
): string | null {
  if (shownPaid === null || shownPaid <= 0 || shownPlayers === undefined) return null;
  const playersLeft = Math.floor(shownPlayers);
  if (playersLeft <= 0) return null;
  if (isSatelliteEvent(row) || isSpinTournament(row)) return null;
  const finalized = overrideFinalized === true || row.prize_pool_finalized === true;
  if (!finalized) return null;
  const places = placeLadder(row, unitCents, overridePrizePool);
  const ladder = new Map(places.map((p) => [p.place, p.prize]));
  const suffix = moneySuffixAtUnit(unitCents);
  if (playersLeft > shownPaid) {
    if (!isBubble) return null;
    const minCash = ladder.get(shownPaid) ?? 0;
    return minCash > 0 ? `Min Cash ${formatTournamentPrize(minCash, unitCents)}${suffix}` : null;
  }
  const locked = ladder.get(playersLeft) ?? 0;
  if (locked <= 0) return null;
  return `Current Payout ${formatTournamentPrize(locked, unitCents)}${suffix}`;
}

function areEngineHudSnapshotsEqual(
  a: TournamentEngineHudSnapshot | null | undefined,
  b: TournamentEngineHudSnapshot | null | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.tournamentId === b.tournamentId &&
    a.levelIndex === b.levelIndex &&
    a.levelNumber === b.levelNumber &&
    a.smallBlind === b.smallBlind &&
    a.bigBlind === b.bigBlind &&
    a.ante === b.ante &&
    a.levelEndsAtMs === b.levelEndsAtMs &&
    a.isBreak === b.isBreak &&
    a.breakPhase === b.breakPhase &&
    a.breakEndsAtMs === b.breakEndsAtMs &&
    a.tablesFinishing === b.tablesFinishing &&
    a.isClockPaused === b.isClockPaused &&
    a.playersRemaining === b.playersRemaining &&
    a.averageStack === b.averageStack &&
    a.prizePool === b.prizePool &&
    a.prizePoolFinalized === b.prizePoolFinalized &&
    a.handForHand === b.handForHand &&
    a.paidPlaces === b.paidPlaces &&
    a.isAddOnPeriod === b.isAddOnPeriod &&
    a.mysteryTopBountyCents === b.mysteryTopBountyCents &&
    a.mysteryRemainingEnvelopes === b.mysteryRemainingEnvelopes &&
    a.updatedAtMs === b.updatedAtMs &&
    a.snapshotServerTimeMs === b.snapshotServerTimeMs
  );
}

/**
 * Everything one (tournament, account, mount) knows and is waiting for. A new
 * owner is made for every switch; the old one is retired and anything it still
 * has in flight lands nowhere.
 */
class HudFeed {
  readonly key: string;
  readonly tournamentId: string;
  private readonly userId: string | undefined;
  private readonly readsField: boolean;
  private readonly paint: HudPaint;
  /** False once another owner has the screen, or the HUD unmounted. */
  private active = true;
  /** False once the row reads terminal: nothing left to ask. */
  private live = true;
  private started = false;
  private hidden = false;
  /** The first time it is on screen is its mount read, however late that is. */
  private shownOnce = false;
  private row: Tournament | null = null;
  private lastGoodAt = 0;
  // The row reader: one read in flight, plus one trailing.
  private inFlight = false;
  private rowStartedAt = 0;
  private rowRead: AbortController | null = null;
  private pending = false;
  private failures = 0;
  private readTimer: ReturnType<typeof setTimeout> | null = null;
  /** Break facts that arrived while a read was in flight, re-applied to its answer. */
  private patches: Array<(row: Tournament) => Tournament> | null = null;
  /** Something may have moved while this bar could not look. Read when it can. */
  private dirty = false;
  /** Highest level index already asked about, so two carriers cost one read. */
  private levelAsked = -1;
  // The field reader (Left / Rank / Avg).
  private fieldTimer: ReturnType<typeof setTimeout> | null = null;
  private fieldTimerDeadlineMs = Infinity;
  private fieldInFlight = false;
  private fieldStartedAt = 0;
  private fieldPending = false;
  private fieldDirty = false;
  private fieldRead: AbortController | null = null;
  private fieldReadCount = 0;
  private lastStandingsReadAt = Number.NEGATIVE_INFINITY;
  private leftSeq = 0;
  private leftPatch: { value: number; seq: number } | null = null;
  // Catch-up bookkeeping.
  private deadline: { key: string; expiredAt: number | null; attempts: number } | null = null;
  private readonly channelCache: {
    channel: ReturnType<typeof supabase.getChannels>[number] | null;
  } = {
    channel: null,
  };
  private joinMarker: string | null;

  constructor(
    tournamentId: string,
    userId: string | undefined,
    readsField: boolean,
    paint: HudPaint
  ) {
    this.tournamentId = tournamentId;
    this.userId = userId;
    this.readsField = readsField;
    this.paint = paint;
    this.key = scopeKeyOf(tournamentId, userId);
    this.joinMarker = tBreakJoinMarker(tournamentId, this.channelCache);
  }

  /** The first call starts the feed; later calls follow the table on and off screen. */
  setHidden(hidden: boolean): void {
    if (!this.active || (this.started && hidden === this.hidden)) return;
    this.started = true;
    this.hidden = hidden;
    if (hidden) {
      // Off screen: stop spending. Whatever arrives meanwhile marks it dirty.
      this.clearReadTimer();
      this.parkFieldTimer();
      return;
    }
    if (!this.shownOnce) {
      this.shownOnce = true;
      this.readRow('mount');
      this.readField();
      return;
    }
    const stale = !this.row || this.failures > 0 || Date.now() - this.lastGoodAt >= SAFETY_READ_MS;
    if (this.dirty || stale) this.readRow('shown');
    else this.scheduleNextRead();
    if (this.fieldDirty) this.readField();
  }

  /** The tab came back (or went away). Coming back is the likeliest moment to be stale. */
  onDocumentVisibility(): void {
    if (!this.active || !this.live || !this.started) return;
    if (documentHidden()) {
      this.clearReadTimer();
      this.parkFieldTimer();
      return;
    }
    if (this.hidden) {
      this.dirty = true;
      return;
    }
    this.catchUp('visible');
  }

  catchUp(reason: string): void {
    this.readRow(reason, { passive: true });
    this.requestFieldRead();
  }

  /** Once a second while on screen: the channel's join, and anything overdue. */
  tick(): void {
    if (!this.active || !this.live || !this.started || this.hidden || documentHidden()) return;
    const marker = tBreakJoinMarker(this.tournamentId, this.channelCache);
    const rejoined = marker !== null && marker !== this.joinMarker;
    this.joinMarker = marker;
    if (rejoined) this.catchUp('channel-joined');
    this.checkDeadline();
  }

  /** A level change from either carrier. `index` is zero-based, or null if unreadable. */
  onLevel(index: number | null): void {
    if (!this.active || !this.live) return;
    const known = wholeNumberOf(this.row?.current_level);
    if (index !== null) {
      if ((known !== null && index <= known) || index <= this.levelAsked) return;
      this.levelAsked = index;
    }
    this.readRow(index !== null && known !== null && index > known + 1 ? 'level-gap' : 'level');
  }

  /**
   * `tournament_break` (last hand, no end yet) or `tournament_break_started`
   * (the real end). The payload is what the engine just persisted, so it is
   * applied as it stands - and to any read already in flight, whose answer
   * may predate it.
   */
  onBreakStarted(breakEndsAt: string | null): void {
    if (!this.active || !this.live) return;
    const patch = (row: Tournament): Tournament => {
      const heldEnd = epochMs(row.break_ends_at);
      const held = row.on_break === true && heldEnd !== null && heldEnd > serverNow();
      return {
        ...row,
        on_break: true,
        break_ends_at: breakEndsAt ?? (held ? row.break_ends_at : null),
      };
    };
    this.patches?.push(patch);
    if (!this.row) return;
    this.row = patch(this.row);
    this.paint.row(this.key, this.row);
  }

  /** The release re-anchors level_started_at, which the broadcast does not carry. */
  onBreakEnded(): void {
    this.readRow('break-ended');
  }

  onUpdated(status: string, playersRemaining: number | null): void {
    if (!this.active || !this.live) return;
    // The relay publishes BLIND_LEVEL_CHANGE beside this; that carries the level.
    if (status.startsWith('blind_level_')) return;
    if (status === 'bubble_burst') {
      if (this.readsField && playersRemaining !== null) {
        this.leftSeq += 1;
        this.leftPatch = { value: playersRemaining, seq: this.leftSeq };
        this.paint.left(this.key, playersRemaining);
      }
      this.requestFieldRead();
      return;
    }
    if (status === 'final_table') {
      this.requestFieldRead();
      return;
    }
    // late_reg_closed, addon_period_start, or a client-side change to the row.
    this.readRow(status ? `updated:${status}` : 'updated');
  }

  /** A bust moves Left / Rank / Avg, not the tournament row. */
  onElimination(eliminatedUserId?: string): void {
    if (eliminatedUserId && this.userId && eliminatedUserId === this.userId) {
      this.paint.clearHero(this.key);
    }
    this.requestFieldRead();
  }

  retire(): void {
    this.active = false;
    this.rowRead?.abort();
    this.fieldRead?.abort();
    this.patches = null;
    this.stopTimers();
  }

  // ── the row ──────────────────────────────────────────────────────────────

  private readRow(reason: string, options?: { passive?: boolean }): void {
    if (!this.active || !this.live || !this.started) return;
    if (this.hidden || documentHidden()) {
      this.dirty = true;
      return;
    }
    if (this.inFlight) {
      if (options?.passive && Date.now() - this.rowStartedAt < PASSIVE_IN_FLIGHT_COALESCE_MS) {
        return;
      }
      this.pending = true;
      return;
    }
    this.clearReadTimer();
    this.inFlight = true;
    void this.runReads(reason);
  }

  private async runReads(reason: string): Promise<void> {
    let why = reason;
    try {
      do {
        this.pending = false;
        this.dirty = false;
        this.rowStartedAt = Date.now();
        // Any join before this read is covered by it.
        this.joinMarker = tBreakJoinMarker(this.tournamentId, this.channelCache);
        await this.readRowOnce(why);
        why = 'trailing';
      } while (this.pending && this.active && this.live && !this.hidden && !documentHidden());
    } finally {
      this.inFlight = false;
      if (this.pending) {
        this.pending = false;
        this.dirty = true;
      }
      this.scheduleNextRead();
    }
  }

  private async readRowOnce(reason: string): Promise<void> {
    this.patches = [];
    let row: Tournament | null = null;
    let failure: unknown = null;
    const controller = new AbortController();
    this.rowRead = controller;
    let rejectBoundary!: (reason: Error) => void;
    const boundary = new Promise<never>((_, reject) => {
      rejectBoundary = reject;
    });
    const onAbort = () => rejectBoundary(new Error('Tournament Row Read Interrupted'));
    controller.signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), ROW_READ_TIMEOUT_MS);
    try {
      // Abort the transport and independently settle even if it ignores cancellation.
      // The abandoned promise cannot paint a late row or retain this feed's reader.
      row = await Promise.race([
        tournamentService.getTournament(this.tournamentId, {
          throwOnError: true,
          signal: controller.signal,
        }),
        boundary,
      ]);
      const index = wholeNumberOf(row?.current_level);
      if (row && this.levelAsked >= 0 && (index === null || index < this.levelAsked)) {
        row = null;
        failure = new Error('Tournament Row Predates Committed Level');
      }
    } catch (error) {
      failure = error;
    } finally {
      clearTimeout(timer);
      controller.signal.removeEventListener('abort', onAbort);
      if (this.rowRead === controller) this.rowRead = null;
    }
    const patches = this.patches ?? [];
    this.patches = null;
    // Retired while in flight: another owner has the screen now.
    if (!this.active) return;
    if (!row) {
      // Unknown is not "gone": the last confirmed row stays on screen.
      this.failures += 1;
      if (this.failures <= REPORT_LIMIT) {
        reportError(failure ?? new Error('Tournament Row Not Returned'), 'TournamentHUD.load', {
          tournamentId: this.tournamentId,
          failures: this.failures,
          reason,
        });
      }
      return;
    }
    const next = patches.reduce((current, patch) => patch(current), row);
    const levelMoved = this.row !== null && this.row.current_level !== next.current_level;
    this.failures = 0;
    this.lastGoodAt = Date.now();
    this.row = next;
    if (isTerminal(next.status)) {
      this.live = false;
      this.stopTimers();
    }
    this.paint.row(this.key, next);
    if (this.live && levelMoved) this.requestFieldRead();
  }

  private scheduleNextRead(): void {
    this.clearReadTimer();
    if (!this.active || !this.live || !this.started || this.inFlight) return;
    if (this.hidden || documentHidden()) return;
    const delay =
      this.failures > 0
        ? Math.min(RETRY_BASE_MS * 2 ** (this.failures - 1), BACKOFF_MS)
        : Math.max(0, this.lastGoodAt + SAFETY_READ_MS - Date.now());
    this.readTimer = setTimeout(() => {
      this.readTimer = null;
      this.readRow(this.failures > 0 ? 'retry' : 'safety');
    }, delay);
  }

  private checkDeadline(): void {
    if (!this.row) return;
    const nowMs = serverNow();
    const due = rowDeadline(this.row, nowMs);
    if (!due) {
      this.deadline = null;
      return;
    }
    let watch = this.deadline;
    if (!watch || watch.key !== due.key) {
      watch = { key: due.key, expiredAt: null, attempts: 0 };
      this.deadline = watch;
    }
    if (nowMs < due.atMs) return;
    if (watch.expiredAt === null) watch.expiredAt = nowMs;
    if (watch.attempts >= DEADLINE_CATCH_UP_MS.length) return;
    if (nowMs - watch.expiredAt < DEADLINE_CATCH_UP_MS[watch.attempts]) return;
    watch.attempts += 1;
    this.readRow(`deadline:${due.key.split(':')[0]}`);
  }

  // ── the field (Left / Rank / Avg) ───────────────────────────────────────

  requestFieldRead(): void {
    if (!this.readsField || !this.active || !this.live || !this.started) return;
    if (this.hidden || documentHidden()) {
      this.fieldDirty = true;
      return;
    }
    // One trailing read is already on its way; this bust rides it.
    if (this.fieldTimer) return;
    this.fieldTimerDeadlineMs = Date.now() + FIELD_READ_DELAY_MS;
    this.fieldTimer = setTimeout(() => {
      this.fieldTimer = null;
      this.fieldTimerDeadlineMs = Infinity;
      this.readField();
    }, FIELD_READ_DELAY_MS);
  }

  /** Paced settled-hand standings notification: leading edge fires immediately
   * when quiet, while sustained multi-table bursts coalesce into one trailing
   * read every STANDINGS_READ_MIN_INTERVAL_MS (2026-12-14). */
  onStandingsChanged(): void {
    if (!this.readsField || !this.active || !this.live) return;
    if (this.hidden || documentHidden()) {
      this.fieldDirty = true;
      return;
    }
    const now = Date.now();
    const elapsed = now - this.lastStandingsReadAt;
    if (!this.fieldInFlight && elapsed >= STANDINGS_READ_MIN_INTERVAL_MS) {
      this.lastStandingsReadAt = now;
      this.readField();
      return;
    }
    if (this.fieldInFlight) {
      // Never drop a real bust/chip change that arrived while a field read is
      // already in flight; runFieldReads() paces trailing reads to 5s.
      this.fieldPending = true;
      return;
    }
    const waitMs = Math.max(100, STANDINGS_READ_MIN_INTERVAL_MS - elapsed);
    const deadline = now + waitMs;
    if (this.fieldTimer && this.fieldTimerDeadlineMs <= deadline) return;
    if (this.fieldTimer) clearTimeout(this.fieldTimer);
    this.fieldTimerDeadlineMs = deadline;
    this.fieldTimer = setTimeout(() => {
      this.fieldTimer = null;
      this.fieldTimerDeadlineMs = Infinity;
      this.lastStandingsReadAt = Date.now();
      this.readField();
    }, waitMs);
  }

  readField(): void {
    if (!this.readsField || !this.active || !this.live) return;
    if (this.hidden || documentHidden()) {
      this.fieldDirty = true;
      return;
    }
    if (this.fieldTimer) {
      clearTimeout(this.fieldTimer);
      this.fieldTimer = null;
      this.fieldTimerDeadlineMs = Infinity;
    }
    if (this.fieldInFlight) {
      this.fieldPending = true;
      return;
    }
    this.fieldInFlight = true;
    void this.runFieldReads();
  }

  private async runFieldReads(): Promise<void> {
    let schedulePacedTrailing = false;
    try {
      do {
        this.fieldPending = false;
        this.fieldDirty = false;
        this.fieldStartedAt = Date.now();
        // Stamp lastStandingsReadAt on post-mount field reads so reconnect/
        // visibility/elimination refreshes also arm the 5s pacing floor against
        // immediate duplicate standings_changed reads, while preserving the
        // first post-mount leading-edge flush.
        if (this.fieldReadCount > 0) this.lastStandingsReadAt = Date.now();
        this.fieldReadCount += 1;
        await this.readFieldOnce();
        if (this.fieldPending && this.active && this.live && !this.hidden && !documentHidden()) {
          const anchor = Math.max(this.lastStandingsReadAt, this.fieldStartedAt);
          const elapsed = Date.now() - anchor;
          if (elapsed < STANDINGS_READ_MIN_INTERVAL_MS) {
            this.lastStandingsReadAt = anchor;
            this.fieldPending = false;
            schedulePacedTrailing = true;
            break;
          }
        }
      } while (this.fieldPending && this.active && this.live && !this.hidden && !documentHidden());
    } finally {
      this.fieldInFlight = false;
      if (this.fieldPending) {
        this.fieldPending = false;
        this.fieldDirty = true;
      }
      if (schedulePacedTrailing && this.active && this.live) {
        this.onStandingsChanged();
      }
    }
  }

  private async readFieldOnce(): Promise<void> {
    const seqAtStart = this.leftSeq;
    let rows: unknown = null;
    const controller = new AbortController();
    this.fieldRead = controller;
    try {
      // Fast-path (#13b): O(1)-payload aggregate RPC replaces full-roster scans.
      // Automatically falls back to coalesced `readTournamentStandings` when the
      // RPC is absent/unavailable or mocked out in unit fixtures.
      const summary = await readTournamentHudSummary(this.tournamentId, {
        topN: 50,
        signal: controller.signal,
        maxAgeMs: this.fieldReadCount <= 1 ? STANDINGS_TTL_CACHE_MS : 0,
      });
      if (summary.aborted || controller.signal.aborted || !this.active) {
        return;
      }
      if (summary.data) {
        const hero =
          this.userId && summary.data.hero && summary.data.hero.user_id === this.userId
            ? summary.data.hero
            : null;
        let heroRebuys: number | null = null;
        let heroBounty: number | null = null;
        let heroBountiesWon: number | null = null;
        let heroBountyEarnings: number | null = null;
        if (hero) {
          if (hero.rebuys != null && Number.isFinite(hero.rebuys) && hero.rebuys >= 0) {
            heroRebuys = Math.trunc(hero.rebuys);
          }
          if (
            hero.current_bounty != null &&
            Number.isFinite(hero.current_bounty) &&
            hero.current_bounty > 0
          ) {
            heroBounty = hero.current_bounty;
          }
          if (
            hero.bounties_collected != null &&
            Number.isFinite(hero.bounties_collected) &&
            hero.bounties_collected >= 0
          ) {
            heroBountiesWon = Math.trunc(hero.bounties_collected);
          }
          if (
            hero.bounty_winnings != null &&
            Number.isFinite(hero.bounty_winnings) &&
            hero.bounty_winnings > 0
          ) {
            heroBountyEarnings = hero.bounty_winnings;
          }
        }
        const bubble = this.leftPatch && this.leftPatch.seq > seqAtStart ? this.leftPatch : null;
        if (!bubble) this.leftPatch = null;
        this.paint.field(this.key, {
          remaining: bubble ? bubble.value : summary.data.active_count,
          avgStack: summary.data.active_count > 0 ? Math.trunc(summary.data.avg_stack) : 0,
          rank: hero ? hero.rank : null,
          heroRebuys,
          heroBounty,
          heroBountiesWon,
          heroBountyEarnings,
          topTenPercentStackCutoff: computeTopTenPercentStackCutoffFromSummary(summary.data),
        });
        return;
      }

      const { data, error } = await readTournamentStandings(
        this.tournamentId,
        'id, user_id, chips, status, rebuys, current_bounty, bounties_collected, bounty_winnings',
        true,
        controller.signal,
        this.fieldReadCount <= 1 ? { maxAgeMs: STANDINGS_TTL_CACHE_MS } : undefined
      );
      if (!error) rows = data;
      else if (this.active && !controller.signal.aborted) {
        recordTournamentStandingsReadFailure('hud', this.tournamentId);
      }
    } catch {
      if (this.active && !controller.signal.aborted) {
        recordTournamentStandingsReadFailure('hud', this.tournamentId);
      }
    } finally {
      if (this.fieldRead === controller) this.fieldRead = null;
    }
    if (!this.active || !Array.isArray(rows)) return;
    const field = rows as Array<{
      user_id: string;
      chips: number | null;
      rebuys?: number | null;
      current_bounty?: number | null;
      bounties_collected?: number | null;
      bounty_winnings?: number | null;
    }>;
    let totalChips = 0;
    let hero:
      | {
          user_id: string;
          chips: number | null;
          rebuys?: number | null;
          current_bounty?: number | null;
          bounties_collected?: number | null;
          bounty_winnings?: number | null;
        }
      | undefined;
    for (let i = 0; i < field.length; i += 1) {
      const r = field[i];
      const c = Number(r.chips ?? 0);
      if (Number.isFinite(c) && c > 0) totalChips += c;
      if (this.userId && r.user_id === this.userId) hero = r;
    }
    /* Rank = 1 + players with strictly more chips. Ties share the better
       rank, which is how every tournament lobby already counts it.
       Compute hero's competition rank in a single O(N) scan without cloning
       and sorting the entire tournament field on the main thread; for tiny
       fields or tests, tournamentChipRanks agrees identically. */
    let heroRank: number | null = null;
    let heroRebuys: number | null = null;
    let heroBounty: number | null = null;
    let heroBountiesWon: number | null = null;
    let heroBountyEarnings: number | null = null;
    if (hero) {
      const usedRebuys = Number(hero.rebuys);
      if (hero.rebuys != null && Number.isFinite(usedRebuys) && usedRebuys >= 0) {
        heroRebuys = Math.trunc(usedRebuys);
      }
      const head = Number(hero.current_bounty);
      if (hero.current_bounty != null && Number.isFinite(head) && head > 0) {
        heroBounty = head;
      }
      const kos = Number(hero.bounties_collected);
      if (hero.bounties_collected != null && Number.isFinite(kos) && kos >= 0) {
        heroBountiesWon = Math.trunc(kos);
      }
      const wonAmt = Number(hero.bounty_winnings);
      if (hero.bounty_winnings != null && Number.isFinite(wonAmt) && wonAmt > 0) {
        heroBountyEarnings = wonAmt;
      }
      if (field.length <= 16) {
        heroRank = tournamentChipRanks(field).get(hero.user_id) ?? null;
      } else {
        const heroChips = Number(hero.chips ?? 0);
        if (Number.isFinite(heroChips)) {
          let strictlyGreater = 0;
          for (let i = 0; i < field.length; i += 1) {
            const c = Number(field[i].chips ?? 0);
            if (Number.isFinite(c) && c > heroChips) strictlyGreater += 1;
          }
          heroRank = strictlyGreater + 1;
        }
      }
    }
    const topTenPercentStackCutoff = computeTopTenPercentStackCutoffFromStacks(
      field.map((r) => Number(r.chips ?? 0))
    );
    // A bubble count that arrived after this read began is the newer fact.
    const bubble = this.leftPatch && this.leftPatch.seq > seqAtStart ? this.leftPatch : null;
    if (!bubble) this.leftPatch = null;
    this.paint.field(this.key, {
      remaining: bubble ? bubble.value : field.length,
      avgStack: field.length ? Math.trunc(totalChips / field.length) : 0,
      rank: heroRank,
      heroRebuys,
      heroBounty,
      heroBountiesWon,
      heroBountyEarnings,
      topTenPercentStackCutoff,
    });
  }

  // ── timers ───────────────────────────────────────────────────────────────

  private clearReadTimer(): void {
    if (this.readTimer) clearTimeout(this.readTimer);
    this.readTimer = null;
  }

  /** A trailing field read that cannot run now is owed, not dropped. */
  private parkFieldTimer(): void {
    if (!this.fieldTimer) return;
    clearTimeout(this.fieldTimer);
    this.fieldTimer = null;
    this.fieldTimerDeadlineMs = Infinity;
    this.fieldDirty = true;
  }

  private stopTimers(): void {
    this.clearReadTimer();
    if (this.fieldTimer) clearTimeout(this.fieldTimer);
    this.fieldTimer = null;
    this.fieldTimerDeadlineMs = Infinity;
  }
}

interface TournamentHUDInnerProps extends TournamentHUDProps {
  userId: string | undefined;
}

function areTournamentHudPropsEqual(
  prev: TournamentHUDInnerProps,
  next: TournamentHUDInnerProps
): boolean {
  return (
    prev.tournamentId === next.tournamentId &&
    prev.userId === next.userId &&
    prev.playersRemaining === next.playersRemaining &&
    prev.averageStack === next.averageStack &&
    prev.spinPrizePool === next.spinPrizePool &&
    (prev.hidden ?? false) === (next.hidden ?? false) &&
    (prev.collapsed ?? false) === (next.collapsed ?? false) &&
    (prev.closed ?? false) === (next.closed ?? false) &&
    (prev.showStackInBB ?? prev.dockOptions?.showStackInBB ?? false) ===
      (next.showStackInBB ?? next.dockOptions?.showStackInBB ?? false) &&
    (prev.connectionStale ?? prev.dockOptions?.connectionStale ?? false) ===
      (next.connectionStale ?? next.dockOptions?.connectionStale ?? false) &&
    (prev.handForHandFallback ?? prev.dockOptions?.handForHandFallback ?? false) ===
      (next.handForHandFallback ?? next.dockOptions?.handForHandFallback ?? false) &&
    (prev.arrivedByMoveAtMs ?? prev.dockOptions?.arrivedByMoveAtMs) ===
      (next.arrivedByMoveAtMs ?? next.dockOptions?.arrivedByMoveAtMs) &&
    (prev.breakPhase ?? prev.dockOptions?.breakPhase ?? null) ===
      (next.breakPhase ?? next.dockOptions?.breakPhase ?? null) &&
    (prev.breakTablesFinishing ?? prev.dockOptions?.breakTablesFinishing ?? null) ===
      (next.breakTablesFinishing ?? next.dockOptions?.breakTablesFinishing ?? null) &&
    (prev.tableHandLive ?? prev.dockOptions?.tableHandLive ?? false) ===
      (next.tableHandLive ?? next.dockOptions?.tableHandLive ?? false) &&
    areEngineHudSnapshotsEqual(
      prev.engineHudSnapshot ?? prev.dockOptions?.engineHudSnapshot,
      next.engineHudSnapshot ?? next.dockOptions?.engineHudSnapshot
    ) &&
    (prev.heroToAct ?? prev.dockOptions?.heroToAct ?? false) ===
      (next.heroToAct ?? next.dockOptions?.heroToAct ?? false) &&
    Boolean(prev.onToggleCollapsed) === Boolean(next.onToggleCollapsed) &&
    Boolean(prev.onSetCollapsed ?? prev.dockOptions?.onSetCollapsed) ===
      Boolean(next.onSetCollapsed ?? next.dockOptions?.onSetCollapsed) &&
    Boolean(prev.onClose) === Boolean(next.onClose) &&
    Boolean(prev.onSnapshot) === Boolean(next.onSnapshot)
  );
}

const TournamentHUDInner = memo(function TournamentHUDInner({
  tournamentId,
  userId,
  playersRemaining,
  averageStack,
  spinPrizePool,
  hidden = false,
  collapsed = false,
  closed = false,
  onToggleCollapsed,
  onSetCollapsed: onSetCollapsedProp,
  onClose,
  onSnapshot,
  showStackInBB: showStackInBBProp,
  connectionStale: connectionStaleProp,
  handForHandFallback: handForHandFallbackProp,
  arrivedByMoveAtMs: arrivedByMoveAtMsProp,
  breakPhase: breakPhaseProp,
  breakTablesFinishing: breakTablesFinishingProp,
  tableHandLive: tableHandLiveProp,
  engineHudSnapshot: engineHudSnapshotProp,
  heroToAct: heroToActProp,
  dockOptions,
}: TournamentHUDInnerProps) {
  const onSetCollapsed = onSetCollapsedProp ?? dockOptions?.onSetCollapsed;
  const heroToAct = heroToActProp ?? dockOptions?.heroToAct ?? false;
  const showStackInBB = showStackInBBProp ?? dockOptions?.showStackInBB ?? false;
  const connectionStale = connectionStaleProp ?? dockOptions?.connectionStale ?? false;
  const handForHandFallback = handForHandFallbackProp ?? dockOptions?.handForHandFallback ?? false;
  const arrivedByMoveAtMs = arrivedByMoveAtMsProp ?? dockOptions?.arrivedByMoveAtMs;
  const breakPhase = breakPhaseProp ?? dockOptions?.breakPhase ?? null;
  const breakTablesFinishing =
    breakTablesFinishingProp ?? dockOptions?.breakTablesFinishing ?? null;
  const tableHandLive = tableHandLiveProp ?? dockOptions?.tableHandLive;
  const rawEngineHudSnapshot = engineHudSnapshotProp ?? dockOptions?.engineHudSnapshot ?? null;
  const engineHudSnapshot =
    rawEngineHudSnapshot &&
    (!rawEngineHudSnapshot.tournamentId || rawEngineHudSnapshot.tournamentId === tournamentId)
      ? rawEngineHudSnapshot
      : null;
  // Rank always needs the full field, even when a caller supplies Left / Avg.
  const readsField = true;
  const scopeKey = scopeKeyOf(tournamentId, userId);
  const [shown, setShown] = useState<{ key: string; row: Tournament } | null>(() => {
    const warmRow =
      readWarmHudCache(tournamentId, userId)?.row ??
      readMoveHandoff(tournamentId, userId, arrivedByMoveAtMs)?.row ??
      null;
    return warmRow ? { key: scopeKey, row: warmRow } : null;
  });
  const [field, setField] = useState<(HudField & { key: string }) | null>(() => {
    const warmField =
      readWarmHudCache(tournamentId, userId)?.field ??
      readMoveHandoff(tournamentId, userId, arrivedByMoveAtMs)?.field ??
      null;
    return warmField ? { key: scopeKey, ...warmField } : null;
  });
  /* THE POP-UP (Dan, 2027-01-01). Your Rank and Prize Pool open one sheet on
     their own tab; the same key again shuts it. It never outlives the bar it
     hangs from, and it snaps shut the moment the decision is the player's. */
  const [ladder, setLadder] = useState<LadderTab | null>(null);
  const lastLadderTab = useRef<LadderTab>('ranking');
  const ladderEverOpen = useRef(false);
  if (ladder) {
    lastLadderTab.current = ladder;
    ladderEverOpen.current = true;
  }
  const hasFigures = shown !== null;
  useEffect(() => {
    if (hasFigures && !hidden) void loadLadderSheet().catch(() => undefined);
  }, [hasFigures, hidden]);
  const pressLadder = (tab: LadderTab) => setLadder((now) => (now === tab ? null : tab));
  useEffect(() => {
    if (hidden || collapsed || closed || heroToAct) setLadder(null);
  }, [hidden, collapsed, closed, heroToAct, tournamentId]);
  const [, setBoundaryTick] = useState(0); // bumps only when structural boundaries flip
  const [channelDropped, setChannelDropped] = useState(false);
  const [browserOffline, setBrowserOffline] = useState(
    () => typeof navigator !== 'undefined' && navigator.onLine === false
  );
  const [mysteryInventory, setMysteryInventory] = useState<{
    tournamentId: string;
    inventory: MysteryBountyInventory;
  } | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const milestonePrevRef = useRef<{
    scopeKey: string;
    level: number | null;
    isBreak: boolean;
    waitingForTables: boolean;
    handForHand: boolean;
    bubbleState: string | undefined;
    addOnOpen: boolean;
  } | null>(null);
  const announcementTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clockStoreRef = useRef<HudClockStore | null>(null);
  if (!clockStoreRef.current) clockStoreRef.current = createHudClockStore();
  const feedRef = useRef<HudFeed | null>(null);
  const onSnapshotRef = useRef(onSnapshot);
  onSnapshotRef.current = onSnapshot;
  const onToggleCollapsedRef = useRef(onToggleCollapsed);
  onToggleCollapsedRef.current = onToggleCollapsed;
  const onSetCollapsedRef = useRef(onSetCollapsed);
  onSetCollapsedRef.current = onSetCollapsed;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const suppressClickRef = useRef(false);
  const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestRowRef = useRef<Tournament | null>(null);
  const latestFieldRef = useRef<HudField | null>(null);
  const lastBoundarySigRef = useRef<string>('');
  const lastSnapshotRef = useRef<{ sig: string; endsAtMs: number | null } | null>(null);
  /** When this dock first read zero for the running level; null while it counts. */
  const levelZeroSinceRef = useRef<number | null>(null);
  const readClockRef = useRef<() => HudClockSnapshot>(() => ({
    clockText: '--:--',
    clockColor: '#9aa5b3',
    paused: false,
    isWordClock: false,
    windowBanner: '',
    urgent: null,
  }));

  // Only this owner's answers are ever drawn: a row read for another event or
  // another account is not this bar's row, however recently it arrived.
  const row = shown && shown.key === scopeKey ? shown.row : null;
  const fieldNow = field && field.key === scopeKey ? field : null;
  latestRowRef.current = row;
  latestFieldRef.current = fieldNow;
  const status = String(row?.status ?? '').toUpperCase();
  const live = !isTerminal(status);
  const running = status === 'RUNNING';
  const isSyncingClock = Boolean(connectionStale || channelDropped || browserOffline);
  const nowMs = serverNow();
  // Gate all Engine WS HUD overrides behind ONE freshness predicate so a
  // disconnected/stale WS snapshot can never shadow newer REST standings.
  const freshEngineHud = useMemo<TournamentEngineHudSnapshot | null>(() => {
    if (!engineHudSnapshot || isSyncingClock) return null;
    const stampMs = engineHudSnapshot.snapshotServerTimeMs ?? engineHudSnapshot.updatedAtMs;
    if (typeof stampMs === 'number' && Number.isFinite(stampMs) && stampMs > 0) {
      if (nowMs - stampMs > ENGINE_HUD_SNAPSHOT_MAX_AGE_MS) return null;
    }
    return engineHudSnapshot;
  }, [engineHudSnapshot, isSyncingClock, nowMs]);
  const liveHandForHand = useTournamentHandForHand(tournamentId, userId, running && !hidden);
  const handForHand =
    liveHandForHand ??
    (typeof freshEngineHud?.handForHand === 'boolean'
      ? freshEngineHud.handForHand
      : handForHandFallback === true
        ? true
        : null);

  useEffect(() => {
    if (!hidden && running) recordClockSkewSample('hud');
  }, [hidden, running]);

  const isMysteryBountyEvent = isMysteryBountyTableRow(row);
  useEffect(() => {
    if (hidden || !live || !tournamentId || !isMysteryBountyEvent) return;
    let cancelled = false;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const loadInventory = () => {
      void MysteryBountyService.getInventory(tournamentId)
        .then((inventory) => {
          if (!cancelled && inventory) {
            setMysteryInventory({ tournamentId, inventory });
          }
        })
        .catch(() => {
          /* optional mystery bounty enrichment */
        });
    };
    const scheduleRefresh = () => {
      if (refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        if (!cancelled) loadInventory();
      }, 2_000);
    };
    loadInventory();
    const stopUpdate = masterBus.subscribe('TOURNAMENT_UPDATED', ({ payload }) => {
      if (payload?.tournamentId === tournamentId) loadInventory();
    });
    const stopElim = masterBus.subscribe('PLAYER_ELIMINATED', ({ payload }) => {
      if (payload?.tournamentId === tournamentId) scheduleRefresh();
    });
    return () => {
      cancelled = true;
      if (refreshTimer) clearTimeout(refreshTimer);
      stopUpdate();
      stopElim();
    };
  }, [hidden, live, tournamentId, isMysteryBountyEvent]);

  useEffect(() => {
    return () => {
      if (suppressClickTimerRef.current) clearTimeout(suppressClickTimerRef.current);
      if (announcementTimerRef.current) clearTimeout(announcementTimerRef.current);
    };
  }, []);

  // ── One feed per tournament, per account, per mount ──
  useEffect(() => {
    if (!tournamentId) return;
    const feed = new HudFeed(tournamentId, userId, readsField, {
      row: (key, next) => {
        writeWarmHudRow(tournamentId, userId, next);
        setShown({ key, row: next });
      },
      field: (key, next) => {
        writeWarmHudField(tournamentId, userId, next);
        setField((prev) =>
          prev &&
          prev.key === key &&
          prev.remaining === next.remaining &&
          prev.avgStack === next.avgStack &&
          prev.rank === next.rank &&
          (prev.heroRebuys ?? null) === (next.heroRebuys ?? null) &&
          (prev.heroBounty ?? null) === (next.heroBounty ?? null) &&
          (prev.heroBountiesWon ?? null) === (next.heroBountiesWon ?? null) &&
          (prev.heroBountyEarnings ?? null) === (next.heroBountyEarnings ?? null) &&
          (prev.topTenPercentStackCutoff ?? null) === (next.topTenPercentStackCutoff ?? null)
            ? prev
            : { key, ...next }
        );
      },
      left: (key, remaining) => {
        writeWarmHudRemaining(tournamentId, userId, remaining);
        setField((prev) =>
          prev && prev.key === key
            ? prev.remaining === remaining
              ? prev
              : { ...prev, remaining }
            : { key, remaining, avgStack: null, rank: null }
        );
      },
      clearHero: (key) => {
        setField((prev) => {
          if (!prev || prev.key !== key) return prev;
          if (
            prev.rank === null &&
            prev.heroRebuys === null &&
            (prev.heroBounty ?? null) === null &&
            (prev.heroBountiesWon ?? null) === null &&
            (prev.heroBountyEarnings ?? null) === null
          ) {
            return prev;
          }
          const next = {
            ...prev,
            rank: null,
            heroRebuys: null,
            heroBounty: null,
            heroBountiesWon: null,
            heroBountyEarnings: null,
          };
          writeWarmHudField(tournamentId, userId, next);
          return next;
        });
      },
    });
    feedRef.current = feed;
    return () => {
      feed.retire();
      writeMoveHandoff(tournamentId, userId, latestRowRef.current, latestFieldRef.current);
      if (feedRef.current === feed) feedRef.current = null;
      setShown((prev) => (prev && prev.key === feed.key ? null : prev));
      setField((prev) => (prev && prev.key === feed.key ? null : prev));
    };
  }, [tournamentId, userId, readsField]);

  useEffect(() => {
    const feed = feedRef.current;
    if (!feed || !live) return;
    return subscribeTournamentStandings(tournamentId, () => feed.onStandingsChanged());
  }, [scopeKey, tournamentId, readsField, live]);

  // ── On screen or not: starts the feed, parks it, and catches it up ──
  useEffect(() => {
    feedRef.current?.setHidden(hidden);
  }, [scopeKey, readsField, hidden]);

  // ── Listeners, only while the event can still change ──
  useEffect(() => {
    const feed = feedRef.current;
    if (!feed || !live) return;
    const mine = (payload: { tournamentId?: unknown } | null | undefined) =>
      payload?.tournamentId === feed.tournamentId;
    const stops: Array<() => void> = [
      // The relay converts the engine's index to the DISPLAY level; undo it once.
      masterBus.subscribe('BLIND_LEVEL_CHANGE', ({ payload }) => {
        if (!mine(payload)) return;
        const display = wholeNumberOf(payload.level);
        feed.onLevel(display !== null && display >= 1 ? display - 1 : null);
      }),
      // The engine's own table socket carries the same level, index and all.
      masterBus.subscribe('TOURNAMENT_LEVEL_UP', ({ payload }) => {
        const data = (payload ?? {}) as Record<string, unknown>;
        if ((data.tournament_id ?? data.tournamentId) !== feed.tournamentId) return;
        feed.onLevel(wholeNumberOf(data.new_level ?? data.newLevel));
      }),
      masterBus.subscribe('TOURNAMENT_BREAK', ({ payload }) => {
        if (!mine(payload)) return;
        const endsAt = (payload as { breakEndsAt?: unknown }).breakEndsAt;
        feed.onBreakStarted(typeof endsAt === 'string' && epochMs(endsAt) !== null ? endsAt : null);
      }),
      masterBus.subscribe('TOURNAMENT_BREAK_END', ({ payload }) => {
        if (mine(payload)) feed.onBreakEnded();
      }),
      masterBus.subscribe('PLAYER_ELIMINATED', ({ payload }) => {
        if (!mine(payload)) return;
        const eliminatedId = typeof payload?.userId === 'string' ? payload.userId : undefined;
        feed.onElimination(eliminatedId);
      }),
      masterBus.subscribe('TOURNAMENT_UPDATED', ({ payload }) => {
        if (!mine(payload)) return;
        const left = wholeNumberOf((payload as { playersRemaining?: unknown }).playersRemaining);
        feed.onUpdated(String(payload.status ?? ''), left);
      }),
    ];
    // The engine link coming BACK, not its first connect: the mount read has that.
    let connected = engineChannelClient.getStatus() === 'connected';
    let dropped = false;
    setChannelDropped(false);
    stops.push(
      engineChannelClient.onStatusChange((next) => {
        if (next === 'connected') {
          if (dropped) feed.catchUp('engine-reconnected');
          connected = true;
          dropped = false;
          setChannelDropped(false);
        } else if (connected) {
          connected = false;
          dropped = true;
          setChannelDropped(true);
        }
      })
    );
    const onVisibility = () => feed.onDocumentVisibility();
    const onOnline = () => {
      setBrowserOffline(false);
      feed.catchUp('browser-online');
    };
    const onOffline = () => setBrowserOffline(true);
    document.addEventListener('visibilitychange', onVisibility);
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
    }
    return () => {
      for (const stop of stops) stop();
      document.removeEventListener('visibilitychange', onVisibility);
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('offline', onOffline);
      }
    };
  }, [scopeKey, readsField, live]);

  // ── The one-second clock: only while on screen, and only a live event ──
  useEffect(() => {
    const feed = feedRef.current;
    // `hidden` returns null below, so a hidden HUD ticking once a second would
    // re-render nothing, on every open table (2026-08-25 audit).
    if (hidden || !live || !feed) return;
    const clock = setInterval(() => {
      if (documentHidden()) return;
      feed.tick();
      if (!running) return;
      clockStoreRef.current?.notify();
      const curRow = latestRowRef.current;
      if (!curRow) return;
      const tickNow = serverNow();
      const tickLevel = tournamentService.getCurrentLevelState(curRow, tickNow);
      const tickPause = hudPause(curRow, tickNow);
      const tickIsBreak = tickPause.kind !== 'none' || !!tickLevel?.currentLevel?.isBreak;
      const tickFrozen = maintenanceClockFrozen();
      const tickLastRebuy = Boolean(
        !tickIsBreak &&
        !tickFrozen &&
        isLastRebuyLevel(curRow, tickNow, latestFieldRef.current?.heroRebuys ?? null)
      );
      const tickAddOnOpen = addOnWindowOpen(curRow, tickNow);
      const tickNextBreakSec = tickIsBreak ? null : nextSynchronizedBreakSeconds(curRow, tickNow);
      const tickNextBreakMin =
        tickNextBreakSec !== null
          ? tickNextBreakSec < 60
            ? 0
            : Math.ceil(tickNextBreakSec / 60)
          : null;
      if (
        tickIsBreak ||
        tickAddOnOpen ||
        (tickLevel?.nextLevel?.isBreak && tickLevel.timeRemainingSeconds <= 60) ||
        (tickNextBreakSec !== null && tickNextBreakSec <= 60)
      ) {
        boostTournamentCobaltArtPriority();
      }
      const tickPauseEnd = tickPause.kind !== 'none' ? (tickPause.endsAtMs ?? '') : '';
      const sig = `${tickLevel?.levelIndex ?? -1}|${tickPause.kind}|${tickPauseEnd}|${tickIsBreak}|${tickFrozen}|${tickLastRebuy}|${tickAddOnOpen}|${tickNextBreakMin ?? ''}`;
      if (sig !== lastBoundarySigRef.current) {
        lastBoundarySigRef.current = sig;
        setBoundaryTick((n) => (n + 1) % 3600);
      }
    }, TICK_MS);
    return () => clearInterval(clock);
  }, [scopeKey, readsField, hidden, live, running]);

  const shownPaid = useMemo(() => {
    if (!row) return null;
    const authoritative = tournamentPaidPlaces(row);
    if (authoritative !== null) return authoritative;
    if (isSatelliteEvent(row)) return null;
    const finalized =
      freshEngineHud?.prizePoolFinalized === true || row.prize_pool_finalized === true;
    if (!isSpinTournament(row) && !finalized) return null;
    const wsPaid = freshEngineHud?.paidPlaces;
    return typeof wsPaid === 'number' && Number.isFinite(wsPaid) && wsPaid > 0
      ? Math.trunc(wsPaid)
      : null;
  }, [row, freshEngineHud?.paidPlaces, freshEngineHud?.prizePoolFinalized]);
  /* THE SEAT BUBBLE (2026-12-09): a satellite's dock says how many seats the
     plan pays (frozen, or the current pool's projection while entry is open)
     and how far the field is from them, with the left over when there is one.
     The same read Rewards prints; nothing for any other event. */
  const satellitePlan = useSatellitePlanFor(hidden ? null : row).plan;

  const levelState = row ? tournamentService.getCurrentLevelState(row, nowMs) : null;
  const curFromRow = levelState?.currentLevel ?? null;
  const next = levelState?.nextLevel ?? null;
  const pause = row && running ? hudPause(row, nowMs) : ({ kind: 'none' } as HudPause);
  const resolvedLevelIndex =
    freshEngineHud?.levelIndex !== undefined
      ? freshEngineHud.levelIndex
      : freshEngineHud?.levelNumber !== undefined
        ? Math.max(0, freshEngineHud.levelNumber - 1)
        : (levelState?.levelIndex ?? null);
  const wsBreak = freshEngineHud?.isBreak === true;
  const effectivePause: HudPause =
    pause.kind !== 'none'
      ? pause
      : running && wsBreak
        ? {
            kind: 'break',
            endsAtMs:
              freshEngineHud?.breakPhase === 'last_hand'
                ? null
                : (freshEngineHud?.breakEndsAtMs ?? null),
          }
        : ({ kind: 'none' } as HudPause);
  const paused = effectivePause.kind !== 'none';
  /** A break row written into the blind ladder itself. */
  const ladderBreak = !!curFromRow?.isBreak && !wsBreak;
  const isBreak = paused || ladderBreak || wsBreak;
  const cur =
    curFromRow && !ladderBreak
      ? {
          ...curFromRow,
          smallBlind: freshEngineHud?.smallBlind ?? curFromRow.smallBlind,
          bigBlind: freshEngineHud?.bigBlind ?? curFromRow.bigBlind,
          ante: freshEngineHud?.ante ?? curFromRow.ante,
        }
      : freshEngineHud?.smallBlind && freshEngineHud?.bigBlind && !ladderBreak
        ? {
            level: (resolvedLevelIndex ?? 0) + 1,
            smallBlind: freshEngineHud.smallBlind,
            bigBlind: freshEngineHud.bigBlind,
            ante: freshEngineHud.ante ?? 0,
            durationMinutes: 10,
            isBreak: false,
          }
        : curFromRow;
  const remaining =
    freshEngineHud?.levelEndsAtMs && freshEngineHud.levelEndsAtMs > 0
      ? Math.max(0, (freshEngineHud.levelEndsAtMs - nowMs) / 1000)
      : levelState && Number.isFinite(levelState.timeRemainingSeconds)
        ? Math.max(0, levelState.timeRemainingSeconds)
        : 0;
  const shownPlayers =
    playersRemaining !== undefined
      ? playersRemaining
      : /* PLAYERS LEFT IS THE RECORDED FIELD (2026-12-22). An engine build that
           counts chairs loses every player a table break is moving, and near the
           bubble that said "In The Money" with 134 in and 126 paid. Its number is
           used only when the engine says it is the recorded field. */
        ((freshEngineHud?.playersRecorded === true ? freshEngineHud.playersRemaining : undefined) ??
        fieldNow?.remaining ??
        undefined);
  const engineOrFieldAvg =
    freshEngineHud?.averageStack !== undefined
      ? Math.trunc(freshEngineHud.averageStack)
      : (fieldNow?.avgStack ?? undefined);
  // An average stack is whole chips whoever supplies it (Dan 2026-11-14).
  const shownAvg = averageStack !== undefined ? Math.trunc(averageStack) : engineOrFieldAvg;
  /** Dan 2026-08-30: "IT SHOULD ALSO SAY YOUR CURRENT RANK AFTER THE COUNTDOWN
      CLOCK AND BEFORE HOW MANY ARE LEFT." Null while the hero holds no live
      stack in this event (observer, eliminated). */
  const shownRank = fieldNow?.rank ?? null;
  const nextBreakSecs = running && !isBreak ? nextSynchronizedBreakSeconds(row, nowMs) : null;
  const nextBreakMinBucket =
    nextBreakSecs !== null ? (nextBreakSecs < 60 ? 0 : Math.ceil(nextBreakSecs / 60)) : null;
  const effectiveBreakPhase = freshEngineHud?.breakPhase ?? breakPhase;
  const effectiveBreakTablesFinishing = freshEngineHud?.tablesFinishing ?? breakTablesFinishing;
  const waitingForOtherTables = Boolean(
    running &&
    effectivePause.kind === 'break' &&
    effectivePause.endsAtMs === null &&
    tableHandLive === false &&
    (effectiveBreakPhase === 'last_hand' ||
      (typeof effectiveBreakTablesFinishing === 'number' && effectiveBreakTablesFinishing > 0))
  );
  const addOnOpenNow = Boolean(
    row &&
    (typeof freshEngineHud?.isAddOnPeriod === 'boolean'
      ? freshEngineHud.isAddOnPeriod || addOnWindowOpen(row, nowMs)
      : addOnWindowOpen(row, nowMs))
  );
  const bubbleMeta = formatMttBubbleLabel(
    shownPaid,
    shownPlayers,
    Boolean(satellitePlan),
    spinPrizePool !== undefined
  );

  useEffect(() => {
    if (hidden || !row) return;
    if (
      isBreak ||
      addOnOpenNow ||
      (next?.isBreak && remaining <= 60) ||
      (nextBreakSecs !== null && nextBreakSecs <= 60)
    ) {
      boostTournamentCobaltArtPriority();
    }
  }, [hidden, row, isBreak, addOnOpenNow, next?.isBreak, remaining, nextBreakSecs]);

  // Debounced polite screen-reader announcer for discrete tournament milestones
  // (never triggered by 1 Hz countdown ticks). Cancels pending timers and resets
  // baseline across tournament switches or hidden-tab cycles so stale milestones
  // never fire on return.
  const currentLevelForAnnounce = resolvedLevelIndex !== null ? resolvedLevelIndex + 1 : null;
  useEffect(() => {
    if (announcementTimerRef.current) {
      clearTimeout(announcementTimerRef.current);
      announcementTimerRef.current = null;
    }
    milestonePrevRef.current = null;
    setLiveAnnouncement('');
  }, [scopeKey]);
  useEffect(() => {
    if (hidden) {
      if (announcementTimerRef.current) {
        clearTimeout(announcementTimerRef.current);
        announcementTimerRef.current = null;
      }
      milestonePrevRef.current = null;
      return;
    }
    if (!row) return;
    const prev = milestonePrevRef.current;
    const nextState = {
      scopeKey,
      level: currentLevelForAnnounce,
      isBreak,
      waitingForTables: waitingForOtherTables,
      handForHand: handForHand === true,
      bubbleState: bubbleMeta.state,
      addOnOpen: addOnOpenNow,
    };
    milestonePrevRef.current = nextState;
    if (!prev || prev.scopeKey !== scopeKey) return;
    let message = '';
    if (!prev.isBreak && nextState.isBreak) {
      message = nextState.waitingForTables
        ? 'Break Starting, Waiting For Other Tables'
        : 'Tournament Break Started';
    } else if (prev.isBreak && !nextState.isBreak) {
      message =
        nextState.level !== null ? `Play Resumed, Level ${nextState.level}` : 'Play Resumed';
    } else if (!prev.waitingForTables && nextState.waitingForTables) {
      message = 'Waiting For Other Tables To Finish';
    } else if (!prev.addOnOpen && nextState.addOnOpen) {
      message = 'Add-On Period Open';
    } else if (!prev.handForHand && nextState.handForHand) {
      message = 'Hand For Hand Play';
    } else if (prev.bubbleState !== 'bubble' && nextState.bubbleState === 'bubble') {
      message = 'On The Bubble';
    } else if (prev.bubbleState !== 'itm' && nextState.bubbleState === 'itm') {
      message = 'In The Money';
    } else if (
      prev.level !== null &&
      nextState.level !== null &&
      nextState.level !== prev.level &&
      !nextState.isBreak
    ) {
      const blindsNote =
        cur && !ladderBreak
          ? `, Blinds ${fmtChips(cur.smallBlind)} / ${fmtChips(cur.bigBlind)}`
          : '';
      message = `Level ${nextState.level}${blindsNote}`;
    }
    if (!message) return;
    if (announcementTimerRef.current) clearTimeout(announcementTimerRef.current);
    announcementTimerRef.current = setTimeout(() => {
      announcementTimerRef.current = null;
      setLiveAnnouncement(message);
    }, 600);
  }, [
    hidden,
    row,
    scopeKey,
    currentLevelForAnnounce,
    isBreak,
    waitingForOtherTables,
    handForHand,
    bubbleMeta.state,
    addOnOpenNow,
    cur,
    ladderBreak,
  ]);

  const isClockPaused = Boolean(
    !running || paused || maintenanceClockFrozen() || freshEngineHud?.isClockPaused === true
  );
  const snapshotEndsAtMs = !row
    ? null
    : effectivePause.kind !== 'none'
      ? effectivePause.endsAtMs
      : running && !maintenanceClockFrozen() && freshEngineHud?.isClockPaused !== true
        ? freshEngineHud?.levelEndsAtMs && freshEngineHud.levelEndsAtMs > 0
          ? freshEngineHud.levelEndsAtMs
          : Math.round((nowMs + remaining * 1000) / 1000) * 1000
        : null;
  const snapshotCurrentBlinds =
    ladderBreak || !cur ? null : `${fmtChips(cur.smallBlind)} / ${fmtChips(cur.bigBlind)}`;
  const snapshotNextBlinds = next
    ? next.isBreak
      ? 'Break'
      : `${fmtChips(next.smallBlind)} / ${fmtChips(next.bigBlind)}${next.ante > 0 ? ` Ante ${fmtChips(next.ante)}` : ''}`
    : null;
  const snapshotLevelNumber = resolvedLevelIndex !== null ? resolvedLevelIndex + 1 : null;
  const lastRebuyLevel = Boolean(
    row &&
    !isBreak &&
    !maintenanceClockFrozen() &&
    isLastRebuyLevel(row, nowMs, fieldNow?.heroRebuys ?? null)
  );
  const pauseEndKey = effectivePause.kind !== 'none' ? (effectivePause.endsAtMs ?? '') : '';
  lastBoundarySigRef.current = row
    ? `${resolvedLevelIndex ?? -1}|${effectivePause.kind}|${pauseEndKey}|${isBreak}|${maintenanceClockFrozen()}|${lastRebuyLevel}|${addOnOpenNow}|${nextBreakMinBucket ?? ''}`
    : '';
  const snapshotSig = row
    ? JSON.stringify([
        scopeKey,
        tournamentId,
        lastRebuyLevel,
        snapshotLevelNumber,
        isBreak,
        snapshotCurrentBlinds,
        snapshotNextBlinds,
        isClockPaused,
        shownPlayers ?? null,
        shownAvg ?? null,
        shownRank ?? null,
        cur?.smallBlind ?? null,
        cur?.bigBlind ?? null,
        cur?.ante ?? null,
        handForHand ?? null,
        fieldNow?.heroBountiesWon ?? null,
        fieldNow?.heroBountyEarnings ?? null,
        fieldNow?.topTenPercentStackCutoff ?? null,
        row.status === 'RUNNING',
        snapshotEndsAtMs !== null,
      ])
    : '';

  useEffect(() => {
    const cb = onSnapshotRef.current;
    if (!cb) return;
    // Keep the last confirmed snapshot alive while this table tab is hidden in
    // single-view multi-tabling so background action pills retain their
    // "Last Level For Rebuy" warning instead of extinguishing on tab switch.
    if (!row) {
      if (lastSnapshotRef.current !== null) {
        lastSnapshotRef.current = null;
        cb(null);
      }
      return;
    }
    if (hidden) return;
    const prev = lastSnapshotRef.current;
    const endsShifted =
      prev === null ||
      (prev.endsAtMs === null) !== (snapshotEndsAtMs === null) ||
      (prev.endsAtMs !== null &&
        snapshotEndsAtMs !== null &&
        Math.abs(snapshotEndsAtMs - prev.endsAtMs) >= 2000);
    if (prev && prev.sig === snapshotSig && !endsShifted) return;
    lastSnapshotRef.current = { sig: snapshotSig, endsAtMs: snapshotEndsAtMs };
    cb({
      tournamentId,
      lastRebuyLevel,
      levelNumber: snapshotLevelNumber,
      isBreak,
      currentBlindsLabel: snapshotCurrentBlinds,
      nextBlindsLabel: snapshotNextBlinds,
      levelEndsAtMs: snapshotEndsAtMs,
      isClockPaused,
      playersRemaining: shownPlayers ?? null,
      averageStack: shownAvg ?? null,
      heroRank: shownRank ?? null,
      currentSmallBlind: cur?.smallBlind ?? null,
      currentBigBlind: cur?.bigBlind ?? null,
      currentAnte: cur?.ante ?? null,
      handForHand: handForHand ?? null,
      isRunning: row.status === 'RUNNING',
      heroBountiesWon: fieldNow?.heroBountiesWon ?? null,
      heroBountyEarnings: fieldNow?.heroBountyEarnings ?? null,
      topTenPercentStackCutoff: fieldNow?.topTenPercentStackCutoff ?? null,
    });
  }, [
    hidden,
    row,
    tournamentId,
    lastRebuyLevel,
    snapshotSig,
    snapshotEndsAtMs,
    snapshotLevelNumber,
    isBreak,
    snapshotCurrentBlinds,
    snapshotNextBlinds,
    isClockPaused,
    shownPlayers,
    shownAvg,
    shownRank,
    fieldNow?.heroBountiesWon,
    fieldNow?.heroBountyEarnings,
    fieldNow?.topTenPercentStackCutoff,
    cur?.smallBlind,
    cur?.bigBlind,
    cur?.ante,
    handForHand,
  ]);

  useEffect(
    () => () => {
      if (lastSnapshotRef.current !== null) {
        lastSnapshotRef.current = null;
        onSnapshotRef.current?.(null);
      }
    },
    []
  );

  const toggle = onToggleCollapsed
    ? () => {
        if (suppressClickRef.current) {
          suppressClickRef.current = false;
          return;
        }
        onToggleCollapsedRef.current?.();
      }
    : undefined;
  const close = onClose ? () => onCloseRef.current?.() : undefined;

  const canSwipeDock = Boolean(onToggleCollapsed || onSetCollapsed);
  const handleTouchStart = canSwipeDock
    ? (event: TouchEvent<HTMLDivElement>) => {
        if (event.touches.length !== 1) {
          touchStartRef.current = null;
          return;
        }
        if ((event.target as Element | null)?.closest('.tournament-dock__close')) {
          touchStartRef.current = null;
          return;
        }
        const t = event.touches[0];
        touchStartRef.current = { x: t.clientX, y: t.clientY };
      }
    : undefined;
  const handleTouchMove = canSwipeDock
    ? (event: TouchEvent<HTMLDivElement>) => {
        const start = touchStartRef.current;
        if (!start || event.touches.length !== 1) return;
        const t = event.touches[0];
        const dx = t.clientX - start.x;
        const dy = t.clientY - start.y;
        // Stop horizontal multi-table swipe handlers from fighting vertical dock drags.
        if (Math.abs(dy) >= 16 && Math.abs(dy) > Math.abs(dx) * 1.25) {
          event.stopPropagation();
        }
      }
    : undefined;
  const handleTouchEnd = canSwipeDock
    ? (event: TouchEvent<HTMLDivElement>) => {
        const start = touchStartRef.current;
        touchStartRef.current = null;
        if (!start || event.changedTouches.length === 0) return;
        const t = event.changedTouches[0];
        const dx = t.clientX - start.x;
        const dy = t.clientY - start.y;
        if (Math.abs(dy) < 24 || Math.abs(dy) <= Math.abs(dx) * 1.25) return;
        event.stopPropagation();
        const wantCollapsed = dy > 0;
        if (wantCollapsed === collapsed) return;
        suppressClickRef.current = true;
        if (suppressClickTimerRef.current) clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = setTimeout(() => {
          suppressClickRef.current = false;
        }, 350);
        if (onSetCollapsedRef.current) {
          onSetCollapsedRef.current(wantCollapsed);
        } else {
          onToggleCollapsedRef.current?.();
        }
      }
    : undefined;
  const handleTouchCancel = canSwipeDock
    ? () => {
        touchStartRef.current = null;
      }
    : undefined;

  if (hidden) return null;
  /* The row has not been read yet (or the read is failing and being retried).
     The page has already reserved the dock's band and stood the action bar on
     it, so returning nothing here left the bar floating over an empty strip.
     The dock's own frame holds the band until the figures arrive. */
  if (!row) {
    return (
      <div
        /* Not `tournament-hud-bar`: that name means "the figures are
           on screen" to everything that looks for it. */
        className="tournament-dock tournament-dock--loading tournament-cobalt"
        data-collapsed={collapsed ? 'true' : 'false'}
        data-closable={close ? 'true' : undefined}
        style={closed ? { display: 'none' } : undefined}
        role="group"
        aria-label="Tournament Info"
        onClick={toggle}
      >
        <TournamentDockArt />
        {close && (
          <button
            type="button"
            className="tournament-dock__close"
            aria-label="Close Tournament Info"
            onClick={(event) => {
              event.stopPropagation();
              close();
            }}
          >
            <span aria-hidden="true">×</span>
          </button>
        )}
        {toggle ? (
          <button
            type="button"
            className="tournament-dock__line tournament-dock__line--toggle"
            aria-expanded={!collapsed}
            aria-label={collapsed ? 'Show Tournament Info' : 'Hide Tournament Info'}
          >
            <span className="tournament-dock__status" aria-hidden="true">
              Tournament Info
            </span>
            <span className="tournament-dock__chevron" aria-hidden="true">
              {collapsed ? '\u25B4' : '\u25BE'}
            </span>
          </button>
        ) : (
          <div className="tournament-dock__line">
            <span className="tournament-dock__status">Tournament Info</span>
          </div>
        )}
        {!collapsed && <div className="tournament-dock__loading">Loading Tournament Info</div>}
      </div>
    );
  }
  const activeLevelState = levelState!;

  const isCurrentBba =
    !ladderBreak &&
    cur !== null &&
    cur !== undefined &&
    Number.isFinite(cur.ante) &&
    Number.isFinite(cur.bigBlind) &&
    cur.ante > 0 &&
    cur.bigBlind > 0 &&
    cur.ante === cur.bigBlind;

  const arenaEmbed = (row as { arena?: unknown }).arena;
  const arenaClub = (
    Array.isArray(arenaEmbed) ? (arenaEmbed[0] ?? null) : (arenaEmbed ?? null)
  ) as Parameters<typeof tournamentUnitCents>[0];
  const rowUnitCents = tournamentUnitCents(arenaClub);
  const unitSuffix = moneySuffixAtUnit(rowUnitCents);
  const payoutSummary = formatPayoutSummary(
    row,
    shownPaid,
    shownPlayers,
    rowUnitCents,
    bubbleMeta.state === 'bubble',
    freshEngineHud?.prizePool,
    freshEngineHud?.prizePoolFinalized
  );
  const readClock = (): HudClockSnapshot => {
    const liveNow = serverNow();
    const liveLevelState = tournamentService.getCurrentLevelState(row, liveNow);
    const liveRowPause = running ? hudPause(row, liveNow) : ({ kind: 'none' } as HudPause);
    const livePause: HudPause =
      liveRowPause.kind !== 'none'
        ? liveRowPause
        : running && freshEngineHud?.isBreak === true
          ? {
              kind: 'break',
              endsAtMs:
                freshEngineHud.breakPhase === 'last_hand'
                  ? null
                  : (freshEngineHud.breakEndsAtMs ?? null),
            }
          : ({ kind: 'none' } as HudPause);
    const livePaused = livePause.kind !== 'none';
    const liveRemaining =
      freshEngineHud?.levelEndsAtMs && freshEngineHud.levelEndsAtMs > 0
        ? Math.max(0, (freshEngineHud.levelEndsAtMs - liveNow) / 1000)
        : liveLevelState && Number.isFinite(liveLevelState.timeRemainingSeconds)
          ? Math.max(0, liveLevelState.timeRemainingSeconds)
          : 0;
    const livePauseSeconds =
      livePause.kind !== 'none' && livePause.endsAtMs !== null
        ? Math.max(0, (livePause.endsAtMs - liveNow) / 1000)
        : null;
    const liveFrozen = maintenanceClockFrozen() || freshEngineHud?.isClockPaused === true;
    const timerColor = liveRemaining <= 60 ? '#ff5b6e' : 'var(--cobalt-text)';
    const stalledAtZero =
      isSyncingClock &&
      running &&
      ((livePaused && livePauseSeconds !== null && livePauseSeconds <= 0) ||
        (!livePaused && liveRemaining <= 0));
    /* A level that is due but held says so (2026-12-30, heldLevelClock). The
       fallback past the end of a structure that carries no persisted level
       reads zero for good and is not a hold. */
    const levelDue =
      running &&
      !livePaused &&
      !isSyncingClock &&
      liveRemaining <= 0 &&
      (freshEngineHud?.levelEndsAtMs
        ? true
        : typeof (row as { current_level?: unknown }).current_level === 'number');
    if (!levelDue) levelZeroSinceRef.current = null;
    else levelZeroSinceRef.current ??= liveNow;
    const levelHeld = levelIsHeld({
      levelEndsAtMs: freshEngineHud?.levelEndsAtMs,
      zeroSinceMs: levelZeroSinceRef.current,
      nowMs: liveNow,
    });
    const clockText = !running
      ? '--:--'
      : stalledAtZero
        ? 'Syncing...'
        : livePaused
          ? livePauseSeconds === null
            ? 'Last Hand'
            : fmtClock(livePauseSeconds)
          : levelHeld
            ? LEVEL_HELD_CLOCK_TEXT
            : fmtClock(liveRemaining);
    const clockColor = !running
      ? '#9aa5b3'
      : stalledAtZero || livePaused || liveFrozen || levelHeld || handForHand === true
        ? 'var(--cobalt-accent)'
        : timerColor;
    const breakWaitBanner = waitingForOtherTables
      ? typeof effectiveBreakTablesFinishing === 'number' && effectiveBreakTablesFinishing > 0
        ? `Waiting On ${effectiveBreakTablesFinishing} ${effectiveBreakTablesFinishing === 1 ? 'Table' : 'Tables'}`
        : 'Waiting For Other Tables'
      : null;
    const liveAddOnOpen = addOnWindowOpen(row, liveNow) || freshEngineHud?.isAddOnPeriod === true;
    const windowBanner = [
      bubbleMeta.state === 'itm' ? payoutSummary : null,
      isSyncingClock && running ? 'Syncing Clock' : null,
      breakWaitBanner,
      handForHand === true
        ? 'Hand For Hand'
        : bubbleMeta.state === 'itm' && payoutSummary
          ? null
          : bubbleMeta.label,
      lateRegBanner(row, liveNow),
      liveAddOnOpen ? 'Add-On Period' : null,
    ]
      .filter(Boolean)
      .join(' · ');
    const urgent =
      breakWaitBanner ??
      (isSyncingClock && running
        ? 'Syncing Clock'
        : handForHand === true
          ? 'Hand For Hand'
          : liveAddOnOpen
            ? 'Add-On Period'
            : bubbleMeta.state === 'bubble'
              ? bubbleMeta.label
              : null);
    return {
      urgent,
      clockText,
      clockColor,
      paused: livePaused,
      isWordClock:
        clockText === 'Last Hand' ||
        clockText === 'Syncing...' ||
        clockText === LEVEL_HELD_CLOCK_TEXT,
      windowBanner,
    };
  };
  readClockRef.current = readClock;

  const levelText = isBreak
    ? 'Break'
    : `Level ${(resolvedLevelIndex ?? activeLevelState.levelIndex) + 1}`;
  const blindsText =
    ladderBreak || !cur ? '-' : `${fmtChips(cur.smallBlind)}/${fmtChips(cur.bigBlind)}`;
  const avgBigBlind =
    !ladderBreak && cur && Number.isFinite(cur.bigBlind) && cur.bigBlind > 0
      ? cur.bigBlind
      : next && !next.isBreak && Number.isFinite(next.bigBlind) && next.bigBlind > 0
        ? next.bigBlind
        : 0;
  /* One line. Collapsed, it IS the dock: the three figures a player glances
     at. Open, it carries whatever window is running (late registration, hand
     for hand, the add-on period) above the full row. */
  const averageText =
    shownAvg === undefined
      ? null
      : Number.isFinite(shownAvg) && shownAvg > 0
        ? showStackInBB && avgBigBlind > 0
          ? (formatBigBlinds(shownAvg, avgBigBlind) ?? dockAverage.format(shownAvg))
          : shownAvg < 1_000_000
            ? shownAvg.toLocaleString('en-US')
            : dockAverage.format(shownAvg)
        : '-';

  const nextBreakSummary =
    nextBreakSecs !== null && nextBreakSecs > 0
      ? `Break ${formatTournamentBreakCountdown(nextBreakSecs)}`
      : null;
  const bountySummary = (() => {
    if (isMysteryBountyEvent) {
      const wsTop = freshEngineHud?.mysteryTopBountyCents;
      const wsRem = freshEngineHud?.mysteryRemainingEnvelopes;
      if (typeof wsTop === 'number' && wsTop > 0 && typeof wsRem === 'number' && wsRem > 0) {
        const topLabel = `${formatPrizeCentsAtUnit(wsTop, rowUnitCents)}${unitSuffix}`;
        return `Top ${topLabel} (${wsRem} Left)`;
      }
      const inv =
        mysteryInventory && mysteryInventory.tournamentId === tournamentId
          ? mysteryInventory.inventory
          : null;
      if (inv && Array.isArray(inv.tiers) && inv.tiers.length > 0) {
        let remainingEnvelopes = 0;
        let topRemainingCents = 0;
        for (const tier of inv.tiers) {
          if (tier.remaining > 0) {
            remainingEnvelopes += tier.remaining;
            if (tier.amountCents > topRemainingCents) topRemainingCents = tier.amountCents;
          }
        }
        if (remainingEnvelopes > 0 && topRemainingCents > 0) {
          const topLabel = `${formatPrizeCentsAtUnit(topRemainingCents, rowUnitCents)}${unitSuffix}`;
          return `Top ${topLabel} (${remainingEnvelopes} Left)`;
        }
      }
      return null;
    }
    if (row.is_bounty === true || row.is_pko === true) {
      const head = fieldNow?.heroBounty ?? null;
      const kos = fieldNow?.heroBountiesWon ?? null;
      const parts: string[] = [];
      if (head !== null && head > 0) {
        parts.push(`Bounty ${formatTournamentBounty(head, rowUnitCents)}${unitSuffix}`);
      }
      if (kos !== null && kos > 0) {
        parts.push(`KO ${kos}`);
      }
      return parts.length > 0 ? parts.join(' · ') : null;
    }
    return null;
  })();

  /* ── What the keys and the pop-up print ── */
  const nextBlinds = next
    ? next.isBreak
      ? 'Break'
      : `${fmtChips(next.smallBlind)}/${fmtChips(next.bigBlind)}`
    : null;
  const places = placeLadder(row, rowUnitCents, freshEngineHud?.prizePool);
  const payoutsFinal =
    freshEngineHud?.prizePoolFinalized === true || row.prize_pool_finalized === true;
  const poolNow = wholePrizePool(
    spinPrizePool ??
      displayTotalPool(
        freshEngineHud?.prizePool ?? row.prize_pool,
        0,
        (row as { bounty_pool?: unknown }).bounty_pool
      )
  );
  const playersText = shownPlayers === undefined ? null : shownPlayers.toLocaleString('en-US');
  const rankText =
    shownRank !== null
      ? playersText === null
        ? ordinal(shownRank)
        : `${ordinal(shownRank)} Of ${playersText}`
      : (playersText ?? '-');
  const isSatellite = isSatelliteEvent(row);
  const prizeKey = satellitePlan
    ? {
        label: satellitePlan.provisional ? 'Seats Now' : 'Seats',
        value: satellitePlan.seats.toLocaleString('en-US'),
      }
    : isSatellite
      ? { label: 'Seats', value: '-' }
      : { label: 'Prize Pool', value: fmtChips(poolNow) };
  const seatsLeftOver =
    satellitePlan && satellitePlan.remainderValue > 0 && satellitePlan.remainderPosition !== null
      ? satellitePlanMoney(rowUnitCents)(satellitePlan.remainderValue)
      : null;
  const ladderFacts: LadderFact[] = [
    prizeKey,
    { label: 'Places Paid', value: shownPaid === null ? '-' : shownPaid.toLocaleString('en-US') },
    { label: 'Players Left', value: playersText ?? '-' },
    { label: 'Avg Stack', value: averageText ?? '-' },
  ];
  const sheetExtras = [
    bubbleMeta.state === 'bubble' ? payoutSummary : null,
    !ladderBreak && cur && cur.ante > 0
      ? `${isCurrentBba ? 'BBA' : 'Ante'} ${fmtChips(cur.ante)}`
      : null,
    next && !next.isBreak && next.ante > 0
      ? `Next ${next.ante === next.bigBlind ? 'BBA' : 'Ante'} ${fmtChips(next.ante)}`
      : null,
    bountySummary,
    nextBreakSummary,
  ]
    .filter(Boolean)
    .join(' \u00b7 ');

  return (
    <>
      <div
        /* `tournament-hud-bar` is the name every reader of this element already
         uses; `tournament-dock` is where it now lives. */
        className="tournament-hud-bar tournament-dock tournament-cobalt"
        data-collapsed={collapsed ? 'true' : 'false'}
        data-closable={close && collapsed ? 'true' : undefined}
        data-hand-for-hand={handForHand === true ? 'true' : undefined}
        data-bubble-state={bubbleMeta.state}
        data-syncing={isSyncingClock && running ? 'true' : undefined}
        data-break-wait={waitingForOtherTables ? 'true' : undefined}
        style={closed ? { display: 'none' } : undefined}
        role="group"
        aria-label="Tournament Info"
        onClick={toggle}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchCancel}
      >
        <span
          className="tournament-dock__sr-live"
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {liveAnnouncement}
        </span>
        <TournamentDockArt />
        {close && collapsed && (
          <button
            type="button"
            className="tournament-dock__close"
            aria-label="Close Tournament Info"
            onClick={(event) => {
              event.stopPropagation();
              close();
            }}
          >
            <span aria-hidden="true">×</span>
          </button>
        )}
        <TournamentDockHeader
          clockStore={clockStoreRef.current!}
          readClock={() => readClockRef.current()}
          collapsed={collapsed}
          levelText={levelText}
          blindsText={blindsText}
          handForHand={handForHand}
          hasToggle={Boolean(toggle)}
        />

        {!collapsed && (
          <div className="tournament-dock__row">
            <FitTextPauseContext.Provider value={hidden || closed}>
              {/* Countdown to the next level, or to the end of the break */}
              <TournamentDockClock
                clockStore={clockStoreRef.current!}
                readClock={() => readClockRef.current()}
                levelText={levelText}
              />
              {/* A real break resumes on these blinds, so they stay; a break row in
                the ladder has none. */}
              <div className="tournament-dock__seg tournament-dock__seg--blinds">
                <DockFitText className="tournament-dock__value" fitKey={blindsText}>
                  {blindsText}
                </DockFitText>
                <TournamentDockNotice
                  clockStore={clockStoreRef.current!}
                  readClock={() => readClockRef.current()}
                  nextText={nextBlinds && `Next ${nextBlinds}`}
                />
              </div>
              <div className="tournament-dock__seg tournament-dock__only-wide">
                <DockFitText className="tournament-dock__value" fitKey={nextBlinds ?? '-'}>
                  {nextBlinds ?? '-'}
                </DockFitText>
                <span className="tournament-dock__label">Next</span>
              </div>
              {averageText !== null && (
                /* --avg is a chip figure a click switches to BB. */
                <div className="tournament-dock__seg tournament-dock__seg--avg tournament-dock__only-wide">
                  <DockFitText className="tournament-dock__value" fitKey={averageText}>
                    {averageText}
                  </DockFitText>
                  <span className="tournament-dock__label">Avg Stack</span>
                </div>
              )}
              <LadderKey
                label={shownRank !== null ? 'Your Rank' : 'Players Left'}
                value={rankText}
                open={ladder === 'ranking'}
                onPress={() => pressLadder('ranking')}
                describe={`${shownRank !== null ? 'Your Rank' : 'Players Left'} ${rankText}, Show Ranking`}
              />
              <LadderKey
                label={prizeKey.label}
                value={prizeKey.value}
                open={ladder === 'payouts'}
                onPress={() => pressLadder('payouts')}
                testId={satellitePlan ? 'hud-satellite-seats' : undefined}
                describe={`${prizeKey.label} ${prizeKey.value}, Show Payouts`}
              />
            </FitTextPauseContext.Provider>
          </div>
        )}
      </div>
      {ladderEverOpen.current && !closed && !collapsed && (
        <TournamentLadderSheetLive
          clockStore={clockStoreRef.current!}
          readClock={() => readClockRef.current()}
          extras={sheetExtras}
          tournamentId={tournamentId}
          userId={userId}
          open={ladder !== null}
          tab={ladder ?? lastLadderTab.current}
          onTab={setLadder}
          onClose={() => setLadder(null)}
          facts={ladderFacts}
          places={places}
          seats={
            satellitePlan
              ? {
                  count: satellitePlan.seats,
                  note: [
                    shownPlayers !== undefined
                      ? satelliteBubbleLine(satellitePlan, shownPlayers)
                      : null,
                    seatsLeftOver ? `Left Over ${seatsLeftOver}` : null,
                  ]
                    .filter(Boolean)
                    .join(' \u00b7 '),
                }
              : null
          }
          finalized={payoutsFinal}
          unitCents={rowUnitCents}
          bigBlind={avgBigBlind}
        />
      )}
    </>
  );
}, areTournamentHudPropsEqual);

export function TournamentHUD(props: TournamentHUDProps) {
  const { user } = useAuthUser();
  // Keep the HUD mounted for tournament notices and snapshots while closed.
  return (
    <>
      <TournamentHUDInner {...props} userId={user?.id} />
      {props.closed && !props.hidden && props.onRestore && (
        <button
          type="button"
          className="tournament-dock-restore"
          onClick={(event) => {
            event.stopPropagation();
            props.onRestore?.();
          }}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            width="19"
            height="19"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path d="M2 12Q12 -2 22 12Q12 26 2 12Z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
          Show Tournament Info
        </button>
      )}
    </>
  );
}

export default TournamentHUD;
