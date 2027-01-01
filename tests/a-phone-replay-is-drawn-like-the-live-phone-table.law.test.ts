/**
 * LAW: a phone replay is the live phone table, scaled, recorded or not.
 *
 * 2026-12-26: without a recorded layout the felt was drawn at the phone's own
 * width while the pot, button and captions stayed at their minimum sizes. On a
 * 375px phone the pot lay on the top seats' bets and the button on a name.
 * The painted result, every step of a nine-player hand on four screens:
 * tests/e2e/css/a-click-reaches-every-chip-amount.spec.ts.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fitRecordedTableLayout, phoneReplayGeometry } from '../src/lib/sharedTableGeometry';

const read = (file: string) => readFileSync(join(__dirname, '..', file), 'utf8');

describe('a phone replay is drawn like the live phone table', () => {
  it('lays out 600px wide and scales the picture to the stage, never past it', () => {
    for (const [w, h] of [
      [318, 480],
      [373, 520],
      [388, 658],
      [428, 727],
    ])
      for (const ring of [6, 9]) {
        const geometry = phoneReplayGeometry(w, h, ring)!;
        expect(geometry.layout.viewport).toBe(600);
        expect(geometry.width).toBe(528);
        // Never shorter than the shortest live phone felt: that is where top seats run out of room.
        expect(geometry.height).toBeGreaterThanOrEqual(690);
        const fit = fitRecordedTableLayout(w, h, geometry)!;
        expect(fit.scaleX).toBeCloseTo(fit.scaleY, 3);
        expect(fit.left).toBeGreaterThanOrEqual(0);
        expect(fit.top).toBeGreaterThanOrEqual(0);
        expect(fit.left + fit.width * fit.scaleX).toBeLessThanOrEqual(w + 0.5);
        expect(fit.top + fit.height * fit.scaleY).toBeLessThanOrEqual(h + 0.5);
      }
  });

  it('leaves a desktop, a tablet and a sideways phone as they were', () => {
    expect(phoneReplayGeometry(1400, 700, 9)).toBeNull();
    expect(phoneReplayGeometry(820, 900, 9)).toBeNull();
    expect(phoneReplayGeometry(470, 380, 9)).toBeNull();
    expect(phoneReplayGeometry(0, 0, 9)).toBeNull();
  });

  it('is used whenever the recording has no seats for this ring, and checked with no exception', () => {
    expect(read('src/components/replay/SharedTableStage.tsx')).toMatch(
      /hasRecordedSeats\s*\?\s*recorded\s*:\s*\(phoneReplayGeometry\(/
    );
    const spec = read('tests/e2e/css/a-click-reaches-every-chip-amount.spec.ts');
    expect(spec).toMatch(/\['smallest phone', 320, 568\]/);
    expect(spec).toContain('(await page.evaluate(misreadWagers)).join');
  });
});
