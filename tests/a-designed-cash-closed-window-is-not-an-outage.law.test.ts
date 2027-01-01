/**
 * LAW: a designed cash closed window is not an outage (owner order 2026-12-10).
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Dan's standing rule: every game is closed 04:00-05:59 America/Chicago. On
 * 2026-12-09, 334 horse-only cash hands were dealt in that window, because
 * fn_cash_hourly_table_range never answered below 2 and the engine's floor
 * alarms (ClubArenaFleetFloorLost, the Stable Hand night floor, HorseFleet*
 * rules) were tied to that 2.
 *
 * The database is the one source of truth: table_cap 0 (with target_min 0)
 * from fn_cash_hourly_table_range is a designed closed window. This law pins:
 *   (a) the engine reads table_cap 0 as a floor target of 0, and only a good
 *       read: an RPC error, a throw or a malformed row keeps the floor of 2;
 *   (b) no fleet-floor alert fires inside the window: the rules that measure
 *       how much of the floor is dealing carry the closed-window guard, read
 *       from an engine gauge that is 0 on any failed or stale read, while the
 *       rules for seated players who are not dealt to never carry it;
 *   (c) only hours 4 and 5 may be 0, in every schedule array, together, and
 *       the step-down never smooths into or out of them;
 *   (d) a table with a person (seated, waiting, or inside the departure
 *       dwell) is never altered by the window.
 * Native Prometheus proof: tests/monitoring/designed-cash-closed-window.test.yml.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import YAML from 'yaml';
import {
  CASH_CLOSED_WINDOW_REOPEN_GRACE_MS,
  classifyDesignedCashRange,
} from '../server/src/services/cashDesignedClosedWindow.js';
import {
  standDownForDesignedClosedWindow,
  type FloorSnapshot,
} from '../server/src/services/StableHandController.js';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const GUARD = /unless on\(\) max_over_time\(poker_cash_designed_closed_window\[30m\]\) == 1/;
const ANY_GUARD = /poker_cash_designed_closed_window/;

type Rule = { alert?: string; expr?: string };
function rules(file: string): Rule[] {
  const doc = YAML.parse(read(join('infra/monitoring', file))) as {
    groups?: { rules?: Rule[] }[];
  };
  return (doc.groups ?? []).flatMap((g) => g.rules ?? []).filter((r) => r.alert);
}
const ALL = [
  ...rules('alert-rules.yml'),
  ...rules('slo-alerts.yml'),
  ...rules('engine-freeze-rules.yml'),
  ...rules('tournament-rules.yml'),
  ...rules('spin-rules.yml'),
  ...rules('recovery-rules.yml'),
];

/** The rules that page on a floor that is not dealing horse-only cash. */
const GUARDED = [
  // Two rules with one name and the same guards since 2027-01-01
  // (both-table-count-rules-have-the-same-guards.law.test.ts).
  'EngineTableCountAnomaly',
  'EngineTableCountAnomaly',
  'HorseFleetCollapsed',
  'HorseFleetThroughputRelativeDrop',
  'HorseCashActionsStopped',
  'ClassicCashFloorDark',
  'HorseFleetNotSeated',
  'NoHandsAreSettling',
];
/** Seated players not being dealt to is a stall whatever the schedule says. */
const NEVER_GUARDED = [
  'EngineHandsStopped',
  'EngineHandsPerSecDropped',
  'SLOHandsAreNotBeingDealt',
  'SLOTableHasStalled',
  'HandsAreFailingToSettle',
];

describe('(a) the engine reads table_cap 0 as a designed closed window, and nothing else', () => {
  it('only a good row with table_cap 0 and target_min 0 is closed', () => {
    expect(classifyDesignedCashRange([{ target_min: 0, table_cap: 0 }], null).status).toBe(
      'closed'
    );
    expect(
      classifyDesignedCashRange([{ target_min: 0, table_cap: 0 }], { message: 'down' }).status
    ).toBe('unknown');
    expect(classifyDesignedCashRange(null, null).status).toBe('unknown');
    expect(classifyDesignedCashRange([{ target_min: 1, table_cap: 0 }], null).status).toBe(
      'unknown'
    );
    expect(classifyDesignedCashRange([{ target_min: 1, table_cap: 2 }], null).status).toBe('open');
  });

  it('DealRateVerifier returns floor 0 only after a good closed read; errors and throws keep FLEET_FLOOR_TABLES', () => {
    const src = read('server/src/services/DealRateVerifier.ts');
    const start = src.indexOf('private async resolveFleetFloorTables');
    const end = src.indexOf('private async reopeningAfterDesignedClosedWindow');
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const fn = src.slice(start, end);
    expect(src).toMatch(/const FLEET_FLOOR_TABLES = 2;/);
    const errorGuard = fn.indexOf('if (error) return FLEET_FLOOR_TABLES;');
    const closed = fn.indexOf("if (designed.status === 'closed') return 0;");
    expect(errorGuard).toBeGreaterThan(0);
    expect(closed).toBeGreaterThan(errorGuard);
    expect(fn).toMatch(/catch \{[\s\S]*?return FLEET_FLOOR_TABLES;/);
    // The only 0 the verifier ever returns is the closed one.
    expect(fn.match(/return 0;/g)).toHaveLength(1);
  });

  it('the reopen stand-down is asked of the database, after the park check, before the page', () => {
    const src = read('server/src/services/DealRateVerifier.ts');
    const floor = src.indexOf('if (tableIds.length < floorTables)');
    const park = src.indexOf('if (fleetIsParkedByOwner())', floor);
    const reopen = src.indexOf('await this.reopeningAfterDesignedClosedWindow(generation)', floor);
    const raise = src.indexOf("alertname: 'ClubArenaFleetFloorLost'");
    expect(park).toBeGreaterThan(floor);
    expect(reopen).toBeGreaterThan(park);
    expect(raise).toBeGreaterThan(reopen);
    expect(src).toMatch(/rpc\('fn_cash_hourly_table_range', \{ p_at: pAt \}\)/);
    expect(src).toMatch(/if \(this\.designedCashWindow !== 'open'\) return false;/);
    expect(CASH_CLOSED_WINDOW_REOPEN_GRACE_MS).toBe(30 * 60_000);
  });
});

describe('(b) no alert fires inside the window, and a real collapse still pages', () => {
  const byName = (name: string) => {
    const r = ALL.find((x) => x.alert === name);
    expect(r, name).toBeTruthy();
    return r!;
  };

  it('every fleet-floor rule carries the closed-window guard beside its break guard', () => {
    for (const name of GUARDED) {
      const expr = byName(name).expr ?? '';
      expect(expr, name).toMatch(GUARD);
      expect(expr, name).toMatch(/poker_maintenance_break_active\[6m\]\) == 1/);
    }
  });

  it('a stall with seated players is never the window', () => {
    for (const name of NEVER_GUARDED) expect(byName(name).expr, name).not.toMatch(ANY_GUARD);
  });

  it('only the reviewed rules read the gauge', () => {
    const readers = ALL.filter((r) => ANY_GUARD.test(r.expr ?? '')).map((r) => r.alert);
    expect(readers.sort()).toEqual([...GUARDED].sort());
  });

  it('the gauge has an engine producer that is 1 only from a fresh closed read', () => {
    const gs = read('server/src/GameServer.ts');
    expect(gs).toContain('`poker_cash_designed_closed_window ${designedCashClosedWindowGauge()}`');
    const mod = read('server/src/services/cashDesignedClosedWindow.ts');
    expect(mod).toMatch(/lastRead\.status === 'closed' &&/);
    expect(mod).toMatch(/nowMs - lastRead\.atMs <= CASH_CLOSED_WINDOW_READ_FRESH_MS/);
  });

  it('the native Prometheus proof runs in CI', () => {
    expect(read('scripts/ci/test-fleet-throughput.sh')).toContain(
      'designed-cash-closed-window.test.yml'
    );
  });
});

function newestRangeSql(): { file: string; sql: string } {
  const dir = join(ROOT, 'supabase/migrations');
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .filter((f) =>
      /CREATE OR REPLACE FUNCTION\s+public\.fn_cash_hourly_table_range\b/i.test(
        readFileSync(join(dir, f), 'utf8')
      )
    );
  expect(files.length).toBeGreaterThan(0);
  const file = files[files.length - 1];
  return { file, sql: readFileSync(join(dir, file), 'utf8') };
}
function arr(sql: string, alias: string): number[] {
  const m = sql.match(new RegExp(`ARRAY\\[([0-9,\\s]+)\\]\\s+AS\\s+${alias}\\b`, 'i'));
  expect(m, alias).toBeTruthy();
  const nums = m![1].split(',').map((s) => Number(s.trim()));
  expect(nums).toHaveLength(24);
  return nums;
}

describe('(c) only Chicago hours 4 and 5 may be closed', () => {
  const { file, sql } = newestRangeSql();
  const a = { lo: arr(sql, 'lo'), hi: arr(sql, 'hi'), wlo: arr(sql, 'wlo'), whi: arr(sql, 'whi') };

  it('no schedule array is 0 outside hours 4 and 5', () => {
    for (const [name, xs] of Object.entries(a)) {
      xs.forEach((v, h) => {
        if (h !== 4 && h !== 5) expect(v, `${name}[${h}] in ${file}`).toBeGreaterThan(0);
      });
    }
  });

  it('every cap outside hours 4 and 5 is at least 2 (the engine floor)', () => {
    for (const xs of [a.hi, a.whi])
      xs.forEach((v, h) => {
        if (h !== 4 && h !== 5) expect(v, `cap hour ${h} in ${file}`).toBeGreaterThanOrEqual(2);
      });
  });

  it('a closed window is whole: all four arrays are 0 at both hours, and no smoothing reaches it', () => {
    const zeros = [4, 5].flatMap((h) => Object.values(a).map((xs) => xs[h] === 0));
    const anyClosed = zeros.some(Boolean);
    if (!anyClosed) return;
    expect(zeros.every(Boolean), `hours 4 and 5 closed in every array (${file})`).toBe(true);
    // The quarter-hour step-down must not ramp from 03:00's cap into 04:00.
    expect(sql).toMatch(/r\.cur_cap = 0/);
    expect(sql).toMatch(/r\.wd_cur_cap = 0/);
  });
});

describe('(d) a table with a person is never altered by the window', () => {
  it('seat orders at tables with a person seated, waiting or dwelling survive; horse-only ones do not', () => {
    const snap: FloorSnapshot = {
      chicagoHour: 4,
      chicagoMinute: 30,
      killed: false,
      designedClosedWindow: true,
      hosts: [
        {
          hostId: 'h',
          n: 100,
          uniqueLive: 3,
          tables: ['seated', 'waiting', 'dwell', 'horses'].map((id) => ({
            tableId: id,
            hostId: 'h',
            variant: 'nlh',
            sb: 1,
            bb: 2,
            maxPlayers: 6,
            occupied: 2,
            humansSeated: id === 'seated' ? 1 : 0,
            humansWaiting: id === 'waiting' ? 1 : 0,
            inHumanDwell: id === 'dwell',
            seatedHorses: [],
            status: 'running',
          })),
        },
      ],
    };
    const out = standDownForDesignedClosedWindow(snap, {
      seat: ['seated', 'waiting', 'dwell', 'horses'].map((tableId) => ({
        tableId,
        hostId: 'h',
        seats: 1,
        reason: 'occupancy_ramp' as const,
      })),
      stand: [],
      open: [{ hostId: 'h', variant: 'nlh', band: 'low', count: 1 }],
      close: [],
      park: [],
      alerts: [],
      metrics: [],
    });
    expect(out.seat.map((o) => o.tableId)).toEqual(['seated', 'waiting', 'dwell']);
    expect(out.open).toEqual([]);
  });

  it('a snapshot without a good closed read changes nothing', () => {
    const plan = {
      seat: [{ tableId: 'horses', hostId: 'h', seats: 1, reason: 'occupancy_ramp' as const }],
      stand: [],
      open: [{ hostId: 'h', variant: 'nlh', band: 'low' as const, count: 1 }],
      close: [],
      park: [],
      alerts: [],
      metrics: [],
    };
    const snap: FloorSnapshot = { chicagoHour: 4, chicagoMinute: 0, killed: false, hosts: [] };
    expect(standDownForDesignedClosedWindow(snap, structuredClone(plan))).toEqual(plan);
  });
});
