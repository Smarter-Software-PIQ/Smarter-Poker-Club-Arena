/**
 * The client hides the hero's cards and controls until the deal completes, and
 * the first turn opens while the cards are still flying. That turn carries the
 * rest of the deal on top of its clock; no later turn does.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ServerTableEngineBase } from './ServerTableEngineBase.js';

const unshown = (dealShownAtMs?: number) =>
  (
    ServerTableEngineBase.prototype as unknown as {
      unshownDealMs(this: { dealShownAtMs?: number }): number;
    }
  ).unshownDealMs.call({ dealShownAtMs });

afterEach(() => vi.useRealTimers());

describe('the deal never eats the first clock', () => {
  it('is what is left of the deal, and nothing once it has been shown', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    expect(unshown(1_000_900)).toBe(900);
    expect(unshown(1_000_000)).toBe(0);
    expect(unshown(990_000)).toBe(0);
    expect(unshown(undefined)).toBe(0);
  });

  it('reaches the clock and the missing-player floor, for every seat alike', () => {
    const turns = readFileSync(join(__dirname, 'ServerTableEngineTurns.ts'), 'utf8');
    expect(turns).toContain('effectiveActionTime + (this.turnLagMs + this.unshownDealMs()) / 1000');
    expect(turns).toContain('Date.now() + actionTime * 1000 + this.unshownDealMs() + 2000');
    const events = readFileSync(join(__dirname, 'ServerTableEngineHandEvents.ts'), 'utf8');
    expect(events).toMatch(
      /this\.dealShownAtMs = Date\.now\(\) \+ dealPresentationMs\(players\.length\);\s*this\.hub\?\.emitEvent\(/
    );
  });
});
