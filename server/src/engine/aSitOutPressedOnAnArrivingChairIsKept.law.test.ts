/**
 * LAW (2026-12-10): A SIT OUT OR I'M BACK PRESSED ON AN ARRIVING CHAIR IS KEPT.
 *
 * Production 2026-11-30 to 12-10: 211 "Original Seat Required" refusals for
 * 31 players, 112 of them in tournaments a median 15 seconds after a balance
 * move. The engine reads its roster between hands, so a chair that arrived
 * mid-hand was missing from `seatedPlayers` and every Sit Out or I'm Back on
 * it was refused. The press is now bound to the committed occupancy and
 * applied when the roster adopts that exact chair.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ArrivalSitOutIntents, unadoptedSeatAnswer } from './ArrivalSitOutIntents.js';

const read = (p: string) => readFileSync(resolve(__dirname, p), 'utf8');

describe('LAW: an arriving chair keeps its sit-out press (behaviour)', () => {
  it('answers by the committed seat, the one-hand rule and the table kind', () => {
    expect(unadoptedSeatAnswer(null, true, true)).toBe('not_seated');
    expect(unadoptedSeatAnswer(null, false, false)).toBe('not_seated');
    expect(unadoptedSeatAnswer('occ-1', true, true)).toBe('queue');
    expect(unadoptedSeatAnswer('occ-1', false, true)).toBe('queue');
    expect(unadoptedSeatAnswer('occ-1', false, false)).toBe('queue');
    expect(unadoptedSeatAnswer('occ-1', true, false)).toBe('hand_required');
  });

  it('applies a kept press once, only to the same occupancy', () => {
    const intents = new ArrivalSitOutIntents();
    intents.record('u1', 'occ-1', true, 1_000);
    expect(intents.take([], 2_000)).toEqual([]);
    expect(intents.size).toBe(1);
    expect(intents.take([{ user_id: 'u1', occupancy_id: 'occ-1' }], 3_000)).toEqual([
      { userId: 'u1', sittingOut: true },
    ]);
    expect(intents.take([{ user_id: 'u1', occupancy_id: 'occ-1' }], 4_000)).toEqual([]);
  });

  it('never applies a press to another stay of the same player', () => {
    const intents = new ArrivalSitOutIntents();
    intents.record('u1', 'occ-1', false, 1_000);
    expect(intents.take([{ user_id: 'u1', occupancy_id: 'occ-2' }], 2_000)).toEqual([]);
    expect(intents.size).toBe(0);
  });

  it('the newest press wins and an old press expires', () => {
    const intents = new ArrivalSitOutIntents();
    intents.record('u1', 'occ-1', true, 1_000);
    intents.record('u1', 'occ-1', false, 1_500);
    expect(intents.take([{ user_id: 'u1', occupancy_id: 'occ-1' }], 2_000)).toEqual([
      { userId: 'u1', sittingOut: false },
    ]);
    intents.record('u2', 'occ-9', true, 0);
    expect(
      intents.take([{ user_id: 'u2', occupancy_id: 'occ-9' }], ArrivalSitOutIntents.TTL_MS + 1)
    ).toEqual([]);
    expect(intents.size).toBe(0);
  });
});

describe('LAW: an arriving chair keeps its sit-out press (wiring)', () => {
  const seating = read('ServerTableEngineSeating.ts');
  const base = read('ServerTableEngineBase.ts');

  it('the sit-out door never answers "Original Seat Required"', () => {
    expect(seating).not.toMatch(/error:\s*'Original Seat Required'/);
    expect(seating).toMatch(
      /if \(!occupancy\) return this\.answerUnadoptedSeatSitOut\(userId, sittingOut, proof\)/
    );
  });

  it('the unadopted answer reads the committed seat and records the occupancy', () => {
    expect(seating).toMatch(/readCommittedSeatOccupancy\(this\.tableId, userId\)/);
    expect(seating).toMatch(/this\.arrivalSitOutIntents\.record\(userId, committed!, sittingOut\)/);
    expect(seating).toMatch(/code: 'NOT_SEATED'/);
  });

  it('kept presses are applied through the one sit-out door after every roster restore', () => {
    const at = base.indexOf('protected restoreSitOutsFromSeats(): void {');
    expect(at).toBeGreaterThan(0);
    const body = base.slice(at, base.indexOf('\n  }\n', at));
    expect(body).toMatch(/this\.applyArrivalSitOutIntents\(\)/);
    expect(seating).toMatch(
      /arrivalSitOutIntents\.take\(this\.seatedPlayers\)[\s\S]{0,200}this\.sitOutAndWait\(userId, sittingOut, \{ requestedByClient: true \}\)/
    );
  });
});
