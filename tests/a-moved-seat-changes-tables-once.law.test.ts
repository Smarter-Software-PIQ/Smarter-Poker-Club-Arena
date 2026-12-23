/**
 * A MOVED SEAT CHANGES TABLES ONCE (2026-12-22)
 *
 * TheRake: "When it moves me to a new table the table flashes four or five
 * times before it shows up on my screen and there is a delay."
 *
 * tests/live-turn/moved-seat.pw.ts watches the built app do it, frame by
 * frame. This holds the parts that made it possible, one describe per cause.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const h = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  rowError: null as unknown,
  engine: null as Promise<void> | null,
  roster: Promise.resolve([]) as Promise<unknown>,
  warm: vi.fn(),
  report: vi.fn(),
  actor: null as string | null,
  state: null as Record<string, unknown> | null,
  rooms: new Map<string, { clusterId: string }>(),
}));
vi.mock('../src/lib/supabase', () => {
  const q = {
    select: () => q,
    eq: () => q,
    maybeSingle: async () => ({ data: h.row, error: h.rowError }),
  };
  return { supabase: { from: () => q } };
});
vi.mock('../src/services/tableWarmup', () => ({
  warmTable: h.warm,
  waitForWarmTableState: () => h.engine,
  warmSeatsPromise: () => h.roster,
  peekWarmTableState: () => h.state,
  warmTableActor: () => h.actor,
  peekWarmSeats: () => null,
}));
vi.mock('../src/lightning/lightningSession', () => ({
  getLightningPoolSession: (id: string) => h.rooms.get(id) ?? null,
}));
vi.mock('../src/lib/cachedIdentity', () => ({ cachedAuthUserId: () => 'hero' }));
vi.mock('../src/utils/errorReporter', () => ({ reportError: h.report }));

import { prepareSeatMove, SEAT_MOVE_HOLD_MAX_MS } from '../src/services/seatMoveHandover';
import {
  carryTableScene,
  forgetTableScenesForTest,
  knownTableScene,
  rememberTableScene,
} from '../src/lib/tableSceneMemory';
import { fitSeats } from '../src/lib/tableSeatGeometry';

const root = resolve(__dirname, '..');
const code = (p: string) =>
  readFileSync(resolve(root, p), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '');
const multi = code('src/pages/MultiTablePage.tsx');
const table = code('src/pages/TablePage.tsx');

beforeEach(() => {
  vi.useRealTimers();
  forgetTableScenesForTest();
  h.row = null;
  h.rowError = null;
  h.engine = Promise.resolve();
  h.roster = Promise.resolve([]);
  h.actor = null;
  h.state = null;
  h.rooms.clear();
  h.warm.mockClear();
  h.report.mockClear();
});

describe('cause 1: the old felt was thrown away before the new one had anything to draw', () => {
  it('waits for the engine state, and only for it, before the exchange', async () => {
    let answer!: () => void;
    h.engine = new Promise((r) => (answer = r));
    h.roster = new Promise(() => {}); // a slow roster read holds nobody
    let done = false;
    const move = prepareSeatMove('a', 'b', new AbortController().signal).then(() => (done = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(done).toBe(false);
    answer();
    await move;
    expect(h.warm).toHaveBeenCalledWith('b', { replacingTableId: 'a' });
  });

  it('never keeps a player from a table that is dealing past the deadline', async () => {
    vi.useFakeTimers();
    h.engine = new Promise(() => {});
    let done = false;
    void prepareSeatMove('a', 'b', new AbortController().signal).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(SEAT_MOVE_HOLD_MAX_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    expect(SEAT_MOVE_HOLD_MAX_MS).toBeLessThanOrEqual(2_000);
  });

  it('a refused socket falls back to the roster and a failed row read is reported, not thrown', async () => {
    h.engine = Promise.reject(new Error('refused'));
    h.rowError = new Error('offline');
    await expect(prepareSeatMove('a', 'b', new AbortController().signal)).resolves.toBeUndefined();
    expect(h.report).toHaveBeenCalledWith(h.rowError, 'seatMoveHandover.tableRow', { toId: 'b' });
  });

  it('every way a move is heard keeps the felt on screen', () => {
    // moveSeatTab (socket, seat poll, rebuild), the own-seat INSERT, a followed player.
    expect(multi.match(/\.\.\.leaveFelt\(/g)).toHaveLength(3);
    // A stamped arrival that skipped it would be a fourth path that flashes.
    for (const at of multi.matchAll(/arrivedByMoveAt: Date\.now\(\)/g)) {
      const near = multi.slice(Math.max(0, at.index! - 1600), at.index! + 200);
      expect(near).toMatch(/leaveFelt\(|t\.id === dest \?/);
    }
    // Both layouts draw the shown felt, under its own key so it is never remounted.
    expect(multi.match(/embeddedTableId=\{feltShown\(table, tables\)\}/g)).toHaveLength(2);
    expect(multi.match(/key=\{feltShown\(table, tables\)\}/g)).toHaveLength(4);
    expect(multi).not.toMatch(/embeddedTableId=\{table\.id\}/);
  });

  it('a felt being left stops listening, so nothing about it can change', () => {
    expect(table).toMatch(/enabled: USE_ENGINE_WS && !departing/);
    expect(multi).toMatch(/departing=\{feltShown\(table, tables\) !== table\.id\}/);
  });
});

describe('cause 2: the new felt started from nothing it could have known', () => {
  it('carries the event facts between tables of one tournament, and never the table facts', () => {
    rememberTableScene('a', {
      tournamentId: 't1',
      tableName: 'Table 13',
      blinds: '1/2',
      maxPlayers: 6,
      gameType: 'nlh',
      clubName: 'Kings Club',
      tournamentFormat: 'mtt',
      tournamentEventName: 'Midday Free Buy',
    });
    carryTableScene('a', 'b', {
      tournamentId: 't1',
      tableName: 'Table 46',
      blinds: '400/800',
      maxPlayers: 9,
    });
    expect(knownTableScene('b')).toMatchObject({
      tableName: 'Table 46',
      blinds: '400/800',
      maxPlayers: 9,
      gameType: 'nlh',
      clubName: 'Kings Club',
      tournamentFormat: 'mtt',
      tournamentEventName: 'Midday Free Buy',
    });
  });

  it('a different game shares nothing', () => {
    rememberTableScene('a', { tournamentId: 't1', clubName: 'Kings Club' });
    carryTableScene('a', 'b', { tournamentId: 't2', tableName: 'X' });
    expect(knownTableScene('b')).toEqual({ tournamentId: 't2', tableName: 'X' });
    rememberTableScene('c', { clubName: 'Kings Club' });
    carryTableScene('c', 'd', { tableName: 'Y' });
    expect(knownTableScene('d')).toEqual({ tableName: 'Y' });
  });

  it("a tournament's first paint uses its live blinds, never its opening stakes", async () => {
    h.row = {
      id: 'b',
      name: 'Main Event - Table 4',
      game_variant: 'nlh',
      game_type: 'tournament',
      max_players: 9,
      small_blind: '750.00',
      big_blind: '1500.00',
      stakes: '25/50',
      tournament_id: 't1',
      cluster_id: null,
    };
    await prepareSeatMove('a', 'b', new AbortController().signal);
    expect(knownTableScene('b')).toMatchObject({ blinds: '750/1500', maxPlayers: 9 });
  });
});

describe('cause 3: learning the size of the table emptied its chairs', () => {
  it('sizing a ring never removes a player', () => {
    expect(fitSeats(['a', null, 'c'], 9, null)).toEqual(['a', null, 'c', ...Array(6).fill(null)]);
    expect(fitSeats(['a', null, null, null, null, 'f', null], 2, null)).toHaveLength(6);
    expect(fitSeats([], 6, null)).toEqual(Array(6).fill(null));
    expect(fitSeats([5, 0], 1, 0)).toEqual([5]);
  });

  it('the table row never blanks the seats that are already drawn', () => {
    const from = table.indexOf('async function loadTableInfo() {');
    const boot = table.slice(from, table.indexOf('const settings = (table.settings', from));
    expect(boot).not.toMatch(/createEmptySeats/);
    expect(boot).toMatch(/fitSeats\(prev\.players, table\.max_players \|\| 6, null\)/);
  });
});

describe('cause 4: the loading cover waited for pictures and not for people', () => {
  it('the cover also waits, for a bounded time, to hear who is seated', () => {
    expect(table).toMatch(/!\(tableArt\.reveal && seatsKnown\) && !tableLoadFailure/);
    expect(table).toMatch(/const SEATS_MAX_COVER_MS = 3_000;/);
  });
});

describe('cause 5: a short answer about names un-named the table', () => {
  it('both database rebuilds keep a name the felt already shows', () => {
    expect(
      table.match(/\.\.\.restoredFace\(profile, prev\.players, seat\.user_id\)/g)
    ).toHaveLength(2);
    expect(table).toMatch(/known\?\.name \|\| playerDisplayName\(profile\)/);
  });
});

describe('cause 6: the hold did not know the new table was waiting on the player', () => {
  it('their own turn ends the hold at once, whatever has not answered', async () => {
    vi.useFakeTimers();
    h.engine = new Promise(() => {});
    let done = false;
    void prepareSeatMove('a', 'b', new AbortController().signal).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(300);
    h.actor = 'somebody else';
    await vi.advanceTimersByTimeAsync(300);
    expect(done).toBe(false);
    h.actor = 'hero';
    await vi.advanceTimersByTimeAsync(60);
    expect(done).toBe(true);
    // Nothing is left ticking once the tables have changed places.
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('cause 7: a slow table row left the new felt not knowing its own game', () => {
  it('a chair moves inside one game, so the game is known before anything answers', () => {
    h.engine = new Promise(() => {});
    rememberTableScene('a', {
      tournamentId: 't1',
      tournamentFormat: 'mtt',
      tableName: 'Table 13',
      maxPlayers: 6,
    });
    const owner = new AbortController();
    void prepareSeatMove('a', 'b', owner.signal);
    expect(knownTableScene('b')).toEqual({ tournamentId: 't1', tournamentFormat: 'mtt' });
    owner.abort();
  });

  it("the destination's own row has the last word", () => {
    rememberTableScene('a', { tournamentId: 't1', clubName: 'Kings Club' });
    carryTableScene('a', 'b', { tournamentId: 't1' });
    carryTableScene('a', 'b', { tournamentId: 't2', tableName: 'X' });
    expect(knownTableScene('b')).toEqual({ tournamentId: 't2', tableName: 'X' });
  });
});

describe('cause 8: a Lightning room was opened before it could be drawn', () => {
  it('is prepared like any destination, from the engine state it does have', async () => {
    h.rooms.set('room', { clusterId: 'c1' });
    h.rowError = new Error('a room has no tables row to read');
    h.state = {
      table_id: 'room',
      max_seats: 9,
      players: [],
      lightning: { small_blind: 0.25, big_blind: 0.5, variant: 'plo5' },
    };
    rememberTableScene('a', { clusterId: 'c1', clubName: 'Kings Club', maxPlayers: 6 });
    await prepareSeatMove('a', 'room', new AbortController().signal);
    expect(h.report).not.toHaveBeenCalled();
    expect(knownTableScene('room')).toMatchObject({
      clubName: 'Kings Club',
      maxPlayers: 9,
      blinds: '0.25/0.5',
      gameType: 'plo5',
    });
  });

  it('no destination is exempt from the hold', () => {
    const at = multi.indexOf('const leaveFelt =');
    expect(multi.slice(at, multi.indexOf('};', at))).not.toMatch(/getLightningPoolSession\(dest\)/);
    expect(table).toMatch(/const warmState = peekWarmTableState\(tableId\);/);
  });
});

describe('cause 9: only Lightning took the cover off a running turn', () => {
  it('every game uncovers the player whose clock is running, within a second', () => {
    expect(table).toMatch(/const OWN_TURN_MAX_COVER_MS = 1_000;/);
    expect(table).toMatch(/liveLightningDecision \|\| ownTurnUnderCover/);
    const at = table.indexOf('const ownTurnLive =');
    expect(table.slice(at, table.indexOf(');', at))).not.toMatch(/lightning/i);
  });
});
