import { describe, expect, it } from 'vitest';
import {
  assignProtectedWagers,
  clearWagerPosition,
  capWagerSlot,
  clearsWagerBoard,
  firstWagerOnFelt,
  insideClassicGreen,
  wagerBoxesOverlap,
} from '../../src/lib/protectedWagerPlacement';
const box = (left: number, top = 0) => ({ left, top, width: 36, height: 20 });
describe('shared measured wager rail assignment', () => {
  it('puts the new 430px big blind inside the gold on its first frame', () => {
    const canvas = { left: 36, top: 226, width: 528, height: 755.97 };
    const felt = { left: 106.22, top: 293.28, width: 386.5, height: 607.04 };
    const board = { left: 115.95, top: 500.75, width: 367.16, height: 100.94 };
    const blind = new DOMRect(106, 762.8125, 52.21875, 20);
    expect(insideClassicGreen(blind, canvas, 0)).toBe(false);
    const next = firstWagerOnFelt(blind, canvas, felt, 13.2, true, board);
    expect(insideClassicGreen(next, canvas, 13.2)).toBe(true);
    expect(next.left + next.width).toBeLessThan(300);
    expect(wagerBoxesOverlap(next, board)).toBe(false);
    expect(firstWagerOnFelt(next, canvas, felt, 13.2, true, board)).toBe(next);
  });
  it('releases a landed 430px side wager whose tower now covers the board', () => {
    // Live nine-seat hand: after the next contribution, seat three's tower
    // projects 3.16 layout pixels into the bottom of the community cards.
    const board = new DOMRect(115.953, 500.75, 367.156, 100.937);
    const original = new DOMRect(139.947, 611.529, 29.562, 20);
    const raised = new DOMRect(139.947, 598.529, 29.562, 33.25);
    expect(clearsWagerBoard(original, board)).toBe(true);
    expect(clearsWagerBoard(raised, board)).toBe(false);
    const below = new DOMRect(raised.left, board.bottom + 2, raised.width, raised.height);
    expect(clearsWagerBoard(below, board)).toBe(true);
    expect(clearsWagerBoard(raised, undefined)).toBe(true);
  });
  it('fits the 430px top contribution between an empty left cap and occupied right rail', () => {
    const canvas = new DOMRect(36, 226, 528, 755.97);
    const felt = new DOMRect(106.22, 293.27, 386.48, 607.03);
    const owner = { x: 421.44, y: 170.79 };
    const rivals = [
      { x: 178.55, y: 275.34 },
      { x: 542, y: 353.33 },
    ];
    const raw = new DOMRect(364, 305, 52.22, 20);
    const next = capWagerSlot(raw, canvas, felt, owner, rivals, [], 1, true)!;
    expect(insideClassicGreen(raw, canvas, 8)).toBe(false);
    expect(insideClassicGreen(next, canvas, 8)).toBe(true);
    const x = next.left + next.width / 2,
      y = next.top + next.height / 2;
    for (const rival of rivals)
      expect(
        Math.hypot(x - rival.x, y - rival.y) - Math.hypot(x - owner.x, y - owner.y)
      ).toBeGreaterThan(8);
  });
  it('fits the 375px top all-in marker inside gold nearest its displayed owner', () => {
    const source = new DOMRect(189.55, 301.09, 28, 28);
    const canvas = new DOMRect(36, 226, 528, 930.34);
    const felt = new DOMRect(106.22, 308.8, 386.48, 747.06);
    const owner = { x: 179, y: 135 };
    const rivals = [
      { x: 58, y: 384 },
      { x: 422, y: 147 },
    ];
    const blockers = [new DOMRect(262, 466, 76, 19)];
    const next = capWagerSlot(source, canvas, felt, owner, rivals, blockers, 1, true)!;
    const x = next.left + next.width / 2,
      y = next.top + next.height / 2;
    expect(insideClassicGreen(next, canvas, 8)).toBe(true);
    expect(Math.hypot(x - owner.x, y - owner.y) + 2).toBeLessThan(
      Math.min(...rivals.map((r) => Math.hypot(x - r.x, y - r.y)))
    );
    expect(capWagerSlot(next, canvas, felt, owner, rivals, blockers, 1, true)).toBe(next);
  });
  it('preserves the sole slot of a constrained player instead of taking it greedily', () => {
    const first = box(0),
      second = box(40);
    expect(assignProtectedWagers([[first, second], [first]])).toEqual([second, first]);
  });
  it('returns no complete assignment when the measured rail cannot fit all wagers', () => {
    expect(assignProtectedWagers([[box(0)], [box(0)]])).toBeNull();
  });
  it('retains two pixels of daylight on both axes', () => {
    expect(wagerBoxesOverlap(box(0), box(37))).toBe(true);
    expect(wagerBoxesOverlap(box(0), box(38))).toBe(false);
    expect(wagerBoxesOverlap(box(0), box(0, 22))).toBe(false);
  });
});

describe('wide table wager clearance', () => {
  it('protects both plates when a raise grows into the stack, without switching owners', () => {
    const canvas = { left: 0, top: 0, width: 400, height: 660 };
    const owner = box(0, 200),
      rival = box(0, 290);
    const plate = box(10, 220),
      neighbor = box(10, 260);
    const clear = box(50, 220);
    expect(clearWagerPosition(clear, [plate], [], canvas, 3)).toBe(clear);
    const raise = { ...clear, left: 25, width: 90 };
    const placed = clearWagerPosition(raise, [plate, neighbor], [], canvas, 3, owner, [
      owner,
      rival,
    ]);
    expect(wagerBoxesOverlap(placed, plate)).toBe(false);
    expect(wagerBoxesOverlap(placed, neighbor)).toBe(false);
    expect(placed.top).toBeLessThan(245);
    expect(clearWagerPosition(placed, [plate, neighbor], [], canvas, 3)).toBe(placed);
  });
});
