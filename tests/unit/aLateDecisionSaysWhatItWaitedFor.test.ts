import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { describeDecisionWait } from '../e2e/support/decisionWait';

/** Alert 466670: a late decision failed a run and left nothing to say why. */
const HAND = 'Hand #102';
const frame = (at: number, over = {}) => ({
  at,
  hand: HAND,
  faces: ['a', 'b', 'c', 'd', 'e'],
  flight: 0,
  canAct: true,
  ...over,
});

describe('a late decision says what it waited for', () => {
  it('tells a starved browser from a slow page', () => {
    const starved = [frame(990), frame(1010, { canAct: false }), frame(2194)];
    expect(describeDecisionWait(starved, 1000, 2, HAND)).toBe(
      '2 frames painted, longest gap 1184 ms; frames still waiting for: hand label 0, deal to land 0, cards 0, controls 1'
    );
    const slow = [
      frame(990),
      ...Array.from({ length: 74 }, (_, i) => frame(1010 + i * 16, { canAct: false })),
      frame(2194),
    ];
    expect(describeDecisionWait(slow, 1000, 75, HAND)).toBe(
      '75 frames painted, longest gap 16 ms; frames still waiting for: hand label 0, deal to land 0, cards 0, controls 74'
    );
  });

  it('counts each frame once, by the first thing it lacks', () => {
    const frames = [
      frame(900),
      frame(1000, { hand: 'Hand #101', faces: [], canAct: false }),
      frame(1016, { flight: 30, faces: [], canAct: false }),
      frame(1032, { faces: ['a'], canAct: false }),
      frame(1048),
    ];
    expect(describeDecisionWait(frames, 1000, 4, HAND)).toContain(
      'hand label 1, deal to land 1, cards 1, controls 0'
    );
  });

  it('never fails for want of a record', () => {
    expect(describeDecisionWait([], null, -1, HAND)).toBe('no record of the wait');
  });

  it('is in the message of the check that failed, whose limit is still one second', () => {
    const source = readFileSync('tests/e2e/support/lightningFoldFrames.ts', 'utf8');
    expect(source).toMatch(
      /after the frame arrived \(\$\{describeDecisionWait\([^)]*\)\}\)`\s*\)\.toBeGreaterThanOrEqual\(durationMs - 1000\)/
    );
  });
});
