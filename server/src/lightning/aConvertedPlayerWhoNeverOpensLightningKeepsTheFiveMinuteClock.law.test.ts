/**
 * LAW: A CONVERTED PLAYER WHO NEVER OPENS LIGHTNING KEEPS THE FIVE-MINUTE CLOCK
 * (2026-12-18).
 *
 * The owner's rule: a player may be away for at most five minutes before
 * being removed from the table (DisconnectEngine.SITOUT_MAX_MS).
 *
 * Production, 2026-12-17: a person seated in a MUST MOVE cash game was
 * converted into the Lightning pool at 20:59:36 Chicago. Their browser stayed
 * on the anchor table socket and never opened the Lightning room. Matching
 * withheld them every pass (present in the room, 2026-10-26) and the presence
 * door refused to report them disconnected while the anchor socket was live,
 * so nothing started the reaper's clock: 46 minutes, 0 hands, removed only
 * after the anchor socket dropped at 21:42:52. On 2026-12-11 another person
 * sat about two hours the same way. This is the server half of that incident
 * (the client half, the tab that did not follow its seat, was PR #13647).
 *
 * Pinned here:
 *   - the grace is derived: grace + the default disconnect timeout is exactly
 *     the five-minute rule, and the default is the one the SQL answers;
 *   - one rule for every player (CLAUDE.md 10.5): the clock, the registry
 *     methods and the engine driver read no horse identity;
 *   - the driver is on the live path: the dealing loop's halt gate runs
 *     passWhileDealingHalted, which runs the driver every parked pass, and
 *     GameServer wires the port to the registry;
 *   - behaviour, end to end on a parked anchor engine with the real registry
 *     and reporter: nothing before the grace, one report at it, nothing for a
 *     horse, a quarantined seat, a seat on the sit-out clock, a conversion, a
 *     freeze (which restarts the clock), an unreadable pool or a session that
 *     is not open and unstamped.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  unstamped: vi.fn(),
  frozen: vi.fn(() => false),
}));
vi.mock('../services/supabase/lightningAnchor.js', async (original) => ({
  ...(await original<typeof import('../services/supabase/lightningAnchor.js')>()),
  lightningUnstampedPoolSessions: (...args: unknown[]) => mocks.unstamped(...args),
}));
vi.mock('../maintenance/freezeState.js', async (original) => ({
  ...(await original<typeof import('../maintenance/freezeState.js')>()),
  isMaintenanceFrozen: () => mocks.frozen(),
}));

const { ServerTableEngine } = await import('../engine/ServerTableEngine.js');
const { ServerTableEngineDealing } = await import('../engine/ServerTableEngineDealing.js');
const { DisconnectEngine } = await import('../engine/DisconnectEngine.js');
const { deadlineScheduler } = await import('../engine/DeadlineScheduler.js');
const { LightningRegistry } = await import('./LightningRegistry.js');
const { LightningPresenceReporter } = await import('./LightningPresenceReporter.js');
const { setLightningAnchorAbsenceSink, observeLightningAnchorOnlyPlayer } =
  await import('./LightningEngineInputDevice.js');
const {
  LIGHTNING_ANCHOR_ONLY_GRACE_MS,
  LIGHTNING_DEFAULT_DISCONNECT_TIMEOUT_MS,
  lightningAnchorOnlyGraceMs,
} = await import('./LightningAnchorOnlyClock.js');

const TABLE = '70000000-0000-4000-8000-0000000000f1';
const CLUSTER = '705270cd-03c2-40d9-8749-038f741a295d';
const PERSON = 'eb0897c6-837b-438f-99ff-6ec6c1ad8347';
const HORSE = '0f14f372-0c43-47ff-9257-1324a7e94489';
const ROOM_PERSON = 'b38abaca-0fb5-4b5a-8edb-25d3271081be';
const ROOM_HORSE = 'b38abaca-0fb5-4b5a-8edb-25d3271081bf';
const OCC_PERSON = '25df32fe-ada2-4b2c-bb1b-d622ceb2b8eb';
const OCC_HORSE = '25df32fe-ada2-4b2c-bb1b-d622ceb2b8ec';
const HALT = '2026-12-18T02:59:36.000Z';
const SRC = (f: string) => readFileSync(join(process.cwd(), 'src', f), 'utf8');
const CHECK = ServerTableEngineDealing.ENGINE_PRESENCE_CHECK_MS;
const GRACE = LIGHTNING_ANCHOR_ONLY_GRACE_MS;

let clock = 1_800_000_000_000;
beforeEach(() => {
  clock = 1_800_000_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
});
afterEach(() => {
  deadlineScheduler.cancelAll(TABLE);
  setLightningAnchorAbsenceSink(null);
  vi.restoreAllMocks();
  mocks.unstamped.mockReset();
  mocks.frozen.mockImplementation(() => false);
});

function parkedAnchor(
  players: Array<Record<string, unknown>>,
  opts: { observerCluster?: string | null } = {}
) {
  const e = new ServerTableEngine(TABLE) as any;
  e.tableInfo = {
    id: TABLE,
    club_id: 'club',
    big_blind: 0.5,
    cluster_id: CLUSTER,
    dealing_halted_reason: 'lightning',
  };
  e.dealingHaltedAt = HALT;
  e.dealingHaltObservedFor = opts.observerCluster === null ? null : HALT;
  e.dealingHaltLock = true;
  e.dealingHaltReason = 'lightning';
  e.clusterLightningEnabled = true;
  e.seatedPlayers = players;
  e.isTournamentTable = () => false;
  e.lifecycleCanMutate = () => true;
  return e;
}

const personSeat = (over: Record<string, unknown> = {}) => ({
  user_id: PERSON,
  username: 'converted',
  stack: 208.75,
  seat_number: 1,
  occupancy_id: OCC_PERSON,
  is_horse: false,
  is_sitting_out: false,
  leave_pending: false,
  ...over,
});
const horseSeat = () => ({
  user_id: HORSE,
  username: 'horse1',
  stack: 50,
  seat_number: 2,
  occupancy_id: OCC_HORSE,
  is_horse: true,
  is_sitting_out: false,
  leave_pending: false,
});

/** A parked anchor, the real registry (its clock on the test clock) and the real port. */
function world(players: Array<Record<string, unknown>>, opts: { observerCluster?: null } = {}) {
  const e = parkedAnchor(players, opts);
  const report = { disconnected: vi.fn(), reconnected: vi.fn() };
  const registry = new LightningRegistry({
    presenceReport: report,
    viewAccess: async () => true,
    roomOwner: async () => ({ playerId: PERSON, clusterId: CLUSTER }),
    anchorPresence: () => [e.lightningPresenceReport()],
    now: () => clock,
  });
  setLightningAnchorAbsenceSink({
    isConnectedAnywhere: (c, p) => registry.isPlayerConnectedAnywhere(c, p),
    reportAbsent: (c, p) => registry.engineAnchorPlayerAbsent(c, p),
    observeAnchorOnly: (c, p) => registry.observeAnchorOnlyPlayer(c, p),
    clearAnchorOnly: (c, p, only) => registry.clearAnchorOnlyPlayer(c, p, only),
    restartAnchorOnlyClocks: () => registry.restartAnchorOnlyClocks(),
    reportAnchorOnlyOverdue: (c, p) => registry.reportAnchorOnlyPlayerOverdue(c, p),
  });
  /** The client's anchor socket (a person) or the engine's heartbeat (a horse) is live. */
  const live = (userId: string) => {
    e.disconnectEngine.registerPlayer(TABLE, userId);
    e.disconnectEngine.heartbeat(TABLE, userId);
  };
  /** Parked passes for `ms`, one per ENGINE_PRESENCE_CHECK_MS, every seat kept live. */
  const passFor = async (ms: number) => {
    for (let waited = 0; waited < ms; waited += CHECK) {
      clock += Math.min(CHECK, ms - waited);
      for (const p of e.seatedPlayers) live(p.user_id);
      await e.reportLightningPlayersConnectedOnlyAtTheirAnchor();
    }
  };
  for (const p of players) live(String(p.user_id));
  return { e, report, registry, live, passFor };
}

describe('the grace is the five-minute rule less the reaper timeout', () => {
  it('grace + default disconnect timeout = DisconnectEngine.SITOUT_MAX_MS', () => {
    expect(GRACE + LIGHTNING_DEFAULT_DISCONNECT_TIMEOUT_MS).toBe(DisconnectEngine.SITOUT_MAX_MS);
    expect(GRACE).toBe(lightningAnchorOnlyGraceMs(LIGHTNING_DEFAULT_DISCONNECT_TIMEOUT_MS));
    expect(GRACE).toBeGreaterThan(0);
    expect(DisconnectEngine.SITOUT_MAX_MS).toBe(5 * 60 * 1000);
  });

  it('the grace is derived in source, not a second number', () => {
    const src = SRC('lightning/LightningAnchorOnlyClock.ts');
    expect(src).toContain('Math.max(0, DisconnectEngine.SITOUT_MAX_MS - timeout)');
    expect(src).toContain(
      'export const LIGHTNING_ANCHOR_ONLY_GRACE_MS = lightningAnchorOnlyGraceMs();'
    );
    // Comments may say what it comes to; the code never states it.
    const code = src
      .split('\n')
      .filter((line) => !/^\s*(\/\*\*?|\*|\/\/)/.test(line))
      .join('\n');
    expect(code).not.toMatch(/120_?000/);
    expect(code).toContain('LIGHTNING_DEFAULT_DISCONNECT_TIMEOUT_MS = 180_000');
  });

  it('the default is the one fn_lightning_config answers in every migration that defines it', () => {
    const dir = join(process.cwd(), '..', 'supabase', 'migrations');
    const defaults: number[] = [];
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.sql')) continue;
      const sql = readFileSync(join(dir, f), 'utf8');
      for (const m of sql.matchAll(
        /fn_lightning_config_number\(\s*v_cfg\s*,\s*'disconnect_timeout_ms'\s*,\s*(\d+)/g
      ))
        defaults.push(Number(m[1]));
    }
    expect(defaults.length).toBeGreaterThan(0);
    expect([...new Set(defaults)]).toEqual([LIGHTNING_DEFAULT_DISCONNECT_TIMEOUT_MS]);
  });
});

describe('one rule for every player, and the driver is on the live path', () => {
  const dealing = SRC('engine/ServerTableEngineDealing.ts');
  const driverStart = dealing.indexOf(
    'protected override async reportLightningPlayersConnectedOnlyAtTheirAnchor('
  );
  const driver = dealing.slice(driverStart, dealing.indexOf('\n  }\n', driverStart) + 4);
  const registrySrc = SRC('lightning/LightningRegistry.ts');
  const registryRule = registrySrc.slice(
    registrySrc.indexOf('private hasLiveRoomSocket('),
    registrySrc.indexOf('private connectedAtAnchor(')
  );

  it('no horse identity is read by the clock, the registry rule or the engine driver', () => {
    expect(driverStart).toBeGreaterThan(-1);
    expect(driver.length).toBeGreaterThan(500);
    expect(registryRule.length).toBeGreaterThan(500);
    const identity = /is_?horse|isSeatedHorse|\.horse\b|HorseLogic/i;
    expect(SRC('lightning/LightningAnchorOnlyClock.ts')).not.toMatch(identity);
    expect(registryRule).not.toMatch(identity);
    expect(driver).not.toMatch(identity);
    // The snapshot field is computed from the reports' own input-device word.
    const presence = SRC('lightning/LightningPresence.ts');
    const snapshot = presence.slice(presence.indexOf('  snapshot(clusterId: string'));
    expect(snapshot).not.toMatch(identity);
  });

  it('the dealing loop runs the parked pass at both halt gates, and the parked pass runs the driver', () => {
    const base = SRC('engine/ServerTableEngineBase.ts');
    for (const loop of [base, dealing]) {
      const gate = loop.indexOf("this.setLoopPhase('cluster_dealing_halted');");
      expect(gate).toBeGreaterThan(-1);
      // Bounded by structure: the pass is awaited before the loop names any
      // other phase after the halt gate.
      const pass = loop.indexOf('await this.passWhileDealingHalted();', gate);
      expect(pass).toBeGreaterThan(gate);
      expect(loop.slice(gate + 1, pass)).not.toContain('this.setLoopPhase(');
    }
    const pass = base.slice(
      base.indexOf('protected async passWhileDealingHalted('),
      base.indexOf('protected async completeQueuedLeavesWhileHalted(')
    );
    const absence = pass.indexOf('await this.reportAbsentLightningPlayersWithoutSocket();');
    const anchorOnly = pass.indexOf(
      'await this.reportLightningPlayersConnectedOnlyAtTheirAnchor();'
    );
    const ended = pass.indexOf('await this.standUpPlayersWhosePoolSessionEnded();');
    expect(absence).toBeGreaterThan(-1);
    expect(anchorOnly).toBeGreaterThan(absence);
    expect(ended).toBeGreaterThan(anchorOnly);
    // The override delegates to the base pass first, so the driver is not skipped.
    const overrideStart = dealing.indexOf('protected override async passWhileDealingHalted(');
    expect(overrideStart).toBeGreaterThan(-1);
    const override = dealing.slice(overrideStart, dealing.indexOf('\n  }\n', overrideStart));
    expect(override).toContain('await super.passWhileDealingHalted();');
  });

  it('the driver observes, reads the pool, and reports through the registry port', () => {
    expect(driver).toContain('observeLightningAnchorOnlyPlayer(clusterId, p.user_id)');
    expect(driver).toContain('reportLightningAnchorOnlyPlayerOverdue(clusterId, current.user_id)');
    expect(driver).toContain('restartLightningAnchorOnlyClocks();');
    expect(driver).toContain('isMaintenanceFrozen()');
    expect(driver).toContain('this.lightningObserverCluster() !== clusterId');
    expect(registryRule).toContain(
      "this.reportPresence('disconnected', clusterId, playerId, true);"
    );
  });

  it('GameServer wires the port to the registry at boot and unwires it at shutdown', () => {
    const gs = SRC('GameServer.ts');
    expect(gs).toContain('this.lightningRooms.observeAnchorOnlyPlayer(clusterId, playerId)');
    expect(gs).toContain(
      'this.lightningRooms.clearAnchorOnlyPlayer(clusterId, playerId, onlyIfNoLongerAnchorOnly)'
    );
    expect(gs).toContain('this.lightningRooms.restartAnchorOnlyClocks()');
    expect(gs).toContain('this.lightningRooms.reportAnchorOnlyPlayerOverdue(clusterId, playerId)');
    expect(gs).toContain('setLightningAnchorAbsenceSink(null);');
  });
});

describe('behaviour on a parked Lightning anchor', () => {
  it('the incident: connected at the anchor, room never opened: nothing before the grace, one report at it', async () => {
    const rpc = vi.fn(async () => ({ data: { ok: true }, error: null }));
    const reporter = new LightningPresenceReporter({ rpc, debounceMs: 60_000, now: () => clock });
    const w = world([personSeat()]);
    w.report.disconnected.mockImplementation((c: string, p: string) => reporter.disconnected(c, p));
    mocks.unstamped.mockResolvedValue(new Map([[PERSON, ROOM_PERSON]]));

    await w.e.reportLightningPlayersConnectedOnlyAtTheirAnchor();
    await w.passFor(GRACE - CHECK);
    // Inside the grace: zero database reads, zero reports; the old door still holds.
    expect(mocks.unstamped).not.toHaveBeenCalled();
    expect(w.report.disconnected).not.toHaveBeenCalled();
    expect(w.registry.engineAnchorPlayerAbsent(CLUSTER, PERSON)).toBe(false);

    await w.passFor(CHECK);
    expect(mocks.unstamped).toHaveBeenCalledWith(CLUSTER, [PERSON]);
    expect(w.report.disconnected).toHaveBeenCalledTimes(1);
    expect(w.report.disconnected).toHaveBeenCalledWith(CLUSTER, PERSON);
    await reporter.flush(CLUSTER);
    expect(rpc).toHaveBeenCalledWith('fn_lightning_presence_report', {
      p_cluster_id: CLUSTER,
      p_disconnected: [PERSON],
      p_reconnected: [],
      p_now: expect.any(String),
    });
    // Stamped two minutes in, so the reaper's own timeout ends at the five-minute rule.
    expect(GRACE + LIGHTNING_DEFAULT_DISCONNECT_TIMEOUT_MS).toBe(DisconnectEngine.SITOUT_MAX_MS);

    // The database confirms: nothing more is said or read for this stretch.
    w.registry.notePresenceReportOutcome({
      clusterId: CLUSTER,
      disconnectedPlayerIds: [PERSON],
      reconnectedPlayerIds: [],
    });
    mocks.unstamped.mockClear();
    await w.passFor(GRACE * 3);
    expect(w.report.disconnected).toHaveBeenCalledTimes(1);
    expect(mocks.unstamped).not.toHaveBeenCalled();
    await reporter.stop();
  });

  it('opening the room before the grace: never reported; the room socket is the ordinary reconnect', async () => {
    const w = world([personSeat()]);
    mocks.unstamped.mockResolvedValue(new Map([[PERSON, ROOM_PERSON]]));
    await w.passFor(GRACE - CHECK);
    await w.registry.authorize(ROOM_PERSON, PERSON);
    w.registry.connect(ROOM_PERSON, PERSON);
    expect(w.report.reconnected).toHaveBeenCalledWith(CLUSTER, PERSON);
    await w.passFor(GRACE * 3);
    expect(w.report.disconnected).not.toHaveBeenCalled();
    expect(mocks.unstamped).not.toHaveBeenCalled();
  });

  it('CLAUDE.md 10.5 twin: a heartbeating horse seat (its input device is this engine) is never stamped', async () => {
    const w = world([horseSeat()]);
    mocks.unstamped.mockResolvedValue(new Map([[HORSE, ROOM_HORSE]]));
    await w.passFor(GRACE * 4);
    expect(mocks.unstamped).not.toHaveBeenCalled();
    expect(w.report.disconnected).not.toHaveBeenCalled();
    expect(w.registry.isPlayerAnchorOnly(CLUSTER, HORSE)).toBe(false);
  });

  it('a quarantined seat (unconfirmed cashout, 2026-12-15) is never stamped by this rule', async () => {
    const w = world([personSeat()]);
    w.e.isCashoutOutcomeUnconfirmed = () => true;
    mocks.unstamped.mockResolvedValue(new Map([[PERSON, ROOM_PERSON]]));
    await w.passFor(GRACE * 4);
    expect(mocks.unstamped).not.toHaveBeenCalled();
    expect(w.report.disconnected).not.toHaveBeenCalled();
  });

  it('a seat the row and the engine both say is sat out stays on the sit-out clock; a disagreement is timed here', async () => {
    const agreed = world([personSeat({ is_sitting_out: true })]);
    agreed.e.disconnectEngine.sitOut(TABLE, PERSON, 'voluntary');
    mocks.unstamped.mockResolvedValue(new Map([[PERSON, ROOM_PERSON]]));
    for (let waited = 0; waited < GRACE * 3; waited += CHECK) {
      clock += CHECK;
      await agreed.e.reportLightningPlayersConnectedOnlyAtTheirAnchor();
    }
    expect(agreed.report.disconnected).not.toHaveBeenCalled();
    expect(mocks.unstamped).not.toHaveBeenCalled();
    setLightningAnchorAbsenceSink(null);

    // The row says playing: the sit-out clock refuses the seat, so no other clock owns it.
    const disagreed = world([personSeat({ is_sitting_out: false })]);
    disagreed.e.disconnectEngine.sitOut(TABLE, PERSON, 'voluntary');
    disagreed.e.disconnectEngine.heartbeat(TABLE, PERSON, true);
    expect(disagreed.e.disconnectEngine.getFsmState(TABLE, PERSON)?.state).toBe('SAT_OUT');
    expect(disagreed.e.lightningPresenceReport().players[0].presence).toBe('connected');
    for (let waited = 0; waited < GRACE + CHECK; waited += CHECK) {
      clock += CHECK;
      await disagreed.e.reportLightningPlayersConnectedOnlyAtTheirAnchor();
    }
    expect(disagreed.report.disconnected).toHaveBeenCalledTimes(1);
  });

  it('a leaving seat and a busted seat are not on this clock', async () => {
    for (const over of [{ leave_pending: true }, { stack: 0 }]) {
      const w = world([personSeat(over)]);
      mocks.unstamped.mockResolvedValue(new Map([[PERSON, ROOM_PERSON]]));
      await w.passFor(GRACE * 2);
      expect(w.report.disconnected).not.toHaveBeenCalled();
      expect(mocks.unstamped).not.toHaveBeenCalled();
      setLightningAnchorAbsenceSink(null);
    }
  });

  it('never during a conversion: the unacknowledged halt times nobody and ends any stretch', async () => {
    const w = world([personSeat()]);
    mocks.unstamped.mockResolvedValue(new Map([[PERSON, ROOM_PERSON]]));
    await w.passFor(GRACE - CHECK);
    w.e.dealingHaltObservedFor = null;
    await w.passFor(GRACE * 2);
    expect(w.report.disconnected).not.toHaveBeenCalled();
    // Lightning again: the stretch starts from zero, a full grace.
    w.e.dealingHaltObservedFor = HALT;
    await w.passFor(GRACE - CHECK);
    expect(w.report.disconnected).not.toHaveBeenCalled();
    await w.passFor(CHECK * 2);
    expect(w.report.disconnected).toHaveBeenCalledTimes(1);
  });

  it('a maintenance freeze restarts the clock: the break never runs it down (CLAUDE.md 13 rules 4 and 5)', async () => {
    const w = world([personSeat()]);
    mocks.unstamped.mockResolvedValue(new Map([[PERSON, ROOM_PERSON]]));
    await w.passFor(GRACE - CHECK);
    mocks.frozen.mockImplementation(() => true);
    // Shorter than the grace, so only the explicit restart can have saved it.
    await w.passFor(CHECK * 2);
    expect(w.report.disconnected).not.toHaveBeenCalled();
    expect(mocks.unstamped).not.toHaveBeenCalled();
    mocks.frozen.mockImplementation(() => false);
    await w.passFor(GRACE - CHECK);
    expect(w.report.disconnected).not.toHaveBeenCalled();
    await w.passFor(CHECK * 2);
    expect(w.report.disconnected).toHaveBeenCalledTimes(1);
  });

  it('a freeze that begins while the pool read is in flight reports nobody', async () => {
    const w = world([personSeat()]);
    mocks.unstamped.mockImplementation(async () => {
      mocks.frozen.mockImplementation(() => true);
      return new Map([[PERSON, ROOM_PERSON]]);
    });
    await w.passFor(GRACE + CHECK);
    expect(mocks.unstamped).toHaveBeenCalled();
    expect(w.report.disconnected).not.toHaveBeenCalled();
  });

  it('fail closed: an unreadable pool, a session that is not open and unstamped, and an unwired port report nobody', async () => {
    const w = world([personSeat()]);
    mocks.unstamped.mockRejectedValue(new Error('lightning_pool_session read failed'));
    await w.passFor(GRACE + CHECK);
    expect(mocks.unstamped).toHaveBeenCalled();
    expect(w.report.disconnected).not.toHaveBeenCalled();

    // Not a pool player (or already stamped): the database names no open unstamped session.
    mocks.unstamped.mockReset();
    mocks.unstamped.mockResolvedValue(new Map());
    await w.passFor(GRACE);
    expect(mocks.unstamped).toHaveBeenCalled();
    expect(w.report.disconnected).not.toHaveBeenCalled();

    // The pool is readable again and names them: reported, once.
    mocks.unstamped.mockResolvedValue(new Map([[PERSON, ROOM_PERSON]]));
    await w.passFor(CHECK);
    expect(w.report.disconnected).toHaveBeenCalledTimes(1);

    setLightningAnchorAbsenceSink(null);
    expect(observeLightningAnchorOnlyPlayer(CLUSTER, PERSON)).toBe(false);
    const unwired = parkedAnchor([personSeat()]);
    unwired.disconnectEngine.registerPlayer(TABLE, PERSON);
    unwired.disconnectEngine.heartbeat(TABLE, PERSON);
    mocks.unstamped.mockClear();
    for (let waited = 0; waited < GRACE * 2; waited += CHECK) {
      clock += CHECK;
      await unwired.reportLightningPlayersConnectedOnlyAtTheirAnchor();
    }
    expect(mocks.unstamped).not.toHaveBeenCalled();
  });

  it('the anchor socket dropping ends the stretch: that absence is the 2026-12-12 rule, not this one', async () => {
    const w = world([personSeat()]);
    mocks.unstamped.mockResolvedValue(new Map([[PERSON, ROOM_PERSON]]));
    await w.passFor(GRACE - CHECK);
    w.e.disconnectEngine.markDisconnected(TABLE, PERSON);
    clock += CHECK;
    await w.e.reportLightningPlayersConnectedOnlyAtTheirAnchor();
    expect(w.report.disconnected).not.toHaveBeenCalled();
    expect(w.registry.isPlayerAnchorOnly(CLUSTER, PERSON)).toBe(false);
    // And that rule still reports them at once, as before.
    await w.e.reportAbsentLightningPlayersWithoutSocket();
    expect(w.report.disconnected).toHaveBeenCalledTimes(1);
  });
});
