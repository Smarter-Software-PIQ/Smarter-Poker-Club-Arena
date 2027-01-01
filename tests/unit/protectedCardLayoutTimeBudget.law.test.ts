import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WAGER_SHIFT_SEARCH_BUDGET_MS } from '../../src/hooks/useProtectedCardLayout';

describe('useProtectedCardLayout wager-shift search is bounded by a wall-clock budget', () => {
  const source = readFileSync(
    resolve(process.cwd(), 'src/hooks/useProtectedCardLayout.ts'),
    'utf8'
  );

  it('exports a finite wall-clock budget <= 50ms', () => {
    expect(Number.isFinite(WAGER_SHIFT_SEARCH_BUDGET_MS)).toBe(true);
    expect(WAGER_SHIFT_SEARCH_BUDGET_MS).toBeGreaterThan(0);
    expect(WAGER_SHIFT_SEARCH_BUDGET_MS).toBeLessThanOrEqual(50);
  });

  it('guards every nested wager-shift DOM trial loop with searchTimedOut()', () => {
    expect(source).toContain(
      'const searchDeadline = performance.now() + WAGER_SHIFT_SEARCH_BUDGET_MS;'
    );
    expect(source).toContain('const searchTimedOut = () => performance.now() >= searchDeadline;');
    const guards = source.match(/searchTimedOut\(\)/g) ?? [];
    // Must guard affected loop, evaluate(), rival proposal loop, shift loop, and plan loop.
    expect(guards.length).toBeGreaterThanOrEqual(6);
  });
});
