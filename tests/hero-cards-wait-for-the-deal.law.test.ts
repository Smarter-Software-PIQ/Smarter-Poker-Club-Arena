/**
 * Dan 2026-12-23: reversed the 2026-12-21 deal-hold delay — hero cards, tab
 * pill, and hand strength label show right away without waiting for the deal
 * animation to complete (Lightning keeps its own `lightningDealPending` gate),
 * while dealt cards remain ghostly in both renderers.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sliceBetween } from './helpers/sourceWindow';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');
const PAGE = read('src/pages/TablePage.tsx');
const SEAT_CSS = read('src/components/table/SeatSlot.css');
const DEAL_CSS = read('src/components/table/DealAnimation.css');

describe("the hero's cards show right away without waiting for the deal animation", () => {
  it('does not hold the hero row on Classic/MTT tables until dealInFlight finishes', () => {
    expect(PAGE).toContain('dealPending={lightningDealPending}');
    expect(PAGE).not.toContain(
      'dealPending={lightningDealPending || (!!displayPlayer?.isHero && dealInFlight)}'
    );
    expect(PAGE).toContain('isDealing={isSeatDealing}');
    expect(PAGE).not.toContain('isDealing={isSeatDealing && !displayPlayer?.isHero}');
  });

  it('yields the deal hold as soon as heroCanDecideWithCards arrives on Classic/MTT tables', () => {
    expect(PAGE).toContain(
      'if (dealInFlight && heroCanDecideWithCards && (!lightningRoom || liveLightningDecision)) {'
    );
  });

  it('Lightning pending cards still stay hidden while lightningDealPending is true', () => {
    expect(SEAT_CSS).toMatch(
      /\.seat__cards--deal-pending \.seat__card \{\s*opacity: 0;\s*animation: none;\s*\}/
    );
    expect(SEAT_CSS).toMatch(
      /\.seat__cards--hero\.seat__cards--deal-pending \{\s*visibility: hidden;\s*\}/
    );
  });

  it('the tab pill and the hand label show right away without waiting for dealInFlight', () => {
    const tab = sliceBetween(PAGE, 'const heroTabCards = useMemo(', 'const feltShowsNoHand');
    expect(tab).not.toContain("if (dealInFlight) return '';");
    expect(PAGE).toMatch(/!breakHidesCards\s*\?\s*heroHandStrength/);
    expect(PAGE).not.toMatch(/!breakHidesCards && !dealInFlight\s*\? heroHandStrength/);
  });
});

describe('dealt cards are ghostly', () => {
  it('both renderers fly at one faint opacity', () => {
    const ghost = Number(DEAL_CSS.match(/--da-ghost-opacity: ([\d.]+);/)?.[1]);
    expect(ghost).toBeGreaterThan(0.1); // the deal must still be seen
    expect(ghost).toBeLessThanOrEqual(0.4);
    const frames = sliceBetween(DEAL_CSS, '@keyframes dealFly', '@keyframes dealTrail');
    expect(frames).not.toContain('opacity: 1;');
    const appear = sliceBetween(DEAL_CSS, '@keyframes dealAppear', '}');
    expect(appear).not.toContain('opacity: 1;');
    expect(read('src/components/motion/table.css')).toMatch(
      /\.arena-fx-pitch canvas \{[^}]*opacity: var\(--da-ghost-opacity/
    );
  });
});
