/**
 * A RETIRED SPIN BOARD IS NEVER RE-POSTED AND NEVER LEFT OPEN EMPTY (owner, 2026-12-31).
 *
 * Shown a fourteen-day audit of real players and told that retiring a board reverses his 2026-11-22 ruling ("THERE
 * SHOULD BE EVERY OPTION OF SPIN AVAILABLE AS 0 OF 3"), the owner ordered the retirement built. This law moves that
 * pin: the full catalogue is still what the engine does with nothing published (pinned here and in
 * everyOptionOpenEmptyAndOccupancyMixed.law.test.ts), and a board whose live setting is published as 1 leaves it.
 *
 * ROOT CAUSE THIS PINS. The house board was a list generated in code with one rule (a listed board with no joinable
 * game is opened) and no way off the list: deleting a config would have stopped the re-post and left the open board
 * at 0/3 for ever, because an empty seat-first board is never cancelled, the 3:00 AM close parks an unused board and
 * the unfilled-Spin expiry acts only on a board holding a seat.
 *
 * The rules:
 *   1. every house board has exactly one retirement key, compiled 0;
 *   2. with nothing published the engine passes the same catalogue and makes no extra read or call;
 *   3. a retired board is never created again and never given an opening horse;
 *   4. an open retired board nobody sits at is closed through atomic_cancel_tournament, once;
 *   5. an open retired board anybody sits at is not closed, whoever holds the seat (CLAUDE.md 10.5);
 *   6. could-not-tell closes nothing (CLAUDE.md 10.86).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SPIN_CONFIGS, TournamentRecurringService } from './TournamentRecurringService.js';
import { supabase } from './supabase.js';
import {
  RUNTIME_SETTINGS_REGISTRY,
  resetEngineRuntimeSettingsForTests,
} from '../engine/runtimeSettings/index.js';
import {
  RETIRED_BOARD_CLOSES_PER_TICK,
  SPIN_BOARD_RETIRED_SETTING_PREFIX,
  SPIN_BOARD_RETIREMENT_SLUGS,
} from './spinBoardRetirement.js';

vi.mock('./errorReporter.js', () => ({ reportError: vi.fn() }));

const RECURRING = readFileSync(
  join(process.cwd(), 'src/services/TournamentRecurringService.ts'),
  'utf8'
);
const MODULE = readFileSync(join(process.cwd(), 'src/services/spinBoardRetirement.ts'), 'utf8');
const MIDWAY = 'fade0000-0000-0000-0000-000000000001';
const key = (slug: string) => SPIN_BOARD_RETIRED_SETTING_PREFIX + slug;

interface Row {
  id: string;
  name: string;
  status: string;
  variant: string;
  union_id: string;
  started_at: string | null;
  current_players: number;
  tournament_type: string;
  satellite_target_id: string | null;
  satellite_target: string | null;
  format_contract: string;
  max_players: number;
}

/** An in-memory board behind the two doors the engine uses: supabase.from reads and the cancel RPC. */
function world(rows: Row[], seated: Set<string> = new Set()) {
  const calls: { rpc: string; id: string }[] = [];
  const reads: string[] = [];
  vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
    reads.push(table);
    const eq: Record<string, unknown> = {};
    let names: string[] | null = null;
    const chain: any = {
      select: () => chain,
      eq: (col: string, value: unknown) => ((eq[col] = value), chain),
      in: (col: string, values: string[]) => (col === 'name' && (names = values), chain),
      is: () => chain,
      neq: () => chain,
      then: (resolve: (value: unknown) => unknown) => {
        const data =
          table === 'tournaments'
            ? rows.filter(
                (r) =>
                  Object.entries(eq).every(([c, v]) => (r as any)[c] === v) &&
                  (names === null || names.includes(r.name))
              )
            : [];
        return Promise.resolve({ data, error: null }).then(resolve);
      },
    };
    return chain;
  }) as never);
  vi.spyOn(supabase, 'rpc').mockImplementation((async (fn: string, args: any) => {
    calls.push({ rpc: fn, id: args?.p_tournament_id });
    const row = rows.find((r) => r.id === args?.p_tournament_id);
    if (fn === 'atomic_cancel_tournament' && row) row.status = 'CANCELLED';
    return { data: { ok: true }, error: null };
  }) as never);
  const service = new TournamentRecurringService() as any;
  vi.spyOn(service.privateGameHolds, 'privateIds').mockResolvedValue(new Set());
  vi.spyOn(service, 'seatFirstBoardsWithALiveSeat').mockImplementation((async (ids: string[]) => {
    const out = new Map<string, number>();
    for (const id of ids) if (seated.has(id)) out.set(id, Date.now());
    return out;
  }) as never);
  vi.spyOn(service, 'activatedSpinOwners').mockResolvedValue([]);
  vi.spyOn(service, 'seatFirstBoardRoom').mockResolvedValue(0);
  const created: string[] = [];
  vi.spyOn(service, 'createSpin').mockImplementation((async (c: any) => {
    created.push(c.name);
    return { tournamentId: null };
  }) as never);
  return { service, calls, reads, created };
}

function publish(values: Record<string, number>) {
  resetEngineRuntimeSettingsForTests({
    current: () => ({ version: 2, values }),
    stop: () => undefined,
  } as never);
}

function board(name: string, patch: Partial<Row> = {}): Row {
  return {
    id: `id-${name}`,
    name,
    status: 'REGISTERING',
    variant: 'spin',
    union_id: MIDWAY,
    started_at: null,
    current_players: 0,
    tournament_type: 'SPIN',
    satellite_target_id: null,
    satellite_target: null,
    format_contract: 'spin-v1',
    max_players: 3,
    ...patch,
  };
}

const RETIRED_SLUGS = ['deep.nlh.50', 'turbo.plo6.100', 'deep.plo6.2'];
const RETIRED_NAMES = [
  '50 Chip Deep Stack Spin NLH',
  '100 Chip Spin PLO6',
  '2 Chip Deep Stack Spin PLO6',
];
const retiredValues = Object.fromEntries(RETIRED_SLUGS.map((s) => [key(s), 1]));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  // noon in Chicago: the Spin board is open
  vi.setSystemTime(new Date('2026-12-31T18:00:00.000Z'));
});

afterEach(() => {
  resetEngineRuntimeSettingsForTests();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('1. every house board has exactly one retirement key, compiled off', () => {
  it('the catalogue and the registry name the same 64 boards', () => {
    const fromCatalogue = SPIN_CONFIGS.map((c: any) => c.retirementSlug);
    expect(fromCatalogue).toHaveLength(64);
    expect(new Set(fromCatalogue)).toEqual(new Set(SPIN_BOARD_RETIREMENT_SLUGS));
    expect(new Set(SPIN_CONFIGS.map((c) => c.name)).size).toBe(64);
    const specs = RUNTIME_SETTINGS_REGISTRY.filter((s) => s.consumer === 'spin_board_retirement');
    expect(specs.map((s) => s.key).sort()).toEqual(SPIN_BOARD_RETIREMENT_SLUGS.map(key).sort());
    for (const s of specs) expect([s.compiledDefault, s.min, s.max]).toEqual([0, 0, 1]);
  });

  it('the slug names the board the player sees', () => {
    const bySlug = new Map(SPIN_CONFIGS.map((c: any) => [c.retirementSlug, c.name]));
    RETIRED_SLUGS.forEach((slug, i) => expect(bySlug.get(slug)).toBe(RETIRED_NAMES[i]));
    expect(bySlug.get('turbo.nlh.10')).toBe('10 Chip Spin NLH');
  });
});

describe('2. with nothing published the engine is unchanged (the 2026-11-22 full catalogue)', () => {
  it('passes the house the whole catalogue, and neither reads nor closes anything for retirement', async () => {
    const rows = RETIRED_NAMES.map((n) => board(n));
    const { service, calls } = world(rows);
    const closer = vi.spyOn(service, 'closeEmptyRetiredSpinBoards');
    const ensure = vi.spyOn(service, 'ensureBoardOpen').mockResolvedValue(undefined);
    await service.checkAndLaunchSpins();
    expect(closer).not.toHaveBeenCalled();
    expect(ensure).toHaveBeenCalledTimes(1);
    expect(ensure.mock.calls[0]![1]).toBe(SPIN_CONFIGS);
    expect((ensure.mock.calls[0]![6] as Set<string>).size).toBe(0);
    expect(calls).toEqual([]);
    expect(rows.every((r) => r.status === 'REGISTERING')).toBe(true);
  });
});

describe('3. a retired board is never posted again', () => {
  it('no tick ever creates one, while every other missing board is still asked for', async () => {
    publish(retiredValues);
    const { service, created } = world([]);
    for (let tick = 0; tick < 40; tick++) await service.checkAndLaunchSpins();
    expect(created.length).toBeGreaterThan(0);
    for (const name of RETIRED_NAMES) expect(created).not.toContain(name);
    const offered = new Set(
      SPIN_CONFIGS.map((c) => c.name).filter((n) => !RETIRED_NAMES.includes(n))
    );
    for (const name of created) expect(offered.has(name)).toBe(true);
  });

  it('an open retired board is never a candidate for an opening horse', async () => {
    publish(retiredValues);
    const rows = [board(RETIRED_NAMES[0]!), board('10 Chip Spin NLH')];
    const { service } = world(rows);
    vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: null,
      error: { code: '55P03', message: 'CANCELLATION_GLOBAL_LANE_BUSY' },
    } as never);
    vi.spyOn(service, 'seatFirstBoardRoom').mockResolvedValue(4);
    const seeded: string[] = [];
    vi.spyOn(service, 'reopenEmptySeatFirstBoard').mockImplementation((async (b: any) => {
      seeded.push(b.name);
      return 'seeded';
    }) as never);
    // every board owns a joinable table, so both are seed candidates but for the rule
    const from = (supabase.from as any).getMockImplementation();
    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      if (table !== 'tables') return from(table);
      const chain: any = {
        select: () => chain,
        in: () => chain,
        then: (resolve: (v: unknown) => unknown) =>
          Promise.resolve({
            data: rows.map((r) => ({ tournament_id: r.id, status: 'waiting', is_deleted: false })),
            error: null,
          }).then(resolve),
      };
      return chain;
    }) as never);
    await service.checkAndLaunchSpins();
    expect(seeded).toContain('10 Chip Spin NLH');
    expect(seeded).not.toContain(RETIRED_NAMES[0]);
  });
});

describe('4. an open retired board nobody sits at is closed, once', () => {
  it('goes through atomic_cancel_tournament, bounded per tick, and a later tick finds nothing left', async () => {
    publish(retiredValues);
    const rows = [...RETIRED_NAMES.map((n) => board(n)), board('10 Chip Spin NLH')];
    const { service, calls } = world(rows);
    await service.checkAndLaunchSpins();
    expect(calls).toHaveLength(RETIRED_BOARD_CLOSES_PER_TICK);
    await service.checkAndLaunchSpins();
    await service.checkAndLaunchSpins();
    await service.checkAndLaunchSpins();
    expect(calls.map((c) => c.rpc)).toEqual(RETIRED_NAMES.map(() => 'atomic_cancel_tournament'));
    expect(calls.map((c) => c.id).sort()).toEqual(RETIRED_NAMES.map((n) => `id-${n}`).sort());
    expect(rows.find((r) => r.name === '10 Chip Spin NLH')!.status).toBe('REGISTERING');
    expect(rows.filter((r) => RETIRED_NAMES.includes(r.name)).map((r) => r.status)).toEqual([
      'CANCELLED',
      'CANCELLED',
      'CANCELLED',
    ]);
  });

  it('a board of the same name on another owner is not the house board', async () => {
    publish(retiredValues);
    const rows = [board(RETIRED_NAMES[0]!, { union_id: 'someone-else' })];
    const { service, calls } = world(rows);
    await service.checkAndLaunchSpins();
    expect(calls).toEqual([]);
  });
});

describe('5. an open retired board anybody sits at is left to finish', () => {
  it('is not closed while a seat is held, and the rule never reads who holds it', async () => {
    publish(retiredValues);
    const rows = [
      board(RETIRED_NAMES[0]!, { current_players: 1 }),
      board(RETIRED_NAMES[1]!, { current_players: 2 }),
    ];
    const { service, calls } = world(rows, new Set(rows.map((r) => r.id)));
    for (let tick = 0; tick < 5; tick++) await service.checkAndLaunchSpins();
    expect(calls).toEqual([]);
    expect(MODULE.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/is_horse|isHorse|horse/i);
    const closer = RECURRING.slice(
      RECURRING.indexOf('private async closeEmptyRetiredSpinBoards('),
      RECURRING.indexOf('ALWAYS-ON BOARD (Dan 2026-08-21)')
    );
    expect(closer).not.toMatch(/is_horse|isHorse|profiles/);
  });
});

describe('6. could-not-tell closes nothing', () => {
  it.each([
    [
      'the private holds were not read',
      (s: any) => s.privateGameHolds.privateIds.mockResolvedValue(null),
    ],
    ['the seats were not read', (s: any) => s.seatFirstBoardsWithALiveSeat.mockResolvedValue(null)],
  ])('%s', async (_label, breakIt) => {
    publish(retiredValues);
    const { service, calls } = world(RETIRED_NAMES.map((n) => board(n)));
    breakIt(service);
    await service.checkAndLaunchSpins();
    expect(calls).toEqual([]);
  });

  it('a busy cancellation lane ends the pass without a report or a second board', async () => {
    publish(retiredValues);
    const { service } = world(RETIRED_NAMES.map((n) => board(n)));
    const rpc = vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: null,
      error: { code: '55P03', message: 'CANCELLATION_GLOBAL_LANE_BUSY' },
    } as never);
    vi.spyOn(service, 'ensureBoardOpen').mockResolvedValue(undefined);
    vi.useRealTimers();
    const lane = await import('../tournament/cancellationLane.js');
    const closing = service.closeEmptyRetiredSpinBoards(new Set(RETIRED_NAMES));
    await closing;
    // every attempt was for ONE board: the lane's own bounded asks, never the next board
    expect(new Set(rpc.mock.calls.map((c) => (c[1] as any).p_tournament_id)).size).toBe(1);
    expect(rpc.mock.calls.length).toBeLessThanOrEqual(lane.CANCELLATION_LANE_ATTEMPTS);
  }, 30_000);
});

describe('the door, and what the engine may not do instead', () => {
  it('closes through the cancellation door and writes no status or wallet row itself', () => {
    const closer = RECURRING.slice(
      RECURRING.indexOf('private async closeEmptyRetiredSpinBoards('),
      RECURRING.indexOf('ALWAYS-ON BOARD (Dan 2026-08-21)')
    );
    expect(closer).toContain("supabase.rpc('atomic_cancel_tournament'");
    expect(closer).toContain('throughCancellationLane(');
    expect(closer).toContain('isMaintenanceFrozen()');
    expect(closer).not.toMatch(
      /\.update\(|\.insert\(|\.upsert\(|chip_balance|fn_credit|fn_add_chips/
    );
  });

  it('only the house board is filtered; an owner board is still the list under its stake cap', () => {
    expect(RECURRING).toMatch(
      /board === this\.houseOwner\s*\? spinConfigsStillOffered\(SPIN_CONFIGS, retired\)\s*: SPIN_CONFIGS\.filter\(\(c\) => c\.buyIn <= board\.maxStake\)/
    );
    expect(RECURRING).toMatch(
      /if \(retiredNames\.size > 0\) await this\.closeEmptyRetiredSpinBoards\(retiredNames\);/
    );
    expect(RECURRING).toContain('!retiredNames?.has(String(r.name)) &&');
  });
});
