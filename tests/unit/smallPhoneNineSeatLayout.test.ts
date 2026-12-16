import { describe, expect, it } from 'vitest';
import { fitSeatToViewport, seatPodPx } from '../../src/components/table/tableGeometry';
import { seatLayoutFor } from '../../src/lib/tableSeatGeometry';

describe('nine-seat lanes on a 320px phone', () => {
  const canvas = { w: 262.4, h: 324 };
  const fitted = (width: number, count: number) =>
    seatLayoutFor(count).map((seat) =>
      fitSeatToViewport(
        seat,
        canvas,
        width,
        seatPodPx(width, seat.y === 100, canvas.w, { seats: count, canvasHeightPx: canvas.h }),
        (width - canvas.w) / 2,
        count
      )
    );
  it('leaves room for the whole avatar, plate and action above each side chair', () => {
    const seats = fitted(320, 9);
    for (const side of [seats.filter((p) => p.x < 20), seats.filter((p) => p.x > 80)]) {
      const ys = side.map((p) => (p.y * canvas.h) / 100).sort((a, b) => a - b);
      expect(ys).toHaveLength(3);
      for (let i = 1; i < ys.length; i++) expect(ys[i] - ys[i - 1]).toBeGreaterThan(92);
    }
  });
  it('keeps the two cap players inboard of the three-chair side columns', () => {
    const caps = fitted(320, 9).filter((p) => p.y < 20);
    expect(caps).toHaveLength(2);
    for (const cap of caps) {
      const x = (320 - canvas.w) / 2 + (cap.x * canvas.w) / 100;
      expect(x - 29).toBeGreaterThan(72);
      expect(x + 29).toBeLessThan(248);
    }
  });
  it.each([375, 393, 430])('preserves the existing wider phone ring at %spx', (width) => {
    for (const seat of seatLayoutFor(9)) {
      const pod = seatPodPx(width, seat.y === 100, canvas.w, {
        seats: 9,
        canvasHeightPx: canvas.h,
      });
      expect(fitSeatToViewport(seat, canvas, width, pod, undefined, 9)).toEqual(
        fitSeatToViewport(seat, canvas, width, pod)
      );
    }
  });
  it('preserves the six-seat ring', () => {
    for (const seat of seatLayoutFor(6)) {
      const pod = seatPodPx(320, seat.y === 100, canvas.w);
      expect(fitSeatToViewport(seat, canvas, 320, pod, undefined, 6)).toEqual(
        fitSeatToViewport(seat, canvas, 320, pod)
      );
    }
  });
});

describe('nine-seat full-game phone canvas', () => {
  it.each([0, 0.25])(
    'keeps side chairs on the table when page gutters widen (taper %s)',
    (portraitTaper) => {
      const sides = seatLayoutFor(9).filter((seat) => seat.y >= 20 && seat.y < 100);
      expect(sides).toHaveLength(6);
      for (const seat of sides) {
        const canvas = { w: 450, h: 630, portraitTaper };
        const pod = seatPodPx(600, false, canvas.w, { seats: 9, canvasHeightPx: canvas.h });
        const fitted = fitSeatToViewport(seat, canvas, 600, pod, 75, 9);
        const distanceFromSide = Math.min(fitted.x, 100 - fitted.x);
        expect(distanceFromSide).toBeGreaterThanOrEqual(seat.y === 82.5 ? 7 : 3.5);
        expect(distanceFromSide).toBeLessThan(16);
      }
    }
  );
  it('reserves the enlarged nine-seat hero diameter in marker geometry', () => {
    const hero = seatPodPx(600, true, 500, { seats: 9, canvasHeightPx: 720 });
    expect(hero.w).toBeGreaterThanOrEqual((((500 * 0.158 * 4) / 3) * 8) / 7 - 0.01);
  });
});

describe('tournament plates have the hero footprint without changing avatar sizes', () => {
  it.each([
    [393, 320, 500, 77.0438095238, 83.9455, 77.6655],
    [600, 500, 720, 120.380952381, 102.2872, 86.4872],
  ])(
    '%spx tournament geometry reserves the complete readable opponent plate',
    (viewport, width, height, expectedWidth, expectedHeight, cashHeight) => {
      const ring = { seats: 9, canvasHeightPx: height, portraitViewport: true };
      const cash = seatPodPx(viewport, false, width, ring);
      const hero = seatPodPx(viewport, true, width, ring);
      const tournamentHero = seatPodPx(viewport, true, width, { ...ring, tournament: true });
      const tournamentOpponent = seatPodPx(viewport, false, width, { ...ring, tournament: true });
      expect(tournamentHero).toEqual(hero);
      expect(tournamentOpponent.w).toBeCloseTo(expectedWidth, 6);
      expect(tournamentOpponent.w).toBe(tournamentHero.w);
      expect(tournamentOpponent.h).toBeCloseTo(expectedHeight, 6);
      expect(cash.h).toBeCloseTo(cashHeight, 6);
      // Only the shorter plate is replaced. The opponent avatar and its overlap
      // are unchanged; the new reservation adds the hero's full plate height.
      const avatar = Math.min(52, Math.max(34, Math.min(width * 0.14, height * 0.085)));
      const heroAvatar = Math.min(124, Math.max(50, width * 0.158)) * (4 / 3);
      const plateHeight = (pod: { h: number }, slot: number) =>
        pod.h - slot + Math.max(3, slot * 0.0714);
      expect(plateHeight(tournamentOpponent, avatar)).toBeCloseTo(
        plateHeight(tournamentHero, heroAvatar),
        6
      );
    }
  );

  it('uses the existing height-based hero reference on a widescreen tournament', () => {
    const ring = { seats: 9, canvasHeightPx: 650, tournament: true, landscape: true };
    const hero = seatPodPx(1440, true, 1040, ring);
    const opponent = seatPodPx(1440, false, 1040, ring);
    expect(hero.w).toBeCloseTo(130.742857142857, 6);
    expect(opponent.w).toBe(hero.w);
    // Landscape art keeps its existing 85.8px slot (114.4px for hero),
    // independent of the new shared plate dimensions.
    expect(hero.h).toBeCloseTo(164.23184, 6);
    expect(opponent.h).toBeCloseTo(137.67388, 6);
  });

  it('a shorter tournament felt does not change the six-seat portrait reference', () => {
    const ring = { seats: 6, canvasHeightPx: 300, tournament: true, portraitViewport: true };
    const hero = seatPodPx(600, true, 500, ring);
    const opponent = seatPodPx(600, false, 500, ring);
    expect(hero).toEqual(opponent);
    expect(hero.w).toBe(112);
    expect(hero.h).toBeCloseTo(127.3594, 6);
    // No tournament flag preserves the existing cash mirror.
    expect(seatPodPx(600, true, 500, { ...ring, tournament: false }).w).toBeGreaterThan(hero.w);
  });
});
