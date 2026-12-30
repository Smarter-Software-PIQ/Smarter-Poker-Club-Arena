/**
 * NOTES WITH AVATARS OFF, ON A LIVE TABLE OF REAL COMPONENTS (2026-12-30).
 * Registered by tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts.
 *
 * With avatars off there is no avatar to tap, so the opponent's name opens the
 * note editor. A real tap on every opponent of a nine-handed phone table must
 * reach that opponent's editor, and a saved post-it must stay on the screen.
 *
 * In a file of its own: a small change opens every case of a case file it
 * edits, and sceneCases.ts holds about twenty minutes of them.
 */
import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { buildSeatScene } from './buildScene.mjs';
import type { SeatScene } from './scene';
import { settle } from './sceneCases';

const ORIGIN = 'http://avatars-off.fixture';
const PHONE = { width: 393, height: 852 };

export function registerAvatarsOffCases(_test: typeof test, _expect: typeof expect) {
  test.describe('avatars off', () => {
    test.use({ hasTouch: true });
    test('every opponent name opens the right note, including beside enlarged stacks', async ({
      page,
    }) => {
      const scene: Partial<SeatScene> = {
        seats: 9,
        showAvatar: false,
        notes: { p1: { color: 'red', text: 'Folds to a four-bet' } },
      };
      const bundle = await buildSeatScene(resolve(process.cwd()));
      await page.setViewportSize(PHONE);
      await page.route('**/*', (route) => {
        const url = route.request().url();
        if (url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
        if (url !== `${ORIGIN}/`) return route.abort();
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><style>${bundle.css}</style><div id="root"></div>`,
        });
      });
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
      await page.evaluate((s) => Object.assign(window, { __SEAT_SCENE: s }), scene);
      await page.addScriptTag({ content: bundle.js });
      await page.locator('.seat').first().waitFor();
      await settle(page, 8000, errors);

      await expect(page.locator('[data-seat-num="2"] .seat__note-open')).toBeVisible();
      await expect(page.locator('.seat__name-note')).toHaveCount(8);
      for (let i = 1; i <= 8; i++) {
        await page.locator(`[data-seat-num="${i + 1}"] .seat__name-note`).tap();
        const target = await page.evaluate(
          () =>
            (
              window as unknown as {
                __noteDialog: { getState: () => { target: { targetUserId: string } | null } };
              }
            ).__noteDialog.getState().target
        );
        expect(target?.targetUserId).toBe(`p${i}`);
      }
      const avatarClicks = await page.evaluate(
        () => (window as unknown as { __avatarClicks?: number[] }).__avatarClicks ?? []
      );
      expect(avatarClicks).toEqual([]);
      expect(errors).toEqual([]);
    });
  });
}
