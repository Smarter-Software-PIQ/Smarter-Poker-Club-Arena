/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  useHeaderDataStore — Persistent Header Data (Zustand)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * This store owns ALL data displayed in the GlobalHeader:
 *   - Avatar URL
 *   - Notification count (unread)
 *   - Unread message count
 *
 * WHY THIS EXISTS:
 * Previously, GlobalHeader fetched this data from Supabase in a useEffect
 * that re-ran on every route change (because authUser?.id toggled). This
 * caused 3 Supabase queries + realtime channel reconnect on EVERY page
 * navigation — a massive performance drain.
 *
 * NOW:
 * - Data is loaded ONCE on first auth, cached in this store
 * - Updates use source events and visibility/rejoin reads (no periodic polling)
 * - Badge channels belong to the store; one app-level owner receives appearance signals
 * - Badge counts are hydrated from localStorage for instant re-entry
 *
 * GlobalHeader renders this store; HeaderAppearanceSync requests authoritative refreshes.
 */

import { create } from 'zustand';
import { supabase } from '../lib/supabase';
import { ownProfile } from '../lib/ownProfile';
import { subscribeRealtime } from '../lib/subscribeRealtime';
import { masterBus } from '../core/MasterBus';
import { reportError } from '../utils/errorReporter';
import { resolveCosmetic } from '../cosmetics/avatarCosmetics';
import { resolveActiveVip } from '../utils/vipStatus';
export { resolveActiveVip };

// Keep inlined here so the entry chunk does not pull in an extra module before first paint.
const CHAT_MESSAGE_TYPE_EXCLUSION_OR =
  'type.is.null,type.not.in.(new_message,message,messenger_message,direct_message)';
const BELL_NON_ALERT_TYPE_EXCLUSION_OR =
  'type.is.null,type.not.in.(accounting_invoice_detail,tournament_blinding_off)';

let notifMutationRevision = 0;

function clearLocalNotificationCache(userId: string): void {
  try {
    localStorage.removeItem(`ca-notif-cache:v2:${userId}`);
  } catch {
    /* private mode */
  }
}

/**
 * A header read that never reached the server: the phone dropped its radio, the
 * tab was frozen in the background, or the read was aborted on navigation.
 * supabase-js and fetch surface these as "TypeError: Failed to fetch" (Chrome),
 * "Load failed" (Safari), "NetworkError when attempting to fetch resource"
 * (Firefox) or an AbortError, with no PostgREST code. Nothing is wrong with the
 * header: the cached badge stays on screen and the next visibility/online read
 * refreshes it. On 2026-10-21 three Android players on flaky networks filed
 * ~1,100 of these (avatar, notification and message reads together), a third of
 * the day's client errors. Real refusals (a 42501, a missing grant) still carry
 * a code and are still reported.
 */
export function isHeaderTransportFailure(error: unknown): boolean {
  try {
    if (!error || typeof error !== 'object') return false;
    const e = error as { code?: unknown; name?: unknown; message?: unknown };
    if (typeof e.code === 'string' && e.code !== '' && e.code !== '20') return false;
    if (e.name === 'AbortError') return true;
    const message = typeof e.message === 'string' ? e.message : '';
    return /failed to fetch|load failed|networkerror when attempting|network connection was lost|fetch is aborted|signal is aborted/i.test(
      message
    );
  } catch {
    return false;
  }
}

function reportHeaderError(error: unknown, context: string): void {
  if (isHeaderTransportFailure(error)) return;
  reportError(error, context);
}

interface HeaderDataState {
  // Data
  /** Resolved portrait shown by the global header. */
  avatarUrl: string | null;
  profilePhotoUrl: string | null;
  arenaAvatarUrl: string | null;
  useAvatarAsProfilePic: boolean;
  isVipActive: boolean;
  _vipFlag: boolean;
  _vipExpiresAt: string | null;
  /** A profile read has answered for this account. Until then `_vipFlag` is a default, not a no. */
  _vipKnown: boolean;
  /**
   * The player's own equipped cosmetics, for the header orb and the hamburger.
   *
   * They live beside `avatarUrl` rather than in a store of their own because
   * they are drawn ON the avatar: a surface that has one and not the other
   * paints a gold ring around a stale face. Same fetch, same cache, same
   * realtime channel, same invalidation.
   */
  equippedFrame: string | null;
  equippedAura: string | null;
  notificationCount: number;
  unreadMessages: number;

  // Loading guards
  _loaded: boolean;
  _userId: string | null;
  _channelKey: string | null;
  _channel: ReturnType<typeof masterBus.getOrCreateChannel> | null;
  _busUnsubscribers: Array<() => void>;

  // Actions
  loadOnce: (userId: string) => void;
  refreshAppearance: () => Promise<void>;
  setProfileHeaderData: (row: Record<string, unknown>) => void;
  setAvatarUrl: (url: string | null) => void;
  setCosmetics: (frame: string | null, aura: string | null) => void;
  setNotificationCount: (count: number) => void;
  setUnreadMessages: (count: number) => void;
  clearUnreadNotifications: (userId: string) => Promise<boolean>;
  clearUnreadMessages: (userId: string) => Promise<boolean>;
  teardown: () => void;
}

function notifCountKey(userId: string | null): string | null {
  return userId ? `ca-notif-count:${userId}` : null;
}

function msgCountKey(userId: string | null): string | null {
  return userId ? `ca-msg-count:${userId}` : null;
}

// Hydrate from localStorage for instant badge display on SPA re-entry
function hydrateCount(key: string | null): number {
  if (!key) return 0;
  try {
    return parseInt(localStorage.getItem(key) || '0', 10) || 0;
  } catch {
    return 0;
  }
}

function persistCount(key: string | null, value: number): void {
  if (!key) return;
  try {
    localStorage.setItem(key, String(value));
  } catch {
    /* quota */
  }
}

function syncAppBadge(total: number): void {
  if (typeof navigator === 'undefined') return;
  try {
    const nav = navigator as Navigator & {
      setAppBadge?: (count?: number) => Promise<void>;
      clearAppBadge?: () => Promise<void>;
    };
    if (total > 0 && typeof nav.setAppBadge === 'function') {
      void nav.setAppBadge(total).catch(() => {});
    } else if (typeof nav.clearAppBadge === 'function') {
      void nav.clearAppBadge().catch(() => {});
    }
  } catch {
    /* Badging API unsupported */
  }
}

/**
 * ── AVATAR CACHE ─────────────────────────────────────────────────────────────
 *
 * The badge counts have been hydrated from localStorage since this store was
 * written, and the avatar never was. So every cold entry into Club Arena
 * painted the empty orb first and popped the picture in once a round trip to
 * Supabase came back — the World Hub's UniversalHeader carries a long comment
 * about never showing "the un-hydrated (avatar-less) frame" and solved exactly
 * this; Club Arena had not.
 *
 * Cached WITH the user id it belongs to, and only read back for that same id.
 * A bare url under a shared key would flash the previous account's face at
 * whoever logs in next on a shared device, which is worse than the flash it
 * removes.
 */
const AVATAR_KEY = 'ca-header-portrait-cache-v2';
const LEGACY_AVATAR_KEY = 'ca-avatar-cache';

function cleanUrl(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

/**
 * Match the World Hub's existing profile-picture toggle exactly.
 *
 * The social photo is the global default. The Arena avatar is allowed onto a
 * global surface only after the user explicitly enables "Use Avatar". When an
 * opted-in avatar is later removed, fall back to the real photo rather than a
 * placeholder.
 */
export function resolveHeaderPortrait(
  profilePhotoUrl: string | null,
  arenaAvatarUrl: string | null,
  useAvatarAsProfilePic: boolean
): string | null {
  if (useAvatarAsProfilePic) return arenaAvatarUrl || profilePhotoUrl;
  return profilePhotoUrl;
}

function hydrateAvatar(userId: string): string | null {
  try {
    const raw = localStorage.getItem(AVATAR_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { u?: string; a?: string };
    return parsed?.u === userId && typeof parsed.a === 'string' ? parsed.a : null;
  } catch {
    return null;
  }
}

function persistAvatar(userId: string | null, url: string | null): void {
  try {
    // Never hydrate the old Arena-only value again. It is exactly the stale
    // KingFish flash this versioned cache is intended to eliminate.
    localStorage.removeItem(LEGACY_AVATAR_KEY);
    if (!userId || !url) {
      localStorage.removeItem(AVATAR_KEY);
      return;
    }
    localStorage.setItem(AVATAR_KEY, JSON.stringify({ u: userId, a: url }));
  } catch {
    /* quota */
  }
}

// PERF 2026-08-24: coalesce badge count refetches.
// The realtime handlers below each ran an exact COUNT per delivered row. This
// collapses a burst into a single trailing query per kind.
const COUNT_DEBOUNCE_MS = 1200;
const countTimers: Record<string, ReturnType<typeof setTimeout> | undefined> = {};
function scheduleCount(kind: string, run: () => void | Promise<void>): void {
  const existing = countTimers[kind];
  if (existing) clearTimeout(existing);
  countTimers[kind] = setTimeout(() => {
    countTimers[kind] = undefined;
    void run();
  }, COUNT_DEBOUNCE_MS);
}

function clearCountTimers(): void {
  for (const kind of Object.keys(countTimers)) {
    const existing = countTimers[kind];
    if (existing) clearTimeout(existing);
    delete countTimers[kind];
  }
}

/*
 * UNREAD MESSAGES (fixed 2026-10-21). The badge used to count unread rows in
 * the legacy `messages` table. Nothing has written that table since the
 * messenger moved to `social_messages`, so the count was always 0 and the
 * Messages icon never lit. The Hub's /api/user/get-header-stats returns the
 * messenger's own unread summary (the same number the Hub badge shows, with
 * the same visibility rules), so Club Arena reads that instead.
 * Resolves to null when the count could not be read, so a failed read never
 * clears a badge that is showing real unread messages.
 */
export async function fetchMessengerUnreadCount(): Promise<number | null> {
  if (typeof fetch !== 'function' || !supabase.auth?.getSession) return null;
  try {
    const { data, error } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    if (error || !token) return null;
    const res = await fetch('/api/user/get-header-stats', {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const json = await res.json();
    return json?.success && typeof json.unreadMessages === 'number' ? json.unreadMessages : null;
  } catch (error) {
    reportHeaderError(error, 'useHeaderDataStore.messenger_unread_fetch');
    return null;
  }
}

/** Event fired on window for every new direct message notification. */
export const NEW_MESSAGE_EVENT = 'ca:new-message';
/** A ringing call (an `incoming_call` notification row) and its removal once
 *  the call is answered, declined or over. IncomingCallAlertHost listens. */
export const INCOMING_CALL_EVENT = 'ca:incoming-call';
export const CALL_ALERT_CLEARED_EVENT = 'ca:call-alert-cleared';
/** A player invited this one to a game (a `table_invite` row). GameInviteAlertHost listens. */
export const GAME_INVITE_EVENT = 'ca:game-invite';

export const useHeaderDataStore = create<HeaderDataState>()((set, get) => ({
  avatarUrl: null,
  profilePhotoUrl: null,
  arenaAvatarUrl: null,
  useAvatarAsProfilePic: false,
  isVipActive: false,
  _vipFlag: false,
  _vipExpiresAt: null,
  _vipKnown: false,
  /* Not hydrated from localStorage the way the avatar is, deliberately. The
     avatar cache exists to kill a visible pop-in of the player's own face; a
     frame that appears a beat later is not that, and caching an entitlement
     locally means a lapsed VIP keeps seeing their frame until the cache is
     cleared. Cosmetics come from the database or they do not appear. */
  equippedFrame: null,
  equippedAura: null,
  notificationCount: 0,
  unreadMessages: 0,

  _loaded: false,
  _userId: null,
  _channelKey: null,
  _channel: null,
  _busUnsubscribers: [],

  refreshAppearance: async () => undefined,

  setProfileHeaderData: (row) => {
    const state = get();
    const has = (column: string) => Object.prototype.hasOwnProperty.call(row, column);
    const profilePhotoUrl = has('avatar_url') ? cleanUrl(row.avatar_url) : state.profilePhotoUrl;
    const arenaAvatarUrl = has('arena_avatar_url')
      ? cleanUrl(row.arena_avatar_url)
      : state.arenaAvatarUrl;
    const useAvatarAsProfilePic = has('use_avatar_as_profile_pic')
      ? row.use_avatar_as_profile_pic === true
      : state.useAvatarAsProfilePic;
    const vipFlag = has('is_vip') ? row.is_vip === true : state._vipFlag;
    const vipExpiresAt = has('vip_expires_at') ? cleanUrl(row.vip_expires_at) : state._vipExpiresAt;
    const avatarUrl = resolveHeaderPortrait(profilePhotoUrl, arenaAvatarUrl, useAvatarAsProfilePic);

    set({
      avatarUrl,
      profilePhotoUrl,
      arenaAvatarUrl,
      useAvatarAsProfilePic,
      isVipActive: resolveActiveVip(vipFlag, vipExpiresAt),
      _vipFlag: vipFlag,
      _vipExpiresAt: vipExpiresAt,
      _vipKnown: state._vipKnown || has('is_vip'),
    });
    persistAvatar(state._userId, avatarUrl);
  },

  // Backward-compatible action for the Arena's avatar picker events. It
  // updates the Arena source but cannot replace the global photo unless the
  // user's World Hub preference explicitly opted into that behaviour.
  setAvatarUrl: (url) => {
    get().setProfileHeaderData({ arena_avatar_url: url });
  },

  /**
   * Resolved on the way in, never stored raw.
   *
   * A row can hold a token from a build that is not this one — a retired
   * cosmetic, a Hub-only experiment, something typed into the SQL editor.
   * Resolving here means every consumer of this store gets either a token it
   * can render or null, and no surface has to defend itself individually.
   *
   * The self-echo guard is not decoration: this setter is called by the initial
   * fetch, the retry, the realtime handler and the picker, and without it a
   * realtime echo of the player's own write re-renders the whole header.
   */
  setCosmetics: (frame, aura) => {
    const nextFrame = resolveCosmetic(frame, 'frame')?.id ?? null;
    const nextAura = resolveCosmetic(aura, 'aura')?.id ?? null;
    const state = get();
    if (state.equippedFrame === nextFrame && state.equippedAura === nextAura) return;
    set({ equippedFrame: nextFrame, equippedAura: nextAura });
  },

  setNotificationCount: (count) => {
    set({ notificationCount: count });
    persistCount(notifCountKey(get()._userId), count);
    syncAppBadge(count + get().unreadMessages);
    masterBus.emit('NOTIFICATION_COUNT_CHANGED', { count });
  },

  setUnreadMessages: (count) => {
    set({ unreadMessages: count });
    persistCount(msgCountKey(get()._userId), count);
    syncAppBadge(get().notificationCount + count);
    masterBus.emit('UNREAD_DM_COUNT_CHANGED', { userId: get()._userId || '', count });
  },

  /* Opening either destination acknowledges the count the player just acted
     on. Zero it synchronously so the badge disappears on the click, then make
     the database authoritative before Messenger performs its full-page
     redirect. A failed write restores the previous count instead of lying. */
  clearUnreadNotifications: async (userId) => {
    const previous = get().notificationCount;
    notifMutationRevision += 1;
    get().setNotificationCount(0);
    clearLocalNotificationCache(userId);
    try {
      const { error } = await supabase
        .from('notifications')
        .update({ read: true, is_read: true })
        .eq('user_id', userId)
        .or('read.eq.false,read.is.null,is_read.eq.false,is_read.is.null');
      if (error) throw error;
      masterBus.emit('NOTIFICATION_READ', { notifId: null, allRead: true, userId });
      return true;
    } catch (error) {
      reportError(error, 'useHeaderDataStore.clear_unread_notifications');
      if (get().notificationCount === 0 && (!get()._userId || get()._userId === userId)) {
        get().setNotificationCount(previous);
      }
      return false;
    }
  },

  clearUnreadMessages: async (_userId) => {
    // Opening Messages hides the badge right away. The messenger marks each
    // conversation read as it is opened, and the next refresh (new message,
    // tab focus or the minute poll) restores the badge for anything left
    // unread. There is no Club Arena side table to write.
    get().setUnreadMessages(0);
    return true;
  },

  /**
   * Load header data ONCE for a given userId.
   * Subsequent calls with the same userId are no-ops.
   * If userId changes (different user login), reloads.
   */
  loadOnce: (userId: string) => {
    const state = get();
    const pendingPlayerAppearance = new Set<string>();

    // Already loaded for this user — skip
    if (state._loaded && state._userId === userId) return;

    // If switching users, stop factories/bus listeners FIRST, then teardown old channel
    clearCountTimers();
    if (state._busUnsubscribers.length > 0) {
      state._busUnsubscribers.forEach((unsub) => {
        try {
          unsub();
        } catch (e) {
          reportError(e, 'useHeaderDataStore.forEach');
          /* silent */
        }
      });
    }
    if (state._channelKey && state._channel) {
      masterBus.removeRegisteredChannel(state._channelKey, state._channel);
    }

    // Paint the cached avatar SYNCHRONOUSLY, before the fetch is even issued,
    // so the first frame of the header already has the player's face.
    // When switching accounts (_userId !== userId), reset badge counts to the
    // incoming user's own scoped storage key (0 if none) so account B can never
    // inherit account A's badge if the initial read fails.
    const isUserSwitch = state._userId !== userId;
    const nextNotificationCount = isUserSwitch
      ? hydrateCount(notifCountKey(userId))
      : state.notificationCount;
    const nextUnreadMessages = isUserSwitch
      ? hydrateCount(msgCountKey(userId))
      : state.unreadMessages;
    set({
      _loaded: true,
      _userId: userId,
      avatarUrl: hydrateAvatar(userId),
      profilePhotoUrl: null,
      arenaAvatarUrl: null,
      useAvatarAsProfilePic: false,
      equippedFrame: null,
      equippedAura: null,
      isVipActive: false,
      _vipFlag: false,
      _vipExpiresAt: null,
      _vipKnown: false,
      notificationCount: nextNotificationCount,
      unreadMessages: nextUnreadMessages,
    });
    if (isUserSwitch) {
      syncAppBadge(nextNotificationCount + nextUnreadMessages);
    }

    let appearanceReading = false;
    let appearanceRevision = 0;
    let appearancePendingRead = false;
    let appearanceController: AbortController | undefined;
    const refreshAppearance = async () => {
      if (get().refreshAppearance !== refreshAppearance || pendingPlayerAppearance.size > 0) return;
      if (document.visibilityState === 'hidden') return;
      if (appearanceReading) {
        appearancePendingRead = true;
        return;
      }
      appearanceReading = true;
      appearanceController = new AbortController();
      const request = appearanceController;
      const startedAtRevision = appearanceRevision;
      const deadline = setTimeout(() => request.abort(), 15_000);
      try {
        const { data, error } = await ownProfile(userId, { fresh: true })
          .select(
            'avatar_url, arena_avatar_url, use_avatar_as_profile_pic, is_vip, vip_expires_at, equipped_frame, equipped_aura'
          )
          .abortSignal(request.signal)
          .maybeSingle();
        if (get().refreshAppearance !== refreshAppearance) return;
        if (error) throw error;
        if (request.signal.aborted) throw new Error('The appearance read timed out');
        if (!data) throw new Error('The profile appearance is unavailable');
        if (startedAtRevision !== appearanceRevision) {
          appearancePendingRead = true;
          return;
        }
        if (pendingPlayerAppearance.size > 0) return;
        get().setProfileHeaderData(data as Record<string, unknown>);
        get().setCosmetics(data.equipped_frame ?? null, data.equipped_aura ?? null);
      } catch (error) {
        if (get().refreshAppearance === refreshAppearance)
          reportHeaderError(error, 'useHeaderDataStore.appearance_refresh');
      } finally {
        clearTimeout(deadline);
        appearanceReading = false;
        if (appearancePendingRead && get().refreshAppearance === refreshAppearance) {
          appearancePendingRead = false;
          void refreshAppearance();
        }
      }
    };
    set({ refreshAppearance });
    const onAppearanceVisible = () => {
      if (document.visibilityState !== 'hidden') void refreshAppearance();
    };
    document.addEventListener('visibilitychange', onAppearanceVisible);
    window.addEventListener('online', onAppearanceVisible);
    const stopAppearanceReads = () => {
      appearanceController?.abort();
      document.removeEventListener('visibilitychange', onAppearanceVisible);
      window.removeEventListener('online', onAppearanceVisible);
    };

    // ── Fetch initial data (non-blocking) ──
    const queryUnreadNotifications = () =>
      supabase
        .from('personal_notifications')
        .select('*', { count: 'exact', head: true })
        .eq('user_id', userId)
        .not('read', 'is', true)
        .not('is_read', 'is', true)
        .or(CHAT_MESSAGE_TYPE_EXCLUSION_OR)
        .or(BELL_NON_ALERT_TYPE_EXCLUSION_OR);

    let initialRetryTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleInitialRetry = () => {
      if (initialRetryTimer) return;
      initialRetryTimer = setTimeout(async () => {
        initialRetryTimer = null;
        if (get()._userId !== userId || get().refreshAppearance !== refreshAppearance) return; // User switched — abort retry
        try {
          const retryAppearanceRevision = appearanceRevision;
          const retryNotifRevision = notifMutationRevision;
          const [pR, nR, mR] = await Promise.all([
            ownProfile(userId)
              .select(
                'avatar_url, arena_avatar_url, use_avatar_as_profile_pic, is_vip, vip_expires_at, equipped_frame, equipped_aura'
              )
              .maybeSingle(),
            queryUnreadNotifications(),
            fetchMessengerUnreadCount(),
          ]);
          if (get()._userId !== userId || get().refreshAppearance !== refreshAppearance) return;
          if (pR.error) reportHeaderError(pR.error, 'useHeaderDataStore.avatar_fetch_retry');
          if (nR.error)
            reportHeaderError(nR.error, 'useHeaderDataStore.notification_count_fetch_retry');
          if (
            !pR.error &&
            pendingPlayerAppearance.size === 0 &&
            retryAppearanceRevision === appearanceRevision
          ) {
            get().setProfileHeaderData((pR.data ?? {}) as Record<string, unknown>);
            get().setCosmetics(pR.data?.equipped_frame ?? null, pR.data?.equipped_aura ?? null);
          }
          const retryNotifCount =
            nR.error || retryNotifRevision !== notifMutationRevision
              ? get().notificationCount
              : nR.count || 0;
          const retryMsgCount = mR ?? get().unreadMessages;
          set({
            notificationCount: retryNotifCount,
            unreadMessages: retryMsgCount,
          });
          persistCount(notifCountKey(userId), retryNotifCount);
          persistCount(msgCountKey(userId), retryMsgCount);
          syncAppBadge(retryNotifCount + retryMsgCount);
          masterBus.emit('NOTIFICATION_COUNT_CHANGED', { count: retryNotifCount });
          masterBus.emit('UNREAD_DM_COUNT_CHANGED', { userId, count: retryMsgCount });
        } catch (retryErr) {
          reportError(retryErr, 'useHeaderDataStore.Retry_also_failed');
          masterBus.emit('SHOW_TOAST', {
            severity: 'warning',
            message: 'Could not load notifications - pull to refresh',
            source: 'HeaderDataStore',
          });
        }
      }, 2000);
    };

    (async () => {
      const initialAppearanceRevision = appearanceRevision;
      const initialNotifRevision = notifMutationRevision;
      try {
        // Parallel fetch: avatar + notification count + message count
        const [profileResult, notifResult, msgResult] = await Promise.all([
          ownProfile(userId)
            .select(
              'avatar_url, arena_avatar_url, use_avatar_as_profile_pic, is_vip, vip_expires_at, equipped_frame, equipped_aura'
            )
            .maybeSingle(),
          queryUnreadNotifications(),
          fetchMessengerUnreadCount(),
        ]);

        // Guard: if user switched while fetch was in-flight, discard stale result
        if (get()._userId !== userId || get().refreshAppearance !== refreshAppearance) return;

        // supabase-js RESOLVES on a rejected request — a 403/42501 arrives as
        // { data: null, error }, never as a throw, so the catch below cannot see
        // it. Reading .data straight through turned a missing column grant on
        // profiles.arena_avatar_url into "the header orb shows the placeholder",
        // with nothing in error reporting and nothing in the console, for every account.
        // Surface each failure on its own; a broken avatar must not look like a
        // user who simply has none.
        if (profileResult.error) {
          reportHeaderError(profileResult.error, 'useHeaderDataStore.avatar_fetch');
        }
        if (notifResult.error) {
          reportHeaderError(notifResult.error, 'useHeaderDataStore.notification_count_fetch');
          scheduleInitialRetry();
        }

        const notifCount =
          notifResult.error || initialNotifRevision !== notifMutationRevision
            ? get().notificationCount
            : notifResult.count || 0;
        const msgCount = msgResult ?? get().unreadMessages;

        // A FAILED avatar read must not overwrite the cached one with null.
        // Only a query that actually came back gets to say the player has no
        // avatar; anything else keeps the face already on screen.
        if (
          !profileResult.error &&
          pendingPlayerAppearance.size === 0 &&
          initialAppearanceRevision === appearanceRevision
        ) {
          get().setProfileHeaderData((profileResult.data ?? {}) as Record<string, unknown>);
          get().setCosmetics(
            profileResult.data?.equipped_frame ?? null,
            profileResult.data?.equipped_aura ?? null
          );
        }

        set({ notificationCount: notifCount, unreadMessages: msgCount });
        persistCount(notifCountKey(userId), notifCount);
        persistCount(msgCountKey(userId), msgCount);
        syncAppBadge(notifCount + msgCount);
        masterBus.emit('NOTIFICATION_COUNT_CHANGED', { count: notifCount });
        masterBus.emit('UNREAD_DM_COUNT_CHANGED', { userId, count: msgCount });
      } catch (e) {
        reportHeaderError(e, 'useHeaderDataStore.Initial_load_failed');
        // Retry once after 2s — transient network failures are common on mobile
        scheduleInitialRetry();
      }
    })();

    // ── Set up Supabase Realtime channel (persists across route changes) ──
    const channelKey = `header-data-${userId}`;
    set({ _channelKey: channelKey });

    const admission = new AbortController();
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let hasSubscribedOnce = false;

    const refreshAllHeaderCounts = () => {
      scheduleCount('notifications', async () => {
        const startRev = notifMutationRevision;
        try {
          const { count, error } = await queryUnreadNotifications();
          if (error) {
            reportHeaderError(error, 'useHeaderDataStore.refreshAllHeaderCounts');
            return;
          }
          if (get()._userId === userId && startRev === notifMutationRevision) {
            get().setNotificationCount(count || 0);
          }
        } catch (e) {
          reportHeaderError(e, 'useHeaderDataStore.async');
          /* silent */
        }
      });
      scheduleCount('messages', async () => {
        const count = await fetchMessengerUnreadCount();
        if (count !== null && get()._userId === userId) get().setUnreadMessages(count);
      });
    };

    const connectHeaderChannel = () => {
      if (
        admission.signal.aborted ||
        get()._userId !== userId ||
        get()._channelKey !== channelKey
      ) {
        return;
      }
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }

      const channel = masterBus.getOrCreateChannel(channelKey);
      set({ _channel: channel });
      // JOIN ONLY AS THE SIGNED-IN PLAYER (2026-11-01). This channel used to call
      // subscribe() the moment loadOnce ran. On a cold load straight onto a table
      // (no main header, so HeaderAppearanceSync starts it from the user store
      // before the socket is authorised) it joined without an access token. Row
      // level security then dropped every INSERT on notifications and passed only
      // DELETEs: run 41280281132 showed the ringing call's DELETE reaching the
      // table page and its INSERT never arriving, so no call alert, no message
      // pop-up and no bell count at a table. subscribeRealtime waits for the
      // shared realtime admission (socket open and authorised) like every other
      // page channel.
      channel.on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          // A direct message arrives as a `new_message` notification. Refresh
          // the Messages badge and hand the row to the live message popup.
          const row = (payload?.new ?? null) as Record<string, any> | null;
          try {
            if (payload?.eventType === 'INSERT' && row?.type === 'incoming_call') {
              window.dispatchEvent(new CustomEvent(INCOMING_CALL_EVENT, { detail: row }));
            } else if (payload?.eventType === 'DELETE' && payload?.old?.id) {
              window.dispatchEvent(
                new CustomEvent(CALL_ALERT_CLEARED_EVENT, { detail: { id: payload.old.id } })
              );
            }
          } catch (e) {
            reportError(e, 'useHeaderDataStore.incoming_call_event');
          }
          if (payload?.eventType === 'INSERT' && row?.type === 'table_invite') {
            try {
              window.dispatchEvent(new CustomEvent(GAME_INVITE_EVENT, { detail: row }));
            } catch (e) {
              reportError(e, 'useHeaderDataStore.game_invite_event');
            }
          }
          if (payload?.eventType === 'INSERT' && row?.type === 'new_message') {
            try {
              window.dispatchEvent(new CustomEvent(NEW_MESSAGE_EVENT, { detail: row }));
            } catch (e) {
              reportError(e, 'useHeaderDataStore.new_message_event');
            }
            scheduleCount('messages', async () => {
              const count = await fetchMessengerUnreadCount();
              if (count !== null && get()._userId === userId) get().setUnreadMessages(count);
            });
          }
          // This authenticated channel remains mounted on table routes too.
          // Promo releases can change cashability without a balance event, and
          // waitlist_seat_open / seat_available / waitlist_ready act as an
          // independent realtime wakeup for GlobalWaitlistListener auto-seating.
          if (
            payload?.eventType === 'INSERT' &&
            (row?.type === 'promo_play_through' ||
              row?.type === 'waitlist_seat_open' ||
              row?.type === 'seat_available' ||
              row?.type === 'waitlist_ready' ||
              row?.data?.source === 'midway_referral' ||
              (typeof row?.type === 'string' && row.type.startsWith('referral_'))) &&
            row?.user_id === userId &&
            !admission.signal.aborted &&
            get()._userId === userId &&
            get()._channelKey === channelKey
          ) {
            try {
              masterBus.emit('NOTIFICATION_RECEIVED', { notification: row });
            } catch (error) {
              reportError(error, 'useHeaderDataStore.promo_notice_event');
            }
          }
          // PERF 2026-08-24: this used to run a `count: 'exact'` query
          // SYNCHRONOUSLY ON EVERY EVENT. This channel lives on the global
          // header, so it is mounted for every user for the whole session, and
          // notifications arrive in bursts (a tournament finishing, a club
          // announcement, a settlement run). Ten notifications meant ten exact
          // counts. Coalesced: a burst now costs one query. A badge does not
          // need sub-second precision.
          scheduleCount('notifications', async () => {
            const startRev = notifMutationRevision;
            try {
              const { count, error } = await queryUnreadNotifications();
              if (error) {
                reportHeaderError(error, 'useHeaderDataStore.realtime_notification_count');
                return;
              }
              if (get()._userId === userId && startRev === notifMutationRevision) {
                get().setNotificationCount(count || 0);
              }
            } catch (e) {
              reportHeaderError(e, 'useHeaderDataStore.async');
              /* silent */
            }
          });
        }
      );
      void subscribeRealtime(
        channel,
        (status: string, err?: Error) => {
          if (status === 'SUBSCRIBED') {
            if (hasSubscribedOnce) {
              // Re-sync counts after a socket drop / reconnect
              refreshAllHeaderCounts();
            }
            hasSubscribedOnce = true;
          }
          if (status === 'CHANNEL_ERROR') {
            console.debug('[HeaderDataStore] Realtime channel error:', err?.message || err);
            // Auto-retry: remove stale channel and re-create after 3s without
            // re-running loadOnce (which would leak duplicate bus listeners & intervals)
            if (reconnectTimer) clearTimeout(reconnectTimer);
            reconnectTimer = setTimeout(() => {
              reconnectTimer = null;
              if (
                admission.signal.aborted ||
                get()._userId !== userId ||
                get()._channelKey !== channelKey
              ) {
                return;
              }
              try {
                if (typeof masterBus.forceRemoveRegisteredChannel === 'function') {
                  masterBus.forceRemoveRegisteredChannel(channelKey);
                } else {
                  masterBus.removeRegisteredChannel(channelKey, channel);
                }
                connectHeaderChannel();
              } catch (e) {
                reportError(e, 'useHeaderDataStore.setTimeout');
                /* silent */
              }
            }, 3000);
          }
          if (status === 'TIMED_OUT') {
            console.warn('[HeaderDataStore] Realtime channel timed out - retrying...');
            // Same retry as CHANNEL_ERROR
            if (reconnectTimer) clearTimeout(reconnectTimer);
            reconnectTimer = setTimeout(() => {
              reconnectTimer = null;
              if (
                admission.signal.aborted ||
                get()._userId !== userId ||
                get()._channelKey !== channelKey
              ) {
                return;
              }
              try {
                if (typeof masterBus.forceRemoveRegisteredChannel === 'function') {
                  masterBus.forceRemoveRegisteredChannel(channelKey);
                } else {
                  masterBus.removeRegisteredChannel(channelKey, channel);
                }
                connectHeaderChannel();
              } catch (e) {
                reportError(e, 'useHeaderDataStore.setTimeout');
                /* silent */
              }
            }, 3000);
          }
        },
        admission.signal
      );
    };

    if (typeof masterBus.registerChannelFactory === 'function') {
      masterBus.registerChannelFactory(channelKey, () => {
        if (get()._userId === userId && get()._channelKey === channelKey) {
          connectHeaderChannel();
        }
      });
    }
    connectHeaderChannel();

    const stopAdmission = () => {
      if (initialRetryTimer) {
        clearTimeout(initialRetryTimer);
        initialRetryTimer = null;
      }
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      admission.abort();
      if (typeof masterBus.removeChannelFactory === 'function') {
        masterBus.removeChannelFactory(channelKey);
      }
    };

    // ── Bus listeners for in-app actions (instant, no realtime delay) ──
    // CRITICAL: Store unsubscribe functions to prevent zombie listeners on logout/login
    const unsubNotifRead = masterBus.subscribe('NOTIFICATION_READ', (event) => {
      if (event.payload?.userId && event.payload.userId !== userId) return;
      notifMutationRevision += 1;
      if (event.payload?.allRead) {
        if (get().notificationCount !== 0) get().setNotificationCount(0);
      } else {
        // page_notifications (`source: 'poker'`) are not part of personal_notifications;
        // do not under-count the Club Arena bell badge when a single poker row is read.
        if (event.payload?.source === 'poker') return;
        const current = get().notificationCount;
        get().setNotificationCount(Math.max(0, current - 1));
      }
    });

    const unsubDmCount = masterBus.subscribe('UNREAD_DM_COUNT_CHANGED', (event) => {
      if (event.payload?.count !== undefined && typeof event.payload.count === 'number') {
        // Self-echo guard: skip if count is already the same (avoids redundant localStorage write)
        if (event.payload.count === get().unreadMessages) return;
        set({ unreadMessages: event.payload.count });
        persistCount(msgCountKey(userId), event.payload.count);
        syncAppBadge(get().notificationCount + event.payload.count);
      }
    });

    const unsubAppearanceMutation = masterBus.subscribe('CUSTOMIZATION_MUTATION_STATE', (event) => {
      if (event.payload.kind !== 'player-appearance' || event.payload.scope !== userId) return;
      appearanceRevision += 1;
      if (event.payload.state === 'pending') {
        pendingPlayerAppearance.add(event.payload.mutationId);
      } else if (event.payload.state !== 'rolling-back') {
        pendingPlayerAppearance.delete(event.payload.mutationId);
        void refreshAppearance();
      }
    });

    const unsubPlayerAppearance = masterBus.subscribe('PLAYER_APPEARANCE_CHANGED', (event) => {
      if (event.payload.userId !== userId) return;
      if (typeof event.payload.avatar === 'string' && event.payload.avatar) {
        get().setAvatarUrl(event.payload.avatar);
      }
      if (event.payload.frame !== undefined || event.payload.aura !== undefined) {
        get().setCosmetics(
          event.payload.frame !== undefined ? event.payload.frame : get().equippedFrame,
          event.payload.aura !== undefined ? event.payload.aura : get().equippedAura
        );
      }
    });

    // ── Backward-compatible avatar events from older in-app surfaces ──
    const unsubProfileLoaded = masterBus.subscribe('USER_PROFILE_LOADED', (event) => {
      if (event.payload.userId && event.payload.userId !== userId) return;
      const avatarUrl = event.payload?.avatarUrl;
      if (avatarUrl && typeof avatarUrl === 'string') {
        get().setAvatarUrl(avatarUrl);
      }
    });

    // Messages & notifications badge drift correction: a conversation or
    // notification read/deleted on World Hub or another device lowers the count
    // without a Club Arena Realtime DELETE event, so refresh on tab focus/online.
    let lastNotifFocusRefreshAt = 0;
    const refreshNotifBadgeOnFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastNotifFocusRefreshAt < 10_000) return;
      lastNotifFocusRefreshAt = now;
      scheduleCount('notifications', async () => {
        const startRev = notifMutationRevision;
        try {
          const { count, error } = await queryUnreadNotifications();
          if (error) {
            reportHeaderError(error, 'useHeaderDataStore.focus_notification_count');
            return;
          }
          if (get()._userId === userId && startRev === notifMutationRevision) {
            get().setNotificationCount(count || 0);
          }
        } catch (e) {
          reportHeaderError(e, 'useHeaderDataStore.focus_notification_count');
        }
      });
    };
    const refreshMessageBadge = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      scheduleCount('messages', async () => {
        const count = await fetchMessengerUnreadCount();
        if (count !== null && get()._userId === userId) get().setUnreadMessages(count);
      });
    };
    const onBadgeFocus = () => {
      refreshMessageBadge();
      refreshNotifBadgeOnFocus();
    };
    const messageBadgeTimer = setInterval(refreshMessageBadge, 60_000);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onBadgeFocus);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', refreshNotifBadgeOnFocus);
    }
    const stopMessageBadgePoll = () => {
      clearInterval(messageBadgeTimer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onBadgeFocus);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', refreshNotifBadgeOnFocus);
      }
    };

    set({
      _busUnsubscribers: [
        stopAdmission,
        stopMessageBadgePoll,
        stopAppearanceReads,
        unsubNotifRead,
        unsubDmCount,
        unsubAppearanceMutation,
        unsubPlayerAppearance,
        unsubProfileLoaded,
      ],
    });
  },

  teardown: () => {
    const state = get();
    clearCountTimers();
    // Unsubscribe bus listeners & channel factories FIRST so health monitor does not rebuild
    state._busUnsubscribers.forEach((unsub) => {
      try {
        unsub();
      } catch (e) {
        reportError(e, 'useHeaderDataStore.forEach');
        /* silent */
      }
    });
    if (state._channelKey && state._channel) {
      masterBus.removeRegisteredChannel(state._channelKey, state._channel);
    }
    // Clear localStorage counts to prevent cross-user data bleed
    try {
      const prevNotifKey = notifCountKey(state._userId);
      const prevMsgKey = msgCountKey(state._userId);
      if (prevNotifKey) localStorage.removeItem(prevNotifKey);
      if (prevMsgKey) localStorage.removeItem(prevMsgKey);
      localStorage.removeItem('ca-notif-count');
      localStorage.removeItem('ca-msg-count');
      localStorage.removeItem(AVATAR_KEY);
      localStorage.removeItem(LEGACY_AVATAR_KEY);
    } catch {
      /* quota */
    }
    syncAppBadge(0);
    set({
      avatarUrl: null,
      profilePhotoUrl: null,
      arenaAvatarUrl: null,
      useAvatarAsProfilePic: false,
      isVipActive: false,
      _vipFlag: false,
      _vipExpiresAt: null,
      _vipKnown: false,
      // Cleared with the avatar for the same reason the avatar cache is: on a
      // shared device the next account must not inherit the last one's face,
      // and a frame is part of that face.
      equippedFrame: null,
      equippedAura: null,
      notificationCount: 0,
      unreadMessages: 0,
      _loaded: false,
      _userId: null,
      _channelKey: null,
      _channel: null,
      refreshAppearance: async () => undefined,
      _busUnsubscribers: [],
    });
  },
}));
