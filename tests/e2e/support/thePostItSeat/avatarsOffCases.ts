/**
 * SHOW AVATARS OFF HIDES THE PICTURE AND NOTHING ELSE, on a live table of real
 * components (2026-12-30). Registered by
 * tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts.
 *
 * On a nine-handed phone table with avatars off, a real tap on every player's
 * name, and on the empty place above it, opens that player's menu (the hero's
 * own included); the two together are at least 44px tall; the position badges
 * and a saved post-it are still painted, and no picture or circle is.
 *
 * ONE CASE IN THIS FILE, ON PURPOSE. A small change opens the first case of
 * every case file (scripts/ci/css-beat-shards.mjs `withinTime`), so a file with
 * one case always runs. tests/avatars-off-hides-only-the-picture.law.test.tsx.
 */
import { expect, test } from '@playwright/test';
import { mountLightScene } from './lightScene';

export function registerAvatarsOffCases(_test: typeof test, _expect: typeof expect) {
  test.describe('avatars off', () => {
    test.use({ hasTouch: true });
    test('every name opens that player menu and only the picture is gone', async ({ page }) => {
      const errors = await mountLightScene(
        page,
        { seats: 9, showAvatar: false, notes: { p1: { color: 'red', text: 'Folds to a 4-bet' } } },
        { width: 393, height: 852 }
      );
      const tapped = () =>
        page.evaluate(
          () => (window as unknown as { __avatarClicks?: number[] }).__avatarClicks ?? []
        );
      const order: number[] = [];

      await expect(page.locator('.seat__avatar-img')).toHaveCount(0);
      await expect(page.locator('.seat__name-menu')).toHaveCount(9);
      await expect(page.locator('[data-seat-num="2"] .seat__position-badge')).toBeVisible();
      await expect(page.locator('[data-seat-num="3"] .seat__position-badge')).toBeVisible();
      await expect(page.locator('[data-seat-num="2"] .seat__note-open')).toBeVisible();

      for (let seat = 1; seat <= 9; seat++) {
        const root = page.locator(`[data-seat-num="${seat}"]`);
        await root.locator('.seat__name-menu').tap();
        order.push(seat);
        expect(await tapped(), `seat ${seat}: its name`).toEqual(order);

        /* Up from the bottom of the name, every point that belongs to this
           seat's menu; the empty place where the picture was is part of it. */
        const target = await root.evaluate((el) => {
          const name = el.querySelector('.seat__name-menu')!.getBoundingClientRect();
          const avatar = el.querySelector('.seat__avatar')!;
          const x = name.left + name.width / 2;
          let top = name.bottom;
          const empty: number[] = [];
          for (let y = name.bottom - 1; y > name.bottom - 120; y--) {
            const hit = document.elementFromPoint(x, y);
            const mine = !!hit?.closest('.seat__name-menu') || (!!hit && avatar.contains(hit));
            if (mine && el.contains(hit)) {
              top = y;
              if (avatar.contains(hit)) empty.push(y);
            }
          }
          const css = getComputedStyle(avatar);
          return {
            height: name.bottom - top,
            tap: { x, y: empty[Math.floor(empty.length / 2)] },
            painted: [css.backgroundColor, css.boxShadow, css.borderTopColor],
          };
        });
        expect(target.height, `seat ${seat}: tap height`).toBeGreaterThanOrEqual(44);
        expect(target.painted, `seat ${seat}: the circle is unpainted`).toEqual([
          'rgba(0, 0, 0, 0)',
          'none',
          'rgba(0, 0, 0, 0)',
        ]);
        await page.touchscreen.tap(target.tap.x, target.tap.y);
        order.push(seat);
        expect(await tapped(), `seat ${seat}: the place above its name`).toEqual(order);
      }
      await page.screenshot({ path: test.info().outputPath('avatars-off.png') });
      expect(errors).toEqual([]);
    });
  });
}
