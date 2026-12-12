/**
 * CROSS-BROWSER DESKTOP ERGONOMICS, LANDSCAPE OVAL, WING DOCKS & HIGH-CONTRAST DECK
 * Runs in BOTH Chromium and WebKit (`webkit-footer` in playwright.config.ts) directly
 * against the real shipped stylesheets, attaching visual snapshot evidence for audit.
 */
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { landscapeSeatLayoutFor } from '../../src/lib/desktopLandscapeGeometry';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const readCss = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

const DESKTOP_CSS = [
  readCss('src/styles/design-tokens.css'),
  readCss('src/pages/TablePage.css'),
  readCss('src/components/table/SeatSlot.css'),
  readCss('src/components/table/CardImage.css'),
  readCss('src/components/table/ActionPanel.css'),
  readCss('src/components/table/TableChat.css'),
  readCss('src/components/table/HandHistoryPanel.css'),
  readCss('src/components/table/DesktopLeftDock.css'),
  readCss('src/pages/MultiTablePage.css'),
].join('\n');

test.describe('Phase 3C cross-browser desktop landscape, docks, urgent strip & high-contrast deck', () => {
  test('widescreen landscape oval (1440x900) spreads 9-max seats horizontally without overlapping the board', async ({
    page,
  }, testInfo) => {
    const seats = landscapeSeatLayoutFor(9);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.setContent(`<!doctype html><html><head><style>
      * { box-sizing: border-box; animation: none !important; transition: none !important; }
      html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #000; overflow: hidden; }
      ${DESKTOP_CSS}
    </style></head><body>
      <div class="table-page table-page--desktop-landscape" data-hero="true" data-seats="9">
        <div class="table-container" style="display:flex;align-items:center;justify-content:center;width:100vw;height:100vh;">
          <div class="table-scaler" style="position:relative;">
            <img class="table-art" alt="" />
            <div class="table-surface">
              <div class="community-area" style="position:absolute;left:50%;transform:translate(-50%,-50%);display:flex;gap:6px;height:86px;">
                <div class="card-image card-image--md" style="background:#fff;"></div>
                <div class="card-image card-image--md" style="background:#fff;"></div>
                <div class="card-image card-image--md" style="background:#fff;"></div>
                <div class="card-image card-image--md" style="background:#fff;"></div>
                <div class="card-image card-image--md" style="background:#fff;"></div>
              </div>
            </div>
            ${seats
              .map(
                (p, idx) => `
              <div class="seat-wrapper${idx === 0 ? ' seat-wrapper--hero' : ''}" data-seat-idx="${idx}" style="position:absolute;left:${p.x}%;top:${p.y}%;transform:translate(-50%,-50%);">
                <div class="seat__info" style="width:92px;height:44px;background:#121826;border:1px solid rgba(255,255,255,0.2);border-radius:8px;">P${idx + 1}</div>
              </div>`
              )
              .join('')}
          </div>
        </div>
      </div>
    </body></html>`);

    const metrics = await page.evaluate(() => {
      const scaler = document.querySelector('.table-scaler')!.getBoundingClientRect();
      const artOpacity = getComputedStyle(document.querySelector('.table-art')!).opacity;
      const surface = document.querySelector('.table-surface')!.getBoundingClientRect();
      const board = document.querySelector('.community-area')!.getBoundingClientRect();
      const seatRects = Array.from(document.querySelectorAll('.seat__info')).map((el) =>
        el.getBoundingClientRect()
      );
      const overlapsBoard = seatRects.filter(
        (r) =>
          r.right > board.left + 2 &&
          r.left < board.right - 2 &&
          r.bottom > board.top + 2 &&
          r.top < board.bottom - 2
      ).length;
      const outOfBounds = seatRects.filter(
        (r) =>
          r.left < -2 ||
          r.right > window.innerWidth + 2 ||
          r.top < -2 ||
          r.bottom > window.innerHeight + 2
      ).length;
      return {
        ratio: scaler.width / Math.max(1, scaler.height),
        surfaceWidth: surface.width,
        surfaceHeight: surface.height,
        artOpacity,
        overlapsBoard,
        outOfBounds,
      };
    });

    expect(metrics.ratio).toBeGreaterThan(1.45);
    expect(metrics.surfaceWidth).toBeGreaterThan(metrics.surfaceHeight * 1.25);
    expect(metrics.artOpacity).toBe('0');
    expect(metrics.overlapsBoard).toBe(0);
    expect(metrics.outOfBounds).toBe(0);

    const png = await page.screenshot();
    await testInfo.attach('landscape-oval-1440x900', { body: png, contentType: 'image/png' });
  });

  test('left-wing dock and right-wing hand history clear the center table cleanly at 1600x900', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.setContent(`<!doctype html><html><head><style>
      * { box-sizing: border-box; animation: none !important; transition: none !important; }
      html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #000; overflow: hidden; }
      ${DESKTOP_CSS}
    </style></head><body>
      <div class="table-page" data-hero="true" data-seats="9" data-desktop-high-contrast="1">
        <div class="table-container" style="display:flex;align-items:center;justify-content:center;width:100vw;height:100vh;">
          <div class="table-scaler" style="width:520px;height:820px;position:relative;background:#0a2a1e;">
            <div class="seat__cards seat__cards--hero" style="position:absolute;bottom:20px;left:50%;transform:translateX(-50%);display:flex;gap:4px;">
              <div class="seat__card"><div class="card-image card-image--md"><img class="card-image__img" alt="" /></div></div>
            </div>
            <div class="seat__cards seat__cards--opponent" style="position:absolute;top:40px;left:40px;display:flex;gap:2px;">
              <div class="card-image card-image--xs card-image--back"><div class="card-back card-back--classic_red"></div></div>
            </div>
          </div>
        </div>
        <aside class="desktop-left-dock"><div class="desktop-left-dock__body">Session Dock</div></aside>
        <div class="hh-backdrop"></div>
        <div class="hh-panel" role="dialog" aria-label="Hand History">Hand History Wing</div>
      </div>
    </body></html>`);

    const metrics = await page.evaluate(() => {
      const scaler = document.querySelector('.table-scaler')!.getBoundingClientRect();
      const leftDock = document.querySelector('.desktop-left-dock')!.getBoundingClientRect();
      const rightPanel = document.querySelector('.hh-panel')!.getBoundingClientRect();
      const backdropPe = getComputedStyle(document.querySelector('.hh-backdrop')!).pointerEvents;
      const heroCardStyle = getComputedStyle(
        document.querySelector('.seat__cards--hero .seat__card')!
      );
      const cardBackStyle = getComputedStyle(
        document.querySelector('.card-image--back .card-back')!
      );
      return {
        leftDockRight: leftDock.right,
        scalerLeft: scaler.left,
        scalerRight: scaler.right,
        rightPanelLeft: rightPanel.left,
        backdropPe,
        heroWillChange: heroCardStyle.willChange,
        cardBackBorderWidth: parseFloat(cardBackStyle.borderTopWidth),
      };
    });

    expect(metrics.leftDockRight).toBeLessThanOrEqual(metrics.scalerLeft);
    expect(metrics.rightPanelLeft).toBeGreaterThanOrEqual(metrics.scalerRight);
    expect(metrics.backdropPe).toBe('none');
    expect(metrics.heroWillChange).toBe('auto');
    expect(metrics.cardBackBorderWidth).toBeGreaterThanOrEqual(1.5);

    const png = await page.screenshot();
    await testInfo.attach('wings-and-high-contrast-1600x900', {
      body: png,
      contentType: 'image/png',
    });
  });

  test('urgent action queue strip and idle-pane pacing work cleanly in 1x2 desktop multi-table grid', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.setContent(`<!doctype html><html><head><style>
      * { box-sizing: border-box; }
      html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #000; overflow: hidden; }
      @keyframes testPulse { from { opacity: 0.6; } to { opacity: 1; } }
      .seat__avatar-ring { animation: testPulse 1s infinite; }
      ${DESKTOP_CSS}
    </style></head><body>
      <div class="multi-table-page">
        <div class="multi-table-page__urgent-strip" role="region" aria-label="Action Needed Queue">
          <span class="multi-table-page__urgent-kicker">Action Queue (Alt+U)</span>
          <div class="multi-table-page__urgent-list">
            <button type="button" class="multi-table-page__urgent-pill multi-table-page__urgent-pill--critical">
              <span class="multi-table-page__urgent-name">PLO 5/10</span>
              <span class="multi-table-page__urgent-clock">4s</span>
            </button>
          </div>
        </div>
        <div class="multi-table-grid multi-table-grid--desktop-interactive multi-table-grid--cols-2-row-1" style="flex:1;display:grid;">
          <div class="multi-table-grid__cell multi-table-grid__cell--interactive multi-table-grid__cell--active multi-table-grid__cell--turn">
            <div class="seat__avatar-ring" id="active-ring"></div>
          </div>
          <div class="multi-table-grid__cell multi-table-grid__cell--interactive multi-table-grid__cell--idle-pane">
            <div class="seat__avatar-ring" id="idle-ring"></div>
          </div>
        </div>
      </div>
    </body></html>`);

    const state = await page.evaluate(() => {
      const strip = document
        .querySelector('.multi-table-page__urgent-strip')!
        .getBoundingClientRect();
      const grid = document.querySelector('.multi-table-grid')!.getBoundingClientRect();
      const activePlay = getComputedStyle(
        document.getElementById('active-ring')!
      ).animationPlayState;
      const idlePlay = getComputedStyle(document.getElementById('idle-ring')!).animationPlayState;
      return { stripBottom: strip.bottom, gridTop: grid.top, activePlay, idlePlay };
    });

    expect(state.stripBottom).toBeLessThanOrEqual(state.gridTop + 1);
    expect(state.activePlay).toBe('running');
    expect(state.idlePlay).toBe('paused');
  });
});
