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
import { describe, expect, it, vi } from 'vitest';
import { ArrivalSitOutIntents, unadoptedSeatAnswer } from './ArrivalSitOutIntents.js';
import { ServerTableEngineSeating } from './ServerTableEngineSeating.js';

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

  it('applies a kept press once, only to the same occupancy, preserving requestedByClient', () => {
    const intents = new ArrivalSitOutIntents();
    intents.record('u1', 'occ-1', true, 1_000, true);
    intents.record('u2', 'occ-2', false, 1_100, false);
    expect(intents.take([], 2_000)).toEqual([]);
    expect(intents.size).toBe(2);
    expect(
      intents.take(
        [
          { user_id: 'u1', occupancy_id: 'occ-1' },
          { user_id: 'u2', occupancy_id: 'occ-2' },
        ],
        3_000
      )
    ).toEqual([
      { userId: 'u1', occupancyId: 'occ-1', sittingOut: true, requestedByClient: true, at: 1_000 },
      {
        userId: 'u2',
        occupancyId: 'occ-2',
        sittingOut: false,
        requestedByClient: false,
        at: 1_100,
      },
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
    intents.record('u1', 'occ-1', true, 1_000, true);
    intents.record('u1', 'occ-1', false, 1_500, false);
    expect(intents.take([{ user_id: 'u1', occupancy_id: 'occ-1' }], 2_000)).toEqual([
      {
        userId: 'u1',
        occupancyId: 'occ-1',
        sittingOut: false,
        requestedByClient: false,
        at: 1_500,
      },
    ]);
    intents.record('u2', 'occ-9', true, 0);
    expect(
      intents.take([{ user_id: 'u2', occupancy_id: 'occ-9' }], ArrivalSitOutIntents.TTL_MS + 1)
    ).toEqual([]);
    expect(intents.size).toBe(0);
  });

  it('re-queues an unexpired intent unless superseded or expired', () => {
    const intents = new ArrivalSitOutIntents();
    const due = {
      userId: 'u1',
      occupancyId: 'occ-1',
      sittingOut: true,
      requestedByClient: true,
      at: 1_000,
    };
    expect(intents.requeue(due, 2_000)).toBe(true);
    expect(intents.size).toBe(1);
    // Does not overwrite a newer press for the same user.
    intents.record('u1', 'occ-1', false, 2_500, true);
    expect(intents.requeue(due, 3_000)).toBe(false);
    expect(intents.take([{ user_id: 'u1', occupancy_id: 'occ-1' }], 3_500)[0]?.sittingOut).toBe(
      false
    );
    // Expired intents are never re-queued.
    expect(intents.requeue(due, 1_000 + ArrivalSitOutIntents.TTL_MS + 1)).toBe(false);
    expect(intents.size).toBe(0);
  });

  it('awaits all due sitOutAndWait calls, preserves requestedByClient, and re-queues only transient persist failures', async () => {
    const fixedNow = Date.UTC(2026, 11, 11, 18, 0, 0);
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(fixedNow);
    try {
      const engine = Object.create(ServerTableEngineSeating.prototype) as any;
      engine.tableId = 't-arrival';
      engine.arrivalSitOutIntents = new ArrivalSitOutIntents();
      engine.seatedPlayers = [
        { user_id: 'u-client', occupancy_id: 'occ-c' },
        { user_id: 'u-internal', occupancy_id: 'occ-i' },
        { user_id: 'u-transient', occupancy_id: 'occ-t' },
        { user_id: 'u-refused', occupancy_id: 'occ-r' },
      ];
      engine.arrivalSitOutIntents.record('u-client', 'occ-c', true, fixedNow, true);
      engine.arrivalSitOutIntents.record('u-internal', 'occ-i', false, fixedNow, false);
      engine.arrivalSitOutIntents.record('u-transient', 'occ-t', true, fixedNow, true);
      engine.arrivalSitOutIntents.record('u-refused', 'occ-r', true, fixedNow, true);

      let resolveClient!: (v: { success: boolean }) => void;
      const calls: Array<{ userId: string; sittingOut: boolean; proof: unknown }> = [];
      engine.sitOutAndWait = vi.fn((userId: string, sittingOut: boolean, proof: unknown) => {
        calls.push({ userId, sittingOut, proof });
        if (userId === 'u-client') {
          return new Promise((resolve) => {
            resolveClient = resolve;
          });
        }
        if (userId === 'u-transient') {
          return Promise.reject(new Error('Persist sit-out failed: connection reset'));
        }
        if (userId === 'u-refused') {
          return Promise.reject(Object.assign(new Error('refused'), { code: 'P2S01' }));
        }
        return Promise.resolve({ success: true });
      });

      let settled = false;
      const pending = engine.applyArrivalSitOutIntents().then(() => {
        settled = true;
      });
      await Promise.resolve();
      expect(settled).toBe(false);

      resolveClient({ success: true });
      await pending;
      expect(settled).toBe(true);

      expect(calls).toEqual([
        { userId: 'u-client', sittingOut: true, proof: { requestedByClient: true } },
        { userId: 'u-internal', sittingOut: false, proof: undefined },
        { userId: 'u-transient', sittingOut: true, proof: { requestedByClient: true } },
        { userId: 'u-refused', sittingOut: true, proof: { requestedByClient: true } },
      ]);
      // Only the transient persist failure with matching unexpired occupancy was re-queued.
      expect(engine.arrivalSitOutIntents.size).toBe(1);
      expect(engine.arrivalSitOutIntents.take(engine.seatedPlayers, fixedNow)).toEqual([
        {
          userId: 'u-transient',
          occupancyId: 'occ-t',
          sittingOut: true,
          requestedByClient: true,
          at: fixedNow,
        },
      ]);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

describe('LAW: an arriving chair keeps its sit-out press (wiring)', () => {
  const seating = read('ServerTableEngineSeating.ts');
  const base = read('ServerTableEngineBase.ts');
  const dealing = read('ServerTableEngineDealing.ts');

  it('the sit-out door never answers "Original Seat Required"', () => {
    expect(seating).not.toMatch(/error:\s*'Original Seat Required'/);
    expect(seating).toMatch(
      /if \(!occupancy\) return this\.answerUnadoptedSeatSitOut\(userId, sittingOut, proof\)/
    );
  });

  it('the unadopted answer reads the committed seat and records the occupancy and requestedByClient', () => {
    expect(seating).toMatch(/readCommittedSeatOccupancy\(this\.tableId, userId\)/);
    expect(seating).toMatch(
      /this\.arrivalSitOutIntents\.record\(\s*userId,\s*committed!,\s*sittingOut,\s*Date\.now\(\),\s*proof\?\.requestedByClient === true\s*\)/
    );
    expect(seating).toMatch(/code: 'NOT_SEATED'/);
  });

  it('kept presses are awaited after restoreSitOutsFromSeats in dealing and wait loops before dealing', () => {
    const at = base.indexOf('protected restoreSitOutsFromSeats(): void {');
    expect(at).toBeGreaterThan(0);
    const body = base.slice(at, base.indexOf('\n  }\n', at));
    // Must not fire-and-forget inside synchronous restoreSitOutsFromSeats.
    expect(body).not.toMatch(/this\.applyArrivalSitOutIntents\(\)/);

    expect(dealing).toMatch(
      /this\.restoreSitOutsFromSeats\(\);\s*if \(this\.arrivalSitOutIntents\?\.size\) \{\s*await this\.applyArrivalSitOutIntents\(\);/
    );
    expect(
      base.match(
        /this\.restoreSitOutsFromSeats\(\);\s*if \(this\.arrivalSitOutIntents\?\.size\) \{\s*await this\.applyArrivalSitOutIntents\(\);/g
      )?.length
    ).toBe(2);
    expect(seating).toMatch(
      /protected override async applyArrivalSitOutIntents\(\): Promise<void>/
    );
  });
});
