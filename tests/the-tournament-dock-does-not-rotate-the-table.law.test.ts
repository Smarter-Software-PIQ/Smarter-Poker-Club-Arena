import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  fitSeatToViewport,
  seatPodPx,
  tournamentPortraitSideLanes,
} from '../src/components/table/tableGeometry';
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

  it('keeps the compressed six-seat tournament clear of the board without moving its cap or hero', () => {
    const canvas = { w: 528, h: 496.53125, portraitViewport: true, outboardSideLanes: true };
    for (const seat of seatLayoutFor(6)) {
      const pod = seatPodPx(600, seat.y === 100, canvas.w, { seats: 6, canvasHeightPx: canvas.h });
      const fitted = fitSeatToViewport(seat, canvas, 600, pod, 36, 6);
      expect(fitted.y).toBe(seat.y);
      if (seat.x === 50) expect(fitted).toEqual(seat);
      else {
        const centre = 36 + (fitted.x * canvas.w) / 100;
        const outerEdge = seat.x < 50 ? centre - pod.w / 2 : 600 - centre - pod.w / 2;
        expect(outerEdge).toBeCloseTo(2, 5);
        expect(Math.sign(fitted.x - 50)).toBe(Math.sign(seat.x - 50));
      }
      // A transient off-screen stage must still be refused, not clamp the
      // whole ring onto one side while a multi-table tab is sliding.
      expect(fitSeatToViewport(seat, canvas, 600, pod, -400, 6)).toBe(seat);
    }
  });

  it('only a seated six-seat phone tournament with the dock open or a short felt opts into those side lanes', () => {
    const expanded = {
      tournament: true,
      seated: true,
      expanded: true,
      seats: 6,
      viewportWidth: 600,
      portraitViewport: true,
      canvas: { w: 528, h: 832 },
    };
    expect(tournamentPortraitSideLanes(expanded)).toBe(true);
    for (const other of [
      { tournament: false },
      { seated: false },
      { expanded: false },
      { seats: 9 },
      { viewportWidth: 480 },
      { viewportWidth: 641 },
      { portraitViewport: false },
    ])
      expect(tournamentPortraitSideLanes({ ...expanded, ...other })).toBe(false);
    // 2026-12-31: a short phone page compresses the felt as an open dock does,
    // so closing the dock there keeps the chairs in the lanes they already hold.
    const short = { ...expanded, expanded: false, canvas: { w: 528, h: 605 } };
    expect(tournamentPortraitSideLanes(short)).toBe(true);
    for (const other of [
      { tournament: false },
      { seated: false },
      { seats: 9 },
      { viewportWidth: 641 },
      { canvas: { w: 528, h: 657 } },
      { canvas: { w: 0, h: 0 } },
    ])
      expect(tournamentPortraitSideLanes({ ...short, ...other })).toBe(false);
    const canvas = { w: 528, h: 496.53125, portraitViewport: true };
    for (const seat of seatLayoutFor(6)) {
      const pod = seatPodPx(600, seat.y === 100, canvas.w, { seats: 6, canvasHeightPx: canvas.h });
      expect(fitSeatToViewport(seat, canvas, 600, pod, 36, 6)).toBe(seat);
    }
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
