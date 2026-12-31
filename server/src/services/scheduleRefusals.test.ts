/**
 * A refused occurrence is recorded for the club's managers once, changes only
 * when its reason does, and leaves when the event exists (2026-12-31).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScheduledTournamentService } from './ScheduledTournamentService.js';
import { scheduleRefusalCode } from './scheduleRefusals.js';
import { supabase } from './supabase.js';
import { reportError } from './errorReporter.js';

vi.mock('../maintenance/freezeState.js', () => ({ isMaintenanceFrozen: () => false }));
vi.mock('./errorReporter.js', () => ({ reportError: vi.fn() }));

const CLUB = 'c0c0c0c0-0000-4000-8000-000000000001';
const SCHEDULE = '5c4ed01e-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-30T19:00:00.000Z');
const START = new Date('2026-12-31T18:00:00.000Z');
const KEY = `${SCHEDULE}:2026-12-31:18:00`;
const REFUSALS = 'tournament_schedule_refusals';
const DUPLICATE = {
  code: '23505',
  message: 'duplicate key value violates "uq_scheduled_tournament_one_live_per_occurrence"',
};
const SHORT = {
  code: '55000',
  message: 'Club Pow cannot guarantee 500 chips: Pow holds 1 - short by 499.',
};

const config = (more: Record<string, unknown> = {}) => ({
  name: 'NLH 0.05/0.10',
  type: 'mtt',
  buyIn: 5,
  gameVariant: 'nlh',
  blindPreset: 'STANDARD',
  payoutPreset: 'NINE',
  startingStack: 10000,
  horsesToRegister: 0,
  ...more,
});
const schedule = (
  cfg: Record<string, unknown>,
  updated_at = '2026-12-30T18:56:30.117318+00:00'
) => ({
  id: SCHEDULE,
  union_id: null,
  club_id: CLUB,
  name: 'NLH 0.05/0.10',
  active: true,
  days_of_week: [0, 1, 2, 3, 4, 5, 6],
  start_times_utc: ['18:00'],
  interval_minutes: null,
  config: cfg,
  updated_at,
});

let insertError: unknown;
let ownLive: number | null;
let table: Map<string, Record<string, unknown>>;
let tableError: { message: string } | null;
let writes: string[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.mocked(reportError).mockClear();
  insertError = null;
  ownLive = 0;
  table = new Map();
  tableError = null;
  writes = [];
  vi.spyOn(supabase, 'rpc').mockResolvedValue({ data: null, error: null } as never);
  vi.spyOn(supabase, 'from').mockImplementation(((name: string) => {
    let op = 'select';
    let payload: any;
    let keys: string[] = [];
    const answer = () => {
      if (name === 'clubs')
        return {
          data: { id: CLUB, chip_treasury: 1, union_id: null, asset: 'chips' },
          error: null,
        };
      if (name === 'tournaments' && op === 'insert')
        return insertError
          ? { data: null, error: insertError }
          : { data: { id: 't1' }, error: null };
      if (name === 'tournaments') return { data: null, count: ownLive, error: null };
      if (name === REFUSALS) {
        if (tableError) return { data: null, error: tableError };
        if (op === 'select') return { data: [...table.values()], error: null };
        writes.push(op);
        if (op === 'upsert') table.set(payload.occurrence_key, payload);
        if (op === 'delete') keys.forEach((key) => table.delete(key));
      }
      return { data: null, error: null };
    };
    const b: any = new Proxy(
      {},
      {
        get: (_t, prop: string) => {
          if (prop === 'then') return (ok: any, no: any) => Promise.resolve(answer()).then(ok, no);
          if (prop === 'maybeSingle') return async () => answer();
          return (...args: any[]) => {
            if (['insert', 'update', 'delete', 'upsert'].includes(prop)) {
              op = prop;
              payload = args[0];
            }
            if (prop === 'in' && args[0] === 'occurrence_key') keys = args[1];
            return b;
          };
        },
      }
    );
    return b;
  }) as never);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const service = () => new ScheduledTournamentService() as any;
const spawn = (svc: any, row = schedule(config()), start = START, key = KEY, deferral?: string) =>
  svc.spawnInstance(row, row.config, key, start, ...(deferral ? [deferral] : []));

describe('what a refused occurrence leaves for the managers', () => {
  it("records another event's name and time once, and clears when the event is created", async () => {
    const svc = service();
    insertError = DUPLICATE;
    for (let poll = 0; poll < 5; poll++) await spawn(svc);
    expect(writes).toEqual(['upsert']);
    expect(table.get(KEY)).toMatchObject({
      schedule_id: SCHEDULE,
      occurrence_start: START.toISOString(),
      reason: 'name_and_time_already_used',
      schedule_updated_at: '2026-12-30T18:56:30.117318+00:00',
    });
    insertError = null;
    await spawn(svc);
    expect(table.size).toBe(0);
    expect(writes).toEqual(['upsert', 'delete']);
  });

  it("says nothing when the schedule's own occurrence is already live, or when that is unknown", async () => {
    insertError = DUPLICATE;
    for (const live of [1, null]) {
      ownLive = live;
      await spawn(service());
    }
    expect(writes).toEqual([]);
  });

  it('a normal deferral takes back an earlier refusal', async () => {
    const svc = service();
    insertError = DUPLICATE;
    await spawn(svc);
    ownLive = 1;
    await spawn(svc);
    expect(table.size).toBe(0);
  });

  it('writes again only when the reason changes or the schedule was edited', async () => {
    const svc = service();
    insertError = DUPLICATE;
    await spawn(svc);
    insertError = { message: 'new row violates check constraint "tournaments_rake_within_10_pct"' };
    await spawn(svc);
    expect(table.get(KEY)?.reason).toBe('buy_in_not_allowed');
    await spawn(svc);
    expect(writes).toHaveLength(2);
    await spawn(svc, schedule(config(), '2026-12-30T19:00:00.000001+00:00'));
    expect(writes).toHaveLength(3);
  });

  it('a restarted engine reads what is recorded: no second write, and it still clears', async () => {
    insertError = DUPLICATE;
    await spawn(service());
    const restarted = service();
    await spawn(restarted);
    expect(writes).toEqual(['upsert']);
    insertError = null;
    await spawn(restarted);
    expect(table.size).toBe(0);
  });

  it('records the bank refusal beside the notification that already exists', async () => {
    insertError = SHORT;
    await spawn(service(), schedule(config({ guaranteedPrize: 500 })));
    expect(table.get(KEY)?.reason).toBe('guarantee_not_covered');
    expect(supabase.rpc).toHaveBeenCalledWith('fn_notify_guarantee_bank_short', {
      p_club_id: CLUB,
    });
  });

  it.each([
    [{ gameVariant: 'canasta' }, 'game_not_supported'],
    [{ type: 'spin' }, 'seat_first_format'],
    [{ blindPreset: 'NONE' }, 'structure_missing'],
    [{ type: 'raffle' }, 'settings_refused'],
  ])('names the setting that was refused before creation: %o', async (more, reason) => {
    await spawn(service(), schedule(config(more)));
    expect(table.get(KEY)?.reason).toBe(reason);
  });

  it('records a structure the builder throws on, and the poll still reports it', async () => {
    const svc = service();
    vi.spyOn(svc, 'buildInsertRow').mockRejectedValue(new Error('bad ladder'));
    await expect(spawn(svc)).rejects.toThrow('bad ladder');
    expect(table.get(KEY)?.reason).toBe('settings_refused');
  });

  it('a fixed time in the closed hours is a refusal; an interval reaching them is not', async () => {
    const closed = new Date('2026-12-31T10:00:00.000Z'); // 4:00 AM Chicago
    await spawn(service(), schedule(config()), closed, 'interval-now', `${SCHEDULE}:interval`);
    expect(writes).toEqual([]);
    await spawn(service(), schedule(config()), closed, 'fixed');
    expect(table.get('fixed')?.reason).toBe('outside_daily_hours');
  });

  it('an interval refusal has one undated row however often its key moves', async () => {
    const svc = service();
    insertError = DUPLICATE;
    const key = `${SCHEDULE}:interval`;
    await spawn(svc, schedule(config()), START, 'k1', key);
    await spawn(svc, schedule(config()), new Date(START.getTime() + 60_000), 'k2', key);
    expect(writes).toEqual(['upsert']);
    expect(table.get(key)?.occurrence_start).toBeNull();
  });

  it('records settings that cannot be read, and a time zone the engine does not know', async () => {
    await service().processSchedule({ ...schedule(config()), config: 'not json' });
    expect(table.get(`${SCHEDULE}:schedule`)?.reason).toBe('settings_unreadable');
    await service()
      .processSchedule({ ...schedule(config()), time_zone: 'Mars/Olympus' })
      .catch(() => {});
    expect(table.get(`${SCHEDULE}:schedule`)?.reason).toBe('time_zone_unknown');
  });

  it('a newer refusal replaces the ones whose start has passed', async () => {
    const svc = service();
    insertError = DUPLICATE;
    await spawn(svc);
    vi.setSystemTime(new Date(START.getTime() + 3_600_000));
    const next = new Date(START.getTime() + 86_400_000);
    await spawn(svc, schedule(config()), next, 'next');
    expect([...table.keys()]).toEqual(['next']);
  });

  it('a passing problem is shown only inside the last hour', async () => {
    insertError = { message: 'canceling statement due to statement timeout' };
    const svc = service();
    await spawn(svc);
    expect(writes).toEqual([]);
    vi.setSystemTime(new Date(START.getTime() - 30 * 60_000));
    await spawn(svc);
    expect(table.get(KEY)?.reason).toBe('not_created');
  });

  it('a table it cannot reach never costs the event', async () => {
    tableError = { message: 'relation does not exist' };
    const svc = service();
    const finish = vi.spyOn(svc, 'finishSpawn');
    await spawn(svc);
    expect(finish).toHaveBeenCalledTimes(1);
  });
});

it('the code never carries database text', () => {
  expect(scheduleRefusalCode('anything the database says')).toBe('not_created');
  expect(
    scheduleRefusalCode('MIDWAY_FREE_BUY_SHAPE_DIFFERS_FROM_ITS_SCHEDULE: "Satellite Bounty" x')
  ).toBe('not_created');
  expect(scheduleRefusalCode('A club in a union cannot spawn events from its own schedule.')).toBe(
    'club_is_in_a_union'
  );
  expect(scheduleRefusalCode('OPERATOR_FLOOR_PARKED: tournament creation')).toBeNull();
  expect(scheduleRefusalCode('rpc_error: fetch failed')).toBeNull();
});
