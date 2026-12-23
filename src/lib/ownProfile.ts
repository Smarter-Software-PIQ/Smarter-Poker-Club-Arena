/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  A PROFILE SHOWS STRANGERS ONLY WHAT THE TABLE NEEDS (ruling 25)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Decided by Claude on Dan's delegation of 2026-09-30 ("these are all for you
 * to decide not me ... FIX AND FINISH ALL OF THESE"), docs/DIAMOND-RULINGS.md
 * ruling 25: a stranger sees only what playing with you needs - display name,
 * username, avatar, player number and public statistics. Anything that
 * reveals a person's money, real identity or whereabouts is readable only by
 * that person and by platform staff.
 *
 * So `authenticated` holds no SELECT on the columns below
 * (migration 20260930234500), and Postgres refuses a WHOLE statement that
 * names one of them - in the select list, in a filter, in an order, or in an
 * upsert (ON CONFLICT DO UPDATE reads the column it sets) - with 42501. That
 * includes the owner's own row: a column grant is not per row. Three doors
 * replace the reads (migration 20260930234000):
 *
 *   ownProfile(id)          the signed-in player's own row, every column,
 *                           through get_my_full_profile() (the caller's row
 *                           and nothing else). Filtered by id, so a caller
 *                           that passes somebody else's id gets no row
 *                           rather than their own.
 *   readPresence(ids)       who is online now, a boolean per account, through
 *                           fn_profile_presence() - never the heartbeat.
 *   (staff)                 get_full_profiles_for_staff(ids), platform staff
 *                           only. Nothing in the Club Arena needs it today.
 *
 * Writes are unchanged: UPDATE on these columns is still granted, so the
 * owner edits their own row with `.update(...).eq('id', id)` as before.
 */
import { masterBus } from '../core/MasterBus';
import * as authUtilsMod from './authUtils';
import { supabase } from './supabase';

let storeUserIdReader: (() => string | null) | null = null;

export function registerOwnProfileStoreUserIdReader(reader: () => string | null): void {
  storeUserIdReader = reader;
}

/**
 * True when `userId` matches the signed-in account in `useUserStore` (when
 * registered) or the local auth session in `authUtils`. Fails closed (`false`)
 * for guests, strangers, or signed-out sessions without statically importing
 * Zustand stores into `ownProfile.ts`.
 */
export function isOwnAuthenticatedUser(userId: string | null | undefined): boolean {
  if (!userId || userId === 'guest') return false;
  const globalReader = (
    globalThis as { __caOwnProfileUserIdReader?: (() => string | null) | undefined }
  ).__caOwnProfileUserIdReader;
  const activeReader = storeUserIdReader ?? globalReader ?? null;
  const storeUid = typeof activeReader === 'function' ? activeReader() : null;
  if (storeUid) return storeUid === userId;
  const readSessionFn =
    'readLocalSession' in authUtilsMod ? authUtilsMod.readLocalSession : undefined;
  const sessionUid = typeof readSessionFn === 'function' ? (readSessionFn()?.userId ?? null) : null;
  return Boolean(sessionUid && sessionUid === userId);
}

/** The columns of public.profiles only their owner and platform staff read. */
export const PRIVATE_PROFILE_COLUMNS = [
  'diamonds',
  'diamond_balance',
  'diamond_multiplier',
  'first_name',
  'last_name',
  'full_name',
  'birth_year',
  'city',
  'state',
  'country',
  'last_seen',
  'last_login',
  'last_login_date',
  'last_active',
  'updated_at',
  'referred_by',
  'poker_near_me_preferences',
] as const;

export const OWN_PROFILE_CACHE_TTL_MS = 2_000;
export const OWN_PROFILE_FRESH_COALESCE_MS = 50;
const OWN_PROFILE_CACHE_MAX_USERS = 16;

export interface OwnProfileOptions {
  /** Force an uncached PostgREST read after an explicit server invalidation signal. */
  fresh?: boolean;
}

const CANONICAL_SOURCE_COLUMNS = [
  'id',
  'username',
  'display_name',
  'alias',
  'display_name_preference',
  'use_real_name',
  'first_name',
  'last_name',
  'full_name',
  'avatar_url',
  'arena_avatar_url',
  'use_avatar_as_profile_pic',
  'equipped_frame',
  'equipped_aura',
  'tier',
  'is_vip',
  'vip_tier',
  'vip_expires_at',
  'created_at',
  'player_number',
  'diamonds',
  'login_streak',
  'streak_days',
  'level',
  'total_hands_played',
  'bio',
  'player_tags',
  'settings',
  'role',
  'is_admin',
  'phone_verified',
  'sounds_enabled',
  'vibrations_enabled',
  'club_arena_tos_accepted_at',
  'club_arena_tos_revision',
  'status',
] as const;

const CANONICAL_SOURCE_COLUMN_SET = new Set<string>(CANONICAL_SOURCE_COLUMNS);

const CANONICAL_OWN_PROFILE_SELECT = [
  ...CANONICAL_SOURCE_COLUMNS,
  'profile_theme:settings->theme',
  'achievement_notifications:settings->achievementNotifications',
  'settlement_alerts:settings->settlementAlerts',
].join(',');

interface SelectSpec {
  alias: string;
  sourceCol: string;
  jsonOp?: '->' | '->>';
  jsonKey?: string;
}

interface CachedOwnProfileEntry {
  row: Record<string, unknown>;
  fetchedAt: number;
  generation: number;
}

interface InFlightOwnProfileEntry {
  promise: Promise<{ data: Record<string, unknown> | null; error: unknown }>;
  controller: AbortController;
  waiters: Set<symbol>;
  startedAt: number;
  isFresh: boolean;
  generation: number;
}

interface RpcScopeState {
  generation: number;
  cache: Map<string, CachedOwnProfileEntry>;
  inFlight: Map<string, InFlightOwnProfileEntry>;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
const rpcScopes = new WeakMap<Function, RpcScopeState>();
const activeScopes = new Set<RpcScopeState>();

const INVALIDATING_BUS_EVENTS = new Set<string>([
  'AUTH_STATE_CHANGED',
  'PROFILE_UPDATED',
  'PLAYER_APPEARANCE_CHANGED',
  'USER_PROFILE_LOADED',
  'UI_THEME_CHANGED',
  'BALANCE_UPDATED',
  'WALLET_REFRESHED',
  'DIAMOND_BALANCE_CHANGED',
  'DIAMOND_SPENT',
  'DIAMONDS_UPDATED',
  'VIP_STATUS_CHANGED',
  'ENTITLEMENTS_CHANGED',
  'SETTINGS_UPDATED',
  'SETTINGS_CHANGED',
  'DAILY_REWARD_CLAIMED',
  'MISSION_CLAIMED',
  'WHEEL_SPIN_RESULT',
]);

function getRpcScope(rpcFn: unknown): RpcScopeState | null {
  if (typeof rpcFn !== 'function') return null;
  let scope = rpcScopes.get(rpcFn);
  if (!scope) {
    scope = {
      generation: 0,
      cache: new Map(),
      inFlight: new Map(),
    };
    rpcScopes.set(rpcFn, scope);
    activeScopes.add(scope);
  }
  return scope;
}

/**
 * Synchronously evict cached ownProfile rows (for a specific userId or all users)
 * and bump generation so any pre-mutation in-flight response cannot populate the L1 cache.
 */
export function invalidateOwnProfileCache(userId?: string): void {
  for (const scope of activeScopes) {
    scope.generation += 1;
    if (userId) {
      scope.cache.delete(userId);
      scope.inFlight.delete(userId);
    } else {
      scope.cache.clear();
      scope.inFlight.clear();
    }
  }
}

const onMasterBusEvent = (entry: { type: string; payload?: unknown }): void => {
  if (!entry || !INVALIDATING_BUS_EVENTS.has(entry.type)) return;
  const payload = (entry.payload ?? null) as { userId?: unknown; source?: unknown } | null;
  // ProfileAccountSync announces the boot row it just read with source 'profile-account';
  // ignore that non-mutation echo so sibling boot readers still share the fresh cache.
  if (
    payload?.source === 'profile-account' &&
    (entry.type === 'SETTINGS_UPDATED' ||
      entry.type === 'DIAMOND_BALANCE_CHANGED' ||
      entry.type === 'PROFILE_UPDATED')
  ) {
    return;
  }
  if (entry.type === 'AUTH_STATE_CHANGED') {
    invalidateOwnProfileCache();
    return;
  }
  if (typeof payload?.userId === 'string' && payload.userId.length > 0) {
    invalidateOwnProfileCache(payload.userId);
  } else {
    invalidateOwnProfileCache();
  }
};

function hasLiveMasterBusInvalidation(): boolean {
  const onEventFn = (masterBus as unknown as { onEvent?: unknown })?.onEvent;
  if (typeof onEventFn !== 'function' || 'mock' in onEventFn) return false;
  // MasterBusCore stores onEvent callbacks in a Set, so registering the stable
  // module handler is O(1) idempotent and automatically recovers after masterBus.reset().
  masterBus.onEvent(onMasterBusEvent);
  return true;
}

const SELECT_TOKEN_RE =
  /^([a-zA-Z_][a-zA-Z0-9_]*)(?::([a-zA-Z_][a-zA-Z0-9_]*))?(?:(->>?)([a-zA-Z_][a-zA-Z0-9_]*))?$/;

function parseSelectSpecs(columns: string | undefined): SelectSpec[] | null {
  if (!columns || typeof columns !== 'string') return null;
  const trimmed = columns.trim();
  if (!trimmed || trimmed.includes('*') || trimmed.includes('(')) return null;
  const parts = trimmed.split(',');
  const specs: SelectSpec[] = [];
  for (const part of parts) {
    const token = part.trim();
    if (!token) return null;
    const match = SELECT_TOKEN_RE.exec(token);
    if (!match) return null;
    const [, first, second, jsonOp, jsonKey] = match;
    const alias = jsonKey && second === undefined ? jsonKey : first;
    const sourceCol = second ?? first;
    if (!CANONICAL_SOURCE_COLUMN_SET.has(sourceCol)) return null;
    specs.push({
      alias,
      sourceCol,
      jsonOp: jsonOp as '->' | '->>' | undefined,
      jsonKey,
    });
  }
  return specs.length > 0 ? specs : null;
}

function projectOwnProfileRow(
  rawRow: Record<string, unknown>,
  specs: readonly SelectSpec[]
): Record<string, unknown> {
  const projected: Record<string, unknown> = {};
  for (const spec of specs) {
    if (spec.jsonKey) {
      if (spec.sourceCol in rawRow) {
        const container = rawRow[spec.sourceCol];
        const nested =
          container && typeof container === 'object' && !Array.isArray(container)
            ? (container as Record<string, unknown>)[spec.jsonKey]
            : undefined;
        projected[spec.alias] =
          nested === undefined
            ? null
            : spec.jsonOp === '->>' && nested !== null
              ? String(nested)
              : nested;
      } else if (spec.alias in rawRow && spec.alias !== spec.sourceCol) {
        const val = rawRow[spec.alias];
        projected[spec.alias] =
          val === undefined ? null : spec.jsonOp === '->>' && val !== null ? String(val) : val;
      } else {
        projected[spec.alias] = null;
      }
    } else if (spec.sourceCol in rawRow) {
      projected[spec.alias] = rawRow[spec.sourceCol];
    } else if (spec.alias in rawRow) {
      projected[spec.alias] = rawRow[spec.alias];
    } else {
      projected[spec.alias] = null;
    }
  }
  return projected;
}

function abortReasonOf(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
}

function nativeOwnProfileDoor(userId: string) {
  return supabase.rpc('get_my_full_profile').eq('id', userId);
}

function fromProfilesDoor(userId: string): ReturnType<typeof nativeOwnProfileDoor> {
  const fromFn = (supabase as unknown as { from?: (table: string) => any })?.from;
  if (typeof fromFn !== 'function') {
    return nativeOwnProfileDoor(userId);
  }
  const table = fromFn.call(supabase, 'profiles');
  if (table && typeof table.eq === 'function') {
    return table.eq('id', userId);
  }
  return {
    select(columns?: string) {
      const selected = table.select(columns);
      return selected && typeof selected.eq === 'function' ? selected.eq('id', userId) : selected;
    },
  } as unknown as ReturnType<typeof nativeOwnProfileDoor>;
}

function rawOwnProfileDoor(userId: string): ReturnType<typeof nativeOwnProfileDoor> {
  const rpcFn = (supabase as unknown as { rpc?: (fn: string) => any })?.rpc;
  const fromFn = (supabase as unknown as { from?: (table: string) => any })?.from;
  if (typeof rpcFn !== 'function') {
    if (typeof fromFn === 'function') {
      return fromProfilesDoor(userId);
    }
    return nativeOwnProfileDoor(userId);
  }
  const rpcResult = rpcFn.call(supabase, 'get_my_full_profile');
  if (rpcResult && typeof rpcResult.eq === 'function') {
    return rpcResult.eq('id', userId);
  }
  if (typeof fromFn === 'function') {
    return fromProfilesDoor(userId);
  }
  return rpcResult as ReturnType<typeof nativeOwnProfileDoor>;
}

function writeScopeCache(
  scope: RpcScopeState,
  userId: string,
  row: Record<string, unknown>,
  generationAtStart: number
): void {
  if (scope.generation !== generationAtStart) return;
  const fetchedAt = Date.now();
  const existing = scope.cache.get(userId);
  if (
    existing &&
    (existing.generation > generationAtStart ||
      (existing.generation === generationAtStart && existing.fetchedAt > fetchedAt))
  ) {
    return;
  }
  scope.cache.set(userId, { row, fetchedAt, generation: generationAtStart });
  if (scope.cache.size > OWN_PROFILE_CACHE_MAX_USERS) {
    const oldestKey = scope.cache.keys().next().value;
    if (oldestKey !== undefined) scope.cache.delete(oldestKey);
  }
}

function executeCoalescedOwnProfileRead(
  scope: RpcScopeState,
  userId: string,
  specs: readonly SelectSpec[],
  callerSignal: AbortSignal | null,
  isFresh = false
): Promise<{ data: Record<string, unknown> | null; error: unknown }> {
  if (callerSignal?.aborted) {
    return Promise.reject(abortReasonOf(callerSignal));
  }

  const now = Date.now();
  if (isFresh) {
    scope.cache.delete(userId);
  } else {
    const cached = scope.cache.get(userId);
    if (cached && now >= cached.fetchedAt && now - cached.fetchedAt < OWN_PROFILE_CACHE_TTL_MS) {
      return Promise.resolve({
        data: projectOwnProfileRow(cached.row, specs),
        error: null,
      });
    }
  }

  let entry = scope.inFlight.get(userId);
  if (entry && isFresh) {
    const reusableFresh =
      entry.isFresh &&
      entry.generation === scope.generation &&
      now >= entry.startedAt &&
      now - entry.startedAt <= OWN_PROFILE_FRESH_COALESCE_MS;
    if (!reusableFresh) {
      scope.inFlight.delete(userId);
      entry = undefined;
    }
  }
  if (!entry) {
    if (isFresh) {
      scope.generation += 1;
    }
    const controller = new AbortController();
    const generationAtStart = scope.generation;
    const waiters = new Set<symbol>();

    let query: any = rawOwnProfileDoor(userId).select(CANONICAL_OWN_PROFILE_SELECT);
    if (typeof query?.abortSignal === 'function') {
      query = query.abortSignal(controller.signal);
    }

    const promise = Promise.resolve(query.maybeSingle()).then((res: any) => {
      const error = res?.error ?? null;
      const data =
        !error && res?.data && typeof res.data === 'object' && !Array.isArray(res.data)
          ? (res.data as Record<string, unknown>)
          : null;
      if (!error && data) {
        writeScopeCache(scope, userId, data, generationAtStart);
      }
      return { data, error };
    });

    const created: InFlightOwnProfileEntry = {
      promise,
      controller,
      waiters,
      startedAt: now,
      isFresh,
      generation: generationAtStart,
    };
    entry = created;
    scope.inFlight.set(userId, created);

    void promise
      .finally(() => {
        if (scope.inFlight.get(userId) === created) {
          scope.inFlight.delete(userId);
        }
      })
      .catch(() => {
        /* Handled per waiter below. */
      });
  }

  const activeEntry = entry;
  const waiterId = Symbol('ownProfileWaiter');
  activeEntry.waiters.add(waiterId);

  return new Promise((resolve, reject) => {
    let settled = false;
    const onCallerAbort = () => {
      if (settled) return;
      settled = true;
      activeEntry.waiters.delete(waiterId);
      if (activeEntry.waiters.size === 0) {
        if (scope.inFlight.get(userId) === activeEntry) {
          scope.inFlight.delete(userId);
        }
        activeEntry.controller.abort();
      }
      reject(abortReasonOf(callerSignal!));
    };

    if (callerSignal) {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }

    activeEntry.promise.then(
      (res) => {
        if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
        if (settled) return;
        settled = true;
        activeEntry.waiters.delete(waiterId);
        if (res.error || !res.data) {
          resolve({ data: null, error: res.error });
          return;
        }
        resolve({
          data: projectOwnProfileRow(res.data, specs),
          error: null,
        });
      },
      (err) => {
        if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
        if (settled) return;
        settled = true;
        activeEntry.waiters.delete(waiterId);
        reject(err);
      }
    );
  });
}

/**
 * Synchronous-first lookup of a public-column self-read from the `2,000 ms`
 * `ownProfile` L1 cache or active in-flight `get_my_full_profile` RPC.
 * Returns `null` synchronously when cold / non-owner / unmocked so callers
 * invoke `supabase.from('profiles')` on the exact same synchronous tick without
 * introducing an extra microtask boundary; returns `{ data, error: null }`
 * synchronously on warm L1 hit; returns a `Promise` only when coalescing onto
 * an active in-flight `get_my_full_profile` RPC or rejecting an aborted signal.
 */
export function peekCachedOrInFlightOwnProfile<T = Record<string, unknown>>(
  userId: string,
  columns: string,
  callerSignal?: AbortSignal | null
): { data: T; error: null } | Promise<{ data: T; error: null } | null> | null {
  if (callerSignal?.aborted) {
    return Promise.reject(abortReasonOf(callerSignal));
  }
  if (!userId || !isOwnAuthenticatedUser(userId)) {
    return null;
  }
  const specs = parseSelectSpecs(columns);
  if (!specs) return null;
  const rpcFn = (supabase as unknown as { rpc?: unknown })?.rpc;
  const scope = hasLiveMasterBusInvalidation() ? getRpcScope(rpcFn) : null;
  if (!scope) return null;

  const now = Date.now();
  const cached = scope.cache.get(userId);
  if (cached && now >= cached.fetchedAt && now - cached.fetchedAt < OWN_PROFILE_CACHE_TTL_MS) {
    return {
      data: projectOwnProfileRow(cached.row, specs) as T,
      error: null,
    };
  }

  const activeEntry = scope.inFlight.get(userId);
  if (!activeEntry) {
    return null;
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const onCallerAbort = () => {
      if (settled) return;
      settled = true;
      reject(abortReasonOf(callerSignal!));
    };
    if (callerSignal) {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
    activeEntry.promise.then(
      (res) => {
        if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
        if (settled) return;
        settled = true;
        if (res.error || !res.data) {
          resolve(null);
          return;
        }
        resolve({
          data: projectOwnProfileRow(res.data, specs) as T,
          error: null,
        });
      },
      () => {
        if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
        if (settled) return;
        settled = true;
        resolve(null);
      }
    );
  });
}

/**
 * Serve a public-column self-read from the `2,000 ms` `ownProfile` L1 cache or
 * coalesce onto an already in-flight `get_my_full_profile` RPC when `userId` is
 * the signed-in owner. Returns `null` when cold, for other users, or when an
 * isolated browser fixture does not mock `get_my_full_profile` (returning null
 * or an error), allowing callers to fall through cleanly to their standard
 * `supabase.from('profiles')` table query.
 */
export function readCachedOrInFlightOwnProfile<T = Record<string, unknown>>(
  userId: string,
  columns: string,
  callerSignal?: AbortSignal | null
): Promise<{ data: T; error: null } | null> {
  const res = peekCachedOrInFlightOwnProfile<T>(userId, columns, callerSignal);
  return res instanceof Promise ? res : Promise.resolve(res);
}

/** The owner door: the signed-in player's own profile row, filtered by id. */
export function ownProfile(
  userId: string,
  options?: OwnProfileOptions
): ReturnType<typeof rawOwnProfileDoor> {
  if (!userId) {
    return rawOwnProfileDoor(userId);
  }
  const isFresh = options?.fresh === true;
  const rpcFn = (supabase as unknown as { rpc?: unknown })?.rpc;
  const scope = hasLiveMasterBusInvalidation() ? getRpcScope(rpcFn) : null;
  if (!scope) {
    if (isFresh) invalidateOwnProfileCache(userId);
    return rawOwnProfileDoor(userId);
  }
  if (isFresh) {
    scope.cache.delete(userId);
    const existing = scope.inFlight.get(userId);
    if (existing) {
      const now = Date.now();
      const reusableFresh =
        existing.isFresh &&
        existing.generation === scope.generation &&
        now >= existing.startedAt &&
        now - existing.startedAt <= OWN_PROFILE_FRESH_COALESCE_MS;
      if (!reusableFresh) {
        scope.generation += 1;
        scope.inFlight.delete(userId);
      }
    }
  }

  const buildChain = (columns: string | undefined, signal: AbortSignal | null): any => {
    const specs = columns !== undefined ? parseSelectSpecs(columns) : null;
    const fallback = () => {
      let q: any = rawOwnProfileDoor(userId);
      if (columns !== undefined) q = q.select(columns);
      if (signal && typeof q?.abortSignal === 'function') q = q.abortSignal(signal);
      return q;
    };
    return {
      select(nextColumns?: string) {
        return buildChain(nextColumns ?? '*', signal);
      },
      abortSignal(nextSignal: AbortSignal) {
        return buildChain(columns, nextSignal);
      },
      maybeSingle() {
        if (!specs) return fallback().maybeSingle();
        return executeCoalescedOwnProfileRead(scope, userId, specs, signal, isFresh);
      },
      single() {
        return fallback().single(); // single-allow: delegates caller's explicit .single() builder method unchanged
      },
      then(onfulfilled?: (value: unknown) => unknown, onrejected?: (reason: unknown) => unknown) {
        return fallback().then(onfulfilled, onrejected);
      },
    };
  };

  return buildChain(undefined, null) as ReturnType<typeof rawOwnProfileDoor>;
}

/**
 * Who of these accounts is online now: the persisted flag counted only while
 * its heartbeat is under five minutes old (SOCIAL_PRESENCE_FRESH_MS). An
 * account that cannot be read is simply absent from the map, which callers
 * treat as offline - the honest default.
 */
export async function readPresence(userIds: readonly string[]): Promise<Map<string, boolean>> {
  const online = new Map<string, boolean>();
  const ids = [...new Set(userIds.filter(Boolean))];
  for (let i = 0; i < ids.length; i += 500) {
    const { data, error } = await supabase.rpc('fn_profile_presence', {
      p_user_ids: ids.slice(i, i + 500),
    });
    if (error) throw error;
    for (const row of (data || []) as { user_id: string; is_online: boolean }[]) {
      online.set(row.user_id, row.is_online === true);
    }
  }
  return online;
}
