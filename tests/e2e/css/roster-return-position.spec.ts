/** Returning from a Player Record puts the roster back where it was left, and
 * keeps it there while late answers change the height of the cards above and
 * while cards above, estimated until they mount, are measured again: the same
 * player stands at the same place, at any depth and under any order.
 * The real page, router, virtual window and stylesheets run in the browser;
 * only the services that would reach an account are replaced. */
import { buildRosterReturnBundle } from './rosterReturnBundle';
import { expect, test, type Page } from '@playwright/test';

let bundle: { js: string; css: string };
test.beforeAll(async () => {
  bundle = await buildRosterReturnBundle();
});

interface Late {
  presenceMs: number;
  figuresMs: number;
  onlineAtRead: string[];
  onlineNow: string[];
  seatedAtRead: string[];
  gone: string[];
}
const SETTLED: Late = {
  presenceMs: 0,
  figuresMs: 0,
  onlineAtRead: [],
  onlineNow: [],
  seatedAtRead: [],
  gone: [],
};

const cardHeights = (page: Page) =>
  page
    .locator('.member-row')
    .evaluateAll((rows) => rows.slice(0, 4).map((row) => row.getBoundingClientRect().height));

const DESKTOP = { width: 1280, height: 720 };
const PHONE = { width: 390, height: 844 };

async function openRoster(
  page: Page,
  { size = DESKTOP, sort = 'name', late = {} as Partial<Late>, first = 'Player 0' } = {}
) {
  await page.setViewportSize(size);
  // Nothing but this page is served: no account, no network, no web font.
  await page.route('**/*', (route) => route.abort());
  await page.route('https://roster.test/', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><style>*,*::before,*::after{box-sizing:border-box}body{margin:0}</style><style>${bundle.css}</style><div id="root"></div>`,
    })
  );
  await page.goto('https://roster.test/');
  await page.evaluate((fx) => Object.assign(window, { fx }), { ...SETTLED, ...late });
  await page.addScriptTag({ content: bundle.js });
  await expect(page.locator('.member-row').first()).toBeVisible();
  await page.getByRole('combobox', { name: 'Sort Players' }).selectOption(sort);
  await page.locator('.members-columns summary').click();
  await page.getByRole('checkbox', { name: 'Fees', exact: true }).uncheck();
  await page.locator('.members-columns summary').click();
  await expect(page.locator('.member-row').first()).toContainText(first);
  await page.waitForTimeout(300);
}

/** Open a card from where the list stands, let the late answers differ from what
 * the roster read said, and come back. */
async function visitRecordAndReturn(page: Page, late: Partial<Late>, meanwhile?: () => void) {
  await page.evaluate((fx) => Object.assign(window, { fx }), { ...SETTLED, ...late });
  // A keyboard-style activation: a pointer click may scroll the list first.
  await page
    .getByRole('button', { name: /^Open Player / })
    .nth(5)
    .evaluate((button: HTMLElement) => button.click());
  await expect(page.getByRole('button', { name: 'Back To Players' })).toBeVisible();
  if (meanwhile) await page.evaluate(meanwhile);
  await page.getByRole('button', { name: 'Back To Players' }).click();
  await expect(page.locator('.member-row').first()).toBeVisible();
}

const scrollTop = (page: Page) =>
  page.locator('.members-viewport').evaluate((node) => node.scrollTop);

/** Every card on screen, top first: whose it is, and where it stands. */
const onScreen = (page: Page) =>
  page.locator('.members-viewport').evaluate((node) => {
    const edge = node.getBoundingClientRect();
    return [...node.querySelectorAll('.member-row')]
      .map((card) => ({
        name: card.querySelector('.member-alias')!.textContent!.trim(),
        box: card.getBoundingClientRect(),
      }))
      .filter(({ box }) => box.bottom > edge.top + 0.5 && box.top < edge.bottom)
      .map(({ name, box }) => ({ name, top: box.top - edge.top }));
  });
type Shown = Awaited<ReturnType<typeof onScreen>>;

/** Scroll as a reader does, until the cards there have been measured. */
async function scrollList(page: Page, top: number) {
  const viewport = page.locator('.members-viewport');
  // Deep positions exist only once their pages have been read.
  await expect
    .poll(
      async () => {
        await viewport.evaluate((node, y) => (node.scrollTop = y), top);
        return scrollTop(page);
      },
      { timeout: 15_000 }
    )
    .toBe(top);
  // A busy runner delivers the scroll event late: wait for the cards to be
  // there, and to have stopped moving, rather than for a fixed time.
  let last = '';
  await expect
    .poll(
      async () => {
        const now = JSON.stringify(await onScreen(page));
        const settled = now !== '[]' && now === last;
        last = now;
        return settled;
      },
      { timeout: 15_000, intervals: [250] }
    )
    .toBe(true);
}

function expectSamePlace(now: Shown, left: Shown, player = left[0]) {
  const back = now.find(({ name }) => name === player.name);
  expect(
    back,
    `${player.name} is on screen; the list shows ${now.map((c) => c.name)}`
  ).toBeTruthy();
  expect(Math.abs(back!.top - player.top)).toBeLessThanOrEqual(1);
}

/** From the moment the player is back, they stay put while the answers land. */
async function expectHeldThroughLateAnswers(page: Page, left: Shown, player = left[0]) {
  await expect
    .poll(async () => (await onScreen(page)).some(({ name }) => name === player.name), {
      timeout: 10_000,
    })
    .toBe(true);
  for (let i = 0; i < 12; i += 1) {
    expectSamePlace(await onScreen(page), left, player);
    await page.waitForTimeout(100);
  }
}

// THE CASE IS TIMED BY ITS WORK (2026-12-31, as a-click-reaches-every-chip-amount). A case here
// scrolls up to three times, each allowed 15 seconds, then leaves and comes back, all inside
// Playwright's one 30 second limit. On a slow WebKit machine (the first case took 21 seconds, not
// its usual 5) the promo case ran out of time with every step working, and stopped a pull request
// that never touched the roster. Every step keeps its own limit, so a real fault fails as fast.
test.describe.configure({ timeout: 120_000 });

test('the production case: a seated player above turns out to be as they were left', async ({
  page,
}) => {
  // The roster read says seated, the seat watch says online only. The first card
  // loses 23px, and the list used to settle at 425.
  await openRoster(page, { late: { onlineNow: ['p0'] } });
  await scrollList(page, 448);
  await visitRecordAndReturn(page, { presenceMs: 600, seatedAtRead: ['p0'], onlineNow: ['p0'] });
  const before = await cardHeights(page);
  await expect.poll(async () => (await cardHeights(page)).join()).not.toBe(before.join());
  await page.waitForTimeout(200);
  expect(await scrollTop(page)).toBe(448);
});

const LATE_ANSWERS: Array<[string, Partial<Late>]> = [
  ['a seated player above turns out to be online', { seatedAtRead: ['p0'], onlineNow: ['p0'] }],
  ['players above come online', { onlineNow: ['p0', 'p1'] }],
  ['players above go offline', { onlineAtRead: ['p0', 'p1'] }],
];
for (const [name, late] of LATE_ANSWERS) {
  test(`the returned roster keeps its top player in place when ${name}`, async ({ page }) => {
    await openRoster(page);
    await scrollList(page, 448);
    const left = await onScreen(page);
    await visitRecordAndReturn(page, { presenceMs: 600, ...late });
    await expect.poll(async () => (await onScreen(page))[0].name).toBe(left[0].name);
    const before = await cardHeights(page);
    expectSamePlace(await onScreen(page), left);
    // The late answer must really change a card above, or this proves nothing.
    await expect.poll(async () => (await cardHeights(page)).join()).not.toBe(before.join());
    expectSamePlace(await onScreen(page), left);
    await page.waitForTimeout(200);
    expectSamePlace(await onScreen(page), left);
  });
}

for (const [device, size] of [
  ['desktop', DESKTOP],
  ['phone', PHONE],
] as const) {
  // The first read holds 200 players; 60000 is beyond it and needs more pages.
  for (const depth of [5_000, 20_000, 60_000]) {
    for (const sort of ['name', 'activity']) {
      test(`${device}: ${depth}px down by ${sort}, the same player comes back`, async ({
        page,
      }) => {
        // Under Active Now these lead the list, but only once the live answers
        // say so: the returning list paints in another order first.
        const online = ['p60', 'p90', 'p150', 'p199'];
        await openRoster(page, {
          size,
          sort,
          late: { onlineNow: online },
          first: sort === 'activity' ? 'Player 60' : 'Player 0',
        });
        await scrollList(page, depth);
        const left = await onScreen(page);
        await visitRecordAndReturn(page, { presenceMs: 500, figuresMs: 300, onlineNow: online });
        await expectHeldThroughLateAnswers(page, left);
        expect((await onScreen(page)).map((c) => c.name)).toEqual(left.map((c) => c.name));
      });
    }
  }
}

test('a filtered list returns to the same player', async ({ page }) => {
  await openRoster(page);
  await page.getByRole('combobox', { name: 'Filter Players' }).selectOption('online');
  await expect(page.locator('.member-row').first()).toBeVisible();
  await scrollList(page, 5_000);
  const left = await onScreen(page);
  await visitRecordAndReturn(page, { presenceMs: 500, onlineNow: ['p3', 'p20'] });
  await expect(page.getByRole('combobox', { name: 'Filter Players' })).toHaveValue('online');
  await expectHeldThroughLateAnswers(page, left);
});

test('the roster does not render Check Promo Filters', async ({ page }) => {
  await openRoster(page);
  await expect(page.getByRole('button', { name: 'Check Promo Filters' })).toHaveCount(0);
});

test('a top player who comes online leaves the list where it was', async ({ page }) => {
  await openRoster(page, { sort: 'activity' });
  await scrollList(page, 5_000);
  const left = await onScreen(page);
  const mover = left[0].name.replace('Player ', 'p');
  await visitRecordAndReturn(page, { presenceMs: 500, onlineNow: [mover] });
  await expectHeldThroughLateAnswers(page, left, left[1]);
  expect((await onScreen(page)).map((c) => c.name)).not.toContain(left[0].name);
});

test('a top player who left the club hands the place to the next one', async ({ page }) => {
  await openRoster(page);
  await scrollList(page, 5_000);
  const left = await onScreen(page);
  await visitRecordAndReturn(page, { gone: [left[0].name.replace('Player ', 'p')] });
  await expectHeldThroughLateAnswers(page, left, left[1]);
});

test('the saved pixels still apply when none of the saved players is left', async ({ page }) => {
  await openRoster(page);
  await scrollList(page, 5_000);
  const gone = (await onScreen(page)).map((c) => c.name.replace('Player ', 'p'));
  await visitRecordAndReturn(page, { presenceMs: 400, gone });
  await expect.poll(() => scrollTop(page)).toBe(5_000);
  await page.waitForTimeout(600);
  expect(await scrollTop(page)).toBe(5_000);
});

test('a position saved before players were saved still restores its pixels', async ({ page }) => {
  await openRoster(page);
  await scrollList(page, 5_000);
  await visitRecordAndReturn(page, {}, () => {
    const key = Object.keys(sessionStorage).find((k) => k.startsWith('roster_position_v1_'))!;
    const { players, row, ...old } = JSON.parse(sessionStorage.getItem(key)!);
    if (!players?.length || !(row > 0)) throw new Error('no players were saved');
    sessionStorage.setItem(key, JSON.stringify(old));
  });
  await expect.poll(() => scrollTop(page)).toBe(5_000);
});

test('late answers never pull back a reader who has scrolled on', async ({ page }) => {
  await openRoster(page);
  await scrollList(page, 5_000);
  const left = await onScreen(page);
  await visitRecordAndReturn(page, { presenceMs: 1_500, onlineNow: ['p25', 'p34', 'p36'] });
  await expect.poll(async () => (await onScreen(page))[0].name).toBe(left[0].name);
  await page.locator('.members-viewport').evaluate((node) => (node.scrollTop += 900));
  await page.waitForTimeout(200);
  const moved = await onScreen(page);
  expect(moved.map((c) => c.name)).not.toContain(left[0].name);
  await page.waitForTimeout(1_800);
  expect((await onScreen(page)).map((c) => c.name)).not.toContain(left[0].name);
});

test('the browser keeps the list steady again once the reader scrolls it', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'WebKit has no overflow-anchor to hand back');
  await openRoster(page);
  const viewport = page.locator('.members-viewport');
  const anchor = () => viewport.evaluate((node) => getComputedStyle(node).overflowAnchor);
  expect(await anchor()).toBe('auto');
  await viewport.evaluate((node) => (node.scrollTop = 448));
  await visitRecordAndReturn(page, {});
  await expect.poll(() => scrollTop(page)).toBe(448);
  expect(await anchor()).toBe('none');
  await viewport.hover();
  await page.mouse.wheel(0, 120);
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(448);
  await expect.poll(anchor).toBe('auto');
});
