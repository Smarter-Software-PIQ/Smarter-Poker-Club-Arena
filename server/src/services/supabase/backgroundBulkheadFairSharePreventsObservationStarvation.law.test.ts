/**
 * BACKGROUND BULKHEAD FAIR-SHARE PREVENTS OBSERVATION STARVATION (2027-01-01).
 *
 * Production metrics observed `poker_background_db_bulkhead_park_timeouts_total = 851`
 * against `BACKGROUND_DB_MAX_IN_FLIGHT = 4` when `opponent_hud_store=2` and
 * `horse_own_public_history=2` held all 4/4 slots and their queued waiters
 * reclaimed every released slot, starving `horse_completed_hand_observation` and
 * `horse_saved_profile_presence` into 2.7s+ park timeouts.
 *
 * Dynamic per-tag fair-share caps (`Math.min(sourceShare, Math.max(1, Math.floor(maxInFlight / distinctSources)))`)
 * combined with starved-tag priority and round-robin tag dequeue ensure no single
 * tag or pair of read tags can monopolize all slots while other tags wait, without
 * raising `BACKGROUND_DB_MAX_IN_FLIGHT` or breaching the wire ceiling law.
 */
import { describe, expect, it } from 'vitest';

import {
  BACKGROUND_DB_MAX_IN_FLIGHT,
  BackgroundDatabaseBulkhead,
  type BackgroundDbPermit,
} from './backgroundDatabaseBulkhead.js';
import { EVENT_DB_TRANSIT_HEADROOM } from './eventDatabaseBulkhead.js';

describe('backgroundBulkheadFairSharePreventsObservationStarvation', () => {
  it('admits horse_completed_hand_observation and horse_saved_profile_presence fairly when opponent_hud_store and horse_own_public_history saturate all 4 slots', async () => {
    expect(BACKGROUND_DB_MAX_IN_FLIGHT).toBe(4);
    const bulkhead = new BackgroundDatabaseBulkhead({ now: () => 0 });
    expect(bulkhead.snapshot().maxOnTheWire).toBe(
      BACKGROUND_DB_MAX_IN_FLIGHT * EVENT_DB_TRANSIT_HEADROOM
    );

    // Exact production saturation: opponent_hud_store=2 + horse_own_public_history=2 hold 4/4 slots.
    const hud1 = bulkhead.acquire('opponent_hud_store') as BackgroundDbPermit;
    const hud2 = bulkhead.acquire('opponent_hud_store') as BackgroundDbPermit;
    const hist1 = bulkhead.acquire('horse_own_public_history') as BackgroundDbPermit;
    const hist2 = bulkhead.acquire('horse_own_public_history') as BackgroundDbPermit;
    expect(bulkhead.snapshot().inFlightBySource).toEqual({
      opponent_hud_store: 2,
      horse_own_public_history: 2,
    });

    // Heavy read backlogs (including continuations!) queue first, followed by
    // observation and presence writes.
    const admittedOrder: string[] = [];
    const hudBacklog: Array<Promise<BackgroundDbPermit>> = [];
    const histBacklog: Array<Promise<BackgroundDbPermit>> = [];
    for (let i = 0; i < 4; i++) {
      hudBacklog.push(
        (bulkhead.acquire('opponent_hud_store') as Promise<BackgroundDbPermit>).then((p) => {
          admittedOrder.push('opponent_hud_store');
          return p;
        })
      );
      histBacklog.push(
        (
          bulkhead.acquire(
            'horse_own_public_history',
            undefined,
            true
          ) as Promise<BackgroundDbPermit>
        ).then((p) => {
          admittedOrder.push('horse_own_public_history');
          return p;
        })
      );
    }

    const obsController = new AbortController();
    const presController = new AbortController();
    const obsPromise = (
      bulkhead.acquire(
        'horse_completed_hand_observation',
        obsController.signal
      ) as Promise<BackgroundDbPermit>
    ).then((p) => {
      admittedOrder.push('horse_completed_hand_observation');
      return p;
    });
    const presPromise = (
      bulkhead.acquire(
        'horse_saved_profile_presence',
        presController.signal
      ) as Promise<BackgroundDbPermit>
    ).then((p) => {
      admittedOrder.push('horse_saved_profile_presence');
      return p;
    });

    // Release one opponent_hud_store slot and one horse_own_public_history slot.
    // Neither heavy read tag may reclaim a 2nd slot while observation and presence hold 0.
    bulkhead.release(hud1);
    const obsPermit = await obsPromise;

    bulkhead.release(hist1);
    const presPermit = await presPromise;

    expect(admittedOrder.slice(0, 2)).toEqual([
      'horse_completed_hand_observation',
      'horse_saved_profile_presence',
    ]);
    expect(bulkhead.snapshot().inFlightBySource).toEqual({
      opponent_hud_store: 1,
      horse_own_public_history: 1,
      horse_completed_hand_observation: 1,
      horse_saved_profile_presence: 1,
    });
    expect(bulkhead.snapshot().parkTimeoutsTotal).toBe(0);

    // Cleanly drain all permits: release active slots and auto-release each admitted backlog permit.
    const drained = [...hudBacklog, ...histBacklog].map((p) =>
      p.then((permit) => {
        bulkhead.release(permit);
        return permit;
      })
    );
    bulkhead.release(hud2);
    bulkhead.release(hist2);
    bulkhead.release(obsPermit);
    bulkhead.release(presPermit);
    await Promise.all(drained);
    expect(bulkhead.snapshot().inFlight).toBe(0);
    expect(bulkhead.snapshot().parked).toBe(0);
  });

  it('rotates round-robin across 4 competing tags under sustained contention without starving any tag', async () => {
    const bulkhead = new BackgroundDatabaseBulkhead({ now: () => 0 });
    const tags = [
      'opponent_hud_store',
      'horse_own_public_history',
      'horse_completed_hand_observation',
      'horse_saved_profile_presence',
    ] as const;

    // Seed 4 active holders from the two heavy tags.
    const active: BackgroundDbPermit[] = [
      bulkhead.acquire('opponent_hud_store') as BackgroundDbPermit,
      bulkhead.acquire('opponent_hud_store') as BackgroundDbPermit,
      bulkhead.acquire('horse_own_public_history') as BackgroundDbPermit,
      bulkhead.acquire('horse_own_public_history') as BackgroundDbPermit,
    ];

    const completedCounts: Record<string, number> = {
      opponent_hud_store: 0,
      horse_own_public_history: 0,
      horse_completed_hand_observation: 0,
      horse_saved_profile_presence: 0,
    };

    // Enqueue 3 rounds per tag, heavily front-loaded with the two read tags.
    const waiters: Array<Promise<BackgroundDbPermit>> = [];
    for (let i = 0; i < 6; i++) {
      waiters.push(bulkhead.acquire('opponent_hud_store') as Promise<BackgroundDbPermit>);
      waiters.push(bulkhead.acquire('horse_own_public_history') as Promise<BackgroundDbPermit>);
    }
    for (let i = 0; i < 3; i++) {
      waiters.push(
        bulkhead.acquire('horse_completed_hand_observation') as Promise<BackgroundDbPermit>
      );
      waiters.push(bulkhead.acquire('horse_saved_profile_presence') as Promise<BackgroundDbPermit>);
    }

    const admitted: BackgroundDbPermit[] = [];
    const tracked = waiters.map((w) =>
      w.then((p) => {
        admitted.push(p);
        completedCounts[p.source!] = (completedCounts[p.source!] ?? 0) + 1;
        return p;
      })
    );

    // Release 8 slots sequentially (1 at a time): all 4 tags must make fair progress within the first 8 releases.
    for (let step = 0; step < 8; step++) {
      const toRelease = active.shift() ?? admitted.shift()!;
      bulkhead.release(toRelease);
      await Promise.resolve();
    }

    for (const tag of tags) {
      expect(
        completedCounts[tag],
        `tag ${tag} was starved under sustained contention`
      ).toBeGreaterThanOrEqual(2);
    }

    // Drain remaining permits cleanly.
    const drained = tracked.map((w) =>
      w.then((p) => {
        if (!p.released) bulkhead.release(p);
        return p;
      })
    );
    while (active.length > 0) bulkhead.release(active.shift()!);
    while (admitted.length > 0) {
      const p = admitted.shift()!;
      if (!p.released) bulkhead.release(p);
    }
    await Promise.all(drained);
    expect(bulkhead.snapshot().inFlight).toBe(0);
    expect(bulkhead.snapshot().parked).toBe(0);
  });

  it('still allows a single uncontended source to use all 4 slots', () => {
    const bulkhead = new BackgroundDatabaseBulkhead({ now: () => 0 });
    const permits: BackgroundDbPermit[] = [];
    for (let i = 0; i < BACKGROUND_DB_MAX_IN_FLIGHT; i++) {
      const p = bulkhead.acquire('opponent_hud_store');
      expect(p instanceof Promise).toBe(false);
      permits.push(p as BackgroundDbPermit);
    }
    expect(bulkhead.snapshot().inFlightBySource).toEqual({ opponent_hud_store: 4 });
    for (const p of permits) bulkhead.release(p);
    expect(bulkhead.snapshot().inFlight).toBe(0);
  });
});
