import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fitSeatToViewport, seatPodPx } from '../src/components/table/tableGeometry';
import { seatLayoutFor } from '../src/lib/tableSeatGeometry';

describe('the tournament dock does not rotate the table', () => {
  for (const [viewportWidth, canvasWidth] of [
    [375, 307.5],
    [393, 322.25],
  ]) {
    it(`keeps side chairs in their portrait lanes when the ${viewportWidth}px felt becomes wider than tall`, () => {
      const sides = seatLayoutFor(9).filter((seat) => seat.y >= 20 && seat.y < 100);
      expect(sides).toHaveLength(6);
      for (const height of [212, 336]) {
        const canvas = { w: canvasWidth, h: height, portraitViewport: true };
        const left = (viewportWidth - canvasWidth) / 2;
        for (const seat of sides) {
          const pod = seatPodPx(viewportWidth, false, canvas.w, {
            seats: 9,
            canvasHeightPx: canvas.h,
          });
          const fitted = fitSeatToViewport(seat, canvas, viewportWidth, pod, left, 9);
          const centre = left + (fitted.x * canvas.w) / 100;
          const outerEdge = seat.x < 50 ? centre - pod.w / 2 : viewportWidth - centre - pod.w / 2;
          expect(outerEdge).toBeCloseTo(2, 5);
        }
      }
    });
  }

  it('keeps the full-game phone rail when an expanded dock shortens the 600px canvas', () => {
    for (const seat of seatLayoutFor(9).filter((seat) => seat.y >= 20 && seat.y < 100)) {
      const canvas = { w: 450, h: 340, portraitViewport: true };
      const pod = seatPodPx(600, false, canvas.w, { seats: 9, canvasHeightPx: canvas.h });
      const fitted = fitSeatToViewport(seat, canvas, 600, pod, 75, 9);
      expect(Math.min(fitted.x, 100 - fitted.x)).toBe(seat.y === 82.5 ? 8 : 6);
      expect(fitted.y).toBe(seat.y === 58 ? (25 + 82.5) / 2 : seat.y);
    }
  });

  it('does not infer phone portrait from a tall canonical desktop canvas', () => {
    const canvas = { w: 307.5, h: 600, portraitViewport: false };
    const seat = { x: 18, y: 58 };
    const pod = { w: 72, h: 100 };
    expect(fitSeatToViewport(seat, canvas, 375, pod, undefined, 9)).toEqual(seat);
  });

  it('uses the viewport verdict for seat fitting, rail bets, card sizes and the art', () => {
    const page = readFileSync('src/pages/TablePage.tsx', 'utf8');
    expect(page.includes('scalerSize.h > scalerSize.w')).toBe(false);
    expect(page.includes('portraitViewport: isPortraitViewport')).toBe(true);
    expect(page).toMatch(/railBets: isPortraitPhone/);
    expect(page).toMatch(
      /boardCardWidthPx\([\s\S]*?isPortraitPhone && tablePerspectiveTaper !== 0/
    );
    expect(page).toMatch(
      /tabledCardWidthPx\([\s\S]*?isPortraitPhone && tablePerspectiveTaper !== 0/
    );
    expect(page).toMatch(/'--sp-table-taper': isPortraitPhone/);
  });
});
