/**
 * Dan, 2026-12-22: of three Promotions page mockups he chose the Hybrid. The
 * first deposit bonus is one full-width lead card, the pill menu sits under
 * it, and every other offer is a two-up card. This replaces "one card to a
 * row" from earlier the same day.
 */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (path: string) => readFileSync(path, 'utf8');

it('shows the offers two to a row under one full-width lead card', () => {
  const css = read('src/components/lobby/ClubPromotions.css');
  const grid = css.match(/\.club-offers-list > \.promo-grid \{[^}]*\}/)?.[0] ?? '';
  expect(grid).toContain('grid-template-columns: repeat(2, minmax(0, 1fr));');
  // The lead card keeps the painting, the title bar, then the panel.
  expect(css).toMatch(/'art art art'\s+'name name name'\s+'icon text go'/);
  // A two-up card stacks the same parts, and an odd card out takes the row.
  expect(css).toMatch(/'art'\s+'name'\s+'text'\s+'go'/);
  expect(css).toMatch(/\.promo-grid > :last-child:nth-child\(odd\) \{\s+grid-column: 1 \/ -1;/);
});

it('leads every view with the first deposit card and puts the pill menu under it', () => {
  const offers = read('src/components/lobby/ClubPromotions.tsx');
  const lead = offers.indexOf('{lead.map(card)}');
  const menu = offers.indexOf('{menu}');
  expect(offers).toContain('{lead.length > 0 && (');
  expect(lead).toBeGreaterThan(-1);
  expect(menu).toBeGreaterThan(lead);
  expect(menu).toBeLessThan(offers.indexOf('aria-label="Ready For You"'));
  expect(read('src/pages/PromotionsPage.tsx')).toContain('menu={pills}');
});
