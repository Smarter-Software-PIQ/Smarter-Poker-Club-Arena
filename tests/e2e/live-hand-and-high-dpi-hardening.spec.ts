/**
 * Playwright E2E Hardening Suite:
 *   (a) topBannerSlot priority arbitration & click-through safety
 *   (b) live-hand deferral of break popups until fold
 *   (c) Windows High-DPI (1366x768 @ 1.25x and 1536x864 @ 1.5x DPR) layout
 *       bounds with zero watermark/banner/seat overlap.
 */
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {
  claimTopBannerSlot,
  getActiveTopBannerSlot,
  releaseTopBannerSlot,
  _resetTopBannerSlotForTests,
} from '../../src/lib/topBannerSlot';
import { heroHasLiveHandForBreakPopup } from '../../src/utils/liveHandBreakGuard';
import { computeDesktopTableFit } from '../../src/lib/desktopTableFit';

const announcementCss = fs.readFileSync(
  path.join(process.cwd(), 'src/components/table/TournamentAnnouncementOverlay.css'),
  'utf8'
);
const tableCss = fs.readFileSync(path.join(process.cwd(), 'src/pages/TablePage.css'), 'utf8');

test.describe('Live-Hand, Top-Banner Slot & Windows High-DPI Hardening', () => {
  test('(a) topBannerSlot priority arbitration & click-through safety over table controls', async ({
    page,
  }) => {
    _resetTopBannerSlotForTests();
    claimTopBannerSlot('fit-hint', 'desktop-fit-hint');
    expect(getActiveTopBannerSlot()?.id).toBe('fit-hint');

    claimTopBannerSlot('hfh', 'tournament-status');
    expect(getActiveTopBannerSlot()?.id).toBe('hfh');

    claimTopBannerSlot('maint', 'maintenance-break');
    expect(getActiveTopBannerSlot()?.id).toBe('maint');

    claimTopBannerSlot('conn', 'connection');
    expect(getActiveTopBannerSlot()?.id).toBe('conn');

    releaseTopBannerSlot('conn');
    expect(getActiveTopBannerSlot()?.id).toBe('maint');
    _resetTopBannerSlotForTests();

    await page.setViewportSize({ width: 1366, height: 768 });
    await page.setContent(`
      <style>
        * { box-sizing: border-box; }
        body { margin: 0; width: 100vw; height: 100vh; position: relative; background: #070b12; }
        ${announcementCss}
        .table-action-fold {
          position: fixed;
          top: 12px;
          left: 12px;
          z-index: 10;
          width: 120px;
          height: 44px;
        }
        .desktop-fit-hint {
          position: fixed;
          top: 8px;
          left: 50%;
          transform: translateX(-50%);
          z-index: 350;
          pointer-events: none;
          display: inline-flex;
          gap: 8px;
          padding: 6px 12px;
        }
        .desktop-fit-hint__action { pointer-events: auto; }
      </style>
      <button id="fold-btn" class="table-action-fold" onclick="window.__foldClicked = (window.__foldClicked || 0) + 1">Fold</button>
      <div class="tournamentAnnouncement compact visible">
        <div class="announcementContent">
          <div class="announcementTitle">Hand For Hand</div>
          <button id="dismiss-btn" class="announcementDismiss" onclick="window.__dismissClicked = (window.__dismissClicked || 0) + 1">×</button>
        </div>
      </div>
    `);

    // Clicking the underlying table control succeeds even while compact banner is mounted at z-index: 100.
    await page.locator('#fold-btn').click();
    const foldClicks = await page.evaluate(() => (window as any).__foldClicked || 0);
    expect(foldClicks).toBe(1);

    // Clicking the banner's own interactive dismiss button also succeeds.
    await page.locator('#dismiss-btn').click();
    const dismissClicks = await page.evaluate(() => (window as any).__dismissClicked || 0);
    expect(dismissClicks).toBe(1);
  });

  test('(b) live-hand deferral keeps break popups hidden until hero folds or hand completes', async ({
    page,
  }) => {
    const liveHand = heroHasLiveHandForBreakPopup({
      isHandInProgress: true,
      heroHandIsOver: false,
      heroStatus: 'active',
      heroCardCount: 2,
    });
    expect(liveHand).toBe(true);

    const afterFold = heroHasLiveHandForBreakPopup({
      isHandInProgress: true,
      heroHandIsOver: false,
      heroStatus: 'folded',
      heroCardCount: 2,
    });
    expect(afterFold).toBe(false);

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.setContent(`
      <div id="table-root">
        <div id="break-popup" style="display: ${liveHand ? 'none' : 'flex'}">Tournament Break</div>
        <button id="fold-action">Fold</button>
      </div>
      <script>
        document.getElementById('fold-action').addEventListener('click', () => {
          document.getElementById('break-popup').style.display = 'flex';
        });
      </script>
    `);

    await expect(page.locator('#break-popup')).toBeHidden();
    await page.locator('#fold-action').click();
    await expect(page.locator('#break-popup')).toBeVisible();
  });

  for (const profile of [
    { label: 'Windows 1366x768 @ 1.25x DPR', width: 1366, height: 768, dpr: 1.25 },
    { label: 'Windows 1536x864 @ 1.5x DPR', width: 1536, height: 864, dpr: 1.5 },
  ]) {
    test(`(c) ${profile.label}: zero watermark/banner/seat overlap`, async ({ browser }) => {
      const context = await browser.newContext({
        viewport: { width: profile.width, height: profile.height },
        deviceScaleFactor: profile.dpr,
      });
      const page = await context.newPage();
      try {
        const fit = computeDesktopTableFit({
          viewportWidth: profile.width,
          viewportHeight: profile.height,
          slotWidth: profile.width,
          slotHeight: profile.height,
          mode: 'auto',
          finePointer: true,
          hoverCapable: true,
          screenWidth: Math.round(profile.width * profile.dpr),
          devicePixelRatio: profile.dpr,
        });
        expect(fit.eligible).toBe(true);
        expect(fit.active).toBe(true);
        expect(fit.stageHeightPx * fit.scale).toBeLessThanOrEqual(profile.height + 1);
        expect(fit.stageWidthPx * fit.scale).toBeLessThanOrEqual(profile.width + 1);

        await page.setContent(`
          <style>
            * { box-sizing: border-box; animation: none !important; }
            body { margin: 0; overflow: hidden; background: #070b12; }
            ${tableCss}
            .stage-wrap {
              position: relative;
              width: ${profile.width}px;
              height: ${profile.height}px;
              overflow: hidden;
            }
            .seat-top-plate {
              position: absolute;
              top: 64px;
              left: 50%;
              transform: translateX(-50%);
              width: 140px;
              height: 44px;
              background: #141c2b;
            }
            .watermark-wrap {
              position: absolute;
              top: 50%;
              left: 50%;
              transform: translate(-50%, -50%);
            }
            .seat-hero-plate {
              position: absolute;
              bottom: 72px;
              left: 50%;
              transform: translateX(-50%);
              width: 160px;
              height: 48px;
              background: #141c2b;
            }
          </style>
          <div class="stage-wrap table-page table-page--desktop-stage">
            <div class="desktop-fit-hint" role="status">
              <span class="desktop-fit-hint__text">Auto-Fit Active (${Math.round(fit.scale * 100)}%) For Your Display Scale</span>
              <button type="button" class="desktop-fit-hint__action">Fix Display</button>
              <button type="button" class="desktop-fit-hint__dismiss" aria-label="Dismiss Auto-Fit Tip">×</button>
            </div>
            <div class="seat-top-plate">Seat 1</div>
            <div class="watermark-wrap">
              <div class="table-brand__line table-brand__line--level">Action NLH 1/2 + BB Ante</div>
              <div class="table-brand__line table-brand__line--identity">Club Arena</div>
            </div>
            <div class="seat-hero-plate">Hero</div>
          </div>
        `);

        const bannerRect = await page.locator('.desktop-fit-hint').boundingBox();
        const topSeatRect = await page.locator('.seat-top-plate').boundingBox();
        const heroSeatRect = await page.locator('.seat-hero-plate').boundingBox();
        const watermarkRect = await page.locator('.watermark-wrap').boundingBox();

        expect(bannerRect).not.toBeNull();
        expect(topSeatRect).not.toBeNull();
        expect(heroSeatRect).not.toBeNull();
        expect(watermarkRect).not.toBeNull();
        // Top banner never collides with top seat plate.
        expect(bannerRect!.y + bannerRect!.height).toBeLessThanOrEqual(topSeatRect!.y);
        // The felt watermark, drawn with the real caption styles, clears both plates.
        expect(watermarkRect!.height).toBeGreaterThan(0);
        expect(watermarkRect!.y).toBeGreaterThanOrEqual(topSeatRect!.y + topSeatRect!.height);
        expect(watermarkRect!.y + watermarkRect!.height).toBeLessThanOrEqual(heroSeatRect!.y);
        // Hero plate stays strictly inside the viewport height.
        expect(heroSeatRect!.y + heroSeatRect!.height).toBeLessThanOrEqual(profile.height);
      } finally {
        await context.close();
      }
    });
  }
});
