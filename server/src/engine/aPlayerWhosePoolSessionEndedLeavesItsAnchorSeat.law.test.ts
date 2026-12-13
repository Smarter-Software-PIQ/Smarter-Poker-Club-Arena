/**
 * A PLAYER WHOSE LIGHTNING POOL SESSION ENDED LEAVES THEIR ANCHOR SEAT (2026-10-24).
 *
 * CLAUDE.md 10.5: a horse is a player, so this is ONE rule for every player.
 * The disconnect reaper closes a pool session and never stands the anchor
 * seat up. Measured on "FLH 0.25/0.50 Lightning Games", 2026-10-24: two
 * horses' sessions closed 'disconnect_expired' at 15:52:50 UTC while both kept
 * funded anchor seats (38.74 and 51.77), and eight hours later nothing had
 * re-entered or cashed out either one. PR #7973 stood the horses up; a PERSON
 * in the same place kept the seat and chips for as long as the Cluster stayed
 * Lightning, because the rule carried an is_horse condition. Dan (2026-10-24)
 * approved the same treatment for everyone: the person's own Leave/cash-out
 * into their club wallet, with its receipt, by the same two-looks rule.
 *
 * Pinned here:
 *   - the parked pass runs the hook after the busted-horse recovery and
 *     before the halt acknowledgement;
 *   - the player leaves through the ordinary Leave door (`leaveTable`,
 *     scoped to the occupancy), never a hand-stamped row or a forced exit;
 *   - the rule has no horse condition: a person and a horse are stood up by
 *     the same code on the same evidence;
 *   - only on a SECOND observation of the same ended occupancy, at least the
 *     confirm window later;
 *   - nothing is done when the pool cannot be read, during the freeze, for a
 *     player sitting out, already leaving, in a live hand or at zero (the bust
 *     recovery owns that seat), or for a seat whose session is still open;
 *   - the read answers only sessions THIS occupancy entered from THIS seat,
 *     only for a Cluster that is Lightning now, and never a player who plays
 *     on from another seat.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  ended: vi.fn(),
  frozen: vi.fn(() => false),
  evaluate: vi.fn(async () => [] as unknown[]),
  blindOff: vi.fn(async () => true),
  cashoutVoluntary: vi.fn(),
}));
vi.mock('../services/supabase/lightningAnchor.js', async (original) => ({
  ...(await original<typeof import('../services/supabase/lightningAnchor.js')>()),
  lightningSeatsWhosePoolSessionEnded: (...args: unknown[]) => mocks.ended(...args),
}));
vi.mock('../services/supabase/cashSessions.js', async (original) => ({
  ...(await original<typeof import('../services/supabase/cashSessions.js')>()),
  evaluateCashSessions: (...args: unknown[]) => mocks.evaluate(...(args as [])),
  setCashSessionBlindOff: (...args: unknown[]) => mocks.blindOff(...(args as [])),
  atomicCashoutVoluntary: (...args: unknown[]) => mocks.cashoutVoluntary(...(args as [])),
}));
vi.mock('../services/supabase.js', async (original) => ({
  ...(await original<typeof import('../services/supabase.js')>()),
  atomicCashoutVoluntary: (...args: unknown[]) => mocks.cashoutVoluntary(...(args as [])),
}));
vi.mock('../maintenance/freezeState.js', async (original) => ({
  ...(await original<typeof import('../maintenance/freezeState.js')>()),
  isMaintenanceFrozen: () => mocks.frozen(),
}));

const { ServerTableEngine } = await import('./ServerTableEngine.js');
const { ServerTableEngineDealing } = await import('./ServerTableEngineDealing.js');
const { deadlineScheduler } = await import('./DeadlineScheduler.js');

const table = '70000000-0000-4000-8000-0000000000b1';
const cluster = '5be919f7-d306-4349-a514-22b88b18f98e';
const horseId = '0f14f372-0c43-47ff-9257-1324a7e94488';
const seatId = 'd0b4cbf1-94b1-47a9-b04b-c8ef7d2cec5a';
const occupancy = '70000000-0000-4000-8000-0000000000b3';
const SRC = (f: string) => readFileSync(join(process.cwd(), 'src', 'engine', f), 'utf8');
const CHECK = ServerTableEngineDealing.POOL_ENDED_CHECK_MS;

let clock = 1_800_000_000_000;
beforeEach(() => {
  clock = 1_800_000_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  mocks.cashoutVoluntary.mockResolvedValue({ ok: true, stack: 38.74 });
});
afterEach(() => {
  deadlineScheduler.cancelAll(table);
  vi.restoreAllMocks();
  mocks.ended.mockReset();
  mocks.frozen.mockImplementation(() => false);
  mocks.evaluate.mockReset().mockResolvedValue([]);
  mocks.blindOff.mockReset().mockResolvedValue(true);
  mocks.cashoutVoluntary.mockReset();
});

const personId = '1a2b3c4d-0000-4000-8000-0000000000c1';

function parkedAnchor(overrides: Record<string, unknown> = {}) {
  const e = new ServerTableEngine(table) as any;
  e.tableInfo = {
    id: table,
    club_id: 'club',
    small_blind: 0.25,
    big_blind: 0.5,
    game_type: 'cash',
    cluster_id: cluster,
  };
  e.seatedPlayers = [
    {
      user_id: horseId,
      seat_id: seatId,
      seat_joined_at: '2026-10-24T14:36:24.652981+00:00',
      occupancy_id: occupancy,
      username: 'horse',
      stack: 38.74,
      seat_number: 3,
      is_horse: true,
      ...overrides,
    },
  ];
  e.isTournamentTable = () => false;
  e.lifecycleCanMutate = () => true;
  e.hub = { emitEvent: vi.fn(), publish: vi.fn() };
  e.broadcastCurrentState = vi.fn(async () => undefined);
  // Real leaveTable runs end-to-end; spy observes calls without stubbing.
  vi.spyOn(e, 'leaveTable');
  return e;
}

describe('a player whose Lightning pool session ended leaves their anchor seat', () => {
  it('the parked pass runs the hook, and the override uses the Leave door', () => {
    const base = SRC('ServerTableEngineBase.ts');
    const pass = base.slice(
      base.indexOf('protected async passWhileDealingHalted('),
      base.indexOf('protected async completeQueuedLeavesWhileHalted(')
    );
    const busted = pass.indexOf('await this.recoverBustedHorsesWhileHalted();');
    const ended = pass.indexOf('await this.standUpPlayersWhosePoolSessionEnded();');
    const ack = pass.indexOf('await this.observeDealingHalt();');
    expect(busted).toBeGreaterThan(-1);
    expect(ended).toBeGreaterThan(busted);
    expect(ack).toBeGreaterThan(ended);

    const dealing = SRC('ServerTableEngineDealing.ts');
    const override = dealing.slice(
      dealing.indexOf('protected override async standUpPlayersWhosePoolSessionEnded(')
    );
    expect(override.length).toBeGreaterThan(0);
    const body = override.slice(0, override.indexOf('\n  }\n') + 4);
    expect(body).toMatch(/await this\.leaveTable\(player\.user_id, \{/);
    expect(body).toMatch(/confirmHandCount:\s*true/);
    // One rule for every player (10.5): no horse condition anywhere in it.
    expect(body).not.toMatch(/is_?[Hh]orse/);
    expect(override).toMatch(/lightningSeatsWhosePoolSessionEnded\(/);
    expect(override).toMatch(/isMaintenanceFrozen\(\)/);
    // A person's door: no forced exit, no hand-stamped seat row, no direct cash-out.
    expect(override).not.toMatch(/forced:\s*true/);
    expect(override).not.toMatch(/markSeatAsLeft\(|atomicCashout\(|releaseBustedSeat\(/);
  });

  it('a stranded horse leaves through leaveTable on the second observation', async () => {
    const e = parkedAnchor();
    mocks.ended.mockResolvedValue(new Map([[seatId, 'disconnect_expired']]));
    await e.standUpPlayersWhosePoolSessionEnded();
    expect(mocks.ended).toHaveBeenCalledWith(cluster, [
      { seatId, userId: horseId, joinedAt: '2026-10-24T14:36:24.652981+00:00' },
    ]);
    expect(e.leaveTable).not.toHaveBeenCalled(); // first sight only

    clock += CHECK - 1;
    await e.standUpPlayersWhosePoolSessionEnded();
    expect(mocks.ended).toHaveBeenCalledTimes(1); // asked at most once per window

    clock += 1;
    await e.standUpPlayersWhosePoolSessionEnded();
    expect(e.leaveTable).toHaveBeenCalledTimes(1);
    expect(e.leaveTable).toHaveBeenCalledWith(horseId, {
      occupancyId: occupancy,
      seatNumber: 3,
      confirmHandCount: true,
    });
  });

  it('a stranded PERSON leaves by exactly the same rule, on exactly the same evidence', async () => {
    const e = parkedAnchor({ user_id: personId, is_horse: false, username: 'person' });
    mocks.ended.mockResolvedValue(new Map([[seatId, 'disconnect_expired']]));
    await e.standUpPlayersWhosePoolSessionEnded();
    expect(mocks.ended).toHaveBeenCalledWith(cluster, [
      { seatId, userId: personId, joinedAt: '2026-10-24T14:36:24.652981+00:00' },
    ]);
    expect(e.leaveTable).not.toHaveBeenCalled(); // first sight only
    clock += CHECK;
    await e.standUpPlayersWhosePoolSessionEnded();
    expect(e.leaveTable).toHaveBeenCalledTimes(1);
    // Their own ordinary Leave: occupancy-scoped, non-interactive confirmation, never forced.
    expect(e.leaveTable).toHaveBeenCalledWith(personId, {
      occupancyId: occupancy,
      seatNumber: 3,
      confirmHandCount: true,
    });
  });

  it('a player in a live hand is not asked, and one dealt in between the looks stays', async () => {
    const e = parkedAnchor({ user_id: personId, is_horse: false });
    e.handController = { getState: () => ({ players: [{ user_id: personId }] }) };
    mocks.ended.mockResolvedValue(new Map([[seatId, 'disconnect_expired']]));
    await e.standUpPlayersWhosePoolSessionEnded();
    expect(mocks.ended).not.toHaveBeenCalled();

    const f = parkedAnchor({ user_id: personId, is_horse: false });
    await f.standUpPlayersWhosePoolSessionEnded();
    clock += CHECK;
    let reads = 0;
    f.handController = {
      getState: () => (reads++ > 0 ? { players: [{ user_id: personId }] } : { players: [] }),
    };
    await f.standUpPlayersWhosePoolSessionEnded();
    expect(f.leaveTable).not.toHaveBeenCalled();
  });

  it('a session that re-opened between the two looks is left alone', async () => {
    const e = parkedAnchor();
    mocks.ended.mockResolvedValueOnce(new Map([[seatId, 'disconnect_expired']]));
    await e.standUpPlayersWhosePoolSessionEnded();
    clock += CHECK;
    mocks.ended.mockResolvedValueOnce(new Map());
    await e.standUpPlayersWhosePoolSessionEnded();
    clock += CHECK;
    mocks.ended.mockResolvedValueOnce(new Map([[seatId, 'disconnect_expired']]));
    await e.standUpPlayersWhosePoolSessionEnded();
    // The clock restarted at the third look: still only one sighting.
    expect(e.leaveTable).not.toHaveBeenCalled();
  });

  it('an unreadable pool stands nobody up', async () => {
    const e = parkedAnchor();
    mocks.ended.mockRejectedValue(new Error('lightning_pool_session read failed'));
    await e.standUpPlayersWhosePoolSessionEnded();
    clock += CHECK;
    await e.standUpPlayersWhosePoolSessionEnded();
    expect(e.leaveTable).not.toHaveBeenCalled();
  });

  it('the freeze stands nobody up', async () => {
    const e = parkedAnchor();
    mocks.frozen.mockImplementation(() => true);
    mocks.ended.mockResolvedValue(new Map([[seatId, 'disconnect_expired']]));
    await e.standUpPlayersWhosePoolSessionEnded();
    clock += CHECK;
    await e.standUpPlayersWhosePoolSessionEnded();
    expect(mocks.ended).not.toHaveBeenCalled();
    expect(e.leaveTable).not.toHaveBeenCalled();
  });

  it.each([
    ['already leaving', { leave_pending: true }],
    ['already leaving, a person', { leave_pending: true, is_horse: false, user_id: personId }],
  ])('a player %s is not asked', async (_label, overrides) => {
    const e = parkedAnchor(overrides);
    mocks.ended.mockResolvedValue(new Map([[seatId, 'disconnect_expired']]));
    await e.standUpPlayersWhosePoolSessionEnded();
    clock += CHECK;
    await e.standUpPlayersWhosePoolSessionEnded();
    expect(mocks.ended).not.toHaveBeenCalled();
    expect(e.leaveTable).not.toHaveBeenCalled();
  });

  it.each([
    ['sitting out horse with confirmed ended pool session', { is_sitting_out: true }, horseId],
    [
      'sitting out human with confirmed ended pool session',
      { is_sitting_out: true, is_horse: false, user_id: personId },
      personId,
    ],
    ['0-stack horse with confirmed ended pool session', { stack: 0 }, horseId],
    [
      '0-stack human with confirmed ended pool session',
      { stack: 0, is_horse: false, user_id: personId },
      personId,
    ],
  ])(
    'a %s stands up cleanly via leaveTable (ordinary breaks keep an open pool session and are not returned by ended)',
    async (_label, overrides, expectedUser) => {
      const e = parkedAnchor(overrides);
      mocks.ended.mockResolvedValue(new Map([[seatId, 'rg_limit']]));
      await e.standUpPlayersWhosePoolSessionEnded();
      expect(e.leaveTable).not.toHaveBeenCalled(); // first sighting only
      clock += CHECK;
      await e.standUpPlayersWhosePoolSessionEnded();
      expect(e.leaveTable).toHaveBeenCalledTimes(1);
      expect(e.leaveTable).toHaveBeenCalledWith(expectedUser, {
        occupancyId: occupancy,
        seatNumber: 3,
        confirmHandCount: true,
      });
    }
  );

  it('a transient leave refusal keeps the player seated and it asks again', async () => {
    const e = parkedAnchor();
    mocks.cashoutVoluntary.mockResolvedValue({ ok: false, code: 'ERROR' });
    mocks.ended.mockResolvedValue(new Map([[seatId, 'disconnect_expired']]));
    await e.standUpPlayersWhosePoolSessionEnded();
    clock += CHECK;
    await e.standUpPlayersWhosePoolSessionEnded();
    clock += CHECK;
    await e.standUpPlayersWhosePoolSessionEnded();
    expect(e.leaveTable).toHaveBeenCalledTimes(2);
    expect(e.seatedPlayers).toHaveLength(1);
  });

  it.each([
    ['human (solrac719 shape)', { user_id: personId, is_horse: false, username: 'solrac719' }],
    ['horse twin', { user_id: horseId, is_horse: true, username: 'horse' }],
  ])(
    'an ended pool session owing Hit-and-Run hands enters blind-off through real leaveTable (%s)',
    async (_label, overrides) => {
      const e = new ServerTableEngine(table) as any;
      e.tableInfo = {
        id: table,
        club_id: 'club',
        small_blind: 0.25,
        big_blind: 0.5,
        game_variant: 'plo4',
        game_type: 'cash',
        cluster_id: cluster,
      };
      e.dealingHaltLock = true;
      e.dealingHaltReason = 'lightning';
      e.seatedPlayers = [
        {
          user_id: overrides.user_id,
          seat_id: seatId,
          seat_joined_at: '2026-12-12T01:58:35.369166+00:00',
          occupancy_id: occupancy,
          username: overrides.username,
          stack: 74.86,
          seat_number: 1,
          is_horse: overrides.is_horse,
        },
      ];
      e.isTournamentTable = () => false;
      e.lifecycleCanMutate = () => true;
      e.hub = { emitEvent: vi.fn(), publish: vi.fn() };
      e.broadcastCurrentState = vi.fn(async () => undefined);
      mocks.evaluate.mockResolvedValue([
        {
          user_id: overrides.user_id,
          baseline: 60,
          stack: 74.86,
          stay_remaining_ms: 0,
          stay_running: false,
          stay_last_tick_at: new Date(clock).toISOString(),
          stay_clock_ms: 0,
          leave_locked: true,
          hands_required: 10,
          hands_played: 0,
          hands_remaining: 10,
          hit_run_completed: false,
          blind_off: false,
        },
      ]);
      mocks.ended.mockResolvedValue(new Map([[seatId, 'disconnect_expired']]));

      await e.standUpPlayersWhosePoolSessionEnded();
      expect(mocks.blindOff).not.toHaveBeenCalled();

      clock += CHECK;
      await e.standUpPlayersWhosePoolSessionEnded();

      // Must enter blind-off instead of failing LEAVE_LOCKED (needs_confirmation) in an infinite loop.
      expect(e.leaveHeldByClock.get(overrides.user_id)).toBe(occupancy);
      expect(mocks.blindOff).toHaveBeenCalledWith(table, overrides.user_id, true);
      expect(mocks.cashoutVoluntary).not.toHaveBeenCalled();
      expect(e.hub.emitEvent).toHaveBeenCalledWith(
        table,
        expect.objectContaining({
          type: 'leave_blind_off',
          user_id: overrides.user_id,
          hands_remaining: 10,
        })
      );
      expect(e.poolEndedSince.has(occupancy)).toBe(false);
    }
  );
});

describe('the read: which seats lost their pool session', () => {
  async function readWith(rows: {
    game: Record<string, unknown> | null;
    open: Array<Record<string, unknown>>;
    closed: Array<Record<string, unknown>>;
    fail?: 'open' | 'closed';
  }) {
    vi.resetModules();
    const calls: string[] = [];
    vi.doMock('../services/supabase/client.js', () => ({
      supabase: {
        from: (name: string) => {
          const filters: Array<[string, unknown]> = [];
          const chain: any = {
            select: () => chain,
            eq: (k: string, v: unknown) => (filters.push([k, v]), chain),
            in: (k: string, v: unknown) => (filters.push([k, v]), chain),
            is: (k: string, v: unknown) => (filters.push(['is:' + k, v]), chain),
            not: (k: string) => (filters.push(['not:' + k, null]), chain),
            maybeSingle: async () => ({ data: rows.game, error: null }),
            then: (resolve: (v: unknown) => unknown) => {
              const closedRead = filters.some(([k]) => k === 'not:exited_at');
              calls.push(closedRead ? 'closed' : 'open');
              const failing = rows.fail === (closedRead ? 'closed' : 'open');
              return Promise.resolve(
                failing
                  ? { data: null, error: { message: 'boom' } }
                  : { data: closedRead ? rows.closed : rows.open, error: null }
              ).then(resolve);
            },
          };
          calls.push(name);
          return chain;
        },
      },
    }));
    const mod = await vi.importActual<typeof import('../services/supabase/lightningAnchor.js')>(
      '../services/supabase/lightningAnchor.js'
    );
    return { read: mod.lightningSeatsWhosePoolSessionEnded, calls };
  }
  const occ = { seatId, userId: horseId, joinedAt: '2026-10-24T14:36:24.652981+00:00' };
  const lightning = { cluster_mode: 'lightning', lightning_enabled: true };
  const closedHere = {
    player_id: horseId,
    anchor_seat_id: seatId,
    entered_at: '2026-10-24T14:36:24.824804+00:00',
    exit_reason: 'disconnect_expired',
  };

  afterEach(() => {
    vi.doUnmock('../services/supabase/client.js');
    vi.resetModules();
  });

  it('answers the stranded seat with its exit reason', async () => {
    const { read } = await readWith({ game: lightning, open: [], closed: [closedHere] });
    expect(await read(cluster, [occ])).toEqual(new Map([[seatId, 'disconnect_expired']]));
  });

  it('a player with an open session anywhere in the Cluster is not stranded', async () => {
    const { read } = await readWith({
      game: lightning,
      open: [{ player_id: horseId }],
      closed: [closedHere],
    });
    expect((await read(cluster, [occ])).size).toBe(0);
  });

  it('a session a previous occupancy entered from the same seat row does not count', async () => {
    const { read } = await readWith({
      game: lightning,
      open: [],
      closed: [{ ...closedHere, entered_at: '2026-10-24T11:00:00+00:00' }],
    });
    expect((await read(cluster, [occ])).size).toBe(0);
  });

  it.each([
    ['must_move', { cluster_mode: 'must_move', lightning_enabled: true }],
    ['frozen', { cluster_mode: 'frozen', lightning_enabled: true }],
    ['lightning switched off', { cluster_mode: 'lightning', lightning_enabled: false }],
  ])('a Cluster that is %s answers nothing', async (_label, game) => {
    const { read, calls } = await readWith({ game, open: [], closed: [closedHere] });
    expect((await read(cluster, [occ])).size).toBe(0);
    expect(calls).toEqual(['cash_games']);
  });

  it('a failed pool read throws rather than answering empty', async () => {
    const a = await readWith({ game: lightning, open: [], closed: [closedHere], fail: 'open' });
    await expect(a.read(cluster, [occ])).rejects.toThrow(/lightning_pool_session read failed/);
    const b = await readWith({ game: lightning, open: [], closed: [closedHere], fail: 'closed' });
    await expect(b.read(cluster, [occ])).rejects.toThrow(/lightning_pool_session read failed/);
  });

  it.each(['lightning_off', 'lightning_drained', 'cluster_unfrozen', 'cluster_reverted'])(
    'cluster-level mode exit (%s) in current or prior epoch NEVER returns the seat for stand-up',
    async (exitReason) => {
      const gameWithEpoch = {
        cluster_mode: 'lightning',
        lightning_enabled: true,
        cluster_epoch: 5,
      };
      const { read } = await readWith({
        game: gameWithEpoch,
        open: [],
        closed: [
          { ...closedHere, exit_reason: exitReason, cluster_epoch: 4 },
          { ...closedHere, exit_reason: exitReason, cluster_epoch: 5 },
        ],
      });
      expect((await read(cluster, [occ])).size).toBe(0);
    }
  );

  it('a closed session from a prior cluster_epoch NEVER stands up a seat in a later epoch', async () => {
    const gameWithEpoch = { cluster_mode: 'lightning', lightning_enabled: true, cluster_epoch: 5 };
    const { read } = await readWith({
      game: gameWithEpoch,
      open: [],
      closed: [{ ...closedHere, exit_reason: 'disconnect_expired', cluster_epoch: 4 }],
    });
    expect((await read(cluster, [occ])).size).toBe(0);
  });

  it.each(['rg_limit', 'restricted', 'disconnect_expired', 'stop_playing'])(
    'a current-epoch %s exit IS returned cleanly so sat-out and 0-stack seats stand up',
    async (exitReason) => {
      const gameWithEpoch = {
        cluster_mode: 'lightning',
        lightning_enabled: true,
        cluster_epoch: 5,
      };
      const { read } = await readWith({
        game: gameWithEpoch,
        open: [],
        closed: [
          // Prior-epoch mode exit is ignored; current-epoch player exit wins.
          { ...closedHere, exit_reason: 'lightning_off', cluster_epoch: 4 },
          {
            ...closedHere,
            entered_at: '2026-10-24T14:37:00.000000+00:00',
            exit_reason: exitReason,
            cluster_epoch: 5,
          },
        ],
      });
      expect(await read(cluster, [occ])).toEqual(new Map([[seatId, exitReason]]));
    }
  );

  it('lightningAnchor.ts selects cluster_epoch on both cash_games and lightning_pool_session', () => {
    const anchorSrc = readFileSync(
      join(process.cwd(), 'src', 'services', 'supabase', 'lightningAnchor.ts'),
      'utf8'
    );
    const fnBody = anchorSrc.slice(
      anchorSrc.indexOf('export async function lightningSeatsWhosePoolSessionEnded('),
      anchorSrc.indexOf('export async function lightningStampedPoolSessions(')
    );
    expect(fnBody).toContain("'cluster_mode, lightning_enabled, cluster_epoch'");
    expect(fnBody).toContain("'player_id, anchor_seat_id, entered_at, exit_reason, cluster_epoch'");
  });
});
