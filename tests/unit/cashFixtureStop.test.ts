import { readFileSync } from 'node:fs';
import { CASH_DESCRIPTIONS } from '../../scripts/ci/certify-rabbit-hunt.mjs';
import { describe, expect, it, vi } from 'vitest';
import {
  cashFixtureStop,
  finishWitness,
  foldWitness,
} from '../../scripts/ci/cash-fixture-stop.mjs';

function fixture() {
  const calls: string[] = [];
  const players = ['C', 'D'].map((userId) => ({ userId, token: userId }));
  const rows = players.map((p, i) => ({
    user_id: p.userId,
    seat_number: i + 3,
    occupancy_id: 'seat-' + i,
  }));
  const history = [63688933, 63688957].map((hand_number) => ({ hand_number, ended_at: 'settled' }));
  const seats = new Set(rows);
  let acceptPause = true;
  const engine = vi.fn(
    async (
      token: string,
      path: string,
      body: { tableId: string; occupancyId?: string; seatNumber?: number }
    ) => {
      expect(body.tableId).toBe('private');
      calls.push(token + path);
      if (path === '/admin/pause')
        return { status: acceptPause ? 200 : 403, body: { success: acceptPause } };
      if (path === '/leave-occupancy') {
        const seat = rows.find((s) => s.user_id === token)!;
        if (seat.occupancy_id !== body.occupancyId || seat.seat_number !== body.seatNumber)
          throw Error('Wrong occupant');
        seats.delete(seat);
      }
      return { status: 200, body: { success: true } };
    }
  );
  const svc = async (path: string) => {
    if (path.startsWith('hand_history?')) {
      calls.push('history');
      return history;
    }
    calls.push('seats');
    return [...seats];
  };
  const step = vi.fn();
  const stop = cashFixtureStop({
    players,
    tableId: 'private',
    owner: { userId: 'owner', token: 'owner' },
    engine,
    svc,
    step,
    sleep: async () => {},
    timeoutMs: 1000,
  });
  const fold = vi.fn(async () => {
    calls.push('fold');
  });
  const finish = () => finishWitness(stop, fold, svc, 'private', 63688933, 63688957);
  return {
    calls,
    engine,
    stop,
    finish,
    fold,
    history,
    rows,
    seats,
    step,
    refuse() {
      acceptPause = false;
    },
  };
}
describe('final deal in an isolated cash test', () => {
  it('waits for the owner pause before folding and for both departures before reading evidence', async () => {
    const f = fixture();
    let release!: () => void;
    f.engine.mockImplementationOnce(async () => {
      await new Promise<void>((r) => {
        release = r;
      });
      f.calls.push('ack');
      return { status: 200, body: { success: true } };
    });
    const done = f.finish();
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(f.fold).not.toHaveBeenCalled();
    release();
    await done;
    expect(f.calls).toEqual([
      'ack',
      'fold',
      'seats',
      'C/leave-occupancy',
      'D/leave-occupancy',
      'seats',
      'history',
    ]);
    expect(f.seats.size).toBe(0);
  });
  it('drains on a lost response without sending the final fold if the owner pause never succeeds', async () => {
    const f = fixture();
    f.refuse();
    f.engine.mockRejectedValueOnce(Error('lost response'));
    await expect(f.finish()).rejects.toThrow('pause');
    expect(f.fold).not.toHaveBeenCalled();
    expect(f.calls).toContain('C/sitout');
    expect(f.calls).toContain('D/sitout');
    expect(f.seats.size).toBe(0);
    expect(f.step).toHaveBeenCalledWith(expect.any(String), false);
  });
  it('shares shutdown across errors, finally and signal cleanup', async () => {
    const f = fixture();
    f.fold.mockRejectedValueOnce(Error('lost fold'));
    await expect(f.finish()).rejects.toThrow('lost fold');
    await Promise.all([f.stop.drain(), f.stop.drain()]);
    expect(f.calls.filter((x) => x.endsWith('/admin/pause'))).toHaveLength(1);
    expect(f.seats.size).toBe(0);
  });
  it('rejects the incident even if the extra hand ended and every player left', async () => {
    const f = fixture();
    f.history.push({ hand_number: 63688961, ended_at: 'settled' });
    await expect(f.finish()).rejects.toThrow('Unexpected hand history');
    expect(f.seats.size).toBe(0);
  });
  it('waits for a seat request already in flight and refuses new buy-ins during retirement', async () => {
    const f = fixture();
    f.seats.clear();
    let resolve!: () => void;
    const pending = new Promise<void>((r) => {
      resolve = r;
    });
    const buy = f.stop.seat(async () => {
      await pending;
      f.seats.add(f.rows[0]);
    });
    const exit = f.stop.drain();
    expect(() => f.stop.seat(() => {})).toThrow('retiring');
    await vi.waitFor(() => expect(f.calls).toContain('owner/admin/pause'));
    expect(f.calls).not.toContain('seats');
    resolve();
    await Promise.all([buy, exit]);
    expect(f.seats.size).toBe(0);
  });
  it('never targets a seat outside the reserved roster', async () => {
    const f = fixture();
    f.rows[0].user_id = 'unexpected';
    await expect(f.stop.drain()).rejects.toThrow('Unexpected');
    expect(f.calls).toEqual(['owner/admin/pause', 'seats']);
  });
});

describe('closing the timing witness', () => {
  it.each([1, 2, 3])(
    'closes all action with %i folds without repeating an actor',
    async (count) => {
      const actors = ['A', 'C', 'D'].slice(0, count);
      const seen: string[] = [];
      let i = 0;
      const read = () => ({
        hand_number: '63702560',
        stage: i === count ? 'showdown' : 'preflop',
        current_player: actors[i],
        action_context: 'turn' + i,
      });
      await foldWitness(
        63702560,
        read,
        async (s: { current_player: string }) => {
          seen.push(s.current_player);
        },
        async () => {
          i++;
        }
      );
      expect(seen).toEqual(actors);
    }
  );
  it('never acts on a later hand', async () => {
    const fold = vi.fn();
    await expect(foldWitness(2, () => ({ hand_number: 3 }), fold, vi.fn())).rejects.toThrow(
      'Another hand'
    );
    expect(fold).not.toHaveBeenCalled();
  });
});

it('uses exact persisted labels and keeps the original cash custody checks intact', () => {
  const old = readFileSync(
    'supabase/migrations/20261227035400_settle_reserved_cash_runouts.sql',
    'utf8'
  );
  const sql = readFileSync(
    'supabase/migrations/20261229023113_recognize_reserved_river_peel_clubs.sql',
    'utf8'
  );
  const definition = (s: string) =>
    s.slice(
      s.indexOf('public.fn_ca_retire_cash_fixture(p_club_id uuid)'),
      s.indexOf('END $body$;')
    );
  expect(CASH_DESCRIPTIONS.rabbit).toBe(
    'Rabbit hunt certification club (reserved certification accounts only)'
  );
  expect(CASH_DESCRIPTIONS.river).toBe(
    'River Peel certification club (reserved certification accounts only)'
  );
  expect(definition(sql)).toBe(
    definition(old).replace(
      "'" + CASH_DESCRIPTIONS.rabbit + "'",
      "'" + CASH_DESCRIPTIONS.river + "',\n     '" + CASH_DESCRIPTIONS.rabbit + "'"
    )
  );
});
