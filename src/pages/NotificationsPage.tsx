import { usePlayerPreference } from '../hooks/usePlayerPreference';
/**
 * NOTIFICATIONS — Club Arena surface
 * ═══════════════════════════════════════════════════════════════════════
 * Dan, 2026-08-27: "NOTIFICATIONS PAGE SHOULD NOT TAKE SO LONG TO LOAD, IT
 * SHOULD INSTANTLY OPEN AND DISPLAY WHEN CLICKED LIKE IT DOES ON ANY OTHER
 * PLATFORM... AND IT NEEDS TO BE RAISED UP TO THE TOP TO BE ATTACHED TO THE
 * GLOBAL HEADER."
 *
 * WHAT WAS SLOW, AND WHY NO AMOUNT OF TUNING WOULD HAVE FIXED IT
 * ───────────────────────────────────────────────────────────────────────
 * Until now this route rendered an <iframe src="/hub/notifications?embed=ca">.
 * Tapping the bell therefore booted a SECOND application on top of the warm
 * one: a fresh HTML document, the Next.js runtime, _app, that page's chunk,
 * hydration, a second Supabase client, a second auth read, and only THEN the
 * feed request. Every one of those steps was serial, and Club Arena — already
 * loaded, already authenticated, already holding a Supabase client — could
 * not contribute a single one of them. The spinner covered the whole chain,
 * so the page could not paint until the last step finished.
 *
 * It also violated section 1.3 of CLAUDE.md ("Never add iframe code
 * (window.parent, postMessage, ClubArenaEmbed)"), which is the rule that
 * exists precisely because embedding one of our apps inside the other costs
 * a whole second boot.
 *
 * WHAT MAKES IT INSTANT NOW
 * ───────────────────────────────────────────────────────────────────────
 *  1. The list renders natively in this SPA. No second document, no second
 *     hydration — a route change and a render, like every other CA page.
 *  2. First paint reads the current account's local cache synchronously.
 *     The account key also remounts the feed, so another account's rows never
 *     become its first frame while authentication or a request is pending.
 *  3. The legacy World Hub cache carries no account owner. It cannot safely
 *     warm this page. Club Arena now uses an account-scoped cache and only
 *     writes it from the current owner's confirmed feed response.
 *  4. The network refresh runs behind the painted list and reconciles.
 *
 * "ONE DISPLAY" IS STILL TRUE WHERE IT MATTERS
 * ───────────────────────────────────────────────────────────────────────
 * Dan, 2026-08-25: "we need ONE DISPLAY... and you need to enable the ability
 * to click on the notification and it direct you directly to the page it's
 * notifying you about." The failure that request came from was TWO ROUTING
 * IMPLEMENTATIONS disagreeing — this page read `metadata`, producers wrote
 * `data`, and 1219 "Seat Open" rows resolved to nothing.
 *
 * That cannot recur here, because this file contains no routing rules at all.
 * `/api/notifications/feed` runs the one canonical resolver server-side
 * (World Hub src/lib/notificationRoute.js) and hands back `n.link` already
 * resolved. We render it and we follow it. Same feed, same resolver, same
 * read/dismiss endpoints as the hub page and as NotificationDropdown — only
 * the markup is local, which is the part that has to be local for the route
 * to be fast.
 */

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { masterBus } from '../core/MasterBus';
import { useAuthUser } from '../hooks/useAuthUser';
import { readLocalSession } from '../lib/authUtils';
import { useHeaderDataStore } from '../stores/useHeaderDataStore';
import { useMasterBusChannel } from '../hooks/useMasterBusChannel';
import { useVisibilityRefresh } from '../hooks/useVisibilityRefresh';
import { useFocusTrap } from '../hooks/useFocusTrap';
import PushEnableBanner from '../components/notifications/PushEnableBanner';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import PageBar from '../components/help/PageBar';
import {
  LONG_PRESS_MS,
  LONG_PRESS_MOVE_PX,
  listMutedNotificationTargets,
  isNotificationTypeTurnedOff,
  resolveNotificationMuteTarget,
  fetchNotificationSwitches,
  setNotificationTypeEnabled,
  snoozeNotificationType,
  setNotificationPhoneEnabled,
  nextMorning,
  type NotificationMuteTarget,
  type NotificationSwitches,
} from '../lib/notificationTypeMute';
import { flattenRepeats } from '../lib/notificationRepeats';
import {
  categoriseNotification,
  formatNotificationDisplayText,
  isInAppClubArenaRoute,
  isSameSmarterPokerHost,
  resolveOperationalResolutionStatus,
  stripClubArenaBasePrefix,
  type NotificationGlyph,
} from '../lib/notificationDisplay';
import '../components/ops/ArenaOps.css';
import './NotificationsPage.css';
import { leaveForHub, openInBrowser } from '../lib/openExternal';
import { isChatMessageNotificationType } from '../lib/notificationFilters';
import { buildTableInviteDeepLink } from '../services/NotificationService';
import JoinNoticeActions from '../components/notifications/JoinNoticeActions';
import { readJoinNotice, type JoinNoticeState } from '../components/notifications/joinNotice';
import { notificationTournamentId, useMttNotificationArt } from '../hooks/useMttNotificationArt';
import { getAvatarWithFallback } from '../utils/avatarGenerator';

/** The WEB path Club Arena lives under. A notification's destination is
    written by the server as a web URL, so this is the prefix to strip before
    handing the rest to react-router - on every target. It is deliberately NOT
    the router basename: inside the native app the basename is '/', but the
    destinations the server writes still say /hub/club-arena/... */
const CA_BASE = '/hub/club-arena';

/* The placeholder portrait lives in THIS bundle's public/. A bare
   '/default-avatar.png' resolves against the World Hub root, which is a
   different deployment and owes us nothing at that path. */
const DEFAULT_AVATAR = `${import.meta.env.BASE_URL || '/hub/club-arena/'}default-avatar.png`;

/**
 * Private to the account and this surface. The legacy shared cache has no
 * account provenance, so it is intentionally not imported or overwritten.
 * Element 0 carries the cache timestamp; only confirmed feed reads persist.
 */
// Retire feeds captured before operational alerts had a separate destination.
const CACHE_KEY = 'ca-notif-cache:v2:';
// The cache only paints the first frame: every mount and every tab return
// refreshes from the feed at once and replaces it. At 5 minutes any visit after
// a short break opened on an empty skeleton for the whole feed round trip
// (about a second on desktop, longer on a phone). Seven days, as on Club Home.
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CACHE_MAX = 30;

/** A row exactly as /api/notifications/feed returns it. */
interface FeedNotification {
  id: string;
  type?: string | null;
  title?: string | null;
  message?: string | null;
  data?: Record<string, unknown> | null;
  read?: boolean | null;
  is_read?: boolean | null;
  created_at?: string | null;
  actor_name?: string | null;
  actor_avatar_url?: string | null;
  /** Destination, resolved server-side by the one canonical resolver. */
  link?: string | null;
  action_url?: string | null;
  /** Operational incident resolution state when attached by /api/notifications/feed or row.data. */
  operational_resolution?: { status?: string | null } | null;
  /** A join notice's club, player and CURRENT membership state (feed-read). */
  joinNotice?: unknown;
  _cache_ts?: number;
}

/** Only confirmed display data may replace the account's last good feed. */
function isFeedNotification(value: unknown): value is FeedNotification {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== 'string' || !row.id.trim()) return false;
  return (
    [
      'type',
      'title',
      'message',
      'created_at',
      'actor_name',
      'actor_avatar_url',
      'link',
      'action_url',
    ].every((key) => row[key] == null || typeof row[key] === 'string') &&
    ['read', 'is_read'].every((key) => row[key] == null || typeof row[key] === 'boolean')
  );
}

/* ═══════════════════════════════════════════════════════════════════════
   CATEGORY ICONS
   Inline SVG rather than an icon package: Club Arena does not depend on
   lucide-react (the hub page does), and adding a dependency to make a page
   faster would be self-defeating. Emoji are forbidden in source (CLAUDE.md
   section 5.3 — they break the SWC compiler).
   ═══════════════════════════════════════════════════════════════════════ */

type Glyph = NotificationGlyph;

const GLYPH_PATHS: Record<Glyph, string> = {
  bell: 'M12 2a6 6 0 0 0-6 6c0 4-1.5 5-2 6h16c-.5-1-2-2-2-6a6 6 0 0 0-6-6zM10 20a2 2 0 0 0 4 0',
  seat: 'M4 12a8 8 0 0 1 16 0M7.5 15.5a5 5 0 0 1 9 0M11 19h2',
  money: 'M3 6h18v12H3zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5',
  trophy: 'M7 4h10v5a5 5 0 0 1-10 0zM4 5h3v3a3 3 0 0 1-3-3M20 5h-3v3a3 3 0 0 0 3-3M10 20h4M12 14v6',
  chat: 'M21 12a8 8 0 0 1-8 8H4l2.5-3A8 8 0 1 1 21 12z',
  person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8M4 21a8 8 0 0 1 16 0',
  star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z',
  megaphone: 'M3 10v4h4l7 5V5l-7 5zM18 9a4 4 0 0 1 0 6',
};

interface Category {
  glyph: Glyph;
  bg: string;
}

/**
 * Category, from the notification type. Presentation only — it never decides
 * where a tap goes, so it cannot drift into a second routing table the way
 * the icon map and the routing switch on the old page did.
 */
function categorise(
  type: string | null | undefined,
  message: string | null | undefined,
  data?: Record<string, unknown> | null
): Category {
  const { glyph, bg } = categoriseNotification(type, message, data);
  return { glyph, bg };
}

function CategoryIcon({ glyph, size = 13 }: { glyph: Glyph; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={GLYPH_PATHS[glyph]} />
    </svg>
  );
}

/* ═══════════════════════════════════════════════════════════════════════
   CACHE
   ═══════════════════════════════════════════════════════════════════════ */

/** Synchronous, so the first render already has rows. Never throws. */
function readCache(userId: string | null): FeedNotification[] {
  if (!userId) return [];
  try {
    const raw = localStorage.getItem(CACHE_KEY + userId);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every(isFeedNotification))
      return [];
    if (typeof parsed[0]._cache_ts !== 'number') return [];
    const age = Date.now() - parsed[0]._cache_ts;
    if (!Number.isFinite(age) || age < 0 || age >= CACHE_TTL_MS) return [];
    return (parsed as FeedNotification[]).filter((row) => !isChatMessageNotificationType(row.type));
  } catch {
    // A private-mode browser, a cleared store, or a half-written entry. A
    // cold skeleton is the correct outcome, not a crash.
    return [];
  }
}

function writeCache(userId: string | null, rows: FeedNotification[]): void {
  if (!userId) return;
  try {
    const now = Date.now();
    localStorage.setItem(
      CACHE_KEY + userId,
      JSON.stringify(
        rows.slice(0, CACHE_MAX).map((n, i) => (i === 0 ? { ...n, _cache_ts: now } : n))
      )
    );
  } catch {
    // Quota or a blocked store. The list on screen is unaffected.
  }
}

const isUnread = (n: FeedNotification) => !(n.read || n.is_read);

/** The destination the server resolved, or null when there genuinely is none. */
const destinationOf = (n: FeedNotification): string | null => {
  const explicit =
    n.link || n.action_url || (typeof n.data?.action_url === 'string' ? n.data.action_url : null);
  if (explicit) return explicit;
  if (n.type === 'table_invite' && n.data) {
    const resolved = buildTableInviteDeepLink(n.data);
    return resolved !== '/' ? resolved : null;
  }
  return null;
};

/** Day bucket for the rail headings. Local time, because that is the clock the player reads. */
function dayBucket(
  iso: string | null | undefined,
  now = new Date()
): 'Today' | 'Yesterday' | 'This Week' | 'Earlier' {
  if (!iso) return 'Earlier';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Earlier';
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const t = d.getTime();
  if (t >= startOfToday) return 'Today';
  // Local calendar days can contain 23 or 25 hours across daylight saving.
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  const weekStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6).getTime();
  if (t >= yesterday) return 'Yesterday';
  if (t >= weekStart) return 'This Week';
  return 'Earlier';
}

/* ═══════════════════════════════════════════════════════════════════════
   PAGE
   ═══════════════════════════════════════════════════════════════════════ */

interface FeedOwner {
  active: boolean;
  pending: boolean;
  inFlight: Promise<void> | null;
  controller: AbortController;
  mutations: Set<string>;
  dismissedSynthetic: Set<string>;
  hasSnapshot: boolean;
}

export default function NotificationsPage() {
  const { user } = useAuthUser();
  // A different account gets a different component instance before first paint.
  return <NotificationFeed key={user?.id ?? 'signed-out'} userId={user?.id ?? null} />;
}

function NotificationFeed({ userId }: { userId: string | null }) {
  const navigate = useNavigate();
  const headerNotificationCount = useHeaderDataStore((s) =>
    userId && s._userId === userId ? s.notificationCount : 0
  );

  // Painted on frame one. See the header note: synchronous by design.
  const [notifications, setNotifications] = useState<FeedNotification[]>(() => readCache(userId));
  const [loading, setLoading] = useState(() => !!userId && readCache(userId).length === 0);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [connectionStatus, setConnectionStatus] = useState('Connecting');
  const [deletingIds, setDeletingIds] = useState<Set<string>>(new Set());
  const [actionSheetNotif, setActionSheetNotif] = useState<FeedNotification | null>(null);
  const [mutedTypeKeys, setMutedTypeKeys] = useState<Set<string>>(() => new Set());
  const [snoozedUntil, setSnoozedUntil] = useState<Map<string, string>>(() => new Map());
  const [phoneOffKeys, setPhoneOffKeys] = useState<Set<string>>(() => new Set());
  const applySwitches = useCallback((sw: NotificationSwitches) => {
    setMutedTypeKeys(sw.off);
    setSnoozedUntil(sw.snoozedUntil);
    setPhoneOffKeys(sw.phoneOff);
  }, []);
  const [loadingMutePrefs, setLoadingMutePrefs] = useState(false);
  const [mutingTypeKey, setMutingTypeKey] = useState<string | null>(null);
  const [undoMute, setUndoMute] = useState<NotificationMuteTarget | null>(null);
  const [showMutedManager, setShowMutedManager] = useState(false);
  const [showClearAll, setShowClearAll] = useState(false);
  const [clearing, setClearing] = useState(false);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressScrollCleanupRef = useRef<(() => void) | null>(null);
  const touchOriginRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const suppressNextTapRef = useRef<{ id: string; until: number } | null>(null);
  const muteBusyRef = useRef(false);
  const mutePrefsSeqRef = useRef(0);
  const mutedHydratedRef = useRef(false);
  const mutedLoadingRef = useRef(false);
  const actionSheetTrapRef = useFocusTrap<HTMLDivElement>(Boolean(actionSheetNotif));
  const mutedManagerTrapRef = useFocusTrap<HTMLDivElement>(showMutedManager);
  const clearAllTrapRef = useFocusTrap<HTMLDivElement>(showClearAll);

  useEffect(() => {
    if (!userId || typeof masterBus.subscribe !== 'function') return;
    return masterBus.subscribe('NOTIFICATION_PREFS_CHANGED', (event) => {
      const payload = event?.payload;
      if (payload?.userId !== userId || !payload?.key) return;
      setMutedTypeKeys((prev) => {
        const next = new Set(prev);
        if (payload.enabled) next.delete(payload.key);
        else next.add(payload.key);
        return next;
      });
    });
  }, [userId]);

  const clearLongPress = useCallback(() => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    if (longPressScrollCleanupRef.current) {
      longPressScrollCleanupRef.current();
      longPressScrollCleanupRef.current = null;
    }
  }, []);

  useEffect(() => () => clearLongPress(), [clearLongPress]);

  // Auto-dismiss Undo bar after 8s so it does not linger across a session
  useEffect(() => {
    if (!undoMute) return;
    const timer = setTimeout(() => setUndoMute(null), 8000);
    return () => clearTimeout(timer);
  }, [undoMute]);

  useEffect(() => {
    if (!actionSheetNotif && !showMutedManager && !showClearAll) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !muteBusyRef.current) {
        e.preventDefault();
        setActionSheetNotif(null);
        setShowMutedManager(false);
        setShowClearAll(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [actionSheetNotif, showMutedManager, showClearAll]);

  const openActionSheet = useCallback(
    (row: FeedNotification) => {
      clearLongPress();
      const owner = ownerRef.current;
      if (!owner?.active) return;
      setActionError(null);
      setActionSheetNotif(row);
      if (!userId) {
        setLoadingMutePrefs(false);
        return;
      }
      const seq = ++mutePrefsSeqRef.current;
      setLoadingMutePrefs(true);
      void (async () => {
        try {
          const { data, error: sessionError } = await supabase.auth.getSession();
          if (sessionError) {
            console.warn('[Notifications] session read failed:', sessionError.message);
            return;
          }
          if (!owner.active || ownerRef.current !== owner || seq !== mutePrefsSeqRef.current)
            return;
          const session = data?.session;
          if (!session?.access_token || session.user?.id !== userId) return;
          const switches = await fetchNotificationSwitches(
            session.access_token,
            fetch,
            owner.controller.signal
          );
          if (!owner.active || ownerRef.current !== owner || seq !== mutePrefsSeqRef.current)
            return;
          applySwitches(switches);
        } catch (err) {
          if (!owner.active || ownerRef.current !== owner) return;
          console.warn('[Notifications] pref load failed:', (err as Error)?.message || err);
        } finally {
          if (owner.active && ownerRef.current === owner && seq === mutePrefsSeqRef.current) {
            setLoadingMutePrefs(false);
          }
        }
      })();
    },
    [clearLongPress, userId, applySwitches]
  );

  const startLongPress = useCallback(
    (row: FeedNotification, e: React.TouchEvent) => {
      clearLongPress();
      const targetEl = e.target instanceof Element ? e.target : null;
      if (targetEl?.closest('.ca-notif__options, .ca-notif__delete')) return;
      if (e.touches.length !== 1) return;
      const touch = e.touches[0];
      if (!touch) return;
      touchOriginRef.current = { x: touch.clientX, y: touch.clientY };
      const onScroll = () => clearLongPress();
      window.addEventListener('scroll', onScroll, { passive: true, capture: true });
      longPressScrollCleanupRef.current = () => {
        window.removeEventListener('scroll', onScroll, true);
      };
      longPressTimerRef.current = setTimeout(() => {
        longPressTimerRef.current = null;
        if (longPressScrollCleanupRef.current) {
          longPressScrollCleanupRef.current();
          longPressScrollCleanupRef.current = null;
        }
        suppressNextTapRef.current = { id: row.id, until: Date.now() + 800 };
        try {
          navigator.vibrate?.(15);
        } catch {
          /* unsupported */
        }
        openActionSheet(row);
      }, LONG_PRESS_MS);
    },
    [clearLongPress, openActionSheet]
  );

  const moveLongPress = useCallback(
    (e: React.TouchEvent) => {
      if (!longPressTimerRef.current) return;
      if (e.touches.length !== 1) {
        clearLongPress();
        return;
      }
      const touch = e.touches[0];
      if (!touch) return;
      const dx = Math.abs(touch.clientX - touchOriginRef.current.x);
      const dy = Math.abs(touch.clientY - touchOriginRef.current.y);
      if (dx > LONG_PRESS_MOVE_PX || dy > LONG_PRESS_MOVE_PX) {
        clearLongPress();
      }
    },
    [clearLongPress]
  );

  const handleToggleTypeMute = useCallback(
    async (target: NotificationMuteTarget, nextEnabled: boolean) => {
      const owner = ownerRef.current;
      if (!userId || !owner?.active || !target?.key || muteBusyRef.current) return;
      muteBusyRef.current = true;
      mutePrefsSeqRef.current += 1;
      setMutingTypeKey(target.key);
      setActionError(null);
      try {
        const { data, error: sessionError } = await supabase.auth.getSession();
        if (sessionError) throw sessionError;
        if (!owner.active || ownerRef.current !== owner) return;
        const session = data?.session;
        if (!session?.access_token || session.user?.id !== userId) {
          throw new Error('Could Not Verify Your Sign In.');
        }
        await setNotificationTypeEnabled(
          target.key,
          nextEnabled,
          session.access_token,
          fetch,
          owner.controller.signal
        );
        if (!owner.active || ownerRef.current !== owner) return;
        mutePrefsSeqRef.current += 1;
        setMutedTypeKeys((prev) => {
          const next = new Set(prev);
          if (nextEnabled) next.delete(target.key);
          else next.add(target.key);
          return next;
        });
        masterBus.emit('NOTIFICATION_PREFS_CHANGED', {
          userId,
          key: target.key,
          enabled: nextEnabled,
        });
        setActionSheetNotif(null);
        setUndoMute((prev) => (nextEnabled ? (prev?.key === target.key ? null : prev) : target));
      } catch (err) {
        if (!owner.active || ownerRef.current !== owner) return;
        console.warn('[Notifications] type mute failed:', (err as Error)?.message || err);
        setActionError('Could Not Update Notification Preference. Please Try Again.');
      } finally {
        muteBusyRef.current = false;
        if (owner.active && ownerRef.current === owner) {
          setMutingTypeKey(null);
        }
      }
    },
    [userId]
  );

  /** Snooze a type (null ends the snooze) or turn only its phone push off/on. */
  const handleSwitchAction = useCallback(
    async (
      target: NotificationMuteTarget,
      action: { kind: 'snooze'; until: Date | null } | { kind: 'phone'; enabled: boolean }
    ) => {
      const owner = ownerRef.current;
      if (!userId || !owner?.active || !target?.key || muteBusyRef.current) return;
      muteBusyRef.current = true;
      mutePrefsSeqRef.current += 1;
      setMutingTypeKey(target.key);
      setActionError(null);
      try {
        if (action.kind === 'snooze') await snoozeNotificationType(target.key, action.until);
        else await setNotificationPhoneEnabled(target.key, action.enabled);
        if (!owner.active || ownerRef.current !== owner) return;
        mutePrefsSeqRef.current += 1;
        if (action.kind === 'snooze') {
          const until = action.until ? action.until.toISOString() : null;
          setSnoozedUntil((prev) => {
            const next = new Map(prev);
            if (until) next.set(target.key, until);
            else next.delete(target.key);
            return next;
          });
          setMutedTypeKeys((prev) => {
            const next = new Set(prev);
            if (until) next.add(target.key);
            else next.delete(target.key);
            return next;
          });
        } else {
          setPhoneOffKeys((prev) => {
            const next = new Set(prev);
            if (action.enabled) next.delete(target.key);
            else next.add(target.key);
            return next;
          });
        }
        masterBus.emit('NOTIFICATION_PREFS_CHANGED', {
          userId,
          key: target.key,
          enabled: action.kind === 'snooze' ? action.until === null : true,
        });
        setActionSheetNotif(null);
      } catch (err) {
        if (!owner.active || ownerRef.current !== owner) return;
        console.warn('[Notifications] switch action failed:', (err as Error)?.message || err);
        setActionError('Could Not Update Notification Preference. Please Try Again.');
      } finally {
        muteBusyRef.current = false;
        if (owner.active && ownerRef.current === owner) {
          setMutingTypeKey(null);
        }
      }
    },
    [userId]
  );
  const [filter, setFilter] = usePlayerPreference<'all' | 'unread'>(
    'NotificationsPage:filter',
    'all'
  );

  const ownerRef = useRef<FeedOwner | null>(null);
  const rowsRef = useRef(notifications);
  const applyRows = useCallback(
    (rows: FeedNotification[], cache = true) => {
      const visible = rows.filter((row) => !isChatMessageNotificationType(row.type));
      rowsRef.current = visible;
      setNotifications(visible);
      if (cache) writeCache(userId, visible);
    },
    [userId]
  );

  /** A join decision's answer is the membership's state now; show it at once. */
  const setJoinState = useCallback(
    (id: string, state: JoinNoticeState) => {
      const notice = readJoinNotice(rowsRef.current.find((row) => row.id === id)?.joinNotice);
      if (!notice) return;
      applyRows(
        rowsRef.current.map((row) =>
          row.id === id ? { ...row, joinNotice: { ...notice, state } } : row
        )
      );
    },
    [applyRows]
  );

  useEffect(() => {
    const owner: FeedOwner = {
      active: true,
      pending: false,
      inFlight: null,
      controller: new AbortController(),
      mutations: new Set(),
      dismissedSynthetic: new Set(),
      hasSnapshot: rowsRef.current.length > 0,
    };
    ownerRef.current = owner;
    return () => {
      owner.active = false;
      owner.controller.abort();
      clearLongPress();
      suppressNextTapRef.current = null;
      muteBusyRef.current = false;
      mutePrefsSeqRef.current += 1;
    };
  }, [userId, clearLongPress]);

  // THE TURNED OFF LIST NEVER WAITS ON THE FEED (2026-12-22). The saved
  // switches used to load only after a successful feed read, so a fresh page
  // whose feed was slow or refused showed no "Turned Off" button at all, and a
  // player could not see or turn back on a type they had shut off. The
  // switches now load on their own when the page opens (one retry); the
  // feed's hydration below remains as a further retry.
  useEffect(() => {
    const owner = ownerRef.current;
    if (!userId || !owner?.active) return;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const load = async (attempt: number) => {
      if (mutedHydratedRef.current || !owner.active || ownerRef.current !== owner) return;
      const seq = ++mutePrefsSeqRef.current;
      mutedLoadingRef.current = true;
      try {
        const { data, error: sessionError } = await supabase.auth.getSession();
        if (sessionError) return;
        const session = data?.session;
        if (!session?.access_token || session.user?.id !== userId) throw new Error('No Session');
        const switches = await fetchNotificationSwitches(
          session.access_token,
          fetch,
          owner.controller.signal
        );
        if (!owner.active || ownerRef.current !== owner || seq !== mutePrefsSeqRef.current) return;
        mutedHydratedRef.current = true;
        applySwitches(switches);
      } catch {
        if (attempt === 0 && owner.active && ownerRef.current === owner) {
          retry = setTimeout(() => void load(1), 2000);
        }
      } finally {
        mutedLoadingRef.current = false;
      }
    };
    void load(0);
    return () => {
      if (retry) clearTimeout(retry);
    };
  }, [userId, applySwitches]);

  useEffect(() => {
    document.title = 'Notifications | Smarter Poker';
  }, []);

  // Sync cross-tab and bell mutations immediately into this list and its local cache.
  useEffect(() => {
    if (!userId || typeof masterBus.subscribe !== 'function') return;
    const unsubDismissed = masterBus.subscribe('NOTIFICATION_DISMISSED', (event) => {
      const payload = event?.payload;
      if (!payload?.notificationId) return;
      if (payload.userId && payload.userId !== userId) return;
      const next = rowsRef.current.filter((n) => n.id !== payload.notificationId);
      if (next.length !== rowsRef.current.length) {
        applyRows(next, true);
      }
    });
    const unsubRead = masterBus.subscribe('NOTIFICATION_READ', (event) => {
      const payload = event?.payload;
      if (!payload) return;
      if (payload.userId && payload.userId !== userId) return;
      const current = rowsRef.current;
      const next = payload.allRead
        ? current.map((n) => (isUnread(n) ? { ...n, read: true, is_read: true } : n))
        : current.map((n) =>
            n.id === payload.notifId && isUnread(n) ? { ...n, read: true, is_read: true } : n
          );
      if (next.some((n, i) => n !== current[i])) {
        applyRows(next, true);
      }
    });
    return () => {
      unsubDismissed();
      unsubRead();
    };
  }, [userId, applyRows]);

  const deliveredNotifications = useMemo(
    () => notifications.filter((n) => !isNotificationTypeTurnedOff(n, mutedTypeKeys)),
    [notifications, mutedTypeKeys]
  );
  const unreadCount = useMemo(
    () => deliveredNotifications.filter(isUnread).length,
    [deliveredNotifications]
  );
  const visibleNotifications = useMemo(
    () => (filter === 'unread' ? deliveredNotifications.filter(isUnread) : deliveredNotifications),
    [filter, deliveredNotifications]
  );

  const tournamentArt = useMttNotificationArt(userId, visibleNotifications);
  const [expandedRepeats, setExpandedRepeats] = useState<Set<string>>(() => new Set());
  const listItems = useMemo(
    () => flattenRepeats(visibleNotifications, expandedRepeats, isUnread),
    [visibleNotifications, expandedRepeats]
  );

  /* ── Refresh from the one feed endpoint ──────────────────────────── */

  const refresh = useCallback(async () => {
    const owner = ownerRef.current;
    if (!userId || !owner?.active) return;
    const isCurrent = () => owner.active && ownerRef.current === owner;
    owner.pending = true;
    if (owner.inFlight) return owner.inFlight;
    if (owner.mutations.size > 0) return;

    const run = async () => {
      try {
        do {
          owner.pending = false;
          try {
            const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
            if (sessionError) throw sessionError;
            if (!isCurrent() || owner.pending || owner.mutations.size > 0) continue;
            const session = sessionData?.session;
            if (!session?.access_token || session.user.id !== userId) {
              throw new Error('The Feed Could Not Verify Your Sign In.');
            }
            const res = await fetch('/api/notifications/feed?limit=50&bust=1', {
              cache: 'no-store',
              headers: { Authorization: `Bearer ${session.access_token}` },
              signal: owner.controller.signal,
            });
            if (!isCurrent() || owner.pending || owner.mutations.size > 0) continue;
            if (!res.ok) throw new Error('Notification Feed Read Refused');
            const json = await res.json();
            if (!isCurrent() || owner.pending || owner.mutations.size > 0) continue;
            if (
              !json?.success ||
              !Array.isArray(json.notifications) ||
              !json.notifications.every(isFeedNotification) ||
              new Set(json.notifications.map((row: FeedNotification) => row.id)).size !==
                json.notifications.length
            ) {
              throw new Error('Notification Feed Response Was Invalid');
            }
            applyRows(
              (json.notifications as FeedNotification[]).filter(
                (row) => !owner.dismissedSynthetic.has(row.id)
              )
            );
            owner.hasSnapshot = true;
            setError(null);
            setLoading(false);
            if (!mutedHydratedRef.current && !mutedLoadingRef.current) {
              const prefSeq = ++mutePrefsSeqRef.current;
              void fetchNotificationSwitches(session.access_token, fetch, owner.controller.signal)
                .then((switches) => {
                  if (
                    owner.active &&
                    ownerRef.current === owner &&
                    prefSeq === mutePrefsSeqRef.current
                  ) {
                    mutedHydratedRef.current = true;
                    applySwitches(switches);
                  }
                })
                .catch(() => {
                  /* default-on fallback; subsequent refresh or action sheet retries */
                });
            }
          } catch (err) {
            if (!isCurrent() || owner.pending || owner.mutations.size > 0) continue;
            console.warn('[Notifications] refresh failed:', (err as Error)?.message || err);
            setError(
              owner.hasSnapshot
                ? 'Notifications Could Not Be Refreshed. Showing The Last Confirmed Feed.'
                : 'Notifications Could Not Be Loaded.'
            );
            setLoading(false);
          }
        } while (isCurrent() && owner.pending && owner.mutations.size === 0);
      } finally {
        owner.inFlight = null;
      }
    };
    owner.inFlight = run();
    return owner.inFlight;
  }, [userId, applyRows, applySwitches]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // A tab left open through a session and brought back should not show the
  // list as it stood an hour ago.
  useVisibilityRefresh(() => refresh());

  // Viewing the inbox preserves unread signals. Only confirmed explicit read
  // actions may change persisted read state or clear the unread badge.

  // Events invalidate the canonical feed. Raw event rows have not passed
  // through its destination resolver and must not overwrite resolved rows.
  const handleChange = useCallback(
    (payload: { new?: Record<string, unknown>; old?: Record<string, unknown> }) => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const changed = payload?.new?.id ? payload.new : payload?.old;
      if (!changed?.id || (changed.user_id && changed.user_id !== userId)) return;
      void refresh();
    },
    [refresh, userId]
  );

  useMasterBusChannel({
    channelName: userId ? `ca-notif-page:${userId}` : null,
    table: 'notifications',
    filter: userId ? `user_id=eq.${userId}` : null,
    event: '*',
    onPayload: handleChange,
    onSubscriptionStatus: (status) => {
      if (status === 'SUBSCRIBED') {
        setConnectionStatus('Live Feed');
        // Skip duplicate fetch when initial mount refresh is still in flight or tab is hidden;
        // still refetch on recovered subscriptions after initial snapshot is settled.
        if (
          !ownerRef.current?.inFlight &&
          (typeof document === 'undefined' || document.visibilityState !== 'hidden')
        ) {
          void refresh();
        }
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        setConnectionStatus('Reconnecting');
      }
    },
    enabled: !!userId,
  });

  /* ── Read / dismiss ──────────────────────────────────────────────── */

  const markAsRead = useCallback(
    async (id: string | null) => {
      const owner = ownerRef.current;
      if (!userId || !owner?.active) return;
      const before = new Map(
        rowsRef.current
          .filter((n) => isUnread(n) && (id === null || n.id === id))
          .map((n) => [n.id, n])
      );
      const key = id === null ? 'read-all' : `read:${id}`;
      // For mark-all (id === null), allow clearing unread rows even when the
      // top 50 loaded rows are already read while older rows remain unread.
      if ((id !== null && before.size === 0) || owner.mutations.has(key)) return;
      if (id === null && before.size === 0 && headerNotificationCount === 0) return;
      owner.mutations.add(key);
      setActionError(null);
      owner.pending = true;
      const optimisticRows = rowsRef.current.map((n) =>
        before.has(n.id) ? { ...n, read: true, is_read: true } : n
      );
      applyRows(optimisticRows, false);
      // Resolve bearer token synchronously from the local SSO cache first so a
      // tap-to-navigate click that unmounts this page on the same tick still
      // dispatches the keepalive POST before navigation Tears down the view.
      const localSession = readLocalSession();
      const syncToken =
        localSession && localSession.userId === userId ? localSession.accessToken : null;
      const isPokerSingle = id !== null && id.startsWith('poker-');
      try {
        let accessToken = syncToken;
        if (!accessToken) {
          const { data, error: sessionError } = await supabase.auth.getSession();
          if (sessionError) throw sessionError;
          const session = data?.session;
          if (!session?.access_token || session.user.id !== userId) {
            throw new Error('The Read Could Not Verify Your Sign In.');
          }
          accessToken = session.access_token;
        }
        // Only abort if the signed-in account changed; unmounting on tap-to-navigate
        // must NOT cancel a confirmed user read action.
        const currentAccount = readLocalSession({ allowExpired: true })?.userId;
        if (currentAccount && currentAccount !== userId) return;

        const send = async (url: string, method: string, body: Record<string, unknown>) => {
          const res = await fetch(url, {
            method,
            keepalive: true,
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${accessToken}`,
            },
            body: JSON.stringify(body),
          });
          if (!res.ok || !(await res.json())?.success) {
            throw new Error('Notification Read Refused');
          }
        };
        const writes: Promise<void>[] = [];
        if (id === null) {
          writes.push(send('/api/notifications/mark-read', 'POST', {}));
          writes.push(send('/api/poker/notifications', 'PUT', { mark_all: true }));
        } else if (isPokerSingle) {
          writes.push(
            send('/api/poker/notifications', 'PUT', {
              notification_id: id.slice('poker-'.length),
            })
          );
        } else {
          writes.push(send('/api/notifications/mark-read', 'POST', { notificationId: id }));
        }
        // Both owners must settle before refreshing after a partial refusal.
        const results = await Promise.allSettled(writes);
        const failed = results.find((result) => result.status === 'rejected');
        if (failed?.status === 'rejected') throw failed.reason;
        // Re-verify active account ownership after network settlement so a
        // logout or account switch while in flight cannot resurrect cached PII
        // or broadcast a stale read event to the next account.
        const postLocal = readLocalSession({ allowExpired: true });
        if (postLocal && postLocal.userId !== userId) return;
        if (syncToken && (!postLocal || postLocal.userId !== userId)) return;
        if (!syncToken && !owner.active && !postLocal) {
          const { data: postSessionData } = await supabase.auth.getSession().catch(() => ({
            data: { session: null },
          }));
          if (postSessionData?.session?.user?.id !== userId) return;
        }
        // Persist confirmed read state into the account cache immediately so a
        // fast navigation away never paints stale unread dots on return.
        writeCache(userId, optimisticRows);
        if (id === null) {
          masterBus.emit('NOTIFICATION_READ', { notifId: null, allRead: true, userId });
        } else if (isPokerSingle) {
          masterBus.emit('NOTIFICATION_READ', {
            notifId: id,
            allRead: false,
            source: 'poker',
            userId,
          });
        } else {
          masterBus.emit('NOTIFICATION_READ', { notifId: id, allRead: false, userId });
        }
      } catch (err) {
        if (owner.active && ownerRef.current === owner) {
          // Keep the last confirmed marker until the feed resolves the outcome.
          applyRows(
            rowsRef.current.map((n) => {
              const previous = before.get(n.id);
              return previous ? { ...n, read: previous.read, is_read: previous.is_read } : n;
            }),
            false
          );
          console.warn('[Notifications] mark read failed:', (err as Error)?.message || err);
          setActionError('Read Status Could Not Be Confirmed. Please Try Again.');
        }
      } finally {
        owner.mutations.delete(key);
        if (owner.active && ownerRef.current === owner) void refresh();
      }
    },
    [userId, applyRows, refresh, headerNotificationCount]
  );

  const markAllAsRead = useCallback(() => {
    void markAsRead(null);
  }, [markAsRead]);

  const handleDelete = useCallback(
    async (id: string) => {
      const owner = ownerRef.current;
      if (!userId || !owner?.active) return;
      const key = `delete:${id}`;
      if (owner.mutations.has(key)) return;
      owner.mutations.add(key);
      setActionError(null);
      owner.pending = true;
      setDeletingIds((prev) => new Set(prev).add(id));
      const wasUnread = rowsRef.current.some((n) => n.id === id && isUnread(n));
      const synthetic = id.startsWith('poker-');
      try {
        if (!synthetic) {
          const { data, error: sessionError } = await supabase.auth.getSession();
          if (sessionError) throw sessionError;
          if (!owner.active || ownerRef.current !== owner) return;
          const session = data?.session;
          if (!session?.access_token || session.user.id !== userId) {
            throw new Error('The Dismissal Could Not Verify Your Sign In.');
          }
          const res = await fetch('/api/notifications/delete', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${session.access_token}`,
            },
            body: JSON.stringify({ id }),
          });
          const payload = (await res.json().catch(() => null)) as {
            success?: boolean;
            deleted?: number;
          } | null;
          if (
            !res.ok ||
            !payload?.success ||
            (typeof payload.deleted === 'number' && payload.deleted === 0)
          ) {
            throw new Error('Notification Dismissal Refused');
          }
        }
        if (synthetic) {
          // Persist read status on shared page_notifications when dismissing
          const { data, error: sessionError } = await supabase.auth.getSession();
          if (sessionError) throw sessionError;
          if (!owner.active || ownerRef.current !== owner) return;
          const session = data?.session;
          if (!session?.access_token || session.user.id !== userId) {
            throw new Error('The Dismissal Could Not Verify Your Sign In.');
          }
          const res = await fetch('/api/poker/notifications', {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${session.access_token}`,
            },
            body: JSON.stringify({ notification_id: id.slice('poker-'.length) }),
          });
          const payload = (await res.json().catch(() => null)) as { success?: boolean } | null;
          if (!res.ok || !payload?.success) {
            throw new Error('Notification Dismissal Refused');
          }
        }
        if (!owner.active || ownerRef.current !== owner) return;
        if (synthetic) owner.dismissedSynthetic.add(id);
        // Remove only after confirmation and immediately persist to account cache.
        const nextRows = rowsRef.current.filter((n) => n.id !== id);
        applyRows(nextRows, true);
        if (wasUnread) {
          masterBus.emit('NOTIFICATION_READ', {
            notifId: id,
            allRead: false,
            userId,
            ...(synthetic ? { source: 'poker' as const } : {}),
          });
        }
        /* The row is gone from the database now, and no realtime DELETE will
           say so: `notifications` carries RESTRICTIVE SELECT policies that call
           fn_messenger_notification_visible_to(id, ...), which does EXISTS over
           the row itself. After a delete there is no row, so the policy denies
           and Realtime drops the event for every subscriber — the bell, the
           header badge and this page's own '*' channel alike.
           This client knows what it just dismissed, so it says so directly.
           MasterBus mirrors every emit onto its BroadcastChannel, which carries
           it to the bell in this tab AND to every other tab of this browser. */
        masterBus.emit('NOTIFICATION_DISMISSED', { notificationId: id, userId });
      } catch (err) {
        if (owner.active && ownerRef.current === owner) {
          console.warn('[Notifications] delete failed:', (err as Error)?.message || err);
          setActionError('Dismissal Could Not Be Confirmed. Check The Signal And Try Again.');
        }
      } finally {
        owner.mutations.delete(key);
        if (owner.active && ownerRef.current === owner) {
          setDeletingIds((prev) => {
            const next = new Set(prev);
            next.delete(id);
            return next;
          });
          void refresh();
        }
      }
    },
    [userId, applyRows, refresh]
  );

  /**
   * Clear every notification in the list, including older ones that are not
   * loaded. One request, however many there are (Dan 2026-12-24: no limit on
   * how many notifications a player can delete). Nothing newer than the top
   * row is touched, so a signal that lands meanwhile is never lost unseen.
   */
  const clearAll = useCallback(async () => {
    const owner = ownerRef.current;
    if (!userId || !owner?.active || owner.mutations.has('clear-all')) return;
    const cleared = rowsRef.current;
    const through = cleared.reduce<string | null>((newest, row) => {
      const at = row.created_at;
      if (!at || !Number.isFinite(Date.parse(at))) return newest;
      if (!newest) return at;
      const gap = Date.parse(at) - Date.parse(newest);
      return gap > 0 || (gap === 0 && at > newest) ? at : newest;
    }, null);
    if (!through) return;
    owner.mutations.add('clear-all');
    owner.pending = true;
    setClearing(true);
    setActionError(null);
    try {
      const { data, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) throw sessionError;
      const session = data?.session;
      if (!session?.access_token || session.user.id !== userId) {
        throw new Error('Clear All Could Not Verify Your Sign In.');
      }
      const send = async (url: string, method: string, body: Record<string, unknown>) => {
        const res = await fetch(url, {
          method,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify(body),
        });
        const payload = (await res.json().catch(() => null)) as {
          success?: boolean;
          done?: boolean;
        } | null;
        if (!res.ok || !payload?.success) throw new Error('Clear All Refused');
        return payload;
      };
      // A very long list is answered in parts. Each part removed rows or the
      // server would have refused, so this always ends.
      while (
        (await send('/api/notifications/delete', 'POST', { all: true, through })).done !== true
      ) {
        if (!owner.active || ownerRef.current !== owner) return;
      }
      // Page updates are shared rows: they are marked read, then hidden here.
      if (cleared.some((row) => row.id.startsWith('poker-'))) {
        await send('/api/poker/notifications', 'PUT', { mark_all: true });
      }
      if (!owner.active || ownerRef.current !== owner) return;
      const gone = new Set(cleared.map((row) => row.id));
      gone.forEach((id) => {
        if (id.startsWith('poker-')) owner.dismissedSynthetic.add(id);
      });
      applyRows(rowsRef.current.filter((row) => !gone.has(row.id)));
      setShowClearAll(false);
      // Realtime cannot announce a delete (see handleDelete), so tell the bell
      // and the other tabs directly.
      masterBus.emit('NOTIFICATION_READ', { notifId: null, allRead: true, userId });
      gone.forEach((notificationId) =>
        masterBus.emit('NOTIFICATION_DISMISSED', { notificationId, userId })
      );
    } catch (err) {
      if (owner.active && ownerRef.current === owner) {
        console.warn('[Notifications] clear all failed:', (err as Error)?.message || err);
        setActionError('Not Everything Could Be Cleared. Please Try Again.');
      }
    } finally {
      owner.mutations.delete('clear-all');
      if (owner.active && ownerRef.current === owner) {
        setClearing(false);
        void refresh();
      }
    }
  }, [userId, applyRows, refresh]);

  /* ── Tap ─────────────────────────────────────────────────────────────
   * No routing rules live here. `link` came from the server-side resolver;
   * all this decides is whether the destination is inside this SPA (a route
   * change, keeping the warm client and its sockets alive) or outside it (a
   * real navigation). */

  const handleTap = useCallback(
    (n: FeedNotification) => {
      if (isUnread(n)) markAsRead(n.id);

      const raw = destinationOf(n);
      if (!raw) {
        // Rendered unclickable, so this is unreachable in practice. It exists
        // so a future type that slips past the resolver fails visibly in the
        // console rather than looking like a broken tap.
        console.warn('[Notifications] No route for type:', n.type, n.id);
        return;
      }

      let path = raw.trim();
      if (path.startsWith('http://') || path.startsWith('https://')) {
        try {
          const url = new URL(path);
          if (isSameSmarterPokerHost(url.hostname)) {
            path = url.pathname + url.search + url.hash;
          } else {
            openInBrowser(path);
            return;
          }
        } catch {
          console.warn('[Notifications] Invalid URL:', raw);
          return;
        }
      }
      if (!path.startsWith('/') || path.startsWith('//')) {
        console.warn('[Notifications] Refused unsafe destination:', raw);
        return;
      }

      const strippedArenaPath = stripClubArenaBasePrefix(path);
      if (strippedArenaPath !== null) {
        // Strip the basename on an exact segment boundary — react-router re-applies it.
        navigate(strippedArenaPath);
        return;
      }
      if (isInAppClubArenaRoute(path)) {
        navigate(path);
        return;
      }
      leaveForHub(path);
    },
    [markAsRead, navigate]
  );

  /* ── Render ──────────────────────────────────────────────────────── */

  const showSkeleton = loading && notifications.length === 0;

  return (
    <div className="ca-notif arena-workspace">
      {/* #SmarterDesign (Dan 2026-11-27): the arena mast carries the title and
          the chrome "?", whose panel holds the page description; the page bar
          under it keeps only the live status. */}
      <ArenaWorkspaceHeader
        area="reports"
        title="Notifications"
        summary="Seat Calls, Tournament Starts, Settlements, Messages And Club Announcements. Tap A Signal To Go Straight To It."
      />
      <PageBar
        titleAs={false}
        showHelp={false}
        title="Notifications"
        status={
          error
            ? 'Refresh Needed'
            : loading
              ? 'Synchronizing'
              : userId
                ? connectionStatus
                : 'Sign In Required'
        }
      />

      <div className="ca-notif__bar arena-case arena-ops-case">
        <div
          className="ca-notif__filters arena-switch arena-ops-keys"
          role="group"
          aria-label="Filter Notifications"
        >
          <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>
            All <span>{deliveredNotifications.length}</span>
          </button>
          <button
            type="button"
            aria-pressed={filter === 'unread'}
            onClick={() => setFilter('unread')}
          >
            Unread <span>{unreadCount}</span>
          </button>
        </div>
        <div className="ca-notif__actions arena-switch arena-ops-keys">
          {(() => {
            const visibleMutedCount =
              listMutedNotificationTargets(mutedTypeKeys).length +
              listMutedNotificationTargets(phoneOffKeys).filter((t) => !mutedTypeKeys.has(t.key))
                .length;
            if (visibleMutedCount === 0) return null;
            return (
              <button
                type="button"
                data-testid="ca-notif-muted-manager-trigger"
                onClick={() => {
                  setActionError(null);
                  setShowMutedManager(true);
                }}
              >
                {`Turned Off (${visibleMutedCount})`}
              </button>
            );
          })()}
          <button type="button" onClick={() => navigate('/settings?tab=notifications')}>
            Alert Controls
          </button>
          {(unreadCount > 0 || headerNotificationCount > 0) && (
            <button type="button" className="ca-notif__markall" onClick={markAllAsRead}>
              Mark All Read
            </button>
          )}
          {deliveredNotifications.length > 0 && (
            <button
              type="button"
              data-testid="ca-notif-clear-all"
              onClick={() => {
                setActionError(null);
                setShowClearAll(true);
              }}
            >
              Clear All
            </button>
          )}
        </div>
      </div>

      {/* The way back into push enrolment. FirstRunPushPrompt asks once and
        then never again, which is right for a modal and wrong as the only
        door: this page is where somebody goes when they wonder why their
        phone has been quiet. Renders nothing when this device is already
        subscribed or the player has explicitly turned push off. */}
      <PushEnableBanner />

      {undoMute && (
        <div
          className="ca-notif__undoBar arena-case arena-ops-case"
          role="status"
          aria-live="polite"
          data-testid="ca-notif-mute-undo-bar"
        >
          <span>{`Turned Off ${undoMute.label} Notifications`}</span>
          <div className="ca-notif__undoActions">
            <button
              type="button"
              className="ca-notif__undoBtn"
              disabled={mutingTypeKey === undoMute.key}
              onClick={() => void handleToggleTypeMute(undoMute, true)}
            >
              Undo
            </button>
            <button
              type="button"
              className="ca-notif__undoClose"
              aria-label="Dismiss Notice"
              onClick={() => setUndoMute(null)}
            >
              Close
            </button>
          </div>
        </div>
      )}

      {actionError && (
        <div className="ca-notif__actionError arena-case arena-ops-case" role="alert">
          <p>{actionError}</p>
          <button type="button" onClick={() => setActionError(null)}>
            Close Message
          </button>
        </div>
      )}

      {error && (
        <div className="ca-notif__empty arena-case arena-ops-case" role="alert">
          <p>{error}</p>
          <button
            type="button"
            onClick={() => {
              void refresh();
            }}
          >
            Try Again
          </button>
        </div>
      )}
      <div className="ca-notif__list arena-case arena-ops-case">
        {showSkeleton ? (
          [0, 1, 2, 3, 4].map((i) => (
            <div className="ca-notif__skelRow arena-ledger-row" key={i} aria-hidden="true">
              <div className="ca-notif__skelAvatar" />
              <div className="ca-notif__skelLines">
                <div className="ca-notif__skelLine ca-notif__skelLine--long" />
                <div className="ca-notif__skelLine ca-notif__skelLine--short" />
              </div>
            </div>
          ))
        ) : error && notifications.length === 0 ? null : notifications.length === 0 ? (
          <div className="ca-notif__empty">
            <h3>No Signals Yet</h3>
            <p>
              Seat Calls, Tournament Starts, Settlements, Friend Requests And Club Announcements
              Will Land Here.
            </p>
          </div>
        ) : visibleNotifications.length === 0 ? (
          <div className="ca-notif__empty" role="status">
            <h3>All Signals Cleared</h3>
            <p>There Are No Unread Notifications.</p>
            <button type="button" onClick={() => setFilter('all')}>
              View All Notifications
            </button>
          </div>
        ) : (
          listItems.map((item, index) => {
            if (item.kind === 'more') {
              return (
                <div
                  key={`more:${item.headId}`}
                  className="ca-notif__more arena-switch arena-ops-keys"
                >
                  <button
                    type="button"
                    data-testid="ca-notif-show-earlier"
                    onClick={() => setExpandedRepeats((prev) => new Set(prev).add(item.headId))}
                  >
                    {`Show ${item.count} Earlier Like This${item.unread > 0 ? ` (${item.unread} Unread)` : ''}`}
                  </button>
                </div>
              );
            }
            const n = item.row;
            const thumbnail = tournamentArt?.get(notificationTournamentId(n));
            const unread = isUnread(n);
            const clickable = !!destinationOf(n);
            const joinNotice = readJoinNotice(n.joinNotice);
            const { glyph, bg } = categorise(n.type, n.message, n.data);
            const displayTitle = formatNotificationDisplayText(
              n.title,
              n.type,
              n.data,
              n.operational_resolution
            );
            const displayMessage = formatNotificationDisplayText(
              n.message,
              n.type,
              n.data,
              n.operational_resolution
            );
            const resolutionStatus = resolveOperationalResolutionStatus(n);
            const rowClass = [
              'ca-notif__row arena-ledger-row',
              unread ? 'ca-notif__row--unread' : '',
              deletingIds.has(n.id) ? 'ca-notif__row--deleting' : '',
            ]
              .filter(Boolean)
              .join(' ');

            const bucket = dayBucket(n.created_at);
            let previous: FeedNotification | null = null;
            for (let k = index - 1; k >= 0; k -= 1) {
              const it = listItems[k];
              if (it.kind === 'row') {
                previous = it.row;
                break;
              }
            }
            const showHeading = !previous || dayBucket(previous.created_at) !== bucket;

            return (
              <Fragment key={n.id}>
                {showHeading && (
                  <h2
                    className="ca-notif__day arena-section-title"
                    aria-label={`${bucket} Notifications`}
                  >
                    {bucket}
                  </h2>
                )}
                <article
                  className={rowClass}
                  data-notif-id={n.id}
                  aria-busy={deletingIds.has(n.id) || undefined}
                  onTouchStart={(e) => startLongPress(n, e)}
                  onTouchMove={moveLongPress}
                  onTouchEnd={clearLongPress}
                  onTouchCancel={clearLongPress}
                  onPointerCancel={clearLongPress}
                  onPointerLeave={clearLongPress}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    openActionSheet(n);
                  }}
                >
                  <button
                    type="button"
                    className={`ca-notif__tap${clickable ? ' ca-notif__tap--clickable' : ''}`}
                    onClick={
                      clickable
                        ? () => {
                            const suppressed = suppressNextTapRef.current;
                            if (
                              suppressed &&
                              suppressed.id === n.id &&
                              Date.now() <= suppressed.until
                            ) {
                              suppressNextTapRef.current = null;
                              return;
                            }
                            suppressNextTapRef.current = null;
                            handleTap(n);
                          }
                        : undefined
                    }
                    disabled={!clickable}
                    aria-label={
                      clickable
                        ? `${n.actor_name || displayTitle || 'Notification'} ${displayMessage || ''}. ${timeAgo(n.created_at)}`
                        : undefined
                    }
                  >
                    <div className="ca-notif__avatarWrap">
                      {n.actor_avatar_url ? (
                        <>
                          <img
                            className="ca-notif__avatar"
                            src={getAvatarWithFallback(
                              n.actor_avatar_url,
                              n.id,
                              n.actor_name || 'Player',
                              54
                            )}
                            alt=""
                            loading="lazy"
                            width={54}
                            height={54}
                            onError={(e) => {
                              const img = e.currentTarget;
                              if (img.getAttribute('src') !== DEFAULT_AVATAR) {
                                img.src = DEFAULT_AVATAR;
                              }
                            }}
                          />
                          <span className="ca-notif__badge" style={{ background: bg }}>
                            <CategoryIcon glyph={glyph} />
                          </span>
                        </>
                      ) : (
                        /* A system signal has no actor. It used to borrow the
                           hub's placeholder portrait (a hooded figure), which
                           made every ledger alert look like a stranger's DM.
                           The category plate is the honest face for it. */
                        <span
                          className="ca-notif__systemTile"
                          style={{ borderColor: bg, color: bg }}
                          aria-hidden="true"
                        >
                          <CategoryIcon glyph={glyph} size={22} />
                          {thumbnail && (
                            <img
                              key={thumbnail}
                              className="ca-notif__avatar"
                              src={thumbnail}
                              style={{ position: 'absolute', inset: 0 }}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              alt=""
                              onError={(e) => {
                                e.currentTarget.style.display = 'none';
                              }}
                            />
                          )}
                        </span>
                      )}
                    </div>

                    <div className="ca-notif__body">
                      <div className="ca-notif__text">
                        <span className="ca-notif__actor">{n.actor_name || displayTitle}</span>{' '}
                        {displayMessage}
                      </div>
                      <div className="ca-notif__timeRow">
                        <span className="ca-notif__time">{timeAgo(n.created_at)}</span>
                        {resolutionStatus && (
                          <span
                            className={`ca-notif__statusPill ca-notif__statusPill--${resolutionStatus}`}
                            data-testid={`ca-notif-resolution-${resolutionStatus}`}
                          >
                            {resolutionStatus === 'resolved' ? 'Resolved' : 'Active'}
                          </span>
                        )}
                      </div>
                    </div>

                    {unread && <span className="ca-notif__dot" aria-label="Unread" />}
                  </button>
                  <button
                    type="button"
                    className="ca-notif__options"
                    title="Notification Options"
                    aria-label="Notification Options"
                    onClick={() => {
                      openActionSheet(n);
                    }}
                  >
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="currentColor"
                      aria-hidden="true"
                    >
                      <circle cx="5" cy="12" r="2" />
                      <circle cx="12" cy="12" r="2" />
                      <circle cx="19" cy="12" r="2" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    className="ca-notif__delete"
                    title="Dismiss"
                    aria-label={`Dismiss ${displayTitle || displayMessage || 'Notification'}`}
                    disabled={deletingIds.has(n.id)}
                    onClick={() => handleDelete(n.id)}
                  >
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      aria-hidden="true"
                    >
                      <path d="M18 6L6 18M6 6l12 12" />
                    </svg>
                  </button>
                  {joinNotice && (
                    <JoinNoticeActions
                      notice={joinNotice}
                      playerName={n.actor_name}
                      onState={(state) => setJoinState(n.id, state)}
                    />
                  )}
                </article>
              </Fragment>
            );
          })
        )}
      </div>

      {actionSheetNotif &&
        (() => {
          const muteTarget = resolveNotificationMuteTarget(actionSheetNotif);
          const isMuted = muteTarget ? mutedTypeKeys.has(muteTarget.key) : false;
          const busy = Boolean(muteTarget && mutingTypeKey === muteTarget.key);
          const deletingThis = deletingIds.has(actionSheetNotif.id);
          return renderAboveTheFooter(
            <div
              ref={actionSheetTrapRef}
              className="ca-notif__sheetBackdrop"
              role="dialog"
              aria-modal="true"
              aria-label="Notification Options"
              aria-busy={busy || undefined}
              data-testid="ca-notif-action-sheet"
              onClick={() => {
                if (!muteBusyRef.current) setActionSheetNotif(null);
              }}
            >
              <div className="ca-notif__sheet arena-case" onClick={(e) => e.stopPropagation()}>
                <div className="ca-notif__sheetTitle">
                  {actionSheetNotif.actor_name ||
                    formatNotificationDisplayText(
                      actionSheetNotif.title,
                      actionSheetNotif.type,
                      actionSheetNotif.data,
                      actionSheetNotif.operational_resolution
                    ) ||
                    'Notification'}
                </div>

                {actionError && (
                  <div className="ca-notif__sheetError" role="alert">
                    {actionError}
                  </div>
                )}

                {muteTarget && (
                  <button
                    type="button"
                    className="ca-notif__sheetItem"
                    disabled={busy || loadingMutePrefs}
                    onClick={() => void handleToggleTypeMute(muteTarget, isMuted)}
                  >
                    <span className="ca-notif__sheetItemLabel">
                      {isMuted
                        ? `Turn On ${muteTarget.label} Notifications`
                        : `Don't Receive ${muteTarget.label} Notifications`}
                    </span>
                    <span className="ca-notif__sheetItemSub">
                      {isMuted
                        ? 'Resume Receiving These Notifications.'
                        : 'Stop Receiving These Notifications. You Can Re-Enable Anytime In Settings.'}
                    </span>
                  </button>
                )}

                {muteTarget && !isMuted && (
                  <>
                    <button
                      type="button"
                      className="ca-notif__sheetItem"
                      data-testid="ca-notif-snooze-hour"
                      disabled={busy || loadingMutePrefs}
                      onClick={() =>
                        void handleSwitchAction(muteTarget, {
                          kind: 'snooze',
                          until: new Date(Date.now() + 60 * 60 * 1000),
                        })
                      }
                    >
                      <span className="ca-notif__sheetItemLabel">Snooze For 1 Hour</span>
                      <span className="ca-notif__sheetItemSub">
                        {`No ${muteTarget.label} Notifications For An Hour, Then Back On By Itself.`}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="ca-notif__sheetItem"
                      data-testid="ca-notif-snooze-morning"
                      disabled={busy || loadingMutePrefs}
                      onClick={() =>
                        void handleSwitchAction(muteTarget, {
                          kind: 'snooze',
                          until: nextMorning(),
                        })
                      }
                    >
                      <span className="ca-notif__sheetItemLabel">
                        Snooze Until Tomorrow Morning
                      </span>
                      <span className="ca-notif__sheetItemSub">Back On At 8:00 AM.</span>
                    </button>
                    <button
                      type="button"
                      className="ca-notif__sheetItem"
                      data-testid="ca-notif-phone-toggle"
                      disabled={busy || loadingMutePrefs}
                      onClick={() =>
                        void handleSwitchAction(muteTarget, {
                          kind: 'phone',
                          enabled: phoneOffKeys.has(muteTarget.key),
                        })
                      }
                    >
                      <span className="ca-notif__sheetItemLabel">
                        {phoneOffKeys.has(muteTarget.key)
                          ? 'Send These To My Phone Again'
                          : 'Keep In The Bell, Not On My Phone'}
                      </span>
                      <span className="ca-notif__sheetItemSub">
                        {phoneOffKeys.has(muteTarget.key)
                          ? 'Phone Alerts Resume For This Type.'
                          : 'Still Listed Here, With No Phone Alert.'}
                      </span>
                    </button>
                  </>
                )}

                {isUnread(actionSheetNotif) && (
                  <button
                    type="button"
                    className="ca-notif__sheetItem"
                    disabled={busy || deletingThis}
                    onClick={() => {
                      const targetId = actionSheetNotif.id;
                      setActionSheetNotif(null);
                      void markAsRead(targetId);
                    }}
                  >
                    <span className="ca-notif__sheetItemLabel">Mark As Read</span>
                  </button>
                )}

                <button
                  type="button"
                  className="ca-notif__sheetItem"
                  disabled={busy || deletingThis}
                  onClick={() => {
                    const targetId = actionSheetNotif.id;
                    setActionSheetNotif(null);
                    void handleDelete(targetId);
                  }}
                >
                  <span className="ca-notif__sheetItemLabel">Remove This Notification</span>
                </button>

                <button
                  type="button"
                  className="ca-notif__sheetCancel"
                  disabled={busy}
                  onClick={() => {
                    if (!muteBusyRef.current) setActionSheetNotif(null);
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          );
        })()}
      {showClearAll &&
        renderAboveTheFooter(
          <div
            ref={clearAllTrapRef}
            className="ca-notif__sheetBackdrop"
            role="dialog"
            aria-modal="true"
            aria-label="Clear All Notifications"
            aria-busy={clearing || undefined}
            data-testid="ca-notif-clear-all-sheet"
            onClick={() => setShowClearAll(false)}
          >
            <div className="ca-notif__sheet arena-case" onClick={(e) => e.stopPropagation()}>
              <div className="ca-notif__sheetTitle">Clear All Notifications?</div>
              {actionError && (
                <div className="ca-notif__sheetError" role="alert">
                  {actionError}
                </div>
              )}
              <p className="ca-notif__clearText">
                This Removes Every Notification, Read And Unread, Including Older Ones Not Shown
                Yet. It Cannot Be Undone.
              </p>
              <div className="ca-notif__clearKeys arena-switch arena-ops-keys">
                <button type="button" onClick={() => setShowClearAll(false)}>
                  {clearing ? 'Close' : 'Keep Them'}
                </button>
                <button
                  type="button"
                  className="ca-notif__clearConfirm"
                  disabled={clearing}
                  onClick={() => void clearAll()}
                >
                  {clearing ? 'Clearing...' : 'Clear All'}
                </button>
              </div>
            </div>
          </div>
        )}
      {showMutedManager &&
        (() => {
          const mutedTargets = listMutedNotificationTargets(mutedTypeKeys);
          const phoneTargets = listMutedNotificationTargets(phoneOffKeys).filter(
            (t) => !mutedTypeKeys.has(t.key)
          );
          const managerBusy = mutingTypeKey !== null;
          return renderAboveTheFooter(
            <div
              ref={mutedManagerTrapRef}
              className="ca-notif__sheetBackdrop"
              role="dialog"
              aria-modal="true"
              aria-label="Turned Off Notifications"
              aria-busy={managerBusy || undefined}
              data-testid="ca-notif-muted-manager-sheet"
              onClick={() => {
                if (!muteBusyRef.current) setShowMutedManager(false);
              }}
            >
              <div className="ca-notif__sheet arena-case" onClick={(e) => e.stopPropagation()}>
                <div className="ca-notif__sheetTitle">Turned Off Notifications</div>
                {actionError && (
                  <div className="ca-notif__sheetError" role="alert">
                    {actionError}
                  </div>
                )}
                {mutedTargets.length === 0 ? (
                  <div className="ca-notif__sheetEmpty">No Notification Types Are Turned Off.</div>
                ) : (
                  mutedTargets.map((target) => {
                    const until = snoozedUntil.get(target.key);
                    return (
                      <div key={target.key} className="ca-notif__mutedRow">
                        <span className="ca-notif__mutedRowText">
                          <span className="ca-notif__sheetItemLabel">{target.label}</span>
                          {until && (
                            <span
                              className="ca-notif__sheetItemSub"
                              data-testid="ca-notif-snoozed-until"
                            >
                              {`Snoozed Until ${formatSnoozeEnd(until)}`}
                            </span>
                          )}
                        </span>
                        <button
                          type="button"
                          className="ca-notif__mutedTurnOn"
                          disabled={managerBusy}
                          onClick={() => void handleToggleTypeMute(target, true)}
                        >
                          Turn On
                        </button>
                      </div>
                    );
                  })
                )}
                {phoneTargets.length > 0 && (
                  <>
                    <div className="ca-notif__sheetTitle ca-notif__sheetSubTitle">
                      Bell Only, Not On Your Phone
                    </div>
                    {phoneTargets.map((target) => (
                      <div key={`phone:${target.key}`} className="ca-notif__mutedRow">
                        <span className="ca-notif__sheetItemLabel">{target.label}</span>
                        <button
                          type="button"
                          className="ca-notif__mutedTurnOn"
                          disabled={managerBusy}
                          onClick={() =>
                            void handleSwitchAction(target, { kind: 'phone', enabled: true })
                          }
                        >
                          Phone On
                        </button>
                      </div>
                    ))}
                  </>
                )}
                <button
                  type="button"
                  className="ca-notif__sheetCancel"
                  disabled={managerBusy}
                  onClick={() => {
                    if (!muteBusyRef.current) setShowMutedManager(false);
                  }}
                >
                  Done
                </button>
              </div>
            </div>
          );
        })()}
    </div>
  );
}

/**
 * THE SHEETS PAINT ABOVE THE FOOTER (2026-12-22). Post-deploy run 51149069106:
 * on the live page the Poker Arena bottom nav took the click meant for the
 * Turned Off sheet's "Turn On" button. AppLayout's `.casinoStage` is
 * `isolation: isolate` and lifts every page only to `z-index: 1`, so a fixed
 * sheet rendered inside the page could never rise above the nav's 1000,
 * whatever its own z-index said. Both sheets now render into <body> (the same
 * cure as the first-run welcome modal), inside a layer that carries the page's
 * classes so their styles still apply. Pinned by
 * tests/unit/notificationSheetsClearTheFooter.test.ts.
 */
function renderAboveTheFooter(sheet: React.ReactElement) {
  if (typeof document === 'undefined') return sheet;
  return createPortal(
    <div className="ca-notif ca-notif--layer arena-workspace">{sheet}</div>,
    document.body
  );
}

/**
 * Matches the World Hub page's format exactly ("Just now", "5m", "2h", "3d")
 * rather than lib/date's formatRelativeShort ("5m ago"), so the two surfaces
 * do not disagree about the same row. Deliberate, not an oversight.
 */
/** "8:00 AM", or "Dec 19, 8:00 AM" when the snooze ends on another day. */
function formatSnoozeEnd(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const sameDay = new Date().toDateString() === d.toDateString();
  return sameDay
    ? time
    : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}

function timeAgo(date: string | null | undefined): string {
  if (!date) return '';
  const s = Math.floor((Date.now() - new Date(date).getTime()) / 1000);
  if (!Number.isFinite(s)) return '';
  if (s < 60) return 'Just now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}
