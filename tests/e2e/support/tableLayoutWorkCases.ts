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
}
