import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  NIGHTLY_20K_SCHEDULE_ID,
  SUNDAY_200_DEEP_STACK_SCHEDULE_ID,
  tableBreakPolicyFor,
} from './tableBreakPolicy.js';

/**
 * LAW (2026-12-10): every multi-table tournament fills its tables ('fill'),
 * whoever is seated, except the events the owner has ruled are not to change,
 * which keep the spare-seat reserve. Unknown is never 'fill'.
 */
describe('tableBreakPolicyFor', () => {
  it('fills paid MTTs, satellites and horse-only events alike', () => {
    expect(tableBreakPolicyFor({ free_buy: false, schedule_id: 'some-paid-schedule' })).toBe(
      'fill'
    );
    expect(tableBreakPolicyFor({ free_buy: null, schedule_id: null })).toBe('fill');
    expect(
      tableBreakPolicyFor(
        { satellite_target_id: 'target-1' },
        'a70c1028-1600-4000-9000-000000000001'
      )
    ).toBe('fill');
    expect(tableBreakPolicyFor({ satellite_target: 'target-1' }, null)).toBe('fill');
    // A satellite into the Nightly 20K is not one of the protected events.
    expect(tableBreakPolicyFor({ satellite_target_id: 't' }, NIGHTLY_20K_SCHEDULE_ID)).toBe('fill');
  });

  it('keeps the protected events on the reserve rule', () => {
    expect(tableBreakPolicyFor({ free_buy: true })).toBe('reserve_spare_seat');
    expect(tableBreakPolicyFor({ schedule_id: NIGHTLY_20K_SCHEDULE_ID })).toBe(
      'reserve_spare_seat'
    );
    expect(tableBreakPolicyFor({ schedule_id: SUNDAY_200_DEEP_STACK_SCHEDULE_ID })).toBe(
      'reserve_spare_seat'
    );
    expect(
      tableBreakPolicyFor({ satellite_target_id: 't' }, SUNDAY_200_DEEP_STACK_SCHEDULE_ID)
    ).toBe('reserve_spare_seat');
    expect(tableBreakPolicyFor({ free_buy: true, satellite_target_id: 't' }, 'anything')).toBe(
      'reserve_spare_seat'
    );
  });

  it('answers unknown, never fill, before the event or its satellite target is read', () => {
    expect(tableBreakPolicyFor(null)).toBeNull();
    expect(tableBreakPolicyFor(undefined)).toBeNull();
    expect(tableBreakPolicyFor({ satellite_target_id: 't' })).toBeNull();
  });

  it('has no input that names horses or humans', () => {
    const src = readFileSync(new URL('./tableBreakPolicy.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/is_bot|is_horse|has_human|horseOnly|humans?Seated/i);
  });
});

describe('TournamentManager wiring', () => {
  const src = readFileSync(new URL('./TournamentManager.ts', import.meta.url), 'utf8');

  it('passes the resolved policy to every table break decision', () => {
    const calls = src.match(/shouldBreakTable\([^)]*\)/g) ?? [];
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call).toMatch(/,\s*breakPolicy\)$/);
    expect(src).toMatch(/const breakPolicy = await this\.tableBreakPolicyForThisPass\(\);/);
  });

  it('falls back to the protected rule while the policy is unknown', () => {
    expect(src).toMatch(/if \(policy === null\) return 'reserve_spare_seat';/);
  });

  it('never moves a gap-balance player off a table that is still in a hand', () => {
    // Break sources are parked durably and fenced; gap moves wait for the hand.
    expect(src).toMatch(/await this\.requestTournamentBreakPark\(tableId\)/);
    expect(src).toMatch(/await this\.requestTournamentBreakPark\(tableId, initialBoardEpoch\)/);
    expect(src).toMatch(/const safe = await this\.waitForHandComplete\(t\);/);
    expect(src).toMatch(
      /const safeMoves = moves\.filter\(\(m\) => !unsafeTables\.has\(m\.fromTableId\)\);/
    );
  });
});
