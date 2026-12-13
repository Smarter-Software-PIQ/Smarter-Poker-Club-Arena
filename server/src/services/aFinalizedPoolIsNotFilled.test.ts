/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  THE HORSE FILL PATHS, AUDITED 2026-09-11 (lane D)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Five defects, each measured on production before it was changed:
 *
 *  1. A REGISTERING row whose prize pool is finalized (39 seat-first games and
 *     one MTT dealt on 2026-09-08, left REGISTERING with started_at NULL when
 *     that engine stopped at :53) was topped up every backoff: ~2,965 locked
 *     RPCs an hour that both doors refuse, 298 "CANNOT FILL" alarms an hour
 *     naming the wrong cause. Every healthy REGISTERING row reads
 *     finalized=false, so the column is the separator.
 *  2. The held-empty hold outlived a fillable board ten to one (30-minute
 *     bucket plus a ten-minute backoff against a four-minute life), so 149 of
 *     158 open seat-first boards were empty against Dan's 33%/50%. The hold
 *     is now the human window, Dan's "90-350 seconds max" (2026-09-05).
 *  3. seedOpenSeatTable opened horses on the house board only; 82 of 83 Deep
 *     Stack Society boards had no seat sold. The pool has been club-scoped
 *     since 2026-09-01, so the guard protected nothing.
 *  4. registerHorses rotated its queue by hour alone, so every event ramped
 *     in one hour started at the same horse: one horse, 34 bookings in an hour.
 *  5. The bankroll gate read the wallet at tournaments.club_id, which for a
 *     union event is the union's house row that the database never debits.
 *
 * Plus the picker's booking horizon (30 min) disagreeing with the trigger's
 * (60 min): pinned in HorseConcurrency.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { orderHorseTournamentCandidates } from './HorseTournamentCandidateOrder.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const rpcMock = vi.fn();
type TableAnswer = { data: unknown; error: { message: string } | null };
let tableResults: Record<string, TableAnswer> = {};

vi.mock('./supabase/client.js', () => {
  const builder = (table: string) => {
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'is', 'in', 'limit', 'order', 'neq', 'not', 'update', 'gt']) {
      b[m] = () => b;
    }
    const answer = () =>
      Promise.resolve(
        tableResults[table] ?? { data: null, error: { message: `no mock for ${table}` } }
      );
    b.maybeSingle = answer;
    b.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => answer().then(ok, bad);
    return b;
  };
  const client = {
    rpc: (...args: unknown[]) => rpcMock(...args),
    from: (table: string) => builder(table),
  };
  return { supabase: client, maintenanceSupabase: client };
});
const reportErrorMock = vi.fn();
vi.mock('./errorReporter.js', () => ({ reportError: (...a: unknown[]) => reportErrorMock(...a) }));

import {
  SEAT_FIRST_EMPTY_BUCKET_MS,
  TournamentRecurringService,
  seatFirstHeldEmpty,
} from './TournamentRecurringService.js';

const SRC = readFileSync(join(__dirname, 'TournamentRecurringService.ts'), 'utf8');
const GAME_SERVER = readFileSync(join(__dirname, '..', 'GameServer.ts'), 'utf8');

function method(src: string, signature: string): string {
  const start = src.indexOf(signature);
  expect(start, `${signature} must still exist`).toBeGreaterThan(-1);
  const next = src.indexOf('\n  private async ', start + signature.length);
  return src.slice(start, next > -1 ? next : src.length);
}

/**
 * A tournament id the hold rolls HELD for at `nowMs`, or NOT held - in this
 * bucket AND the next, so a test that straddles a bucket boundary cannot flake.
 */
function idWithHold(seats: number, held: boolean, nowMs: number): string {
  for (let i = 1; i < 10_000; i++) {
    const id = `c0ffee00-1af3-4576-959b-${i.toString(16).padStart(12, '0')}`;
    if (
      seatFirstHeldEmpty(id, seats, nowMs) === held &&
      seatFirstHeldEmpty(id, seats, nowMs + SEAT_FIRST_EMPTY_BUCKET_MS) === held
    )
      return id;
  }
  throw new Error('no id rolled the requested hold');
}

describe('1. a finalized prize pool is not filled', () => {
  const TABLE = 'bbbbbbbb-0000-4000-8000-000000000001';
  let svc: TournamentRecurringService;
  let pick: ReturnType<typeof vi.spyOn>;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 11, 18, 0, 0));
    rpcMock.mockReset();
    reportErrorMock.mockReset();
    rpcMock.mockImplementation(async (name: string) => {
      if (name === 'fn_tournament_primary_table') return { data: TABLE, error: null };
      return { data: { ok: true, seat_number: 3 }, error: null };
    });
    svc = new TournamentRecurringService();
    // No game in this file holds a seat for an invited friend (privateGameHolds.ts).
    vi.spyOn(svc.privateGameHolds, 'snapshot').mockResolvedValue(new Map());
    pick = vi
      .spyOn(svc as unknown as { pickFreeHorses: () => Promise<string[]> }, 'pickFreeHorses')
      .mockResolvedValue(['free-1', 'free-2', 'free-3']);
    vi.spyOn(
      svc as unknown as { unseatedRegistrantHorses: () => Promise<string[]> },
      'unseatedRegistrantHorses'
    ).mockResolvedValue([]);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('refuses before it picks or calls, and says so once per row', async () => {
    const T = 'aaaaaaaa-0000-4000-8000-000000000001';
    tableResults = {
      tournaments: {
        data: {
          variant: 'spin',
          format_contract: 'spin-v1',
          max_players: 3,
          club_id: 'club',
          start_time: '2026-09-08T14:39:54.323Z',
          prize_pool_finalized: true,
        },
        error: null,
      },
      table_seats: {
        data: [
          { user_id: 'a', seat_number: 1 },
          { user_id: 'b', seat_number: 2 },
        ],
        error: null,
      },
      tables: { data: { max_players: 3 }, error: null },
    };
    expect(await svc.topUpWithHorses(T, 3)).toBe(0);
    expect(await svc.topUpWithHorses(T, 3)).toBe(0);
    expect(pick).not.toHaveBeenCalled();
    expect(rpcMock.mock.calls.filter((c) => c[0] === 'fn_seat_horse_in_seat_first_game')).toEqual(
      []
    );
    const refusals = reportErrorMock.mock.calls.filter(
      (c) => c[1] === 'TournamentRecurring.top_up_refused_pool_finalized'
    );
    expect(refusals).toHaveLength(1);
  });

  it('an ordinary board (finalized false) is filled exactly as before', async () => {
    const T = 'aaaaaaaa-0000-4000-8000-000000000002';
    tableResults = {
      tournaments: {
        data: {
          variant: 'spin',
          format_contract: 'spin-v1',
          max_players: 3,
          club_id: 'club',
          start_time: '2026-09-08T14:39:54.323Z',
          prize_pool_finalized: false,
        },
        error: null,
      },
      table_seats: {
        data: [
          { user_id: 'a', seat_number: 1 },
          { user_id: 'b', seat_number: 2 },
        ],
        error: null,
      },
      tables: { data: { max_players: 3 }, error: null },
    };
    expect(await svc.topUpWithHorses(T, 3)).toBe(1);
    expect(pick).toHaveBeenCalledTimes(1);
  });

  /* 2026-10-12: the overlay guard asked for Late Night PKO d4a393c0 27
     minutes after it started, two minutes after its 25 minute late
     registration closed on time. That is a correct state, not a stranded
     row: the fill is refused exactly as before and nothing is reported. */
  it('a running event whose late registration closed is refused without an error report', async () => {
    const T = 'aaaaaaaa-0000-4000-8000-000000000009';
    tableResults = {
      tournaments: {
        data: {
          variant: 'progressive_bounty',
          format_contract: 'mtt-v2',
          max_players: 500,
          club_id: 'club',
          start_time: '2026-10-12T00:10:40.474Z',
          prize_pool_finalized: true,
          status: 'RUNNING',
        },
        error: null,
      },
      tables: { data: { max_players: 9 }, error: null },
    };
    expect(await svc.topUpWithHorses(T, 60)).toBe(0);
    expect(await svc.topUpWithHorses(T, 60)).toBe(0);
    expect(pick).not.toHaveBeenCalled();
    expect(rpcMock).not.toHaveBeenCalledWith('fn_register_horse_for_tournament', expect.anything());
    expect(
      reportErrorMock.mock.calls.filter(
        (c) => c[1] === 'TournamentRecurring.top_up_refused_pool_finalized'
      )
    ).toEqual([]);
  });

  it('the seat RPC answer that is neither seated nor table_full is named in the log', async () => {
    const T = 'aaaaaaaa-0000-4000-8000-000000000003';
    rpcMock.mockImplementation(async (name: string) => {
      if (name === 'fn_tournament_primary_table') return { data: TABLE, error: null };
      return { data: { ok: false, reason: 'tournament_full' }, error: null };
    });
    tableResults = {
      tournaments: {
        data: {
          variant: 'spin',
          format_contract: 'spin-v1',
          max_players: 3,
          club_id: 'club',
          start_time: '2026-09-08T14:39:54.323Z',
        },
        error: null,
      },
      table_seats: {
        data: [
          { user_id: 'a', seat_number: 1 },
          { user_id: 'b', seat_number: 2 },
        ],
        error: null,
      },
      tables: { data: { max_players: 3 }, error: null },
    };
    expect(await svc.topUpWithHorses(T, 3)).toBe(0);
    const line = warn.mock.calls
      .map((c) => String(c[0]))
      .find((l) => l.includes('answered ok:false'));
    expect(line).toContain('tournament_full x3');
  });

  it('GameServer withholds the ramp and the past-start top-up from such a row, and keeps its start gate', () => {
    const walk = method(GAME_SERVER, 'private async discoverTournaments(');
    expect(walk).toContain('prize_pool_finalized');
    expect(walk).toContain('const poolFinalized = tournament.prize_pool_finalized === true;');
    expect(walk).toMatch(
      /if\s*\(\s*!poolFinalized\s*&&\s*msUntilStart > 0\s*&&\s*msUntilStart <= mttHorsePrestartWindowMs\(tournament\)\s*\)/
    );
    // The past-start top-up is withheld from a finalized row. Since
    // 2026-09-24 the field is the roster (fieldCount), not the counter.
    expect(walk).toContain(
      'const needsPastStartTopUp = !poolFinalized && isPastStart && fieldCount < minPlayers;'
    );
    expect(walk).toContain('if (needsPastStartTopUp) {');
    // Reported once, never a `continue` that would also skip the start gate.
    //
    // AND THE START GATE NOW ACTUALLY RECOVERS ONE (2026-09-11). This comment
    // used to say a launch that finalized its pool and lost its engine "is
    // recovered there". It was not: both arms of the gate count a field that
    // has not played yet, and a played game's field has shrunk to its
    // survivor, so not one of the forty rows dealt on 2026-09-08 satisfied
    // either. The gate has a third arm now, `finishingADealtGame`, and the
    // database decides it.
    const report = walk.indexOf("'GameServer.registering_with_finalized_pool'");
    const gate = walk.indexOf('const shouldStart =');
    expect(walk).toContain('|| finishingADealtGame;');
    expect(walk).toContain('const finishingADealtGame =');
    expect(report).toBeGreaterThan(-1);
    expect(gate).toBeGreaterThan(report);
    expect(walk.slice(report, gate)).not.toMatch(/poolFinalized\)\s*\{[^}]*continue;/);
    // The board read is paged, and carries the column.
    expect(walk).toContain("{ label: 'GameServer.registeringBoard', maxRows: 50_000 }");
    expect(walk).toContain('const classified = registeringPage.rows.filter(');
    expect(walk).toContain('readPersistedTournamentFormatContract(row)');
    expect(walk).toMatch(
      /const registering = registeringPage\.complete\s*\? await projectTournamentAdmission\(classified\)\s*:\s*\[\]/
    );
    const lane = method(GAME_SERVER, 'private async discoverSeatFirstStarts(');
    expect(lane).toContain('if (!finalized && seats > 0 && paid > 0 && paid < seats)');
  });

  it('the fast lane re-reads a short board before it alarms, so a board the walk just filled is not "CANNOT FILL"', () => {
    // 64 of 103 boards alarmed in one hour were live boards the main walk had
    // filled seconds earlier (`seated=3` in the fill pass, then the alarm).
    const topUp = method(GAME_SERVER, 'private async topUpPartialSeatFirst(');
    const reread = topUp.indexOf('await this.readSeatFirstPaidSeats([{ id: tournamentId }])');
    const alarm = topUp.indexOf("'GameServer.seat_first_human_waiting'");
    expect(reread).toBeGreaterThan(-1);
    expect(alarm).toBeGreaterThan(reread);
    /* 2026-11-08: the re-read compares against what THIS ask was for, not the
       full field. A horse-only board now climbs one ladder rung at a time, so
       its ask is paid+1 and a board that reached it is satisfied even though
       seats remain. A person's board still asks for the whole field. */
    expect(topUp).toContain('if (fresh !== undefined && fresh >= ask) shortfall = 0;');
  });
});

describe('2. the held-empty hold is the human window', () => {
  const TABLE = 'bbbbbbbb-0000-4000-8000-000000000002';
  let svc: TournamentRecurringService;
  let pick: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 11, 18, 0, 0));
    rpcMock.mockReset();
    rpcMock.mockImplementation(async (name: string) => {
      if (name === 'fn_tournament_primary_table') return { data: TABLE, error: null };
      return { data: { ok: true, seat_number: 1 }, error: null };
    });
    svc = new TournamentRecurringService();
    // No game in this file holds a seat for an invited friend (privateGameHolds.ts).
    vi.spyOn(svc.privateGameHolds, 'snapshot').mockResolvedValue(new Map());
    pick = vi
      .spyOn(svc as unknown as { pickFreeHorses: () => Promise<string[]> }, 'pickFreeHorses')
      .mockResolvedValue(['h1', 'h2', 'h3']);
    vi.spyOn(
      svc as unknown as { unseatedRegistrantHorses: () => Promise<string[]> },
      'unseatedRegistrantHorses'
    ).mockResolvedValue([]);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  function emptyBoard(startTime: string): void {
    tableResults = {
      tournaments: {
        data: {
          variant: 'spin',
          format_contract: 'spin-v1',
          max_players: 3,
          club_id: 'club',
          start_time: startTime,
        },
        error: null,
      },
      table_seats: { data: [], error: null },
      tables: { data: { max_players: 3 }, error: null },
    };
  }

  it('a held board is left empty while its window is open', async () => {
    const id = idWithHold(3, true, Date.now());
    emptyBoard(new Date(Date.now() + 120_000).toISOString());
    expect(await svc.topUpWithHorses(id, 3)).toBe(0);
    expect(pick).not.toHaveBeenCalled();
  });

  it('a held board fills like any other once its window has closed', async () => {
    const id = idWithHold(3, true, Date.now());
    emptyBoard(new Date(Date.now() - 1_000).toISOString());
    expect(await svc.topUpWithHorses(id, 3)).toBe(3);
    expect(pick).toHaveBeenCalledTimes(1);
  });

  it('a board that did not roll held fills inside its window too (the gate is only the hold)', async () => {
    const id = idWithHold(3, false, Date.now());
    emptyBoard(new Date(Date.now() + 120_000).toISOString());
    expect(await svc.topUpWithHorses(id, 3)).toBe(3);
  });

  it('the source keeps the hold to a board with nobody in it, inside the window', () => {
    const top = method(SRC, 'async topUpWithHorses(');
    const gate = top.lastIndexOf('seatFirstHeldEmpty(');
    const before = top.slice(gate - 200, gate);
    expect(before).toMatch(/liveCount === 0 &&/);
    expect(before).toMatch(/humanWindowOpen &&/);
    expect(top).toContain('heldStartMs > Date.now()');
  });
});

describe('3. a club board opens with its own members', () => {
  it('seedOpenSeatTable no longer gates the opening horses on the house board', () => {
    const body = method(SRC, 'private async seedOpenSeatTable(');
    expect(body).not.toContain('isHouseBoard');
    // 2026-11-09: `|| reopening` follows on the next line (anEmptyBoardIsNotOneOfTheEleven).
    expect(body).toMatch(/const opening =\s*!seatFirstHeldEmpty\(tournament\.id, seats\)/);
    // The pool is what scopes the club: the tournament id reaches the picker.
    expect(body).toContain('this.pickFreeHorses(opening, false, tournament.id)');
  });
});

describe('4. the ramp queue independently shuffles per event', () => {
  const horses = Array.from({ length: 300 }, (_, i) => ({ id: `horse-${i}` }));
  it('events ramped in the same hour do not all start at the same horse', () => {
    const starts = new Set<string>();
    for (let i = 0; i < 200; i++) {
      starts.add(orderHorseTournamentCandidates(horses, `event-${i}`, 0)[0].id);
    }
    expect(starts.size).toBeGreaterThan(100);
  });
  it('is stable within an hour and moves between hours', () => {
    expect(orderHorseTournamentCandidates(horses, 'event', 5)).toEqual(
      orderHorseTournamentCandidates(horses, 'event', 5)
    );
    const starts = new Set<string>();
    for (let hour = 0; hour < 24; hour++)
      starts.add(orderHorseTournamentCandidates(horses, 'event', hour)[0].id);
    expect(starts.size).toBeGreaterThan(12);
  });
  it('never invents or loses a candidate', () => {
    expect(orderHorseTournamentCandidates([], 'event', 3)).toEqual([]);
    for (let n = 1; n < 20; n++) {
      const pool = horses.slice(0, n);
      expect(
        orderHorseTournamentCandidates(pool, 'event', 7)
          .map((h) => h.id)
          .sort()
      ).toEqual(pool.map((h) => h.id).sort());
    }
  });
  it('registerHorses uses the event shuffle for both ticket and wallet queues', () => {
    const body = method(SRC, 'private async registerHorses(');
    expect(body).toContain('orderHorseTournamentCandidates(ticketPool, tournamentId, hour)');
    expect(body).toContain('orderHorseTournamentCandidates(walletPool, tournamentId, hour)');
    expect(body).not.toContain('rampQueueRotation(');
  });
});

describe('5. the bankroll gate reads the wallet the database debits', () => {
  it('reads the exact paying wallet through the ordinary resolver snapshot', () => {
    const body = method(SRC, 'private async registerHorses(');
    expect(body).toContain("select('club_id, union_id, buy_in_amount, buy_in_fee')");
    expect(body).toContain("supabase.rpc('fn_ca_horse_tournament_bankrolls', {");
    expect(body).toContain('p_tournament_id: tournamentId');
    expect(body).toContain('p_horse_ids: batch');
    expect(body).toContain('rolls.set(r.user_id, v);');
    expect(body).not.toContain('Math.min(prev, v)');
    expect(body).toMatch(/if \(roll === undefined\) return true;/);
    expect(body).toMatch(/if \(rollPage\.complete\) \{/);
  });

  it('does not treat a null paying balance as a known zero', () => {
    const body = method(SRC, 'private async registerHorses(');
    expect(body).toContain('if (r.chip_balance === null) continue;');
  });
});
