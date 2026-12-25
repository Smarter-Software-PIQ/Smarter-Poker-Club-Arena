/**
 * A PLAYER SEEN ONLY AT THEIR ANCHOR IS ON A CLOCK (2026-12-18).
 *
 * Unit tests for the three pure pieces of the bound, with no socket, engine
 * or database: the clock (LightningAnchorOnlyClock), the snapshot field that
 * names who is anchor-only (LightningPresence.snapshot().anchorOnly) and the
 * registry methods that tie the two to the presence reporter.
 *
 * Production, before: a person converted from MUST MOVE whose browser stayed
 * on the anchor socket and never opened the Lightning room held a pool slot
 * for 46 minutes and 0 hands (2026-12-17), and about two hours on 2026-12-11.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  LIGHTNING_ANCHOR_ONLY_GRACE_MS,
  LIGHTNING_DEFAULT_DISCONNECT_TIMEOUT_MS,
  LightningAnchorOnlyClock,
  lightningAnchorOnlyGraceMs,
} from './LightningAnchorOnlyClock.js';
import { LightningPresence, type PresenceTableReport } from './LightningPresence.js';
import { LightningRegistry } from './LightningRegistry.js';
import { DisconnectEngine } from '../engine/DisconnectEngine.js';

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CLUSTER = uid(1);
const OTHER_CLUSTER = uid(2);
const PERSON = uid(10);
const HORSE = uid(11);
const STRANGER = uid(12);
const ROOM_PERSON = uid(20);
const GRACE = LIGHTNING_ANCHOR_ONLY_GRACE_MS;

type Seen = {
  userId: string;
  presence: 'connected' | 'disconnected' | 'unknown';
  /** As the anchor engine writes it: true for a seat whose input device is the engine. */
  inputDevice?: boolean;
  quarantined?: boolean;
};
const anchor = (players: Seen[], clusterId = CLUSTER, tableId = uid(30)): PresenceTableReport => ({
  tableId,
  clusterId,
  players,
});
const room = (roomId: string, userId: string, connected: boolean): PresenceTableReport => ({
  tableId: roomId,
  clusterId: CLUSTER,
  players: [{ userId, presence: connected ? 'connected' : 'disconnected' }],
});
const personAtAnchor: Seen = { userId: PERSON, presence: 'connected', inputDevice: false };

describe('the grace is derived from the five-minute rule', () => {
  it('grace plus the default disconnect timeout is DisconnectEngine.SITOUT_MAX_MS', () => {
    expect(LIGHTNING_ANCHOR_ONLY_GRACE_MS + LIGHTNING_DEFAULT_DISCONNECT_TIMEOUT_MS).toBe(
      DisconnectEngine.SITOUT_MAX_MS
    );
    expect(LIGHTNING_ANCHOR_ONLY_GRACE_MS).toBe(120_000);
  });

  it('follows a different timeout, never goes negative, and refuses a nonsense value', () => {
    expect(lightningAnchorOnlyGraceMs(60_000)).toBe(240_000);
    expect(lightningAnchorOnlyGraceMs(300_000)).toBe(0);
    expect(lightningAnchorOnlyGraceMs(1_800_000)).toBe(0);
    expect(lightningAnchorOnlyGraceMs(Number.NaN)).toBe(GRACE);
    expect(lightningAnchorOnlyGraceMs(-1)).toBe(GRACE);
  });
});

describe('LightningAnchorOnlyClock', () => {
  const make = (grace = GRACE) => {
    let t = 1_000_000;
    const clock = new LightningAnchorOnlyClock(grace, () => t);
    return {
      clock,
      advance: (ms: number) => {
        t += ms;
      },
      back: (ms: number) => {
        t -= ms;
      },
    };
  };
  /** Observe every `step` ms for `total` ms, as the parked pass does. */
  const watch = (
    c: ReturnType<typeof make>,
    total: number,
    step = 15_000,
    player = PERSON
  ): boolean => {
    let due = c.clock.observe(CLUSTER, player);
    for (let waited = 0; waited < total; waited += step) {
      c.advance(Math.min(step, total - waited));
      due = c.clock.observe(CLUSTER, player);
    }
    return due;
  };

  it('is not due before the grace and due exactly at it', () => {
    const c = make();
    expect(c.clock.observe(CLUSTER, PERSON)).toBe(false);
    expect(watch(c, GRACE - 1)).toBe(false);
    c.advance(1);
    expect(c.clock.observe(CLUSTER, PERSON)).toBe(true);
    expect(c.clock.due(CLUSTER, PERSON)).toBe(true);
  });

  it('a player nobody observed has no stretch and is never due', () => {
    const c = make();
    c.advance(GRACE * 10);
    expect(c.clock.due(CLUSTER, PERSON)).toBe(false);
    expect(c.clock.size).toBe(0);
  });

  it('reports once per stretch: a reported and confirmed stretch is spent for good', () => {
    const c = make();
    expect(watch(c, GRACE)).toBe(true);
    c.clock.markReported(CLUSTER, PERSON);
    c.clock.confirm(CLUSTER, PERSON);
    expect(c.clock.due(CLUSTER, PERSON)).toBe(false);
    expect(watch(c, GRACE * 20)).toBe(false);
  });

  it('a report the database never confirmed is due again only after another full grace', () => {
    const c = make();
    expect(watch(c, GRACE)).toBe(true);
    c.clock.markReported(CLUSTER, PERSON);
    expect(c.clock.due(CLUSTER, PERSON)).toBe(false);
    expect(watch(c, GRACE - 1)).toBe(false);
    c.advance(1);
    expect(c.clock.observe(CLUSTER, PERSON)).toBe(true);
    // And a confirmation that arrives late still spends it.
    c.clock.markReported(CLUSTER, PERSON);
    c.clock.confirm(CLUSTER, PERSON);
    expect(watch(c, GRACE * 3)).toBe(false);
  });

  it('clear ends the stretch: the next one needs a full new grace', () => {
    const c = make();
    watch(c, GRACE - 15_000);
    c.clock.clear(CLUSTER, PERSON);
    expect(c.clock.size).toBe(0);
    expect(watch(c, GRACE - 1)).toBe(false);
    c.advance(1);
    expect(c.clock.observe(CLUSTER, PERSON)).toBe(true);
  });

  it('a spent stretch that is cleared (the database un-stamped the player) starts over, not silently spent', () => {
    const c = make();
    watch(c, GRACE);
    c.clock.markReported(CLUSTER, PERSON);
    c.clock.confirm(CLUSTER, PERSON);
    c.clock.clear(CLUSTER, PERSON);
    expect(c.clock.observe(CLUSTER, PERSON)).toBe(false);
    expect(watch(c, GRACE - 1)).toBe(false);
    c.advance(1);
    expect(c.clock.observe(CLUSTER, PERSON)).toBe(true);
  });

  it('a stretch nobody watched for a whole grace is not continuous (freeze, stopped engine): it starts over', () => {
    const c = make();
    watch(c, GRACE - 15_000);
    // Five minutes with no observation at all, as during a maintenance break.
    c.advance(5 * 60_000);
    expect(c.clock.due(CLUSTER, PERSON)).toBe(false);
    expect(c.clock.observe(CLUSTER, PERSON)).toBe(false);
    expect(watch(c, GRACE - 1)).toBe(false);
    c.advance(1);
    expect(c.clock.observe(CLUSTER, PERSON)).toBe(true);
  });

  it('restart starts every clock over, and prune forgets only what went unwatched', () => {
    const c = make();
    watch(c, GRACE, 15_000, PERSON);
    c.clock.observe(CLUSTER, STRANGER);
    c.clock.prune();
    expect(c.clock.size).toBe(2);
    c.clock.restart();
    expect(c.clock.size).toBe(0);
    expect(c.clock.observe(CLUSTER, PERSON)).toBe(false);
    c.advance(GRACE);
    c.clock.observe(CLUSTER, STRANGER);
    c.clock.prune();
    expect(c.clock.size).toBe(1);
    expect(c.clock.due(CLUSTER, PERSON)).toBe(false);
  });

  it('keeps players and Clusters apart, and a clock that steps backwards starts the stretch over', () => {
    const c = make();
    watch(c, GRACE, 15_000, PERSON);
    expect(c.clock.due(CLUSTER, STRANGER)).toBe(false);
    expect(c.clock.due(OTHER_CLUSTER, PERSON)).toBe(false);
    c.back(60_000);
    expect(c.clock.observe(CLUSTER, PERSON)).toBe(false);
  });

  it('a zero grace (the reaper timeout already covers the rule) is due at the first observation, once', () => {
    const c = make(0);
    expect(c.clock.grace).toBe(0);
    expect(c.clock.observe(CLUSTER, PERSON)).toBe(true);
    c.clock.markReported(CLUSTER, PERSON);
    c.clock.confirm(CLUSTER, PERSON);
    c.advance(15_000);
    expect(c.clock.observe(CLUSTER, PERSON)).toBe(false);
  });

  it('a fresh clock knows nothing: an engine restart gives more time, never less', () => {
    const before = make();
    watch(before, GRACE - 1);
    const after = make();
    expect(after.clock.due(CLUSTER, PERSON)).toBe(false);
    expect(after.clock.observe(CLUSTER, PERSON)).toBe(false);
  });
});

describe('LightningPresence.snapshot().anchorOnly', () => {
  const snap = (reports: PresenceTableReport[], known: string[] = []) =>
    new LightningPresence(() => reports).snapshot(CLUSTER, known);

  it('names a person connected only on their anchor socket, and does not change who is dealt', () => {
    const s = snap([anchor([personAtAnchor])], [PERSON]);
    expect(s.anchorOnly).toEqual([PERSON]);
    // Matching is untouched: withheld exactly as before, and still "here" for the door.
    expect(s.connected).toEqual([]);
    expect(s.unknown).toEqual([PERSON]);
    expect(s.pDisconnected).toEqual([PERSON]);
    expect(s.connectedAnywhere).toEqual([PERSON]);
  });

  it('constraint 1: a horse-style report (the anchor engine is the input device) is never anchor-only', () => {
    for (const inputDevice of [true, undefined]) {
      const s = snap([anchor([{ userId: HORSE, presence: 'connected', inputDevice }])], [HORSE]);
      expect(s.anchorOnly).toEqual([]);
      expect(s.connected).toEqual([HORSE]);
    }
  });

  it('constraint 2: a player nobody observes (only named) is unknown, never anchor-only', () => {
    const s = snap([anchor([])], [STRANGER]);
    expect(s.unknown).toEqual([STRANGER]);
    expect(s.anchorOnly).toEqual([]);
    // Nor is a non-input-device observation that is not CONNECTED.
    for (const presence of ['unknown', 'disconnected'] as const) {
      expect(
        snap([anchor([{ userId: PERSON, presence, inputDevice: false }])], [PERSON]).anchorOnly
      ).toEqual([]);
    }
  });

  it('a quarantined seat (2026-12-15 cashout veto) is never anchor-only', () => {
    const s = snap([anchor([{ ...personAtAnchor, quarantined: true }])], [PERSON]);
    expect(s.anchorOnly).toEqual([]);
    expect(s.pDisconnected).toEqual([PERSON]);
    // Quarantine at one anchor vetoes an anchor-only observation at another.
    const two = snap([
      anchor([personAtAnchor]),
      anchor([{ userId: PERSON, presence: 'unknown', quarantined: true }], CLUSTER, uid(31)),
    ]);
    expect(two.anchorOnly).toEqual([]);
  });

  it('a live room socket (the seat device says connected) ends it; a closed room does not', () => {
    expect(snap([anchor([personAtAnchor]), room(ROOM_PERSON, PERSON, true)]).anchorOnly).toEqual(
      []
    );
    const closed = snap([anchor([personAtAnchor]), room(ROOM_PERSON, PERSON, false)]);
    expect(closed.anchorOnly).toEqual([PERSON]);
    expect(closed.pDisconnected).toEqual([PERSON]);
  });

  it('is always inside connectedAnywhere and pDisconnected, sorted, and scoped to the Cluster', () => {
    const s = snap([
      anchor([
        { userId: STRANGER, presence: 'connected', inputDevice: false },
        personAtAnchor,
        { userId: HORSE, presence: 'connected', inputDevice: true },
      ]),
      anchor([{ userId: uid(13), presence: 'connected', inputDevice: false }], OTHER_CLUSTER),
    ]);
    expect(s.anchorOnly).toEqual([PERSON, STRANGER]);
    for (const id of s.anchorOnly) {
      expect(s.connectedAnywhere).toContain(id);
      expect(s.pDisconnected).toContain(id);
    }
  });
});

describe('LightningRegistry: the anchor-only bound', () => {
  function world(opts: { anchorThrows?: () => boolean } = {}) {
    let t = 5_000_000;
    let seen: Seen[] = [personAtAnchor];
    const report = { disconnected: vi.fn(), reconnected: vi.fn() };
    const registry = new LightningRegistry({
      presenceReport: report,
      viewAccess: async () => true,
      roomOwner: async () => ({ playerId: PERSON, clusterId: CLUSTER }),
      anchorPresence: () => {
        if (opts.anchorThrows?.()) throw new Error('presence read failed');
        return [anchor(seen)];
      },
      now: () => t,
    });
    /** The parked pass: one look every 15 s; reports when the registry says due. */
    const pass = (player = PERSON): boolean =>
      registry.observeAnchorOnlyPlayer(CLUSTER, player)
        ? registry.reportAnchorOnlyPlayerOverdue(CLUSTER, player)
        : false;
    const run = (ms: number, player = PERSON): number => {
      let reports = 0;
      for (let waited = 0; waited < ms; waited += 15_000) {
        t += Math.min(15_000, ms - waited);
        if (pass(player)) reports++;
      }
      return reports;
    };
    return {
      registry,
      report,
      pass,
      run,
      see: (next: Seen[]) => {
        seen = next;
      },
      advance: (ms: number) => {
        t += ms;
      },
    };
  }

  it('main case: under the grace nothing is reported; at the grace it is reported exactly once', () => {
    const w = world();
    expect(w.pass()).toBe(false);
    expect(w.run(GRACE - 15_000)).toBe(0);
    expect(w.report.disconnected).not.toHaveBeenCalled();
    expect(w.run(15_000)).toBe(1);
    expect(w.report.disconnected).toHaveBeenCalledTimes(1);
    expect(w.report.disconnected).toHaveBeenCalledWith(CLUSTER, PERSON);
    // The database confirms the stamp; nothing is ever said again for this stretch.
    w.registry.notePresenceReportOutcome({
      clusterId: CLUSTER,
      disconnectedPlayerIds: [PERSON],
      reconnectedPlayerIds: [],
    });
    expect(w.run(GRACE * 10)).toBe(0);
    expect(w.report.disconnected).toHaveBeenCalledTimes(1);
    expect(w.report.reconnected).not.toHaveBeenCalled();
  });

  it('constraint 5: even unconfirmed, it is not repeated every pass, only after another full grace', () => {
    const w = world();
    w.pass();
    expect(w.run(GRACE)).toBe(1);
    expect(w.run(GRACE - 15_000)).toBe(0);
    expect(w.run(15_000)).toBe(1);
    expect(w.report.disconnected).toHaveBeenCalledTimes(2);
  });

  it('opening the room before the grace clears the clock; a later anchor-only stretch needs a full grace', async () => {
    const w = world();
    w.pass();
    expect(w.run(GRACE - 15_000)).toBe(0);
    await w.registry.authorize(ROOM_PERSON, PERSON);
    w.registry.connect(ROOM_PERSON, PERSON);
    expect(w.report.reconnected).toHaveBeenCalledWith(CLUSTER, PERSON);
    expect(w.registry.isPlayerAnchorOnly(CLUSTER, PERSON)).toBe(false);
    expect(w.run(GRACE * 3)).toBe(0);
    expect(w.report.disconnected).not.toHaveBeenCalled();
    // The room closes while the anchor socket stays: suppressed at the door as before...
    w.registry.disconnect(ROOM_PERSON, PERSON);
    expect(w.report.disconnected).not.toHaveBeenCalled();
    // ...but no longer without a limit: a full new grace, then one report.
    w.pass();
    expect(w.run(GRACE - 15_000)).toBe(0);
    expect(w.run(15_000)).toBe(1);
  });

  it('opening the room after the stamp is the ordinary reconnected transition, and the next stretch needs a full new grace', async () => {
    const w = world();
    w.pass();
    expect(w.run(GRACE)).toBe(1);
    w.registry.notePresenceReportOutcome({
      clusterId: CLUSTER,
      disconnectedPlayerIds: [PERSON],
      reconnectedPlayerIds: [],
    });
    await w.registry.authorize(ROOM_PERSON, PERSON);
    w.registry.connect(ROOM_PERSON, PERSON);
    expect(w.report.reconnected).toHaveBeenCalledTimes(1);
    expect(w.report.reconnected).toHaveBeenCalledWith(CLUSTER, PERSON);
    w.registry.notePresenceReportOutcome({
      clusterId: CLUSTER,
      disconnectedPlayerIds: [],
      reconnectedPlayerIds: [PERSON],
    });
    expect(w.run(GRACE * 2)).toBe(0);
    w.registry.disconnect(ROOM_PERSON, PERSON);
    w.pass();
    expect(w.run(GRACE - 15_000)).toBe(0);
    expect(w.run(15_000)).toBe(1);
    expect(w.report.disconnected).toHaveBeenCalledTimes(2);
  });

  it('constraint 5 exception: a reconnected outcome while still anchor-only restarts the clock from that moment', () => {
    const w = world();
    w.pass();
    expect(w.run(GRACE)).toBe(1);
    w.registry.notePresenceReportOutcome({
      clusterId: CLUSTER,
      disconnectedPlayerIds: [PERSON],
      reconnectedPlayerIds: [],
    });
    expect(w.run(GRACE)).toBe(0);
    // The database un-stamps them (a room socket that came and went between two looks).
    w.registry.notePresenceReportOutcome({
      clusterId: CLUSTER,
      disconnectedPlayerIds: [],
      reconnectedPlayerIds: [PERSON],
    });
    w.pass();
    expect(w.run(GRACE - 15_000)).toBe(0);
    expect(w.run(15_000)).toBe(1);
    expect(w.report.disconnected).toHaveBeenCalledTimes(2);
  });

  it('constraint 1: a horse-style seat (input device at the anchor, no room) is never stamped by this rule', () => {
    const w = world();
    w.see([{ userId: HORSE, presence: 'connected', inputDevice: true }]);
    expect(w.registry.isPlayerAnchorOnly(CLUSTER, HORSE)).toBe(false);
    expect(w.run(GRACE * 5, HORSE)).toBe(0);
    expect(w.registry.reportAnchorOnlyPlayerOverdue(CLUSTER, HORSE)).toBe(false);
    expect(w.report.disconnected).not.toHaveBeenCalled();
  });

  it('constraint 2: unknown is not anchor-only: no report yet never starts the clock', () => {
    const w = world();
    w.see([]);
    expect(w.run(GRACE * 5)).toBe(0);
    w.see([{ userId: PERSON, presence: 'unknown', inputDevice: false }]);
    expect(w.run(GRACE * 5)).toBe(0);
    expect(w.report.disconnected).not.toHaveBeenCalled();
    // The clock starts only now, on the positive observation: a full grace from here.
    w.see([personAtAnchor]);
    w.pass();
    expect(w.run(GRACE - 15_000)).toBe(0);
    expect(w.run(15_000)).toBe(1);
  });

  it('constraint 3: a presence read that throws stamps nobody and restarts the stretch', () => {
    let broken = false;
    const w = world({ anchorThrows: () => broken });
    w.pass();
    expect(w.run(GRACE - 15_000)).toBe(0);
    broken = true;
    expect(w.registry.isPlayerAnchorOnly(CLUSTER, PERSON)).toBe(false);
    expect(w.run(GRACE * 3)).toBe(0);
    expect(w.registry.reportAnchorOnlyPlayerOverdue(CLUSTER, PERSON)).toBe(false);
    expect(w.report.disconnected).not.toHaveBeenCalled();
    broken = false;
    w.pass();
    expect(w.run(GRACE - 15_000)).toBe(0);
    expect(w.run(15_000)).toBe(1);
  });

  it('the quarantine veto is never stamped by this rule, and becoming quarantined ends the stretch', () => {
    const w = world();
    w.pass();
    expect(w.run(GRACE - 15_000)).toBe(0);
    w.see([{ ...personAtAnchor, quarantined: true }]);
    expect(w.run(GRACE * 3)).toBe(0);
    expect(w.report.disconnected).not.toHaveBeenCalled();
    w.see([personAtAnchor]);
    w.pass();
    expect(w.run(GRACE - 15_000)).toBe(0);
  });

  it('becoming disconnected everywhere ends the stretch (that absence has its own rule)', () => {
    const w = world();
    w.pass();
    expect(w.run(GRACE - 15_000)).toBe(0);
    w.see([{ userId: PERSON, presence: 'disconnected', inputDevice: false }]);
    expect(w.pass()).toBe(false);
    w.see([personAtAnchor]);
    w.pass();
    expect(w.run(GRACE - 15_000)).toBe(0);
    expect(w.report.disconnected).not.toHaveBeenCalled();
  });

  it('constraint 6: a freeze restarts every clock; and a stretch that went unwatched through one starts over', () => {
    const w = world();
    w.pass();
    expect(w.run(GRACE - 15_000)).toBe(0);
    w.registry.restartAnchorOnlyClocks();
    w.pass();
    expect(w.run(GRACE - 15_000)).toBe(0);
    // No pass at all for a five-minute break: nothing was burned.
    w.advance(5 * 60_000);
    expect(w.pass()).toBe(false);
    expect(w.run(GRACE - 15_000)).toBe(0);
    expect(w.run(15_000)).toBe(1);
  });

  it('clearAnchorOnlyPlayer: an anchor that is not the witness ends the stretch only when no anchor sees it', () => {
    const w = world();
    w.pass();
    w.run(GRACE - 15_000);
    w.registry.clearAnchorOnlyPlayer(CLUSTER, PERSON, true);
    expect(w.run(15_000)).toBe(1);
    w.registry.clearAnchorOnlyPlayer(CLUSTER, PERSON);
    w.pass();
    expect(w.run(GRACE - 15_000)).toBe(0);
  });

  it('fails closed: no anchor source, bad ids and an unwatched due call report nobody', () => {
    const report = { disconnected: vi.fn(), reconnected: vi.fn() };
    const bare = new LightningRegistry({ presenceReport: report });
    expect(bare.isPlayerAnchorOnly(CLUSTER, PERSON)).toBe(false);
    expect(bare.observeAnchorOnlyPlayer(CLUSTER, PERSON)).toBe(false);
    expect(bare.reportAnchorOnlyPlayerOverdue(CLUSTER, PERSON)).toBe(false);
    const w = world();
    expect(w.registry.observeAnchorOnlyPlayer('nope', PERSON)).toBe(false);
    expect(w.registry.reportAnchorOnlyPlayerOverdue(CLUSTER, 'nope')).toBe(false);
    // Asking to report without the grace having run reports nothing.
    expect(w.registry.reportAnchorOnlyPlayerOverdue(CLUSTER, PERSON)).toBe(false);
    expect(report.disconnected).not.toHaveBeenCalled();
    expect(w.report.disconnected).not.toHaveBeenCalled();
  });

  it('constraint 4: the clock lives in the registry object: a new process starts it over', () => {
    const before = world();
    before.pass();
    before.run(GRACE - 15_000);
    const after = world();
    after.pass();
    expect(after.run(GRACE - 15_000)).toBe(0);
    expect(after.run(15_000)).toBe(1);
  });
});
