import { readFileSync } from 'node:fs';
import { evaluateHand, compareHands } from '../../server/src/engine/PokerEngine';
import { cardWords } from '../../src/utils/cardWords';
import {
  settleRiverBrowsers,
  riverEvidence,
  recordRiverEvidence,
  riverExpectations,
} from '../../scripts/ci/river-peel-case.mjs';
import {
  requireMatchingRiverTerms,
  CASH_DESCRIPTIONS,
  requireExclusiveRiverFixture,
  riverRetirementReceipt,
  verdict,
} from '../../scripts/ci/certify-rabbit-hunt.mjs';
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
  it('leaves alone a table nobody was sent to, and still empties one with somebody in it', async () => {
    // 2027-01-01: a run of the Horses alone never used this table. The engine had nothing to pause and did
    // not answer, and a run whose every step had passed was failed for it.
    const unused = fixture();
    unused.seats.clear();
    unused.refuse();
    await unused.stop.drain();
    expect(unused.calls).toEqual(['seats']);
    expect(unused.step).not.toHaveBeenCalled();

    const taken = fixture();
    await taken.stop.drain();
    expect(taken.calls).toContain('owner/admin/pause');
    expect(taken.seats.size).toBe(0);
    expect(taken.step).toHaveBeenCalledWith(expect.any(String), true);
  });
  it('never targets a seat outside the reserved roster', async () => {
    const f = fixture();
    f.rows[0].user_id = 'unexpected';
    await f.stop.seat(async () => {});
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

describe('a real shuffle determines coverage, never another deal', () => {
  const helpers = { evaluateHand, compareHands, cardWords };
  const ids = ['A', 'B', 'C'];
  const face = 'Jack Of Clubs';
  const row = {
    board: ['Kspades', 'Tdiamonds', '9hearts', 'Aclubs', 'Jclubs'],
    hole_cards: {
      A: [
        { rank: '7', suit: 'diamonds' },
        { rank: 'Q', suit: 'diamonds' },
      ],
      B: ['9clubs', '6hearts'],
      C: ['4diamonds', '2diamonds'],
    },
  };
  const wire = [1000, 1000, 1000, 1000, 1000];
  const normal = { face: { alt: face, at: 1015 } };
  const peel = { drag: 1010, moved: 1310, released: 4000, face: { alt: face, at: 4001 } };
  it.each([0, 1, 2, 3])('reports only observed reveals with %i eligible players', (count) => {
    const eligibility = ['dead', 'fixed', 'dead'].map((value, i) => (i < count ? 'peel' : value));
    const views = Array.from({ length: 5 }, (_, i) => (i < count ? peel : normal));
    const expected = { face, eligibility };
    const step = vi.fn();
    const result = recordRiverEvidence(step, views, wire, expected);
    expect(result.threeWay).toBe(count === 3);
    expect(riverEvidence(views, wire, expected).automatic).toBe(count > 0);
    const steps = step.mock.calls.map(([name, ok]) => ({ name, ok }));
    expect(steps.filter(({ name }) => name.includes('automatic reveal'))).toHaveLength(
      count ? 1 : 0
    );
    expect(verdict({ gate: { carries: true }, steps, ...result }).conclusion).toBe(
      count === 3 ? 'pass' : 'unknown'
    );
  });
  it('fails a missing eligible gesture and rejects incomplete observation arrays', () => {
    const expected = { face, eligibility: ['peel', 'peel', 'peel'] };
    const views = [peel, peel, normal, normal, normal];
    const step = vi.fn();
    const result = recordRiverEvidence(step, views, wire, expected);
    const steps = step.mock.calls.map(([name, ok]) => ({ name, ok }));
    expect(verdict({ gate: { carries: true }, steps, ...result }).conclusion).toBe('fail');
    expect(() => riverEvidence(new Array(5), wire, expected)).toThrow('Missing');
    expect(() => riverEvidence(views, new Array(5), expected)).toThrow('Missing');
    expect(() => riverEvidence(views, wire, { face, eligibility: new Array(3) })).toThrow(
      'Missing'
    );
    expect(riverEvidence([peel, peel, peel, peel, normal], wire, expected).simultaneous).toBe(
      false
    );
  });
  it('rejects disjoint drags even if each release meets its own clock', () => {
    const expected = { face, eligibility: ['peel', 'peel', 'peel'] };
    const late = { drag: 4010, moved: 4310, released: 7000, face: { alt: face, at: 7001 } };
    const views = [peel, peel, late, normal, normal];
    expect(riverEvidence(views, [1000, 1000, 4000, 1000, 1000], expected)).toMatchObject({
      overlap: 0,
      automatic: false,
      simultaneous: false,
    });
  });
  it('recognizes the drawing-dead covering caller in 63702440 and verifies only eligible holds', () => {
    const expected = riverExpectations(row, ids, helpers);
    expect(expected).toEqual({ face, eligibility: ['peel', 'peel', 'dead'] });
    const result = riverEvidence([peel, peel, normal, normal, normal], wire, expected);
    expect(result).toMatchObject({
      original: true,
      automatic: true,
      normal: true,
      overlap: 2690,
      simultaneous: false,
    });
    expect(riverEvidence([peel, peel, peel, normal, normal], wire, expected).normal).toBe(false);
    const args = { gate: { carries: true }, steps: [{ ok: true }], threeWay: false };
    expect(verdict(args).conclusion).toBe('unknown');
    expect(verdict({ ...args, cleanup: [{ ok: false, step: 'seats' }] }).conclusion).toBe('fail');
  });
  it('checks the turn across all rivers and rejects duplicate or missing cards', () => {
    const field = {
      board: ['Ahearts', 'Khearts', 'Qhearts', '2clubs', '3clubs'],
      hole_cards: {
        A: ['Jhearts', 'Thearts'],
        B: ['Aspades', 'Aclubs'],
        C: ['Kclubs', 'Kdiamonds'],
      },
    };
    expect(riverExpectations(field, ids, helpers).eligibility).toEqual(['fixed', 'dead', 'dead']);
    expect(riverExpectations(field, ids, helpers, true).eligibility).toEqual([
      'fixed',
      'peel',
      'peel',
    ]);
    expect(() =>
      riverExpectations({ ...row, board: [...row.board.slice(0, 4), 'Kspades'] }, ids, helpers)
    ).toThrow('Duplicate');
    expect(() => riverExpectations(row, ['A', 'B', 'D'], helpers)).toThrow('Missing');
  });
  it('rejects wrong cards even when all clients agree, early board faces and premature pointer release', () => {
    const expected = { face, eligibility: ['peel', 'peel', 'peel'] };
    const views = [peel, peel, peel, normal, normal];
    expect(riverEvidence(views, wire, expected)).toMatchObject({
      simultaneous: true,
      automatic: true,
      normal: true,
      original: true,
    });
    expect(riverEvidence(views, wire, { ...expected, face: 'Nine Of Clubs' }).original).toBe(false);
    for (const change of [
      { face: { alt: face, at: 3800 } },
      { up: 2000 },
      { released: 3650 },
      { drag: null },
      { moved: null },
    ]) {
      expect(
        riverEvidence([{ ...peel, ...change }, ...views.slice(1)], wire, expected).automatic
      ).toBe(false);
    }
    expect(
      riverEvidence([{ ...peel, early: true }, ...views.slice(1)], wire, expected).original
    ).toBe(false);
  });
});

describe('exclusive fixture and terminal readback', () => {
  it('refuses overlaps before creation and after racing club creation', async () => {
    const read = vi.fn(async () => [{ id: 'ours' }]);
    await expect(requireExclusiveRiverFixture(read)).rejects.toThrow('exclusive');
    await requireExclusiveRiverFixture(read, 'ours');
    read.mockResolvedValue([{ id: 'ours' }, { id: 'theirs' }]);
    await expect(requireExclusiveRiverFixture(read, 'ours')).rejects.toThrow('exclusive');
    await expect(requireExclusiveRiverFixture(async () => null)).rejects.toThrow('exclusive');
  });
  it('matches the exact jackpot receipt and checks for later deals and stranded seats', async () => {
    const history = [
      { hand_number: 1, ended_at: 42, bbj_amount: 0.06 },
      { hand_number: 2, ended_at: 46, bbj_amount: 0 },
    ];
    const data: Record<string, unknown[]> = {
      clubs: [{ lifecycle_status: 'retired', chip_treasury: 0, promo_balance: '0.00' }],
      tables: [{ status: 'closed' }],
      table_seats: [],
      club_welcome_reset_receipts: [{ result: { certification_cash_drop: '0.06' } }],
      hand_history: history,
    };
    const verify = () =>
      riverRetirementReceipt(async (path: string) => data[path.split('?')[0]], 'club', 'table');
    expect(await verify()).toMatchObject({ hands: [1, 2], jackpotCents: 6 });
    history[0].bbj_amount = 0.07;
    await expect(verify()).rejects.toThrow('Jackpot');
    history[0].bbj_amount = 0.06;
    data.table_seats.push({ seat_number: 1 });
    await expect(verify()).rejects.toThrow('Incomplete');
    data.table_seats = [];
    history.push({ hand_number: 3, ended_at: 50, bbj_amount: 0 });
    await expect(verify()).rejects.toThrow('Incomplete');
  });
});

it('refuses a stale Terms build before funding a river fixture', async () => {
  const info = vi
    .fn()
    .mockResolvedValue({ ok: true, json: async () => ({ ca_sha: 'a'.repeat(40) }) });
  const source = readFileSync('src/components/legal/legalDates.ts', 'utf8');
  await requireMatchingRiverTerms(process.cwd(), info, () => source);
  await expect(
    requireMatchingRiverTerms(process.cwd(), info, () =>
      source.replace(/TERMS_REVISION = '.+?'/, "TERMS_REVISION = '2000-01-01-0000000000000000'")
    )
  ).rejects.toThrow('published Terms');
  expect(readFileSync('scripts/ci/certify-rabbit-hunt.mjs', 'utf8')).toMatch(
    /await requireMatchingRiverTerms\(repoRoot\)[\s\S]*await createProductionE2EAccount/
  );
});

it('finishes all browser checks before propagating the startup error', async () => {
  const order: string[] = [];
  const late = Promise.resolve()
    .then(() => Promise.resolve())
    .then(() => order.push('ready'));
  await settleRiverBrowsers([Promise.reject(Error('stale')), late]).catch((err: Error) =>
    order.push(err.message)
  );
  expect(order).toEqual(['ready', 'stale']);
});
