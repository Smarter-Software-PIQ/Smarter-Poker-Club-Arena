/**
 * LAW: the dealer button never hides a bet, and every piece of a bet reads as
 * the player who made it.
 *
 * 2026-12-26, found while finishing ChrisMorgan21's report. The button is drawn
 * over the chips. Its rest point knew nothing of where its own player's bet
 * lands, and the desktop pass listed the button among the things a bet was
 * allowed to stand under. So a dealer's 1,000 was read through a D. And a wide
 * ALL IN row was judged by its middle, so its amount could end beside the
 * player opposite while the row "was his". The painted result is checked in
 * the real app, every seat on the button: tests/live-turn/phone-table-layout.pw.ts.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { clearSpot } from '../src/components/table/dealerButtonClearance';
import { clearWagerPosition, insideWagerRail } from '../src/lib/protectedWagerPlacement';

const read = (file: string) => readFileSync(join(__dirname, '..', file), 'utf8');
const at = (left: number, top: number, width: number, height: number) => ({
  left,
  top,
  width,
  height,
});
const overlap = (a: ReturnType<typeof at>, b: ReturnType<typeof at>) =>
  a.left < b.left + b.width &&
  a.left + a.width > b.left &&
  a.top < b.top + b.height &&
  a.top + a.height > b.top;
const canvas = at(0, 0, 400, 600);
const middle = (box: { left: number; top: number; width: number; height: number }) => ({
  x: box.left + box.width / 2,
  y: box.top + box.height / 2,
});
const away = (a: ReturnType<typeof at>, b: ReturnType<typeof at>) =>
  Math.hypot(middle(a).x - middle(b).x, middle(a).y - middle(b).y);

describe('the dealer button never hides a bet', () => {
  const owner = at(100, 20, 80, 90);
  const rival = at(230, 20, 80, 90);
  const bet = at(120, 116, 70, 20);

  it('keeps the final nine-seat observer bet inside the curved rail at 600 x 1277', () => {
    const canvas = at(36, 174, 528, 950.421875);
    const felt = at(106.21875, 258.578125, 386.484375, 763.1875);
    const old = at(196.89772, 293.56512, 44.671875, 38);
    const allowed = (box: ReturnType<typeof at>) => insideWagerRail(box, canvas, felt, 8, false);
    const spot = clearSpot(old, [[]], canvas, 0.5, undefined, [], allowed);
    const radius = felt.width / 2;
    // Top-left is the outermost corner of this wager. Check the real
    // distance from the curved rail independently of the placement guard.
    const gap = (box: ReturnType<typeof at>) =>
      radius - Math.hypot(box.left - felt.left - radius, box.top - felt.top - radius);
    expect(gap(old)).toBeLessThan(7.5);
    expect(gap(spot)).toBeGreaterThanOrEqual(8);
  });

  it('steps off the figure, staying nearest its own player', () => {
    for (let left = 110; left <= 180; left += 5)
      for (let top = 100; top <= 135; top += 5) {
        const rest = at(left, top, 24, 24);
        const spot = clearSpot(rest, [[bet, owner, rival]], canvas, 1, owner, [rival]);
        expect(overlap(spot, bet), `${left},${top}`).toBe(false);
        expect(overlap(spot, owner), `${left},${top}`).toBe(false);
        expect(away(spot, owner)).toBeLessThan(away(spot, rival));
      }
  });

  it('does not move when nothing is under it', () => {
    const rest = at(60, 300, 24, 24);
    expect(clearSpot(rest, [[bet]], canvas, 1)).toBe(rest);
  });

  it('answers for a measured DOMRect, whose sides do not survive a spread', () => {
    const measured = Object.create(at(140, 114, 24, 24)) as ReturnType<typeof at>;
    const spot = clearSpot(measured, [[bet]], canvas, 1);
    expect(spot).toMatchObject({ width: 24, height: 24 });
    expect(overlap(spot, bet)).toBe(false);
  });

  it('gives up the roomy list before it covers a bet', () => {
    const rest = at(140, 114, 24, 24);
    const spot = clearSpot(rest, [[canvas], [bet]], canvas, 1);
    expect(overlap(spot, bet)).toBe(false);
  });
});

describe('every piece of a row reads as its owner', () => {
  const owner = at(0, 100, 80, 90);
  const opposite = at(300, 100, 80, 90);
  const plate = at(0, 160, 120, 30);

  it('is not his because its middle is', () => {
    // Middle at x=185, his; the figure at the far end is the opposite player's.
    const row = at(110, 165, 150, 20);
    const pieces = [at(110, 165, 24, 20), at(200, 165, 60, 20)];
    const spot = clearWagerPosition(row, [plate], [], canvas, 3, owner, [owner, opposite], pieces);
    expect(spot).not.toBe(row);
    for (const piece of pieces) {
      const moved = at(
        piece.left + spot.left - row.left,
        piece.top + spot.top - row.top,
        piece.width,
        piece.height
      );
      expect(away(moved, owner)).toBeLessThanOrEqual(away(moved, opposite));
    }
  });
});

describe('the passes that paint the table', () => {
  it('all end with one last word on every bet, and none keeps its own', () => {
    // 2026-12-26: phone and desktop each ended with their own idea of what may
    // be left on the felt, and every defect was in one and not the other.
    const last = read('src/components/table/wagerSettlement.ts');
    expect(last).toMatch(/settleBets\(scaler, phone\);\s*clearDealerButton\(scaler, phone\);/);
    for (const file of [
      'src/hooks/useProtectedCardLayout.ts',
      'src/components/replay/SharedTableStage.tsx',
    ])
      expect(read(file), file).toMatch(
        /clearSeatWagers\((scaler|scaler\.current)\);\s*settleTable\(\1\);/
      );
    expect(read('src/hooks/useProtectedCardLayout.ts')).toMatch(
      /placeCapAllIn\(\);[\s\S]{0,200}settleTable\(scaler, true\);/
    );
    // Nothing else puts the button down after a pass or steps a bet off another.
    for (const file of [
      'src/hooks/useProtectedCardLayout.ts',
      'src/components/replay/SharedTableStage.tsx',
      'src/components/table/wagerClearance.ts',
    ])
      expect(read(file), file).not.toMatch(/clearDealerButton\(|clearSpot\(/);
    expect(read('src/components/table/wagerClearance.ts')).not.toMatch(
      /boxes\([^)]*\.dealer-button/
    );
  });

  it('are checked in the real app on phone, tablet and desktop', () => {
    const app = read('tests/live-turn/phone-table-layout.pw.ts');
    // 2027-01-02: a shown hand ranks with a bet (theDealerButtonClearsAShownHand.test.ts).
    expect(app).toMatch(/the dealer button never covers a shown hand/);
    expect(app).toMatch(/the dealer button never hides a bet, and never hops/);
    for (const size of ['390, 560, 9', '1440, 900, 9', '1280, 800, 6', '820, 1180, 9'])
      expect(app).toContain(size);
  });
});
