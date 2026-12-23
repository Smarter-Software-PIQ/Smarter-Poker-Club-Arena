/** Every other way a player arrives at a table, watched frame by frame.
 *
 * TheRake, 2026-12-22, reported the flashing on a tournament move. A felt can
 * be thrown away or shown half drawn on the way in from anywhere: from another
 * page, on a reload, after a dropped link, around a break, with several tables
 * moving at once. And an arrival is only good if the player can play: their
 * cards, their stack and all of the turn clock the engine gave them.
 * FIXTURE EVIDENCE ONLY.
 */
import { expect, test, type Page } from '@playwright/test';
import {
  FROM,
  LAST,
  NEXT,
  ROOM,
  TO,
  flashesIn,
  open,
  record,
  recorded,
  recorder,
  snapshot,
  type Frame,
} from './moving-seat-fixture';

test.skip(!process.env.LIVE_TURN_DIST, 'requires the isolated build under test');

const USUAL = { roster: 350, table: 300, engine: 450, rest: 250 };

async function keep(frames: Frame[]): Promise<Frame[]> {
  await test.info().attach('frames.json', {
    body: JSON.stringify(frames, null, 1),
    contentType: 'application/json',
  });
  if (process.env.LIVE_TURN_PRINT) for (const f of frames) console.log(JSON.stringify(f));
  return frames;
}

const seat = (page: Page, name: string) => page.locator('.seat__name', { hasText: name }).first();

/** Once a felt is uncovered it is whole, and it stays. */
function expectWholeOnceShown(frames: Frame[]): void {
  const first = frames.findIndex((f) => f.box !== '-' && f.felt !== 'covered');
  expect(first, 'a felt was shown').toBeGreaterThanOrEqual(0);
  const shown = frames.slice(first);
  expect(flashesIn(shown), 'no cover, empty or half-drawn felt after the first').toEqual([]);
  expect(shown.filter((f) => f.players < 9)).toEqual([]);
  expect(new Set(shown.map((f) => f.chairs)).size, 'the ring never changes size').toBe(1);
}

test('from another page of the app, the table arrives whole', async ({ page }) => {
  await open(page, USUAL, 'tournament', { settle: false, path: 'legal' });
  await expect(page.getByRole('heading', { name: 'Legal Center' })).toBeVisible({
    timeout: 60_000,
  });
  // A client-side navigation, as every Join and View button makes.
  await page.evaluate((id) => {
    history.pushState({}, '', `/hub/club-arena/table/${id}`);
    dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }, FROM);
  await expect(seat(page, 'Old1')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(4_000);
  expectWholeOnceShown(await keep(await recorded(page)));
});

test('a reload in the middle of a game brings the table back whole', async ({ page }) => {
  await open(page, USUAL);
  // The recorder runs from the new document's first frame.
  await page.addInitScript(recorder);
  await page.reload();
  await expect(seat(page, 'Old1')).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(4_000);
  expectWholeOnceShown(await keep(await recorded(page)));
});

test('a dropped link never takes the felt off the screen', async ({ page }) => {
  const table = await open(page, USUAL);
  const stop = await record(page);
  await table.engine.drop();
  await page.waitForTimeout(9_000);
  const frames = await keep(await stop());
  expect(frames.filter((f) => f.felt !== 'old' || f.players !== 9)).toEqual([]);
  expect(new Set(frames.map((f) => f.chairs)).size).toBe(1);
  // It did come back: the last words on screen are not a connection notice.
  expect(frames.at(-1)!.words).not.toMatch(/connecting/i);
});

test('a hand dealt after a break starts on the same felt', async ({ page }) => {
  const table = await open(page, USUAL);
  const stop = await record(page);
  const idle = { ...snapshot(FROM, 210, true, 'tournament'), stage: 'waiting', pot: 0 };
  table.engine.publish(FROM, idle);
  await page.waitForTimeout(2_000);
  table.engine.publish(FROM, snapshot(FROM, 211, true, 'tournament'));
  await page.waitForTimeout(2_500);
  const frames = await keep(await stop());
  expect(frames.filter((f) => f.felt !== 'old' || f.players !== 9)).toEqual([]);
});

test('two tables moving together: each changes once, and neither steals the screen', async ({
  page,
}) => {
  const table = await open(page, USUAL, 'tournament', { seatedAt: [FROM, NEXT] });
  // Both chairs are open as tabs before either one moves.
  await expect(page.locator('.table-tab-bar__tab')).toHaveCount(2, { timeout: 15_000 });
  await page.waitForTimeout(3_000);
  const stop = await record(page);
  table.move(TO, FROM);
  table.move(LAST, NEXT);
  await expect(seat(page, 'New1')).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(3_000);
  const frames = await keep(await stop());
  expect(flashesIn(frames)).toEqual([]);
  expect(page.url()).toContain(TO);
  await expect(page.locator('.table-tab-bar__tab')).toHaveCount(2);
  // The other table moved behind it and is whole the moment it is opened.
  const other = await record(page);
  await page.locator('.table-tab-bar__tab:not(.table-tab-bar__tab--active)').first().click();
  await expect(seat(page, 'Last1')).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(1_000);
  expect(flashesIn(await keep(await other()))).toEqual([]);
});

for (const [width, height] of [
  [1280, 720],
  [1024, 768],
] as const)
  test(`a table that moves in the background into their own turn says so on its tab: ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const table = await open(page, USUAL, 'tournament', { seatedAt: [FROM, NEXT] });
    await expect(page.locator('.table-tab-bar__tab')).toHaveCount(2, { timeout: 15_000 });
    await page.waitForTimeout(3_000);
    const stop = await record(page);
    table.move(LAST, NEXT, { leftMs: 13_000 });
    await expect(
      page.locator('.table-tab-bar__tab--turn:not(.table-tab-bar__tab--active)')
    ).toHaveAttribute('aria-label', /Your Turn/, { timeout: 4_000 });
    await page.waitForTimeout(1_000);
    await page.screenshot({ path: test.info().outputPath('background-turn.png') });
    const frames = await keep(await stop());
    // The player's own screen is never switched for them.
    expect(frames.filter((f) => f.felt !== 'old' || f.players !== 9)).toEqual([]);
    expect(page.url()).toContain(FROM);
    // Nothing is laid over or above the felt for it (Dan 2026-12-22: no Action
    // Queue), so the table being played never moves or shrinks.
    expect(new Set(frames.map((f) => f.box)).size, 'the felt never changes size').toBe(1);
    await expect(page.getByText(/Action Queue/i)).toHaveCount(0);
  });

test('a reload in the middle of their own turn is not spent under the loading cover', async ({
  page,
}) => {
  // The theme answer hangs: the slowest thing the cover waits for.
  const table = await open(page, USUAL, 'tournament', { theme: 9_000, settle: false });
  table.engine.state.set(FROM, snapshot(FROM, 210, true, 'tournament', { leftMs: 14_000 }));
  table.engine.dealt.set(FROM, 210);
  await page.reload();
  const fold = page.getByRole('button', { name: /^fold/i }).first();
  await expect(seat(page, 'Old1')).toBeAttached({ timeout: 30_000 });
  const at = Date.now();
  await expect(page.locator('.table-art-cover')).toHaveCount(0, { timeout: 12_000 });
  const covered = Date.now() - at;
  await expect(fold).toBeVisible({ timeout: 3_000 });
  console.log(`own turn uncovered ${covered} ms after its players`);
  expect(covered).toBeLessThan(3_000);
  await keep(await recorded(page));
});

test('a chair taken into its Lightning room arrives on a whole felt, and stays on it', async ({
  page,
}) => {
  const table = await open(page, USUAL, 'cash', { lightning: true });
  const stop = await record(page);
  table.openRoom();
  await expect(seat(page, 'Room1')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(2_500);
  // The next hand: a new table of opponents in the same room.
  const hand = snapshot(ROOM, 502, true, 'cash');
  const before = table.engine.state.get(ROOM) as typeof hand & { lightning: object };
  table.engine.dealt.set(ROOM, 502);
  table.engine.publish(ROOM, {
    ...hand,
    lightning: { ...before.lightning, hand_id: hand.hand_id },
  } as typeof hand);
  await page.waitForTimeout(2_000);
  await page.screenshot({ path: test.info().outputPath('lightning-room.png') });
  const frames = await keep(await stop());
  /* The opponents walk in one after another: Lightning's own arrival motion
     (components/table/seatArrival.ts). Everything else is there at once, the
     player's own chair included, and nothing is redrawn after. */
  const inRoom = frames.filter((f) => f.brand.includes('Lightning Games'));
  expect(frames.filter((f) => f.felt === 'covered' || f.felt === 'mixed')).toEqual([]);
  expect(inRoom.filter((f) => f.players < 1)).toEqual([]);
  expect(new Set(inRoom.map((f) => f.chairs)).size, 'the ring never changes size').toBe(1);
  expect(new Set(inRoom.map((f) => f.box)).size, 'the felt never changes size').toBe(1);
  expect(inRoom.filter((f) => f.brand.includes('?/?'))).toEqual([]);
  const whole = inRoom.findIndex((f) => f.players === 9);
  expect(inRoom[whole].t - inRoom[0].t).toBeLessThan(1_500);
  expect(inRoom.slice(whole).every((f) => f.players === 9)).toBe(true);
  expect(page.url()).toContain(ROOM);
});

for (const [title, timing] of [
  ['usual answers', USUAL],
  ['a slow table row', { roster: 900, table: 6_000, engine: 200, rest: 900 }],
] as const)
  test(`moved into their own turn, the player can act at once: ${title}`, async ({ page }) => {
    const table = await open(page, timing);
    const stop = await record(page);
    const at = Date.now();
    table.move(TO, FROM, { leftMs: 12_000 });
    const fold = page.getByRole('button', { name: /^fold/i }).first();
    await expect(fold).toBeVisible({ timeout: 12_000 });
    const ready = Date.now() - at;
    await page.waitForTimeout(1_500);
    await page.screenshot({ path: test.info().outputPath('first-turn.png') });
    const frames = await keep(await stop());
    console.log(`own turn ready after ${ready} ms (${title})`);
    expect(flashesIn(frames)).toEqual([]);
    // Their own two cards, painted; the stack they brought; nobody else's turn.
    for (const face of ['spades_a', 'diamonds_k'])
      await expect(
        page.locator(`canvas[data-card-artwork-url*="${face}"][data-card-artwork-ready="true"]`)
      ).not.toHaveCount(0);
    await expect(page.getByText('5,000').first()).toBeVisible();
    // The engine's clock runs while the old felt is held: the hold ends with it.
    expect(ready).toBeLessThan(timing.engine + 2_000);
  });
