/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * useUserTableSettings — Bible V8 §11.1 User Table Settings Hook
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Central hook for reading/writing user table preferences.
 * Data flow:
 *   1. On mount → read from Supabase `user_table_settings` (keyed by user_id)
 *   2. Fallback → localStorage cache if Supabase fails
 *   3. On toggle → optimistic update + upsert to Supabase + broadcast via MasterBus
 *   4. Cross-component sync via MasterBus SETTINGS_CHANGED events
 *
 * Used in TWO locations (Bible V8 §11.1):
 *   - Table gear icon → TableSettingsPanel
 *   - Hamburger menu → Settings section
 */

import {
  awaitPreferenceSave,
  beginTableSettingIntent,
  confirmTableSettingIntent,
  readTableSettingIntent,
  tableSettingRevision,
  orderTableSettingWrite,
} from '../lib/tableSettingIntents';
import { startRunningDeadline } from '../utils/runningDeadline';
import { useState, useEffect, useCallback, useRef } from 'react';
import { USER_TABLE_SETTINGS_COLUMNS } from '../lib/userTableSettingsColumns';
import { VIP_MONTHLY_ALLOWANCE_BY_FEATURE } from '../constants/vipMonthlyAllowances';
export { USER_TABLE_SETTINGS_COLUMNS } from '../lib/userTableSettingsColumns';
import { supabase } from '../lib/supabase';
import { masterBus } from '../core/MasterBus';
import { STORAGE_KEYS } from '../lib/storage';
import { reportError } from '../utils/errorReporter';
import { markSettingsTouched } from './useTableSettings';
import { resolveDefaultEnhancedView } from '../utils/devicePerformanceTier';

const USER_SETTINGS_SYNC_CHANNEL = 'ca.userTableSettings.sync.v1';
const TAB_SETTINGS_SYNC_SENDER_ID =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `tab-settings-${Math.random().toString(36).slice(2)}-${Date.now()}`;

interface UserSettingsBroadcastPayload {
  senderId: string;
  userId: string;
  setting: string;
  value: unknown;
}

type SettingsBroadcastListener = (msg: UserSettingsBroadcastPayload) => void;
const settingsBroadcastListeners = new Set<SettingsBroadcastListener>();
let sharedSettingsBroadcastChannel: BroadcastChannel | null = null;

function handleSharedSettingsBroadcast(event: MessageEvent): void {
  const msg = event?.data as UserSettingsBroadcastPayload | null | undefined;
  if (!msg || typeof msg !== 'object') return;
  if (msg.senderId === TAB_SETTINGS_SYNC_SENDER_ID) return;
  if (typeof msg.userId !== 'string' || typeof msg.setting !== 'string') return;
  for (const listener of settingsBroadcastListeners) {
    try {
      listener(msg);
    } catch {
      /* ignore listener errors */
    }
  }
}

function subscribeUserSettingsBroadcast(listener: SettingsBroadcastListener): () => void {
  settingsBroadcastListeners.add(listener);
  if (!sharedSettingsBroadcastChannel && typeof BroadcastChannel === 'function') {
    try {
      sharedSettingsBroadcastChannel = new BroadcastChannel(USER_SETTINGS_SYNC_CHANNEL);
      sharedSettingsBroadcastChannel.addEventListener('message', handleSharedSettingsBroadcast);
    } catch {
      sharedSettingsBroadcastChannel = null;
    }
  }
  return () => {
    settingsBroadcastListeners.delete(listener);
    if (settingsBroadcastListeners.size === 0 && sharedSettingsBroadcastChannel) {
      try {
        sharedSettingsBroadcastChannel.removeEventListener(
          'message',
          handleSharedSettingsBroadcast
        );
        sharedSettingsBroadcastChannel.close();
      } catch {
        /* ignore */
      }
      sharedSettingsBroadcastChannel = null;
    }
  };
}

function postUserSettingsBroadcast(userId: string, setting: string, value: unknown): void {
  const payload: UserSettingsBroadcastPayload = {
    senderId: TAB_SETTINGS_SYNC_SENDER_ID,
    userId,
    setting,
    value,
  };
  if (sharedSettingsBroadcastChannel) {
    try {
      sharedSettingsBroadcastChannel.postMessage(payload);
    } catch {
      /* ignore */
    }
    return;
  }
  if (typeof BroadcastChannel !== 'function') return;
  try {
    const transient = new BroadcastChannel(USER_SETTINGS_SYNC_CHANNEL);
    transient.postMessage(payload);
    setTimeout(() => {
      try {
        transient.close();
      } catch {
        /* ignore */
      }
    }, 0);
  } catch {
    /* ignore */
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES — matches Bible V8 §11.1.1 exactly
// ═══════════════════════════════════════════════════════════════════════════════

export interface UserTableSettings {
  highlight_active_players: boolean;
  show_avatars: boolean;
  show_badges: boolean;
  cards_pre_sort: boolean;
  gestures_enabled: boolean;
  /**
   * CARD SLIDE (Dan 2026-09-04): hero hole cards are dealt FACE DOWN and the
   * player looks at them by pinching a corner and peeling it back, exactly as
   * at a live table - the corner tracks the finger, the hand lifts off the
   * felt, and letting go early drops it flat again. Off by default. Auto-
   * reveals at showdown / all-in so the hero never sees less than the table.
   *
   * This is the ONE switch for the feature. `card_squeeze` (competitor-parity
   * 2026-08-19) was the same feature under a second name with a hinge
   * animation; migration 20260905050000 carried every `card_squeeze = true`
   * into `card_slide` and the column is no longer read or shown.
   */
  card_slide: boolean;
  /** Retired 2026-09-04 in favour of card_slide; column kept, never read. */
  card_squeeze: boolean;
  /** Cash tables print chip amounts in BB (Dan 2026-12-25: one choice each). */
  show_stack_in_bb: boolean;
  /** Tournament tables, Spins and Sit & Gos print chip amounts in BB. */
  show_stack_in_bb_tournament: boolean;
  /** Ask before a click on a chip amount switches it. "Don't Ask Again" = false. */
  confirm_bb_switch: boolean;
  auto_time_bank: boolean;
  enhanced_view: boolean;
  voice_message: boolean;
  text_message: boolean;
  emoji_enabled: boolean;
  blue_buttons_enabled: boolean;
  /** FIX 173: Bible V8 §10.3 — Skip animations option for speed players */
  skip_animations: boolean;
  /** Use club alias instead of smarter.poker display name */
  use_alias: boolean;
  /** Custom club alias text — shown at table when use_alias is true */
  table_alias: string;
  /** Multi-table (roadmap batch 2): jump to a table when its turn clock is
   *  nearly out. Some grinders hate being yanked mid-read — their call. */
  multi_auto_switch: boolean;
  /** Multi-table (roadmap batch 2): after acting, advance to the next table
   *  already waiting on you (GG-style action queue). */
  multi_action_queue: boolean;
  /** Desktop alerts (2026-08-21): browser Notification when a table needs
   *  you while the browser tab is hidden. Enabling this is the user gesture
   *  that requests Notification permission - the app never prompts on its
   *  own. */
  multi_desktop_alerts: boolean;
  /** BETA (2026-08-21): all tables share ONE engine socket (/ws/multi)
   *  instead of one socket per table. Mirrors to the ca_ws_mux localStorage
   *  flag that EngineStateClient reads at (re)connect time. */
  multi_shared_socket: boolean;
  /**
   * Rabbit Hunt button (Dan 2026-09-05): "IT NEEDS A DISABLE OR HIDE OPTION IN
   * THE TABLE SETTINGS FOR USERS THAT DON'T WANT IT POPPING UP."
   *
   * ON by default, because the feature is a paid one a player has to opt OUT
   * of noticing rather than opt in to owning. Off hides the button only. It
   * does not shorten HAND_COMPLETION.RABBIT_HUNT_WINDOW_MS, which is table
   * rhythm every seat shares (CLAUDE.md 10.5) and would otherwise let one
   * player's preference change the pace of everybody else's game - and tell
   * the table something about the deck while it did.
   */
  rabbit_hunt_button: boolean;
  /**
   * AUTO RUN RABBIT HUNT (Dan 2026-11-01): "always show the run out at the
   * end of a hand." When ON, the felt tile presses ITSELF the moment an
   * offer lands — the same single-flight, server-charged reveal a tap makes
   * (useRabbitHuntReveal), toasts and billing included, so every hand that
   * ends early shows what would have come without a tap.
   *
   * OFF by default, because a reveal can cost diamonds: a switch that spends
   * money on every hand must be opted INTO, never inherited. It also works
   * with `rabbit_hunt_button` off — auto IS the player's way of saying they
   * want the runout, so the tile mounts (and immediately reveals) even when
   * the manual button is hidden.
   *
   * VIP ONLY (Dan 2026-11-01: "both of these features are VIP only"). Same
   * shape as all_in_squeeze: the stored value is inert for a non-VIP - the
   * EFFECTIVE value is (auto_rabbit_hunt AND active VIP), the panel renders
   * the effective value, and a non-VIP who taps it on gets the VIP upsell
   * instead of a write. TablePage applies the same AND before the tile is
   * allowed to press itself, so a lapsed membership stops the spending the
   * moment it lapses.
   */
  auto_rabbit_hunt: boolean;
  /**
   * VIP ALL-IN SQUEEZE (Dan 2026-09-05): when the player is all-in, each
   * run-out card lands face down under their hand and they squeeze it open
   * themselves (drag on desktop, touch on mobile); it opens on its own
   * before the next card if they do not. A VIP perk, on by default. For a
   * non-VIP the stored value is inert - the EFFECTIVE value is
   * (all_in_squeeze AND active VIP), the switch renders off, and trying to
   * switch it on shows the VIP upsell instead of writing. Never broadcast;
   * the table's run-out rhythm is identical for every seat.
   */
  all_in_squeeze: boolean;
}

export const DEFAULT_USER_TABLE_SETTINGS: UserTableSettings = {
  highlight_active_players: true,
  show_avatars: true,
  show_badges: false,
  cards_pre_sort: true,
  gestures_enabled: false,
  card_slide: false, // 2026-09-04: the corner peel, OFF by default (Dan); 20260905001550
  card_squeeze: false,
  show_stack_in_bb: false,
  show_stack_in_bb_tournament: false,
  confirm_bb_switch: false,
  auto_time_bank: true,
  enhanced_view: true,
  voice_message: true,
  text_message: true,
  emoji_enabled: true,
  blue_buttons_enabled: false,
  skip_animations: false,
  use_alias: false,
  table_alias: '',
  // DEAD under the NO AUTO TABLE SWITCHING law (Dan 2026-08-28) — kept only
  // so the pinned client-default/DB-default equality holds and existing rows
  // parse. No code reads these; none may again.
  multi_auto_switch: true,
  multi_action_queue: true,
  // ── THESE TWO MUST MATCH THE DATABASE ──
  //
  // TableSettingsPanel renders every toggle straight from this object until
  // the user's row loads, and the save path is a per-key upsert — so a client
  // default that disagrees with the column default both lies to the user AND
  // silently flips their other settings on first save (full history in
  // tests/user-table-settings-defaults.test.ts). The database is the source
  // of truth; change it in a migration FIRST, then here.
  //
  // multi_desktop_alerts stays false: Notification permission is only ever
  // requested by the toggle tap, so an alerts switch must never start ON.
  multi_desktop_alerts: false,
  // 2026-08-24 (Dan, binding): shared socket promoted from opt-in beta to the
  // DEFAULT transport. Per-join TLS handshakes (300-600ms) were plaguing
  // every table join globally; the /ws/multi server path shipped 2026-08-21
  // with unit coverage on both sides. DB default flipped to true in migration
  // 20260824_shared_socket_default_on.sql (applied to production the same
  // day). The toggle remains the kill switch: turning it OFF writes
  // ca_ws_mux='0' and EngineStateClient falls back to per-table sockets.
  multi_shared_socket: true,
  rabbit_hunt_button: true,
  // 2026-11-01: auto-reveal spends money (5 diamonds for a non-VIP), so it is
  // opt-in. DB column default is also false — the pinned equality in
  // tests/user-table-settings-defaults.test.ts holds.
  auto_rabbit_hunt: false,
  all_in_squeeze: true, // 2026-09-05: VIP perk, ON by default (Dan); 20260905195426
};

/** Which saved choice a table reads: cash and tournaments each keep their own. */
export type StackDisplayKey = 'show_stack_in_bb' | 'show_stack_in_bb_tournament';
export function stackDisplayKey(isTournament: boolean): StackDisplayKey {
  return isTournament ? 'show_stack_in_bb_tournament' : 'show_stack_in_bb';
}

// Metadata for rendering toggles
export interface SettingMeta {
  key: keyof UserTableSettings;
  label: string;
  description: string;
  /**
   * Surfaced inline in the Hero Hub's Table tab (2026-08-30), as well as in
   * the full settings panel.
   *
   * The hub's Table tab used to be a single button that closed the hub and
   * opened SettingsPanel — the same weakness the Stats tab had before its
   * figures were inlined. These are the switches a player reaches for DURING
   * a session, so they belong one tap from the avatar rather than three.
   *
   * The flag lives HERE, next to the settings' single owner, on purpose: the
   * quick list must never become a second hand-maintained list of keys that
   * can drift from this one. Marking a setting `quick` is the whole edit;
   * the hub renders whatever carries the flag and writes through the same
   * `toggleSetting` as the panel, so there is still exactly one owner and one
   * persisted copy per setting.
   */
  quick?: boolean;
  /**
   * VIP ALL-IN SQUEEZE 2026-09-05: a VIP-gated perk. The panel renders the
   * EFFECTIVE value (stored AND VIP), and a non-VIP who taps it on gets the
   * upsell (ALL_IN_SQUEEZE_VIP_REQUIRED_MESSAGE) rather than a write - Dan:
   * "IF A NONE VIP MEMBER TRIES TO TURN IT ON THEY SHOULD BE INSTRUCTED THAT
   * THEY NEED A VIP CARD TO USE THIS FEATURE." Deliberately NOT `quick`: the
   * Hero Hub's quick list writes straight through toggleSetting with no gate
   * in front of it.
   */
  vip?: boolean;
}

// Only list a setting here if flipping it changes what the player sees.
// TABLE_SETTINGS_META drives the toggle list in TableSettingsPanel, so an entry
// with no consumer is a switch that persists to the database and does nothing —
// the player flips it, sees no change, and concludes the table is broken.
//
// Deliberately NOT listed:
//   highlight_active_players — the acting-seat spotlight is unconditional by
//     product decision (2026-08-15: "must always be ON AT ALL TIMES"), so
//     TablePage stopped reading this column. Keeping the switch on screen
//     advertised control that no longer existed.
//   voice_message — there is no voice chat at a poker table in this codebase.
//     Its only consumer muted the TEXT chat, so "Voice Message: off" silently
//     took away text chat instead. List it again when voice actually ships.
//
// Both columns stay in UserTableSettings and in the database: the rows already
// exist, and removing the toggle must not drop a player's stored value.
export const TABLE_SETTINGS_META: SettingMeta[] = [
  {
    key: 'show_avatars',
    label: 'Show Avatars',
    description: 'Display Player Avatar Images At Seats',
    quick: true,
  },
  {
    key: 'show_badges',
    label: 'Show Badges',
    description: 'Display VIP/Achievement Badges At Seats',
  },
  {
    key: 'cards_pre_sort',
    label: 'Cards Pre-Sort',
    description: 'Auto-Sort Hole Cards By Rank (High To Low)',
  },
  {
    key: 'gestures_enabled',
    label: 'Gestures',
    description: 'Enable Swipe/Drag Gesture Controls For Actions',
    quick: true,
  },
  {
    key: 'card_slide',
    label: 'Card Slide',
    description: 'Deal Your Cards Face Down And Peel A Corner Back To Look, Like A Live Game',
    quick: true,
  },
  {
    key: 'rabbit_hunt_button',
    label: 'Rabbit Hunt Button',
    description: 'Offer To Show The Cards That Would Have Come After A Hand Ends',
    quick: true,
  },
  {
    key: 'auto_rabbit_hunt',
    label: 'Auto Run Rabbit Hunt',
    description: `Automatically Reveal The Run Out Every Time A Hand Ends Early. Each Reveal Uses Your Rabbit Hunts Like A Tap: Unlimited With Lifetime VIP, ${VIP_MONTHLY_ALLOWANCE_BY_FEATURE.rabbit_hunt} A Month With VIP, Then Credits, Then Diamonds. VIP Perk`,
    /* VIP-gated like all_in_squeeze, and deliberately NOT `quick`: the Hero
       Hub's quick list writes straight through toggleSetting with no VIP
       gate in front of it. */
    vip: true,
  },
  {
    key: 'all_in_squeeze',
    label: 'All In Squeeze',
    description: 'Peel The River Or Tap To Open During An All In Runout. VIP Perk',
    vip: true,
  },
  {
    key: 'show_stack_in_bb',
    label: 'Cash Games In Big Blinds',
    description:
      'Display Every Chip Amount At Cash Tables As Big Blinds. Click Any Chip Amount On The Table To Switch, Or Hold It To Peek',
    quick: true,
  },
  {
    key: 'show_stack_in_bb_tournament',
    label: 'Tournaments In Big Blinds',
    description:
      'Display Every Chip Amount At Tournament Tables As Big Blinds. Click Any Chip Amount On The Table To Switch, Or Hold It To Peek',
    quick: true,
  },
  {
    key: 'confirm_bb_switch',
    label: 'Ask Before Switching Chips And BB',
    description: 'Ask Are You Sure When You Click A Chip Amount On The Table',
  },
  {
    key: 'auto_time_bank',
    label: 'Auto Time Bank',
    description: 'Auto-Activate Time Bank When Primary Timer Expires',
    quick: true,
  },
  {
    key: 'enhanced_view',
    label: 'Enhanced View',
    description: 'Enable Enhanced Visual Effects And Animations',
  },
  {
    key: 'text_message',
    label: 'Text Messages',
    description: 'Enable Text Chat At Table',
  },
  {
    key: 'emoji_enabled',
    label: 'Emoji Reactions',
    description: 'Enable Emoji Reactions And Throwables',
  },
  // Dan 2026-08-18: "remove the skip animations toggle, animations are not
  // optional." This definition list is what renders the switches, so dropping
  // the entry removes the control everywhere it appeared. The column and the
  // interface field are deliberately kept - no migration, nothing reading the
  // type breaks - but nothing writes it any more, and TablePage no longer
  // applies it: it now actively clears the duration overrides so a stale
  // cached `true` cannot leave a table permanently un-animated.
  //
  // Accessibility is unaffected; prefers-reduced-motion is handled in CSS.
  {
    key: 'use_alias',
    label: 'Use Club Alias',
    description: 'Display Your Club Alias Instead Of Your Smarter.Poker Name At The Table',
  },
  /* NO AUTO TABLE SWITCHING — LAW (Dan 2026-08-28): the Multi-Table
     Auto-Switch and Action Queue toggles were REMOVED from this panel and
     their consuming effects deleted from MultiTablePage. "YOU CAN NEVER EVER
     AUTO CHANGE TABLES FOR A USER, THEY MUST CHANGE IT BY THEM SELF." The DB
     columns and the keys below survive only so existing rows keep parsing;
     nothing may ever read them to move the active table again. Pinned by
     tests/no-auto-table-switch.law.test.ts. */
  {
    key: 'multi_desktop_alerts',
    label: 'Desktop Turn Alerts',
    description: 'Browser Notification When A Table Needs You And This Tab Is In The Background',
  },
  {
    key: 'multi_shared_socket',
    label: 'Shared Connection',
    description:
      'All Tables Share One Game Connection - Instant Table Joins, Fewer Reconnects, Better Battery',
  },
];

const LOCAL_CACHE_PREFIX = 'user_table_settings_cache:';
const EXPLICIT_ENHANCED_PREFIX = 'user_table_settings_explicit_enhanced:';

const cacheKeyForUser = (userId: string) => `${LOCAL_CACHE_PREFIX}${userId}`;
const explicitEnhancedKeyForUser = (userId: string) => `${EXPLICIT_ENHANCED_PREFIX}${userId}`;

function markEnhancedViewExplicitLocal(userId: string): void {
  try {
    localStorage.setItem(explicitEnhancedKeyForUser(userId), '1');
  } catch {
    /* private mode */
  }
}

function hasExplicitEnhancedViewLocal(userId: string): boolean {
  try {
    return localStorage.getItem(explicitEnhancedKeyForUser(userId)) === '1';
  } catch {
    return false;
  }
}

function effectiveDefaultSettings(): UserTableSettings {
  return {
    ...DEFAULT_USER_TABLE_SETTINGS,
    enhanced_view: resolveDefaultEnhancedView(),
  };
}

export function readCachedSettings(userId: string | null | undefined): UserTableSettings {
  const defaults = effectiveDefaultSettings();
  if (!userId) return defaults;
  try {
    const cached = localStorage.getItem(cacheKeyForUser(userId));
    if (cached) {
      const parsed = JSON.parse(cached) as Partial<UserTableSettings>;
      /* A cache written before the choices were separate (2026-12-25) holds one
         answer for both. Without this a tournament opens in chips and flips to
         BB when the row lands. */
      parsed.show_stack_in_bb_tournament ??= parsed.show_stack_in_bb;
      return { ...defaults, ...parsed };
    }
  } catch {
    /* stale or unavailable localStorage falls through to canonical defaults */
  }
  return defaults;
}

// ═══════════════════════════════════════════════════════════════════════════════
// HOOK
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  ONE NETWORK READ PER USER, NOT ONE PER COMPONENT (2026-08-28)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * This hook is called from far more places than it looks. Counted on main:
 *
 *   TablePage (direct)                                            1
 *   useButtonImage — which calls this hook — from TableMenu,
 *     PreviousHandCard, MiniStatsCard, RabbitHunt, TableChat,
 *     TimebankCounter, and twice more inside TablePage itself      8
 *   MultiTablePage, HamburgerMenu, SettingsPanel                   3
 *
 * Nine of those live INSIDE a TablePage, and MultiTablePage keeps up to four
 * TablePages mounted — so opening four tables fired roughly **37 identical
 * `select('*') on user_table_settings`**, all for the same user, all within a
 * second of each other, every one of them a round trip to Supabase before the
 * felt could paint.
 *
 * Nothing was wrong with any single call. The hook is simply used the way a
 * cheap selector is used, while doing the work of a fetch.
 *
 * WHAT THIS DOES, AND WHAT IT DELIBERATELY DOES NOT DO. It de-duplicates the
 * READ and nothing else: concurrent callers for the same user share one
 * in-flight promise, so N mounts cost one query. Every hook instance still
 * keeps its own state, its own MasterBus subscriptions and its own write
 * machinery (`mutationRevisionRef`, `pendingEchoRef` and the rest).
 * Persistence is ordered by the shared per-account, per-column queue.
 *
 * That restraint is the point. Sharing the STATE as well would be the bigger
 * win and the bigger risk: this hook's write path is a documented minefield of
 * echo suppression and revision counters — the notes above describe a latch
 * that "swallows the next genuine cross-component change" — and collapsing N
 * writers onto one store is a change that deserves its own commit and its own
 * tests, not a line in a performance pass.
 *
 * THE CACHE IS THE IN-FLIGHT PROMISE, NOT THE RESULT. It is dropped as soon as
 * it settles, so this can only ever collapse a burst of simultaneous mounts.
 * A component that mounts later still reads the database, and a settings write
 * is never served a stale row. There is no TTL to tune and no invalidation to
 * forget, because nothing is retained.
 */
const settingsRowQuery = (userId: string, signal?: AbortSignal) => {
  const base = supabase
    .from('user_table_settings')
    .select(USER_TABLE_SETTINGS_COLUMNS)
    .eq('user_id', userId);
  const withSignal =
    signal && typeof (base as { abortSignal?: unknown }).abortSignal === 'function'
      ? (base as unknown as { abortSignal: (s: AbortSignal) => typeof base }).abortSignal(signal)
      : base;
  return withSignal.maybeSingle();
};

type SettingsRowResult = Awaited<ReturnType<typeof settingsRowQuery>>;

const settingsReadRevisions = new WeakMap<Promise<SettingsRowResult>, number>();
const inFlightSettingsReads = new Map<string, Promise<SettingsRowResult>>();
export const SETTINGS_READ_TIMEOUT_MS = 8_000;
export const SETTINGS_ROW_CACHE_TTL_MS = 10_000;

interface CachedSettingsRowEntry {
  result: SettingsRowResult;
  expiresAt: number;
  revision: number;
}

const settingsRowMemoryCache = new Map<string, CachedSettingsRowEntry>();
let settingsCacheInvalidatorsRegistered = false;

export function invalidateUserTableSettingsRowCache(userId?: string | null): void {
  if (userId) {
    settingsRowMemoryCache.delete(userId);
  } else {
    settingsRowMemoryCache.clear();
  }
}

export function __resetSettingsRowCacheForTests(): void {
  settingsRowMemoryCache.clear();
}

function ensureSettingsCacheInvalidators(): void {
  if (settingsCacheInvalidatorsRegistered) return;
  settingsCacheInvalidatorsRegistered = true;
  try {
    masterBus.subscribe('AUTH_STATE_CHANGED', () => {
      settingsRowMemoryCache.clear();
    });
    masterBus.subscribe('SETTINGS_CHANGED', (event) => {
      invalidateUserTableSettingsRowCache(event?.payload?.userId);
    });
    masterBus.subscribe('CUSTOMIZATION_MUTATION_STATE', (event) => {
      if (event?.payload?.kind === 'user-table-setting') {
        const scope = String(event.payload.scope ?? '');
        const idx = scope.indexOf(':');
        invalidateUserTableSettingsRowCache(idx > 0 ? scope.slice(0, idx) : undefined);
      }
    });
  } catch {
    /* test mocks without full masterBus */
  }
  if (typeof window !== 'undefined') {
    try {
      const key = Symbol.for('ca.localStorageMutationInvalidators');
      const ls = window.localStorage;
      const target =
        ls && Object.prototype.hasOwnProperty.call(ls, 'setItem')
          ? ls
          : (ls && Object.getPrototypeOf(ls)) ||
            (typeof Storage !== 'undefined' ? Storage.prototype : null);
      if (target) {
        const host = target as Record<
          symbol,
          Set<(changedKey: string | null) => void> | undefined
        > &
          Storage;
        if (!host[key]) {
          host[key] = new Set<(changedKey: string | null) => void>();
          const origClear = target.clear;
          if (typeof origClear === 'function') {
            target.clear = function (this: Storage): void {
              try {
                return origClear.call(this);
              } finally {
                for (const fn of host[key]!) {
                  try {
                    fn(null);
                  } catch {
                    /* ignore */
                  }
                }
              }
            };
          }
        }
        host[key]!.add((changedKey) => {
          if (changedKey === null) {
            settingsRowMemoryCache.clear();
          }
        });
      }
    } catch {
      /* restricted prototype */
    }
  }
}

export function readUserTableSettingsRowCached(userId: string): Promise<SettingsRowResult> {
  ensureSettingsCacheInvalidators();
  const currentRevision = tableSettingRevision(userId);
  const hit = settingsRowMemoryCache.get(userId);
  if (hit && hit.expiresAt > Date.now() && hit.revision === currentRevision) {
    const resolved = Promise.resolve(hit.result);
    settingsReadRevisions.set(resolved, hit.revision);
    return resolved;
  }
  settingsRowMemoryCache.delete(userId);
  const req = fetchUserTableSettingsRow(userId);
  const revAtStart = settingsReadRevisions.get(req) ?? currentRevision;
  const tracked = req.then((res) => {
    if (res && !res.error && tableSettingRevision(userId) === revAtStart) {
      settingsRowMemoryCache.set(userId, {
        result: res,
        expiresAt: Date.now() + SETTINGS_ROW_CACHE_TTL_MS,
        revision: revAtStart,
      });
    }
    return res;
  });
  settingsReadRevisions.set(tracked, revAtStart);
  return tracked;
}

function isTransientPostgresReadError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = String((err as { code?: unknown }).code ?? '');
  return code === '57014' || code === '55P03';
}

function runSingleSettingsReadAttempt(userId: string): Promise<SettingsRowResult> {
  const controller = new AbortController();
  // `Promise.resolve` because a PostgREST builder is a THENABLE, not a Promise:
  // it has `.then` but no `.catch`/`.finally`, so it cannot be stored or awaited
  // as one. Resolving it once gives a real Promise that many callers can await.
  const request = Promise.resolve(settingsRowQuery(userId, controller.signal));
  let cancelDeadline: (() => void) | undefined;
  const timeout = new Promise<never>((_, reject) => {
    cancelDeadline = startRunningDeadline(SETTINGS_READ_TIMEOUT_MS, () => {
      controller.abort();
      reject(new Error(`User table settings read timed out after ${SETTINGS_READ_TIMEOUT_MS} ms.`));
    });
  });

  return Promise.race([request, timeout]).finally(() => cancelDeadline?.());
}

// A tap permanently fences stale hydration. A later device can still change
// River Squeeze. Verify a conflicting echo against a fresh, bounded row read.
// Every table and menu observing this same bus event shares that one read.
const riverEchoReads = new WeakMap<object, Promise<boolean | undefined>>();
function confirmedRiverSwitch(payload: object, userId: string) {
  const existing = riverEchoReads.get(payload);
  if (existing) return existing;
  const request = (async () => {
    try {
      const { data, error } = await runSingleSettingsReadAttempt(userId);
      if (!error && data && typeof data.all_in_squeeze === 'boolean') return data.all_in_squeeze;
      if (error) reportError(error, 'useUserTableSettings.River_read_failed');
    } catch (error) {
      reportError(error, 'useUserTableSettings.River_read_failed');
    }
    return undefined;
  })();
  riverEchoReads.set(payload, request);
  return request;
}

export function fetchUserTableSettingsRow(userId: string): Promise<SettingsRowResult> {
  const existing = inFlightSettingsReads.get(userId);
  if (existing) return existing;

  const p = (async (): Promise<SettingsRowResult> => {
    const first = await runSingleSettingsReadAttempt(userId);
    if (first?.error && isTransientPostgresReadError(first.error)) {
      await new Promise((r) => setTimeout(r, 250));
      return await runSingleSettingsReadAttempt(userId);
    }
    return first;
  })().then(
    (res) => {
      inFlightSettingsReads.delete(userId);
      return res;
    },
    (err) => {
      // Drop the entry on rejection too, or one network blip would wedge every
      // future mount onto a permanently failed promise.
      inFlightSettingsReads.delete(userId);
      throw err;
    }
  );

  settingsReadRevisions.set(p, tableSettingRevision(userId));
  inFlightSettingsReads.set(userId, p);
  return p;
}

/** Test seam: prove the de-duplication rather than assume it. */
export function __inFlightSettingsReadCount(): number {
  return inFlightSettingsReads.size;
}

/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  A FAILED SAVE HOLDS THE USER'S CHOICE. IT NEVER UNDOES IT.
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Dan 2026-08-28, binding: "WHEN YOU DO TURN THINGS ON OR OFF IN THE TABLE
 * SETTINGS, THEY NEED TO SAVE GLOBALLY IN REAL TIME ON ALL TABLES, AND ALL
 * PAGES. AND NEVER REGRESS OR AUTO CHANGE BACK UNLESS THE USER CHANGES THEM
 * MANUALLY."
 *
 * Until 2026-08-29 this hook did the opposite. A refused or timed-out upsert
 * ran a rollback block that re-wrote the OLD value into state, into
 * localStorage, and onto the bus — so one dropped request flipped the switch
 * back on the panel the user was looking at AND on every other open table.
 * `toggleSetting` did it with no message at all, which is the exact shape of
 * "my settings keep changing themselves": no error, no console, and it looks
 * like the app disagreeing with you.
 *
 * `useTableSettings` had already been fixed the other way (its
 * `pushKeyToServer` is fire-and-forget and documents that it deliberately does
 * not roll back). The two hooks write the same table and now behave the same
 * way, which is the point — a user cannot tell which one owns a given switch.
 *
 * WHAT REPLACED THE ROLLBACK
 *
 *  1. RETRY. A lost write is usually a blip, so the upsert is attempted up to
 *     three times with a short backoff before anyone is told anything. Most
 *     failures never reach the user at all.
 *  2. HOLD. If all three fail the optimistic value STAYS — on screen, in
 *     localStorage, and on the bus. What is lost is the cross-device copy,
 *     not the setting.
 *  3. SAY SO. One toast, so the user knows the choice is device-local rather
 *     than believing it synced. The Toast layer dedupes identical messages,
 *     so a burst of failed writes cannot stack up popups.
 *
 * A SUPERSEDED WRITE STOPS RETRYING. If the user taps again while attempt two
 * is in flight, the newer revision owns the column; re-writing the older value
 * would be the auto-change-back this whole change exists to prevent. The
 * retry loop checks `stillCurrent()` before each attempt and abandons quietly
 * — no toast, no terminal state, because the newer mutation emits its own.
 */
const SAVE_RETRY_DELAYS_MS = [400, 1500] as const;

const SAVE_FAILED_TOAST = 'Setting Saved On This Device Only. We Could Not Reach The Server.';

type PersistOutcome =
  | { status: 'saved' }
  | { status: 'superseded' }
  | { status: 'failed'; error: unknown };

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function upsertSettingColumn(
  userId: string,
  column: string,
  value: unknown
): Promise<unknown | undefined> {
  try {
    const { error } = await awaitPreferenceSave(
      supabase
        .from('user_table_settings')
        .upsert({ user_id: userId, [column]: value }, { onConflict: 'user_id' })
    );
    return error ?? undefined;
  } catch (error) {
    return error;
  }
}

/**
 * Persist one column, retrying a lost write instead of undoing it.
 *
 * `stillCurrent` is the supersede check described above. It is a callback
 * rather than a captured boolean because the answer changes WHILE this is
 * awaiting — a value read once at entry would always say yes.
 */
async function persistSettingColumn(
  userId: string,
  column: string,
  value: unknown,
  stillCurrent: () => boolean,
  intentId?: string
): Promise<PersistOutcome> {
  let error = await upsertSettingColumn(userId, column, value);
  if (!error) {
    if (await markSettingsTouched(userId, [column])) {
      if (intentId) confirmTableSettingIntent(userId, column, intentId);
    }
    return { status: 'saved' };
  }

  for (const backoff of SAVE_RETRY_DELAYS_MS) {
    await delay(backoff);
    if (!stillCurrent()) return { status: 'superseded' };
    error = await upsertSettingColumn(userId, column, value);
    if (!error) {
      if (await markSettingsTouched(userId, [column])) {
        if (intentId) confirmTableSettingIntent(userId, column, intentId);
      }
      return { status: 'saved' };
    }
  }

  return { status: 'failed', error };
}

/** One toast, whichever column failed. The Toast layer dedupes the rest. */
function announceSaveFailure(): void {
  masterBus.emit('SHOW_TOAST', {
    severity: 'warning',
    message: SAVE_FAILED_TOAST,
    source: 'useUserTableSettings',
  });
}

export function useUserTableSettings(userId: string | null | undefined) {
  const [settings, setSettings] = useState<UserTableSettings>(() => readCachedSettings(userId));
  const [loading, setLoading] = useState(true);
  /* An identity, not a latch — see the long note in useTableSettings. A
     boolean set-before-emit gets permanently stuck the moment MasterBus
     suppresses a duplicate emit, and then swallows the next genuine
     cross-component change. 2026-08-26. */
  const originIdRef = useRef<string>(`uts-${Math.random().toString(36).slice(2)}`);
  const activeUserIdRef = useRef(userId);
  activeUserIdRef.current = userId;
  // Keep a ref to the latest settings to avoid stale closure in toggleSetting
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const mutationRevisionRef = useRef(new Map<string, number>());
  /**
   * Keys the user has changed since this hook mounted.
   *
   * `useTableSettings` has had this guard since 2026-08-28 and this hook did
   * not, so the last of the four auto-change-backs lived here: the panel mounts,
   * the row read goes out, the user taps a switch inside that window, and then
   * the stale answer lands and `setSettings(loaded)` puts it back — writing the
   * old value to the cache and to `ca_ws_mux` too. The database ends up holding
   * what the user asked for while the panel shows the opposite, until reload.
   *
   * The in-flight de-duplication WIDENS that window rather than closing it: a
   * component mounting during a burst shares one promise, so the answer it gets
   * is as old as the first mount.
   */
  const locallyTouchedRef = useRef(new Set<keyof UserTableSettings>());
  /* `durableValueRef` and `pendingWriteCountRef` lived here until 2026-08-29.
     Both existed only to reconstruct the value a failed write should be rolled
     back TO. Nothing rolls back any more, so both had become write-only — the
     shape of dead code that reads like live code. */
  const pendingEchoRef = useRef(new Map<string, string>());

  // ── Load from Supabase on mount ──
  useEffect(() => {
    // A new account's row must not be reconciled against the previous account's
    // live edits.
    locallyTouchedRef.current.clear();
    const cached = readCachedSettings(userId);
    settingsRef.current = cached;
    setSettings(cached);
    setLoading(Boolean(userId));

    if (!userId) {
      setLoading(false);
      return;
    }

    let mounted = true;
    const load = async () => {
      try {
        const request = readUserTableSettingsRowCached(userId);
        const revisionAtRead = settingsReadRevisions.get(request) ?? tableSettingRevision(userId);
        const { data, error } = await request;

        if (error) {
          /* Reported, not just console-warned. A settings read that fails for
             EVERY user — an RLS regression, a dropped column, a revoked grant —
             used to produce zero telemetry and a UI quietly serving defaults.
             Both write paths in this file already report; the read did not. */
          reportError(error, 'useUserTableSettings.Load_failed');
          if (mounted && activeUserIdRef.current === userId) setLoading(false);
          return;
        }

        if (
          (data ||
            Object.keys(DEFAULT_USER_TABLE_SETTINGS).some((key) =>
              readTableSettingIntent(userId, key)
            )) &&
          mounted &&
          activeUserIdRef.current === userId
        ) {
          const row = (data ?? {}) as Record<string, any>;
          const touchedColumns: string[] | null = Array.isArray(row.settings_touched)
            ? (row.settings_touched as string[])
            : Array.isArray(row.touched_columns)
              ? (row.touched_columns as string[])
              : null;
          const rowHasExplicitEnhancedView =
            row.enhanced_view === false ||
            (row.enhanced_view === true &&
              (touchedColumns === null ||
                touchedColumns.includes('enhanced_view') ||
                hasExplicitEnhancedViewLocal(userId)));
          if (rowHasExplicitEnhancedView) {
            markEnhancedViewExplicitLocal(userId);
          }
          const resolvedEnhancedView = rowHasExplicitEnhancedView
            ? Boolean(row.enhanced_view)
            : resolveDefaultEnhancedView();
          const loaded: UserTableSettings = {
            highlight_active_players:
              row.highlight_active_players ?? DEFAULT_USER_TABLE_SETTINGS.highlight_active_players,
            show_avatars: row.show_avatars ?? DEFAULT_USER_TABLE_SETTINGS.show_avatars,
            show_badges: row.show_badges ?? DEFAULT_USER_TABLE_SETTINGS.show_badges,
            cards_pre_sort: row.cards_pre_sort ?? DEFAULT_USER_TABLE_SETTINGS.cards_pre_sort,
            gestures_enabled: row.gestures_enabled ?? DEFAULT_USER_TABLE_SETTINGS.gestures_enabled,
            card_slide: row.card_slide ?? DEFAULT_USER_TABLE_SETTINGS.card_slide,
            card_squeeze: row.card_squeeze ?? DEFAULT_USER_TABLE_SETTINGS.card_squeeze,
            show_stack_in_bb: row.show_stack_in_bb ?? DEFAULT_USER_TABLE_SETTINGS.show_stack_in_bb,
            show_stack_in_bb_tournament:
              row.show_stack_in_bb_tournament ??
              DEFAULT_USER_TABLE_SETTINGS.show_stack_in_bb_tournament,
            confirm_bb_switch:
              row.confirm_bb_switch ?? DEFAULT_USER_TABLE_SETTINGS.confirm_bb_switch,
            auto_time_bank: row.auto_time_bank ?? DEFAULT_USER_TABLE_SETTINGS.auto_time_bank,
            enhanced_view: resolvedEnhancedView,
            voice_message: row.voice_message ?? DEFAULT_USER_TABLE_SETTINGS.voice_message,
            text_message: row.text_message ?? DEFAULT_USER_TABLE_SETTINGS.text_message,
            emoji_enabled: row.emoji_enabled ?? DEFAULT_USER_TABLE_SETTINGS.emoji_enabled,
            blue_buttons_enabled:
              row.blue_buttons_enabled ?? DEFAULT_USER_TABLE_SETTINGS.blue_buttons_enabled,
            skip_animations: row.skip_animations ?? DEFAULT_USER_TABLE_SETTINGS.skip_animations,
            use_alias: row.use_alias ?? DEFAULT_USER_TABLE_SETTINGS.use_alias,
            table_alias: row.table_alias ?? DEFAULT_USER_TABLE_SETTINGS.table_alias,
            multi_auto_switch:
              row.multi_auto_switch ?? DEFAULT_USER_TABLE_SETTINGS.multi_auto_switch,
            multi_action_queue:
              row.multi_action_queue ?? DEFAULT_USER_TABLE_SETTINGS.multi_action_queue,
            multi_desktop_alerts:
              row.multi_desktop_alerts ?? DEFAULT_USER_TABLE_SETTINGS.multi_desktop_alerts,
            multi_shared_socket:
              row.multi_shared_socket ?? DEFAULT_USER_TABLE_SETTINGS.multi_shared_socket,
            rabbit_hunt_button:
              row.rabbit_hunt_button ?? DEFAULT_USER_TABLE_SETTINGS.rabbit_hunt_button,
            auto_rabbit_hunt: row.auto_rabbit_hunt ?? DEFAULT_USER_TABLE_SETTINGS.auto_rabbit_hunt,
            all_in_squeeze: row.all_in_squeeze ?? DEFAULT_USER_TABLE_SETTINGS.all_in_squeeze,
          };
          /* A LIVE EDIT OUTRANKS A STALE READ. Anything the user changed while
             this row was in flight keeps the value they chose — see the note on
             locallyTouchedRef. Without this the answer that was already stale
             when it was asked for silently undid their tap. */
          const reconciled = { ...loaded };
          for (const key of locallyTouchedRef.current) {
            (reconciled as Record<string, unknown>)[key] = settingsRef.current[key];
          }
          for (const key of Object.keys(DEFAULT_USER_TABLE_SETTINGS) as Array<
            keyof UserTableSettings
          >) {
            const pending = readTableSettingIntent(userId, key);
            if (pending) {
              (reconciled as Record<string, unknown>)[key] = pending.value;
              void orderTableSettingWrite(userId, key, () =>
                persistSettingColumn(
                  userId,
                  key,
                  pending.value,
                  () => activeUserIdRef.current === userId,
                  pending.id
                )
              );
            } else if (tableSettingRevision(userId) !== revisionAtRead) {
              (reconciled as Record<string, unknown>)[key] = readCachedSettings(userId)[key];
            }
          }
          settingsRef.current = reconciled;
          setSettings(reconciled);
          // Cache locally for instant loads
          try {
            localStorage.setItem(cacheKeyForUser(userId), JSON.stringify(reconciled));
          } catch {
            /* */
          }
          // Shared-socket BETA: the flag follows the account onto every
          // device - mirror the loaded value so EngineStateClient's next
          // (re)connect sees it here too.
          try {
            localStorage.setItem('ca_ws_mux', reconciled.multi_shared_socket ? '1' : '0');
          } catch {
            /* private mode */
          }
        }
        // If no row exists, defaults are already set — row will be created on first toggle
      } catch (err) {
        /* This is the rejection `fetchUserTableSettingsRow` deliberately
           re-throws so one blip cannot wedge the shared promise. Swallowing it
           to the console meant that re-throw reached nothing that records it. */
        reportError(err, 'useUserTableSettings.Load_threw');
      }
      if (mounted && activeUserIdRef.current === userId) setLoading(false);
    };

    load();
    return () => {
      mounted = false;
    };
  }, [userId]);

  // ── Listen for cross-component SETTINGS_CHANGED events ──
  useEffect(() => {
    const mutationUnsub = masterBus.subscribe('CUSTOMIZATION_MUTATION_STATE', (event) => {
      if (event.payload.kind !== 'user-table-setting') return;
      const prefix = `${userId || ''}:`;
      if (!event.payload.scope.startsWith(prefix)) return;
      const setting = event.payload.scope.slice(prefix.length) as keyof UserTableSettings;
      if (!(setting in DEFAULT_USER_TABLE_SETTINGS)) return;
      if (event.payload.state === 'pending') {
        pendingEchoRef.current.set(event.payload.scope, event.payload.mutationId);
      } else if (pendingEchoRef.current.get(event.payload.scope) === event.payload.mutationId) {
        pendingEchoRef.current.delete(event.payload.scope);
      }
    });
    let riverEvent = 0;
    const unsub = masterBus.subscribe('SETTINGS_CHANGED', (event) => {
      if (event.payload.userId && event.payload.userId !== userId) return;
      const { setting, value } = event.payload;
      if (setting === 'all_in_squeeze') riverEvent++;
      if (event.payload?.origin === originIdRef.current) return;
      if (
        event.payload?.origin?.startsWith('postgres-sync:') &&
        pendingEchoRef.current.has(`${userId || ''}:${setting}`)
      ) {
        return;
      }
      /* `in` walks the prototype chain, so a payload naming 'constructor' or
         'toString' passed this test and wrote a function into settings. The
         sister hook fixed this at useTableSettings.ts:232; it was never
         back-ported here. */
      if (setting && Object.prototype.hasOwnProperty.call(DEFAULT_USER_TABLE_SETTINGS, setting)) {
        /* ═══ A LIVE EDIT OUTRANKS A STALE BROADCAST ════════════════════════
           Dan 2026-08-31: "every time he logs in, Card Slide and Card Squeeze
           are always turned off, even though he keeps changing it."

           The load path has enforced this since 2026-08-28 (see
           locallyTouchedRef) and `useTableSettings` enforces it on its own bus
           path at :725 — "a live edit outranks a stale read". This hook applied
           the guard to the load and NOT to the bus, which is the last of the
           auto-change-backs the note above this file describes.

           It matters more than a one-frame flicker, because of what reads this
           value next. `toggleSetting` computes the next value from
           `settingsRef.current`, not from rendered state. Let a stale broadcast
           put `true` back into that ref while the switch renders OFF, and the
           user's next tap writes `false` — the switch does not move, and the
           default is persisted again. Tap it ten times and it never moves. That
           is the report, exactly. */
        if (
          event.payload?.origin?.startsWith('postgres-sync:') &&
          userId &&
          readTableSettingIntent(userId, setting)
        )
          return;
        const apply = () => {
          /* Derived from the ref and assigned OUTSIDE the updater. React may run
             an updater in a render it then discards (concurrent interruption,
             StrictMode double-invoke); mutating the ref in there can leave it
             holding a value that never became `settings`, and `toggleSetting`
             would then calculate from a value the user never saw. */
          const updated = { ...settingsRef.current, [setting]: value };
          settingsRef.current = updated;
          if (userId) {
            invalidateUserTableSettingsRowCache(userId);
            if (setting === 'enhanced_view') markEnhancedViewExplicitLocal(userId);
          }
          try {
            if (userId) localStorage.setItem(cacheKeyForUser(userId), JSON.stringify(updated));
          } catch {
            /* */
          }
          setSettings(updated);
        };
        if (event.payload?.origin?.startsWith('postgres-sync:')) {
          if (setting === 'all_in_squeeze') {
            if (!userId || event.payload.userId !== userId || typeof value !== 'boolean') return;
            if (locallyTouchedRef.current.has(setting)) {
              if (settingsRef.current.all_in_squeeze === value) return;
              const ticket = riverEvent;
              void confirmedRiverSwitch(event.payload, userId).then((confirmed) => {
                if (
                  ticket !== riverEvent ||
                  activeUserIdRef.current !== userId ||
                  pendingEchoRef.current.has(userId + ':' + setting) ||
                  readTableSettingIntent(userId, setting) ||
                  confirmed !== value
                )
                  return;
                apply();
              });
              return;
            }
            // A live update also outranks an older in-flight mount read.
            locallyTouchedRef.current.add(setting);
          } else if (locallyTouchedRef.current.has(setting as keyof UserTableSettings)) return;
        } else {
          locallyTouchedRef.current.add(setting as keyof UserTableSettings);
        }
        apply();
      }
    });
    // Dual-monitor / pop-out multi-window sync via a single ref-counted
    // BroadcastChannel per tab (user-scoped, zero duplicate same-tab relays).
    const unsubBroadcast = userId
      ? subscribeUserSettingsBroadcast((msg) => {
          if (msg.userId !== userId) return;
          const setting = msg.setting;
          if (setting === 'all_in_squeeze') riverEvent++;
          if (!Object.prototype.hasOwnProperty.call(DEFAULT_USER_TABLE_SETTINGS, setting)) {
            return;
          }
          const key = setting as keyof UserTableSettings;
          if (settingsRef.current[key] === msg.value) return;
          locallyTouchedRef.current.add(key);
          invalidateUserTableSettingsRowCache(userId);
          if (key === 'enhanced_view') markEnhancedViewExplicitLocal(userId);
          const updated = { ...settingsRef.current, [key]: msg.value };
          settingsRef.current = updated;
          try {
            localStorage.setItem(cacheKeyForUser(userId), JSON.stringify(updated));
            if (key === 'multi_shared_socket') {
              localStorage.setItem('ca_ws_mux', msg.value ? '1' : '0');
            } else if (key === 'show_stack_in_bb') {
              localStorage.setItem(STORAGE_KEYS.SHOW_STACK_BB, String(Boolean(msg.value)));
            }
          } catch {
            /* */
          }
          setSettings(updated);
        })
      : () => {};
    return () => {
      riverEvent++;
      mutationUnsub();
      unsub();
      unsubBroadcast();
    };
  }, [userId]);

  // ── Toggle a single setting ──
  const toggleSetting = useCallback(
    async (key: keyof UserTableSettings) => {
      if (!userId) return;

      // Advance the ref synchronously. React state may not commit between two
      // fast taps; reading a render-stale ref made both taps calculate the same
      // value instead of toggling twice.
      const previousValue = Boolean(settingsRef.current[key]);
      const newValue = !previousValue;
      const mutationScope = `${userId}:${String(key)}`;
      const revision = (mutationRevisionRef.current.get(mutationScope) ?? 0) + 1;
      const mutationId = `${mutationScope}:${revision}`;
      mutationRevisionRef.current.set(mutationScope, revision);
      locallyTouchedRef.current.add(key);
      invalidateUserTableSettingsRowCache(userId);
      if (key === 'enhanced_view') markEnhancedViewExplicitLocal(userId);

      // Optimistic update
      const optimistic = { ...settingsRef.current, [key]: newValue };
      settingsRef.current = optimistic;
      setSettings(optimistic);
      try {
        localStorage.setItem(cacheKeyForUser(userId), JSON.stringify(optimistic));
      } catch {
        /* */
      }

      masterBus.emit('CUSTOMIZATION_MUTATION_STATE', {
        kind: 'user-table-setting',
        scope: mutationScope,
        mutationId,
        state: 'pending',
      });

      // Broadcast for cross-component & cross-window sync
      masterBus.emit('SETTINGS_CHANGED', {
        setting: key,
        value: newValue,
        userId,
        origin: originIdRef.current,
      });
      postUserSettingsBroadcast(userId, String(key), newValue);

      // Desktop alerts (2026-08-21): the toggle tap IS the user gesture -
      // this is the one place the app may ask for Notification permission.
      // Denied permission leaves the setting on; the alert path re-checks
      // Notification.permission before posting, so it simply stays quiet.
      if (key === 'multi_desktop_alerts' && newValue) {
        try {
          if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
            void Notification.requestPermission();
          }
        } catch {
          /* some webviews throw on access */
        }
      }

      // Shared socket BETA (2026-08-21): EngineStateClient reads the
      // localStorage flag at (re)connect time, so mirroring here makes the
      // toggle take effect on the next reconnect without a reload.
      if (key === 'multi_shared_socket') {
        try {
          localStorage.setItem('ca_ws_mux', newValue ? '1' : '0');
        } catch {
          /* private mode */
        }
      }

      // Backward compat: sync show_stack_in_bb to old localStorage key used by HamburgerMenu
      if (key === 'show_stack_in_bb') {
        try {
          localStorage.setItem(STORAGE_KEYS.SHOW_STACK_BB, String(newValue));
        } catch {
          /* */
        }
      }

      // Persist in tap order. A slower first request must not finish after the
      // second and become the durable value. Register synchronously in the
      // shared queue: waiting on a hook-local tail first lets a newer gesture
      // from another mounted control overtake this one.
      const intentId = beginTableSettingIntent(
        userId,
        mutationScope.slice(userId.length + 1),
        optimistic[mutationScope.slice(userId.length + 1) as keyof UserTableSettings]
      );
      const task = orderTableSettingWrite(userId, mutationScope.slice(userId.length + 1), () =>
        persistSettingColumn(
          userId,
          String(key),
          newValue,
          () =>
            activeUserIdRef.current === userId &&
            mutationRevisionRef.current.get(mutationScope) === revision,
          intentId
        )
      );
      const outcome = await task;

      // A superseded write is not a failure and not a save. The newer tap owns
      // the column and emits its own terminal state; saying anything here would
      // either double-count it or contradict it.
      if (outcome.status === 'superseded') return;

      if (outcome.status === 'failed') {
        reportError(outcome.error, 'useUserTableSettings.Save_failed');
        // THE VALUE STAYS. See the long note above persistSettingColumn.
        if (activeUserIdRef.current === userId) announceSaveFailure();
        masterBus.emit('CUSTOMIZATION_MUTATION_STATE', {
          kind: 'user-table-setting',
          scope: mutationScope,
          mutationId,
          state: 'save-failed',
        });
        return;
      }

      masterBus.emit('CUSTOMIZATION_MUTATION_STATE', {
        kind: 'user-table-setting',
        scope: mutationScope,
        mutationId,
        state: 'confirmed',
      });
    },
    [userId]
  );

  // ── Set a string setting (for table_alias) ──
  const setAlias = useCallback(
    async (alias: string) => {
      if (!userId) return;

      const mutationScope = `${userId}:table_alias`;
      const revision = (mutationRevisionRef.current.get(mutationScope) ?? 0) + 1;
      const mutationId = `${mutationScope}:${revision}`;
      mutationRevisionRef.current.set(mutationScope, revision);
      locallyTouchedRef.current.add('table_alias');
      invalidateUserTableSettingsRowCache(userId);

      masterBus.emit('CUSTOMIZATION_MUTATION_STATE', {
        kind: 'user-table-setting',
        scope: mutationScope,
        mutationId,
        state: 'pending',
      });

      // Optimistic update
      const optimistic = { ...settingsRef.current, table_alias: alias };
      settingsRef.current = optimistic;
      setSettings(optimistic);
      try {
        localStorage.setItem(cacheKeyForUser(userId), JSON.stringify(optimistic));
      } catch {
        /* */
      }

      // Broadcast for cross-component & cross-window sync
      masterBus.emit('SETTINGS_CHANGED', {
        setting: 'table_alias',
        value: alias,
        userId,
        origin: originIdRef.current,
      });
      postUserSettingsBroadcast(userId, 'table_alias', alias);

      const intentId = beginTableSettingIntent(
        userId,
        mutationScope.slice(userId.length + 1),
        optimistic[mutationScope.slice(userId.length + 1) as keyof UserTableSettings]
      );
      const task = orderTableSettingWrite(userId, mutationScope.slice(userId.length + 1), () =>
        persistSettingColumn(
          userId,
          'table_alias',
          alias,
          () =>
            activeUserIdRef.current === userId &&
            mutationRevisionRef.current.get(mutationScope) === revision,
          intentId
        )
      );
      const outcome = await task;

      if (outcome.status === 'superseded') return;

      if (outcome.status === 'failed') {
        reportError(outcome.error, 'useUserTableSettings.Alias_save_failed');
        // THE ALIAS STAYS. Retyping a name because one request was dropped is
        // the same regression as a switch flipping itself back.
        if (activeUserIdRef.current === userId) announceSaveFailure();
        masterBus.emit('CUSTOMIZATION_MUTATION_STATE', {
          kind: 'user-table-setting',
          scope: mutationScope,
          mutationId,
          state: 'save-failed',
        });
        return;
      }

      masterBus.emit('CUSTOMIZATION_MUTATION_STATE', {
        kind: 'user-table-setting',
        scope: mutationScope,
        mutationId,
        state: 'confirmed',
      });
    },
    [userId]
  );

  return { settings, loading, toggleSetting, setAlias };
}
