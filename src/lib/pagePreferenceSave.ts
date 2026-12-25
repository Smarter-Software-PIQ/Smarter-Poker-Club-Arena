/**
 * PAGE PREFERENCE SAVE - one revision-checked write for every
 * user_page_preferences value (usePlayerPreference, the roster workspace).
 *
 * Browsers can no longer write the table directly (migration 20261105183133);
 * fn_save_page_preferences applies a value only against the revision it was
 * chosen from, so a stale tab or a late replay cannot overwrite a newer choice
 * made on another device. See src/lib/preferenceSync.ts for the shared rules.
 */
import {
  callPreferenceRpc,
  noteOwn,
  noteRevisions,
  readAck,
  readOwn,
  registerRetry,
  sameValue,
  setSaveStatus,
  type FieldResult,
} from './preferenceSync';
import { confirmTableSettingIntent, readTableSettingIntent } from './tableSettingIntents';
import { useUserStore } from '../stores/useUserStore';
import { reportError } from '../utils/errorReporter';

export const PAGE_SCOPE = 'page';
export const USER_PAGE_PREFERENCE_TTL_MS = 15_000;
export const USER_PAGE_PREFERENCE_MAX_ENTRIES = 512;

export type PagePreferenceRow = { value: unknown; revision?: unknown } | null;
export type PagePreferenceReadResult = { data: PagePreferenceRow; error: unknown };

interface CachedPagePreferenceEntry {
  owner: string;
  key: string;
  row: PagePreferenceRow;
  expiresAt: number;
  ackRevision: number | null;
}

interface InFlightPagePreferenceRead {
  owner: string;
  key: string;
  promise: Promise<PagePreferenceReadResult>;
}

const PLAYER_PREFERENCE_STORAGE_PREFIX = 'ca_player_preference:';
const PLAYER_PREFERENCE_CHANGED_EVENT = 'ca-player-preference-changed';
const TABLE_SETTING_INTENT_PREFIX = 'ca_table_setting_intent:';
const PREF_ACK_PREFIX = 'ca_pref_ack:';
const PREF_OWN_PREFIX = 'ca_pref_own:';
const ROSTER_WORKSPACE_STORAGE_PREFIX = 'roster_workspace_v1_';

const pagePreferenceCache = new Map<string, CachedPagePreferenceEntry>();
const pagePreferenceInFlight = new Map<string, InFlightPagePreferenceRead>();
let syncListenersInstalled = false;

function preferenceEntryKey(owner: string, key: string): string {
  return JSON.stringify([owner, key]);
}

function clonePreferenceValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      /* Fall back to structural copy below. */
    }
  }
  if (Array.isArray(value)) return value.map((item) => clonePreferenceValue(item)) as unknown as T;
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    copy[k] = clonePreferenceValue(v);
  }
  return copy as T;
}

function clonePreferenceRow(row: PagePreferenceRow | undefined): PagePreferenceRow {
  if (!row) return null;
  return 'revision' in row && row.revision !== undefined
    ? { value: clonePreferenceValue(row.value), revision: row.revision }
    : { value: clonePreferenceValue(row.value) };
}

export function invalidateUserPagePreferenceCache(userId?: string, preferenceKey?: string): void {
  if (userId !== undefined && preferenceKey !== undefined) {
    const entryKey = preferenceEntryKey(userId, preferenceKey);
    pagePreferenceCache.delete(entryKey);
    pagePreferenceInFlight.delete(entryKey);
    return;
  }
  if (userId !== undefined) {
    for (const [entryKey, entry] of pagePreferenceCache.entries()) {
      if (entry.owner === userId) pagePreferenceCache.delete(entryKey);
    }
    for (const [entryKey, entry] of pagePreferenceInFlight.entries()) {
      if (entry.owner === userId) pagePreferenceInFlight.delete(entryKey);
    }
    return;
  }
  pagePreferenceCache.clear();
  pagePreferenceInFlight.clear();
}

export function clearUserPagePreferenceCacheForTests(): void {
  pagePreferenceCache.clear();
  pagePreferenceInFlight.clear();
}

function ensurePagePreferenceCacheSyncListeners(): void {
  if (syncListenersInstalled) return;
  syncListenersInstalled = true;

  let observedUserId: string | null = useUserStore.getState().user?.id ?? null;
  useUserStore.subscribe((state) => {
    const nextUserId = state.user?.id ?? null;
    if (nextUserId !== observedUserId) {
      const previousUserId = observedUserId;
      observedUserId = nextUserId;
      if (previousUserId) invalidateUserPagePreferenceCache(previousUserId);
      if (nextUserId) invalidateUserPagePreferenceCache(nextUserId);
      else invalidateUserPagePreferenceCache();
    }
  });

  if (typeof window === 'undefined') return;

  window.addEventListener('storage', (event: StorageEvent) => {
    const storageKey = event.key;
    if (!storageKey) {
      invalidateUserPagePreferenceCache();
      return;
    }
    if (storageKey.startsWith(PLAYER_PREFERENCE_STORAGE_PREFIX)) {
      const rest = storageKey.slice(PLAYER_PREFERENCE_STORAGE_PREFIX.length);
      const sep = rest.indexOf(':');
      if (sep > 0) {
        invalidateUserPagePreferenceCache(rest.slice(0, sep), rest.slice(sep + 1));
      } else {
        invalidateUserPagePreferenceCache();
      }
      return;
    }
    if (storageKey.startsWith(TABLE_SETTING_INTENT_PREFIX)) {
      const rest = storageKey.slice(TABLE_SETTING_INTENT_PREFIX.length);
      const pageIdx = rest.indexOf(':page:');
      if (pageIdx > 0) {
        invalidateUserPagePreferenceCache(rest.slice(0, pageIdx), rest.slice(pageIdx + 6));
      } else {
        invalidateUserPagePreferenceCache();
      }
      return;
    }
    if (storageKey.startsWith(PREF_ACK_PREFIX) || storageKey.startsWith(PREF_OWN_PREFIX)) {
      const prefix = storageKey.startsWith(PREF_ACK_PREFIX) ? PREF_ACK_PREFIX : PREF_OWN_PREFIX;
      const rest = storageKey.slice(prefix.length);
      const sep = rest.lastIndexOf(':page');
      if (sep > 0) invalidateUserPagePreferenceCache(rest.slice(0, sep));
      else invalidateUserPagePreferenceCache();
      return;
    }
    if (storageKey.startsWith(ROSTER_WORKSPACE_STORAGE_PREFIX)) {
      invalidateUserPagePreferenceCache();
    }
  });

  window.addEventListener(PLAYER_PREFERENCE_CHANGED_EVENT, (event: Event) => {
    const detail = (event as CustomEvent<{ owner?: unknown; name?: unknown; value?: unknown }>)
      .detail;
    if (typeof detail?.owner !== 'string' || typeof detail?.name !== 'string') {
      invalidateUserPagePreferenceCache();
      return;
    }
    const cached = pagePreferenceCache.get(preferenceEntryKey(detail.owner, detail.name));
    if (cached && cached.row && sameValue(cached.row.value, detail.value)) {
      return;
    }
    invalidateUserPagePreferenceCache(detail.owner, detail.name);
  });
}

function storeCachedPagePreference(owner: string, key: string, row: PagePreferenceRow): void {
  if (!owner || owner === 'guest' || !key) return;
  if (readTableSettingIntent(owner, `page:${key}`) !== null) return;
  const now = Date.now();
  const entryKey = preferenceEntryKey(owner, key);
  pagePreferenceCache.delete(entryKey);
  if (pagePreferenceCache.size >= USER_PAGE_PREFERENCE_MAX_ENTRIES) {
    for (const [k, existing] of pagePreferenceCache.entries()) {
      if (now >= existing.expiresAt) pagePreferenceCache.delete(k);
    }
    while (pagePreferenceCache.size >= USER_PAGE_PREFERENCE_MAX_ENTRIES) {
      const oldest = pagePreferenceCache.keys().next().value;
      if (oldest === undefined) break;
      pagePreferenceCache.delete(oldest);
    }
  }
  pagePreferenceCache.set(entryKey, {
    owner,
    key,
    row: clonePreferenceRow(row),
    expiresAt: now + USER_PAGE_PREFERENCE_TTL_MS,
    ackRevision: pagePreferenceRevision(owner, key),
  });
}

/**
 * Coalesce concurrent user_page_preferences reads for (owner, key) onto one
 * in-flight request and serve repeat intra-SPA mounts within a bounded 15s /
 * 512-entry L1 cache. Errors and keys with pending offline intents are never
 * cached, and returned rows are defensively cloned.
 */
export async function readUserPagePreferenceCoalesced(
  owner: string,
  key: string,
  fetcher: () => PromiseLike<{ data?: PagePreferenceRow; error: unknown }>
): Promise<PagePreferenceReadResult> {
  ensurePagePreferenceCacheSyncListeners();
  if (!owner || owner === 'guest' || !key) {
    const res = await fetcher();
    return { data: clonePreferenceRow(res?.data ?? null), error: res?.error ?? null };
  }

  const entryKey = preferenceEntryKey(owner, key);
  if (readTableSettingIntent(owner, `page:${key}`) !== null) {
    pagePreferenceCache.delete(entryKey);
    pagePreferenceInFlight.delete(entryKey);
    const res = await fetcher();
    return { data: clonePreferenceRow(res?.data ?? null), error: res?.error ?? null };
  }

  const now = Date.now();
  const cached = pagePreferenceCache.get(entryKey);
  if (cached) {
    const ackWiped = cached.ackRevision !== null && pagePreferenceRevision(owner, key) === null;
    if (now < cached.expiresAt && !ackWiped) {
      return { data: clonePreferenceRow(cached.row), error: null };
    }
    pagePreferenceCache.delete(entryKey);
  }

  const existingInFlight = pagePreferenceInFlight.get(entryKey);
  if (existingInFlight) {
    const shared = await existingInFlight.promise;
    return { data: clonePreferenceRow(shared.data), error: shared.error };
  }

  let rawPromise: Promise<{ data?: PagePreferenceRow; error: unknown }>;
  try {
    rawPromise = Promise.resolve(fetcher());
  } catch (syncError) {
    rawPromise = Promise.reject(syncError);
  }
  const entry: InFlightPagePreferenceRead = {
    owner,
    key,
    promise: undefined as unknown as Promise<PagePreferenceReadResult>,
  };
  entry.promise = rawPromise.then(
    (res): PagePreferenceReadResult => {
      const error = res?.error ?? null;
      const row = clonePreferenceRow(res?.data ?? null);
      if (pagePreferenceInFlight.get(entryKey) === entry) {
        pagePreferenceInFlight.delete(entryKey);
        if (!error && readTableSettingIntent(owner, `page:${key}`) === null) {
          storeCachedPagePreference(owner, key, row);
        }
      }
      return { data: row, error };
    },
    (err) => {
      if (pagePreferenceInFlight.get(entryKey) === entry) {
        pagePreferenceInFlight.delete(entryKey);
      }
      throw err;
    }
  );
  pagePreferenceInFlight.set(entryKey, entry);

  const outcome = await entry.promise;
  return { data: clonePreferenceRow(outcome.data), error: outcome.error };
}

/** The revision this device last saw for a page preference (0 when none). */
export function pagePreferenceRevision(owner: string, key: string): number | null {
  const rev = readAck(owner, PAGE_SCOPE).revisions[key];
  return typeof rev === 'number' ? rev : null;
}

export function notePagePreferenceRevision(owner: string, key: string, revision: unknown): void {
  const n = Number(revision);
  if (Number.isFinite(n)) {
    noteRevisions(owner, PAGE_SCOPE, { [key]: n });
    const cached = pagePreferenceCache.get(preferenceEntryKey(owner, key));
    if (cached) cached.ackRevision = pagePreferenceRevision(owner, key);
  }
}

export type PageSaveOutcome =
  | { status: 'saved' }
  | { status: 'conflict'; value: unknown }
  | { status: 'failed' };

/* ONE SAVE AT A TIME PER SETTING (2026-11-05). Every save used to go out at
   once: two quick taps on a table heading were both sent against the revision
   from before either, the account accepted the first and refused the second
   as Changed On Another Device, and the board snapped back to the first tap
   (production proof verify-lobby-filters, run 42140994979, Spins). A save now
   waits for the previous save of the same setting, so it is stated against
   the revision that save was granted. */
const pageChains = new Map<string, Promise<unknown>>();

/**
 * Save `value` for owner+key. The base is the journal's (the revision the
 * player first chose against), else the last revision seen.
 */
export function savePagePreference(
  owner: string,
  key: string,
  value: unknown,
  intentId: string,
  retry: () => void
): Promise<PageSaveOutcome> {
  ensurePagePreferenceCacheSyncListeners();
  invalidateUserPagePreferenceCache(owner, key);
  const chainKey = `${owner}:${key}`;
  const previous = pageChains.get(chainKey) ?? Promise.resolve();
  const run = previous
    .catch(() => undefined)
    .then(() => savePagePreferenceNow(owner, key, value, intentId, retry));
  pageChains.set(chainKey, run);
  void run.finally(() => {
    if (pageChains.get(chainKey) === run) pageChains.delete(chainKey);
  });
  return run;
}

async function savePagePreferenceNow(
  owner: string,
  key: string,
  value: unknown,
  intentId: string,
  retry: () => void
): Promise<PageSaveOutcome> {
  const column = `page:${key}`;
  const scopeKey = `${owner}:${PAGE_SCOPE}`;
  registerRetry(scopeKey, retry);
  const held = readTableSettingIntent(owner, column);
  const base =
    held?.id === intentId && held && 'base' in held && held.base !== undefined
      ? held.base
      : pagePreferenceRevision(owner, key);
  setSaveStatus(scopeKey, 'saving');
  let outcome = await callPreferenceRpc(owner, 'fn_save_page_preferences', {
    p_changes: [{ field: key, value, base }],
  });
  /* The account holds this device's own last accepted save of this setting:
     the refusal is not another device, the player chose again here. Send the
     newer choice once more against that revision. */
  const first = outcome.ok
    ? ((outcome.data as { results?: FieldResult[] })?.results ?? [])[0]
    : undefined;
  if (
    first?.status === 'conflict' &&
    !sameValue(first.value, value) &&
    typeof first.revision === 'number' &&
    readOwn(owner, PAGE_SCOPE)[key] === first.revision
  ) {
    outcome = await callPreferenceRpc(owner, 'fn_save_page_preferences', {
      p_changes: [{ field: key, value, base: first.revision }],
    });
  }
  if (!outcome.ok) {
    invalidateUserPagePreferenceCache(owner, key);
    if (outcome.reason === 'failed') reportError(outcome.error, 'pagePreferenceSave.failed');
    setSaveStatus(scopeKey, outcome.reason === 'signed_out' ? 'signed_out' : 'failed');
    return { status: 'failed' };
  }
  const result = ((outcome.data as { results?: FieldResult[] })?.results ?? [])[0];
  if (!result) {
    invalidateUserPagePreferenceCache(owner, key);
    setSaveStatus(scopeKey, 'failed');
    return { status: 'failed' };
  }
  notePagePreferenceRevision(owner, key, result.revision);
  if (result.status === 'applied' && typeof result.revision === 'number') {
    noteOwn(owner, PAGE_SCOPE, { [key]: result.revision });
  }
  if (
    result.status === 'applied' ||
    (result.status === 'conflict' && sameValue(result.value, value))
  ) {
    confirmTableSettingIntent(owner, column, intentId);
    if (readTableSettingIntent(owner, column) === null) {
      storeCachedPagePreference(owner, key, {
        value: result.value !== undefined ? result.value : value,
        revision: result.revision,
      });
    }
    setSaveStatus(scopeKey, 'saved');
    return { status: 'saved' };
  }
  // Refused: the account holds a newer choice. Drop this one and show that.
  confirmTableSettingIntent(owner, column, intentId);
  if (result.status === 'conflict' && readTableSettingIntent(owner, column) === null) {
    storeCachedPagePreference(owner, key, {
      value: result.value,
      revision: result.revision,
    });
  } else {
    invalidateUserPagePreferenceCache(owner, key);
  }
  setSaveStatus(scopeKey, 'conflict', [key]);
  return result.status === 'conflict'
    ? { status: 'conflict', value: result.value }
    : { status: 'failed' };
}
