/**
 * LAW: PHASE 2 WAVE 2B ADDITIVE WEBP MEDIA DIET, BUILD-TIME STATIC BROTLI SIDECARS,
 *      AND EXPLICIT POSTGREST `.select()` COLUMN PROJECTIONS
 *
 * Permanently enforces the Phase 2 Wave C performance and zero-regression invariants:
 * 1. All 36 remaining `>=300 KB` UI-rendered PNGs across the 10 target UI surfaces
 *    (DiamondArenaCard, SpadeConsole, ClubLobbyCommandTop, PremiumMttRows,
 *    StickyLobbyFilters, ArenaGameCard, BuyInModal, InsuranceModal, and Marketplace/VIP
 *    All-Throwables art) load additive `*-opt-v1.webp` assets under strict byte ceilings
 *    (`41.05 MiB -> 4.83 MiB`), while every original `.png` remains byte-for-byte
 *    untouched (`ca-static.smarter.poker` append-only pool law) and `ManageTab.tsx`
 *    preserves the Postgres `club_shop_active_throwable_is_all_access` CHECK URI.
 * 2. `scripts/precompress-dist-brotli.mjs` generates deterministic Brotli quality-11
 *    `.br` sidecars (`BROTLI_MODE_TEXT`) ONLY for immutable content-hashed text assets
 *    under `dist/assets/*.{js,css,svg}` (`>= 1024` bytes and `compressed < raw`), never
 *    pre-compressing mutable root files (`index.html`, `build-info.json`, `sw-bus.js`),
 *    `package.json` `build:ci` invokes it before build provenance stamping,
 *    `scripts/ci/bundle-size.mjs` excludes `.br` sidecars, and `infra/ca-origin/Caddyfile`
 *    serves `precompressed br gzip` on `handle @pooled` with `origin-config-install.sh`
 *    recording the outgoing Caddyfile SHA-256 in `SUPERSEDED_BY_SUCCESSOR`.
 * 3. `useUserTableSettings`, `AgentService`, `DisputeService`, `StatsWorkspaceService`,
 *    and `TournamentService.createFinalTable` replace `.select('*')` row over-fetching
 *    with explicit schema-verified column projections (or `head: true` count-only queries).
 */

import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  IMMUTABLE_HASHED_TEXT_ASSET_RE,
  isEligibleImmutableTextAsset,
  MIN_BROTLI_BYTES,
  precompressDistBrotli,
} from '../scripts/precompress-dist-brotli.mjs';
import {
  DEFAULT_USER_TABLE_SETTINGS,
  USER_TABLE_SETTINGS_COLUMNS,
} from '../src/hooks/useUserTableSettings';
import { AGENT_SELECT_COLUMNS } from '../src/services/AgentService';
import { DISPUTE_SELECT_COLUMNS, parseDispute } from '../src/services/DisputeService';
import { STATS_WORKSPACE_COLUMNS } from '../src/services/StatsWorkspaceService';

const ROOT = join(__dirname, '..');
const readText = (relPath: string) => readFileSync(join(ROOT, relPath), 'utf8');
const sha256File = (relPath: string) =>
  createHash('sha256')
    .update(readFileSync(join(ROOT, relPath)))
    .digest('hex');

interface Wave2BMediaPair {
  readonly origPath: string;
  readonly origBytes: number;
  readonly origSha: string;
  readonly optPath: string;
  readonly maxOptBytes: number;
}

const WAVE_2B_MEDIA_PAIRS: ReadonlyArray<Wave2BMediaPair> = [
  {
    origPath: 'public/assets/club-buttons/club-nav-shell-d45f56465bad.png',
    origBytes: 583_051,
    origSha: 'd45f56465badd7ba00f565383424f7a7b22bf142d8201602fc1353e94bafd0a3',
    optPath: 'public/assets/club-buttons/club-nav-shell-d45f56465bad-opt-v1.webp',
    maxOptBytes: 32 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/console/diamond-arena-card-v1/top.png',
    origBytes: 2_148_556,
    origSha: 'e0d4577c23330ef01dec7875066ac57fa5d2c3e81edd12424c7c5ab915bffabc',
    optPath: 'public/assets/club-buttons/console/diamond-arena-card-v1/top-opt-v1.webp',
    maxOptBytes: 192 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/console/riveted-console-v2/bottom.png',
    origBytes: 342_672,
    origSha: '24c7d87df71691611bca2760385f0ec3755043953cfcd277c87b0f072bf3d2b0',
    optPath: 'public/assets/club-buttons/console/riveted-console-v2/bottom-opt-v1.webp',
    maxOptBytes: 32 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/console/spade-console-v2/top-club.png',
    origBytes: 354_869,
    origSha: '54e2d4d05f69f4a95b7919d70ed35322ce0af1791744cc5266677fd75d1fa1ca',
    optPath: 'public/assets/club-buttons/console/spade-console-v2/top-club-opt-v1.webp',
    maxOptBytes: 40 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/console/spade-console-v2/top-diamond.png',
    origBytes: 347_464,
    origSha: '0fe282af9aafd5a6efdf9ecb314b4f63942c695627a69074fbfce8d1ffaf8254',
    optPath: 'public/assets/club-buttons/console/spade-console-v2/top-diamond-opt-v1.webp',
    maxOptBytes: 40 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/console/spade-console-v2/top-flat.png',
    origBytes: 333_660,
    origSha: '6da0fe6d102d803514990242f31d5278bae8018e0aa4579c6425ef9926baf2e9',
    optPath: 'public/assets/club-buttons/console/spade-console-v2/top-flat-opt-v1.webp',
    maxOptBytes: 36 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/console/spade-console-v2/top.png',
    origBytes: 353_769,
    origSha: 'a2ceefaaccea27937bc819d8bae029c80cdb32a0a41a4b14a4a9cdf80beb5717',
    optPath: 'public/assets/club-buttons/console/spade-console-v2/top-opt-v1.webp',
    maxOptBytes: 40 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/console/spade-console-v2/top-vip-v2.png',
    origBytes: 379_706,
    origSha: '358841089e613d556ce7a68119d68edeac4f5a98ba1f7fb473f2be1526cf7b5b',
    optPath: 'public/assets/club-buttons/console/spade-console-v2/top-vip-v2-opt-v1.webp',
    maxOptBytes: 40 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/chrome-arena-controls-v1/filter-plate.png',
    origBytes: 1_376_922,
    origSha: 'e07ccf1ac0f79c165d6fe38d6c238c79ab4b814300d8d132a607cd62927361ef',
    optPath: 'public/assets/club-buttons/lobby/chrome-arena-controls-v1/filter-plate-opt-v1.webp',
    maxOptBytes: 160 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/chrome-arena-emblems-v2/bounty.png',
    origBytes: 1_987_877,
    origSha: '0355de5b7f17ab7cd318aa4201cf1ed9cca4da83ea38c41304173b9b5c944586',
    optPath: 'public/assets/club-buttons/lobby/chrome-arena-emblems-v2/bounty-opt-v1.webp',
    maxOptBytes: 320 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/chrome-arena-emblems-v2/card-featured.png',
    origBytes: 1_525_154,
    origSha: '8abd7f5fc91bb2cb48cb28493a8756a39e0c9521bcabe98844542e4c8ff4c4d9',
    optPath: 'public/assets/club-buttons/lobby/chrome-arena-emblems-v2/card-featured-opt-v1.webp',
    maxOptBytes: 160 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/chrome-arena-emblems-v2/card.png',
    origBytes: 1_466_737,
    origSha: '4fbab1bbbb34347300b0cf2501fce9f5f2d9c62daf32493a58b1b9f728d9a277',
    optPath: 'public/assets/club-buttons/lobby/chrome-arena-emblems-v2/card-opt-v1.webp',
    maxOptBytes: 140 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/chrome-arena-emblems-v2/deepstack.png',
    origBytes: 1_494_663,
    origSha: '8e8f1d74a581bb0c6280be7e031a471073fbc8603b72583c6027ca60b21c3cd2',
    optPath: 'public/assets/club-buttons/lobby/chrome-arena-emblems-v2/deepstack-opt-v1.webp',
    maxOptBytes: 224 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/chrome-arena-emblems-v2/freeroll.png',
    origBytes: 1_588_050,
    origSha: 'd06f674660fb688adeb28cbf1c2bbb0111b19abb25f8f6c973a6766dc40a0b55',
    optPath: 'public/assets/club-buttons/lobby/chrome-arena-emblems-v2/freeroll-opt-v1.webp',
    maxOptBytes: 256 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/chrome-arena-emblems-v2/freezeout.png',
    origBytes: 1_932_920,
    origSha: '64d602bee3bbfbcf8a95d2d6c8e8f6bf0f09195d25616aabe57619e2488957f1',
    optPath: 'public/assets/club-buttons/lobby/chrome-arena-emblems-v2/freezeout-opt-v1.webp',
    maxOptBytes: 384 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/chrome-arena-emblems-v2/lightning.png',
    origBytes: 829_300,
    origSha: '37d2fa056ca1ff20ef71af287ebf33d8694b641dd3b3f597e8eade7598535b87',
    optPath: 'public/assets/club-buttons/lobby/chrome-arena-emblems-v2/lightning-opt-v1.webp',
    maxOptBytes: 160 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/chrome-arena-emblems-v2/rebuy.png',
    origBytes: 1_333_813,
    origSha: '6a0f15cdbb06441bbe9d8ca8b103bc552a862cdfab9161398300b450b5dfcf06',
    optPath: 'public/assets/club-buttons/lobby/chrome-arena-emblems-v2/rebuy-opt-v1.webp',
    maxOptBytes: 240 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/chrome-arena-emblems-v2/satellite.png',
    origBytes: 1_621_120,
    origSha: '8af4518419da4d869eda4539e756b6ebfefe90bd59604f54a1571becefe4053d',
    optPath: 'public/assets/club-buttons/lobby/chrome-arena-emblems-v2/satellite-opt-v1.webp',
    maxOptBytes: 240 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/chrome-arena-emblems-v2/standard.png',
    origBytes: 1_438_932,
    origSha: 'f2dd40ac79edeb35f6efdf994b03f075510d53ff840a52bdbe95e0b6739a2be6',
    optPath: 'public/assets/club-buttons/lobby/chrome-arena-emblems-v2/standard-opt-v1.webp',
    maxOptBytes: 192 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/chrome-arena-mtt-v1/bounty.png',
    origBytes: 1_547_279,
    origSha: 'a503118dae8545a5ed5df56e2865d5d97411ef46776fb9572f347160ab8a9bd2',
    optPath: 'public/assets/club-buttons/lobby/chrome-arena-mtt-v1/bounty-opt-v1.webp',
    maxOptBytes: 256 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/chrome-arena-mtt-v1/card-featured.png',
    origBytes: 1_531_750,
    origSha: '8036c9bd6c097827c889ba0d9a4e446610f1289051bd329eaa3e84e77fd3d939',
    optPath: 'public/assets/club-buttons/lobby/chrome-arena-mtt-v1/card-featured-opt-v1.webp',
    maxOptBytes: 160 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/chrome-arena-mtt-v1/card.png',
    origBytes: 1_496_537,
    origSha: '96d7954d312381ae5b87015371262b32fda236a8a08d08684496e46534ba64b9',
    optPath: 'public/assets/club-buttons/lobby/chrome-arena-mtt-v1/card-opt-v1.webp',
    maxOptBytes: 160 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/chrome-arena-mtt-v1/date-divider.png',
    origBytes: 311_255,
    origSha: '89a8d7d56755278ea4b153434a1a4a57a1e8d59072c052978319d8bb7ce24447',
    optPath: 'public/assets/club-buttons/lobby/chrome-arena-mtt-v1/date-divider-opt-v1.webp',
    maxOptBytes: 48 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/chrome-arena-mtt-v1/deepstack.png',
    origBytes: 1_839_513,
    origSha: 'e8bc98762c4a72eb5c41e826173479b0b779475b5c4d780867612202234bfa99',
    optPath: 'public/assets/club-buttons/lobby/chrome-arena-mtt-v1/deepstack-opt-v1.webp',
    maxOptBytes: 256 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/chrome-arena-mtt-v1/freeroll.png',
    origBytes: 1_539_659,
    origSha: '66ed9c2b3109af722239ab05d20782a357251e831e40daf663e5ee967f1e33bf',
    optPath: 'public/assets/club-buttons/lobby/chrome-arena-mtt-v1/freeroll-opt-v1.webp',
    maxOptBytes: 224 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/chrome-arena-mtt-v1/freezeout.png',
    origBytes: 1_693_803,
    origSha: '72c5570fc5914d1bb8c34b3d877d1969f4d2632bb7eb1fb6587d2091947a3d1d',
    optPath: 'public/assets/club-buttons/lobby/chrome-arena-mtt-v1/freezeout-opt-v1.webp',
    maxOptBytes: 320 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/chrome-arena-mtt-v1/lightning.png',
    origBytes: 1_014_834,
    origSha: 'ac025ea3ae2914e2d3e49ca021de17a10fb75fc53c2865a4f594b5469bee0cff',
    optPath: 'public/assets/club-buttons/lobby/chrome-arena-mtt-v1/lightning-opt-v1.webp',
    maxOptBytes: 160 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/chrome-arena-mtt-v1/rebuy.png',
    origBytes: 1_231_015,
    origSha: 'ecc382915d3f5940cd1a0b37a8c1ea10ebd1c736ecb74b3e890438865ae73200',
    optPath: 'public/assets/club-buttons/lobby/chrome-arena-mtt-v1/rebuy-opt-v1.webp',
    maxOptBytes: 224 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/chrome-arena-mtt-v1/satellite.png',
    origBytes: 1_555_801,
    origSha: 'c8259d2539fb550c97b62a547ca3bd971ff001a3cbb6e68478c28439c3e5d6ba',
    optPath: 'public/assets/club-buttons/lobby/chrome-arena-mtt-v1/satellite-opt-v1.webp',
    maxOptBytes: 256 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/chrome-arena-mtt-v1/standard.png',
    origBytes: 1_192_899,
    origSha: 'f56c96ea736e7731cddd0ff39ae57c10a4d5a76b7ab68dbfddf803bd458013c5',
    optPath: 'public/assets/club-buttons/lobby/chrome-arena-mtt-v1/standard-opt-v1.webp',
    maxOptBytes: 160 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/lobby-approved-desktop-reference-v3.png',
    origBytes: 374_970,
    origSha: '67e651f953dbf131e8451d066a259d46184277be5a46872dc70ae8f51b9361df',
    optPath: 'public/assets/club-buttons/lobby/lobby-approved-desktop-reference-v3-opt-v1.webp',
    maxOptBytes: 120 * 1024,
  },
  {
    origPath: 'public/assets/club-buttons/lobby/lobby-command-chassis-v2.png',
    origBytes: 462_264,
    origSha: '1ae8958e3746fca5991a7133f1c182939f482a40063d7f4eb0345a003d4ecdee',
    optPath: 'public/assets/club-buttons/lobby/lobby-command-chassis-v2-opt-v1.webp',
    maxOptBytes: 64 * 1024,
  },
  {
    origPath: 'public/game-card-icons/classic-spade-chip-v1.png',
    origBytes: 1_323_426,
    origSha: '827e9a7f4f36f6bb0134f39adb79b4bc87032779164780dfeb42c9893215e2c6',
    optPath: 'public/game-card-icons/classic-spade-chip-v1-opt-v1.webp',
    maxOptBytes: 160 * 1024,
  },
  {
    origPath: 'public/game-card-icons/fixed-limit-chip-v1.png',
    origBytes: 1_154_872,
    origSha: '3c05b99933fae56d75a5a9faccfd8562e98335aaded60cad552c072245db57e2',
    optPath: 'public/game-card-icons/fixed-limit-chip-v1-opt-v1.webp',
    maxOptBytes: 140 * 1024,
  },
  {
    origPath: 'public/game-card-icons/lightning-chip-v1.png',
    origBytes: 1_278_905,
    origSha: '3a50ab73c87b329647d7aa6bd909f76c8ad3dfc21f3c3b7eeb66011a1ade9b6b',
    optPath: 'public/game-card-icons/lightning-chip-v1-opt-v1.webp',
    maxOptBytes: 160 * 1024,
  },
  {
    origPath: 'public/images/marketplace/throwables/all-throwables-access-v1.png',
    origBytes: 2_061_077,
    origSha: '2abc1609b1e6b68118e0d8a6df255867d6866fce4a7efe48a4416a144722edc8',
    optPath: 'public/images/marketplace/throwables/all-throwables-access-v1-opt-v1.webp',
    maxOptBytes: 320 * 1024,
  },
];

describe('LAW: Phase 2 Wave 2B additive WebP media diet, static Brotli sidecars, and explicit .select() projections', () => {
  const createdTempDirs: string[] = [];

  afterEach(() => {
    while (createdTempDirs.length > 0) {
      const dir = createdTempDirs.pop();
      if (dir && existsSync(dir)) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('preserves all 36 original >=300KB PNGs byte-for-byte while wiring additive *-opt-v1.webp assets within strict byte ceilings', () => {
    expect(WAVE_2B_MEDIA_PAIRS).toHaveLength(36);

    let totalOriginalBytes = 0;
    let totalOptimizedBytes = 0;

    for (const pair of WAVE_2B_MEDIA_PAIRS) {
      const origFull = join(ROOT, pair.origPath);
      expect(existsSync(origFull), `${pair.origPath} must remain untouched`).toBe(true);
      const origSize = statSync(origFull).size;
      expect(origSize, `${pair.origPath} byte size is frozen`).toBe(pair.origBytes);
      expect(sha256File(pair.origPath), `${pair.origPath} sha256 is frozen`).toBe(pair.origSha);
      totalOriginalBytes += origSize;

      const optFull = join(ROOT, pair.optPath);
      expect(existsSync(optFull), `${pair.optPath} must exist`).toBe(true);
      const optBuf = readFileSync(optFull);
      // RIFF....WEBP header verification
      expect(optBuf.subarray(0, 4).toString('ascii')).toBe('RIFF');
      expect(optBuf.subarray(8, 12).toString('ascii')).toBe('WEBP');
      expect(optBuf.length).toBeGreaterThan(1024);
      expect(
        optBuf.length,
        `${pair.optPath} (${optBuf.length}B) exceeded ${pair.maxOptBytes}B ceiling`
      ).toBeLessThanOrEqual(pair.maxOptBytes);
      expect(optBuf.length).toBeLessThan(origSize);
      totalOptimizedBytes += optBuf.length;
    }

    // Aggregate 41.05 MiB -> <= 5.5 MiB (>= 85% byte reduction across the 36 assets)
    expect(totalOriginalBytes).toBe(43_049_094);
    expect(totalOptimizedBytes).toBeLessThanOrEqual(5_500_000);

    const uiCssConsumers: ReadonlyArray<{ file: string; expectedFragments: string[] }> = [
      {
        file: 'src/components/club/DiamondArenaCard.css',
        expectedFragments: ['console/diamond-arena-card-v1/top-opt-v1.webp'],
      },
      {
        file: 'src/components/console/SpadeConsole.css',
        expectedFragments: [
          'console/spade-console-v2/top-opt-v1.webp',
          'console/spade-console-v2/top-flat-opt-v1.webp',
          'console/spade-console-v2/top-diamond-opt-v1.webp',
          'console/spade-console-v2/top-club-opt-v1.webp',
          'console/spade-console-v2/top-vip-v2-opt-v1.webp',
          'console/riveted-console-v2/bottom-opt-v1.webp',
        ],
      },
      {
        file: 'src/components/lobby/PremiumMttRows.css',
        expectedFragments: [
          'chrome-arena-mtt-v1/standard-opt-v1.webp',
          'chrome-arena-mtt-v1/bounty-opt-v1.webp',
          'chrome-arena-mtt-v1/freezeout-opt-v1.webp',
          'chrome-arena-mtt-v1/satellite-opt-v1.webp',
          'chrome-arena-mtt-v1/freeroll-opt-v1.webp',
          'chrome-arena-mtt-v1/lightning-opt-v1.webp',
          'chrome-arena-mtt-v1/deepstack-opt-v1.webp',
          'chrome-arena-mtt-v1/rebuy-opt-v1.webp',
          'chrome-arena-emblems-v2/standard-opt-v1.webp',
          'chrome-arena-emblems-v2/bounty-opt-v1.webp',
          'chrome-arena-emblems-v2/freezeout-opt-v1.webp',
          'chrome-arena-emblems-v2/satellite-opt-v1.webp',
          'chrome-arena-emblems-v2/freeroll-opt-v1.webp',
          'chrome-arena-emblems-v2/deepstack-opt-v1.webp',
          'chrome-arena-emblems-v2/rebuy-opt-v1.webp',
          'chrome-arena-emblems-v2/lightning-opt-v1.webp',
          'game-card-icons/classic-spade-chip-v1-opt-v1.webp',
          'game-card-icons/lightning-chip-v1-opt-v1.webp',
          'game-card-icons/fixed-limit-chip-v1-opt-v1.webp',
        ],
      },
      {
        file: 'src/components/lobby/game-cards/ArenaGameCard.css',
        expectedFragments: ['lobby/lobby-approved-desktop-reference-v3-opt-v1.webp'],
      },
      {
        file: 'src/components/table/BuyInModal.css',
        expectedFragments: ['console/spade-console-v2/top-opt-v1.webp'],
      },
      {
        file: 'src/components/table/InsuranceModal.css',
        expectedFragments: ['console/spade-console-v2/top-opt-v1.webp'],
      },
      {
        file: 'src/pages/marketplace/ItemArt.tsx',
        expectedFragments: ['images/marketplace/throwables/all-throwables-access-v1-opt-v1.webp'],
      },
      {
        file: 'src/pages/VIPPage.tsx',
        expectedFragments: ['images/marketplace/throwables/all-throwables-access-v1-opt-v1.webp'],
      },
    ];

    for (const consumer of uiCssConsumers) {
      const content = readText(consumer.file);
      const uncommented = content.replace(/\/\*[\s\S]*?\*\//g, '');
      for (const fragment of consumer.expectedFragments) {
        expect(uncommented, `${consumer.file} must reference ${fragment}`).toContain(fragment);
        const legacyPngFragment = fragment.replace(/-opt-v1\.webp$/, '.png');
        expect(
          uncommented,
          `${consumer.file} must not load oversized ${legacyPngFragment}`
        ).not.toContain(legacyPngFragment);
      }
    }

    // Access and error states must render even when the artwork cannot load.
    const states = readText('src/components/common/EmptyState.module.css');
    expect(states).not.toMatch(/url\(|clip-path:/);
    expect(states).toContain('--sd-body-outline');
    expect(states).toContain('--sd-body-radius');

    const lobbyRows = readText('src/components/lobby/PremiumMttRows.css');
    expect(lobbyRows).not.toMatch(/(?:date-divider|card|card-featured)-opt-v1\.webp/);
    expect(lobbyRows).toContain('tr.premium-lobby-date > td::after');
    expect(lobbyRows).toContain('linear-gradient(115deg, #103364, #04132b 72%)');

    // The former raster plate is replaced by a resolution-independent control.
    for (const name of ['ClubLobbyCommandTop', 'StickyLobbyFilters', 'LobbyGameSections']) {
      const css = readText('src/components/lobby/' + name + '.css');
      expect(css).not.toMatch(/filter-plate|table-leather-v1|club-nav-shell/);
      expect(css).toContain('linear-gradient(155deg, #103a68, #051935 70%)');
      expect(css).toContain('inset 0 0 0 2px #a3b2be');
    }

    // ManageTab.tsx must retain the canonical DB CHECK constraint URI while SEO OG image stays PNG
    expect(readText('src/pages/marketplace/ManageTab.tsx')).toContain(
      '/hub/club-arena/images/marketplace/throwables/all-throwables-access-v1.png'
    );
    expect(readText('src/lib/seo.ts')).toContain('/images/kings-club-logo.png');
  });

  it('precompresses ONLY immutable content-hashed text assets >= 1024B at Brotli Q11 with exact round-trip fidelity', () => {
    expect(MIN_BROTLI_BYTES).toBe(1024);
    expect(IMMUTABLE_HASHED_TEXT_ASSET_RE.test('index-AbCd1234-v6.js')).toBe(true);
    expect(isEligibleImmutableTextAsset('index-AbCd1234-v6.js')).toBe(true);
    expect(isEligibleImmutableTextAsset('vendor.chunk-9876fedc-v6.css')).toBe(true);
    expect(isEligibleImmutableTextAsset('emblem-a1b2c3d4.svg')).toBe(true);

    // Reject mutable/unhashed/non-text/sidecar paths
    expect(isEligibleImmutableTextAsset('index.html')).toBe(false);
    expect(isEligibleImmutableTextAsset('build-info.json')).toBe(false);
    expect(isEligibleImmutableTextAsset('sw-bus.js')).toBe(false);
    expect(isEligibleImmutableTextAsset('fonts.css')).toBe(false);
    expect(isEligibleImmutableTextAsset('plain.js')).toBe(false);
    expect(isEligibleImmutableTextAsset('index-AbCd1234-v6.js.br')).toBe(false);
    expect(isEligibleImmutableTextAsset('index-AbCd1234-v6.js.map')).toBe(false);
    expect(isEligibleImmutableTextAsset('photo-AbCd1234-v6.webp')).toBe(false);
    expect(isEligibleImmutableTextAsset('nested/index-AbCd1234-v6.js')).toBe(false);

    const distDir = mkdtempSync(join(tmpdir(), 'ca-brotli-law-'));
    createdTempDirs.push(distDir);
    const assetsDir = join(distDir, 'assets');
    mkdirSync(assetsDir, { recursive: true });

    const jsPayload =
      'export function renderLobbyTable(rows) {\n' +
      Array.from(
        { length: 80 },
        (_, i) => `  const row${i} = rows[${i}] ?? { id: "table-${i}", stakes: "1/2 NLH" };`
      ).join('\n') +
      '\n  return rows.length;\n}\n';
    const cssPayload = Array.from(
      { length: 80 },
      (_, i) =>
        `.ca-mtt-card-${i} { display: flex; align-items: center; padding: 12px 16px; color: #f8fafc; }`
    ).join('\n');
    const svgPayload =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">' +
      Array.from(
        { length: 40 },
        (_, i) => `<circle cx="${i * 4}" cy="${i * 4}" r="10" fill="#22d3ee" />`
      ).join('') +
      '</svg>';

    // Eligible hashed text assets (>= 1024B)
    writeFileSync(join(assetsDir, 'index-AbCd1234-v6.js'), jsPayload, 'utf8');
    writeFileSync(join(assetsDir, 'lobby-EfGh5678-v6.css'), cssPayload, 'utf8');
    writeFileSync(join(assetsDir, 'badge-1122aabb.svg'), svgPayload, 'utf8');

    // Ineligible files that MUST NOT receive .br sidecars
    writeFileSync(join(distDir, 'index.html'), '<!doctype html><html>'.repeat(120), 'utf8');
    writeFileSync(
      join(distDir, 'build-info.json'),
      JSON.stringify({ sha: 'deadbeef'.repeat(5), notes: 'x'.repeat(1500) }),
      'utf8'
    );
    writeFileSync(
      join(distDir, 'sw-bus.js'),
      'self.addEventListener("fetch", () => {});\n'.repeat(60),
      'utf8'
    );
    writeFileSync(join(assetsDir, 'tiny-AbCd1234-v6.js'), 'export const x = 1;\n', 'utf8');
    writeFileSync(join(assetsDir, 'plain.js'), jsPayload, 'utf8');
    writeFileSync(join(assetsDir, 'index-AbCd1234-v6.js.map'), '{"version":3}'.repeat(200), 'utf8');
    writeFileSync(join(assetsDir, 'hero-AbCd1234-v6.webp'), Buffer.alloc(2048, 0x55));

    const firstRun = precompressDistBrotli(distDir, { quiet: true });
    expect(firstRun.compressedCount).toBe(3);
    expect(firstRun.skippedSmall).toBe(1);
    expect(firstRun.skippedNonHashed).toBe(2); // plain.js + hero-AbCd1234-v6.webp
    expect(firstRun.brotliBytes).toBeGreaterThan(0);
    expect(firstRun.brotliBytes).toBeLessThan(firstRun.rawBytes);
    expect(firstRun.files).toEqual([
      'badge-1122aabb.svg.br',
      'index-AbCd1234-v6.js.br',
      'lobby-EfGh5678-v6.css.br',
    ]);

    // Round-trip decompression matches original bytes 100%
    expect(
      brotliDecompressSync(readFileSync(join(assetsDir, 'index-AbCd1234-v6.js.br'))).toString(
        'utf8'
      )
    ).toBe(jsPayload);
    expect(
      brotliDecompressSync(readFileSync(join(assetsDir, 'lobby-EfGh5678-v6.css.br'))).toString(
        'utf8'
      )
    ).toBe(cssPayload);
    expect(
      brotliDecompressSync(readFileSync(join(assetsDir, 'badge-1122aabb.svg.br'))).toString('utf8')
    ).toBe(svgPayload);

    // Mutable root & non-eligible files MUST NOT have .br sidecars
    expect(existsSync(join(distDir, 'index.html.br'))).toBe(false);
    expect(existsSync(join(distDir, 'build-info.json.br'))).toBe(false);
    expect(existsSync(join(distDir, 'sw-bus.js.br'))).toBe(false);
    expect(existsSync(join(assetsDir, 'tiny-AbCd1234-v6.js.br'))).toBe(false);
    expect(existsSync(join(assetsDir, 'plain.js.br'))).toBe(false);
    expect(existsSync(join(assetsDir, 'index-AbCd1234-v6.js.map.br'))).toBe(false);
    expect(existsSync(join(assetsDir, 'hero-AbCd1234-v6.webp.br'))).toBe(false);
    expect(existsSync(join(assetsDir, 'index-AbCd1234-v6.js.br.br'))).toBe(false);

    // Deterministic idempotency for origin additive pool safety
    const firstHash = createHash('sha256')
      .update(readFileSync(join(assetsDir, 'index-AbCd1234-v6.js.br')))
      .digest('hex');
    const secondRun = precompressDistBrotli(distDir, { quiet: true });
    const secondHash = createHash('sha256')
      .update(readFileSync(join(assetsDir, 'index-AbCd1234-v6.js.br')))
      .digest('hex');
    expect(secondRun.compressedCount).toBe(3);
    expect(secondHash).toBe(firstHash);
  });

  it('wires precompress-dist-brotli into build:ci, excludes .br sidecars from bundle-size.mjs, and serves precompressed br gzip on Caddyfile @pooled', () => {
    const pkg = JSON.parse(readText('package.json')) as { scripts: Record<string, string> };
    const buildCi = pkg.scripts['build:ci'] ?? '';
    expect(buildCi).toContain('node scripts/precompress-dist-brotli.mjs');
    expect(buildCi.indexOf('node scripts/optimize-dist-media.mjs')).toBeLessThan(
      buildCi.indexOf('node scripts/precompress-dist-brotli.mjs')
    );
    expect(buildCi.indexOf('node scripts/precompress-dist-brotli.mjs')).toBeLessThan(
      buildCi.indexOf('node scripts/stamp-build-provenance.mjs')
    );

    const bundleSizeSrc = readText('scripts/ci/bundle-size.mjs');
    expect(bundleSizeSrc).toContain("f.endsWith('.js') || f.endsWith('.css')");
    expect('index-AbCd1234-v6.js.br'.endsWith('.js')).toBe(false);
    expect('lobby-EfGh5678-v6.css.br'.endsWith('.css')).toBe(false);

    const caddyfile = readText('infra/ca-origin/Caddyfile');
    expect(caddyfile).toContain('encode zstd gzip');
    expect(caddyfile).not.toMatch(/^\s*encode\b.*\bbr\b/m);
    expect(caddyfile).toMatch(
      /handle\s+@pooled\s*\{[\s\S]*?file_server\s*\{\s*precompressed\s+br\s+gzip\s*\}/
    );

    const installer = readText('.github/scripts/origin-config-install.sh');
    expect(installer).toContain('79c44ff03495ed655c0eeb237b78cc10d06e912305e0ebe349b26b12a4ad1556');
  });

  it('enforces explicit verified .select() column projections in useUserTableSettings, AgentService, DisputeService, StatsWorkspaceService, and TournamentService', () => {
    // 1. useUserTableSettings
    const settingsCols = USER_TABLE_SETTINGS_COLUMNS.split(',').map((c) => c.trim());
    expect(settingsCols).not.toContain('*');
    for (const key of Object.keys(DEFAULT_USER_TABLE_SETTINGS)) {
      expect(settingsCols).toContain(key);
    }
    expect(settingsCols).toContain('settings_touched');
    const settingsSrc = readText('src/hooks/useUserTableSettings.ts');
    expect(settingsSrc).not.toContain(".select('*')");
    expect(settingsSrc).toContain('.select(USER_TABLE_SETTINGS_COLUMNS)');
    expect(settingsSrc).toContain('row.settings_touched');

    // 2. AgentService
    const agentCols = AGENT_SELECT_COLUMNS.split(',').map((c) => c.trim());
    expect(agentCols).not.toContain('*');
    expect(agentCols).toHaveLength(22);
    expect(agentCols).toEqual(
      expect.arrayContaining([
        'id',
        'user_id',
        'club_id',
        'membership_id',
        'role',
        'status',
        'commission_rate',
        'player_rakeback_rate',
        'business_balance',
        'player_balance',
        'promo_balance',
        'lifetime_earnings',
      ])
    );
    const agentSrc = readText('src/services/AgentService.ts');
    expect(agentSrc).not.toContain(".select('*')");
    expect(agentSrc.match(/\.select\(AGENT_SELECT_COLUMNS\)/g) ?? []).toHaveLength(2);

    // 3. DisputeService behavioral parser + column projection check
    const disputeCols = DISPUTE_SELECT_COLUMNS.split(',').map((c) => c.trim());
    expect(disputeCols).not.toContain('*');
    expect(disputeCols).toHaveLength(14);
    const parsedDispute = parseDispute({
      id: 'disp-001',
      submitted_by: 'user-001',
      submitter_name: 'Alex Grinder',
      target_type: 'cashout_request',
      target_id: 'cashout-123',
      club_id: 'club-001',
      amount: '125.50',
      reason: 'Cashout receipt mismatch',
      status: 'open',
      assigned_to: null,
      resolution: null,
      created_at: '2026-12-18T12:00:00.000Z',
      updated_at: '2026-12-18T12:05:00.000Z',
      resolved_at: null,
    });
    expect(parsedDispute.amount).toBe(125.5);
    expect(parsedDispute.status).toBe('open');
    expect(parsedDispute.targetType).toBe('cashout_request');
    const disputeSrc = readText('src/services/DisputeService.ts');
    expect(disputeSrc).not.toContain(".select('*')");
    expect(disputeSrc.match(/\.select\(DISPUTE_SELECT_COLUMNS\)/g) ?? []).toHaveLength(3);

    // 4. StatsWorkspaceService
    const workspaceKeys = Object.keys(STATS_WORKSPACE_COLUMNS) as Array<
      keyof typeof STATS_WORKSPACE_COLUMNS
    >;
    expect(workspaceKeys).toEqual([
      'reports',
      'leaks',
      'goals',
      'goalProgress',
      'collections',
      'collectionHands',
      'preferences',
      'alertRules',
    ]);
    for (const key of workspaceKeys) {
      const cols = STATS_WORKSPACE_COLUMNS[key].split(',').map((c) => c.trim());
      expect(cols.length).toBeGreaterThan(0);
      expect(cols).not.toContain('*');
    }
    const workspaceSrc = readText('src/services/StatsWorkspaceService.ts');
    expect(workspaceSrc).not.toContain(".select('*')");

    // 5. TournamentService createFinalTable count-only query uses head: true
    const tournamentSrc = readText('src/services/TournamentService.ts');
    expect(tournamentSrc).toContain(".select('*', { count: 'exact', head: true })");
  });
});
