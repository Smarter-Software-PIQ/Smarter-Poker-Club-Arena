/**
 * LAW: THE COMMITTED-SEAT DISPLAY READS THE FIELD ONCE PER COMMITTED CHANGE,
 * NOT ONCE PER DELIVERY OF ITS WAKE (December 31 2026).
 *
 * A manager wake stays pending until the manager finishes a sweep for it, and
 * every drain of the wake feed delivers every pending wake again. Each
 * delivery read the whole field's live seats again: on the Nightly 35K, 185
 * reads in ten minutes for 131 committed changes on 49 wake rows (December
 * 30, 20:10 Chicago).
 *
 *  1. A committed change (its wake's row id and generation) a complete pass
 *     has shown asks for no read when its wake is delivered again.
 *  2. Nothing that was shown before is shown later or not at all: a new wake
 *     always reads; a wake delivered during a pass that began before it gets
 *     one more pass; an incomplete read, an inactive manager or a table left
 *     still needing its rows settles nothing and the next delivery reads.
 *  3. A request without an identity behaves exactly as it always did.
 *  4. Bounded memory, and GameServer passes the wake's own identity.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  CommittedSeatShow,
  SHOWN_WAKES_REMEMBERED,
  type CommittedSeatRow,
  type SeatShowingEngine,
} from './committedSeatShow.js';

const row = (table: string, user: string, seat: number, stack: number): CommittedSeatRow => ({
  table_id: table,
  user_id: user,
  occupancy_id: `occ-${user}`,
  seat_number: seat,
  stack,
});

/** A table that shows a committed row the first time it is asked to, like the real engine. */
function table(options: { showFails?: () => boolean } = {}) {
  const held = new Set<string>();
  const t = {
    shows: 0,
    tournamentSeatsNeedShowing(rows: ReadonlyArray<CommittedSeatRow>) {
      return t.running && rows.some((r) => !held.has(`${r.user_id}:${r.stack}`));
    },
    /** A table that has not started answers "no need" and shows nothing, like the real engine. */
    running: true,
    tournamentSeatsAreShown(rows: ReadonlyArray<CommittedSeatRow>) {
      return t.running && !t.tournamentSeatsNeedShowing(rows);
    },
    async showCommittedTournamentSeats() {
      t.shows++;
      if (options.showFails?.()) return;
      for (const r of t.committed) held.add(`${r.user_id}:${r.stack}`);
    },
    committed: [] as CommittedSeatRow[],
  };
  return t;
}

function field(options: { showFails?: () => boolean } = {}) {
  const a = table(options);
  const b = table();
  const tables = new Map<string, SeatShowingEngine>([
    ['table-a', a],
    ['table-b', b],
  ]);
  const state = { active: true, complete: true, gate: null as Promise<void> | null };
  const readSeats = vi.fn(async (_ids: string[]) => {
    if (state.gate) await state.gate;
    return state.complete ? [...a.committed, ...b.committed] : null;
  });
  const show = new CommittedSeatShow({
    tables: () => [...tables],
    readSeats,
    active: () => state.active,
    report: vi.fn(),
  });
  return { a, b, tables, state, readSeats, show };
}

describe('one read per committed change', () => {
  it('a wake delivered again while it is pending is not read again once shown', async () => {
    const f = field();
    f.a.committed = [row('table-a', 'late', 4, 10_000)];
    await f.show.request('101:7');
    expect(f.readSeats).toHaveBeenCalledTimes(1);
    expect(f.a.shows).toBe(1);
    // The same wake, drained four more times before its sweep consumed it.
    for (let i = 0; i < 4; i++) await f.show.request('101:7');
    expect(f.readSeats).toHaveBeenCalledTimes(1);
    expect(f.a.shows).toBe(1);
    expect(f.show.stats()).toEqual({ fieldReads: 1, deliveriesAlreadyShown: 4 });
  });

  it('the Nightly 35K shape: 131 changes on 49 wake rows, delivered 185 times, read the field 131 times', async () => {
    const f = field();
    let deliveries = 0;
    let changes = 0;
    // 49 pending rows; the database counts each further change on a row as a
    // new generation. 33 rows carry 3 changes and 16 carry 2: 131 in all.
    for (let wake = 1; wake <= 49; wake++) {
      const generations = wake <= 33 ? 3 : 2;
      for (let generation = 1; generation <= generations; generation++) {
        changes++;
        f.a.committed = [
          row('table-a', `rebuy-${wake}-${generation}`, 1 + (wake % 9), 10_000 + changes),
        ];
        await f.show.request(`${wake}:${generation}`);
        deliveries++;
      }
      // The pending row is drained again before its sweep consumes it.
      if (deliveries < 185) {
        await f.show.request(`${wake}:${generations}`);
        deliveries++;
      }
      if (wake <= 5 && deliveries < 185) {
        await f.show.request(`${wake}:${generations}`);
        deliveries++;
      }
    }
    expect(changes).toBe(131);
    expect(deliveries).toBe(185);
    expect(f.readSeats).toHaveBeenCalledTimes(131);
    expect(f.a.shows).toBe(131);
  });

  it('a new wake always reads, and a new generation of the same row is a new wake', async () => {
    const f = field();
    f.a.committed = [row('table-a', 'late', 4, 10_000)];
    await f.show.request('101:7');
    f.b.committed = [row('table-b', 'rebuy', 2, 5_000)];
    await f.show.request('102:7');
    expect(f.b.shows).toBe(1);
    await f.show.request('101:8');
    expect(f.readSeats).toHaveBeenCalledTimes(3);
  });
});

describe('nothing shown before is lost', () => {
  it('a wake that arrives during a pass that began before it gets one more pass', async () => {
    const f = field();
    let open!: () => void;
    f.state.gate = new Promise<void>((resolve) => (open = resolve));
    f.a.committed = [row('table-a', 'late', 4, 10_000)];
    const first = f.show.request('101:7');
    await Promise.resolve();
    // Committed after the pass's read began: that read may not contain it.
    const second = f.show.request('102:7');
    // The first wake again, during its own pass: answered by that pass.
    void f.show.request('101:7');
    f.state.gate = null;
    open();
    await Promise.all([first, second]);
    expect(f.readSeats).toHaveBeenCalledTimes(2);
    // Both are settled now.
    await f.show.request('101:7');
    await f.show.request('102:7');
    expect(f.readSeats).toHaveBeenCalledTimes(2);
  });

  it('an incomplete read settles nothing: the next delivery reads again', async () => {
    const f = field();
    f.a.committed = [row('table-a', 'late', 4, 10_000)];
    f.state.complete = false;
    await f.show.request('101:7');
    expect(f.a.shows).toBe(0);
    f.state.complete = true;
    await f.show.request('101:7');
    expect(f.readSeats).toHaveBeenCalledTimes(2);
    expect(f.a.shows).toBe(1);
  });

  it('a table that could not show its rows settles nothing: the next delivery reads again', async () => {
    let fails = true;
    const f = field({ showFails: () => fails });
    f.a.committed = [row('table-a', 'late', 4, 10_000)];
    await f.show.request('101:7');
    expect(f.a.shows).toBe(1);
    fails = false;
    await f.show.request('101:7');
    expect(f.readSeats).toHaveBeenCalledTimes(2);
    expect(f.a.shows).toBe(2);
    await f.show.request('101:7');
    expect(f.readSeats).toHaveBeenCalledTimes(2);
  });

  it('a table that has not started yet settles nothing: its chairs are shown by the next delivery', async () => {
    const f = field();
    f.a.committed = [row('table-a', 'late', 4, 10_000)];
    f.a.running = false;
    await f.show.request('101:7');
    expect(f.a.shows).toBe(0);
    f.a.running = true;
    await f.show.request('101:7');
    expect(f.a.shows).toBe(1);
    await f.show.request('101:7');
    expect(f.readSeats).toHaveBeenCalledTimes(2);
  });

  it('a table opened or replaced during the pass settles nothing', async () => {
    for (const id of ['table-c', 'table-a']) {
      const f = field();
      const other = table();
      f.readSeats.mockImplementationOnce(async () => {
        f.tables.set(id, other);
        return [];
      });
      await f.show.request('101:7');
      await f.show.request('101:7');
      expect(f.readSeats, id).toHaveBeenCalledTimes(2);
    }
  });

  it('a manager that stopped during the pass settles nothing', async () => {
    const f = field();
    f.a.committed = [row('table-a', 'late', 4, 10_000)];
    f.readSeats.mockImplementationOnce(async () => {
      f.state.active = false;
      return [...f.a.committed];
    });
    await f.show.request('101:7');
    f.state.active = true;
    await f.show.request('101:7');
    expect(f.readSeats).toHaveBeenCalledTimes(2);
  });

  it('a request without an identity reads every time, as it always did', async () => {
    const f = field();
    f.a.committed = [row('table-a', 'late', 4, 10_000)];
    await f.show.request();
    await f.show.request();
    await f.show.request();
    expect(f.readSeats).toHaveBeenCalledTimes(3);
  });
});

describe('bounded, and wired', () => {
  it('remembers a bounded number of wakes, oldest forgotten first', async () => {
    const f = field();
    for (let wake = 0; wake <= SHOWN_WAKES_REMEMBERED; wake++) await f.show.request(`${wake}:1`);
    const reads = f.readSeats.mock.calls.length;
    expect(reads).toBe(SHOWN_WAKES_REMEMBERED + 1);
    await f.show.request(`${SHOWN_WAKES_REMEMBERED}:1`);
    expect(f.readSeats).toHaveBeenCalledTimes(reads);
    // The oldest was forgotten: delivered again it reads, which is today's behaviour.
    await f.show.request('0:1');
    expect(f.readSeats).toHaveBeenCalledTimes(reads + 1);
  });

  it('GameServer names the wake by its own row id and generation', () => {
    const read = (file: string) =>
      readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8');
    expect(read('../GameServer.ts')).toContain(
      'if (wakeCommitsASeat(row.reason)) manager.showCommittedSeats?.(`${id}:${generation}`);'
    );
    expect(read('./TournamentManager.ts')).toContain(
      'void this.committedSeatShow.request(wakeKey);'
    );
  });
});
