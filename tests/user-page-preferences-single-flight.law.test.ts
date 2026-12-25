/**
 * LAW: public.user_page_preferences reads are single-flight coalesced with a
 * bounded, write-through/invalidated L1 cache (Wave 2 CPU Hardening, 2026-12-21).
 *
 * Root cause: PokerIQ-Production pg_stat_statements recorded 927,519 PostgREST
 * calls to `SELECT value, revision FROM public.user_page_preferences WHERE
 * user_id = $1 AND preference_key = $2` because multiple mounted components
 * reading the same (userId, preferenceKey) via usePlayerPreference or
 * loadRosterWorkspace (and intra-SPA remounts across lobby/table/roster views)
 * each fired an independent HTTP query with no single-flight deduplication or
 * short L1 cache.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const net = vi.hoisted(() => ({
  selectCalls: 0,
  rows: new Map<string, { value: unknown; revision: number }>(),
  pendingSelect: null as null | (() => Promise<{ data: unknown; error: unknown }>),
  rpcRevision: 10,
}));

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    from: (table: string) => ({
      select: () => {
        const filters: Record<string, string> = {};
        const builder = {
          eq: (col: string, val: string) => {
            filters[col] = val;
            return builder;
          },
          abortSignal: () => builder,
          maybeSingle: async () => {
            if (table === 'user_page_preferences') {
              net.selectCalls += 1;
              if (net.pendingSelect) return net.pendingSelect();
              const row = net.rows.get(`${filters.user_id}:${filters.preference_key}`) ?? null;
              return {
                data: row ? { value: structuredClone(row.value), revision: row.revision } : null,
                error: null,
              };
            }
            return { data: null, error: null };
          },
        };
        return builder;
      },
    }),
    rpc: async (
      fn: string,
      args: { p_changes?: Array<{ field: string; value: unknown; base?: number | null }> }
    ) => {
      const { useUserStore } = await import('../src/stores/useUserStore');
      const uid = useUserStore.getState().user?.id;
      if (fn !== 'fn_save_page_preferences' || !uid) {
        return { data: null, error: { message: 'unauthorized' } };
      }
      const change = args.p_changes?.[0];
      if (!change) return { data: { ok: true, results: [] }, error: null };
      net.rpcRevision += 1;
      net.rows.set(`${uid}:${change.field}`, {
        value: structuredClone(change.value),
        revision: net.rpcRevision,
      });
      return {
        data: {
          ok: true,
          results: [
            {
              field: change.field,
              status: 'applied',
              revision: net.rpcRevision,
              value: structuredClone(change.value),
            },
          ],
        },
        error: null,
      };
    },
    auth: {
      getSession: async () => {
        const { useUserStore } = await import('../src/stores/useUserStore');
        const uid = useUserStore.getState().user?.id ?? null;
        return { data: { session: uid ? { user: { id: uid } } : null }, error: null };
      },
      refreshSession: async () => ({ data: { session: null }, error: null }),
    },
  },
}));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import * as pagePreferenceSaveModule from '../src/lib/pagePreferenceSave';
import { beginTableSettingIntent, confirmTableSettingIntent } from '../src/lib/tableSettingIntents';
import { useUserStore } from '../src/stores/useUserStore';

const ROOT = join(__dirname, '..');

function collectTsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) collectTsFiles(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.d\.ts$/.test(entry.name)) {
      out.push(relative(ROOT, full).replace(/\\/g, '/'));
    }
  }
  return out;
}

describe('LAW: user_page_preferences single-flight coalescer and bounded L1 cache', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    net.selectCalls = 0;
    net.rows.clear();
    net.pendingSelect = null;
    net.rpcRevision = 10;
    useUserStore.setState({ user: { id: 'player-law-1' } as never });
    (
      pagePreferenceSaveModule as unknown as {
        clearUserPagePreferenceCacheForTests?: () => void;
      }
    ).clearUserPagePreferenceCacheForTests?.();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('exports readUserPagePreferenceCoalesced, invalidateUserPagePreferenceCache, clearUserPagePreferenceCacheForTests and bounds (15s TTL, 512 max entries)', () => {
    const mod = pagePreferenceSaveModule as Record<string, unknown>;
    expect(typeof mod.readUserPagePreferenceCoalesced).toBe('function');
    expect(typeof mod.invalidateUserPagePreferenceCache).toBe('function');
    expect(typeof mod.clearUserPagePreferenceCacheForTests).toBe('function');
    expect(mod.USER_PAGE_PREFERENCE_TTL_MS).toBe(15_000);
    expect(mod.USER_PAGE_PREFERENCE_MAX_ENTRIES).toBe(512);
  });

  it('coalesces 10 concurrent reads for the same (userId, preferenceKey) into 1 underlying fetcher call with isolated defensive clones', async () => {
    const readCoalesced = (
      pagePreferenceSaveModule as unknown as {
        readUserPagePreferenceCoalesced: (
          owner: string,
          key: string,
          fetcher: () => Promise<{
            data: { value: unknown; revision?: unknown } | null;
            error: unknown;
          }>
        ) => Promise<{ data: { value: unknown; revision?: unknown } | null; error: unknown }>;
      }
    ).readUserPagePreferenceCoalesced;
    expect(typeof readCoalesced).toBe('function');

    let fetcherInvocations = 0;
    let release!: (val: { data: { value: unknown; revision: number }; error: null }) => void;
    const gate = new Promise<{ data: { value: unknown; revision: number }; error: null }>(
      (resolve) => {
        release = resolve;
      }
    );

    const fetcher = () => {
      fetcherInvocations += 1;
      return gate;
    };

    const readers = Array.from({ length: 10 }, () =>
      readCoalesced('player-law-1', 'lobby:headingSort:HOLDEM:club-1', fetcher)
    );
    expect(fetcherInvocations).toBe(1);

    release({
      data: { value: { key: 'players', dir: 'desc', nested: ['a', 'b'] }, revision: 4 },
      error: null,
    });

    const results = await Promise.all(readers);
    expect(fetcherInvocations).toBe(1);
    for (const res of results) {
      expect(res.error).toBeNull();
      expect(res.data).toEqual({
        value: { key: 'players', dir: 'desc', nested: ['a', 'b'] },
        revision: 4,
      });
    }

    // Mutating caller 0's returned object must never corrupt caller 1 or future cache hits
    const firstVal = results[0].data!.value as { dir: string; nested: string[] };
    firstVal.dir = 'CORRUPTED';
    firstVal.nested.push('CORRUPTED');
    expect(results[1].data).toEqual({
      value: { key: 'players', dir: 'desc', nested: ['a', 'b'] },
      revision: 4,
    });
  });

  it('reuses cached { value, revision } within the 15s TTL with defensive cloning and expires cleanly after TTL or 512-entry bound', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-21T12:00:00Z'));

    const {
      readUserPagePreferenceCoalesced: readCoalesced,
      USER_PAGE_PREFERENCE_TTL_MS: ttlMs,
      USER_PAGE_PREFERENCE_MAX_ENTRIES: maxEntries,
    } = pagePreferenceSaveModule as unknown as {
      readUserPagePreferenceCoalesced: (
        owner: string,
        key: string,
        fetcher: () => Promise<{
          data: { value: unknown; revision?: unknown } | null;
          error: unknown;
        }>
      ) => Promise<{ data: { value: unknown; revision?: unknown } | null; error: unknown }>;
      USER_PAGE_PREFERENCE_TTL_MS: number;
      USER_PAGE_PREFERENCE_MAX_ENTRIES: number;
    };
    expect(typeof readCoalesced).toBe('function');

    let calls = 0;
    const fetcher = async () => {
      calls += 1;
      return {
        data: { value: { filter: 'unread', tags: ['system'] }, revision: calls },
        error: null,
      };
    };

    const first = await readCoalesced('player-law-1', 'NotificationsPage:filter:global', fetcher);
    expect(calls).toBe(1);
    expect(first.data).toEqual({ value: { filter: 'unread', tags: ['system'] }, revision: 1 });
    (first.data!.value as { tags: string[] }).tags.push('mutated');

    vi.advanceTimersByTime(ttlMs - 1);
    const second = await readCoalesced('player-law-1', 'NotificationsPage:filter:global', fetcher);
    expect(calls).toBe(1);
    expect(second.data).toEqual({ value: { filter: 'unread', tags: ['system'] }, revision: 1 });

    // Advance past 15,000 ms TTL: next read must re-query PostgREST
    vi.advanceTimersByTime(2);
    const third = await readCoalesced('player-law-1', 'NotificationsPage:filter:global', fetcher);
    expect(calls).toBe(2);
    expect(third.data?.revision).toBe(2);

    // Bounded capacity: inserting MAX_ENTRIES additional distinct keys evicts the oldest key
    for (let i = 0; i < maxEntries; i += 1) {
      await readCoalesced('player-law-1', `synthetic:key:${i}`, async () => ({
        data: { value: i, revision: 1 },
        error: null,
      }));
    }
    await readCoalesced('player-law-1', 'NotificationsPage:filter:global', fetcher);
    expect(calls).toBe(3);
  });

  it('immediately updates or invalidates cached entries on savePagePreference, invalidateUserPagePreferenceCache, storage events, preference CustomEvents, pending intents, and auth transitions', async () => {
    const {
      readUserPagePreferenceCoalesced: readCoalesced,
      invalidateUserPagePreferenceCache: invalidateCache,
      savePagePreference,
    } = pagePreferenceSaveModule as unknown as {
      readUserPagePreferenceCoalesced: (
        owner: string,
        key: string,
        fetcher: () => Promise<{
          data: { value: unknown; revision?: unknown } | null;
          error: unknown;
        }>
      ) => Promise<{ data: { value: unknown; revision?: unknown } | null; error: unknown }>;
      invalidateUserPagePreferenceCache: (userId?: string, preferenceKey?: string) => void;
      savePagePreference: typeof pagePreferenceSaveModule.savePagePreference;
    };
    expect(typeof readCoalesced).toBe('function');

    const owner = 'player-law-1';
    const key = 'HandHistoryPage:filter:global';
    net.rows.set(`${owner}:${key}`, { value: 'all', revision: 10 });

    const fetchFromMockSupabase = async () => {
      const { supabase } = await import('../src/lib/supabase');
      return supabase
        .from('user_page_preferences')
        .select('value, revision')
        .eq('user_id', owner)
        .eq('preference_key', key)
        .maybeSingle();
    };

    // Initial read populates L1 cache (1 select call)
    const r1 = await readCoalesced(owner, key, fetchFromMockSupabase);
    expect(r1.data).toEqual({ value: 'all', revision: 10 });
    expect(net.selectCalls).toBe(1);

    // Cached repeat read hits L1 (still 1 select call)
    const r2 = await readCoalesced(owner, key, fetchFromMockSupabase);
    expect(r2.data).toEqual({ value: 'all', revision: 10 });
    expect(net.selectCalls).toBe(1);

    // 1. savePagePreference write-through immediately updates L1 cache with new authoritative value + revision
    pagePreferenceSaveModule.notePagePreferenceRevision(owner, key, 10);
    const intentId = beginTableSettingIntent(owner, `page:${key}`, 'won', 10);
    const saveRes = await savePagePreference(owner, key, 'won', intentId, () => {});
    expect(saveRes).toEqual({ status: 'saved' });

    const rAfterSave = await readCoalesced(owner, key, fetchFromMockSupabase);
    expect(rAfterSave.data).toEqual({ value: 'won', revision: 11 });
    // Served directly from write-through L1 cache without an extra SELECT!
    expect(net.selectCalls).toBe(1);

    // 2. Explicit invalidateUserPagePreferenceCache(owner, key) forces fresh read
    net.rows.set(`${owner}:${key}`, { value: 'lost', revision: 12 });
    invalidateCache(owner, key);
    const rAfterExplicitInvalidate = await readCoalesced(owner, key, fetchFromMockSupabase);
    expect(net.selectCalls).toBe(2);
    expect(rAfterExplicitInvalidate.data).toEqual({ value: 'lost', revision: 12 });

    // 3. Cross-tab window 'storage' event immediately invalidates the affected key
    net.rows.set(`${owner}:${key}`, { value: 'showdown', revision: 13 });
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: `ca_player_preference:${owner}:${key}`,
        newValue: JSON.stringify('showdown'),
      })
    );
    const rAfterStorage = await readCoalesced(owner, key, fetchFromMockSupabase);
    expect(net.selectCalls).toBe(3);
    expect(rAfterStorage.data).toEqual({ value: 'showdown', revision: 13 });

    // 4. CustomEvent 'ca-player-preference-changed' with a new value invalidates stale L1 entry
    net.rows.set(`${owner}:${key}`, { value: 'big_pots', revision: 14 });
    window.dispatchEvent(
      new CustomEvent('ca-player-preference-changed', {
        detail: { owner, name: key, value: 'big_pots' },
      })
    );
    const rAfterCustomEvent = await readCoalesced(owner, key, fetchFromMockSupabase);
    expect(net.selectCalls).toBe(4);
    expect(rAfterCustomEvent.data).toEqual({ value: 'big_pots', revision: 14 });

    // 5. Pending offline replay intent bypasses stale L1 cache so replay reconciliation stays authoritative
    const offlineIntent = beginTableSettingIntent(owner, `page:${key}`, 'offline_choice', 14);
    net.rows.set(`${owner}:${key}`, { value: 'server_newer', revision: 15 });
    const rDuringPendingIntent = await readCoalesced(owner, key, fetchFromMockSupabase);
    expect(net.selectCalls).toBe(5);
    expect(rDuringPendingIntent.data).toEqual({ value: 'server_newer', revision: 15 });
    confirmTableSettingIntent(owner, `page:${key}`, offlineIntent);

    // Populate cache once more, then trigger auth sign-out -> cache must clear
    await readCoalesced(owner, key, fetchFromMockSupabase);
    const callsBeforeLogout = net.selectCalls;
    useUserStore.setState({ user: null });
    useUserStore.setState({ user: { id: owner } as never });
    net.rows.set(`${owner}:${key}`, { value: 'post_relogin', revision: 16 });
    const rAfterRelogin = await readCoalesced(owner, key, fetchFromMockSupabase);
    expect(net.selectCalls).toBe(callsBeforeLogout + 1);
    expect(rAfterRelogin.data).toEqual({ value: 'post_relogin', revision: 16 });
  });

  it('never caches PostgREST error responses or rejected promises', async () => {
    const { readUserPagePreferenceCoalesced: readCoalesced } =
      pagePreferenceSaveModule as unknown as {
        readUserPagePreferenceCoalesced: (
          owner: string,
          key: string,
          fetcher: () => Promise<{
            data: { value: unknown; revision?: unknown } | null;
            error: unknown;
          }>
        ) => Promise<{ data: { value: unknown; revision?: unknown } | null; error: unknown }>;
      };
    expect(typeof readCoalesced).toBe('function');

    let attempts = 0;
    // 1. Returned { data: null, error } response is not cached
    const errRes = await readCoalesced('player-law-1', 'error:key:1', async () => {
      attempts += 1;
      return { data: null, error: { message: 'PGRST503' } };
    });
    expect(errRes.error).toEqual({ message: 'PGRST503' });
    expect(attempts).toBe(1);

    const retryAfterErr = await readCoalesced('player-law-1', 'error:key:1', async () => {
      attempts += 1;
      return { data: { value: 'recovered', revision: 2 }, error: null };
    });
    expect(attempts).toBe(2);
    expect(retryAfterErr).toEqual({ data: { value: 'recovered', revision: 2 }, error: null });

    // 2. Rejected fetcher promise evicts in-flight state and is not cached
    let rejectAttempts = 0;
    await expect(
      readCoalesced('player-law-1', 'error:key:2', async () => {
        rejectAttempts += 1;
        throw new Error('network_reset');
      })
    ).rejects.toThrow('network_reset');
    expect(rejectAttempts).toBe(1);

    const retryAfterReject = await readCoalesced('player-law-1', 'error:key:2', async () => {
      rejectAttempts += 1;
      return { data: { value: 'ok_after_reject', revision: 1 }, error: null };
    });
    expect(rejectAttempts).toBe(2);
    expect(retryAfterReject).toEqual({
      data: { value: 'ok_after_reject', revision: 1 },
      error: null,
    });
  });

  it('routes every client SELECT on user_page_preferences through readUserPagePreferenceCoalesced while preserving the rosterWorkspace source pin', () => {
    const hookSrc = readFileSync(join(ROOT, 'src/hooks/usePlayerPreference.ts'), 'utf8');
    const rosterSrc = readFileSync(join(ROOT, 'src/lib/rosterWorkspace.ts'), 'utf8');

    expect(hookSrc).toContain('readUserPagePreferenceCoalesced(');
    expect(hookSrc).toContain('invalidateUserPagePreferenceCache(');
    expect(rosterSrc).toContain('readUserPagePreferenceCoalesced(');
    expect(rosterSrc).toContain('invalidateUserPagePreferenceCache(');
    // Preserve tests/unit/clubMembersOnlineQuery.test.ts:263 pin on rosterWorkspace.ts
    expect(rosterSrc.replace(/\s*\.\s*/g, '.')).toContain("supabase.from('user_page_preferences')");

    // Sweep all src/ files: only usePlayerPreference.ts and rosterWorkspace.ts may query
    // .from('user_page_preferences'), and every such file must call readUserPagePreferenceCoalesced.
    const directCallers = collectTsFiles(join(ROOT, 'src')).filter((rel) => {
      const content = readFileSync(join(ROOT, rel), 'utf8').replace(/\s*\.\s*/g, '.');
      return (
        content.includes(".from('user_page_preferences')") ||
        content.includes('.from("user_page_preferences")')
      );
    });
    expect(directCallers.sort()).toEqual([
      'src/hooks/usePlayerPreference.ts',
      'src/lib/rosterWorkspace.ts',
    ]);
    for (const caller of directCallers) {
      expect(readFileSync(join(ROOT, caller), 'utf8')).toContain(
        'readUserPagePreferenceCoalesced('
      );
    }
  });

  it('deduplicates 10 concurrent mounted usePlayerPreference hooks and 10 concurrent loadRosterWorkspace calls in real consumer flows', async () => {
    const { usePlayerPreference } = await import('../src/hooks/usePlayerPreference');
    const { loadRosterWorkspace, writeRosterWorkspace, defaultRosterWorkspace } =
      await import('../src/lib/rosterWorkspace');

    const owner = 'player-law-1';
    net.rows.set(`${owner}:CashierTradePage:roleFilter:global`, { value: 'agent', revision: 7 });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(MemoryRouter, null, children);

    const hooks = Array.from({ length: 10 }, () =>
      renderHook(() => usePlayerPreference('CashierTradePage:roleFilter', 'all'), { wrapper })
    );
    await waitFor(() => {
      for (const h of hooks) expect(h.result.current[0]).toBe('agent');
    });
    // 10 mounted hook instances fired only 1 PostgREST SELECT!
    expect(net.selectCalls).toBe(1);
    for (const h of hooks) h.unmount();

    // Immediate intra-SPA remount within 15s TTL fires 0 additional PostgREST SELECTs
    const remount = renderHook(() => usePlayerPreference('CashierTradePage:roleFilter', 'all'), {
      wrapper,
    });
    await act(async () => {});
    expect(remount.result.current[0]).toBe('agent');
    expect(net.selectCalls).toBe(1);
    remount.unmount();

    // 10 concurrent loadRosterWorkspace calls also share 1 single-flight SELECT
    const savedWorkspace = {
      ...defaultRosterWorkspace(),
      version: 3,
      search: 'HighRoller',
      filter: 'online' as const,
      sort: 'fees' as const,
    };
    net.rows.set(`${owner}:roster:workspace:club-coalesce`, {
      value: savedWorkspace,
      revision: 9,
    });

    const workspaces = await Promise.all(
      Array.from({ length: 10 }, () => loadRosterWorkspace(owner, 'club-coalesce'))
    );
    expect(net.selectCalls).toBe(2);
    for (const ws of workspaces) {
      expect(ws.search).toBe('');
      expect(ws.filter).toBe('online');
      expect(ws.sort).toBe('fees');
    }

    // Immediate writeRosterWorkspace updates & invalidates so no stale pre-write value is ever returned
    const updated = {
      ...defaultRosterWorkspace(),
      search: 'UpdatedSearch',
      filter: 'agents' as const,
      sort: 'wallet' as const,
    };
    writeRosterWorkspace(owner, 'club-coalesce', updated);
    await waitFor(() =>
      expect(net.rows.get(`${owner}:roster:workspace:club-coalesce`)?.value).toMatchObject({
        search: '',
        filter: 'agents',
        sort: 'wallet',
      })
    );
    const reloaded = await loadRosterWorkspace(owner, 'club-coalesce');
    expect(reloaded).toMatchObject({ search: '', filter: 'agents', sort: 'wallet' });
  });
});
