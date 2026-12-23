/**
 * UNIT TESTS: Wave 2 Client Media, Audio, Zero-I/O Gates, Adaptive Perf & Request Dedupe
 */

import React from 'react';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  rpc: vi.fn(),
  fromSelectInCalls: [] as Array<{ table: string; ids: string[] }>,
  fromSelectEqCalls: [] as Array<{ table: string; col: string; val: string }>,
  settingsRow: null as Record<string, unknown> | null,
  profileRows: [] as Array<Record<string, unknown>>,
  pendingProfilePromise: null as Promise<{ data: unknown; error: unknown }> | null,
  pendingSettingsPromise: null as Promise<{ data: unknown; error: unknown }> | null,
  reportError: vi.fn(),
  authUserId: '11111111-1111-4111-8111-111111111111' as string | null,
  busListeners: new Map<string, Set<(event: { payload: any }) => void>>(),
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    rpc: hoisted.rpc,
    from: vi.fn((table: string) => ({
      select: vi.fn(() => ({
        eq: vi.fn((col: string, val: string) => {
          hoisted.fromSelectEqCalls.push({ table, col, val });
          const builder = {
            abortSignal: () => builder,
            in: vi.fn(async () => ({ data: [], error: null })),
            maybeSingle: () =>
              hoisted.pendingSettingsPromise ??
              Promise.resolve({ data: hoisted.settingsRow, error: null }),
          };
          return builder;
        }),
        in: vi.fn((_col: string, ids: string[]) => {
          hoisted.fromSelectInCalls.push({ table, ids });
          const p =
            hoisted.pendingProfilePromise ??
            Promise.resolve({ data: hoisted.profileRows, error: null });
          return Object.assign(p, { abortSignal: () => p });
        }),
      })),
      upsert: vi.fn(async () => ({ error: null })),
    })),
    channel: vi.fn(() => {
      const ch = { on: () => ch, subscribe: () => ch, unsubscribe: () => {} };
      return ch;
    }),
    removeChannel: vi.fn(async () => {}),
  },
}));

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({
    user: hoisted.authUserId ? { id: hoisted.authUserId } : null,
    isHydrating: false,
  }),
}));

vi.mock('../../src/hooks/useMasterBusBroadcastChannel', () => ({
  useMasterBusBroadcastChannel: () => {},
}));

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: hoisted.reportError,
  reportWarning: vi.fn(),
}));

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    emit: vi.fn((event: string, payload: any) => {
      for (const cb of hoisted.busListeners.get(event) ?? []) {
        cb({ payload });
      }
    }),
    subscribe: vi.fn((event: string, cb: (e: { payload: any }) => void) => {
      if (!hoisted.busListeners.has(event)) hoisted.busListeners.set(event, new Set());
      hoisted.busListeners.get(event)!.add(cb);
      return () => {
        hoisted.busListeners.get(event)?.delete(cb);
      };
    }),
  },
}));

import {
  AVATAR_UPLOAD_MAX_DIMENSION,
  CLUB_IMAGE_UPLOAD_MAX_DIMENSION,
  compressAvatarForUpload,
  compressClubImageForUpload,
  compressImageForUpload,
  computeScaledDimensions,
} from '../../src/utils/compressImageForUpload';
import { soundService } from '../../src/services/SoundService';
import {
  __resetSoundGateCacheForTests,
  isSoundAllowed,
  persistSoundPreference,
} from '../../src/utils/soundGate';
import {
  __resetVibrationCoalescing,
  isVibrationPreferred,
  setVibrationAllowed,
} from '../../src/utils/vibrationGate';
import { OfflineQueueService } from '../../src/services/OfflineQueueService';
import OfflineQueueBadge from '../../src/components/common/OfflineQueueBadge';
import {
  __resetChunkPreloaderForTests,
  preloadRoute,
  resolvePreloadRouteKey,
  shouldSkipBulkChunkPreload,
} from '../../src/utils/ChunkPreloader';
import {
  resolveDefaultEnhancedView,
  shouldDefaultEnhancedViewOff,
} from '../../src/utils/devicePerformanceTier';
import {
  __resetSettingsRowCacheForTests,
  DEFAULT_USER_TABLE_SETTINGS,
  useUserTableSettings,
} from '../../src/hooks/useUserTableSettings';
import {
  __resetSeatedProfileSyncCacheForTests,
  useSeatedProfileSync,
} from '../../src/hooks/useSeatedProfileSync';
import {
  __resetUnionCapabilityCacheForTests,
  clearUnionCapabilityCache,
  useCanCreateUnion,
  useCanOperateUnionNetwork,
} from '../../src/hooks/useCanCreateUnion';
import { dailyChallengeService } from '../../src/services/DailyChallengeService';

describe('Wave 2 client media, audio, hot-gate, adaptive perf, and dedupe hardening', () => {
  beforeEach(() => {
    hoisted.rpc.mockReset();
    hoisted.reportError.mockReset();
    hoisted.fromSelectInCalls = [];
    hoisted.fromSelectEqCalls = [];
    hoisted.settingsRow = null;
    hoisted.profileRows = [];
    hoisted.pendingProfilePromise = null;
    hoisted.pendingSettingsPromise = null;
    hoisted.authUserId = '11111111-1111-4111-8111-111111111111';
    localStorage.clear();
    __resetSoundGateCacheForTests();
    __resetVibrationCoalescing();
    __resetChunkPreloaderForTests();
    __resetSettingsRowCacheForTests();
    __resetSeatedProfileSyncCacheForTests();
    __resetUnionCapabilityCacheForTests();
    dailyChallengeService.__resetRetiredClaimStateForTests();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('compressImageForUpload', () => {
    it('computes aspect-preserving target dimensions bounded by 256px (avatar) and 512px (club)', () => {
      expect(computeScaledDimensions(200, 150, AVATAR_UPLOAD_MAX_DIMENSION)).toEqual({
        width: 200,
        height: 150,
        scaled: false,
      });
      expect(computeScaledDimensions(1024, 512, AVATAR_UPLOAD_MAX_DIMENSION)).toEqual({
        width: 256,
        height: 128,
        scaled: true,
      });
      expect(computeScaledDimensions(1200, 1600, CLUB_IMAGE_UPLOAD_MAX_DIMENSION)).toEqual({
        width: 384,
        height: 512,
        scaled: true,
      });
    });

    it('downscales and WebP-encodes >60 KB raster uploads when createImageBitmap and canvas WebP encoding are available', async () => {
      const closeBitmap = vi.fn();
      vi.stubGlobal(
        'createImageBitmap',
        vi.fn(async () => ({ width: 2048, height: 1024, close: closeBitmap }))
      );
      const drawImage = vi.fn();
      const origCreateElement = document.createElement.bind(document);
      vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
        if (tag === 'canvas') {
          return {
            width: 0,
            height: 0,
            getContext: () => ({ clearRect: vi.fn(), drawImage }),
            toBlob: (cb: (b: Blob | null) => void, mime: string) => {
              cb(new Blob([new Uint8Array(8_192)], { type: mime }));
            },
          } as unknown as HTMLCanvasElement;
        }
        return origCreateElement(tag);
      }) as typeof document.createElement);

      const large = new File([new Uint8Array(200_000)], 'BannerPhoto.png', { type: 'image/png' });
      const compressed = await compressClubImageForUpload(large);
      expect(compressed.name).toBe('BannerPhoto.webp');
      expect(compressed.type).toBe('image/webp');
      expect(compressed.size).toBe(8_192);
      expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 512, 256);
      expect(closeBitmap).toHaveBeenCalledTimes(1);
    });

    it('returns small files (<60 KB), SVGs, and GIFs untouched without invoking canvas decode', async () => {
      const small = new File([new Uint8Array(12_000)], 'avatar.png', { type: 'image/png' });
      expect(await compressAvatarForUpload(small)).toBe(small);

      const svg = new File([new Uint8Array(90_000)], 'crest.svg', { type: 'image/svg+xml' });
      expect(await compressClubImageForUpload(svg)).toBe(svg);

      const gif = new File([new Uint8Array(95_000)], 'anim.gif', { type: 'image/gif' });
      expect(await compressImageForUpload(gif)).toBe(gif);
    });

    it('gracefully falls back to original file when canvas encoding is unavailable in headless jsdom', async () => {
      const large = new File([new Uint8Array(120_000)], 'photo.png', { type: 'image/png' });
      const result = await compressClubImageForUpload(large);
      expect(result).toBe(large);
    });
  });

  describe('SoundService cached noise buffers and onended graph cleanup', () => {
    it('reuses cached noise AudioBuffers across repeated card/fold cues and disconnects nodes on onended', () => {
      const createdBuffers: number[] = [];
      const disconnectedNodes: string[] = [];
      const endedCallbacks: Array<() => void> = [];

      class FakeAudioContext {
        state = 'running';
        currentTime = 0;
        sampleRate = 44_100;
        destination = {};
        resume = vi.fn(async () => {});
        close = vi.fn(async () => {});
        createBuffer(_channels: number, length: number, _rate: number) {
          createdBuffers.push(length);
          const arr = new Float32Array(length);
          return {
            length,
            getChannelData: () => arr,
          };
        }
        createBufferSource() {
          const node: Record<string, any> = {
            buffer: null,
            loop: false,
            onended: null,
            connect: vi.fn(() => node),
            start: vi.fn(() => {
              if (typeof node.onended === 'function') endedCallbacks.push(node.onended);
            }),
            stop: vi.fn(),
            disconnect: vi.fn(() => {
              disconnectedNodes.push('bufferSource');
            }),
          };
          return node;
        }
        createOscillator() {
          const node: Record<string, any> = {
            type: 'sine',
            onended: null,
            frequency: {
              value: 440,
              setValueAtTime: vi.fn(),
              exponentialRampToValueAtTime: vi.fn(),
              linearRampToValueAtTime: vi.fn(),
            },
            detune: { value: 0, setValueAtTime: vi.fn() },
            connect: vi.fn(() => node),
            start: vi.fn(() => {
              if (typeof node.onended === 'function') endedCallbacks.push(node.onended);
            }),
            stop: vi.fn(),
            disconnect: vi.fn(() => {
              disconnectedNodes.push('oscillator');
            }),
          };
          return node;
        }
        createGain() {
          const node: Record<string, any> = {
            gain: {
              value: 1,
              setValueAtTime: vi.fn(),
              exponentialRampToValueAtTime: vi.fn(),
              linearRampToValueAtTime: vi.fn(),
              cancelScheduledValues: vi.fn(),
            },
            connect: vi.fn(() => node),
            disconnect: vi.fn(() => {
              disconnectedNodes.push('gain');
            }),
          };
          return node;
        }
        createBiquadFilter() {
          const node: Record<string, any> = {
            type: 'bandpass',
            frequency: {
              value: 1000,
              setValueAtTime: vi.fn(),
              exponentialRampToValueAtTime: vi.fn(),
            },
            Q: { value: 1, setValueAtTime: vi.fn() },
            gain: { value: 0 },
            connect: vi.fn(() => node),
            disconnect: vi.fn(() => {
              disconnectedNodes.push('filter');
            }),
          };
          return node;
        }
        createStereoPanner() {
          const node: Record<string, any> = {
            pan: { value: 0, setValueAtTime: vi.fn() },
            connect: vi.fn(() => node),
            disconnect: vi.fn(() => {
              disconnectedNodes.push('panner');
            }),
          };
          return node;
        }
      }

      const prevCtx = (soundService as unknown as { ctx: unknown }).ctx;
      const prevMasterGain = (soundService as unknown as { masterGain: unknown }).masterGain;
      const fakeCtx = new FakeAudioContext();
      (soundService as unknown as { ctx: unknown; masterGain: unknown }).ctx = fakeCtx;
      (soundService as unknown as { ctx: unknown; masterGain: unknown }).masterGain =
        fakeCtx.createGain();
      soundService.setEnabled(true);

      // Play 10 deal-card sounds and 10 fold sounds across staggered timestamps
      let fakeNow = 10_000;
      vi.spyOn(Date, 'now').mockImplementation(() => {
        fakeNow += 100;
        return fakeNow;
      });

      for (let i = 0; i < 10; i++) {
        soundService.playDeal();
        soundService.playFold();
      }
      const buffersAfterFirstBatch = createdBuffers.length;
      expect(buffersAfterFirstBatch).toBeGreaterThan(0);

      for (let i = 0; i < 10; i++) {
        soundService.playDeal();
        soundService.playFold();
      }
      // Second 10 deal-card + fold plays allocate ZERO new AudioBuffers!
      expect(createdBuffers.length).toBe(buffersAfterFirstBatch);
      expect(soundService.__cachedNoiseBufferCount()).toBe(buffersAfterFirstBatch);

      // Every started one-shot source registered an onended disconnect callback
      expect(endedCallbacks.length).toBeGreaterThan(0);
      for (const cb of endedCallbacks) cb();
      expect(disconnectedNodes).toContain('bufferSource');
      expect(disconnectedNodes).toContain('gain');

      (soundService as unknown as { ctx: unknown; masterGain: unknown }).ctx = prevCtx;
      (soundService as unknown as { ctx: unknown; masterGain: unknown }).masterGain =
        prevMasterGain;
    });
  });

  describe('Zero-I/O soundGate and vibrationGate hot reads', () => {
    it('serves repeated isSoundAllowed and isVibrationPreferred calls from memory with zero localStorage.getItem I/O', () => {
      const getItemSpy = vi.spyOn(window.localStorage, 'getItem');

      // Initial cold reads populate the caches
      expect(isSoundAllowed()).toBe(true);
      expect(isVibrationPreferred()).toBe(true);
      const coldReads = getItemSpy.mock.calls.length;
      expect(coldReads).toBeGreaterThan(0);

      // 200 hot gameplay checks perform ZERO localStorage.getItem calls
      getItemSpy.mockClear();
      for (let i = 0; i < 200; i++) {
        expect(isSoundAllowed()).toBe(true);
        expect(isVibrationPreferred()).toBe(true);
      }
      expect(getItemSpy).not.toHaveBeenCalled();

      // Setters update caches synchronously without requiring getItem reads
      persistSoundPreference(false);
      setVibrationAllowed(false);
      getItemSpy.mockClear();
      expect(isSoundAllowed()).toBe(false);
      expect(isVibrationPreferred()).toBe(false);
      expect(getItemSpy).not.toHaveBeenCalled();

      // Direct localStorage mutation invalidates caches so direct-storage callers stay consistent
      localStorage.setItem('ca_sound_enabled', 'true');
      localStorage.setItem('club_arena_sounds', 'true');
      expect(isSoundAllowed()).toBe(true);
    });
  });

  describe('Event-driven OfflineQueueBadge without polling loop', () => {
    it('updates via OfflineQueueService.subscribe and online/offline events with zero polling intervals', async () => {
      let currentCount = 0;
      const getCountSpy = vi
        .spyOn(OfflineQueueService, 'getCount')
        .mockImplementation(async () => currentCount);

      vi.useFakeTimers();
      try {
        render(<OfflineQueueBadge />);
        await act(async () => {
          await Promise.resolve();
        });
        expect(getCountSpy).toHaveBeenCalledTimes(1);

        // Advancing 20 seconds fires ZERO background IndexedDB polls
        await act(async () => {
          await vi.advanceTimersByTimeAsync(20_000);
        });
        expect(getCountSpy).toHaveBeenCalledTimes(1);

        // Event-driven queue mutation notifies the badge immediately
        currentCount = 3;
        await act(async () => {
          await OfflineQueueService.clearAll();
        });
        expect(getCountSpy).toHaveBeenCalledTimes(2);
        expect(screen.getByText(/3 Pending/i)).toBeTruthy();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('ChunkPreloader mobile/iOS constraint skip vs explicit preloadRoute', () => {
    it('skips speculative boot bulk-preloading on iOS Safari (no navigator.connection) and <=4GB/<=4-core mobile, but allows desktop 4g and preloadRoute', () => {
      // iPhone Safari: mobile UA, no navigator.connection
      vi.stubGlobal('navigator', {
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
        hardwareConcurrency: 6,
      });
      expect(shouldSkipBulkChunkPreload()).toBe(true);

      // Android with 4g connection but 4GB RAM -> skip
      vi.stubGlobal('navigator', {
        userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/141 Mobile Safari/537.36',
        connection: { effectiveType: '4g', saveData: false },
        deviceMemory: 4,
        hardwareConcurrency: 8,
      });
      expect(shouldSkipBulkChunkPreload()).toBe(true);

      // Desktop Chrome on 4g / Wi-Fi -> allow
      vi.stubGlobal('navigator', {
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/141 Safari/537.36',
        connection: { effectiveType: '4g', saveData: false },
        deviceMemory: 16,
        hardwareConcurrency: 10,
        maxTouchPoints: 0,
      });
      expect(shouldSkipBulkChunkPreload()).toBe(false);

      // Explicit intent-based route resolution works regardless of mobile tier
      expect(resolvePreloadRouteKey('/table/abc-123')).toBe('/table/');
      expect(() => preloadRoute('/settings')).not.toThrow();
    });
  });

  describe('Adaptive enhanced_view tiering and multi-table settings/profile/union deduplication', () => {
    it('defaults enhanced_view to false on low-tier mobile or prefers-reduced-motion when untouched, while honoring explicit user preference and desktop true', async () => {
      expect(DEFAULT_USER_TABLE_SETTINGS.enhanced_view).toBe(true);
      expect(resolveDefaultEnhancedView()).toBe(true);

      // Simulate low-tier mobile (coarse pointer + 4 cores)
      vi.stubGlobal('navigator', {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) Mobile/15E148',
        hardwareConcurrency: 4,
      });
      vi.spyOn(window, 'matchMedia').mockImplementation(
        (query: string) =>
          ({
            matches: query === '(pointer: coarse)',
            media: query,
            addEventListener: () => {},
            removeEventListener: () => {},
          }) as unknown as MediaQueryList
      );

      expect(shouldDefaultEnhancedViewOff()).toBe(true);
      expect(resolveDefaultEnhancedView()).toBe(false);

      // Untouched DB row (touched_columns excludes enhanced_view) -> defaults off on constrained mobile
      hoisted.settingsRow = {
        user_id: 'u-mobile-1',
        enhanced_view: true,
        touched_columns: ['show_stack_in_bb'],
      };
      const first = renderHook(() => useUserTableSettings('u-mobile-1'));
      const second = renderHook(() => useUserTableSettings('u-mobile-1'));
      await waitFor(() => {
        expect(first.result.current.loading).toBe(false);
        expect(second.result.current.loading).toBe(false);
      });
      expect(first.result.current.settings.enhanced_view).toBe(false);
      // Concurrent hooks sent only 1 user_table_settings query
      expect(
        hoisted.fromSelectEqCalls.filter(
          (c) => c.table === 'user_table_settings' && c.val === 'u-mobile-1'
        )
      ).toHaveLength(1);

      // Staggered third table mount hits short-TTL memory cache with 0 extra DB queries
      const third = renderHook(() => useUserTableSettings('u-mobile-1'));
      await waitFor(() => expect(third.result.current.loading).toBe(false));
      expect(
        hoisted.fromSelectEqCalls.filter(
          (c) => c.table === 'user_table_settings' && c.val === 'u-mobile-1'
        )
      ).toHaveLength(1);

      // Explicit saved enhanced_view: true in touched_columns overrides constrained default
      __resetSettingsRowCacheForTests();
      hoisted.settingsRow = {
        user_id: 'u-mobile-explicit',
        enhanced_view: true,
        touched_columns: ['enhanced_view'],
      };
      const explicitHook = renderHook(() => useUserTableSettings('u-mobile-explicit'));
      await waitFor(() => expect(explicitHook.result.current.loading).toBe(false));
      expect(explicitHook.result.current.settings.enhanced_view).toBe(true);
    });

    it('deduplicates concurrent and staggered multi-table useSeatedProfileSync queries into 1 request', async () => {
      const heroId = 'aaaaaaaa-1111-4222-8333-444444444444';
      const villainId = 'bbbbbbbb-1111-4222-8333-444444444444';
      const table1 = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      const table2 = '22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
      const table3 = '33333333-cccc-4ccc-8ccc-cccccccccccc';

      hoisted.profileRows = [
        { id: heroId, arena_avatar_url: '/a1.webp', equipped_frame: null, equipped_aura: null },
        { id: villainId, arena_avatar_url: '/a2.webp', equipped_frame: null, equipped_aura: null },
      ];

      const cb1 = vi.fn();
      const cb2 = vi.fn();
      const cb3 = vi.fn();

      // Mount 2 tables simultaneously with the same roster
      renderHook(() => useSeatedProfileSync(table1, [heroId, villainId], cb1));
      renderHook(() => useSeatedProfileSync(table2, [heroId, villainId], cb2));

      await waitFor(() => {
        expect(cb1).toHaveBeenCalledTimes(2);
        expect(cb2).toHaveBeenCalledTimes(2);
      });
      expect(hoisted.fromSelectInCalls.filter((c) => c.table === 'profiles')).toHaveLength(1);

      // Mount a 3rd table right after with subset [heroId] -> served from 5s row cache, 0 extra reads!
      renderHook(() => useSeatedProfileSync(table3, [heroId], cb3));
      await waitFor(() => expect(cb3).toHaveBeenCalledTimes(1));
      expect(hoisted.fromSelectInCalls.filter((c) => c.table === 'profiles')).toHaveLength(1);
    });

    it('deduplicates concurrent useCanOperateUnionNetwork / useCanCreateUnion mounts and caches for 60s TTL', async () => {
      hoisted.rpc.mockResolvedValue({ data: true, error: null });

      const rail = renderHook(() => useCanOperateUnionNetwork());
      const menu = renderHook(() => useCanOperateUnionNetwork());
      const createA = renderHook(() => useCanCreateUnion());
      const createB = renderHook(() => useCanCreateUnion());

      await waitFor(() => {
        expect(rail.result.current.checking).toBe(false);
        expect(menu.result.current.checking).toBe(false);
        expect(createA.result.current.checking).toBe(false);
        expect(createB.result.current.checking).toBe(false);
      });

      expect(rail.result.current.canOperateUnionNetwork).toBe(true);
      expect(menu.result.current.canOperateUnionNetwork).toBe(true);
      expect(createA.result.current.canCreateUnion).toBe(true);
      expect(createB.result.current.canCreateUnion).toBe(true);

      // Only 1 call to fn_can_i_operate_the_union_network and 1 to fn_can_i_create_a_union
      expect(
        hoisted.rpc.mock.calls.filter(([fn]) => fn === 'fn_can_i_operate_the_union_network')
      ).toHaveLength(1);
      expect(
        hoisted.rpc.mock.calls.filter(([fn]) => fn === 'fn_can_i_create_a_union')
      ).toHaveLength(1);

      // Later mount within 60s TTL hits cache with 0 additional RPC calls
      const later = renderHook(() => useCanOperateUnionNetwork());
      await waitFor(() => expect(later.result.current.checking).toBe(false));
      expect(later.result.current.canOperateUnionNetwork).toBe(true);
      expect(
        hoisted.rpc.mock.calls.filter(([fn]) => fn === 'fn_can_i_operate_the_union_network')
      ).toHaveLength(1);

      // Clearing cache allows fresh RPC read
      clearUnionCapabilityCache();
      const afterClear = renderHook(() => useCanOperateUnionNetwork());
      await waitFor(() => expect(afterClear.result.current.checking).toBe(false));
      expect(
        hoisted.rpc.mock.calls.filter(([fn]) => fn === 'fn_can_i_operate_the_union_network')
      ).toHaveLength(2);
    });
  });

  describe('DailyChallengeService P0405 retirement memoization', () => {
    it('handles P0405 without reportError spam and memoizes retired state so subsequent claimChallenges calls skip the retired RPC', async () => {
      const userId = '11111111-1111-4111-8111-111111111111';
      const rowId = '22222222-2222-4222-8222-222222222222';

      hoisted.rpc.mockImplementation(async (fnName: string) => {
        if (fnName === 'claim_daily_challenges') {
          return {
            data: null,
            error: {
              code: 'P0405',
              message: 'P0405: Daily challenges are retired - use Daily Missions',
            },
          };
        }
        return { data: null, error: { message: 'dashboard unavailable' } };
      });

      const first = await dailyChallengeService.claimChallenges(userId, [rowId]);
      expect(first.success).toBe(true);
      expect(first.retired).toBe(true);
      expect(first.diamondsCredited).toBe(0);
      expect(first.alreadyClaimedIds).toEqual([rowId]);
      expect(dailyChallengeService.isBatchClaimRetiredForSession(userId)).toBe(true);

      // Zero RPC_claim_batch_error logs
      expect(
        hoisted.reportError.mock.calls.filter(
          ([, ctx]) => ctx === 'DailyChallengeService.RPC_claim_batch_error'
        )
      ).toHaveLength(0);
      expect(hoisted.rpc.mock.calls.filter(([fn]) => fn === 'claim_daily_challenges')).toHaveLength(
        1
      );

      // Second call in the same session skips claim_daily_challenges RPC completely!
      const second = await dailyChallengeService.claimChallenges(userId, [rowId]);
      expect(second.retired).toBe(true);
      expect(hoisted.rpc.mock.calls.filter(([fn]) => fn === 'claim_daily_challenges')).toHaveLength(
        1
      );
    });
  });
});
