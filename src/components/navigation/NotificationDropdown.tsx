/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  NOTIFICATION DROPDOWN — Alert Center
 * Shows recent notifications with actions
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { useState, useEffect, useRef } from 'react';
import { useIsMounted } from '../../hooks/useIsMounted';
import { useVisibilityRefresh } from '../../hooks/useVisibilityRefresh';
import { supabase } from '../../lib/supabase';
import { masterBus } from '../../core/MasterBus';
import { useMasterBusChannel } from '../../hooks/useMasterBusChannel';
import { useMasterBusSubscription } from '../../hooks/useMasterBusSubscription';
import { useAuthUser } from '../../hooks/useAuthUser';
import { readLocalSession } from '../../lib/authUtils';
import { formatRelativeShort as formatTime } from '@/lib/date';
import styles from './NotificationDropdown.module.css';
import { leaveForHub, openInBrowser } from '../../lib/openExternal';
import {
  CHAT_MESSAGE_TYPE_EXCLUSION_OR,
  isChatMessageNotificationType,
  isHistoryOnlyNotificationType,
  isKeptOutOfTheBell,
  isPushOnlyNotificationType,
} from '../../lib/notificationFilters';
import { buildTableInviteDeepLink } from '../../services/NotificationService';
import { reportError } from '../../utils/errorReporter';
import {
  LONG_PRESS_MS,
  LONG_PRESS_MOVE_PX,
  listMutedNotificationTargets,
  isNotificationTypeTurnedOff,
  TURNED_OFF_EXCLUSION_OR,
  resolveNotificationMuteTarget,
  fetchMutedNotificationTypes,
  setNotificationTypeEnabled,
  type NotificationMuteTarget,
} from '../../lib/notificationTypeMute';
import {
  categoriseNotification,
  CLUB_ARENA_BASE_PATH,
  formatNotificationDisplayText,
  groupConsecutivePromoNotifications,
  isInAppClubArenaRoute,
  isOperationalTelemetryNotification,
  isSameSmarterPokerHost,
  resolveNotificationDisplayTitle,
  resolveOperationalResolutionStatus,
  stripClubArenaBasePrefix,
} from '../../lib/notificationDisplay';

interface Notification {
  id: string;
  type: string;
  title: string;
  message: string;
  data?: Record<string, any>;
  operational_resolution?: { status?: string | null } | null;
  isRead: boolean;
  createdAt: string;
  groupedIds?: string[];
  groupedCount?: number;
  /**
   * Destination, already resolved by /api/notifications/feed using the one
   * canonical resolver (World Hub src/lib/notificationRoute.js). Null means
   * there is genuinely nowhere to go, and the row must not pretend otherwise.
   */
  link?: string | null;
}

interface NotificationDropdownProps {
  onNavigate?: (path: string) => void;
}

export default function NotificationDropdown({ onNavigate }: NotificationDropdownProps) {
  const { user } = useAuthUser();
  const [isOpen, setIsOpen] = useState(false);
  const isMounted = useIsMounted();
  const [notifications, setNotifications] = useState<Notification[]>([]);
  /* The bus handlers below read the current list to recount unread rows.
     Reading it from a ref keeps them out of the state updater, which React
     may run twice and which must stay free of side effects. */
  const notificationsRef = useRef<Notification[]>([]);
  const [loading, setLoading] = useState(true);
  const [visibleItems, setVisibleItems] = useState<Set<number>>(new Set());
  const staggerTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const loadSeqRef = useRef(0);
  const activeUserIdRef = useRef<string | null>(user?.id ?? null);
  const markingReadIdsRef = useRef<Set<string>>(new Set());
  const markingAllReadRef = useRef(false);
  const [menuNotifId, setMenuNotifId] = useState<string | null>(null);
  const [mutedTypeKeys, setMutedTypeKeys] = useState<Set<string>>(() => new Set());
  const [mutingTypeKey, setMutingTypeKey] = useState<string | null>(null);
  const [undoMute, setUndoMute] = useState<NotificationMuteTarget | null>(null);
  const [muteError, setMuteError] = useState<string | null>(null);
  const [showMutedPanel, setShowMutedPanel] = useState(false);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressScrollCleanupRef = useRef<(() => void) | null>(null);
  const touchOriginRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const suppressNextClickRef = useRef<{ id: string; until: number } | null>(null);
  const muteBusyRef = useRef(false);
  const mutePrefsSeqRef = useRef(0);
  const muteAbortRef = useRef<AbortController | null>(null);
  const lastCompletedFetchAtRef = useRef(0);
  const realtimeInvalidatedRef = useRef(false);
  const prevIsOpenRef = useRef(false);
  const coalescedRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearCoalescedRefreshTimer = () => {
    if (coalescedRefreshTimerRef.current) {
      clearTimeout(coalescedRefreshTimerRef.current);
      coalescedRefreshTimerRef.current = null;
    }
  };

  const clearLongPress = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    if (longPressScrollCleanupRef.current) {
      longPressScrollCleanupRef.current();
      longPressScrollCleanupRef.current = null;
    }
  };

  const hydrateMutedTypes = async () => {
    const targetUserId = activeUserIdRef.current;
    if (!targetUserId) return;
    const seq = ++mutePrefsSeqRef.current;
    muteAbortRef.current?.abort();
    const controller = new AbortController();
    muteAbortRef.current = controller;
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) {
        reportError(sessionError, 'NotificationDropdown.mute_pref_session');
        return;
      }
      if (
        !isMounted.current ||
        activeUserIdRef.current !== targetUserId ||
        seq !== mutePrefsSeqRef.current
      ) {
        return;
      }
      const session = sessionData?.session;
      if (!session?.access_token || session.user?.id !== targetUserId) return;
      const muted = await fetchMutedNotificationTypes(
        session.access_token,
        fetch,
        controller.signal
      );
      if (
        isMounted.current &&
        activeUserIdRef.current === targetUserId &&
        seq === mutePrefsSeqRef.current
      ) {
        setMutedTypeKeys(muted);
      }
    } catch {
      /* best-effort pref load */
    }
  };

  const openItemMenu = async (notifId: string) => {
    clearLongPress();
    setMuteError(null);
    const willOpen = menuNotifId !== notifId;
    setMenuNotifId(willOpen ? notifId : null);
    if (!willOpen) return;
    await hydrateMutedTypes();
  };

  const handleToggleTypeMute = async (target: NotificationMuteTarget, nextEnabled: boolean) => {
    if (!target?.key || muteBusyRef.current) return;
    const targetUserId = activeUserIdRef.current;
    if (!targetUserId) return;
    muteBusyRef.current = true;
    mutePrefsSeqRef.current += 1;
    setMutingTypeKey(target.key);
    setMuteError(null);
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) {
        reportError(sessionError, 'NotificationDropdown.mute_save_session');
        if (isMounted.current) setMuteError('Could Not Update Notification Preference.');
        return;
      }
      const session = sessionData?.session;
      if (!session?.access_token || session.user?.id !== targetUserId) {
        if (isMounted.current) setMuteError('Could Not Verify Your Sign In.');
        return;
      }
      await setNotificationTypeEnabled(target.key, nextEnabled, session.access_token);
      if (!isMounted.current || activeUserIdRef.current !== targetUserId) return;
      mutePrefsSeqRef.current += 1;
      setMutedTypeKeys((prev) => {
        const next = new Set(prev);
        if (nextEnabled) next.delete(target.key);
        else next.add(target.key);
        return next;
      });
      masterBus.emit('NOTIFICATION_PREFS_CHANGED', {
        userId: targetUserId,
        key: target.key,
        enabled: nextEnabled,
      });
      setMenuNotifId(null);
      setUndoMute((prev) => (nextEnabled ? (prev?.key === target.key ? null : prev) : target));
    } catch (err) {
      reportError(err, 'NotificationDropdown.mute_save');
      if (isMounted.current) setMuteError('Could Not Update Notification Preference.');
    } finally {
      muteBusyRef.current = false;
      if (isMounted.current) setMutingTypeKey(null);
    }
  };

  const clearStaggerTimers = () => {
    staggerTimersRef.current.forEach((t) => clearTimeout(t));
    staggerTimersRef.current = [];
  };

  // Cleanup stagger, long-press, and abort controllers on unmount
  useEffect(() => {
    return () => {
      clearStaggerTimers();
      clearLongPress();
      clearCoalescedRefreshTimer();
      muteAbortRef.current?.abort();
    };
  }, []);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    notificationsRef.current = notifications;
  }, [notifications]);

  // Auto-dismiss Undo bar after 8s so it does not linger across a session
  useEffect(() => {
    if (!undoMute) return;
    const timer = setTimeout(() => setUndoMute(null), 8000);
    return () => clearTimeout(timer);
  }, [undoMute]);

  useEffect(() => {
    activeUserIdRef.current = user?.id ?? null;
    loadSeqRef.current += 1;
    mutePrefsSeqRef.current += 1;
    muteBusyRef.current = false;
    muteAbortRef.current?.abort();
    markingReadIdsRef.current.clear();
    clearStaggerTimers();
    clearLongPress();
    clearCoalescedRefreshTimer();
    lastCompletedFetchAtRef.current = 0;
    realtimeInvalidatedRef.current = false;
    prevIsOpenRef.current = false;
    suppressNextClickRef.current = null;
    notificationsRef.current = [];
    setNotifications([]);
    setVisibleItems(new Set());
    setMenuNotifId(null);
    setMutedTypeKeys(new Set());
    setMutingTypeKey(null);
    setUndoMute(null);
    setMuteError(null);
    setShowMutedPanel(false);
    if (user?.id) {
      void loadNotifications(user.id, loadSeqRef.current);
    } else {
      setLoading(false);
      setIsOpen(false);
    }
  }, [user?.id]);

  const triggerSilentRefetch = (force = false) => {
    const targetUserId = activeUserIdRef.current;
    if (!targetUserId) return;
    const now = Date.now();
    if (
      !force &&
      !realtimeInvalidatedRef.current &&
      lastCompletedFetchAtRef.current > 0 &&
      now - lastCompletedFetchAtRef.current < 10_000
    ) {
      return;
    }
    const nextSeq = ++loadSeqRef.current;
    void loadNotifications(targetUserId, nextSeq, { silent: true });
  };

  const scheduleCoalescedOperationalRefresh = () => {
    if (coalescedRefreshTimerRef.current) return;
    coalescedRefreshTimerRef.current = setTimeout(() => {
      coalescedRefreshTimerRef.current = null;
      if (!isMounted.current || !activeUserIdRef.current) return;
      triggerSilentRefetch(true);
    }, 150);
  };

  const visibilityRefresh = useVisibilityRefresh(() => {
    triggerSilentRefetch(false);
  });

  useEffect(() => {
    const wasOpen = prevIsOpenRef.current;
    prevIsOpenRef.current = isOpen;
    if (isOpen && user?.id) {
      void hydrateMutedTypes();
      if (!wasOpen) {
        triggerSilentRefetch(false);
      }
    }
  }, [isOpen, user?.id]);

  useMasterBusSubscription('NOTIFICATION_PREFS_CHANGED', (payload) => {
    if (!activeUserIdRef.current || payload?.userId !== activeUserIdRef.current || !payload?.key) {
      return;
    }
    setMutedTypeKeys((prev) => {
      const next = new Set(prev);
      if (payload.enabled) next.delete(payload.key);
      else next.add(payload.key);
      return next;
    });
  });

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setMenuNotifId(null);
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (menuNotifId) {
          setMenuNotifId(null);
        } else {
          setIsOpen(false);
        }
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, menuNotifId]);

  const loadNotifications = async (
    targetUserId: string,
    seq: number,
    options?: { silent?: boolean }
  ) => {
    const isCurrentLoad = () =>
      isMounted.current && loadSeqRef.current === seq && activeUserIdRef.current === targetUserId;

    const silent = options?.silent === true && notificationsRef.current.length > 0;
    if (!silent) {
      setLoading(true);
    }

    /**
     * Read through /api/notifications/feed, not straight from Supabase.
     *
     * This dropdown used to query the table itself and then re-derive a
     * destination from the `data` column, while the notifications page next
     * to it derived one from `metadata` — two components, one table, two
     * disagreeing answers, and most rows dead in both. The feed API now
     * resolves the destination once, server-side, and also joins the actor
     * profile that friend_* notifications need in order to route at all.
     * Consuming it here means this component holds no routing rules.
     */
    let mapped: Notification[] | null = null;
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (!isCurrentLoad()) return;
      if (sessionError) {
        reportError(sessionError, 'NotificationDropdown.session_read');
      }
      const sessionUserId = sessionData?.session?.user?.id;
      const token =
        !sessionError && sessionUserId === targetUserId
          ? sessionData?.session?.access_token
          : undefined;
      if (token) {
        const res = await fetch('/api/notifications/feed?limit=20&bust=1', {
          cache: 'no-store',
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!isCurrentLoad()) return;
        if (res.ok) {
          const json = await res.json();
          if (!isCurrentLoad()) return;
          if (json?.success && Array.isArray(json.notifications)) {
            mapped = json.notifications
              .filter(
                (n: any) =>
                  !isChatMessageNotificationType(n?.type) &&
                  !isHistoryOnlyNotificationType(n?.type) &&
                  !isPushOnlyNotificationType(n?.type)
              )
              .map((n: any) => ({
                id: n.id,
                type: n.type,
                title: n.title,
                message: n.message,
                data: n.data,
                operational_resolution:
                  n.operational_resolution ?? n.data?.operational_resolution ?? null,
                isRead: !!(n.read || n.is_read),
                createdAt: n.created_at,
                link: n.link || n.action_url || n.data?.action_url || n.data?.path || null,
              }));
          }
        }
      }
    } catch {
      // Fall through to the direct query below.
    }

    if (!isCurrentLoad()) return;

    // Fallback: the API is unreachable (offline, cold start, auth blip).
    // Show the list rather than an empty dropdown; rows still carry
    // action_url so the common cases stay clickable.
    if (!mapped) {
      const { data, error } = await supabase
        .from('notifications')
        .select('id, type, title, message, data, read, is_read, created_at, action_url, link')
        .eq('user_id', targetUserId)
        .or(CHAT_MESSAGE_TYPE_EXCLUSION_OR)
        .or(TURNED_OFF_EXCLUSION_OR)
        .order('created_at', { ascending: false })
        .limit(20);

      if (!isCurrentLoad()) return;

      if (!error && data) {
        mapped = data
          .filter(
            (n: any) =>
              !isHistoryOnlyNotificationType(n?.type) && !isPushOnlyNotificationType(n?.type)
          )
          .map((n: any) => ({
            id: n.id,
            type: n.type,
            title: n.title,
            message: n.message,
            data: n.data,
            operational_resolution:
              n.operational_resolution ?? n.data?.operational_resolution ?? null,
            isRead: !!(n.read || n.is_read),
            createdAt: n.created_at,
            link: n.link || n.action_url || null,
          }));
      }
    }

    if (!isCurrentLoad()) return;

    if (mapped) {
      lastCompletedFetchAtRef.current = Date.now();
      realtimeInvalidatedRef.current = false;
      visibilityRefresh?.markFresh?.();
      notificationsRef.current = mapped;
      setNotifications(mapped);
      clearStaggerTimers();
      if (silent) {
        setVisibleItems(new Set(mapped.map((_, idx) => idx)));
      } else {
        setVisibleItems(new Set());
        staggerTimersRef.current = mapped.map((_, i) =>
          setTimeout(() => {
            if (!isCurrentLoad()) return;
            setVisibleItems((prev) => new Set(prev).add(i));
          }, i * 60)
        );
      }
    }
    setLoading(false);
  };

  // Real-time subscription for new and updated notifications (INSERT + UPDATE)
  useMasterBusChannel({
    channelName: user?.id ? `notifications:${user.id}` : null,
    table: 'notifications',
    filter: user?.id ? `user_id=eq.${user.id}` : null,
    event: '*',
    onPayload: (payload) => {
      const rawEvent = String(
        payload?.eventType ??
          payload?.type ??
          (payload?.old && Object.keys(payload.old).length > 0 ? 'UPDATE' : 'INSERT')
      ).toUpperCase();
      if (rawEvent === 'DELETE') {
        const oldRow = payload?.old as any;
        if (!oldRow?.id) return;
        realtimeInvalidatedRef.current = true;
        const filtered = notificationsRef.current.filter((item) => item.id !== oldRow.id);
        if (filtered.length !== notificationsRef.current.length) {
          notificationsRef.current = filtered;
          setNotifications(filtered);
        }
        return;
      }
      const n = payload?.new as any;
      if (!n?.id) return;
      if (rawEvent === 'UPDATE') {
        realtimeInvalidatedRef.current = true;
        const idx = notificationsRef.current.findIndex((existing) => existing.id === n.id);
        const existingRow = idx >= 0 ? notificationsRef.current[idx] : undefined;
        const shouldHideOnUpdate =
          n?.data?.turned_off === true ||
          isChatMessageNotificationType(n?.type) ||
          isHistoryOnlyNotificationType(n?.type) ||
          isPushOnlyNotificationType(n?.type);
        if (idx >= 0) {
          const next = shouldHideOnUpdate
            ? notificationsRef.current.filter((item) => item.id !== n.id)
            : notificationsRef.current.map((item, i) =>
                i !== idx
                  ? item
                  : {
                      ...item,
                      type: n.type ?? item.type,
                      title: n.title ?? item.title,
                      message: n.message ?? item.message,
                      data: n.data !== undefined ? n.data : item.data,
                      operational_resolution:
                        n.operational_resolution ??
                        n.data?.operational_resolution ??
                        item.operational_resolution ??
                        null,
                      isRead: !!(n.read || n.is_read),
                      link:
                        n.link ||
                        n.action_url ||
                        n.data?.action_url ||
                        n.data?.path ||
                        item.link ||
                        null,
                    }
              );
          notificationsRef.current = next;
          setNotifications(next);
        }
        if (
          isOperationalTelemetryNotification(
            n.type ?? existingRow?.type,
            n.data ?? existingRow?.data
          )
        ) {
          scheduleCoalescedOperationalRefresh();
        }
        return;
      }
      // Chat rows, history-only Transfer Recorded receipts, push-only rows, and rows written
      // already read never enter the bell or its unread count.
      if (isKeptOutOfTheBell(n)) return;
      realtimeInvalidatedRef.current = true;
      if (notificationsRef.current.some((existing) => existing.id === n.id)) return;
      const next = [
        {
          id: n.id,
          type: n.type,
          title: n.title,
          message: n.message,
          data: n.data,
          operational_resolution:
            n.operational_resolution ?? n.data?.operational_resolution ?? null,
          isRead: !!(n.read || n.is_read),
          createdAt: n.created_at,
          link: n.link || n.action_url || n.data?.action_url || n.data?.path || null,
        },
        ...notificationsRef.current,
      ].slice(0, 20);
      notificationsRef.current = next;
      setNotifications(next);
      setVisibleItems((prev) => {
        const updated = new Set(prev);
        for (let idx = 0; idx < next.length; idx += 1) updated.add(idx);
        return updated;
      });
      if (isOperationalTelemetryNotification(n.type, n.data)) {
        scheduleCoalescedOperationalRefresh();
      }
    },
    enabled: !!user?.id,
  });

  /* ── Why this bell needs the bus, not only the socket ──────────────────
   * The subscription above is INSERT-only, and the list is fetched once per
   * user id — opening the dropdown does not refetch. A notification dismissed
   * or read on /notifications therefore stayed in this bell for the rest of
   * the session, in the SAME tab, and clicking it navigated to a row that no
   * longer existed.
   *
   * The obvious repair — subscribe to DELETE — cannot work. `notifications`
   * carries RESTRICTIVE SELECT policies calling
   * fn_messenger_notification_visible_to(id, ...) and
   * fn_notification_has_personal_destination(id, user_id); both do EXISTS over
   * the row. Once the row is deleted the policies deny, and Realtime drops the
   * DELETE for every subscriber. No client-side change to the subscription can
   * recover an event the server never sends.
   *
   * The dismissing surface knows the id at the moment it acts, so it says so
   * on the bus. MasterBus mirrors every emit onto its BroadcastChannel, which
   * covers this tab and every other tab of this browser. */
  useMasterBusSubscription('NOTIFICATION_DISMISSED', (payload) => {
    const id = payload?.notificationId;
    if (!id) return;
    if (payload?.userId && activeUserIdRef.current && payload.userId !== activeUserIdRef.current) {
      return;
    }
    const next = notificationsRef.current.filter((n) => n.id !== id);
    if (next.length === notificationsRef.current.length) return;
    notificationsRef.current = next;
    setNotifications(next);
    // Recount rather than decrement: dismissing an ALREADY-read row must not
    // move the badge, and the filtered list is the only honest source.
  });

  /* Read state has the same split brain: /notifications and this bell each
   * mark rows read, and only an UPDATE echo would tell the other. That echo
   * does arrive — the row still exists — but this component subscribes to
   * INSERT alone and ignores it. NOTIFICATION_READ is already emitted by both
   * surfaces, so honour it here and the bell agrees with the page it was
   * opened from. */
  useMasterBusSubscription('NOTIFICATION_READ', (payload) => {
    if (payload?.userId && activeUserIdRef.current && payload.userId !== activeUserIdRef.current) {
      return;
    }
    const current = notificationsRef.current;
    const next = payload?.allRead
      ? current.map((n) => (n.isRead ? n : { ...n, isRead: true }))
      : current.map((n) => (n.id === payload?.notifId && !n.isRead ? { ...n, isRead: true } : n));
    if (next.every((n, i) => n === current[i])) return;
    notificationsRef.current = next;
    setNotifications(next);
  });

  const markAsRead = async (id: string) => {
    const targetUserId = activeUserIdRef.current;
    if (!targetUserId) return;
    const existing = notificationsRef.current.find((n) => n.id === id);
    if (!existing || existing.isRead) return;
    if (markingReadIdsRef.current.has(id)) return;
    markingReadIdsRef.current.add(id);

    setMuteError(null);
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) reportError(sessionError, 'NotificationDropdown.mark_read_session');
      const token =
        !sessionError && sessionData?.session?.user?.id === targetUserId
          ? sessionData.session.access_token
          : undefined;
      if (id.startsWith('poker-')) {
        if (!token) {
          if (isMounted.current) setMuteError('Could Not Verify Sign In To Mark Read.');
          return;
        }
        const res = await fetch('/api/poker/notifications', {
          method: 'PUT',
          keepalive: true,
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ notification_id: id.slice('poker-'.length) }),
        });
        const receipt = (await res.json().catch(() => null)) as { success?: boolean } | null;
        if (!res.ok || receipt?.success !== true) {
          if (isMounted.current)
            setMuteError('Could Not Mark Notification Read. Please Try Again.');
          return;
        }
      } else if (token) {
        const res = await fetch('/api/notifications/mark-read', {
          method: 'POST',
          keepalive: true,
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ notificationId: id }),
        });
        const receipt = (await res.json().catch(() => null)) as { success?: boolean } | null;
        if (!res.ok || receipt?.success !== true) {
          if (isMounted.current)
            setMuteError('Could Not Mark Notification Read. Please Try Again.');
          return;
        }
      } else {
        const { error } = await supabase
          .from('notifications')
          .update({ read: true, is_read: true })
          .eq('id', id)
          .eq('user_id', targetUserId);
        if (error) {
          if (isMounted.current)
            setMuteError('Could Not Mark Notification Read. Please Try Again.');
          return;
        }
      }
      if (activeUserIdRef.current !== targetUserId) return;
      const postLocal = readLocalSession({ allowExpired: true });
      if (postLocal && postLocal.userId !== targetUserId) return;
      if (!isMounted.current && !postLocal) {
        const { data: postSessionData } = await supabase.auth.getSession().catch(() => ({
          data: { session: null },
        }));
        if (postSessionData?.session?.user?.id !== targetUserId) return;
      }

      // Always emit NOTIFICATION_READ after persistence even if navigation unmounted the dropdown.
      masterBus.emit('NOTIFICATION_READ', {
        notifId: id,
        allRead: false,
        userId: targetUserId,
        ...(id.startsWith('poker-') ? { source: 'poker' as const } : {}),
      });
      if (!isMounted.current) return;

      const next = notificationsRef.current.map((n) => (n.id === id ? { ...n, isRead: true } : n));
      notificationsRef.current = next;
      setNotifications(next);
    } catch (err) {
      reportError(err, 'NotificationDropdown.markAsRead');
      if (isMounted.current) setMuteError('Could Not Mark Notification Read. Please Try Again.');
    } finally {
      markingReadIdsRef.current.delete(id);
    }
  };

  const markAllAsRead = async () => {
    const targetUserId = activeUserIdRef.current;
    if (!targetUserId || markingAllReadRef.current) return;
    markingAllReadRef.current = true;
    setMuteError(null);

    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) reportError(sessionError, 'NotificationDropdown.mark_all_session');
      const token =
        !sessionError && sessionData?.session?.user?.id === targetUserId
          ? sessionData.session.access_token
          : undefined;

      if (token) {
        const [socialSettled, pokerSettled] = await Promise.allSettled([
          fetch('/api/notifications/mark-read', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({}),
          }).then(async (res) => ({
            ok: res.ok,
            receipt: (await res.json().catch(() => null)) as { success?: boolean } | null,
          })),
          fetch('/api/poker/notifications', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ mark_all: true }),
          }).then(async (res) => ({
            ok: res.ok,
            receipt: (await res.json().catch(() => null)) as { success?: boolean } | null,
          })),
        ]);
        const socialReceipt =
          socialSettled.status === 'fulfilled' ? socialSettled.value.receipt : null;
        const pokerReceipt =
          pokerSettled.status === 'fulfilled' ? pokerSettled.value.receipt : null;
        const socialOk =
          socialSettled.status === 'fulfilled' &&
          socialSettled.value.ok &&
          socialReceipt?.success === true;
        const pokerOk =
          pokerSettled.status === 'fulfilled' &&
          pokerSettled.value.ok &&
          pokerReceipt?.success === true;
        if (
          !socialOk ||
          socialReceipt?.success !== true ||
          !pokerOk ||
          pokerReceipt?.success !== true
        ) {
          if (isMounted.current)
            setMuteError('Read Status Could Not Be Confirmed. Please Try Again.');
          return;
        }
      } else {
        const { error } = await supabase
          .from('notifications')
          .update({ read: true, is_read: true })
          .eq('user_id', targetUserId)
          .or('read.eq.false,read.is.null,is_read.eq.false,is_read.is.null');
        if (error) {
          if (isMounted.current)
            setMuteError('Read Status Could Not Be Confirmed. Please Try Again.');
          return;
        }
      }
      if (!isMounted.current || activeUserIdRef.current !== targetUserId) return;

      const next = notificationsRef.current.map((n) => (n.isRead ? n : { ...n, isRead: true }));
      notificationsRef.current = next;
      setNotifications(next);
      // BUG-07 FIX: Emit NOTIFICATION_READ so header badge zeros instantly
      masterBus.emit('NOTIFICATION_READ', { notifId: null, allRead: true, userId: targetUserId });
    } catch (err) {
      reportError(err, 'NotificationDropdown.markAllAsRead');
      if (isMounted.current) setMuteError('Read Status Could Not Be Confirmed. Please Try Again.');
    } finally {
      markingAllReadRef.current = false;
    }
  };

  const handleNotificationClick = (notification: Notification) => {
    if (!notification.isRead) {
      const idsToRead =
        notification.groupedIds && notification.groupedIds.length > 0
          ? notification.groupedIds
          : [notification.id];
      for (const id of idsToRead) {
        void markAsRead(id);
      }
    }

    // `link` was resolved server-side by the one canonical resolver. This
    // component deliberately holds no routing rules of its own — that
    // duplication is exactly what made notification taps silently fail.
    let url = notification.link || notification.data?.action_url || notification.data?.path || null;

    if (!url && notification.type === 'table_invite' && notification.data) {
      const resolved = buildTableInviteDeepLink(notification.data);
      if (resolved !== '/') url = resolved;
    }

    if (url) {
      let path = String(url).trim();
      if (path.startsWith('http://') || path.startsWith('https://')) {
        try {
          const parsed = new URL(path);
          if (isSameSmarterPokerHost(parsed.hostname)) {
            path = parsed.pathname + parsed.search + parsed.hash;
          } else {
            openInBrowser(path);
            setIsOpen(false);
            return;
          }
        } catch {
          setIsOpen(false);
          return;
        }
      }
      if (!path.startsWith('/') || path.startsWith('//')) {
        setIsOpen(false);
        return;
      }
      // Club Arena paths route in-SPA; anything else is a real navigation
      // out of the SPA and onNavigate (react-router) cannot serve it.
      const strippedArenaPath = stripClubArenaBasePrefix(path);
      if (strippedArenaPath !== null) {
        if (onNavigate) onNavigate(strippedArenaPath);
        else leaveForHub(path);
      } else if (isInAppClubArenaRoute(path)) {
        if (onNavigate) onNavigate(path);
        else leaveForHub(`${CLUB_ARENA_BASE_PATH}${path}`);
      } else {
        leaveForHub(path);
      }
    }
    setIsOpen(false);
  };

  const getIcon = (type: string, message?: string, data?: Record<string, unknown> | null): string =>
    categoriseNotification(type, message, data).dropdownIcon;

  // A type the player turned off is never shown: the database stops
  // delivering it (20261218015640), and a row that arrived before the switch
  // is left out here rather than labelled.
  const deliveredNotifications = notifications.filter(
    (n) => !isNotificationTypeTurnedOff(n, mutedTypeKeys)
  );
  const groupedDeliveredNotifications = groupConsecutivePromoNotifications(deliveredNotifications);
  const shownUnreadCount = deliveredNotifications.filter((n) => !n.isRead).length;

  return (
    <div className={styles.container} ref={dropdownRef}>
      <button
        type="button"
        className={styles.trigger}
        aria-label={
          shownUnreadCount > 0 ? `Notifications (${shownUnreadCount} Unread)` : 'Notifications'
        }
        aria-expanded={isOpen}
        aria-haspopup="true"
        onClick={() => setIsOpen(!isOpen)}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
        {shownUnreadCount > 0 && <span className={styles.badge}>{shownUnreadCount}</span>}
      </button>

      {isOpen && (
        <div className={styles.dropdown}>
          <div className={styles.header}>
            <h4>Notifications</h4>
            <div className={styles.headerActions}>
              {(() => {
                const mutedCount = listMutedNotificationTargets(mutedTypeKeys).length;
                if (mutedCount === 0) return null;
                return (
                  <button
                    type="button"
                    className={styles.mutedTriggerBtn}
                    data-testid="ca-dropdown-muted-manager-trigger"
                    onClick={() => setShowMutedPanel((prev) => !prev)}
                  >
                    {`Turned Off (${mutedCount})`}
                  </button>
                );
              })()}
              {shownUnreadCount > 0 && (
                <button type="button" onClick={markAllAsRead}>
                  Mark All Read
                </button>
              )}
            </div>
          </div>

          {showMutedPanel &&
            (() => {
              const mutedTargets = listMutedNotificationTargets(mutedTypeKeys);
              if (mutedTargets.length === 0) return null;
              return (
                <div className={styles.mutedPanel} data-testid="ca-dropdown-muted-manager-panel">
                  <div className={styles.mutedPanelTitle}>Turned Off Notifications</div>
                  {mutedTargets.map((target) => (
                    <div key={target.key} className={styles.mutedPanelRow}>
                      <span>{target.label}</span>
                      <button
                        type="button"
                        className={styles.mutedTurnOnBtn}
                        disabled={mutingTypeKey === target.key}
                        onClick={() => void handleToggleTypeMute(target, true)}
                      >
                        Turn On
                      </button>
                    </div>
                  ))}
                </div>
              );
            })()}

          {muteError && (
            <div className={styles.errorBar} role="alert" data-testid="ca-dropdown-mute-error">
              <span>{muteError}</span>
              <button
                type="button"
                className={styles.muteCancelBtn}
                onClick={() => setMuteError(null)}
              >
                Close
              </button>
            </div>
          )}

          {undoMute && (
            <div className={styles.undoBar} role="status" data-testid="ca-dropdown-mute-undo-bar">
              <span>{`Turned Off ${undoMute.label} Notifications`}</span>
              <button
                type="button"
                className={styles.undoBtn}
                disabled={mutingTypeKey === undoMute.key}
                onClick={() => void handleToggleTypeMute(undoMute, true)}
              >
                Undo
              </button>
            </div>
          )}

          <div className={styles.list}>
            {loading ? (
              <div className={styles.loading}>Loading...</div>
            ) : groupedDeliveredNotifications.length === 0 ? (
              <div className={styles.empty}>No Notifications</div>
            ) : (
              groupedDeliveredNotifications.map((n, i) => {
                const muteTarget = resolveNotificationMuteTarget(n);
                const isMuted = muteTarget ? mutedTypeKeys.has(muteTarget.key) : false;
                const menuOpen = menuNotifId === n.id;
                const resolutionStatus = resolveOperationalResolutionStatus(n);
                return (
                  <div
                    key={n.id}
                    className={styles.itemWrap}
                    onContextMenu={(e) => {
                      if (!muteTarget) return;
                      e.preventDefault();
                      void openItemMenu(n.id);
                    }}
                    onTouchStart={(e) => {
                      if (!muteTarget) return;
                      clearLongPress();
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
                        suppressNextClickRef.current = { id: n.id, until: Date.now() + 800 };
                        void openItemMenu(n.id);
                      }, LONG_PRESS_MS);
                    }}
                    onTouchMove={(e) => {
                      if (!longPressTimerRef.current) return;
                      if (e.touches.length !== 1) {
                        clearLongPress();
                        return;
                      }
                      const touch = e.touches[0];
                      if (!touch) return;
                      if (
                        Math.abs(touch.clientX - touchOriginRef.current.x) > LONG_PRESS_MOVE_PX ||
                        Math.abs(touch.clientY - touchOriginRef.current.y) > LONG_PRESS_MOVE_PX
                      ) {
                        clearLongPress();
                      }
                    }}
                    onTouchEnd={clearLongPress}
                    onTouchCancel={clearLongPress}
                  >
                    <div
                      className={`${styles.item} ${!n.isRead ? styles.unread : ''}`}
                      role="button"
                      tabIndex={0}
                      onClick={() => {
                        const sup = suppressNextClickRef.current;
                        if (sup) {
                          suppressNextClickRef.current = null;
                          if (sup.id === n.id && Date.now() <= sup.until) return;
                        }
                        handleNotificationClick(n);
                      }}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleNotificationClick(n);
                        }
                      }}
                      style={{
                        opacity: visibleItems.has(i) ? 1 : 0,
                        transform: visibleItems.has(i) ? 'translateY(0)' : 'translateY(8px)',
                        transition: 'all 0.35s cubic-bezier(0.175, 0.885, 0.32, 1.275)',
                      }}
                    >
                      <span className={styles.icon} aria-hidden="true">
                        {getIcon(n.type, n.message, n.data)}
                      </span>
                      <div className={styles.content}>
                        <span className={styles.title}>
                          {resolveNotificationDisplayTitle(
                            n.title,
                            n.type,
                            n.data,
                            n.operational_resolution
                          )}
                        </span>
                        <span className={styles.message}>
                          {formatNotificationDisplayText(
                            n.message,
                            n.type,
                            n.data,
                            n.operational_resolution
                          )}
                        </span>
                      </div>
                      <div className={styles.meta}>
                        <span className={styles.time}>{formatTime(n.createdAt)}</span>
                        {resolutionStatus && (
                          <span
                            className={`${styles.statusPill} ${
                              resolutionStatus === 'resolved'
                                ? styles.statusPillResolved
                                : styles.statusPillOpen
                            }`}
                            data-testid={`ca-dropdown-resolution-${resolutionStatus}`}
                          >
                            {resolutionStatus === 'resolved' ? 'Resolved' : 'Active'}
                          </span>
                        )}
                        <div className={styles.metaActions}>
                          {muteTarget && (
                            <button
                              type="button"
                              className={styles.optionsBtn}
                              aria-label="Notification Options"
                              title="Notification Options"
                              onClick={(e) => {
                                e.stopPropagation();
                                void openItemMenu(n.id);
                              }}
                            >
                              ⋯
                            </button>
                          )}
                          {!n.isRead && (
                            <button
                              type="button"
                              className={styles.markReadBtn}
                              aria-label="Mark As Read"
                              onClick={(e) => {
                                e.stopPropagation();
                                const idsToRead =
                                  n.groupedIds && n.groupedIds.length > 0 ? n.groupedIds : [n.id];
                                for (const id of idsToRead) {
                                  void markAsRead(id);
                                }
                              }}
                              title="Mark As Read"
                            >
                              ●
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                    {menuOpen && muteTarget && (
                      <div className={styles.muteBar}>
                        <button
                          type="button"
                          className={styles.muteActionBtn}
                          disabled={mutingTypeKey === muteTarget.key}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleToggleTypeMute(muteTarget, isMuted);
                          }}
                        >
                          {isMuted
                            ? `Turn On ${muteTarget.label} Notifications`
                            : `Don't Receive ${muteTarget.label} Notifications`}
                        </button>
                        <button
                          type="button"
                          className={styles.muteCancelBtn}
                          onClick={(e) => {
                            e.stopPropagation();
                            setMenuNotifId(null);
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
