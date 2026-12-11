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
  const fullCss = `${css}\n${tournamentCss}`;

  const bundle = buildSync({
    stdin: {
      contents: `
        export { computeDesktopTableFit } from './src/lib/desktopTableFit';
        export { seatLayoutFor, rotateSeatsForHero, seatCardSide } from './src/lib/tableSeatGeometry';
        export { fitSeatToViewport, seatPodPx } from './src/components/table/tableGeometry';
      `,
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true,
    format: 'iife',
    globalName: 'DesktopFitLab',
    platform: 'browser',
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
              * { box-sizing: border-box; }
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
  });
}
