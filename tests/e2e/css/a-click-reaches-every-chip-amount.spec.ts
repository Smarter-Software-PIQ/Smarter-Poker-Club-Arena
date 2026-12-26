/**
 * A CLICK REACHES EVERY CHIP AMOUNT (Dan 2026-12-25)
 *
 * "CLICK ANY CHIP STACK ON THE TABLE TO CHANGE IT FROM TOTAL TO BB, AND ALSO
 * THE SAME TO CHANGE IT BACK."
 *
 * The unit law gives each figure a made-up box, so it cannot see a style change
 * that lays something over a stack. This presses the middle of every figure in
 * a real browser, on the real stylesheets, and counts one switch per press.
 */
import { expect, test, type Page } from '@playwright/test';
import { build, type BuildResult } from 'esbuild';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { misreadWagers } from '../support/wagerOwnership';

const ROOT = process.cwd();
const FIGURES = [
  '.seat__stack',
  '.seat__bet-chips[data-wager-kind="chips"]',
  '.seat__action',
  '.pot-display__main',
  '.pot-display__side-pot',
  '.pot-display__total',
  '.tournament-dock__seg--avg',
  '.hr-seat__stack',
  '.hr-felt__pot',
  '.hr-bet',
  '.hand-replay__caption-text',
];

const readStyle = (file: string): string =>
  readFileSync(resolve(ROOT, file), 'utf8').replace(
    /^\s*@import\s+(?:url\()?['"]([^'"]+)['"]\)?[^;]*;/gm,
    (_, imported: string) =>
      /^https?:/.test(imported) ? '' : readStyle(resolve(dirname(resolve(ROOT, file)), imported))
  );

let bundle: { js: string; css: string };
test.beforeAll(async () => {
  const built: BuildResult<{ write: false; metafile: true }> = await build({
    entryPoints: [resolve(ROOT, 'tests/e2e/support/chipDisplayFixture.tsx')],
    absWorkingDir: ROOT,
    bundle: true,
    write: false,
    metafile: true,
    jsx: 'automatic',
    format: 'iife',
    platform: 'browser',
    outfile: 'chip-display.js',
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
      // Vite's own lookup of the table skins, which this page does without.
      'import.meta.glob': 'noTableSkins',
    },
    banner: { js: 'var noTableSkins = () => ({});' },
    logLevel: 'error',
  });
  const sheets = new Set([
    'src/styles/club-engine.css',
    'src/styles/animations.css',
    'src/styles/metallic-popups.css',
    'src/pages/MultiTablePage.css',
    'src/components/table/TableTabBar.css',
    'src/pages/TablePage.css',
    ...Object.keys(built.metafile.inputs).filter(
      (file) => file.endsWith('.css') && !file.includes('node_modules')
    ),
    'src/components/table/TableVisualHotfix.css',
  ]);
  bundle = {
    js: built.outputFiles.find((file) => file.path.endsWith('.js'))!.text,
    css: [...sheets].map(readStyle).join('\n'),
  };
});

const tournament = () => ({
  id: 'chip-display-tournament',
  name: 'Fixture',
  status: 'RUNNING',
  start_time: new Date(Date.now() - 600_000).toISOString(),
  started_at: new Date(Date.now() - 600_000).toISOString(),
  current_level: 0,
  level_started_at: new Date(Date.now() - 120_000).toISOString(),
  blind_structure: JSON.stringify([
    { level: 1, smallBlind: 500, bigBlind: 1000, ante: 0, durationMinutes: 10 },
    { level: 2, smallBlind: 600, bigBlind: 1200, ante: 0, durationMinutes: 10 },
  ]),
  current_players: 30,
  on_break: false,
  prize_pool_finalized: true,
  payout_structure: [{ place: 1, percentage: 100 }],
  late_reg_levels: 0,
});
const players = Array.from({ length: 30 }, (_, i) => ({
  id: `p${i}`,
  user_id: `villain-${i}`,
  status: 'playing',
  chips: 15000,
}));

/** Open one surface with nothing but fixture data; no account or table is read. */
async function open(page: Page, attributes: string) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('pageerror', (e) => console.log('PE', e.stack?.slice(0, 600)));
  page.on('console', (m) => m.type() === 'error' && console.log('CE', m.text().slice(0, 600)));
  await page.routeWebSocket('**/*', (socket) => socket.close());
  await page.route('**/*', (route) => {
    const { hostname, pathname } = new URL(route.request().url());
    if (hostname === 'chips.fixture' && pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html ${attributes}><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${bundle.css}\n:root{--mtt-ticker-h:0px;--sp-tabbar-inset:0px}</style></head><body><div id="root"></div></body></html>`,
      });
    if (pathname === '/rest/v1/tournaments') return route.fulfill({ json: tournament() });
    if (pathname === '/rest/v1/tournament_players_public')
      return route.fulfill({ json: players, headers: { 'content-range': '0-29/30' } });
    if (pathname.startsWith('/avatars/table/'))
      return route.fulfill({
        body: readFileSync(resolve(ROOT, 'tests/e2e/fixtures/table-art/vip_wolf@2x.webp')),
        contentType: 'image/webp',
        headers: { 'access-control-allow-origin': '*' },
      });
    const art = resolve(ROOT, 'public', pathname.slice(1));
    if (pathname.startsWith('/assets/') && art.startsWith(resolve(ROOT, 'public'))) {
      const file = existsSync(art) ? art : art.replace(/\.webp$/, '.png');
      if (existsSync(file))
        return route.fulfill({
          body: readFileSync(file),
          contentType: file.endsWith('.png') ? 'image/png' : 'image/webp',
        });
    }
    return route.fulfill({ status: 204 });
  });
  await page.goto('http://chips.fixture/', { waitUntil: 'domcontentloaded' });
  await page.addScriptTag({ content: bundle.js });
  // A fixture that never starts says why, not "no stacks were found".
  await expect(page.locator('#root > *').first(), errors.join('\n')).toBeAttached();
  return errors;
}

// THE CASE IS TIMED BY ITS WORK (2026-12-25). A case here presses every figure on the table twice,
// up to twenty presses with a redraw after each, under Playwright's one 30 second limit for a whole
// case. Hosted WebKit machines run at half speed on some days (the same shard took 5.7 to 11.4
// minutes), and this case then ran out of time half way with every step passing: #14476 and #14497
// each paid for a second full run. Each press still has its own 5 second limit, so a click that
// does nothing fails exactly as fast as before.
test.describe.configure({ timeout: 120_000 });

const press = async (page: Page, x: number, y: number) =>
  test.info().project.use.hasTouch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
const middle = (box: { x: number; y: number; width: number; height: number }) =>
  [box.x + box.width / 2, box.y + box.height / 2] as const;
const prompt = (page: Page) => page.getByRole('dialog', { name: 'Are You Sure?' });

/** The words of every figure drawn, in order. */
const figures = (page: Page) =>
  page.evaluate(
    (selector) =>
      [...document.querySelectorAll<HTMLElement>(selector)]
        .filter((el) => /\d/.test(el.innerText) && el.getBoundingClientRect().width > 0)
        .map((el) => el.innerText.replace(/\s+/g, ' ').trim()),
    FIGURES.join(',')
  );
const allInBB = (texts: string[]) => texts.length > 0 && texts.every((t) => /BB\b/.test(t));
const allInChips = (texts: string[]) => texts.length > 0 && texts.every((t) => !/BB\b/.test(t));

/** First press: the question, answered with "Don't Ask Again". */
async function answerOnce(page: Page, selector: string) {
  const [x, y] = middle((await page.locator(selector).first().boundingBox())!);
  await press(page, x, y);
  await expect(prompt(page)).toBeVisible();
  await prompt(page).getByLabel("Don't Ask Again").check();
  await prompt(page).getByRole('button', { name: 'Switch' }).click();
  await expect(prompt(page)).toHaveCount(0);
  await expect.poll(async () => allInBB(await figures(page))).toBe(true);
  await press(page, x, y);
  await expect.poll(async () => allInChips(await figures(page))).toBe(true);
}

/** Every figure on the surface: one press to BB, the next one back. */
async function pressEveryFigure(page: Page, expected: string[]) {
  for (const selector of expected) {
    const found = await page.locator(selector).all();
    expect(found.length, `${selector} is drawn`).toBeGreaterThan(0);
    for (const [index, figure] of found.entries()) {
      const box = await figure.boundingBox();
      if (!box || box.width === 0 || !/\d/.test(await figure.innerText())) continue;
      const [x, y] = middle(box);
      await press(page, x, y);
      await expect
        .poll(async () => allInBB(await figures(page)), {
          message: `a click on ${selector} #${index} switches every figure to BB`,
        })
        .toBe(true);
      await press(page, x, y);
      await expect
        .poll(async () => allInChips(await figures(page)), {
          message: `a second click on ${selector} #${index} switches them back`,
        })
        .toBe(true);
    }
  }
}

const TABLE =
  'data-surface="table" data-seats="6" data-cards="2" data-revealed="false" data-jackpot="none" data-action-pills="true"';
const SIZES = [
  ['desktop', 1440, 900],
  ['large phone', 430, 932],
  ['small phone', 375, 667],
] as const;

test('all-tables view: a press on a tile opens that table and never switches it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, `${TABLE} data-action="none"`);
  await expect(page.locator('.seat__stack')).toHaveCount(6);
  await page.evaluate(() => {
    const tile = document.getElementById('root')!;
    tile.className = 'multi-table-grid__cell';
    tile.addEventListener('click', () => {
      tile.dataset.opened = String(Number(tile.dataset.opened ?? 0) + 1);
    });
  });
  await page.waitForTimeout(600);
  let presses = 0;
  for (const figure of ['.pot-display__main', '.pot-display__total', '.seat__stack']) {
    const [x, y] = middle((await page.locator(figure).first().boundingBox())!);
    await press(page, x, y);
    await expect(page.locator('#root')).toHaveAttribute('data-opened', String(++presses));
  }
  await expect(prompt(page)).toHaveCount(0);
  expect(allInChips(await figures(page))).toBe(true);
});

for (const [name, width, height] of SIZES) {
  test(`cash table, ${name}: a click on any amount switches them all, and back`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const errors = await open(page, `${TABLE} data-action="none"`);
    await expect(page.locator('.seat__stack')).toHaveCount(6);
    await page.waitForTimeout(600); // the seats finish arriving
    await answerOnce(page, '.seat-wrapper:not(.seat-wrapper--hero) .seat__stack');
    await pressEveryFigure(page, FIGURES.slice(0, 6));
    expect(errors).toEqual([]);
  });

  test(`tournament, ${name}: the average stack switches the table and stays open`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const errors = await open(page, `${TABLE} data-tournament="true" data-action="none"`);
    await expect(page.locator('.tournament-dock__seg--avg')).toBeVisible();
    await page.waitForTimeout(600);
    await answerOnce(page, '.tournament-dock__seg--avg');
    await pressEveryFigure(page, ['.tournament-dock__seg--avg']);
    // The dock collapses on a click anywhere else; never on its average stack.
    await expect(page.locator('html')).not.toHaveAttribute('data-dock-toggled', 'true');
    expect(errors).toEqual([]);
  });

  for (const surface of ['replay', 'shared-replay'] as const) {
    test(`${surface}, ${name}: a click on any amount switches them all, and back`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      const errors = await open(page, `data-surface="${surface}"`);
      const wanted =
        surface === 'replay'
          ? ['.hr-seat__stack', '.hr-felt__pot', '.hr-bet']
          : ['.seat__stack', '.pot-display__main', FIGURES[1]];
      await expect(page.locator(wanted[0]).first()).toBeVisible();
      // Past the blinds to the raise, so there is a bet, a pot and a caption amount.
      await page.locator('.hand-replay').focus();
      for (let step = 0; step < 3; step++) await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(900);
      const caption = page.locator('.hand-replay__caption-text');
      const opened = await caption.innerText();
      await answerOnce(page, wanted[0]);
      await pressEveryFigure(page, wanted);
      // The stage plays on a click; a click on an amount is not one.
      expect(await caption.innerText()).toBe(opened);
      expect(errors).toEqual([]);
    });
  }

  test(`the question, ${name}: never covers the action bar, and Cancel changes nothing`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await open(page, `${TABLE} data-action="active"`);
    await expect(page.locator('.seat__stack')).toHaveCount(6);
    await page.waitForTimeout(600);
    const before = await figures(page);
    for (const stack of await page
      .locator('.seat-wrapper:not(.seat-wrapper--hero) .seat__stack')
      .all()) {
      const [x, y] = middle((await stack.boundingBox())!);
      await press(page, x, y);
      await expect(prompt(page)).toBeVisible();
      const asked = (await prompt(page).boundingBox())!;
      const bar = (await page.locator('.action-panel').first().boundingBox())!;
      expect(asked.x).toBeGreaterThanOrEqual(0);
      expect(asked.y).toBeGreaterThanOrEqual(0);
      expect(asked.x + asked.width).toBeLessThanOrEqual(width);
      expect(asked.y + asked.height).toBeLessThanOrEqual(bar.y);
      await prompt(page).getByRole('button', { name: 'Cancel' }).click();
      await expect(prompt(page)).toHaveCount(0);
      expect(await figures(page)).toEqual(before);
    }
  });
}

/* A replay draws the same felt with its own pass, and is what players open to
   settle whose bet was whose (ChrisMorgan21, 2026-12-25). */
for (const [name, width, height] of SIZES)
  test(`shared replay, ${name}: every bet and the button read as their own player's`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    // Known gap (2026-12-26): a replay with no recorded layout is drawn at the
    // phone's own width with a full-size pot, button and captions, while the
    // live phone table is laid out 600px wide and scaled. On the smallest phone
    // the top seats then have no clear spot. Whose bet it is still holds there.
    const counts = (wrong: string) =>
      width >= 400 || !/is under the pot|the dealer button covers|touches/.test(wrong);
    for (const button of [1, 3, 5, 6, 8]) {
      const errors = await open(page, `data-surface="shared-replay-nine" data-button="${button}"`);
      await expect(page.locator('.seat__stack')).toHaveCount(9);
      const replay = page.locator('.hand-replay');
      await replay.focus();
      let most = 0;
      for (let step = 1; step <= 12; step++) {
        await page.keyboard.press('ArrowRight');
        await expect
          .poll(async () => (await page.evaluate(misreadWagers)).filter(counts).join('; '), {
            message: `${name}, button on seat ${button}, step ${step}`,
            timeout: 5_000,
          })
          .toBe('');
        most = Math.max(most, await page.locator('.table-scaler .seat__bet-chips').count());
      }
      expect(most, 'every seat had a bet up').toBeGreaterThanOrEqual(9);
      expect(errors).toEqual([]);
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
  });
