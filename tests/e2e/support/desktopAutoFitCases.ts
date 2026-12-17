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
  const cobaltCss = readFileSync(
    resolve(root, 'src/components/tournament/TournamentCobalt.css'),
    'utf8'
  );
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
  const hotfixCss = readFileSync(
    resolve(root, 'src/components/table/TableVisualHotfix.css'),
    'utf8'
  );
  const reducedMotionCss = readFileSync(resolve(root, 'src/styles/reducedMotion.css'), 'utf8');
  const actionPanelCss = readFileSync(
    resolve(root, 'src/components/table/ActionPanel.css'),
    'utf8'
  );
  const preActionCss = readFileSync(resolve(root, 'src/components/table/PreActionBar.css'), 'utf8');
  const chipPhysicsCss = readFileSync(
    resolve(root, 'src/components/table/ChipPhysics.css'),
    'utf8'
  );
  const potDisplayCss = readFileSync(resolve(root, 'src/components/table/PotDisplay.css'), 'utf8');
  const fullCss = `${css}\n${cobaltCss}\n${tournamentCss}`;
  const phase2Css = `${chipPhysicsCss}\n${potDisplayCss}\n${preActionCss}\n${fullCss}\n${multiTableCss}\n${tableChatCss}\n${handHistoryCss}\n${leftDockCss}\n${cardImageCss}\n${actionPanelCss}\n${hotfixCss}\n${reducedMotionCss}`;

  const bundle = buildSync({
    stdin: {
      contents: `
        export {
          computeDesktopTableFit,
          evaluateDesktopZoomHint,
          inspectDesktopTableLayoutHealth,
          isDesktopViewportEligible,
          quantizeDesktopScale,
        } from './src/lib/desktopTableFit';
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
                      ? '<div class="tournament-dock tournament-cobalt"><div class="tournament-dock__line"><span class="tournament-dock__status">Level 10</span></div></div>'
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

              // TablePage applies desktop UI to every eligible viewport,
              // including native 1:1 desktops that need no stage transform.
              pageEl.classList.toggle('table-page--desktop-ui', fit.eligible);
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
                const plate = rectOf(seat.querySelector('.seat__info')!);
                const bounty = rectOf(seat.querySelector('.seat__bounty')!);
                const cardRect = rectOf(card);
                const cardCenterX = (cardRect.left + cardRect.right) / 2;
                const seatCenterX = (plate.left + plate.right) / 2;
                const side = seat.classList.contains('seat--cards-left') ? 'left' : 'right';
                return {
                  seat: seat.dataset.seatNum!,
                  side,
                  unscaledCardH: parseFloat(getComputedStyle(card).height),
                  unscaledAvatarH: parseFloat(
                    getComputedStyle(seat.querySelector('.seat__avatar-wrap')!).height
                  ),
                  renderedCardH: cardRect.height,
                  isOutboard:
                    side === 'left' ? cardCenterX < seatCenterX : cardCenterX > seatCenterX,
                  overlapsPlate: intersects(cardRect, plate, 2),
                  overlapsBounty: intersects(cardRect, bounty, 2),
                  avatarHeight: avatar.height,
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
              `seat ${c.seat}: compact PokerBros card back (>= 17px)`
            ).toBeGreaterThanOrEqual(16.5);
            expect(
              c.unscaledCardH,
              `seat ${c.seat}: compact PokerBros card back (<= 0.36x avatar)`
            ).toBeLessThanOrEqual(Math.max(17.5, c.unscaledAvatarH * 0.36));
            expect(
              c.isOutboard,
              `seat ${c.seat}: card back stays strictly outboard (${c.side})`
            ).toBe(true);
            expect(c.overlapsPlate, `seat ${c.seat}: card back stays above plate`).toBe(false);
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

    test('Phase 4 multi-DPI short fine-pointer laptops (910x420, 853x390) stay on Auto-Fit and ultrawide (2560x1080) fills stage height via 100cqh', async ({
      page,
    }) => {
      for (const vp of [
        { label: '1366x768 @150%', width: 910, height: 420 },
        { label: '1280x720 @150%', width: 853, height: 390 },
      ]) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.setContent(`<!doctype html><html><head><style>
          * { box-sizing: border-box; animation: none !important; transition: none !important; }
          html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #000; }
          ${phase2Css}
        </style></head><body>
          <div class="table-page table-page--embedded table-page--desktop-stage" data-hero="true" data-seats="9">
            <div class="table-page__stage table-page__stage--active">
              <div class="table-container"><div class="table-scaler"></div></div>
            </div>
          </div>
          <script>${bundle}</script>
        </body></html>`);

        const res = await page.evaluate(
          ({ width, height }) => {
            const Lab = (window as unknown as { DesktopFitLab: any }).DesktopFitLab;
            return Lab.computeDesktopTableFit({
              viewportWidth: width,
              viewportHeight: height,
              slotWidth: width,
              slotHeight: height - 49,
              mode: 'auto',
              finePointer: true,
            });
          },
          { width: vp.width, height: vp.height }
        );
        expect(res.eligible, `${vp.label} eligible on fine-pointer desktop`).toBe(true);
        expect(res.active, `${vp.label} auto-fit active`).toBe(true);
        expect(res.scale, `${vp.label} scales down cleanly`).toBeLessThan(1);
        expect(res.scale, `${vp.label} stays above legible floor`).toBeGreaterThan(0.32);
      }

      // Ultrawide 2560x1080: pure-CSS 100cqh stage fill eliminates dead vertical gap
      await page.setViewportSize({ width: 2560, height: 1080 });
      await page.setContent(`<!doctype html><html><head><style>
        * { box-sizing: border-box; animation: none !important; transition: none !important; }
        html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #000; }
        ${phase2Css}
      </style></head><body>
        <div class="table-page table-page--embedded table-page--desktop-stage" data-hero="true" data-seats="9" style="width:100vw;height:1031px;">
          <div class="table-page__stage table-page__stage--active" style="width:1600px;height:1000px;">
            <div class="table-container"><div class="table-scaler"></div></div>
          </div>
        </div>
      </body></html>`);

      const uw = await page.evaluate(() => {
        const stage = document.querySelector<HTMLElement>('.table-page__stage')!;
        const container = document.querySelector<HTMLElement>('.table-container')!;
        const scaler = document.querySelector<HTMLElement>('.table-scaler')!;
        return {
          containerType: getComputedStyle(stage).containerType,
          containerH: container.getBoundingClientRect().height,
          scalerH: scaler.getBoundingClientRect().height,
        };
      });
      expect(uw.containerType).toBe('size');
      expect(uw.containerH).toBeGreaterThanOrEqual(820);
      expect(uw.scalerH).toBeGreaterThanOrEqual(700);
    });

    test('Phase 4 live TableVisualHotfix cascade keeps landscape green felt, crisp high-contrast card backs, dual-wing BBJ clearance, and 10-max top-cap card clearance', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1680, height: 960 });
      await page.setContent(`<!doctype html><html><head><style>
        * { box-sizing: border-box; animation: none !important; transition: none !important; }
        html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #000; }
        ${phase2Css}
      </style></head><body>
        <div class="table-page table-page--desktop-landscape" data-hero="true" data-seats="10" data-desktop-high-contrast="1" data-desktop-left-dock="1" data-desktop-right-wing="1" style="--sp-tabbar-h: 52px; --sp-bbj-h: 48px;">
          <div class="table-container" style="display:flex;align-items:center;justify-content:center;width:100vw;height:100vh;">
            <div class="table-scaler" style="position:relative;">
              <img class="table-art" alt="" />
              <div class="table-surface"></div>
              <div class="seat-wrapper seat-wrapper--cap seat-wrapper--top" style="position:absolute;left:50%;top:14%;transform:translate(-50%,-50%);">
                <div class="seat seat--in-hand seat--cards-right" data-seat-num="5">
                  <div class="seat__cards seat__cards--opponent" style="--vh-n:2">
                    <div class="seat__card seat__card--back" style="--vh-i:0">
                      <div class="card-image card-image--xs card-image--back"><div class="card-back card-back--classic_red"></div></div>
                    </div>
                  </div>
                  <div class="seat__avatar-wrap"><div class="seat__avatar"></div></div>
                  <div class="seat__info"><span class="seat__name">TopCap10</span><span class="seat__stack">25,000</span></div>
                </div>
              </div>
            </div>
          </div>
          <aside class="desktop-left-dock desktop-left-dock--below-bbj"><div class="desktop-left-dock__body">Dock</div></aside>
          <div class="hh-panel">Hand History</div>
        </div>
      </body></html>`);

      const check = await page.evaluate(() => {
        const surfaceStyle = getComputedStyle(document.querySelector('.table-surface')!);
        const cardBackStyle = getComputedStyle(
          document.querySelector('.card-image--back .card-back')!
        );
        const scaler = document.querySelector('.table-scaler')!.getBoundingClientRect();
        const leftDock = document.querySelector('.desktop-left-dock')!.getBoundingClientRect();
        const rightWing = document.querySelector('.hh-panel')!.getBoundingClientRect();
        const closedCards = document.querySelector('.seat__cards--opponent')!;
        return {
          surfaceBgImage: surfaceStyle.backgroundImage,
          cardBackBorderW: parseFloat(cardBackStyle.borderTopWidth),
          leftDockTop: leftDock.top,
          leftDockRight: leftDock.right,
          scalerLeft: scaler.left,
          scalerRight: scaler.right,
          rightWingLeft: rightWing.left,
          closedCardsZ: Number(getComputedStyle(closedCards).zIndex),
        };
      });

      expect(check.surfaceBgImage).toContain('radial-gradient');
      expect(check.cardBackBorderW).toBeGreaterThanOrEqual(2);
      expect(check.leftDockTop).toBeGreaterThanOrEqual(112); // below tabbar (52) + bbj (48) + gap
      expect(check.leftDockRight).toBeLessThanOrEqual(check.scalerLeft + 2);
      expect(check.rightWingLeft).toBeGreaterThanOrEqual(check.scalerRight - 2);
      expect(check.closedCardsZ).toBeGreaterThanOrEqual(11);
    });

    test('Phase 4 reduced-motion preserves [data-motion="keep"] turn clocks and keyboard focus shows high-contrast focus ring + seat quick-inspect', async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.setContent(`<!doctype html><html><head><style>
        html, body { margin: 0; padding: 16px; background: #000; }
        @keyframes spinDeco { from { opacity: 0.4; } to { opacity: 1; } }
        @keyframes turnClock { from { transform: scaleX(1); } to { transform: scaleX(0); } }
        .deco-anim { animation: spinDeco 2s linear infinite; }
        .clock-anim { animation: turnClock 15s linear 1; }
        ${phase2Css}
      </style></head><body>
        <div class="deco-anim" id="deco"></div>
        <div class="clock-anim" data-motion="keep" id="clock"></div>
        <div class="action-panel">
          <button type="button" class="action-btn" id="act-btn"><span class="action-btn__label">Call</span></button>
        </div>
        <div class="seat" style="position:relative;margin-top:60px;">
          <div class="seat__avatar-wrap">
            <div class="seat__avatar" id="seat-avatar-btn" role="button" tabindex="0"></div>
          </div>
          <div class="seat__info" id="plate">
            <div class="seat__hover-inspect" id="tip" role="tooltip"><span class="seat__hover-inspect-name">Villain</span></div>
            <span class="seat__name">Villain</span>
          </div>
        </div>
      </body></html>`);

      // Keyboard Tab moves focus onto Call button, then opponent seat avatar button
      await page.keyboard.press('Tab');
      const btnOutline = await page.evaluate(() => {
        const el = document.getElementById('act-btn')!;
        const s = getComputedStyle(el);
        return {
          focused: document.activeElement === el,
          outlineStyle: s.outlineStyle,
          outlineWidth: parseFloat(s.outlineWidth),
        };
      });
      expect(btnOutline.focused).toBe(true);
      expect(btnOutline.outlineStyle).toBe('solid');
      expect(btnOutline.outlineWidth).toBeGreaterThanOrEqual(2);

      await page.keyboard.press('Tab');
      const a11yState = await page.evaluate(() => {
        const decoDur = parseFloat(
          getComputedStyle(document.getElementById('deco')!).animationDuration
        );
        const clockDur = parseFloat(
          getComputedStyle(document.getElementById('clock')!).animationDuration
        );
        const avatarBtn = document.getElementById('seat-avatar-btn')!;
        const tipDisplay = getComputedStyle(document.getElementById('tip')!).display;
        const avatarOutline = parseFloat(getComputedStyle(avatarBtn).outlineWidth);
        return {
          decoDur,
          clockDur,
          avatarFocused: document.activeElement === avatarBtn,
          tipDisplay,
          avatarOutline,
        };
      });
      expect(a11yState.decoDur).toBeLessThanOrEqual(0.05);
      expect(a11yState.clockDur).toBeGreaterThanOrEqual(10);
      expect(a11yState.avatarFocused).toBe(true);
      expect(a11yState.tipDisplay).toBe('flex');
      expect(a11yState.avatarOutline).toBeGreaterThanOrEqual(2);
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
              <div class="tournament-dock tournament-cobalt"><div class="tournament-dock__line"><span class="tournament-dock__status">Level 10</span></div></div>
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

    test('Deep Hardening E2E: Preferred Seat inboard cards, 2x2 non-clipped ActionPanel + 1x3 4-table row height, undocked chat bounds, embedded dock top, narrow 600x900 desktop stage, and reduced-motion child suppression', async ({
      page,
    }) => {
      // 1. Preferred Seat inboard hero cards on right-side (.seat--cards-right) & left-side (.seat--cards-left)
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.setContent(`<!doctype html><html><head><style>
        * { box-sizing: border-box; animation: none !important; transition: none !important; }
        html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #000; }
        ${css}
      </style></head><body>
        <div class="table-page table-page--desktop-stage" data-seats="9">
          <div id="right-wrap" class="seat-wrapper seat-wrapper--hero-custom-slot" style="position:absolute;left:900px;top:300px;width:90px;height:120px;">
            <div class="seat seat--hero seat--cards-right" style="position:relative;width:90px;height:120px;">
              <div id="right-cards" class="seat__cards seat__cards--hero" data-card-count="6" style="width:80px;height:60px;"></div>
            </div>
          </div>
          <div id="left-wrap" class="seat-wrapper seat-wrapper--hero-custom-slot" style="position:absolute;left:200px;top:300px;width:90px;height:120px;">
            <div class="seat seat--hero seat--cards-left" style="position:relative;width:90px;height:120px;">
              <div id="left-cards" class="seat__cards seat__cards--hero" data-card-count="2" style="width:80px;height:60px;"></div>
            </div>
          </div>
        </div>
      </body></html>`);

      const prefSeat = await page.evaluate(() => {
        const rightWrap = document.getElementById('right-wrap')!.getBoundingClientRect();
        const rightCards = document.getElementById('right-cards')!.getBoundingClientRect();
        const leftWrap = document.getElementById('left-wrap')!.getBoundingClientRect();
        const leftCards = document.getElementById('left-cards')!.getBoundingClientRect();
        return {
          rightCardsInboard: rightCards.right <= rightWrap.left + 1,
          leftCardsInboard: leftCards.left >= leftWrap.right - 1,
        };
      });
      expect(
        prefSeat.rightCardsInboard,
        'right-side Preferred Seat hero cards sit inboard (left of avatar)'
      ).toBe(true);
      expect(
        prefSeat.leftCardsInboard,
        'left-side Preferred Seat hero cards sit inboard (right of avatar)'
      ).toBe(true);

      // 2. 2x2 grid at 1280x720: zero clipped ActionPanel + undocked TableChat close header inside cell; 1x3 4-table Table 4 non-zero height
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.setContent(`<!doctype html><html><head><style>
        * { box-sizing: border-box; animation: none !important; transition: none !important; }
        html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #000; overflow: hidden; }
        ${phase2Css}
      </style></head><body>
        <div class="multi-table-page" style="display:flex;flex-direction:column;width:100vw;height:100vh;">
          <div style="height:78px;flex:0 0 78px;"></div>
          <div id="grid" class="multi-table-grid multi-table-grid--desktop-interactive multi-table-grid--cols-2-row-2" style="flex:1;min-height:0;">
            <div id="cell0" class="multi-table-grid__cell multi-table-grid__cell--interactive">
              <div class="multi-table-grid__pane-bar" style="height:28px;">Pane 1</div>
              <div id="stage0" class="multi-table-grid__stage">
                <div class="table-page table-page--embedded table-page--desktop-stage" style="width:100%;height:100%;position:relative;overflow:hidden;">
                  <div id="chat0" class="table-chat table-chat--undocked" style="display:flex;flex-direction:column;">
                    <div id="chat0-hdr" class="table-chat__header" style="height:44px;">Chat</div>
                  </div>
                </div>
              </div>
            </div>
            <div class="multi-table-grid__cell multi-table-grid__cell--interactive"></div>
            <div class="multi-table-grid__cell multi-table-grid__cell--interactive"></div>
            <div id="cell3" class="multi-table-grid__cell multi-table-grid__cell--interactive"></div>
          </div>
        </div>
        <script>${bundle}</script>
      </body></html>`);

      const gridCheck = await page.evaluate(() => {
        const Lab = (window as unknown as { DesktopFitLab: any }).DesktopFitLab;
        const stage0 = document.getElementById('stage0')!.getBoundingClientRect();
        const chat0 = document.getElementById('chat0')!.getBoundingClientRect();
        const chat0Hdr = document.getElementById('chat0-hdr')!.getBoundingClientRect();
        const fit2x2 = Lab.computeDesktopTableFit({
          viewportWidth: 1280,
          viewportHeight: 720,
          slotWidth: stage0.width,
          slotHeight: stage0.height,
          mode: 'auto',
          allowCompactSlot: true,
        });
        const grid = document.getElementById('grid')!;
        grid.className =
          'multi-table-grid multi-table-grid--desktop-interactive multi-table-grid--cols-3-row-2';
        const cell3Rect = document.getElementById('cell3')!.getBoundingClientRect();
        return {
          stageH: stage0.height,
          scaledStageH: fit2x2.stageHeightPx * fit2x2.scale,
          chatHeaderInsideCell: chat0Hdr.top >= stage0.top - 1 && chat0.bottom <= stage0.bottom + 1,
          table4HeightIn3x2: cell3Rect.height,
        };
      });
      expect(gridCheck.scaledStageH).toBeLessThanOrEqual(gridCheck.stageH + 1);
      expect(
        gridCheck.chatHeaderInsideCell,
        'undocked TableChat header stays inside 2x2 cell'
      ).toBe(true);
      expect(
        gridCheck.table4HeightIn3x2,
        '4th table in 1x3 mode gets balanced 2nd row height'
      ).toBeGreaterThanOrEqual(200);

      // 3. Embedded DesktopLeftDock does not double-subtract --sp-tabbar-h at 1440x760
      await page.setViewportSize({ width: 1440, height: 760 });
      await page.setContent(`<!doctype html><html><head><style>
        * { box-sizing: border-box; animation: none !important; transition: none !important; }
        html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #000; overflow: hidden; }
        :root { --sp-tabbar-h: 78px; }
        ${phase2Css}
      </style></head><body>
        <div style="height:78px;"></div>
        <div id="slot" class="table-page table-page--embedded" style="position:relative;width:100vw;height:calc(100vh - 78px);contain:layout paint;">
          <aside id="dock" class="desktop-left-dock" style="height:660px;"></aside>
        </div>
      </body></html>`);

      const dockRect = await page.evaluate(() => {
        const slot = document.getElementById('slot')!.getBoundingClientRect();
        const dock = document.getElementById('dock')!.getBoundingClientRect();
        return {
          offsetFromSlotTop: dock.top - slot.top,
          dockBottom: dock.bottom,
          slotBottom: slot.bottom,
        };
      });
      expect(dockRect.offsetFromSlotTop).toBeLessThanOrEqual(16);
      expect(dockRect.dockBottom).toBeLessThanOrEqual(dockRect.slotBottom + 1);

      // 4. Reduced-motion suppresses decorative .seat__tb-active while keeping ActionTimerRing running
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.setContent(`<!doctype html><html><head><style>
        @keyframes tbFlash { from { opacity: 0.5; } to { opacity: 1; } }
        @keyframes ringCountdown { from { stroke-dashoffset: 0; } to { stroke-dashoffset: 100; } }
        .seat__tb-active { animation: tbFlash 1s infinite; }
        .timer-ring { animation: ringCountdown 15s linear forwards; }
        ${phase2Css}
      </style></head><body>
        <div class="table-page">
          <div class="seat__info" data-motion="keep">
            <span id="tb" class="seat__tb-active">TB</span>
            <svg><circle id="ring" class="timer-ring" /></svg>
          </div>
        </div>
      </body></html>`);

      const motionCheck = await page.evaluate(() => ({
        tbAnim: getComputedStyle(document.getElementById('tb')!).animationName,
        ringAnim: getComputedStyle(document.getElementById('ring')!).animationName,
      }));
      expect(motionCheck.tbAnim).toBe('none');
      expect(motionCheck.ringAnim).toBe('ringCountdown');
    });

    test('Phase 5 cross-browser bulletproofing: overscroll-x, color-scheme, forced-colors, reduced-effects, deterministic all-in, DPR scale quantization & layout health', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height: 618 });
      await page.setContent(`<!doctype html><html><head><style>
        * { box-sizing: border-box; animation: none !important; transition: none !important; }
        html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #000; overflow: hidden; }
        ${phase2Css}
      </style></head><body>
        <div id="mtp" class="multi-table-page" style="width:100vw;height:100vh;">
          <div id="tp" class="table-page table-page--embedded table-page--desktop-stage table-page--reduced-effects" style="width:100%;height:100%;position:relative;">
            <div id="surface" class="table-surface"></div>
            <div class="seat seat--in-hand" style="position:absolute;left:120px;top:120px;width:120px;height:120px;--sp-opponent-x:12px;--sp-opponent-y:4px;">
              <div id="wager" class="seat__wager-group seat__wager-group--allin">
                <div id="wager-chip" class="seat__bet-chips" data-wager-kind="all-in">
                  <div id="puck" class="seat__allin-puck notranslate" translate="no"><span>ALL</span><span>IN</span></div>
                </div>
              </div>
              <div id="wager-no-has" class="seat__wager-group seat__wager-group--allin">
                <div id="wager-no-has-chip" class="seat__bet-chips"></div>
              </div>
              <div id="cards" class="seat__cards seat__cards--opponent" data-card-count="2" style="width:44px;height:36px;">
                <div id="card" class="seat__card"><div id="cimg" class="card-image notranslate" translate="no"></div></div>
              </div>
              <div id="info" class="seat__info" style="position:relative;top:52px;width:110px;height:40px;"></div>
            </div>
            <div id="chat" class="table-chat"></div>
            <div id="ap" class="action-panel notranslate" translate="no" style="position:absolute;left:0;right:0;bottom:0;height:68px;"></div>
          </div>
        </div>
        <script>${bundle}</script>
      </body></html>`);

      const crossBrowser = await page.evaluate(() => {
        const Lab = (window as unknown as { DesktopFitLab: any }).DesktopFitLab;
        const tpStyle = getComputedStyle(document.getElementById('tp')!);
        const mtpStyle = getComputedStyle(document.getElementById('mtp')!);
        const apStyle = getComputedStyle(document.getElementById('ap')!);
        const chatStyle = getComputedStyle(document.getElementById('chat')!);
        const infoStyle = getComputedStyle(document.getElementById('info')!);
        const cardStyle = getComputedStyle(document.getElementById('cimg')!);
        const supportsForcedColorAdjust =
          typeof CSS !== 'undefined' && typeof CSS.supports === 'function'
            ? CSS.supports('forced-color-adjust', 'none')
            : false;

        const q125 = Lab.quantizeDesktopScale(540 / 900, 900, 1.25);
        const q150 = Lab.quantizeDesktopScale(540 / 900, 900, 1.5);
        const cleanHealth = Lab.inspectDesktopTableLayoutHealth(document.getElementById('tp'), {
          viewportWidth: 1280,
          viewportHeight: 618,
          dpr: 1.25,
          scale: q125,
          isFullscreen: false,
          mode: 'auto',
        });

        // Push ActionPanel 24px below viewport to verify anomaly detector fires
        const ap = document.getElementById('ap')!;
        ap.style.bottom = '-24px';
        const clippedHealth = Lab.inspectDesktopTableLayoutHealth(document.getElementById('tp'), {
          viewportWidth: 1280,
          viewportHeight: 618,
          dpr: 1.25,
          scale: q125,
          isFullscreen: false,
          mode: 'auto',
        });

        return {
          tpOverscrollX: tpStyle.overscrollBehaviorX,
          mtpOverscrollX: mtpStyle.overscrollBehaviorX,
          apOverscrollX: apStyle.overscrollBehaviorX,
          chatOverscrollX: chatStyle.overscrollBehaviorX,
          tpColorScheme: tpStyle.colorScheme,
          mtpColorScheme: mtpStyle.colorScheme,
          reducedEffectsBackdrop: infoStyle.backdropFilter,
          supportsForcedColorAdjust,
          cardForcedColorAdjust: cardStyle.forcedColorAdjust,
          wagerNoHasTranslate: getComputedStyle(document.getElementById('wager-no-has')!).translate,
          wagerNoHasChildTranslate: getComputedStyle(document.getElementById('wager-no-has-chip')!)
            .translate,
          apTranslate: ap.getAttribute('translate'),
          q125Fits: 900 * q125 <= 540.01,
          q150Fits: 900 * q150 <= 540.01,
          cleanAnomalyCount: cleanHealth.anomalyCount,
          clippedAnomalies: clippedHealth.anomalies,
        };
      });

      expect(crossBrowser.tpOverscrollX).toBe('none');
      expect(crossBrowser.mtpOverscrollX).toBe('none');
      expect(crossBrowser.apOverscrollX).toBe('none');
      expect(crossBrowser.chatOverscrollX).toBe('none');
      expect(crossBrowser.tpColorScheme).toContain('dark');
      expect(crossBrowser.mtpColorScheme).toContain('dark');
      expect(crossBrowser.reducedEffectsBackdrop).toBe('none');
      if (crossBrowser.supportsForcedColorAdjust) {
        expect(crossBrowser.cardForcedColorAdjust).toBe('none');
      }
      expect(crossBrowser.wagerNoHasTranslate).toBe('-12px -4px');
      expect(crossBrowser.wagerNoHasChildTranslate).toBe('none');
      expect(crossBrowser.apTranslate).toBe('no');
      expect(crossBrowser.q125Fits).toBe(true);
      expect(crossBrowser.q150Fits).toBe(true);
      expect(crossBrowser.cleanAnomalyCount).toBe(0);
      expect(crossBrowser.clippedAnomalies).toContain('action_panel_clipped_bottom');

      // Verify Desktop Hole Cards, Chips, Dealer Button, Typography & Dock Upgrade on desktop,
      // compact stage, and xlarge pref — while confirming mobile phones (390x844 without
      // .table-page--desktop-ui / .table-page--desktop-stage) remain untouched.
      await page.setContent(`<!doctype html><html><head><style>
        * { box-sizing: border-box; animation: none !important; transition: none !important; }
        html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #000; }
        ${phase2Css}
      </style></head><body>
        <div id="tp" class="table-page table-page--embedded table-page--tournament table-page--desktop-ui">
          <div id="scaler" class="table-scaler" style="--table-w:480px;width:480px;height:790px;position:relative;">
            <div class="pot-display">
              <div class="pot-display__main">
                <span class="pot-display__label">POT</span>
                <span id="pot-amt" class="pot-display__amount">500</span>
              </div>
            </div>
            <div class="seat seat--hero seat--in-hand">
              <div class="seat__cards seat__cards--hero">
                <div id="hero-card" class="seat__card seat__card--face"></div>
                <div class="seat__card seat__card--face"></div>
              </div>
              <div class="seat__avatar-wrap"><div class="seat__avatar"></div></div>
              <div class="seat__info"><span class="seat__name">hero</span><span class="seat__stack">4,880</span></div>
            </div>
            <div class="seat seat--in-hand">
              <div class="seat__cards seat__cards--opponent" style="--vh-n:2;">
                <div id="opp-card" class="seat__card seat__card--back" style="--vh-i:0;"></div>
                <div class="seat__card seat__card--back" style="--vh-i:1;"></div>
              </div>
              <div class="seat__wager-group">
                <div class="seat__bet-chips">
                  <div class="chip-physics cp--compact">
                    <div class="cp-stacks"><div class="cp-stack"><div id="chip-disc" class="cp-chip"></div></div></div>
                    <span id="bet-amt" class="cp-amount">4,888</span>
                  </div>
                </div>
              </div>
              <div id="dealer-btn" class="dealer-button">D</div>
              <div id="pos-badge" class="seat__position-badge">MP</div>
              <div class="seat__info">
                <span id="seat-name" class="seat__name">nitt</span>
                <span id="seat-stack" class="seat__stack">17,938</span>
              </div>
            </div>
          </div>
          <div class="pre-action-bar">
            <button id="pa-btn" class="pre-action-btn">Call 4,888</button>
          </div>
          <div class="tournament-dock tournament-cobalt">
            <div class="tournament-cobalt__chrome tournament-cobalt__chrome--dock" aria-hidden="true"></div>
            <div class="tournament-dock__line"><span class="tournament-dock__status">Tournament Info</span></div>
            <div id="td-row" class="tournament-dock__row">
              <div class="tournament-dock__primary">
                <div class="tournament-dock__stakes">
                  <div class="tournament-dock__seg">
                    <span id="td-lbl" class="tournament-dock__label">Level</span>
                    <span id="td-val" class="tournament-dock__value">2</span>
                  </div>
                </div>
                <div class="tournament-dock__seg tournament-dock__seg--clock">
                  <span class="tournament-dock__label">Next</span>
                  <span id="td-clock" class="tournament-dock__value tournament-dock__value--clock">08:42</span>
                </div>
              </div>
              <div id="td-footer" class="tournament-dock__footer">Next: 100 / 200</div>
            </div>
          </div>
        </div>
      </body></html>`);

      const readSizes = () =>
        page.evaluate(() => {
          const dockRect = document.querySelector('.tournament-dock')!.getBoundingClientRect();
          const rowRect = document.getElementById('td-row')!.getBoundingClientRect();
          const valRect = document.getElementById('td-val')!.getBoundingClientRect();
          const clockRect = document.getElementById('td-clock')!.getBoundingClientRect();
          const footerRect = document.getElementById('td-footer')!.getBoundingClientRect();
          return {
            heroCardW: document.getElementById('hero-card')!.getBoundingClientRect().width,
            oppCardH: document.getElementById('opp-card')!.getBoundingClientRect().height,
            chipW: document.getElementById('chip-disc')!.getBoundingClientRect().width,
            dealerW: document.getElementById('dealer-btn')!.getBoundingClientRect().width,
            bet: parseFloat(getComputedStyle(document.getElementById('bet-amt')!).fontSize),
            pot: parseFloat(getComputedStyle(document.getElementById('pot-amt')!).fontSize),
            name: parseFloat(getComputedStyle(document.getElementById('seat-name')!).fontSize),
            stack: parseFloat(getComputedStyle(document.getElementById('seat-stack')!).fontSize),
            pos: parseFloat(getComputedStyle(document.getElementById('pos-badge')!).fontSize),
            posPointerEvents: getComputedStyle(document.getElementById('pos-badge')!).pointerEvents,
            preAction: parseFloat(getComputedStyle(document.getElementById('pa-btn')!).fontSize),
            actionBtnH: parseFloat(getComputedStyle(document.getElementById('pa-btn')!).minHeight),
            tdDockH: dockRect.height,
            tdLabel: parseFloat(getComputedStyle(document.getElementById('td-lbl')!).fontSize),
            tdVal: parseFloat(getComputedStyle(document.getElementById('td-val')!).fontSize),
            tdClock: parseFloat(getComputedStyle(document.getElementById('td-clock')!).fontSize),
            tdRowH: rowRect.height,
            tdContained:
              valRect.bottom <= dockRect.bottom + 1 &&
              clockRect.bottom <= dockRect.bottom + 1 &&
              footerRect.bottom <= dockRect.bottom + 1,
          };
        });

      const nativeDesktop = await readSizes();
      expect(nativeDesktop.heroCardW).toBeGreaterThanOrEqual(88);
      expect(nativeDesktop.oppCardH).toBeGreaterThanOrEqual(17);
      expect(nativeDesktop.oppCardH).toBeLessThanOrEqual(32);
      expect(nativeDesktop.chipW).toBeGreaterThanOrEqual(21);
      expect(nativeDesktop.dealerW).toBeGreaterThanOrEqual(40);
      expect(nativeDesktop.bet).toBeGreaterThanOrEqual(19);
      expect(nativeDesktop.pot).toBeGreaterThanOrEqual(23);
      expect(nativeDesktop.name).toBeGreaterThanOrEqual(18);
      expect(nativeDesktop.stack).toBeGreaterThanOrEqual(20);
      expect(nativeDesktop.pos).toBeGreaterThanOrEqual(11.5);
      expect(nativeDesktop.posPointerEvents).toBe('none');
      expect(nativeDesktop.preAction).toBeGreaterThanOrEqual(21);
      // Dan 2026-12-15: the complete painted Cobalt tracker equals --sp-action-btn-h
      // (57.08px at 1280x618 native desktop, 70px on the canonical desktop stage),
      // keeping desktop Text Size bounded inside that fixed frame.
      expect(nativeDesktop.tdDockH).toBeCloseTo(nativeDesktop.actionBtnH, 1);
      expect(nativeDesktop.tdLabel).toBeGreaterThanOrEqual(10);
      expect(nativeDesktop.tdVal).toBeGreaterThanOrEqual(18);
      expect(nativeDesktop.tdVal).toBeLessThanOrEqual(24);
      expect(nativeDesktop.tdRowH).toBeGreaterThanOrEqual(36);
      expect(nativeDesktop.tdContained).toBe(true);

      // Compact scaled desktop stage ("the rake"'s constrained laptop/split-screen) compensates upward
      // for Hero cards, chips, and typography while keeping opponent face-down cards compact.
      await page.evaluate(() => {
        const tp = document.getElementById('tp')!;
        tp.classList.add('table-page--desktop-stage');
        tp.setAttribute('data-desktop-stage-compact', '1');
      });
      const compactStage = await readSizes();
      expect(compactStage.heroCardW).toBeGreaterThan(nativeDesktop.heroCardW);
      expect(compactStage.oppCardH).toBeLessThanOrEqual(32);
      expect(compactStage.chipW).toBeGreaterThan(nativeDesktop.chipW);
      expect(compactStage.bet).toBeGreaterThan(nativeDesktop.bet);
      expect(compactStage.pot).toBeGreaterThan(nativeDesktop.pot);
      expect(compactStage.preAction).toBeGreaterThan(nativeDesktop.preAction);
      expect(compactStage.tdDockH).toBeCloseTo(70, 1);
      expect(compactStage.tdLabel).toBeGreaterThanOrEqual(12.5);
      expect(compactStage.tdVal).toBeGreaterThanOrEqual(22.5);
      expect(compactStage.tdRowH).toBeGreaterThanOrEqual(46);
      expect(compactStage.tdContained).toBe(true);

      // Large text preference boosts dock figures inside the fixed 70px frame
      await page.evaluate(() => {
        document.getElementById('tp')!.setAttribute('data-desktop-font-scale', 'large');
      });
      const largeStage = await readSizes();
      expect(largeStage.tdDockH).toBeCloseTo(compactStage.tdDockH, 1);
      expect(largeStage.tdVal).toBeGreaterThan(compactStage.tdVal);
      expect(largeStage.tdContained).toBe(true);

      // User Extra Large preference boosts further while respecting bounded ceilings
      await page.evaluate(() => {
        document.getElementById('tp')!.setAttribute('data-desktop-font-scale', 'xlarge');
      });
      const xlargeStage = await readSizes();
      expect(xlargeStage.heroCardW).toBeGreaterThanOrEqual(compactStage.heroCardW);
      expect(xlargeStage.bet).toBeGreaterThanOrEqual(compactStage.bet);
      expect(xlargeStage.bet).toBeLessThanOrEqual(32.5);
      expect(xlargeStage.tdDockH).toBeCloseTo(compactStage.tdDockH, 1);
      expect(xlargeStage.tdVal).toBeGreaterThanOrEqual(largeStage.tdVal);
      expect(xlargeStage.tdVal).toBeLessThanOrEqual(32);
      expect(xlargeStage.tdClock).toBeLessThanOrEqual(70 * 0.53);
      expect(xlargeStage.tdContained).toBe(true);

      // Phone viewport (390x844, no desktop classes) stays untouched at TableVisualHotfix mobile size
      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate(() => {
        const tp = document.getElementById('tp')!;
        tp.classList.remove('table-page--desktop-ui', 'table-page--desktop-stage');
        tp.removeAttribute('data-desktop-stage-compact');
        tp.removeAttribute('data-desktop-font-scale');
      });
      const mobileSizes = await readSizes();
      expect(mobileSizes.bet).toBeLessThanOrEqual(13);
      expect(mobileSizes.bet).toBeLessThan(nativeDesktop.bet);
      expect(mobileSizes.heroCardW).toBeLessThan(nativeDesktop.heroCardW);
      expect(mobileSizes.chipW).toBeLessThan(nativeDesktop.chipW);
      // Tall phone (390x844, no desktop classes) reverts to its native mobile
      // action-button height (96px) rather than desktop's 70px / 57px tracker.
      expect(mobileSizes.tdDockH).toBeCloseTo(96, 1);
      expect(mobileSizes.tdContained).toBe(true);
    });
  });

  test.describe('villain hole cards outboard, compact, animation & multi-mode live-DOM contract', () => {
    const SCENARIOS = [
      {
        label: '2-max Heads-Up NLH desktop 1280x800',
        seats: 2,
        cards: 2,
        width: 1280,
        height: 800,
        landscape: false,
        narrowStage: false,
        preferredHeroIdx: 0,
      },
      {
        label: '6-max PLO6 desktop 1280x800',
        seats: 6,
        cards: 6,
        width: 1280,
        height: 800,
        landscape: false,
        narrowStage: false,
        preferredHeroIdx: 0,
      },
      {
        label: '8-max PLO4 desktop 1280x800',
        seats: 8,
        cards: 4,
        width: 1280,
        height: 800,
        landscape: false,
        narrowStage: false,
        preferredHeroIdx: 0,
      },
      {
        label: '9-max NLH Widescreen 16:10 Landscape 1440x900',
        seats: 9,
        cards: 2,
        width: 1440,
        height: 900,
        landscape: true,
        narrowStage: false,
        preferredHeroIdx: 0,
      },
      {
        label: '10-max PLO4 Widescreen 16:10 Landscape 1680x960',
        seats: 10,
        cards: 4,
        width: 1680,
        height: 960,
        landscape: true,
        narrowStage: false,
        preferredHeroIdx: 0,
      },
      {
        label: '9-max Crazy Pineapple Desktop Preferred Seat (opponent at bottom-center)',
        seats: 9,
        cards: 3,
        width: 1280,
        height: 800,
        landscape: false,
        narrowStage: false,
        preferredHeroIdx: 3,
      },
      {
        label: '6-max PLO6 Narrow Desktop Split-Screen 720x900',
        seats: 6,
        cards: 6,
        width: 720,
        height: 900,
        landscape: false,
        narrowStage: true,
        preferredHeroIdx: 0,
      },
    ] as const;

    for (const sc of SCENARIOS) {
      test(`${sc.label}: real rendered DOM keeps villain cards strictly outboard, compact, and clear of plates`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width: sc.width, height: sc.height });
        const pageClasses = [
          'table-page',
          'table-page--desktop-ui',
          sc.landscape ? 'table-page--desktop-landscape' : '',
          sc.narrowStage ? 'table-page--desktop-stage' : '',
        ]
          .filter(Boolean)
          .join(' ');

        await page.setContent(`<!doctype html><html><head>
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <style>
            * { box-sizing: border-box; animation: none !important; transition: none !important; }
            html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #0b0e14; }
            ${phase2Css}
          </style>
        </head><body>
          <div class="${pageClasses}" data-hero="true" data-seats="${sc.seats}">
            <div class="table-page__stage">
              <div class="table-container">
                <div class="table-scaler" style="${
                  sc.landscape
                    ? 'width:960px;height:600px;position:relative;margin:auto;'
                    : 'width:480px;height:793px;position:relative;margin:auto;'
                }">
                  <div class="table-surface" style="position:absolute;inset:0;"></div>
                </div>
              </div>
            </div>
          </div>
        </body></html>`);

        await page.addScriptTag({ content: bundle });

        const report = await page.evaluate(
          ({ seats, cards, landscape, preferredHeroIdx }) => {
            const Lab = (window as unknown as { DesktopFitLab: any }).DesktopFitLab;
            const scaler = document.querySelector<HTMLElement>('.table-scaler')!;
            const unscaledW = scaler.clientWidth;
            scaler.style.setProperty('--table-w', `${unscaledW}px`);
            const ring = landscape ? Lab.landscapeSeatLayoutFor(seats) : Lab.seatLayoutFor(seats);

            for (let i = 0; i < seats; i++) {
              const pos = ring[i];
              const isHero = i === preferredHeroIdx;
              const isCustomHero = isHero && preferredHeroIdx !== 0;
              const side = Lab.seatCardSide(pos.x, pos.y);
              const wrapper = document.createElement('div');
              wrapper.className = `seat-wrapper${isHero ? ' seat-wrapper--hero' : ''}${
                isCustomHero ? ' seat-wrapper--hero-custom-slot' : ''
              }${pos.y <= 15 ? ' seat-wrapper--cap seat-wrapper--top' : ''}`;
              wrapper.style.left = `${pos.x}%`;
              wrapper.style.top = `${pos.y}%`;
              const cardsHtml = isHero
                ? `<div class="seat__cards seat__cards--hero">${Array.from(
                    { length: cards },
                    () => '<div class="seat__card seat__card--face"></div>'
                  ).join('')}</div>`
                : `<div class="seat__cards seat__cards--opponent" style="--vh-n:${cards}">${Array.from(
                    { length: cards },
                    (_, idx) =>
                      `<div class="seat__card seat__card--back" style="--vh-i:${idx}"><div class="card-image card-image--back"><div class="card-back"></div></div></div>`
                  ).join('')}</div>`;
              wrapper.innerHTML = `
                <div class="seat${isHero ? ' seat--hero' : ''} seat--in-hand seat--cards-${side}" data-seat-idx="${i}">
                  ${cardsHtml}
                  <div class="seat__avatar-wrap"><div class="seat__avatar"></div></div>
                  <div class="seat__info">
                    <span class="seat__name">Seat_${i + 1}</span>
                    <span class="seat__stack">1,250</span>
                  </div>
                </div>
              `;
              scaler.append(wrapper);
            }

            void scaler.offsetHeight;

            const scalerRect = scaler.getBoundingClientRect();
            const feltRect = landscape
              ? {
                  left: scalerRect.left + scalerRect.width * 0.08,
                  right: scalerRect.left + scalerRect.width * 0.92,
                  top: scalerRect.top + scalerRect.height * 0.11,
                }
              : {
                  left: scalerRect.left + scalerRect.width * 0.134,
                  right: scalerRect.left + scalerRect.width * 0.866,
                  top: scalerRect.top + scalerRect.height * 0.089,
                };

            return Array.from(scaler.querySelectorAll<HTMLElement>('.seat:not(.seat--hero)')).map(
              (seat) => {
                const idx = Number(seat.dataset.seatIdx);
                const pos = ring[idx];
                const side = seat.classList.contains('seat--cards-left') ? 'left' : 'right';
                const plate = seat
                  .querySelector<HTMLElement>('.seat__info')!
                  .getBoundingClientRect();
                const avatar = seat
                  .querySelector<HTMLElement>('.seat__avatar-wrap')!
                  .getBoundingClientRect();
                const cardEls = Array.from(
                  seat.querySelectorAll<HTMLElement>('.seat__cards--opponent .seat__card')
                );
                const cardRects = cardEls.map((el) => el.getBoundingClientRect());
                const fanLeft = Math.min(...cardRects.map((r) => r.left));
                const fanRight = Math.max(...cardRects.map((r) => r.right));
                const fanBottom = Math.max(...cardRects.map((r) => r.bottom));
                const fanCenterX = (fanLeft + fanRight) / 2;
                const seatCenterX = (plate.left + plate.right) / 2;
                const cardH = parseFloat(getComputedStyle(cardEls[0]).height);
                const avatarH = parseFloat(
                  getComputedStyle(seat.querySelector<HTMLElement>('.seat__avatar-wrap')!).height
                );
                const overlapsPlate = cardRects.some(
                  (r) =>
                    r.left + 1 < plate.right &&
                    plate.left + 1 < r.right &&
                    r.top + 1 < plate.bottom &&
                    plate.top + 1 < r.bottom
                );
                const touchesSideFelt =
                  !landscape && pos.x <= 12
                    ? fanRight > feltRect.left + 1
                    : !landscape && pos.x >= 88
                      ? fanLeft < feltRect.right - 1
                      : false;
                return {
                  idx,
                  pos,
                  side,
                  cardCount: cardEls.length,
                  cardH,
                  avatarH,
                  ratio: avatarH > 0 ? cardH / avatarH : 0,
                  isOutboard: side === 'left' ? fanCenterX < seatCenterX : fanCenterX > seatCenterX,
                  overlapsPlate,
                  touchesSideFelt,
                  fanBottom,
                  avatarBottom: avatar.bottom,
                };
              }
            );
          },
          {
            seats: sc.seats,
            cards: sc.cards,
            landscape: sc.landscape,
            preferredHeroIdx: sc.preferredHeroIdx,
          }
        );

        expect(report.length).toBe(sc.seats - 1);
        for (const v of report) {
          expect(v.cardCount).toBe(sc.cards);
          expect(
            v.isOutboard,
            `${sc.label} seat ${v.idx} (${v.side}) must render outboard of seat center`
          ).toBe(true);
          expect(
            v.overlapsPlate,
            `${sc.label} seat ${v.idx} villain cards must never overlap nameplate`
          ).toBe(false);
          expect(
            v.touchesSideFelt,
            `${sc.label} seat ${v.idx} side-rail villain cards must never touch felt`
          ).toBe(false);
          expect(
            v.cardH,
            `${sc.label} seat ${v.idx} must stay compact (<= max(20, 0.36 * avatar))`
          ).toBeLessThanOrEqual(Math.max(20, v.avatarH * 0.365));
          expect(v.cardH).toBeGreaterThanOrEqual(16.5);
        }

        // Capture a visual artifact on the 6-max PLO6 desktop showcase for review
        if (sc.seats === 6 && sc.cards === 6 && !sc.narrowStage) {
          const shot = await page.screenshot({ type: 'png' });
          await testInfo.attach('villain-cards-6max-plo6-outboard.png', {
            body: shot,
            contentType: 'image/png',
          });
        }
      });
    }

    test('compact 2x2 multi-table tile (13px floor), high-contrast 1px rim, Pineapple discard specificity, PLO4 stagger & solo waiting notice', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.setContent(`<!doctype html><html><head>
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <style>
          * { box-sizing: border-box; }
          html, body { margin: 0; padding: 0; background: #0b0e14; }
          ${phase2Css}
        </style>
      </head><body>
        <div class="multi-table-grid multi-table-grid--cols-2-row-2">
          <div class="multi-table-grid__cell">
            <div id="tile-page" class="table-page table-page--desktop-stage" data-desktop-stage-compact="1" data-desktop-high-contrast="1" data-seats="6">
              <div class="table-scaler" style="--table-w:320px;position:relative;width:320px;height:520px;">
                <div class="seat seat--in-hand seat--cards-right" style="--seat-avatar-size:36px;">
                  <div id="tile-fan" class="seat__cards seat__cards--opponent" style="--vh-n:2;">
                    <div id="tile-card" class="seat__card seat__card--back" style="--vh-i:0;">
                      <div class="card-image card-image--back"><div id="hc-back" class="card-back"></div></div>
                    </div>
                  </div>
                </div>
                <div id="pineapple-fan" class="seat__cards seat__cards--opponent" style="--vh-n:3;">
                  <div id="pineapple-discard" class="seat__card seat__card--back seat__card--discarding" style="--vh-i:2;"></div>
                </div>
                <div id="plo-fan" class="seat__cards seat__cards--opponent seat__cards--dealing" style="--vh-n:4;">
                  <div class="seat__card seat__card--back" style="--vh-i:0;"></div>
                  <div class="seat__card seat__card--back" style="--vh-i:1;"></div>
                  <div class="seat__card seat__card--back" style="--vh-i:2;"></div>
                  <div class="seat__card seat__card--back" style="--vh-i:3;"></div>
                </div>
                <div id="solo-notice" class="cash-solo-waiting-notice" role="status">
                  <p class="cash-solo-waiting-notice__text">Waiting For Players</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </body></html>`);

      const metrics = await page.evaluate(() => {
        const tileCardH = parseFloat(
          getComputedStyle(document.getElementById('tile-card')!).height
        );
        const hcBorderW = parseFloat(
          getComputedStyle(document.getElementById('hc-back')!).borderTopWidth
        );
        const discardStyle = getComputedStyle(document.getElementById('pineapple-discard')!);
        const ploDelays = Array.from(
          document.querySelectorAll<HTMLElement>('#plo-fan .seat__card')
        ).map((el) => parseFloat(getComputedStyle(el).animationDelay));
        const noticeStyle = getComputedStyle(document.getElementById('solo-notice')!);
        // Also verify crisp normal-mode villain back rendering, desktop active/winner
        // glows (not clobbered by desktop specificity), flat reward-deck rendering,
        // 16:10 landscape height-anchored plates, and solo waiting notice yielding to banners.
        const normalPage = document.createElement('div');
        normalPage.className = 'table-page table-page--desktop-ui';
        normalPage.innerHTML =
          '<div class="seat seat--in-hand seat--cards-right" style="--seat-avatar-size:68px;">' +
          '<div id="crisp-fan" class="seat__cards seat__cards--opponent" style="--vh-n:2;">' +
          '<div id="crisp-card" class="seat__card seat__card--back" style="--vh-i:0;">' +
          '<div class="card-image card-image--back card-image--sm"><div id="crisp-back" class="card-back card-back--classic_red"></div></div>' +
          '</div></div></div>' +
          '<div class="seat seat--in-hand seat--active seat--cards-right" style="--seat-avatar-size:68px;">' +
          '<div class="seat__cards seat__cards--opponent" style="--vh-n:2;">' +
          '<div id="active-card" class="seat__card seat__card--back" style="--vh-i:0;"></div></div></div>' +
          '<div class="seat seat--in-hand seat--winner seat--cards-right" style="--seat-avatar-size:68px;">' +
          '<div class="seat__cards seat__cards--opponent" style="--vh-n:2;">' +
          '<div id="winner-card" class="seat__card seat__card--back" style="--vh-i:0;"></div></div></div>';
        document.body.appendChild(normalPage);

        const rewardPage = document.createElement('div');
        rewardPage.className = 'table-page table-page--desktop-ui';
        rewardPage.setAttribute('data-reward-deck', 'true');
        rewardPage.style.setProperty(
          '--reward-deck-compact-image',
          'linear-gradient(#0a389e,#041645)'
        );
        rewardPage.innerHTML =
          '<div class="seat seat--in-hand seat--cards-right" style="--seat-avatar-size:68px;">' +
          '<div class="seat__cards seat__cards--opponent" style="--vh-n:2;">' +
          '<div class="seat__card seat__card--back" style="--vh-i:0;">' +
          '<div class="card-image card-image--back"><div id="reward-back" class="card-back"></div></div>' +
          '</div></div></div>';
        document.body.appendChild(rewardPage);

        const landscapePage = document.createElement('div');
        landscapePage.className = 'table-page table-page--desktop-ui table-page--desktop-landscape';
        landscapePage.style.setProperty('--table-w', '1040px');
        landscapePage.style.setProperty('--table-h', '600px');
        landscapePage.innerHTML =
          '<div class="seat-wrapper"><div id="land-seat" class="seat"><div id="land-info" class="seat__info"></div></div></div>' +
          '<div class="table-surface"><div class="disconnect-toast"></div><div id="yielded-notice" class="cash-solo-waiting-notice"><p class="cash-solo-waiting-notice__text">Waiting For Players</p></div></div>';
        document.body.appendChild(landscapePage);

        const crispFanStyle = getComputedStyle(document.getElementById('crisp-fan')!);
        const crispCardStyle = getComputedStyle(document.getElementById('crisp-card')!);
        const crispBackStyle = getComputedStyle(document.getElementById('crisp-back')!);
        const activeCardShadow = getComputedStyle(
          document.getElementById('active-card')!
        ).boxShadow;
        const winnerCardShadow = getComputedStyle(
          document.getElementById('winner-card')!
        ).boxShadow;
        const rewardBackStyle = getComputedStyle(document.getElementById('reward-back')!);
        const landPlateMinW = parseFloat(
          getComputedStyle(document.getElementById('land-info')!).minWidth
        );
        const yieldedNoticeDisplay = getComputedStyle(
          document.getElementById('yielded-notice')!
        ).display;
        return {
          tileCardH,
          hcBorderW,
          discardAnim: discardStyle.animationName,
          ploDelays,
          noticePointerEvents: noticeStyle.pointerEvents,
          crispFanFilter: crispFanStyle.filter,
          crispCardBg: crispCardStyle.backgroundColor,
          crispCardShadow: crispCardStyle.boxShadow,
          crispBackSize: crispBackStyle.backgroundSize,
          crispBackBorderW: parseFloat(crispBackStyle.borderTopWidth),
          crispBackBorderColor: crispBackStyle.borderTopColor,
          activeCardShadow,
          winnerCardShadow,
          rewardBackSize: rewardBackStyle.backgroundSize,
          rewardBackBgColor: rewardBackStyle.backgroundColor,
          landPlateMinW,
          yieldedNoticeDisplay,
        };
      });

      // 36px tiled avatar * 0.346 = 12.45px -> clamped to 13px compact floor (not bloated to 17px!)
      expect(metrics.tileCardH).toBeGreaterThanOrEqual(12.5);
      expect(metrics.tileCardH).toBeLessThanOrEqual(14);
      // High-contrast mode uses crisp 1px rim on compact villain backs
      expect(metrics.hcBorderW).toBeCloseTo(1, 1);
      // Normal villain backs render full-bleed cover with one crisp white 1px stock rim,
      // transparent outer wrapper, dark separation shadow (no double white ring), and zero parent drop-shadow blur
      expect(metrics.crispFanFilter).toBe('none');
      expect(metrics.crispCardBg).toBe('rgba(0, 0, 0, 0)');
      expect(metrics.crispCardShadow).not.toContain('255, 255, 255');
      expect(metrics.crispBackSize).toContain('cover');
      expect(metrics.crispBackSize).not.toContain('contain');
      expect(metrics.crispBackBorderW).toBeCloseTo(1, 1);
      expect(metrics.crispBackBorderColor).toMatch(/rgba?\(255,\s*255,\s*255/);
      // Desktop active/winner cyan & gold glows are preserved (not clobbered by desktop overrides)
      expect(metrics.activeCardShadow).toContain('0, 229, 255');
      expect(metrics.winnerCardShadow).toContain('255, 215, 0');
      // Flat reward decks render full-bleed cover over dark #0b1930 floor (not #35598f blue)
      expect(metrics.rewardBackSize).toContain('cover');
      expect(metrics.rewardBackBgColor).toBe('rgb(11, 25, 48)');
      // Desktop 16:10 landscape height-anchored plate width is NOT clobbered to 128px
      expect(metrics.landPlateMinW).toBeLessThanOrEqual(105);
      // Solo cash waiting notice yields when DisconnectToast occupies the felt band
      expect(metrics.yieldedNoticeDisplay).toBe('none');
      // Crazy Pineapple opponent discard plays cardDiscardOut (NOT opponentCardDeal!)
      expect(metrics.discardAnim).toBe('cardDiscardOut');
      // PLO4 opponent deal stagger is strictly monotonic (0s, 0.03s, 0.06s, 0.09s) — card 2 is NOT 0.1s!
      expect(metrics.ploDelays[0]).toBeCloseTo(0, 3);
      expect(metrics.ploDelays[1]).toBeCloseTo(0.03, 3);
      expect(metrics.ploDelays[2]).toBeCloseTo(0.06, 3);
      expect(metrics.ploDelays[3]).toBeCloseTo(0.09, 3);
      // Solo cash waiting notice is strictly click-through
      expect(metrics.noticePointerEvents).toBe('none');
    });
  });
}
