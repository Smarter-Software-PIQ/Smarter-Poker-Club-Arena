/** A tournament move never flashes: the old felt gives way to the complete new one, once.
 *
 * TheRake, 2026-12-22: "When it moves me to a new table the table flashes four
 * or five times before it shows up on my screen and there is a delay." Every
 * move that player had was a tournament balance or break, 9-max, on desktop.
 *
 * This is the built app, signed in as the fixture player at one table of a
 * tournament, with an engine socket that speaks the production protocol and a
 * Supabase that answers in the browser at production-like latency. The engine
 * moves the seat; every animation frame of the move is read off the page.
 * Nothing leaves this machine. FIXTURE EVIDENCE ONLY.
 *
 * LIVE_TURN_EXPECT_DEFECT=1 asserts the defect instead, for a build that
 * predates the fix: the witness that the suite can fail.
 */
import { expect, test, type Page } from '@playwright/test';
import {
  NEXT,
  TO,
  flashesIn,
  open,
  record,
  recorded,
  type Frame,
  type Game,
  type Timing,
} from './moving-seat-fixture';

const EXPECT_DEFECT = process.env.LIVE_TURN_EXPECT_DEFECT === '1';

test.skip(!process.env.LIVE_TURN_DIST, 'requires the isolated build under test');

const CASES: { title: string; timing: Timing }[] = [
  {
    title: 'the table row lands after the roster and before the engine',
    timing: { roster: 120, table: 300, engine: 600, rest: 250 },
  },
  {
    title: 'the engine answers first',
    timing: { roster: 350, table: 450, engine: 60, rest: 250 },
  },
  {
    title: 'the table row lands first',
    timing: { roster: 400, table: 60, engine: 700, rest: 150 },
  },
];

async function watchMove(
  page: Page,
  timing: Timing,
  game: Game,
  act: (table: Awaited<ReturnType<typeof open>>) => Promise<void> | void,
  arrives: string
): Promise<Frame[]> {
  const table = await open(page, timing, game);
  const stop = await record(page);
  await act(table);
  await expect(page.locator('.seat__name', { hasText: arrives }).first()).toBeVisible({
    timeout: 20_000,
  });
  await page.waitForTimeout(2_500);
  const frames = await stop();
  await test.info().attach('frames.json', {
    body: JSON.stringify(frames, null, 1),
    contentType: 'application/json',
  });
  if (process.env.LIVE_TURN_PRINT) for (const f of frames) console.log(JSON.stringify(f));
  return frames;
}

/** The old felt, then the whole new one, and nothing between or after. */
function expectOneExchange(frames: Frame[]): void {
  expect(frames[0].felt).toBe('old');
  expect(flashesIn(frames), 'every frame is the old table or the whole new one').toEqual([]);
  const fresh = frames.filter((f) => f.felt === 'new');
  expect(new Set(fresh.map((f) => f.chairs)).size, 'the ring never changes size').toBe(1);
  expect(new Set(fresh.map((f) => f.box)).size, 'the felt never changes size').toBe(1);
  expect(new Set(fresh.map((f) => f.brand)).size, 'the masthead is whole at once').toBe(1);
  expect(
    fresh.filter((f) => /Loading|Connecting|Reconnecting/i.test(f.words)),
    'no loading words over the new table'
  ).toEqual([]);
  expect(frames.slice(frames.indexOf(fresh[0])).every((f) => f.felt === 'new')).toBe(true);
}

for (const game of ['tournament', 'cash'] as const)
  for (const { title, timing } of CASES)
    test(`a ${game} seat moves from the old felt to the whole new one, once: ${title}`, async ({
      page,
    }) => {
      const frames = await watchMove(page, timing, game, (t) => t.move(), 'New1');
      if (EXPECT_DEFECT) {
        expect(flashesIn(frames).length).toBeGreaterThan(0);
        return;
      }
      expectOneExchange(frames);
      expect(page.url()).toContain(TO);
    });

test('a second move before the first was drawn never shows a half-drawn table', async ({
  page,
}) => {
  test.skip(EXPECT_DEFECT, 'the defect is witnessed by the single moves');
  const timing = { roster: 300, table: 300, engine: 700, rest: 200 };
  const frames = await watchMove(
    page,
    timing,
    'tournament',
    async (t) => {
      t.move(TO);
      await page.waitForTimeout(250);
      t.move(NEXT);
    },
    'Next1'
  );
  /* The middle table may be shown on the way (the player did sit there), and
     then without them in it; what may never show is a table half drawn. */
  expect(frames.filter((f) => ['covered', 'none', 'mixed'].includes(f.felt))).toEqual([]);
  expect(page.url()).toContain(NEXT);
});

test('an engine that never answers cannot keep a moved player on the old table', async ({
  page,
}) => {
  test.skip(EXPECT_DEFECT, 'the defect is witnessed by the single moves');
  const timing = { roster: 250, table: 250, engine: 60, rest: 200 };
  const frames = await watchMove(
    page,
    timing,
    'tournament',
    (t) => {
      t.engine.silent.add(TO);
      t.move();
    },
    'New1'
  );
  expect(flashesIn(frames)).toEqual([]);
  const arrived = frames.find((f) => f.felt === 'new')!;
  // The two-second hold, plus the mount of the new page on a slow machine.
  expect(arrived.t).toBeLessThan(4_500);
});

test('a table opened from a link is uncovered with its players on it', async ({ page }) => {
  test.skip(EXPECT_DEFECT, 'a cold open is a different defect from a move');
  await open(page, { roster: 700, table: 60, engine: 1_100, rest: 60 }, 'cash', {
    settle: false,
  });
  await expect(page.locator('.seat__name', { hasText: 'Old1' }).first()).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.locator('.table-art-cover')).toHaveCount(0, { timeout: 20_000 });
  await page.waitForTimeout(2_000);
  const frames = await recorded(page);
  if (process.env.LIVE_TURN_PRINT) for (const f of frames) console.log(JSON.stringify(f));
  const uncovered = frames.filter((f) => f.box !== '-' && f.felt !== 'covered');
  expect(uncovered.length).toBeGreaterThan(0);
  expect(uncovered.filter((f) => f.players < 9)).toEqual([]);
});
