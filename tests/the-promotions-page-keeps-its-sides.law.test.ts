/**
 * Dan, 2026-12-24, on the promotions plan: live numbers on the cards, owner
 * tools on their own side, Micro Tasks never burying the club's own promos, and
 * "GIVE EVERY CARD ITS OWN ART".
 */
import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const page = readFileSync('src/components/lobby/ClubPromotions.tsx', 'utf8');
const hook = readFileSync('src/hooks/useClubPromoNumbers.ts', 'utf8');

it('gives every standing card its own painting, and every painting exists', () => {
  const standing = page.slice(page.indexOf('const standing = ['), page.indexOf('EACH PILL COUNTS'));
  const used = [...standing.matchAll(/banner="([a-z-]+)"/g)].map((m) => m[1]);
  expect(used.length).toBeGreaterThan(6);
  expect(new Set(used).size).toBe(used.length);
  expect(used).not.toContain('fallback');
  for (const name of used)
    expect(existsSync(`public/assets/promotions/promo-banner-${name}-v1.webp`), name).toBe(true);
});

it('keeps every owner panel on the tools side', () => {
  const tools = page.slice(
    page.indexOf('<div hidden={!showTools}>'),
    page.indexOf('<div hidden={showTools}>')
  );
  for (const panel of [
    '<PromoDepositSetup',
    '<DepositRequestsPanel',
    '<PromoEngine',
    '<PromoResultsPanel',
    '<ReferralOwnerControls',
  ]) {
    expect(tools).toContain(panel);
    expect(page.split(panel)).toHaveLength(2);
  }
});

it('lists the tasks in their own view, behind one card in All Offers', () => {
  expect(page).toContain("{view === 'micro' && (");
  // The one card is its own component, shared with a player who has no club (2026-12-25).
  expect(page.split('<MicroTasksDoor')).toHaveLength(2);
  expect(page).toContain("onOpen={() => onView?.('micro')}");
});

it('shows a figure only when it was read', () => {
  expect(hook).toContain('Promise.allSettled');
  expect(hook).not.toMatch(/\?\? 0\)?\s*Chips/);
});
