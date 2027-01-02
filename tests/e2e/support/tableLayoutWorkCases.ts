/**
 * THE PHONE TABLE IS LAID OUT A COUNTED NUMBER OF TIMES (2027-01-02).
 *
 * Registered by tests/e2e/css/the-chips-hold-still-on-the-felt.spec.ts, on that
 * spec's nine-seat phone table. It counts work, never time, so a slow runner
 * and a fast one read the same numbers:
 *
 *  - a PASS is a frame callback that read more than 300 boxes of the table;
 *  - a FORCED LAYOUT is a read that follows a write: the browser has to restyle
 *    and lay the table out again before it can answer.
 *
 * In the 72 hours before this, 113 players on Android phones had tables that
 * fell behind. One pass read a portrait's style once per row of its picture
 * (5,800 reads for one bet) and laid the table out again after each chair.
 * docs/changelog/2027-01-02-the-phone-table-is-measured-once.md
 */
import { expect, test, type Page } from '@playwright/test';

/** Measured on 2027-01-02 on this table: 2 passes an action, at most 12 forced
 *  layouts and 477 style reads in one. Before the fix, 16 and 3,816 for a call. */
export const MOST_PASSES_PER_ACTION = 8;
export const MOST_FORCED_LAYOUTS_PER_PASS = 14;
export const MOST_STYLE_READS_PER_PASS = 700;

interface Pass {
  boxes: number;
  styles: number;
  forced: number;
}

/** Counts from the first script on, so nothing holds an uncounted original. */
export const countTableWork = (page: Page) =>
  page.addInitScript(() => {
    const passes: Pass[] = [];
    (window as unknown as { __tablePasses: Pass[] }).__tablePasses = passes;
    let now: Pass | null = null;
    const writes = new MutationObserver(() => undefined);
    writes.observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['style', 'class'],
    });
    const read = (kind: 'boxes' | 'styles') => {
      if (!now) return;
      now[kind]++;
      if (writes.takeRecords().length) now.forced++;
    };
    const box = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function () {
      read('boxes');
      return box.call(this);
    };
    const style = window.getComputedStyle.bind(window);
    window.getComputedStyle = (...args) => {
      read('styles');
      return style(...args);
    };
    const frame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) =>
      frame((time) => {
        const outer = now;
        const mine: Pass = { boxes: 0, styles: 0, forced: 0 };
        now = mine;
        writes.takeRecords();
        try {
          callback(time);
        } finally {
          now = outer;
          if (mine.boxes > 300) passes.push(mine);
        }
      });
  });

/** Where every chair, card and bet stands. */
const standing = () =>
  Array.from(
    document.querySelectorAll(
      '.table-scaler :is(.seat,.seat__avatar-img,.seat__info,.seat__cards,.seat__card,.seat__bet-chips,.dealer-button)'
    ),
    (element) => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return `${element.className} ${[left, top, width, height].map((n) => n.toFixed(1)).join(',')}`;
    }
  );

/** Waits until nothing on the table has moved for a second. */
const atRest = async (page: Page) => {
  let last = '';
  let same = 0;
  for (let look = 0; look < 80 && same < 5; look++) {
    await page.waitForTimeout(200);
    const now = (await page.evaluate(standing)).join('|');
    same = now === last ? same + 1 : 0;
    last = now;
  }
  expect(same, 'the table comes to rest').toBeGreaterThanOrEqual(5);
  return last.split('|');
};

const change = (page: Page, next: Record<string, string>) =>
  page.evaluate((next) => {
    Object.assign(document.documentElement.dataset, next);
    document.dispatchEvent(new CustomEvent('fixture-runout'));
  }, next);

export function registerTableLayoutWorkCases(
  open: (page: Page) => Promise<void>,
  wagers: (bets: Record<number, number>, allIn?: number) => string
) {
  test('each action lays the phone table out a counted number of times', async ({ page }) => {
    test.setTimeout(150_000);
    await countTableWork(page);
    await page.setViewportSize({ width: 600, height: 1080 });
    await open(page);
    /** The passes of one change, once the table has been still for a second. */
    const passesOf = async (change: Record<string, string> | null) =>
      page.evaluate(async (change) => {
        const passes = (window as unknown as { __tablePasses: Pass[] }).__tablePasses;
        if (change) {
          passes.length = 0;
          Object.assign(document.documentElement.dataset, change);
          document.dispatchEvent(new CustomEvent('fixture-runout'));
        }
        let seen = -1;
        let quiet = 0;
        for (let look = 0; look < 100 && quiet < 5; look++) {
          await new Promise((resolve) => setTimeout(resolve, 200));
          quiet = passes.length === seen ? quiet + 1 : 0;
          seen = passes.length;
        }
        return passes.slice();
      }, change);
    // Portraits decode and the ring is placed for the first time.
    await passesOf(null);

    for (const [label, change] of [
      ['a call', { wagers: wagers({ 1: 723, 6: 723 }) }],
      ['a raise', { wagers: wagers({ 1: 1900, 6: 723 }) }],
      ['an all-in', { wagers: wagers({ 1: 1900, 6: 2127 }, 6) }],
    ] as const) {
      const passes = await passesOf(change);
      const most = (key: keyof Pass) => Math.max(...passes.map((pass) => pass[key]));
      const report = `${label}: ${JSON.stringify(passes)}`;
      if (process.env.TABLE_LAYOUT_WORK_REPORT) console.log(report);
      expect(passes.length, `${report} ran`).toBeGreaterThan(0);
      expect(passes.length, `${report} passes`).toBeLessThanOrEqual(MOST_PASSES_PER_ACTION);
      expect(most('forced'), `${report} forced layouts`).toBeLessThanOrEqual(
        MOST_FORCED_LAYOUTS_PER_PASS
      );
      expect(most('styles'), `${report} style reads`).toBeLessThanOrEqual(
        MOST_STYLE_READS_PER_PASS
      );
    }
    const rest = await page.evaluate(async () => {
      const passes = (window as unknown as { __tablePasses: Pass[] }).__tablePasses;
      passes.length = 0;
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return passes.length;
    });
    expect(rest, 'a table at rest is not laid out again').toBe(0);
  });

  /* A hidden table does no work, so it is owed all of it: a hand that moved on
     behind another tab stands finished in the first frame the player sees. */
  test('a table brought back to the front is placed in its first painted frame', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 600, height: 1080 });
    await open(page);
    // Seen once, so every chip picture is loaded before the table is hidden.
    await change(page, { wagers: wagers({ 1: 1900, 4: 1900, 6: 723 }) });
    await atRest(page);
    await change(page, { wagers: wagers({ 1: 723 }) });
    await atRest(page);
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('.multi-table-page__table-slot')!.style.display = 'none';
    });
    await change(page, { wagers: wagers({ 1: 1900, 4: 1900, 6: 723 }) });
    // The chips land on the hidden felt by their own clock.
    await page.waitForTimeout(2500);
    const first = await page.evaluate(
      (read) =>
        new Promise<string[]>((resolve) => {
          const look = new Function(`return (${read})()`) as () => string[];
          requestAnimationFrame(() => {
            document.querySelector<HTMLElement>('.multi-table-page__table-slot')!.style.display =
              '';
            // Created after the table's own, so it is called after the table's
            // own, in this same frame, before anything is painted.
            const painted = new ResizeObserver(() => {
              painted.disconnect();
              // The entrances the tab restarts are still playing: none was cut.
              const playing = document
                .querySelector('.table-scaler')!
                .getAnimations({ subtree: true })
                .filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime));
              (window as unknown as { __entrances: number }).__entrances = playing.filter(
                (a) => a.playState === 'running'
              ).length;
              resolve(look());
            });
            painted.observe(document.querySelector('.table-scaler')!);
          });
        }),
      standing.toString()
    );
    expect(
      await page.evaluate(() => (window as unknown as { __entrances: number }).__entrances),
      'the cards still play their entrance'
    ).toBeGreaterThan(0);
    const bets = (boxes: string[]) => boxes.filter((box) => box.startsWith('seat__bet-chips'));
    const chairs = (boxes: string[]) => boxes.filter((box) => /^seat(?:__info)? /.test(box));
    const settled = await atRest(page);
    expect(bets(first), 'three bets are on the felt').toHaveLength(3);
    expect(bets(first), 'every bet is in its place at once').toEqual(bets(settled));
    expect(chairs(first), 'every chair is in its place at once').toEqual(chairs(settled));
  });

  /* Whatever changes the table's shape is placed afresh: the passes saved are
     the ones that change nothing. Each shape must equal the one a table that
     was opened that way draws. */
  for (const [label, next] of [
    ['a player leaves', { occupiedSeats: '0,1,2,3,5,6,7,8' }],
    ['a player joins', { occupiedSeats: '0,1,2,3,4,5,6,7,8' }],
    ['the hands are shown', { revealed: 'true', showAll: 'true', villainCards: '4' }],
  ] as const)
    test(`${label}: the table is placed again`, async ({ page }) => {
      test.setTimeout(150_000);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await countTableWork(page);
      await page.setViewportSize({ width: 600, height: 1080 });
      await open(page);
      if (label === 'a player joins') {
        await atRest(page);
        await change(page, { occupiedSeats: '0,1,2,3,5,6,7,8' });
      }
      const before = await atRest(page);
      await page.evaluate(() => {
        (window as unknown as { __tablePasses: Pass[] }).__tablePasses.length = 0;
      });
      await change(page, next);
      const after = await atRest(page);
      expect(after, `${label}: the table changed`).not.toEqual(before);
      expect(
        await page.evaluate(
          () => (window as unknown as { __tablePasses: Pass[] }).__tablePasses.length
        ),
        `${label}: a pass ran`
      ).toBeGreaterThan(0);
      // Asking again from outside moves nothing: the last pass was the whole job.
      await page.evaluate(() => window.dispatchEvent(new Event('resize')));
      expect(await atRest(page), `${label}: nothing was left unplaced`).toEqual(after);
    });
}
