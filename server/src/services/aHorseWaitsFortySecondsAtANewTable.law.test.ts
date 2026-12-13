/**
 * LAW: When a human sits down at a new/dormant cash table (humans >= 1, horses = 0),
 * no horse may join for a MINIMUM of 40 seconds (`NEW_TABLE_HUMAN_MIN_JOIN_DELAY_MS`).
 *
 * Owner direction (Dan, 2026-12-13):
 *   "INSIDE THE POKER ARENA, WHEN YOU SIT DOWN AT A NEW TABLE, A HORSE JOINS
 *    WAY TO FAST, IT SHOULD TAKE A MINIMUM OF 40 SECONDS FOR A PLAYER TO JOIN."
 *
 * Why this broke previously:
 *   1. PR #12831 (2026-12-06) wired event-driven lone-human rescue with
 *      `HorseFleetManager.LONE_HUMAN_RESCUE_DEBOUNCE_MS = 300` (0.3s) and
 *      `performLoneHumanRescue` did not even select `joined_at` from
 *      `table_seats`, so a horse joined 300ms after a person sat down.
 *   2. Neither the periodic 30s seeding cycle (`seedTables`) nor the waitlist
 *      offer claimer (`claimOfferedSeats`) checked `table_seats.joined_at`, so
 *      a human sitting down seconds before a tick also got an instant horse.
 *
 * This law pins:
 *   1. Authoritative floor constants (`>= 40_000` ms) and natural non-robotic
 *      deterministic spread (`[40_000, 55_000)` ms).
 *   2. Every boundary of `newTableHorseJoinRemainingMs` (0..39.999s refusal,
 *      exact release at target, multi-human new table, already-horse table,
 *      empty/horse-only table, null `joined_at` fail-closed + fallback, and
 *      future-timestamp clock-skew bounding).
 *   3. Source wiring: EVERY `this.seatHorse(` call site in `HorseFleetManager.ts`
 *      (`performLoneHumanRescue`, `seedTables`, `claimOfferedSeats`) is guarded
 *      by `this.newTableJoinDelayRemaining(` before seating, and
 *      `performLoneHumanRescue` reads `joined_at` from `table_seats`.
 *   4. Runtime behavior of `HorseFleetManager.performLoneHumanRescue` and
 *      `rescueLoneHumanOnArrival` under pinned fake timers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const { mockSupabaseFrom, mockSupabaseRpc } = vi.hoisted(() => ({
  mockSupabaseFrom: vi.fn(),
  mockSupabaseRpc: vi.fn(),
}));

vi.mock('./supabase/client.js', () => {
  const client = {
    from: (...args: unknown[]) => mockSupabaseFrom(...args),
    rpc: (...args: unknown[]) => mockSupabaseRpc(...args),
  };
  return {
    supabase: client,
    seedingSupabase: client,
    maintenanceSupabase: client,
  };
});

import {
  DEALABLE_MINIMUM,
  NEW_TABLE_HUMAN_JOIN_JITTER_MS,
  NEW_TABLE_HUMAN_MIN_JOIN_DELAY_MS,
  NEW_TABLE_RAMP_WINDOW_MS,
  NEW_TABLE_SUBSEQUENT_HORSE_JITTER_MS,
  NEW_TABLE_SUBSEQUENT_HORSE_MIN_GAP_MS,
  newTableHorseJoinRemainingMs,
  newTableHorseJoinTargetDelayMs,
  newTableSubsequentHorseGapTargetMs,
  newTableSubsequentHorseRemainingMs,
} from './HorseLoneTable.js';
import {
  horseNewTableJoinEvidence,
  resetHorseNewTableJoinEvidenceForTest,
} from './HorseNewTableJoinEvidence.js';
import { HorseFleetManager } from './HorseFleetManager.js';
import { EMPTY_REJOIN_CONSTRAINTS } from './HorseRejoinConstraints.js';
import { availableNow } from './HorseRegulars.js';
import { horseSeatPicker } from './HorseSeatChoice.js';

const REPO_ROOT = resolve(__dirname, '../../..');
const FLEET_SRC = readFileSync(
  resolve(REPO_ROOT, 'server/src/services/HorseFleetManager.ts'),
  'utf8'
);

const T0 = Date.parse('2026-12-13T18:00:00.000Z');
const HORSES = new Set(['horse-1', 'horse-2']);

describe('LAW: a horse waits at least 40 seconds before joining a new human table', () => {
  it('pins the authoritative floor constant and HorseFleetManager rescue delay to >= 40,000 ms', () => {
    expect(NEW_TABLE_HUMAN_MIN_JOIN_DELAY_MS).toBeGreaterThanOrEqual(40_000);
    expect(NEW_TABLE_HUMAN_JOIN_JITTER_MS).toBeGreaterThan(0);
    expect(HorseFleetManager.LONE_HUMAN_RESCUE_DEBOUNCE_MS).toBeGreaterThanOrEqual(40_000);
  });

  it('produces deterministic per-table delays strictly in [40s, 75s) with organic right-skewed spread', () => {
    const delays = new Set<number>();
    const sample: number[] = [];
    for (let i = 0; i < 80; i++) {
      const tableId = `table-${i}`;
      const d1 = newTableHorseJoinTargetDelayMs(tableId, T0);
      const d2 = newTableHorseJoinTargetDelayMs(tableId, T0);
      expect(d1).toBe(d2);
      expect(d1).toBeGreaterThanOrEqual(NEW_TABLE_HUMAN_MIN_JOIN_DELAY_MS);
      expect(d1).toBeLessThan(NEW_TABLE_HUMAN_MIN_JOIN_DELAY_MS + NEW_TABLE_HUMAN_JOIN_JITTER_MS);
      delays.add(d1);
      sample.push(d1);
    }
    expect(delays.size).toBeGreaterThan(25);
    expect(NEW_TABLE_HUMAN_JOIN_JITTER_MS).toBeGreaterThanOrEqual(30_000);
    // Right-skewed organic spread: median stays crisp (< 60s) while tail reaches > 60s.
    sample.sort((a, b) => a - b);
    expect(sample[Math.floor(sample.length / 2)]).toBeLessThan(60_000);
    expect(sample[sample.length - 1]).toBeGreaterThan(60_000);
  });

  it('holds every new human-only table for at least 40 seconds and releases cleanly at its exact target', () => {
    const tableId = 'new-cash-table-1';
    const target = newTableHorseJoinTargetDelayMs(tableId, T0);
    const seats = [{ user_id: 'human-1', joined_at: new Date(T0).toISOString() }];

    for (const elapsed of [0, 300, 5_000, 15_000, 30_000, 39_999, target - 1]) {
      const rem = newTableHorseJoinRemainingMs({
        tableId,
        seats,
        horseIdSet: HORSES,
        nowMs: T0 + elapsed,
      });
      expect(rem, `at elapsed=${elapsed}ms must still wait`).toBe(target - elapsed);
      expect(rem).toBeGreaterThan(0);
    }

    expect(
      newTableHorseJoinRemainingMs({
        tableId,
        seats,
        horseIdSet: HORSES,
        nowMs: T0 + target,
      })
    ).toBe(0);
  });

  it('anchors on the earliest human when multiple humans sit at a new table with 0 horses', () => {
    const tableId = 'two-humans-new-table';
    const target = newTableHorseJoinTargetDelayMs(tableId, T0);
    const seats = [
      { user_id: 'human-2', joined_at: new Date(T0 + 12_000).toISOString() },
      { user_id: 'human-1', joined_at: new Date(T0).toISOString() },
    ];

    expect(
      newTableHorseJoinRemainingMs({
        tableId,
        seats,
        horseIdSet: HORSES,
        nowMs: T0 + 39_999,
      })
    ).toBeGreaterThan(0);

    expect(
      newTableHorseJoinRemainingMs({
        tableId,
        seats,
        horseIdSet: HORSES,
        nowMs: T0 + target,
      })
    ).toBe(0);
  });

  it('never delays tables that already have a horse, empty tables, or horse-only tables', () => {
    // Running table with an existing horse + newly seated human
    expect(
      newTableHorseJoinRemainingMs({
        tableId: 'running-table',
        seats: [
          { user_id: 'horse-1', joined_at: new Date(T0 - 600_000).toISOString() },
          { user_id: 'human-1', joined_at: new Date(T0).toISOString() },
        ],
        horseIdSet: HORSES,
        nowMs: T0 + 1_000,
      })
    ).toBe(0);

    // Empty table
    expect(
      newTableHorseJoinRemainingMs({
        tableId: 'empty-table',
        seats: [],
        horseIdSet: HORSES,
        nowMs: T0,
      })
    ).toBe(0);

    // Horse-only table
    expect(
      newTableHorseJoinRemainingMs({
        tableId: 'horse-only-table',
        seats: [{ user_id: 'horse-1', joined_at: new Date(T0).toISOString() }],
        horseIdSet: HORSES,
        nowMs: T0 + 500,
      })
    ).toBe(0);
  });

  it('fails closed when joined_at is missing (uses fallbackSeatedAtMs when provided) and bounds future clock skew', () => {
    const tableId = 'edge-case-table';
    const missingSeats = [{ user_id: 'human-1', joined_at: null }];

    // Unknown arrival time with no fallback -> full 40s floor, never 0
    expect(
      newTableHorseJoinRemainingMs({
        tableId,
        seats: missingSeats,
        horseIdSet: HORSES,
        nowMs: T0,
      })
    ).toBe(NEW_TABLE_HUMAN_MIN_JOIN_DELAY_MS);

    // With fallbackSeatedAtMs -> waits targetDelayMs from fallback, then releases
    const targetFromFallback = newTableHorseJoinTargetDelayMs(tableId, T0);
    expect(
      newTableHorseJoinRemainingMs({
        tableId,
        seats: missingSeats,
        horseIdSet: HORSES,
        nowMs: T0 + 20_000,
        fallbackSeatedAtMs: T0,
      })
    ).toBe(targetFromFallback - 20_000);
    expect(
      newTableHorseJoinRemainingMs({
        tableId,
        seats: missingSeats,
        horseIdSet: HORSES,
        nowMs: T0 + targetFromFallback,
        fallbackSeatedAtMs: T0,
      })
    ).toBe(0);

    // Future joined_at (DB clock slightly ahead of engine) -> bounded to targetDelayMs (<= 55s), never hours
    const futureAnchor = T0 + 10_000;
    const futureTarget = newTableHorseJoinTargetDelayMs(tableId, futureAnchor);
    expect(
      newTableHorseJoinRemainingMs({
        tableId,
        seats: [{ user_id: 'human-1', joined_at: new Date(futureAnchor).toISOString() }],
        horseIdSet: HORSES,
        nowMs: T0,
      })
    ).toBe(futureTarget);
  });

  it('wires newTableJoinDelayRemaining before EVERY this.seatHorse( call site in HorseFleetManager and selects joined_at in performLoneHumanRescue', () => {
    // 1. performLoneHumanRescue must select joined_at and check newTableJoinDelayRemaining before seatHorse
    const rescueStart = FLEET_SRC.indexOf('async performLoneHumanRescue(');
    const rescueEnd = FLEET_SRC.indexOf('private async syncHorseGameQueues(', rescueStart);
    expect(rescueStart).toBeGreaterThan(-1);
    expect(rescueEnd).toBeGreaterThan(rescueStart);
    const rescueBody = FLEET_SRC.slice(rescueStart, rescueEnd);
    expect(rescueBody).toMatch(/\.select\(['"]user_id,\s*seat_number,\s*joined_at['"]\)/);
    expect(rescueBody.indexOf('this.newTableJoinDelayRemaining(')).toBeGreaterThan(-1);
    expect(rescueBody.indexOf('this.newTableJoinDelayRemaining(')).toBeLessThan(
      rescueBody.indexOf('this.seatHorse(')
    );

    // 2. Periodic seedTables loop must check newTableJoinDelayRemaining before seatHorse
    const seedSeatIdx = FLEET_SRC.indexOf('const success = await this.seatHorse(');
    const seedGateIdx = FLEET_SRC.lastIndexOf('this.newTableJoinDelayRemaining(', seedSeatIdx);
    expect(seedSeatIdx).toBeGreaterThan(rescueEnd);
    expect(seedGateIdx).toBeGreaterThan(rescueEnd);
    expect(seedGateIdx).toBeLessThan(seedSeatIdx);

    // 3. Waitlist offer claimer (claimOfferedSeats) must check newTableJoinDelayRemaining before seatHorse
    const claimStart = FLEET_SRC.indexOf('private async claimOfferedSeats(');
    const claimEnd = FLEET_SRC.indexOf('private computeHorseBuyIn(', claimStart);
    expect(claimStart).toBeGreaterThan(-1);
    expect(claimEnd).toBeGreaterThan(claimStart);
    const claimBody = FLEET_SRC.slice(claimStart, claimEnd);
    expect(claimBody.indexOf('this.newTableJoinDelayRemaining(')).toBeGreaterThan(-1);
    expect(claimBody.indexOf('this.newTableJoinDelayRemaining(')).toBeLessThan(
      claimBody.indexOf('this.seatHorse(')
    );

    // 4. Exhaustive check: exactly 3 cash-table seatHorse call sites exist in HorseFleetManager
    const allSeatCalls = [...FLEET_SRC.matchAll(/await this\.seatHorse\(/g)];
    expect(allSeatCalls.length).toBe(3);
  });

  describe('runtime HorseFleetManager enforcement under pinned fake timers', () => {
    beforeEach(() => {
      vi.useFakeTimers({ now: T0 });
      mockSupabaseFrom.mockReset();
      mockSupabaseRpc.mockReset();
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    function buildFleet(
      seatsData: Array<{ user_id: string; seat_number: number; joined_at: string | null }>
    ) {
      expect(availableNow('horse-1', T0)).toBe(true);
      const woken: string[] = [];
      const fleet = new HorseFleetManager({ wakeCashTable: (id) => woken.push(id) });
      (fleet as any).isRunning = true;
      (fleet as any).lifecycleGeneration = 1;
      (fleet as any).loneHumanRescueContext = {
        horseIds: ['horse-1'],
        horseIdSet: new Set(['horse-1']),
        membership: {
          memberships: new Map([['horse-1', new Set(['club-1'])]]),
          unionClubs: new Map(),
          loaded: true,
        },
        bankrolls: new Map([['horse-1:club-1', 1000]]),
        bankrollsLoaded: true,
        rejoin: EMPTY_REJOIN_CONSTRAINTS,
        disabledGameIds: new Set(),
        diamondTableIds: new Set(),
      };
      (fleet as any).sitsWithAutoTopUp = vi.fn().mockResolvedValue(false);
      (fleet as any).lightningClusterIds = vi.fn().mockResolvedValue(new Set());
      const seatHorseSpy = vi.spyOn(fleet as any, 'seatHorse').mockResolvedValue(true);
      vi.spyOn(fleet as any, 'resolveSeatClub').mockReturnValue('club-1');
      vi.spyOn(fleet as any, 'computeHorseBuyIn').mockReturnValue(200);

      mockSupabaseFrom.mockImplementation((tableName: string) => {
        if (tableName === 'tables') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: 'new-table-40s',
                    name: 'NLH 1/2',
                    club_id: 'club-1',
                    union_id: null,
                    cluster_id: null,
                    game_variant: 'nlh',
                    small_blind: 1,
                    big_blind: 2,
                    min_buy_in: 40,
                    max_buy_in: 200,
                    max_players: 6,
                    status: 'active',
                    is_deleted: false,
                    lifecycle: 'active',
                    tournament_id: null,
                    auto_start_players: 2,
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (tableName === 'table_seats') {
          return {
            select: () => ({
              eq: () => ({
                is: async () => ({
                  data: seatsData,
                  error: null,
                }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table ${tableName}`);
      });

      return { fleet, seatHorseSpy, woken };
    }

    it('refuses a direct early performLoneHumanRescue call at 10s, then seats cleanly once the >=40s window completes', async () => {
      const { fleet, seatHorseSpy, woken } = buildFleet([
        { user_id: 'human-1', seat_number: 1, joined_at: new Date(T0).toISOString() },
      ]);

      // Advance only 10s and invoke performLoneHumanRescue directly
      await vi.advanceTimersByTimeAsync(10_000);
      const earlySeated = await fleet.performLoneHumanRescue('new-table-40s', 1);
      expect(earlySeated).toBe(0);
      expect(seatHorseSpy).not.toHaveBeenCalled();

      // At 39.999s total elapsed, STILL zero horses seated
      await vi.advanceTimersByTimeAsync(29_999);
      expect(seatHorseSpy).not.toHaveBeenCalled();

      // Advance past the full deterministic [40s, 75s) window: follow-up timer fires and seats 1 horse
      resetHorseNewTableJoinEvidenceForTest();
      await vi.advanceTimersByTimeAsync(NEW_TABLE_HUMAN_JOIN_JITTER_MS + 1_000);
      expect(seatHorseSpy).toHaveBeenCalledTimes(1);
      expect(woken).toEqual(['new-table-40s']);
      const ev = horseNewTableJoinEvidence();
      expect(ev.counts.seated_first_horse).toBe(1);
      expect(ev.earlyViolations).toBe(0);
      expect(ev.minObservedFirstHorseDelayMs).toBeGreaterThanOrEqual(40_000);
    });

    it('enforces the >=40s delay via in-memory fallback even if a seat row has null joined_at', async () => {
      const { fleet, seatHorseSpy } = buildFleet([
        { user_id: 'human-1', seat_number: 1, joined_at: null },
      ]);

      fleet.rescueLoneHumanOnArrival('new-table-40s');
      await vi.advanceTimersByTimeAsync(39_999);
      expect(seatHorseSpy).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(NEW_TABLE_HUMAN_JOIN_JITTER_MS + 1_000);
      expect(seatHorseSpy).toHaveBeenCalledTimes(1);
    });
  });

  it('staggers Horses #2, #3, ... during a newly human-opened table ramp (1 per cycle, 25–45s gap)', () => {
    const tableId = 'ramp-cash-table';
    const firstHumanAt = T0;
    const horse1At = T0 + 48_000;
    const targetGap = newTableSubsequentHorseGapTargetMs(tableId, 1, horse1At);
    expect(targetGap).toBeGreaterThanOrEqual(NEW_TABLE_SUBSEQUENT_HORSE_MIN_GAP_MS);
    expect(targetGap).toBeLessThan(
      NEW_TABLE_SUBSEQUENT_HORSE_MIN_GAP_MS + NEW_TABLE_SUBSEQUENT_HORSE_JITTER_MS
    );

    const seats = [
      { user_id: 'human-1', joined_at: new Date(firstHumanAt).toISOString() },
      { user_id: 'horse-1', joined_at: new Date(horse1At).toISOString() },
    ];

    // Immediately after Horse #1 sits, Horse #2 is withheld for targetGap
    const justAfter = newTableSubsequentHorseRemainingMs({
      tableId,
      seats,
      horseIdSet: HORSES,
      nowMs: horse1At + 5_000,
    });
    expect(justAfter.inRamp).toBe(true);
    expect(justAfter.remainingMs).toBe(targetGap - 5_000);

    // Exactly at targetGap, Horse #2 is admitted (still inRamp so seedTables caps to 1)
    const atRelease = newTableSubsequentHorseRemainingMs({
      tableId,
      seats,
      horseIdSet: HORSES,
      nowMs: horse1At + targetGap,
    });
    expect(atRelease.inRamp).toBe(true);
    expect(atRelease.remainingMs).toBe(0);

    // After the 5-minute opening ramp expires, normal seeding resumes unthrottled
    const afterRamp = newTableSubsequentHorseRemainingMs({
      tableId,
      seats,
      horseIdSet: HORSES,
      nowMs: firstHumanAt + NEW_TABLE_RAMP_WINDOW_MS + 1,
    });
    expect(afterRamp.inRamp).toBe(false);
    expect(afterRamp.remainingMs).toBe(0);

    // Source wiring: seedTables checks newTableSubsequentHorseRemainingMs and caps to 1 during ramp
    expect(FLEET_SRC).toContain('newTableSubsequentHorseRemainingMs(');
    expect(FLEET_SRC).toContain("'new_table_horse_stagger_delay'");
    expect(FLEET_SRC).toMatch(
      /if\s*\(\s*\(newTableRamp\.inRamp\s*\|\|\s*\(humansAtTable\s*>\s*0\s*&&\s*seatedHorseCount\s*===\s*0\)\)\s*&&\s*seatsNeeded\s*>\s*1\s*\)/
    );
  });

  it('allows 2–3 humans launching an overflow Table 2 from a waitlist to deal immediately while still holding horses >= 40s', () => {
    const overflowTableId = 'overflow-table-2';
    const overflowSeats = [
      { user_id: 'human-1', joined_at: new Date(T0).toISOString() },
      { user_id: 'human-2', joined_at: new Date(T0 + 1_200).toISOString() },
      { user_id: 'human-3', joined_at: new Date(T0 + 2_500).toISOString() },
    ];
    // Humans are immediately dealable (>= DEALABLE_MINIMUM) with zero wait for horses
    expect(overflowSeats.length).toBeGreaterThanOrEqual(DEALABLE_MINIMUM);

    // Horses still obey the full >=40s floor anchored on the earliest human
    const target = newTableHorseJoinTargetDelayMs(overflowTableId, T0);
    expect(
      newTableHorseJoinRemainingMs({
        tableId: overflowTableId,
        seats: overflowSeats,
        horseIdSet: HORSES,
        nowMs: T0 + 39_999,
      })
    ).toBeGreaterThan(0);
    expect(
      newTableHorseJoinRemainingMs({
        tableId: overflowTableId,
        seats: overflowSeats,
        horseIdSet: HORSES,
        nowMs: T0 + target,
      })
    ).toBe(0);
  });

  it('scans all non-test server/src/** so no alternate cash horse buy-in door can bypass HorseFleetManager', () => {
    const serverSrc = resolve(REPO_ROOT, 'server/src');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (
          entry.name.endsWith('.ts') &&
          !entry.name.endsWith('.test.ts') &&
          !entry.name.endsWith('.test-support.ts')
        ) {
          files.push(full);
        }
      }
    };
    walk(serverSrc);

    const directTableSeatWrites: string[] = [];
    const buyinCallers: string[] = [];
    for (const file of files) {
      const rel = file.slice(serverSrc.length + 1);
      const src = readFileSync(file, 'utf8');
      if (/\.from\(\s*['"]table_seats['"]\s*\)\s*\.(?:insert|upsert)\s*\(/.test(src)) {
        directTableSeatWrites.push(rel);
      }
      if (/\.rpc\(\s*['"]atomic_table_buyin['"]/.test(src)) {
        buyinCallers.push(rel);
      }
    }

    expect(directTableSeatWrites, 'No server file may insert/upsert table_seats directly').toEqual(
      []
    );
    expect(buyinCallers, 'Cash horse buy-ins must route only through HorseFleetManager').toEqual([
      'services/HorseFleetManager.ts',
    ]);
  });

  it('verifies natural opposite/spread seat selection via horseSeatPicker and DB default joined_at', () => {
    // 1. All 3 seating paths in HorseFleetManager select seats via horseSeatPicker
    const pickerCalls = FLEET_SRC.match(/horseSeatPicker\s*\(/g) ?? [];
    expect(pickerCalls.length).toBeGreaterThanOrEqual(3);

    // 2. Across 60 horses joining a lone human at seat 1 on 9-max, opposite/far seats outnumber adjacent
    let farSeats = 0;
    let adjSeats = 0;
    for (let i = 0; i < 60; i++) {
      const pick = horseSeatPicker({
        tableId: `spread-table-${i}`,
        moment: 1000 + i,
        maxSeats: 9,
        occupied: new Set([1]),
        buttonSeat: null,
      }).take(`horse-${i}`);
      expect(pick).not.toBeNull();
      const dist = Math.min(Math.abs(pick! - 1), 9 - Math.abs(pick! - 1));
      if (dist >= 3) farSeats++;
      else if (dist === 1) adjSeats++;
    }
    expect(farSeats).toBeGreaterThan(adjSeats);

    // 3. Base schema populates table_seats.joined_at automatically via DEFAULT NOW()
    const baseSchema = readFileSync(
      resolve(REPO_ROOT, 'supabase/migrations/001_club_arena_schema.sql'),
      'utf8'
    );
    expect(baseSchema).toMatch(/joined_at\s+TIMESTAMPTZ\s+DEFAULT\s+NOW\(\)/i);
  });
});
