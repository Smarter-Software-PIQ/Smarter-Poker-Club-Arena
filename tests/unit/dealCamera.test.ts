/**
 * The 3D deal's lens, checked by its geometry and not by how it is written.
 * Its distance once divided by the flight's duration, which threw cards 13% to
 * 49% past the seats, and its near plane was too close to separate a card's
 * back from its body, which drew every landed card as a blank rectangle.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { DEAL_CARD, dealCamera } from '../../src/components/motion/table.js';

const FELTS = [
  [390, 780],
  [600, 1070],
  [1100, 760],
  [2560, 1300],
];

describe.each(FELTS)('a %i x %i felt', (w, h) => {
  const cam = dealCamera(w, h);

  it('draws a card aimed at a seat on that seat', () => {
    for (const [x, y] of [
      [0, 0],
      [-0.38, 0.4],
      [0.38, -0.42],
    ]) {
      const p = new Vector3(x * w, y * h, 0).project(cam);
      expect((p.x * w) / 2).toBeCloseTo(x * w, 3);
      expect((p.y * h) / 2).toBeCloseTo(y * h, 3);
    }
  });

  it("can tell a landed card's back from its body in a 24-bit depth buffer", () => {
    const depth = (z: number) => (new Vector3(0, 0, z).project(cam).z + 1) / 2;
    const steps = (depth(DEAL_CARD.bodyFront) - depth(DEAL_CARD.back)) * 2 ** 24;
    expect(steps).toBeGreaterThan(4);
  });
});
