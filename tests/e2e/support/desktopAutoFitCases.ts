/**
 * DESKTOP AUTO-FIT, CARD-BACK VISIBILITY, BOUNTY LAYERING & ALL-IN BANNER
 * — measured in a real browser (2026-12-11).
 *
 * Registered by tests/e2e/table-proportions.spec.ts so it runs in the required
 * `CSS Beat E2E` gate automatically. Reproduces the Windows Chrome constrained
 * desktop viewports reported by "the rake" (1280x570, 1366x618, 1536x714,
 * 900x700) alongside native 1920x1080 in both 9-max Tournament and 6-max Cash.
 */
import type { expect as expectType, test as testType } from '@playwright/test';
import { buildSync } from 'esbuild';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface DesktopAutoFitHarness {
  css: string;
  root: string;
}

const DESKTOP_VIEWPORTS = [
  { label: 'Windows 1080p @150%', width: 1280, height: 570 },
  { label: 'Windows 768p laptop', width: 1366, height: 618 },
  { label: 'Windows 1080p @125%', width: 1536, height: 714 },
  { label: 'Narrow desktop 900x700', width: 900, height: 700 },
  { label: 'Native 1080p', width: 1920, height: 1080 },
] as const;

export function registerDesktopAutoFitCases(
  test: typeof testType,
  expect: typeof expectType,
  { css, root }: DesktopAutoFitHarness
) {
  const tournamentCss = readFileSync(
    resolve(root, 'src/components/tournament/TournamentHUD.css'),
    'utf8'
  );
  const multiTableCss = readFileSync(resolve(root, 'src/pages/MultiTablePage.css'), 'utf8');
  const tableChatCss = readFileSync(resolve(root, 'src/components/table/TableChat.css'), 'utf8');
  const handHistoryCss = readFileSync(
    resolve(root, 'src/components/table/HandHistoryPanel.css'),
    'utf8'
  );
  const leftDockCss = readFileSync(
    resolve(root, 'src/components/table/DesktopLeftDock.css'),
    'utf8'
  );
  const cardImageCss = readFileSync(resolve(root, 'src/components/table/CardImage.css'), 'utf8');
  const fullCss = `${css}\n${tournamentCss}`;
  const phase2Css = `${fullCss}\n${multiTableCss}\n${tableChatCss}\n${handHistoryCss}\n${leftDockCss}\n${cardImageCss}`;

  const bundle = buildSync({
    stdin: {
      contents: `
        export { computeDesktopTableFit, isDesktopViewportEligible } from './src/lib/desktopTableFit';
        export { computeDesktopGridLayout } from './src/lib/desktopMultiTable';
        export { landscapeSeatLayoutFor } from './src/lib/desktopLandscapeGeometry';
        export { seatLayoutFor, rotateSeatsForHero, seatCardSide } from './src/lib/tableSeatGeometry';
        export { fitSeatToViewport, seatPodPx, scalerLayoutLeftPx } from './src/components/table/tableGeometry';
      `,
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true,
    treeShaking: true,
    format: 'iife',
    globalName: 'DesktopFitLab',
    platform: 'browser',
    define: {
      'import.meta.env': '{"BASE_URL":"/","MODE":"test","DEV":false,"PROD":true}',
    },
    write: false,
    logLevel: 'silent',
  }).outputFiles[0].text;

  test.describe('desktop canonical auto-fit, card backs, bounties & ALL IN banner', () => {
    for (const vp of DESKTOP_VIEWPORTS) {
      for (const config of [
        { label: '9-max Tournament', seats: 9, tournament: true, cardsPerSeat: 2 },
        { label: '6-max PLO6 Cash', seats: 6, tournament: false, cardsPerSeat: 6 },
      ]) {
        test(`${vp.label} (${vp.width}x${vp.height}), ${config.label}: auto-fit prevents seat/board collisions and keeps opponent card backs visible`, async ({
          page,
        }) => {
          const slotHeight = vp.height - 49; // Embedded under MultiTablePage tab bar
          await page.setViewportSize({ width: vp.width, height: vp.height });
          await page.setContent(`<!doctype html><html><head>
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <style>
              * { box-sizing: border-box; animation: none !important; transition: none !important; }
              html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #000; }
              .mtp-slot-sim { position: fixed; top: 49px; left: 0; right: 0; bottom: 0; overflow: hidden; }
              ${fullCss}
            </style>
          </head><body>
            <div class="mtp-slot-sim">
              <div class="table-page table-page--embedded${config.tournament ? ' table-page--tournament' : ''}" data-hero="true" data-seats="${config.seats}">
                <div class="table-room-blur"></div>
                <div class="table-page__stage">
                  <div class="table-container">
                    <div class="table-scaler">
                      <div class="community-area" style="position:absolute;left:50%;top:42.5%;transform:translate(-50%,-50%);display:flex;gap:4px;width:72%;height:12%;">
                        <div class="community-card" style="flex:1;background:#fff;border-radius:4px;"></div>
                        <div class="community-card" style="flex:1;background:#fff;border-radius:4px;"></div>
                        <div class="community-card" style="flex:1;background:#fff;border-radius:4px;"></div>
                        <div class="community-card" style="flex:1;background:#fff;border-radius:4px;"></div>
                        <div class="community-card" style="flex:1;background:#fff;border-radius:4px;"></div>
                      </div>
                      <div class="allin-banner" style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;">
                        <span class="allin-banner__text">ALL IN</span>
                      </div>
                    </div>
                  </div>
                  <div class="action-panel-wrapper">
                    <div class="action-panel">
                      <div class="action-row">
                        <button class="action-btn"><span class="action-btn__label">Fold</span></button>
                        <button class="action-btn"><span class="action-btn__label">Call</span></button>
                        <button class="action-btn"><span class="action-btn__label">Raise</span></button>
                      </div>
                    </div>
                  </div>
                  ${
                    config.tournament
                      ? '<div class="tournament-dock" style="height:var(--sp-tdock-now, 80px);"><div class="tournament-dock__strip">Level 10</div></div>'
                      : ''
                  }
                </div>
                <div class="modal-overlay" style="position:fixed;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;">
                  <div class="modal-content" style="width:420px;height:780px;background:#0d1117;">Modal</div>
                </div>
              </div>
            </div>
          </body></html>`);

          await page.addScriptTag({ content: bundle });

          const measured = await page.evaluate(
            ({ seats, cardsPerSeat, vpWidth, vpHeight, slotHeight }) => {
              const Lab = (window as unknown as { DesktopFitLab: any }).DesktopFitLab;
              const pageEl = document.querySelector<HTMLElement>('.table-page')!;
              const stageEl = document.querySelector<HTMLElement>('.table-page__stage')!;
              const scaler = document.querySelector<HTMLElement>('.table-scaler')!;

              const fit = Lab.computeDesktopTableFit({
                viewportWidth: vpWidth,
                viewportHeight: vpHeight,
                slotWidth: vpWidth,
                slotHeight,
                mode: 'auto',
              });

              if (fit.active) {
                for (const cls of fit.stageClass.split(' ').filter(Boolean)) {
                  pageEl.classList.add(cls);
                }
                stageEl.classList.add('table-page__stage--active');
                stageEl.style.width = `${fit.stageWidthPx}px`;
                stageEl.style.height = `${fit.stageHeightPx}px`;
                stageEl.style.transform = `scale(${fit.scale})`;
                stageEl.style.transformOrigin = 'top left';
              }

              // Read layout-space (unscaled) scaler size the same way TablePage's
              // ResizeObserver entry.contentRect does.
              const unscaledW = scaler.clientWidth;
              const unscaledH = scaler.clientHeight;
              scaler.style.setProperty('--table-w', `${unscaledW}px`);

              const sr = scaler.getBoundingClientRect();
              const layoutLeft = sr.left / (fit.active ? fit.scale : 1);
              const rotated = Lab.rotateSeatsForHero(Lab.seatLayoutFor(seats), 1);
              const stageW = fit.active ? fit.stageWidthPx : vpWidth;

              for (let i = 0; i < seats; i++) {
                const seatNum = i + 1;
                const hero = seatNum === 1;
                const rawPos = rotated[i].pos;
                const pos = Lab.fitSeatToViewport(
                  rawPos,
                  { w: unscaledW, h: unscaledH },
                  stageW,
                  Lab.seatPodPx(stageW, hero, unscaledW, {
                    seats,
                    canvasHeightPx: unscaledH,
                  }),
                  layoutLeft,
                  seats
                );

                const wrapper = document.createElement('div');
                wrapper.className = `seat-wrapper${hero ? ' seat-wrapper--hero' : ''}${
                  pos.y < 20 ? ' seat-wrapper--cap seat-wrapper--top' : ''
                }`;
                wrapper.style.left = `${pos.x}%`;
                wrapper.style.top = `${pos.y}%`;

                const side = Lab.seatCardSide(pos.x, pos.y);
                const cardsHtml = hero
                  ? `<div class="seat__cards seat__cards--hero">${Array.from(
                      { length: cardsPerSeat },
                      () => `<div class="seat__card seat__card--face"></div>`
                    ).join('')}</div>`
                  : `<div class="seat__cards seat__cards--opponent" style="--vh-n:${cardsPerSeat}">${Array.from(
                      { length: cardsPerSeat },
                      (_, idx) =>
                        `<div class="seat__card seat__card--back" style="--vh-i:${idx}"></div>`
                    ).join('')}</div>`;

                wrapper.innerHTML = `
                  <div class="seat${hero ? ' seat--hero' : ''} seat--in-hand seat--cards-${side}" data-seat-num="${seatNum}">
                    ${cardsHtml}
                    <div class="seat__avatar-wrap">
                      <div class="seat__avatar"></div>
                    </div>
                    <div class="seat__info">
                      <span class="seat__name">Player_${seatNum}</span>
                      <span class="seat__stack">12,600</span>
                    </div>
                    ${
                      !hero
                        ? '<div class="seat__bounty"><span class="seat__bounty-val">+11.04</span></div>'
                        : ''
                    }
                  </div>
                `;
                scaler.append(wrapper);
              }

              // Force synchronous layout flush
              void scaler.offsetHeight;

              const rectOf = (el: Element) => {
                const r = el.getBoundingClientRect();
                return {
                  left: r.left,
                  top: r.top,
                  right: r.right,
                  bottom: r.bottom,
                  width: r.width,
                  height: r.height,
                };
              };
              const intersects = (
                a: ReturnType<typeof rectOf>,
                b: ReturnType<typeof rectOf>,
                pad = 0
              ) =>
                a.left + pad < b.right &&
                b.left + pad < a.right &&
                a.top + pad < b.bottom &&
                b.top + pad < a.bottom;

              const plates = Array.from(scaler.querySelectorAll('.seat__info')).map((el) => ({
                seat: el.closest<HTMLElement>('.seat')!.dataset.seatNum!,
                rect: rectOf(el),
              }));
              const board = rectOf(scaler.querySelector('.community-area')!);

              const plateOverlaps: string[] = [];
              for (let a = 0; a < plates.length; a++) {
                if (intersects(plates[a].rect, board, 2)) {
                  plateOverlaps.push(`seat ${plates[a].seat} overlaps community board`);
                }
                for (let b = a + 1; b < plates.length; b++) {
                  if (intersects(plates[a].rect, plates[b].rect, 2)) {
                    plateOverlaps.push(`seat ${plates[a].seat} overlaps seat ${plates[b].seat}`);
                  }
                }
              }

              const outOfViewport = plates
                .filter(
                  (p) =>
                    p.rect.left < -1 ||
                    p.rect.right > vpWidth + 1 ||
                    p.rect.top < 48 ||
                    p.rect.bottom > vpHeight + 1
                )
                .map((p) => `seat ${p.seat} (${JSON.stringify(p.rect)})`);

              const heroPlate = plates.find((p) => p.seat === '1')!.rect;
              const actionBar = rectOf(document.querySelector('.action-panel')!);

              const opponentCardChecks = Array.from(
                scaler.querySelectorAll<HTMLElement>('.seat:not(.seat--hero)')
              ).map((seat) => {
                const card = seat.querySelector<HTMLElement>('.seat__cards--opponent .seat__card')!;
                const avatar = rectOf(seat.querySelector('.seat__avatar-wrap')!);
                const bounty = rectOf(seat.querySelector('.seat__bounty')!);
                const cardRect = rectOf(card);
                return {
                  seat: seat.dataset.seatNum!,
                  unscaledCardH: parseFloat(getComputedStyle(card).height),
                  renderedCardH: cardRect.height,
                  overlapsAvatar: intersects(cardRect, avatar, 2),
                  overlapsBounty: intersects(cardRect, bounty, 2),
                };
              });

              // Also check revealed showdown z-index against bounty pill
              const firstVillain = scaler.querySelector<HTMLElement>('.seat:not(.seat--hero)')!;
              const cardsEl = firstVillain.querySelector<HTMLElement>('.seat__cards--opponent')!;
              cardsEl.classList.add('seat__cards--revealed');
              const revealedZ = Number(getComputedStyle(cardsEl).zIndex);
              const bountyZWhileRevealed = Number(
                getComputedStyle(firstVillain.querySelector<HTMLElement>('.seat__bounty')!).zIndex
              );
              cardsEl.classList.remove('seat__cards--revealed');

              const allinEl = document.querySelector<HTMLElement>('.allin-banner__text')!;
              const allinStyle = getComputedStyle(allinEl);
              const allinRect = allinEl.getBoundingClientRect();

              const modalEl = document.querySelector<HTMLElement>('.modal-content')!;
              const modalRect = modalEl.getBoundingClientRect();

              // Verify budget-laptop reduced-effects disables seat backdrop-filter
              // while leaving .table-room-blur completely untouched.
              document.documentElement.classList.add('reduced-effects');
              const seatBlurReduced = getComputedStyle(
                scaler.querySelector('.seat__info')!
              ).backdropFilter;
              const roomBlurReduced = getComputedStyle(
                document.querySelector('.table-room-blur')!
              ).backdropFilter;
              document.documentElement.classList.remove('reduced-effects');

              return {
                fit,
                unscaledW,
                unscaledH,
                plateOverlaps,
                outOfViewport,
                heroPlateBottom: heroPlate.bottom,
                actionBarTop: actionBar.top,
                opponentCardChecks,
                revealedZ,
                bountyZWhileRevealed,
                allinWhiteSpace: allinStyle.whiteSpace,
                allinUnscaledHeight: allinEl.offsetHeight,
                allinFontSize: parseFloat(allinStyle.fontSize),
                allinRenderedWidth: allinRect.width,
                modalRenderedHeight: modalRect.height,
                modalRenderedWidth: modalRect.width,
                seatBlurReduced,
                roomBlurReduced,
              };
            },
            {
              seats: config.seats,
              cardsPerSeat: config.cardsPerSeat,
              vpWidth: vp.width,
              vpHeight: vp.height,
              slotHeight,
            }
          );

          expect(
            measured.unscaledW,
            'canonical felt stays wide instead of collapsing to 200px'
          ).toBeGreaterThanOrEqual(400);
          expect(measured.plateOverlaps, 'zero seat/board overlaps').toEqual([]);
          expect(measured.outOfViewport, 'every seat plate stays onscreen').toEqual([]);
          expect(
            measured.heroPlateBottom,
            'hero plate stays above the action bar'
          ).toBeLessThanOrEqual(measured.actionBarTop + 2);

          for (const c of measured.opponentCardChecks) {
            expect(
              c.unscaledCardH,
              `seat ${c.seat}: readable >=26px card back`
            ).toBeGreaterThanOrEqual(25.5);
            expect(c.overlapsAvatar, `seat ${c.seat}: card back clear of avatar`).toBe(false);
            expect(c.overlapsBounty, `seat ${c.seat}: card back clear of bounty`).toBe(false);
          }

          expect(
            measured.revealedZ,
            'revealed showdown cards paint strictly above bounty pills'
          ).toBeGreaterThan(measured.bountyZWhileRevealed);

          expect(measured.allinWhiteSpace).toBe('nowrap');
          expect(measured.allinUnscaledHeight, 'ALL IN stays on one horizontal line').toBeLessThan(
            measured.allinFontSize * 1.6
          );

          expect(
            measured.modalRenderedWidth,
            'modal stays unscaled at full 420px width outside .table-page__stage'
          ).toBeCloseTo(420, 0);
          expect(
            measured.modalRenderedHeight,
            'modal caps inside short viewport height'
          ).toBeLessThanOrEqual(vp.height - 20);

          expect(measured.seatBlurReduced).toBe('none');
          expect(measured.roomBlurReduced).toContain('blur(12px)');
        });
      }
    }

    for (const gridCase of [
      { label: '1x2 on 1440x900', width: 1440, height: 900, tables: 2, cols: 2, rows: 1 },
      { label: '1x3 on 1920x1080', width: 1920, height: 1080, tables: 3, cols: 3, rows: 1 },
      { label: '2x2 on 1366x768', width: 1366, height: 768, tables: 4, cols: 2, rows: 2 },
    ]) {
      test(`interactive desktop multi-table (${gridCase.label}): direct pointer interactivity and canonical pane scaling`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: gridCase.width, height: gridCase.height });
        const panes = Array.from({ length: gridCase.tables }, (_, idx) => {
          return `<div class="multi-table-grid__cell multi-table-grid__cell--interactive${idx === 0 ? ' multi-table-grid__cell--active' : ''}" data-pane="${idx}">
            <div class="multi-table-grid__pane-bar">
              <span class="multi-table-grid__pane-title">Table ${idx + 1}</span>
              <div class="multi-table-grid__pane-actions">
                <button class="multi-table-grid__pane-btn">Pop Out</button>
                <button class="multi-table-grid__pane-btn">Focus</button>
              </div>
            </div>
            <div class="multi-table-grid__stage">
              <div class="table-page table-page--embedded">
                <div class="table-page__stage">
                  <div class="table-container"><div class="table-scaler"></div></div>
                  <div class="action-panel-wrapper">
                    <div class="action-panel">
                      <div class="action-row">
                        <button class="action-btn"><span class="action-btn__label">Fold</span><span class="action-btn__shortcut">F</span></button>
                        <button class="action-btn"><span class="action-btn__label">Call</span><span class="action-btn__shortcut">C</span></button>
                        <button class="action-btn"><span class="action-btn__label">Raise</span><span class="action-btn__shortcut">R</span></button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>`;
        }).join('');

        await page.setContent(`<!doctype html><html><head>
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <style>
            * { box-sizing: border-box; animation: none !important; transition: none !important; }
            html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #000; }
            .mtp-root { display: flex; flex-direction: column; width: 100vw; height: 100vh; }
            .mtp-bar { height: 49px; flex: 0 0 49px; }
            ${phase2Css}
          </style>
        </head><body>
          <div class="mtp-root">
            <div class="mtp-bar"></div>
            <div class="multi-table-grid multi-table-grid--desktop-interactive multi-table-grid--cols-${gridCase.cols}-row-${gridCase.rows}">
              ${panes}
            </div>
          </div>
        </body></html>`);

        await page.addScriptTag({ content: bundle });

        const result = await page.evaluate(
          ({ width, height, tables }) => {
            const Lab = (window as unknown as { DesktopFitLab: any }).DesktopFitLab;
            const layout = Lab.computeDesktopGridLayout({
              viewportWidth: width,
              viewportHeight: height,
              tableCount: tables,
            });
            const cells = Array.from(
              document.querySelectorAll<HTMLElement>('.multi-table-grid__cell--interactive')
            );
            const paneMetrics = cells.map((cell) => {
              const stageSlot = cell.querySelector<HTMLElement>('.multi-table-grid__stage')!;
              const tablePage = cell.querySelector<HTMLElement>('.table-page')!;
              const fit = Lab.computeDesktopTableFit({
                viewportWidth: width,
                viewportHeight: height,
                slotWidth: stageSlot.clientWidth,
                slotHeight: stageSlot.clientHeight,
                mode: 'auto',
                allowCompactSlot: true,
              });
              const r = cell.getBoundingClientRect();
              return {
                pointerEvents: getComputedStyle(tablePage).pointerEvents,
                transform: getComputedStyle(tablePage).transform,
                width: r.width,
                height: r.height,
                fitActive: fit.active,
                fitScale: fit.scale,
              };
            });
            return { layout, paneMetrics };
          },
          { width: gridCase.width, height: gridCase.height, tables: gridCase.tables }
        );

        expect(result.layout.interactive).toBe(true);
        expect(result.layout.columns).toBe(gridCase.cols);
        expect(result.layout.rows).toBe(gridCase.rows);
        expect(result.paneMetrics).toHaveLength(gridCase.tables);
        for (const p of result.paneMetrics) {
          expect(p.pointerEvents).toBe('auto');
          expect(p.transform).toBe('none');
          expect(p.width).toBeGreaterThanOrEqual(400);
          expect(p.height).toBeGreaterThanOrEqual(300);
          expect(p.fitActive).toBe(true);
          expect(p.fitScale).toBeGreaterThan(0.3);
        }
      });
    }

    test('widescreen desktop (>=1280px) docks TableChat and HandHistoryPanel into non-blocking right wing clear of centered felt', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.setContent(`<!doctype html><html><head>
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <style>
          * { box-sizing: border-box; animation: none !important; transition: none !important; }
          html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #000; }
          ${phase2Css}
        </style>
      </head><body>
        <div class="table-page" style="--sp-tabbar-h: 52px;">
          <div class="table-container"><div class="table-scaler"></div></div>
          <div class="table-chat-backdrop"></div>
          <div class="table-chat">
            <div class="table-chat__grab"><span></span></div>
            <div class="table-chat__header">Chat</div>
          </div>
          <div class="hh-backdrop"></div>
          <div class="hh-panel">Hand History</div>
        </div>
      </body></html>`);

      const metrics = await page.evaluate(() => {
        const scaler = document
          .querySelector<HTMLElement>('.table-scaler')!
          .getBoundingClientRect();
        const chatBackdrop = getComputedStyle(document.querySelector('.table-chat-backdrop')!);
        const chatRect = document
          .querySelector<HTMLElement>('.table-chat')!
          .getBoundingClientRect();
        const chatGrabDisplay = getComputedStyle(
          document.querySelector('.table-chat__grab')!
        ).display;
        const hhBackdrop = getComputedStyle(document.querySelector('.hh-backdrop')!);
        const hhRect = document.querySelector<HTMLElement>('.hh-panel')!.getBoundingClientRect();
        return {
          scalerRight: scaler.right,
          chatBackdropPointer: chatBackdrop.pointerEvents,
          chatLeft: chatRect.left,
          chatWidth: chatRect.width,
          chatRight: chatRect.right,
          chatGrabDisplay,
          hhBackdropPointer: hhBackdrop.pointerEvents,
          hhLeft: hhRect.left,
          hhWidth: hhRect.width,
          hhRight: hhRect.right,
        };
      });

      expect(metrics.chatBackdropPointer).toBe('none');
      expect(metrics.chatGrabDisplay).toBe('none');
      expect(metrics.chatWidth).toBeGreaterThanOrEqual(280);
      expect(metrics.chatLeft).toBeGreaterThanOrEqual(metrics.scalerRight - 2);
      expect(metrics.chatRight).toBeLessThanOrEqual(1440);

      expect(metrics.hhBackdropPointer).toBe('none');
      expect(metrics.hhWidth).toBeGreaterThanOrEqual(300);
      expect(metrics.hhLeft).toBeGreaterThanOrEqual(metrics.scalerRight - 2);
      expect(metrics.hhRight).toBeLessThanOrEqual(1440);
    });

    test('Phase 3C widescreen landscape oval (1440x900) spreads 9-max seats horizontally without overlapping the board', async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.setContent(`<!doctype html><html><head><style>
        * { box-sizing: border-box; animation: none !important; transition: none !important; }
        html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #000; overflow: hidden; }
        ${phase2Css}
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
              <div id="landscape-seats"></div>
            </div>
          </div>
        </div>
        <script>${bundle}</script>
        <script>
          const seats = DesktopFitLab.landscapeSeatLayoutFor(9);
          const root = document.getElementById('landscape-seats');
          seats.forEach((p, idx) => {
            const el = document.createElement('div');
            el.className = 'seat-wrapper' + (idx === 0 ? ' seat-wrapper--hero' : '');
            el.style.cssText = 'position:absolute;left:' + p.x + '%;top:' + p.y + '%;transform:translate(-50%,-50%);';
            el.innerHTML = '<div class="seat__info" style="width:92px;height:44px;background:#121826;border:1px solid rgba(255,255,255,0.2);border-radius:8px;">P' + (idx + 1) + '</div>';
            root.appendChild(el);
          });
        </script>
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

    test('Phase 3C left-wing dock, right-wing hand history, and crisp high-contrast deck clear the center table at 1600x900', async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width: 1600, height: 900 });
      await page.setContent(`<!doctype html><html><head><style>
        * { box-sizing: border-box; animation: none !important; transition: none !important; }
        html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #000; overflow: hidden; }
        ${phase2Css}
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

    test('Phase 3C urgent action queue strip and idle-pane animation pacing work in 1x2 desktop grid', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.setContent(`<!doctype html><html><head><style>
        * { box-sizing: border-box; }
        html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #000; overflow: hidden; }
        @keyframes testPulse { from { opacity: 0.6; } to { opacity: 1; } }
        .seat__avatar-ring { animation: testPulse 1s infinite; }
        ${phase2Css}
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

    test('PR 4D fullscreen -> narrow Windows split-screen -> return to prior pages recovers exact zero-overlap geometry without affecting iPad/phones', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 900, height: 700 });
      await page.setContent(`<!doctype html><html><head>
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <style>
          * { box-sizing: border-box; animation: none !important; transition: none !important; }
          html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #000; }
          .mtp-slot-sim { position: fixed; top: 49px; left: 0; right: 0; bottom: 0; overflow: hidden; }
          ${fullCss}
        </style>
      </head><body>
        <div class="mtp-slot-sim" id="slot-sim">
          <div class="table-page table-page--embedded table-page--tournament" data-hero="true" data-seats="9">
            <div class="table-room-blur"></div>
            <div class="table-page__stage">
              <div class="table-container">
                <div class="table-scaler">
                  <div class="community-area" style="position:absolute;left:50%;top:42.5%;transform:translate(-50%,-50%);display:flex;gap:4px;width:72%;height:12%;">
                    <div class="community-card" style="flex:1;background:#fff;border-radius:4px;"></div>
                    <div class="community-card" style="flex:1;background:#fff;border-radius:4px;"></div>
                    <div class="community-card" style="flex:1;background:#fff;border-radius:4px;"></div>
                    <div class="community-card" style="flex:1;background:#fff;border-radius:4px;"></div>
                    <div class="community-card" style="flex:1;background:#fff;border-radius:4px;"></div>
                  </div>
                </div>
              </div>
              <div class="action-panel-wrapper">
                <div class="action-panel">
                  <div class="action-row">
                    <button class="action-btn"><span class="action-btn__label">Fold</span></button>
                    <button class="action-btn"><span class="action-btn__label">Call</span></button>
                    <button class="action-btn"><span class="action-btn__label">Raise</span></button>
                  </div>
                </div>
              </div>
              <div class="tournament-dock" style="height:var(--sp-tdock-now, 80px);"><div class="tournament-dock__strip">Level 10</div></div>
            </div>
          </div>
        </div>
      </body></html>`);
      await page.addScriptTag({ content: bundle });

      const measureStep = async (step: {
        width: number;
        height: number;
        screenWidth: number;
        finePointer: boolean;
        hoverCapable: boolean;
        simulateHiddenReturn?: boolean;
      }) => {
        await page.setViewportSize({ width: step.width, height: step.height });
        return page.evaluate((s) => {
          const Lab = (window as unknown as { DesktopFitLab: any }).DesktopFitLab;
          const slotEl = document.getElementById('slot-sim')!;
          const pageEl = document.querySelector<HTMLElement>('.table-page')!;
          const stageEl = document.querySelector<HTMLElement>('.table-page__stage')!;
          const scaler = document.querySelector<HTMLElement>('.table-scaler')!;

          if (s.simulateHiddenReturn) {
            slotEl.style.display = 'none';
            void slotEl.offsetHeight;
            slotEl.style.display = '';
            void slotEl.offsetHeight;
          }

          const slotW = pageEl.clientWidth;
          const slotH = pageEl.clientHeight;
          const fit = Lab.computeDesktopTableFit({
            viewportWidth: s.width,
            viewportHeight: s.height,
            slotWidth: slotW,
            slotHeight: slotH,
            mode: 'auto',
            finePointer: s.finePointer,
            hoverCapable: s.hoverCapable,
            screenWidth: s.screenWidth,
          });

          pageEl.classList.remove(
            'table-page--desktop-stage',
            'table-page--desktop-compact',
            'table-page--desktop-large',
            'table-page--desktop-max'
          );
          stageEl.classList.remove('table-page__stage--active');
          stageEl.style.width = '';
          stageEl.style.height = '';
          stageEl.style.transform = '';
          stageEl.style.transformOrigin = '';

          if (fit.active) {
            for (const cls of fit.stageClass.split(' ').filter(Boolean)) {
              pageEl.classList.add(cls);
            }
            stageEl.classList.add('table-page__stage--active');
            stageEl.style.width = `${fit.stageWidthPx}px`;
            stageEl.style.height = `${fit.stageHeightPx}px`;
            stageEl.style.transform = `scale(${fit.scale})`;
            stageEl.style.transformOrigin = 'top left';
          }

          void scaler.offsetHeight;
          const unscaledW = scaler.clientWidth;
          const unscaledH = scaler.clientHeight;
          scaler.style.setProperty('--table-w', `${unscaledW}px`);
          scaler.style.setProperty('--table-h', `${unscaledH}px`);
          const layoutLeft = Lab.scalerLayoutLeftPx(scaler);
          const stageW = fit.active ? fit.stageWidthPx : s.width;
          const rotated = Lab.rotateSeatsForHero(Lab.seatLayoutFor(9), 1);

          scaler.querySelectorAll('.seat-wrapper').forEach((n) => n.remove());
          const rightSeatPairs: Array<{ rawX: number; fittedX: number }> = [];
          for (let i = 0; i < 9; i++) {
            const seatNum = i + 1;
            const hero = seatNum === 1;
            const rawPos = rotated[i].pos;
            const pos = Lab.fitSeatToViewport(
              rawPos,
              { w: unscaledW, h: unscaledH },
              stageW,
              Lab.seatPodPx(stageW, hero, unscaledW, { seats: 9, canvasHeightPx: unscaledH }),
              layoutLeft,
              9
            );
            if (rawPos.x > 85) rightSeatPairs.push({ rawX: rawPos.x, fittedX: pos.x });
            const wrapper = document.createElement('div');
            wrapper.className = `seat-wrapper${hero ? ' seat-wrapper--hero' : ''}${
              pos.y < 20 ? ' seat-wrapper--cap seat-wrapper--top' : ''
            }`;
            wrapper.style.left = `${pos.x}%`;
            wrapper.style.top = `${pos.y}%`;
            const side = Lab.seatCardSide(pos.x, pos.y);
            wrapper.innerHTML = `
              <div class="seat${hero ? ' seat--hero' : ''} seat--in-hand seat--cards-${side}" data-seat-num="${seatNum}">
                ${
                  hero
                    ? '<div class="seat__cards seat__cards--hero"><div class="seat__card seat__card--face"></div><div class="seat__card seat__card--face"></div></div>'
                    : '<div class="seat__cards seat__cards--opponent" style="--vh-n:2"><div class="seat__card seat__card--back" style="--vh-i:0"></div><div class="seat__card seat__card--back" style="--vh-i:1"></div></div>'
                }
                <div class="seat__avatar-wrap"><div class="seat__avatar"></div></div>
                <div class="seat__info"><span class="seat__name">P${seatNum}</span><span class="seat__stack">12,600</span></div>
              </div>
            `;
            scaler.append(wrapper);
          }

          void scaler.offsetHeight;
          const boardRect = scaler.querySelector('.community-area')!.getBoundingClientRect();
          const plates = Array.from(scaler.querySelectorAll<HTMLElement>('.seat__info')).map((el) =>
            el.getBoundingClientRect()
          );
          let boardOverlaps = 0;
          for (const p of plates) {
            if (
              p.left < boardRect.right - 2 &&
              p.right > boardRect.left + 2 &&
              p.top < boardRect.bottom - 2 &&
              p.bottom > boardRect.top + 2
            ) {
              boardOverlaps += 1;
            }
          }
          const oppBacks = Array.from(
            scaler.querySelectorAll<HTMLElement>('.seat__cards--opponent .seat__card--back')
          ).map((c) => c.getBoundingClientRect());
          const minCardBackH = oppBacks.length ? Math.min(...oppBacks.map((r) => r.height)) : 0;
          const heroPlate = scaler
            .querySelector('.seat--hero .seat__info')!
            .getBoundingClientRect();
          const actionBar = document.querySelector('.action-panel')!.getBoundingClientRect();

          return {
            fitActive: fit.active,
            fitEligible: fit.eligible,
            stageWidthPx: fit.stageWidthPx,
            unscaledW,
            unscaledH,
            layoutLeft,
            rightSeatPairs,
            boardOverlaps,
            minCardBackH,
            heroPlateBottom: heroPlate.bottom,
            actionTop: actionBar.top,
          };
        }, step);
      };

      // 1. Initial split-screen (900x700)
      const split900Initial = await measureStep({
        width: 900,
        height: 700,
        screenWidth: 1920,
        finePointer: true,
        hoverCapable: true,
      });
      expect(split900Initial.fitActive).toBe(true);
      expect(split900Initial.boardOverlaps).toBe(0);
      expect(split900Initial.rightSeatPairs.length).toBeGreaterThan(0);
      expect(split900Initial.rightSeatPairs.every((p) => Math.abs(p.fittedX - p.rawX) < 0.5)).toBe(
        true
      );
      expect(split900Initial.minCardBackH).toBeGreaterThanOrEqual(12);

      // 2. Maximized desktop (1280x700)
      const max1280Initial = await measureStep({
        width: 1280,
        height: 700,
        screenWidth: 1920,
        finePointer: true,
        hoverCapable: true,
      });
      expect(max1280Initial.fitActive).toBe(true);
      expect(max1280Initial.boardOverlaps).toBe(0);
      expect(max1280Initial.rightSeatPairs.every((p) => Math.abs(p.fittedX - p.rawX) < 0.5)).toBe(
        true
      );

      // 3. Fullscreen (1920x1080)
      const fullscreen = await measureStep({
        width: 1920,
        height: 1080,
        screenWidth: 1920,
        finePointer: true,
        hoverCapable: true,
      });
      expect(fullscreen.fitActive).toBe(false);
      expect(fullscreen.boardOverlaps).toBe(0);

      // 4. Exit fullscreen into narrow Windows half-screen split-screen sizes
      for (const narrow of [
        { width: 768, height: 714, screenWidth: 1536 },
        { width: 683, height: 618, screenWidth: 1366 },
        { width: 640, height: 570, screenWidth: 1280 },
        { width: 683, height: 980, screenWidth: 1920 },
      ]) {
        const res = await measureStep({
          ...narrow,
          finePointer: true,
          hoverCapable: true,
        });
        expect(res.fitActive, `${narrow.width}x${narrow.height} fitActive`).toBe(true);
        expect(
          res.stageWidthPx,
          `${narrow.width}x${narrow.height} stageWidthPx`
        ).toBeGreaterThanOrEqual(769);
        expect(
          res.unscaledW,
          `${narrow.width}x${narrow.height} unscaled scaler width`
        ).toBeGreaterThanOrEqual(400);
        expect(res.boardOverlaps, `${narrow.width}x${narrow.height} boardOverlaps`).toBe(0);
        expect(
          res.rightSeatPairs.every((p) => Math.abs(p.fittedX - p.rawX) < 0.5),
          `${narrow.width}x${narrow.height} right seats stay on rail`
        ).toBe(true);
        expect(
          res.minCardBackH,
          `${narrow.width}x${narrow.height} opponent card backs`
        ).toBeGreaterThanOrEqual(11);
        expect(
          res.heroPlateBottom,
          `${narrow.width}x${narrow.height} hero plate above action bar`
        ).toBeLessThanOrEqual(res.actionTop + 2);
      }

      // 5. Return to previously working views (including hidden display:none tab return)
      const split900Return = await measureStep({
        width: 900,
        height: 700,
        screenWidth: 1920,
        finePointer: true,
        hoverCapable: true,
        simulateHiddenReturn: true,
      });
      expect(split900Return.unscaledW).toBe(split900Initial.unscaledW);
      expect(split900Return.unscaledH).toBe(split900Initial.unscaledH);
      expect(split900Return.layoutLeft).toBe(split900Initial.layoutLeft);
      expect(split900Return.boardOverlaps).toBe(0);
      expect(split900Return.rightSeatPairs.every((p) => Math.abs(p.fittedX - p.rawX) < 0.5)).toBe(
        true
      );

      const max1280Return = await measureStep({
        width: 1280,
        height: 700,
        screenWidth: 1920,
        finePointer: true,
        hoverCapable: true,
        simulateHiddenReturn: true,
      });
      expect(max1280Return.unscaledW).toBe(max1280Initial.unscaledW);
      expect(max1280Return.layoutLeft).toBe(max1280Initial.layoutLeft);
      expect(max1280Return.boardOverlaps).toBe(0);
      expect(max1280Return.rightSeatPairs.every((p) => Math.abs(p.fittedX - p.rawX) < 0.5)).toBe(
        true
      );

      // 6. Negative discrimination: real iPad portrait (768x1024, coarse pointer, screenWidth 768) is UNTOUCHED
      const ipad = await measureStep({
        width: 768,
        height: 1024,
        screenWidth: 768,
        finePointer: false,
        hoverCapable: false,
      });
      expect(ipad.fitEligible).toBe(false);
      expect(ipad.fitActive).toBe(false);
    });
  });
}
