/**
 * Dan, 2026-12-22: "I DON'T LIKE THE 2X2, DO THEM LIKE THE TOURNAMENTS, ONE
 * ROW, LARGE IMAGE." The offers are one column of full-width cards, and no
 * narrower card layout exists for them to fall back to.
 */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('shows every promo as one full-width card', () => {
  const css = readFileSync('src/components/lobby/ClubPromotions.css', 'utf8');
  const grid = css.match(/\.promo-grid \{[^}]*\}/)?.[0] ?? '';
  expect(grid).toContain('grid-template-columns: minmax(0, 1fr);');
  expect(css).not.toMatch(/\.promo-grid[^{]*\{[^}]*repeat\(/);
  expect(css).not.toMatch(/\.promo-grid \.promo-card__(banner|icon|name)/);
  // The painting, then the title under it, then the panel: nothing on the art.
  expect(css).toMatch(/'art art art'\s+'name name name'\s+'icon text go'/);
});
