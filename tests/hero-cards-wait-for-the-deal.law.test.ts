/**
 * Dan 2026-12-21: "the hero's cards should not appear to them until after the
 * card dealing animation is completed", and the dealt cards should be "more
 * 'ghostly' or not as noticeable when dealt to the players".
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');
const PAGE = read('src/pages/TablePage.tsx');
const SEAT_CSS = read('src/components/table/SeatSlot.css');
const DEAL_CSS = read('src/components/table/DealAnimation.css');

describe("the hero's cards wait for the deal", () => {
  it('holds the hero row on every table until the deal hold ends', () => {
    expect(PAGE).toContain(
      'dealPending={lightningDealPending || (!!displayPlayer?.isHero && dealInFlight)}'
    );
    // `--dealing` outranks `--deal-pending` in SeatSlot and paints from card one.
    expect(PAGE).toContain('isDealing={isSeatDealing && !displayPlayer?.isHero}');
  });

  it('a Classic turn arriving mid-deal does not cut the hold short', () => {
    expect(PAGE).toContain('if (dealInFlight && liveLightningDecision) {');
    expect(PAGE).toMatch(/const liveLightningDecision = Boolean\(\s*lightningRoom &&/);
  });

  it('a pending card cannot flash through its own arrival animation', () => {
    expect(SEAT_CSS).toMatch(
      /\.seat__cards--deal-pending \.seat__card \{\s*opacity: 0;\s*animation: none;\s*\}/
    );
    expect(SEAT_CSS).toMatch(
      /\.seat__cards--hero\.seat__cards--deal-pending \{\s*visibility: hidden;\s*\}/
    );
  });

  it('the tab pill and the hand label do not give the hand away first', () => {
    const tab = PAGE.slice(
      PAGE.indexOf('const heroTabCards = useMemo('),
      PAGE.indexOf('const feltShowsNoHand')
    );
    expect(tab).toContain("if (dealInFlight) return '';");
    expect(tab).toMatch(/breakHidesCards,\s*dealInFlight,\s*\]\)/);
    expect(PAGE).toMatch(/!breakHidesCards && !dealInFlight\s*\? heroHandStrength/);
  });
});

describe('dealt cards are ghostly', () => {
  it('both renderers fly at one faint opacity', () => {
    const ghost = Number(DEAL_CSS.match(/--da-ghost-opacity: ([\d.]+);/)?.[1]);
    expect(ghost).toBeGreaterThan(0.1); // the deal must still be seen
    expect(ghost).toBeLessThanOrEqual(0.4);
    const frames = DEAL_CSS.slice(DEAL_CSS.indexOf('@keyframes dealFly'));
    expect(frames.slice(0, frames.indexOf('@keyframes dealTrail'))).not.toContain('opacity: 1;');
    expect(DEAL_CSS.slice(DEAL_CSS.indexOf('@keyframes dealAppear'))).not.toContain('opacity: 1;');
    expect(read('src/components/motion/table.css')).toMatch(
      /\.arena-fx-pitch canvas \{[^}]*opacity: var\(--da-ghost-opacity/
    );
  });

  it('the 3D flight lands on the seats whatever the flight duration', () => {
    expect(read('src/components/motion/table.js')).not.toMatch(/Math\.PI\) \/ flightMs/);
  });

  it('a landed card shows its back, not a bright blank body', () => {
    expect(read('src/components/motion/table.js')).toContain('ratio, 50, 4000)');
  });
});
