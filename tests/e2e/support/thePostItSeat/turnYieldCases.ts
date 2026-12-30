/**
 * A NOTE NEVER COSTS A HAND, on a live phone table of real components
 * (2026-12-30). Registered by
 * tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts.
 *
 * With the note editor open and a note half typed, the viewer's turn arrives:
 * every action button takes a real tap, the editor is still open with the draft
 * in it, and when the turn is over it covers the table again. The first
 * assertion is the defect itself: before the turn the editor owns the buttons.
 *
 * One case in this file, on purpose: see avatarsOffCases.ts.
 */
import { expect, test } from '@playwright/test';
import { mountLightScene } from './lightScene';

const DRAFT = 'Raises small with strong hands, checks';

export function registerTurnYieldCases(_test: typeof test, _expect: typeof expect) {
  test.describe('your turn while writing a note', () => {
    test.use({ hasTouch: true });
    test('the action buttons are free and the half-typed note stays', async ({ page }) => {
      const errors = await mountLightScene(
        page,
        { seats: 9, action: 'facing', noteEditor: true, showAvatar: false },
        { width: 393, height: 852 }
      );
      await page.evaluate(() =>
        (
          window as unknown as {
            __noteDialog: { getState: () => { open: (t: { targetUserId: string }) => void } };
          }
        ).__noteDialog
          .getState()
          .open({ targetUserId: 'p1' })
      );
      const dialog = page.getByRole('dialog', { name: 'Player Notes' });
      const field = dialog.getByRole('textbox').first();
      await expect(field).toBeEnabled();
      await field.fill(DRAFT);

      /* Which of the bar's buttons a tap at their centre would reach. */
      const reach = () =>
        page.evaluate(() => {
          const buttons = Array.from(
            document.querySelectorAll<HTMLElement>('.action-panel-wrapper button')
          ).filter((b) => /^(fold|call|raise)/i.test(b.textContent?.trim() ?? ''));
          return buttons.map((b) => {
            const r = b.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return !!hit && b.contains(hit);
          });
        });
      const turn = (active: boolean) =>
        page.evaluate(
          (on) => (window as unknown as { __ownTurn: (a: boolean) => void }).__ownTurn(on),
          active
        );

      expect(await reach(), 'before the turn the editor covers the bar').toEqual([
        false,
        false,
        false,
      ]);
      await turn(true);
      await expect.poll(reach, { message: 'on the turn' }).toEqual([true, true, true]);
      await expect(dialog).toBeVisible();
      await expect(field).toHaveValue(DRAFT);
      await page.screenshot({ path: test.info().outputPath('your-turn.png') });
      const [note, bar] = await Promise.all([
        dialog.boundingBox(),
        page.locator('.action-panel-wrapper').boundingBox(),
      ]);
      expect(note!.y).toBeGreaterThanOrEqual(0);
      expect(note!.y + note!.height, 'the note ends above the bar').toBeLessThanOrEqual(bar!.y);
      await field.fill(`${DRAFT} strong`);
      await page.locator('.action-panel-wrapper button', { hasText: /^call/i }).first().tap();
      expect(
        await page.evaluate(() => (window as unknown as { __actions?: string[] }).__actions)
      ).toHaveLength(1);
      await turn(false);
      await expect.poll(reach, { message: 'after the turn' }).toEqual([false, false, false]);
      await expect(field).toHaveValue(`${DRAFT} strong`);
      expect(errors).toEqual([]);
    });
  });
}
