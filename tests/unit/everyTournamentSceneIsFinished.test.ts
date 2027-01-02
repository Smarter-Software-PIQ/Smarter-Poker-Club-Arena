/**
 * EVERY TOURNAMENT SCENE IS PAINTED EDGE TO EDGE (owner, 2027-01-02).
 *
 * "the 5 chip bounty, needs the rest of its background image finished ... it should look
 * like the rest of the images ... fix any and all other images that have this same issue."
 * Forty-two scenes held an object on the left and a dark blank on the right, and three
 * had been cut out of their sheet across a neighbour. A lobby card shows the whole width,
 * so a blank half reads as an unfinished picture. This measures the right of each one.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import sharp from 'sharp';

const ART = resolve(__dirname, '../../src/components/tournament/mtt-art');
const scenes = readdirSync(ART).filter((f) => /^(?:\d{2}|library-\d{3})\.webp$/.test(f));

/** Mean step between neighbouring pixels, and spread, right of 55% and above the title. */
async function rightSide(file: string) {
  const { width = 0, height = 0 } = await sharp(join(ART, file)).metadata();
  const left = Math.floor(width * 0.55);
  const w = width - left;
  const h = Math.floor(height * 0.75);
  const px = await sharp(join(ART, file))
    .extract({ left, top: 0, width: w, height: h })
    .greyscale()
    .raw()
    .toBuffer();
  let step = 0;
  let sum = 0;
  let squares = 0;
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x < w; x += 1) {
      const v = px[y * w + x];
      sum += v;
      squares += v * v;
      if (x > 0) step += Math.abs(v - px[y * w + x - 1]);
    }
  const n = w * h;
  return { step: step / (h * (w - 1)), spread: Math.sqrt(squares / n - (sum / n) ** 2) };
}

describe('every tournament scene is finished', () => {
  it('reads the whole library', () => expect(scenes.length).toBeGreaterThanOrEqual(174));

  it('has no scene whose right side is a dark blank', async () => {
    const blank: string[] = [];
    for (const file of scenes) {
      const { step, spread } = await rightSide(file);
      // The blank scenes measured a step of 0.09 to 0.6 with a spread of 3 to 16.
      if (step < 0.75 && spread < 17) blank.push(`${file} ${step.toFixed(2)} ${spread.toFixed(1)}`);
    }
    expect(blank).toEqual([]);
  });
});
