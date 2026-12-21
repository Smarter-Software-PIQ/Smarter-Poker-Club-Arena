/**
 * Wave 13 regression proof: post-rest dealHand() seat-boundary revalidation
 * excludes any occupancy whose cashout became unconfirmed during the
 * between-hand rest OR whose exact seat_id generation changed before the deal.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('Wave 13: dealHand post-rest cashout-quarantine & seat-generation fence', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 15, 20, 0, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('re-checks both exact seat_id generation and isCashoutOutcomeUnconfirmed under acquireSeatBoundary before dealing', () => {
    const dealingPath = resolve(import.meta.dirname, 'ServerTableEngineDealing.ts');
    const src = readFileSync(dealingPath, 'utf8');

    const dealStart = src.indexOf(
      'protected async dealHand(players: SeatedPlayer[]): Promise<void>'
    );
    expect(dealStart).toBeGreaterThan(-1);

    const allocateIdx = src.indexOf('allocateGlobalHandNumber', dealStart);
    expect(allocateIdx).toBeGreaterThan(dealStart);

    const preAllocateSlice = src.slice(dealStart, allocateIdx);
    const lock = preAllocateSlice.indexOf('await this.acquireSeatBoundary()');
    expect(lock).toBeGreaterThan(-1);
    expect(
      preAllocateSlice.indexOf('players = this.revalidateDealRoster(players);')
    ).toBeGreaterThan(lock);
    const selector = src.indexOf('private revalidateDealRoster(');
    expect(selector).toBeGreaterThan(-1);
    const checks = src.slice(selector, src.indexOf('\n  }', selector));
    expect(checks).toContain('return players.filter(');
    expect(checks).toContain('current.occupancy_id === p.occupancy_id');
    expect(checks).toContain('(current.seat_id ?? null) === (p.seat_id ?? null)');
    expect(checks).toContain("!(typeof current.stack === 'number' && current.stack <= 0)");
    expect(checks).toContain('current.leave_pending !== true');
    expect(checks).toContain('!this.isCashoutOutcomeUnconfirmed(p.occupancy_id)');
  });
});
