/**
 * THE CHIPS HOLD STILL ON THE FELT (Dan 2026-12-18).
 *
 * "THE CHIPS MOVE BACK AND FORTH WHEN THEY ARE PUT IN THE POT, INSTEAD OF
 * BEING 100% AND ALWAYS FIXED, AND SOMETIMES THEY EVEN SUPER GLITCH."
 *
 * This replays the hand in his recording on the real seats, the real layout
 * hook and the real stylesheets, at his phone's 600px table layout: a bet, a
 * call, a raise, then an all-in. It reads every bet as each frame is drawn, so it
 * sees what a player sees, and it runs with Reduce Motion on and off, in
 * Chromium and in the iPhone's WebKit (playwright.config.ts, webkit-footer).
 */
import { expect, test, type Page } from '@playwright/test';
import { buildSync } from 'esbuild';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { registerTableLayoutWorkCases } from '../support/tableLayoutWorkCases';

const ORIGIN = 'https://smarter.poker/__chips_hold_still';
const art = (name: string) => readFileSync(resolve('tests/e2e/fixtures/table-art', name));
const readStyle = (file: string): string =>
  readFileSync(file, 'utf8').replace(
    /^\s*@import\s+(?:url\()?['"]([^'"]+)['"]\)?\s*;/gm,
    (_, imported: string) => readStyle(resolve(dirname(file), imported))
  );

function buildScene() {
  const built = buildSync({
    entryPoints: ['tests/e2e/support/portraitRailFixture.tsx'],
    jsx: 'automatic',
    outfile: 'chips-hold-still.js',
    bundle: true,
    write: false,
    metafile: true,
    format: 'iife',
    platform: 'browser',
    logLevel: 'error',
    loader: {
      '.css': 'empty',
      '.png': 'dataurl',
      '.webp': 'dataurl',
      '.svg': 'dataurl',
      '.jpg': 'dataurl',
    },
    define: {
      'import.meta.env': JSON.stringify({
        VITE_SUPABASE_URL: 'https://fixture.supabase.co',
        VITE_SUPABASE_ANON_KEY: 'fixture',
        VITE_MEDIA_BASE: 'https://smarter.poker/hub/club-arena/',
        DEV: true,
      }),
      'process.env.NODE_ENV': '"test"',
    },
  });
  const sheets = new Set([
    'src/styles/club-engine.css',
    'src/styles/animations.css',
    'src/styles/metallic-popups.css',
    'src/pages/MultiTablePage.css',
    'src/components/table/TableTabBar.css',
    'src/pages/TablePage.css',
    'src/components/table/ActionPanel.css',
    ...Object.keys(built.metafile!.inputs).filter((file) => file.endsWith('.css')),
    'src/components/table/TableChat.css',
    'src/components/table/TableVisualHotfix.css',
    // Last, as in src/main.tsx.
    'src/styles/reducedMotion.css',
  ]);
  return {
    js: built.outputFiles.find((file) => file.path.endsWith('.js'))!.text,
    css: [...sheets].map(readStyle).join('\n'),
  };
}

// One device pixel per layout pixel: positions are layout facts, and a 3x
// raster only makes a software-rendered runner paint fewer of them.
test.use({ deviceScaleFactor: 1 });

/** One live street: these chairs have these chips in front of them, everyone else has folded. */
const wagers = (bets: Record<number, number>, allIn?: number) =>
  JSON.stringify(
    Object.fromEntries(
      Array.from({ length: 9 }, (_, chair) => [
        chair,
        chair === allIn
          ? { bet: bets[chair], stack: 0, action: 'all_in' }
          : bets[chair]
            ? { bet: bets[chair] }
            : { action: 'fold' },
      ])
    )
  );

let scene: ReturnType<typeof buildScene>;
test.beforeAll(() => {
  scene = buildScene();
});

async function open(page: Page) {
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (route.request().url().startsWith(ORIGIN))
      return route.fulfill({
        contentType: 'text/html',
        body: `<html data-tournament="true" data-felt-theme="classic_green" data-active-seat="1" data-seats="9" data-cards="2" data-revealed="false" data-jackpot="none" data-action="none" data-dealer="1" data-pot-amount="1821" data-big-blind="50" data-stack="2950" data-avatar="vip_aztec_warrior@2x.webp" data-wagers='${wagers({ 1: 723 })}'><head><meta charset="utf-8"><meta name="viewport" content="width=600"><style>${scene.css}</style></head><body><div id="root"></div></body></html>`,
      });
    if (url.pathname.includes('/cards/')) {
      const file = resolve('public/cards', url.pathname.split('/cards/')[1]);
      const found = existsSync(file) ? file : file.replace(/\.webp$/, '.png');
      return existsSync(found)
        ? route.fulfill({
            body: readFileSync(found),
            contentType: found.endsWith('.png') ? 'image/png' : 'image/webp',
          })
        : route.abort();
    }
    if (url.pathname.includes('/avatars/table/'))
      return route.fulfill({
        body: art('vip_aztec_warrior@2x.webp'),
        contentType: 'image/webp',
        headers: { 'access-control-allow-origin': '*' },
      });
    return route.abort();
  });
  await page.goto(ORIGIN);
  await page.addScriptTag({ content: scene.js });
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.seat__avatar-img').length === 9 &&
      [...document.querySelectorAll<HTMLImageElement>('.seat__avatar-img')].every(
        (image) => image.complete && image.naturalWidth > 0
      )
  );
}

/** Every bet's painted position, one entry per change, over `want` paints.
 *  Counted in paints, never in time: a loaded runner paints slowly. */
const watch = (page: Page, change: Record<string, string> | null, want: number) =>
  page.evaluate(
    async ({ change, want }) => {
      const seen: Record<string, string[]> = {};
      /* Resize observers are the last script to run before a paint, in the order
         they were created, so one resized every frame and created after the
         table's own reads exactly what is about to be drawn. A posted message
         can land between a React commit and its paint, and report a position
         nobody was ever shown. */
      const probe = document.body.appendChild(document.createElement('i'));
      probe.style.cssText = 'position:fixed;left:-99px;top:0;height:1px;width:1px';
      let wide = false;
      let on = true;
      let frames = 0;
      // The layout runs again whenever a transition ends on the felt. At rest
      // nothing may end: a table that keeps re-placing itself is the same
      // defect, only quieter (and it costs a phone its battery).
      const ended: string[] = [];
      const onEnd = (event: Event) =>
        ended.push(
          `${(event as TransitionEvent).propertyName} ${(event.target as Element).className}`
        );
      document.querySelector('.table-scaler')!.addEventListener('transitionend', onEnd);
      const painted = new ResizeObserver(() => {
        frames++;
        for (const bet of document.querySelectorAll<HTMLElement>('.seat__bet-chips')) {
          const box = bet.getBoundingClientRect();
          // One bet is one player, one kind and one amount. The frame before a
          // raise commits still shows the old bet, which is its own entry.
          const amount = bet.querySelector('.cp-amount')?.textContent ?? 'all in';
          const id = `${bet.closest<HTMLElement>('.seat')!.dataset.playerId} ${amount}`;
          const at = `${Math.round(box.left)},${Math.round(box.top)}`;
          const list = (seen[id] ??= []);
          if (list[list.length - 1] !== at) list.push(at);
        }
      });
      painted.observe(probe);
      const tick = () => {
        wide = !wide;
        probe.style.width = wide ? '2px' : '1px';
        if (on) requestAnimationFrame(tick);
      };
      if (change) {
        Object.assign(document.documentElement.dataset, change);
        document.dispatchEvent(new CustomEvent('fixture-runout'));
      }
      requestAnimationFrame(tick);
      const deadline = performance.now() + 20_000;
      while (frames < want && performance.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 50));
      on = false;
      painted.disconnect();
      probe.remove();
      document.querySelector('.table-scaler')!.removeEventListener('transitionend', onEnd);
      return { seen, frames, ended };
    },
    { change, want }
  );

for (const reducedMotion of ['reduce', 'no-preference'] as const)
  test(`a bet, a call, a raise and an all-in each land and hold still (${reducedMotion})`, async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await page.emulateMedia({ reducedMotion });
    await page.setViewportSize({ width: 600, height: 1080 });
    await open(page);
    // The table's own first layout: portraits decode and the ring is placed.
    await expect
      .poll(async () => (await watch(page, null, 40)).seen['p1 723']?.length, {
        timeout: 60_000,
      })
      .toBe(1);

    const still = async (label: string, change: Record<string, string> | null, bets: string[]) => {
      const { seen, frames, ended } = await watch(page, change, 40);
      if (!change) expect(ended, `${label}: the table is at rest`).toEqual([]);
      expect(frames, `${label}: the page painted`).toBeGreaterThanOrEqual(40);
      expect(Object.keys(seen), `${label}: every bet is on the felt`).toEqual(
        expect.arrayContaining(bets)
      );
      /* A machine too slow for a layout pass per event (layoutPassBudget.ts) places
         a landing bet once more when it has landed. One settle, then still: the
         defect drew 24 to 40 positions in the same 40 paints. */
      for (const [bet, positions] of Object.entries(seen))
        expect(positions.length, `${label}: ${bet} moved ${positions}`).toBeLessThanOrEqual(
          change ? 2 : 1
        );
      return seen;
    };
    const bet = await still('a bet at rest', null, ['p1 723']);
    const call = await still('a call', { wagers: wagers({ 1: 723, 6: 723 }) }, [
      'p1 723',
      'p6 723',
    ]);
    const raise = await still('a raise', { wagers: wagers({ 1: 1900, 6: 723 }) }, [
      'p1 1,900',
      'p6 723',
    ]);
    await still('an all-in', { wagers: wagers({ 1: 1900, 6: 2127 }, 6) }, [
      'p1 1,900',
      'p6 2,127',
      'p6 all in',
    ]);
    expect(call['p1 723'], 'a call never moves the bet it calls').toEqual(bet['p1 723']);
    expect(raise['p6 723'], 'a raise never moves the bet it raises').toEqual([
      call['p6 723'].at(-1),
    ]);
  });

registerTableLayoutWorkCases(open, wagers);
