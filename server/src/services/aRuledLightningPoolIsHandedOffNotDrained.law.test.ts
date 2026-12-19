/**
 * LAW - A RULED LIGHTNING POOL IS HANDED OFF, NEVER DRAINED (2026-12-18).
 *
 * Dan, 2026-12-17 20:49 Chicago: "LIGHTNING GAMES FOR HOLDEM AND PLO NEED TO
 * BE RUNNING WITH 15+ PLAYERS FROM 5PM CST UNTIL 11PM CST EVERY SINGLE DAY".
 *
 * 2026-12-18 16:29-16:35 CST PLO4 .25/.50 fell from 20 to 14 in six minutes.
 * Two things let it: a Horse's discretionary exit from a Lightning pool was
 * spaced only per TABLE (one shift change per table per cycle - and every
 * anchor is its own chair), never per pool and never against the floor; and
 * the replacement waited for the fleet's next thirty-second cycle.
 *
 * This law holds the four wires:
 *  1. the rotator asks LightningPoolHandoff before BOTH discretionary doors
 *     (end of shift / rest day, and the ordinary session end), and the hard
 *     exits (daily cap, overlay / two-table call, stop-loss, a person waiting)
 *     are passed as hard, never held;
 *  2. atomicCashout reports every committed vacate (noteCashSeatVacated);
 *  3. the fleet listens (onCashSeatVacated) and starts a seeding pass for a
 *     ruled table, or right after the running one;
 *  4. the floor and the target come from fn_lightning_prime_time_targets
 *     only: no 15 or 18 is written into the engine.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HorseFleetManager } from './HorseFleetManager.js';
import { LightningPoolHandoff } from './HorseLightningHandoff.js';

const REPO_ROOT = resolve(__dirname, '../../..');
const read = (p: string) => readFileSync(resolve(REPO_ROOT, p), 'utf8');
const strip = (s: string) =>
  s
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .replace(/\s+/g, ' ');
/* A door's success block: from the leaveTable call to its own catch. */
const ROTATOR = strip(read('server/src/services/HorseSessionRotator.ts'));
const FLEET = strip(read('server/src/services/HorseFleetManager.ts'));
const SEATS = strip(read('server/src/services/supabase/seats.ts'));
const MODULE = strip(read('server/src/services/HorseLightningHandoff.ts'));
const PRIME_READ = strip(read('server/src/services/HorseLightningPrimeRead.ts'));

describe('a ruled Lightning pool is handed off, never drained', () => {
  it('the rotator builds one hand-off per cycle from the database rule and the seats it read', () => {
    expect(PRIME_READ).toContain("supabase.rpc('fn_lightning_prime_time_targets')");
    expect(ROTATOR).toContain('const primeRules = await lightningPrimeRuleRead.read();');
    expect(ROTATOR).toMatch(
      /const handoff = new LightningPoolHandoff\( primeRules, seatedByRuledGame\(byTable as any, primeRules,/
    );
  });

  it('the end of a shift or a rest day asks the hand-off; the cap and the overlay call are hard', () => {
    expect(ROTATOR).toContain(
      "const handoffHard = !onlyOffDuty || dutyReason === 'daily_cap' || forEvents;"
    );
    const ask = ROTATOR.indexOf('if (!handoff.mayLeave(t?.cluster_id ?? null, handoffHard))');
    expect(ask).toBeGreaterThan(-1);
    const door = ROTATOR.indexOf('await engine.leaveTable(uid)', ask);
    expect(door).toBeGreaterThan(ask);
    /* Nothing between the ask and the door may leave first. */
    expect(ROTATOR.slice(ask, door)).not.toContain('leaveTable(');
    expect(ROTATOR.slice(door, ROTATOR.indexOf('} catch (err)', door))).toContain(
      'handoff.noteLeft(t?.cluster_id ?? null, !handoffHard)'
    );
  });

  it('the ordinary session end asks the hand-off; a certain departure is hard', () => {
    expect(ROTATOR).toContain('const certainDeparture = best?.p === Number.POSITIVE_INFINITY;');
    const ask = ROTATOR.indexOf('handoff.mayLeave(tableRow?.cluster_id ?? null, certainDeparture)');
    expect(ask).toBeGreaterThan(-1);
    const door = ROTATOR.indexOf('await engine.leaveTable(best.seat.user_id)', ask);
    expect(door).toBeGreaterThan(ask);
    expect(door - ask).toBeLessThan(200);
    expect(ROTATOR.slice(door, ROTATOR.indexOf('} catch (err)', door))).toContain(
      'handoff.noteLeft(tableRow?.cluster_id ?? null, !certainDeparture)'
    );
  });

  it('the VPIP floor is not a door of the hand-off: people and Horses meet it alike', () => {
    expect(MODULE).not.toMatch(/vpip/i);
    expect(MODULE).not.toMatch(/is_horse|isHorse|horseIds/);
  });

  it('no floor or target is written into the engine: the rpc is the one source', () => {
    expect(MODULE).not.toMatch(/\b(15|18)\b/);
    expect(MODULE).toContain('row.min_players');
    expect(MODULE).toContain('row.target_players');
  });

  it('every committed cash-out reports its table, after the database confirms it', () => {
    const confirmed = SEATS.indexOf('const receipt = confirmedCashout(');
    const note = SEATS.indexOf('noteCashSeatVacated(tableId);');
    expect(confirmed).toBeGreaterThan(-1);
    expect(note).toBeGreaterThan(confirmed);
  });

  it('the fleet registers for vacates on start and clears on stop', () => {
    expect(FLEET).toContain('onCashSeatVacated((tableId) => this.seatVacated(tableId));');
    expect(FLEET).toContain('onCashSeatVacated(null);');
  });
});

describe('the fleet refills a ruled pool on the departure', () => {
  afterEach(() => vi.useRealTimers());

  const fakeFleet = (over: Record<string, unknown> = {}) => {
    const launched: string[] = [];
    const self: any = Object.assign(Object.create(HorseFleetManager.prototype), {
      isRunning: true,
      seeding: false,
      lifecycleGeneration: 1,
      lightningPrimeTables: new Map([['anchor-1', 'game-1']]),
      lightningRefillTimer: null,
      lightningRefillOwed: false,
      lightningRefillsAsked: 0,
      lastSeedStartedAt: 0,
      lifecycleIsCurrent: (g: number) => g === 1,
      launchSeedCycle: (_g: number, ctx: string) => launched.push(ctx),
      ...over,
    });
    return { self, launched };
  };

  it('a vacate at a ruled table starts a pass within seconds, not the next cycle', () => {
    vi.useFakeTimers({ now: new Date('2026-12-18T23:00:00Z') });
    const { self, launched } = fakeFleet();
    self.seatVacated('anchor-1');
    self.seatVacated('anchor-1');
    vi.advanceTimersByTime(HorseFleetManager.LIGHTNING_REFILL_MIN_GAP_MS);
    expect(launched).toEqual(['HorseFleet.Lightning_refill_error']);
    expect(self.lightningRefillCount).toBe(2);
  });

  it('a vacate at any other table changes nothing', () => {
    vi.useFakeTimers({ now: new Date('2026-12-18T23:00:00Z') });
    const { self, launched } = fakeFleet();
    self.seatVacated('some-classic-table');
    vi.advanceTimersByTime(60_000);
    expect(launched).toEqual([]);
  });

  it('a vacate during a running pass is owed to the end of that pass', () => {
    vi.useFakeTimers({ now: new Date('2026-12-18T23:00:00Z') });
    const { self, launched } = fakeFleet({ seeding: true });
    self.seatVacated('anchor-1');
    vi.advanceTimersByTime(60_000);
    expect(launched).toEqual([]);
    expect(self.lightningRefillOwed).toBe(true);
    expect(FLEET).toMatch(
      /this\.seeding = false; if \(this\.lightningRefillOwed\) \{ this\.lightningRefillOwed = false; this\.scheduleLightningRefill\(\); \}/
    );
  });

  it('a pass is never started sooner than the minimum gap after the last one', () => {
    vi.useFakeTimers({ now: new Date('2026-12-18T23:00:00Z') });
    const { self, launched } = fakeFleet({ lastSeedStartedAt: Date.now() });
    self.seatVacated('anchor-1');
    vi.advanceTimersByTime(HorseFleetManager.LIGHTNING_REFILL_MIN_GAP_MS - 1);
    expect(launched).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(launched.length).toBe(1);
  });
});

describe('the measured evening, replayed', () => {
  it('six Horses whose shift ends together leave a 16-player pool one by one, never under 15', () => {
    /* 2026-12-18 16:29-16:35 CST: 20 -> 14. Ninety-second rotator cycles,
       one replacement seated by the fleet after each exit (its refill pass). */
    const rules = new Map([['plo', { target: 18, floor: 15 }]]);
    const last = new Map<string, number>();
    let now = 0;
    let seated = 16;
    let goingHome = 6;
    let minSeen = seated;
    for (let cycle = 0; cycle < 40 && goingHome > 0; cycle++) {
      const h = new LightningPoolHandoff(rules, new Map([['plo', seated]]), last, () => now);
      while (goingHome > 0 && h.mayLeave('plo')) {
        h.noteLeft('plo', true);
        seated--;
        goingHome--;
      }
      minSeen = Math.min(minSeen, seated);
      seated = Math.min(18, seated + 1); // the fleet seats a replacement before the next cycle
      now += 90_000;
    }
    expect(goingHome).toBe(0);
    expect(minSeen).toBeGreaterThanOrEqual(15);
  });
});
