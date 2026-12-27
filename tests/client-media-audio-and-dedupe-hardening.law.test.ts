/**
 * LAW: CLIENT MEDIA BUDGETS, WEB AUDIO GRAPH HYGIENE, ZERO-IO GATES, AND READ DEDUPLICATION
 *
 * Permanently enforces the Wave 2 client media, audio, adaptive performance, and
 * request deduplication hardening rules:
 * 1. Active action-controller, chassis, purchase-console, and footer consumers load
 *    additive `*-opt-v1.webp` assets under strict byte budgets while original pooled
 *    `public/assets/**` files remain byte-identical (immutable origin asset pool law).
 * 2. Client raster uploads in `ClubsService`, `ClubBannerService`, and `ClubSettingsPage`
 *    route through `compressImageForUpload`.
 * 3. `SoundService.ts` caches reusable noise `AudioBuffer`s per `AudioContext` + duration
 *    bucket (zero inline `Math.random()` sample loops in playback paths) and attaches
 *    `onended` node disconnect cleanup (`releaseNodesOnEnded`).
 * 4. `OfflineQueueBadge.tsx` contains no unconditional 2s `setInterval` polling loop and
 *    subscribes to `OfflineQueueService.subscribe`.
 * 5. `ChunkPreloader.ts` skips speculative boot bulk-preloading on constrained/iOS mobile
 *    devices while preserving explicit `preloadRoute()` intent warming.
 * 6. `useCanCreateUnion.ts`, `useUserTableSettings.ts`, `useSeatedProfileSync.ts`,
 *    `DailyChallengeService.ts` (`P0405` retirement memoization), `GlobalWaitlistListener.tsx`,
 *    and `TournamentStartingTicker.tsx` deduplicate concurrent reads and honor visibility.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  preloadRoute,
  resolvePreloadRouteKey,
  shouldSkipBulkChunkPreload,
} from '../src/utils/ChunkPreloader';
import {
  AVATAR_UPLOAD_MAX_DIMENSION,
  CLUB_IMAGE_UPLOAD_MAX_DIMENSION,
  computeScaledDimensions,
} from '../src/utils/compressImageForUpload';
import {
  resolveDefaultEnhancedView,
  shouldDefaultEnhancedViewOff,
} from '../src/utils/devicePerformanceTier';

const ROOT = join(__dirname, '..');
const readText = (relPath: string) => readFileSync(join(ROOT, relPath), 'utf8');
const sha256File = (relPath: string) =>
  createHash('sha256')
    .update(readFileSync(join(ROOT, relPath)))
    .digest('hex');

const FROZEN_ORIGINAL_POOLED_ASSETS: ReadonlyArray<{
  path: string;
  bytes: number;
  sha256: string;
}> = [
  {
    path: 'public/assets/club-buttons/action-controller-v1/chassis.png',
    bytes: 1_986_543,
    sha256: '8f7a7787a35c0c93a1cade83669865993ddbb5ec534a79c32ac7049e7c9b3fe2',
  },
  {
    path: 'public/assets/club-buttons/action-controller-v1/chassis.webp',
    bytes: 176_546,
    sha256: '61293ceadbe1781a930d99c771b4020c4a42596cc1c03b9cceb71a0f0238f263',
  },
  {
    path: 'public/assets/club-buttons/action-controller-v1/slider.png',
    bytes: 1_827_765,
    sha256: 'ce0b2646b0263cd094902f15a52c758dc692ae598d2b473db7fe8a498403fc07',
  },
  {
    path: 'public/assets/club-buttons/action-controller-v1/slider.webp',
    bytes: 17_066,
    sha256: 'cbd47ab3a1f1e0722ee842a15dcae49865987dc3971ed49e70f0c9ee9ae16ab4',
  },
  {
    path: 'public/assets/club-buttons/action-controller-v1/thumb.png',
    bytes: 2_539_810,
    sha256: '37becef76ff2ba340ec61dae13f0fe0bfeac2d38cdecefac257d8311b1695abb',
  },
  {
    path: 'public/assets/club-buttons/action-controller-v1/thumb.webp',
    bytes: 8_220,
    sha256: '64ec6f65478bea6b76d080e9ffbb8b6f1e6dc18c35ce7e454509d262f5df99a0',
  },
  {
    path: 'public/assets/club-buttons/game-cards/nlh/spade-nlh-premium-v1/chassis-alpha-v2.png',
    bytes: 2_231_717,
    sha256: '22729a21672ed988f545c60ae6d802aa6a07293dea19c45cf3a7e79c84673847',
  },
  {
    path: 'public/assets/club-buttons/game-cards/mtt/cash-style-v3/chassis.png',
    bytes: 2_223_470,
    sha256: '37233a8512856af7b8e80791fc15061ed653cb3778fd570b387ddd14a323fd72',
  },
  {
    path: 'public/assets/club-buttons/popups/cash-purchase-v2/chassis.png',
    bytes: 1_947_256,
    sha256: '458d02e48cf3b1bddadb7e5edb52fb16465f43a95b64592ed0152c3cf99bb390',
  },
  {
    path: 'public/images/club-footer/diamond-spins-footer-art.png',
    bytes: 1_859_075,
    sha256: '9e6637fdd479b9c3e8a17a021aed2650f04d68e7444240c901213c7c82fc13d0',
  },
];

const OPTIMIZED_ACTIVE_ASSET_BUDGETS: ReadonlyArray<{
  path: string;
  maxBytes: number;
}> = [
  {
    path: 'public/assets/club-buttons/action-controller-v1/chassis-opt-v1.webp',
    maxBytes: 96 * 1024,
  },
  {
    path: 'public/assets/club-buttons/action-controller-v1/slider-opt-v1.webp',
    maxBytes: 24 * 1024,
  },
  {
    path: 'public/assets/club-buttons/action-controller-v1/thumb-opt-v1.webp',
    maxBytes: 16 * 1024,
  },
  {
    path: 'public/assets/club-buttons/game-cards/nlh/spade-nlh-premium-v1/chassis-alpha-v2-opt-v1.webp',
    maxBytes: 160 * 1024,
  },
  {
    path: 'public/assets/club-buttons/game-cards/mtt/cash-style-v3/chassis-opt-v1.webp',
    maxBytes: 160 * 1024,
  },
  {
    path: 'public/assets/club-buttons/popups/cash-purchase-v2/chassis-opt-v1.webp',
    maxBytes: 128 * 1024,
  },
  {
    path: 'public/images/club-footer/diamond-spins-footer-art-opt-v1.webp',
    maxBytes: 128 * 1024,
  },
];

describe('LAW: client media budgets, Web Audio graph cleanup, zero-I/O gates, and read deduplication', () => {
  it('keeps original pooled public/assets/** files byte-identical while active consumers load additive *-opt-v1.webp assets within byte budgets', () => {
    for (const asset of FROZEN_ORIGINAL_POOLED_ASSETS) {
      const fullPath = join(ROOT, asset.path);
      expect(existsSync(fullPath), `${asset.path} must remain present`).toBe(true);
      expect(statSync(fullPath).size, `${asset.path} byte size is frozen`).toBe(asset.bytes);
      expect(sha256File(asset.path), `${asset.path} sha256 is frozen`).toBe(asset.sha256);
    }

    for (const asset of OPTIMIZED_ACTIVE_ASSET_BUDGETS) {
      const fullPath = join(ROOT, asset.path);
      expect(existsSync(fullPath), `${asset.path} must exist`).toBe(true);
      const size = statSync(fullPath).size;
      expect(size).toBeGreaterThan(1024);
      expect(size, `${asset.path} exceeded ${asset.maxBytes}B budget`).toBeLessThanOrEqual(
        asset.maxBytes
      );
    }

    const actionControllerCss = readText('src/components/table/ActionController.css');
    expect(actionControllerCss).not.toContain('action-controller-v1/chassis');
    expect(actionControllerCss).toContain('linear-gradient(180deg, #1578e2');
    expect(actionControllerCss).toContain('action-controller-v1/slider-opt-v1.webp');
    expect(actionControllerCss).toContain('action-controller-v1/thumb-opt-v1.webp');
    expect(actionControllerCss).not.toMatch(
      /action-controller-v1\/(?:chassis|slider|thumb)\.(?:png|webp)/
    );

    const nlhTemplate = readText('src/components/lobby/game-cards/nlhPremiumTemplate.ts');
    expect(nlhTemplate).toContain('spade-nlh-premium-v1');
    expect(nlhTemplate).toContain('chassis-alpha-v2-opt-v1.webp');
    expect(nlhTemplate).not.toContain('chassis-alpha-v2.png');

    const registry = readText('src/components/lobby/game-cards/arenaGameCardRegistry.ts');
    expect(registry).toContain('spade-nlh-premium-v1/chassis-alpha-v2-opt-v1.webp');
    expect(registry).toContain('mtt/cash-style-v3/chassis-opt-v1.webp');

    const mttCard = readText('src/components/lobby/game-cards/MttPremiumCard.tsx');
    expect(mttCard).toContain('mtt/cash-style-v3/chassis-opt-v1.webp');
    expect(mttCard).not.toContain('mtt/cash-style-v3/chassis.png');

    const purchaseConsole = readText('src/components/table/PurchaseConsole.tsx');
    expect(purchaseConsole).toContain('popups/cash-purchase-v2/chassis-opt-v1.webp');
    expect(purchaseConsole).not.toContain('popups/cash-purchase-v2/chassis.png');

    const clubBottomNav = readText('src/components/club/ClubBottomNav.tsx');
    expect(clubBottomNav).toContain('club-footer/diamond-spins-footer-art-opt-v1.webp');
    expect(clubBottomNav).not.toContain('diamond-spins-footer-art.png');

    // ButtonImagePreloader preloads bounded WebP icons once per session and never PNGs
    const preloader = readText('src/components/table/ButtonImagePreloader.tsx');
    expect(preloader).toContain('.webp');
    expect(preloader).not.toContain('.png');

    // Client upload paths compress raster images before uploading to storage
    expect(readText('src/services/ClubsService.ts')).toContain('compressImageForUpload');
    expect(readText('src/services/ClubBannerService.ts')).toContain('compressImageForUpload');
    expect(readText('src/pages/ClubSettingsPage.tsx')).toContain('compressImageForUpload');
  });

  it('requires SoundService to cache noise AudioBuffers and attach onended disconnect cleanup', () => {
    const soundSrc = readText('src/services/SoundService.ts');
    expect(soundSrc).toContain('noiseBufferCache');
    expect(soundSrc).toContain('getCachedNoiseBuffer');
    expect(soundSrc).toContain('releaseNodesOnEnded');
    expect(soundSrc).not.toContain('Math.random() * 2 - 1');

    // Every createBuffer call must live strictly inside getCachedNoiseBuffer
    const createBufferMatches = soundSrc.match(/\.createBuffer\(/g) ?? [];
    expect(createBufferMatches).toHaveLength(1);

    const releaseCalls = soundSrc.match(/releaseNodesOnEnded\(/g) ?? [];
    expect(releaseCalls.length).toBeGreaterThanOrEqual(40);
  });

  it('forbids unconditional 2s setInterval polling in OfflineQueueBadge and requires event-driven subscription', () => {
    const badgeSrc = readText('src/components/common/OfflineQueueBadge.tsx');
    expect(badgeSrc).not.toContain('setInterval');
    expect(badgeSrc).not.toContain('2000');
    expect(badgeSrc).toContain('OfflineQueueService.subscribe');
    expect(badgeSrc).toContain('visibilitychange');
  });

  it('requires ChunkPreloader to skip speculative boot bulk-preloading on constrained/iOS mobile while keeping preloadRoute', () => {
    const preloaderSrc = readText('src/utils/ChunkPreloader.ts');
    expect(preloaderSrc).toContain('shouldSkipBulkChunkPreload');
    expect(preloaderSrc).toContain('(pointer: coarse)');
    expect(preloaderSrc).toContain('deviceMemory');
    expect(preloaderSrc).toContain('hardwareConcurrency');
    expect(preloaderSrc).toContain('export function preloadRoute(path: string): void');

    // Behaviorally prove ChunkPreloader, compressImageForUpload, and devicePerformanceTier
    try {
      vi.stubGlobal('navigator', {
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
        hardwareConcurrency: 4,
      });
      expect(shouldSkipBulkChunkPreload()).toBe(true);
      expect(shouldDefaultEnhancedViewOff()).toBe(true);
      expect(resolveDefaultEnhancedView()).toBe(false);
      expect(resolvePreloadRouteKey('/table/123')).toBe('/table/');
      expect(() => preloadRoute('/settings')).not.toThrow();
      expect(computeScaledDimensions(1024, 512, AVATAR_UPLOAD_MAX_DIMENSION)).toEqual({
        width: 256,
        height: 128,
        scaled: true,
      });
      expect(computeScaledDimensions(1024, 1024, CLUB_IMAGE_UPLOAD_MAX_DIMENSION)).toEqual({
        width: 512,
        height: 512,
        scaled: true,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('requires in-flight deduplication, caching, P0405 memoization, and visibility gating across client hooks and listeners', () => {
    const unionSrc = readText('src/hooks/useCanCreateUnion.ts');
    expect(unionSrc).toContain('UNION_CAPABILITY_CACHE_TTL_MS = 60_000');
    expect(unionSrc).toContain('inFlightUnionCapabilities');
    expect(unionSrc).toMatch(/acquireUnionCapabilityRead\(\s*'fn_can_i_operate_the_union_network'/);
    expect(unionSrc).toMatch(/acquireUnionCapabilityRead\(\s*'fn_can_i_create_a_union'/);

    const tableSettingsSrc = readText('src/hooks/useUserTableSettings.ts');
    expect(tableSettingsSrc).toContain('inFlightSettingsReads');
    expect(tableSettingsSrc).toContain('readUserTableSettingsRowCached');
    expect(tableSettingsSrc).toContain('resolveDefaultEnhancedView');

    const seatedSyncSrc = readText('src/hooks/useSeatedProfileSync.ts');
    expect(seatedSyncSrc).toContain('inFlightSeatedProfileReads');
    expect(seatedSyncSrc).toContain('seatedProfileRowCache');

    const dailyChallengeSrc = readText('src/services/DailyChallengeService.ts');
    expect(dailyChallengeSrc).toContain('isRetiredDailyChallengesError');
    expect(dailyChallengeSrc).toContain('P0405');
    expect(dailyChallengeSrc).toContain('retiredBatchClaimUsers');

    const waitlistSrc = readText('src/components/common/GlobalWaitlistListener.tsx');
    expect(waitlistSrc).toContain('refreshWatchedInFlightRef');
    expect(waitlistSrc).toContain('queuePositionInFlightRef');
    expect(waitlistSrc).toContain("document.visibilityState === 'visible'");

    const tickerSrc = readText('src/components/tournament/TournamentStartingTicker.tsx');
    expect(tickerSrc).toContain('scopeInFlightRef');
    expect(tickerSrc).toContain("document.visibilityState === 'visible'");
  });
});
