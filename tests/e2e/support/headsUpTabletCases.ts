import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/**
 * HEADS UP ON A TABLET (Dan 2027-01-01, with a photo of his iPad mini): "the view
 * is terrible ... avatars are too big, villain is to large, things aren't lined up
 * right, rabbit hunt doesn't display, shit gets cut off".
 *
 * Every two-seat case before this one was a phone or a desktop, so an iPad mini
 * (744px, inside the 768px breakpoint) wore the phone's 1.9 portraits with the pot
 * printed over the opponent's name and nothing failed. These render the real table
 * at the iPad sizes, with the stats box on, and measure what he saw.
 */
const ROOT = process.cwd();
const VIEWER = '47965354-0e56-43ef-931c-ddaab82af765';
const art = (name: string) => resolve(ROOT, 'tests/e2e/fixtures/table-art', name);

const STATES = {
  'a blind hand':
    'data-board="none" data-pot-amount="0" data-dealer="1" data-revealed="false" data-action="preflop"' +
    ` data-wagers='{"0":{"bet":50,"stack":950},"1":{"bet":25,"stack":975}}'`,
  'a river bet':
    'data-pot-amount="600" data-dealer="0" data-revealed="false" data-action="active"' +
    ` data-wagers='{"0":{"bet":0,"stack":700},"1":{"bet":300,"stack":400,"action":"bet"}}'`,
  'a Rabbit Hunt run-out':
    'data-rabbit="0" data-pot-amount="75" data-dealer="1" data-action="none"' +
    ` data-wagers='{"0":{"stack":1025},"1":{"stack":975}}'`,
} as const;

const fixture = () =>
  build({
    stdin: {
      resolveDir: ROOT,
      sourcefile: 'heads-up-tablet-fixture.tsx',
      loader: 'tsx',
      contents: `
        import React, { useRef } from 'react';
        import { createRoot } from 'react-dom/client';
        import { ToastProvider } from './src/components/common/Toast';
        import { useDesktopTableFit } from './src/hooks/useDesktopTableFit';
        import { useTableEnvironment } from './src/hooks/useTableEnvironment';
        import { PlayerHudContext } from './src/components/hud/playerHudContextValue';
        import { Review } from './tests/e2e/support/portraitRailScene';
        const stat = (id, label, pct) => ({ id, label, pct, n: 100, tone: 'mid', trend: null });
        const seat = { hands: 213, confidence: 3, plate: [stat('vpip', 'VPIP', 52), stat('pfr', 'PFR', 20),
          stat('threeBet', '3BET', 10), stat('af', 'AGG', 20), stat('cbetFlop', 'CBET', 62), stat('wtsd', 'WTSD', 45)] };
        const hud = { tableId: 't', viewerId: '${VIEWER}', handNumber: 1, active: true, sheet: null,
          openSheet() {}, closeSheet() {}, noteTagsFor: () => [], registerSeat: () => () => {},
          hud: { packet: { access: 'vip' }, access: 'vip', switchedOn: true, showPlates: true, live: true,
            seatFor: (id) => (id === 'p0' ? null : seat) } };
        function Scene() {
          const page = useRef(null);
          useTableEnvironment('heads-up-tablet', page);
          const desktopFit = useDesktopTableFit(page, false);
          return <Review pageRootRef={page} desktopFit={desktopFit} />;
        }
        createRoot(document.getElementById('root')).render(
          <ToastProvider><PlayerHudContext.Provider value={hud}><Scene /></PlayerHudContext.Provider></ToastProvider>
        );`,
    },
    bundle: true,
    write: false,
    metafile: true,
    jsx: 'automatic',
    format: 'iife',
    platform: 'browser',
    outfile: 'heads-up-tablet.js',
    logLevel: 'silent',
    loader: {
      '.css': 'empty',
      '.png': 'dataurl',
      '.webp': 'dataurl',
      '.svg': 'dataurl',
      '.jpg': 'dataurl',
    },
    define: {
      'import.meta.env': JSON.stringify({
        VITE_SUPABASE_URL: 'https://dummy.supabase.co',
        VITE_SUPABASE_ANON_KEY: 'fixture',
        BASE_URL: '/',
        DEV: true,
      }),
      'process.env.NODE_ENV': '"test"',
    },
  });
let built: ReturnType<typeof fixture> | undefined;

const readStyle = (file: string): string =>
  readFileSync(resolve(ROOT, file), 'utf8').replace(
    /^\s*@import\s+(?:url\()?['"]([^'"]+)['"]\)?\s*;/gm,
    (_, imported: string) => readStyle(resolve(dirname(file), imported))
  );

export function registerHeadsUpTabletCases() {
  test.describe('a heads-up table on a tablet', () => {
    for (const [width, height] of [
      [744, 1050],
      [744, 1133],
      [768, 954],
      [820, 1106],
      [1024, 1292],
      [1180, 746],
    ] as const)
      for (const [name, attributes] of Object.entries(STATES))
        test(`keeps ${name} clear and uncut at ${width}x${height}`, async ({
          browser,
          browserName,
        }) => {
          test.setTimeout(60_000);
          test.skip(browserName === 'firefox', 'Firefox does not emulate a touch tablet.');
          built ??= fixture();
          const { outputFiles, metafile } = await built;
          const css = [
            ...new Set([
              'src/styles/club-engine.css',
              'src/styles/animations.css',
              'src/styles/metallic-popups.css',
              'src/styles/reducedMotion.css',
              'src/pages/MultiTablePage.css',
              'src/components/table/TableTabBar.css',
              'src/pages/TablePage.css',
              'src/components/table/TableChat.css',
              ...Object.keys(metafile!.inputs).filter((file) => file.endsWith('.css')),
              'src/components/table/TableVisualHotfix.css',
            ]),
          ]
            .map(readStyle)
            .join('\n');
          const context = await browser.newContext({
            viewport: { width, height },
            screen: { width, height },
            isMobile: true,
            hasTouch: true,
          });
          const page = await context.newPage();
          try {
            await page.routeWebSocket('**/*', (socket) => socket.close());
            await page.route('**/*', async (route) => {
              const { hostname, pathname } = new URL(route.request().url());
              if (hostname === 'heads-up.fixture' && pathname === '/')
                return route.fulfill({
                  contentType: 'text/html',
                  body: `<!doctype html><html data-short-match="true" data-tournament="true" data-seats="2" data-cards="2" data-jackpot="none" data-names="KingFish,Nevin" data-avatar-names="free_lion@2x.webp,free_wizard@2x.webp" ${attributes}><head><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><style>${css}</style></head><body><div id="root"></div></body></html>`,
                });
              const file = pathname.includes('/avatars/table/')
                ? art(decodeURIComponent(pathname.split('/').pop()!))
                : pathname.includes('/cards/')
                  ? resolve(ROOT, 'public/cards', pathname.split('/cards/')[1])
                  : /\/icon-(chat|timebank|rabbit|prevhand)\.webp$/.test(pathname)
                    ? art(pathname.split('/').pop()!)
                    : '';
              const found = [file, file.replace(/\.webp$/, '.png')].find(
                (path) => path && existsSync(path)
              );
              if (!found)
                return pathname.startsWith('/rest/') ? route.fulfill({ json: [] }) : route.abort();
              return route.fulfill({
                path: found,
                headers: { 'access-control-allow-origin': '*' },
              });
            });
            await page.goto('https://heads-up.fixture/');
            await page.addScriptTag({
              content: outputFiles!.find((file) => file.path.endsWith('.js'))!.text,
            });
            await expect(page.locator('.seat__avatar-img')).toHaveCount(2);

            const faults = () =>
              page.evaluate(() => {
                type Box = { left: number; top: number; right: number; bottom: number };
                const boxes = (selector: string): Box[] =>
                  [...document.querySelectorAll<HTMLElement>(selector)]
                    .filter((el) => getComputedStyle(el).visibility !== 'hidden')
                    .map((el) => el.getBoundingClientRect())
                    .filter((box) => box.width > 0 && box.height > 0);
                const meet = (a: Box, b: Box) =>
                  Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
                  Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
                const found: string[] = [];
                const apart = (a: string, b: string) => {
                  for (const first of boxes(a))
                    for (const second of boxes(b))
                      if (meet(first, second)) found.push(`${a} covers ${b}`);
                };
                // What was printed over what, on his iPad.
                apart('.pot-area', '.seat__info');
                apart('.pot-area', '.community-cards__card');
                apart('.pot-area', '.seat__bet-chips');
                apart('.seat__avatar-img', '.community-cards__card');
                apart('.seat__cards--opponent .seat__card--back', '.hud-box__cell');
                // His bet lies in front of him, never past the pot.
                for (const bet of boxes('.seat-wrapper--cap .seat__bet-chips'))
                  for (const pot of boxes('.pot-display'))
                    if (bet.top > pot.bottom - 1) found.push('his bet is past the pot');
                // What was cut off.
                const bar = boxes('.multi-table-page__tab-bar-wrapper')[0];
                const actions = boxes('.action-panel-wrapper')[0];
                for (const box of boxes('.hud-box,.seat__info'))
                  if (box.top < bar.bottom - 1) found.push('an opponent is cut off by the tab bar');
                if (document.documentElement.dataset.action !== 'none')
                  for (const box of boxes('.seat__info'))
                    if (box.bottom > actions.top + 1) found.push('a name plate is cut off');
                // The portraits were half the screen wide.
                for (const box of boxes('.seat__avatar-img'))
                  if (box.right - box.left > innerWidth * 0.3) found.push('a portrait is too big');
                const felt = boxes('.table-scaler')[0];
                if (Math.abs((felt.left + felt.right) / 2 - innerWidth / 2) > 2)
                  found.push('the table is off centre');
                return found;
              });
            await expect.poll(faults, { timeout: 15_000 }).toEqual([]);
            if (name === 'a Rabbit Hunt run-out') {
              await expect(page.locator('.community-cards__card--rabbit')).toHaveCount(5);
              const button = page.locator('.rabbit-hunt__button');
              await expect(button).toBeVisible();
              await button.click({ trial: true });
            }
          } finally {
            await context.close();
          }
        });
  });
}
