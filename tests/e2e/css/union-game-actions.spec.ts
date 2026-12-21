import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

const css = readFileSync('src/pages/UnionGamesPage.module.css', 'utf8');

test('Union tournament actions stay inside the card even while registering', async ({ page }) => {
  for (const width of [320, 375, 393]) {
    await page.setViewportSize({ width, height: 800 });
    // Reserve the shell gutters and scrollbar, as on the signed-in board.
    await page.setContent(`
      <style>* { box-sizing: border-box; } body { margin: 0 16px; } ${css}</style>
      <div class="page"><div class="tournCard"><div class="tournActions">
        <a class="btnGhost" href="#details">View Details</a>
        <button class="btnRegister">Register</button>
        <button class="btnGhost">Unregister</button>
      </div></div></div>
    `);
    for (const pending of [false, true]) {
      if (pending) {
        await page.locator('.tournActions button').evaluateAll((buttons) => {
          buttons[0].textContent = 'Registering...';
          buttons[1].textContent = 'Unregistering...';
        });
      }
      const fits = await page.locator('.tournActions').evaluate((row) => {
        const box = row.getBoundingClientRect();
        return Array.from(row.children).map((action) => {
          const rect = action.getBoundingClientRect();
          return (
            rect.left >= box.left - 1 &&
            rect.right <= box.right + 1 &&
            rect.height >= 44 &&
            action.scrollWidth <= action.clientWidth + 1
          );
        });
      });
      expect(fits, `width ${width}, pending ${pending}`).toEqual([true, true, true]);
    }
  }
});
