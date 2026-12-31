import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CASH_HANDS,
  STANDALONE_RETIREMENT_DOOR,
  STANDALONE_ROLES,
  cashBooks,
  HEADS_UP_FEE_CENTS,
  oneWaitingTable,
  seatGameRefusal,
  standaloneSeatGame,
  endStandaloneTournament,
  standaloneRefusal,
  standaloneTournament,
  tournamentBooks,
} from '../../scripts/ci/standalone-club-case.mjs';
import { parse } from 'yaml';
// @ts-expect-error untyped CI module
import { decide } from '../../scripts/ci/certification-failure-streak.mjs';
import {
  CASH_OUT,
  LOGO_PNG,
  OWNER_STAKES,
  cashOutBooks,
  runStandaloneOwnerCases,
  settleStandaloneCashOuts,
  standaloneSchedule,
} from '../../scripts/ci/standalone-club-owner-case.mjs';
import {
  CASH_DESCRIPTIONS,
  passesByItself,
  settleRabbitHuntClub,
  verdict,
} from '../../scripts/ci/certify-rabbit-hunt.mjs';
import { validateMttBlindStructure } from '../../server/src/domain/tournamentBlindContract';
import { assertTournamentRpcConfig } from '../../src/lib/tournamentCreationRules';

const caseSource = readFileSync('scripts/ci/standalone-club-case.mjs', 'utf8');
const runner = readFileSync('scripts/ci/certify-rabbit-hunt.mjs', 'utf8');
const workflow = readFileSync('.github/workflows/standalone-club-certification.yml', 'utf8');

// The creation rules read the clock: tournaments start 6 AM to 11 PM Chicago.
beforeEach(() => vi.useFakeTimers({ now: new Date('2026-12-31T18:00:00Z'), toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

describe('one standalone club is certified from start to finish', () => {
  it('starts after every engine update and every daily run, with no timer of its own', () => {
    const wf = parse(workflow);
    expect(Object.keys(wf.on).sort()).toEqual(['workflow_dispatch', 'workflow_run']);
    // Heard when it ends: a run's title is not settled when it is requested, and
    // the first engine update after this workflow shipped was skipped for it.
    expect(wf.on.workflow_run.types).toEqual(['completed']);
    const condition = String(wf.jobs.certify.if);
    expect(condition).not.toContain('github.event.action');
    // The names it listens for are the ones really carried, and the title is
    // the one a sealed engine update really gives its Backup run.
    const backup = parse(readFileSync('.github/workflows/backup-engine.yml', 'utf8'));
    expect(wf.on.workflow_run.workflows).toEqual([backup.name, 'Rabbit Hunt Certification']);
    expect(backup['run-name']).toContain("format('Backup after seal {0}'");
    expect(backup.on.repository_dispatch.types).toContain('run-post-deploy-e2e');
    expect(condition).toContain(
      "startsWith(github.event.workflow_run.display_title, 'Backup after seal ')"
    );
    // A skipped run must never replace a waiting certificate.
    expect(wf.concurrency).toBeUndefined();
    expect(wf.jobs.certify.concurrency).toEqual({
      group: 'standalone-club-certification',
      'cancel-in-progress': false,
    });
    const daily = parse(readFileSync('.github/workflows/rabbit-hunt-certification.yml', 'utf8'));
    expect(daily.name).toBe('Rabbit Hunt Certification');
    expect(daily.on.schedule).toHaveLength(1);
    expect(JSON.stringify(daily)).not.toContain('--standalone-club');
    expect(workflow).toContain('run: node scripts/ci/certify-rabbit-hunt.mjs --standalone-club');
  });

  it('tells a person of its first failure, and never lets a run that certified nothing pass', () => {
    const { certify, 'certification-verdict': verdictJob } = parse(workflow).jobs;
    const streak = verdictJob.steps.find((s: { id?: string }) => s.id === 'streak');
    expect(streak.env.FIRST_FAILURE_ALERTS).toBe('yes');
    expect(certify.outputs.unknown).toContain("steps.unknown.outcome == 'success'");
    expect(verdictJob.if).toContain("needs.certify.outputs.unknown != 'true'");
    for (const previous of ['success', 'none', 'failure', 'unknown'])
      expect(decide({ result: 'failure', previous, firstFailure: true }).record).toBe(true);
    // A run a person cancelled is not a broken club, and the other certificates keep their rule.
    expect(decide({ result: 'cancelled', previous: 'success', firstFailure: true }).record).toBe(
      false
    );
    expect(decide({ result: 'failure', previous: 'success' }).record).toBe(false);
    expect(runner.match(/conclude\(/g)!.length).toBe(2);
  });

  it('waits out the break an engine update makes, and nothing that will not end by itself', () => {
    for (const reason of [
      'the engine health check did not answer',
      'the engine is in maintenance (thaw); certify after the thaw',
      'the platform is frozen, or its freeze could not be read',
    ])
      expect(passesByItself(reason), reason).toBe(true);
    for (const reason of [
      'tournaments are closed at this hour (Chicago)',
      'the standalone fixture retirement door is not installed yet',
      'the engine does not carry the feature yet (abc lacks #9233)',
    ])
      expect(passesByItself(reason), reason).toBe(false);
  });

  it("uses the owner's and the players' own doors, never the service creation door", () => {
    expect(caseSource).toContain("rpc(players.owner.token, 'fn_create_tournament_request'");
    expect(caseSource).toContain("rpc(players[role].token, 'fn_register_for_tournament_request'");
    expect(caseSource).toContain("rpc(players[role].token, 'atomic_table_buyin'");
    expect(caseSource).not.toContain('fn_create_seat_first_game_atomic');
    expect(caseSource).toContain('authorized_to_register === false');
  });

  it("opens Club Financials by the dashboard's own verified summary, in a club with no Diamond row", () => {
    const label = 'Verified Club Financial Summary';
    expect(caseSource).toContain(label);
    expect(readFileSync('src/components/dashboard/ClubFinancialDashboard.tsx', 'utf8')).toContain(
      `aria-label="${label}"`
    );
    expect(caseSource).toContain('club_diamond_wallets?club_id=eq.');
    expect(caseSource).toContain('Could Not Be');
  });

  it('writes a tournament the creation rules accept', () => {
    const event = standaloneTournament(0);
    expect(event).toMatchObject({ type: 'mtt', buyIn: 1, minPlayers: 3, isRebuy: false });
    expect(() =>
      validateMttBlindStructure(event.blindStructure, event.startingStack)
    ).not.toThrow();
    expect(() =>
      assertTournamentRpcConfig(standaloneTournament(), { surface: 'create' })
    ).not.toThrow();
    expect(event.startTime).toBe('1970-01-01T00:02:00.000Z');
    expect(CASH_HANDS).toBeGreaterThan(1);
  });
});

describe('the chips are counted to the cent', () => {
  const hands = [
    { rake_amount: '0.01', bbj_amount: '0.00' },
    { rake_amount: '0.01', bbj_amount: '0.00' },
  ];
  it('accepts wallets that lost exactly the rake, and nothing else', () => {
    const before = { A: 8, B: 8 };
    expect(cashBooks({ before, after: { A: 8.09, B: 7.89 }, hands }).ok).toBe(true);
    expect(cashBooks({ before, after: { A: 8.1, B: 7.89 }, hands }).ok).toBe(false);
    expect(cashBooks({ before, after: { A: 8.08, B: 7.89 }, hands }).ok).toBe(false);
  });
  it('an amount it cannot read is an error, never zero', () => {
    expect(() =>
      cashBooks({
        before: { A: 8 },
        after: { A: 8 },
        hands: [{ rake_amount: null, bbj_amount: 0 }],
      })
    ).toThrow(/Unreadable/);
  });

  const paid = {
    event: { prize_pool: '2.70', total_rake: '0.30' },
    entrants: [
      { position: 1, prize: '2.70' },
      { position: 2, prize: 0 },
      { position: 3, prize: 0 },
    ],
    escrow: { prize_balance: 0, bounty_balance: 0, fee_balance: 0 },
    before: { A: 7, B: 7, C: 7 },
    after: { A: 9.7, B: 7, C: 7 },
  };
  it('accepts one winner paid the whole pool', () => {
    expect(tournamentBooks(paid).ok).toBe(true);
  });
  it.each([
    ['the prize never reached a wallet', { after: { A: 7, B: 7, C: 7 } }],
    ['a cent stayed in escrow', { escrow: { ...paid.escrow, prize_balance: 0.01 } }],
    [
      'a place was not paid',
      { entrants: [{ position: 1, prize: 2.6 }, ...paid.entrants.slice(1)] },
    ],
    ['two players hold first', { entrants: paid.entrants.map((e) => ({ ...e, position: 1 })) }],
    ['a fee is missing', { event: { ...paid.event, total_rake: 0.2 } }],
  ])('refuses when %s', (_name, change) => {
    expect(tournamentBooks({ ...paid, ...change }).ok).toBe(false);
  });
});

describe('it creates nothing it could not finish or retire', () => {
  const day = new Date('2026-12-31T22:00:00Z'); // 4 PM Chicago
  const rpc =
    (door: unknown, frozen: unknown = false) =>
    async (name: string) =>
      name === STANDALONE_RETIREMENT_DOOR ? door : frozen;

  it('stands down until the retirement door is installed, during a freeze and overnight', async () => {
    expect(await standaloneRefusal(rpc({ available: true, cash_out: true }), day)).toBeNull();
    expect(await standaloneRefusal(rpc({ code: 'PGRST202' }), day)).toMatch(/not installed/);
    // The first door could not retire a club after an approved cash out.
    expect(await standaloneRefusal(rpc({ available: true }), day)).toMatch(/not installed/);
    expect(await standaloneRefusal(rpc({ available: true, cash_out: true }, true), day)).toMatch(
      /frozen/
    );
    expect(
      await standaloneRefusal(rpc({ available: true, cash_out: true }, { code: 'x' }), day)
    ).toMatch(/frozen/);
    expect(
      await standaloneRefusal(
        rpc({ available: true, cash_out: true }),
        new Date('2026-12-31T10:00:00Z')
      )
    ).toMatch(/closed at this hour/);
    expect(runner.indexOf('await standaloneRefusal(')).toBeLessThan(
      runner.indexOf('preparing = prepareFixture();')
    );
  });

  it('retires through the standalone door and waits out a busy lane', async () => {
    const answers = [{ message: 'CANCELLATION_BARRIER_BUSY' }, { success: true, club_id: 'club' }];
    const doors: string[] = [];
    const c = {
      svc: async () => [],
      sessionFor: async () => ({ token: 't', userId: 'owner' }),
      rpc: vi.fn(),
      svcRpc: async (name: string) => {
        doors.push(name);
        return answers.shift();
      },
    };
    const outcome = await settleRabbitHuntClub({
      c,
      clubId: 'club',
      clubName: 'Cert RH 12345678',
      ownerEmail: 'owner',
      memberIds: ['owner', 'a'],
      tableIds: [],
      note: () => {},
      sleep: async () => {},
      retireStandaloneFixture: true,
    });
    expect(outcome.settled).toBe(true);
    expect(doors).toEqual([STANDALONE_RETIREMENT_DOOR, STANDALONE_RETIREMENT_DOOR]);
    expect(c.rpc).not.toHaveBeenCalled();
  });

  it('a stranded club is sent to the same door by the description the database pins', () => {
    const door = readFileSync(
      'supabase/migrations/20261231041953_a_played_standalone_certification_club_retires.sql',
      'utf8'
    );
    expect(door).toContain(`'${CASH_DESCRIPTIONS.standalone}'`);
    expect(runner).toContain(
      'retireStandaloneFixture: club.description === CASH_DESCRIPTIONS.standalone,'
    );
  });

  it('closes an event that never started, once, and waits for the chairs to empty', async () => {
    const statuses = ['REGISTERING', 'REGISTERING', 'CANCELLED', 'CANCELLED'];
    const seats = [[{ table_id: 't' }], []];
    const rpc = vi.fn(async () => ({ body: { ok: true } }));
    const notes: Array<[string, boolean]> = [];
    await endStandaloneTournament({
      svc: async (path: string) =>
        path.startsWith('tournaments?')
          ? [{ status: statuses.shift() }]
          : path.startsWith('table_seats?')
            ? seats.shift()
            : [{ version: 4 }],
      rpc,
      ownerToken: 'owner',
      tournamentId: 'event',
      memberIds: STANDALONE_ROLES.slice(),
      sleep: async () => {},
      note: (name: string, ok: boolean) => notes.push([name, ok]),
    });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0]).toMatchObject([
      'owner',
      'fn_execute_managed_game_command',
      { p_action: 'close', p_expected_version: 4 },
    ]);
    expect(notes).toEqual([
      ['close the unfinished tournament', true],
      ['the tournament is over', true],
    ]);
  });
});

describe("an owner's Heads Up and Spin open with their table (#15344)", () => {
  it.each([
    ['sng', 2],
    ['spin', 3],
  ])('sends a %s the creation rules accept, never named like a board game', (type, seats) => {
    const event = standaloneSeatGame(type);
    expect(event).toMatchObject({ type, buyIn: 1, maxPlayers: seats, minPlayers: seats });
    expect(event.name).toMatch(/^Cert RH /);
    expect(() => assertTournamentRpcConfig(event, { surface: 'create' })).not.toThrow();
  });

  it('requires exactly one waiting table of the right size', () => {
    const table = { id: 't', status: 'waiting', max_players: 2 };
    expect(oneWaitingTable([table], 2)).toBe(true);
    for (const tables of [
      [],
      [table, table],
      [{ ...table, status: 'closed' }],
      [{ ...table, max_players: 9 }],
      { message: 'unreadable' },
    ])
      expect(oneWaitingTable(tables, 2)).toBe(false);
  });

  it('counts a Heads Up at its own fee', () => {
    const books = {
      event: { prize_pool: 1.9, total_rake: 0.1 },
      entrants: [
        { position: 1, prize: 1.9 },
        { position: 2, prize: 0 },
      ],
      escrow: { prize_balance: 0, bounty_balance: 0, fee_balance: 0 },
      before: { A: 6, B: 6 },
      after: { A: 7.9, B: 6 },
      players: 2,
      fee: HEADS_UP_FEE_CENTS,
    };
    expect(tournamentBooks(books).ok).toBe(true);
    expect(tournamentBooks({ ...books, escrow: { ...books.escrow, fee_balance: 0.1 } }).ok).toBe(
      false
    );
    expect(tournamentBooks({ ...books, players: 3 }).ok).toBe(false);
  });

  it('is UNKNOWN, never a pass, until the table door is installed; a failure still fails', async () => {
    expect(await seatGameRefusal(async () => null)).toBeNull();
    const unknown = await seatGameRefusal(async () => ({ code: 'PGRST202' }));
    expect(unknown).toMatch(/not installed yet/);
    const run = { gate: { carries: true }, cleanup: [], unknown };
    expect(verdict({ ...run, steps: [{ name: 'cash', ok: true }] }).conclusion).toBe('unknown');
    expect(verdict({ ...run, steps: [{ name: 'cash', ok: false }] }).conclusion).toBe('fail');
  });
});

describe('the owner runs the club the way a Midway host runs Midway', () => {
  const noon = Date.parse('2026-12-31T18:00:00Z');

  it('asks for the top of the ladder and both Lightning games of one band', () => {
    const names = OWNER_STAKES.map((s) => `${s.template} ${s.sb}/${s.bb}`);
    expect(names).toEqual(
      expect.arrayContaining(['classic 5/10', 'classic 50/100', 'madness 1/2', 'madness 0.5/1'])
    );
  });

  it('writes a recurring tournament the rules accept, past what the engine has already spawned', () => {
    const schedule = standaloneSchedule('club', noon);
    expect(schedule).toMatchObject({
      unionId: null,
      clubId: 'club',
      startTimesUtc: ['12:00'],
      timeZone: 'America/Chicago',
    });
    expect(schedule.daysOfWeek).toEqual([2]); // Thursday the 31st, five days on: Tuesday.
    expect(schedule.config).not.toHaveProperty('startTime');
    expect(() => assertTournamentRpcConfig(schedule.config, { surface: 'schedule' })).not.toThrow();
  });

  const paid = {
    before: 8,
    after: 6,
    amount: CASH_OUT,
    ownerWallet: 2,
    request: { status: 'approved', completed_at: 'now' },
    escrow: { released_at: 'now', release_type: 'completed' },
  };
  it('accepts a cash out whose every chip arrived', () => {
    expect(cashOutBooks(paid)).toBe(true);
  });
  it.each([
    ['the player lost a cent more', { after: 5.99 }],
    ['the chips never reached the owner', { ownerWallet: 0 }],
    ['the chips are still held', { escrow: { released_at: null } }],
    ['it was never finished', { request: { status: 'approved', completed_at: null } }],
    ['it was declined', { request: { status: 'rejected', completed_at: 'now' } }],
  ])('refuses when %s', (_name, change) => {
    expect(cashOutBooks({ ...paid, ...change })).toBe(false);
  });

  // The first run closed both Lightning games, was told ok, and they came back.
  it('closes every game it opened and then looks again, by the game and not its table', async () => {
    const steps: Array<[string, boolean]> = [];
    let id = 0;
    const run = (reopens: boolean) =>
      runStandaloneOwnerCases({
        clubId: 'club',
        players: { owner: { token: 't', userId: 'owner' } },
        svc: async (path: string) => (path.startsWith('tables?cluster_id') && reopens ? [{}] : []),
        rpc: async (_t: string, door: string) => ({
          status: 200,
          body:
            door === 'fn_cash_game_create'
              ? { table_id: `table-${id}`, game_id: `game-${id++}` }
              : {},
        }),
        one: async (path: string) =>
          path.startsWith('cash_games') ? { enabled: reopens, state: 'dormant' } : null,
        wallets: async () => ({}),
        part: async (name: string, body: () => Promise<void>) => {
          if (name === 'high stakes') await body();
        },
        step: (name: string, ok: boolean) => steps.push([name, ok]),
        owner: { closeGame: async () => ({ body: { ok: true } }) },
        onTable: () => {},
        onTournament: () => {},
        publicBase: '',
        sleep: async () => {},
      });
    await run(true);
    expect(steps.pop()).toEqual([expect.stringMatching(/stayed closed/), false]);
    await run(false);
    expect(steps.pop()).toEqual([expect.stringMatching(/stayed closed/), true]);
  });

  it('sends an image a browser can open', () => {
    expect(LOGO_PNG.subarray(1, 4).toString()).toBe('PNG');
  });

  it("before the club closes, answers a waiting request and empties the owner's wallet", async () => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const notes: Array<[string, boolean]> = [];
    await settleStandaloneCashOuts({
      svc: async (path: string) =>
        path.startsWith('cashout_requests')
          ? [{ id: 'request', amount: '1.00' }]
          : [{ agent_wallet_balance: '2.00' }],
      rpc: async (_token: string, door: string, args: Record<string, unknown>) => {
        calls.push([door, args]);
        return { status: 200, body: { success: true, results: [{ success: true }] } };
      },
      clubId: 'club',
      ownerId: 'owner',
      ownerToken: 't',
      playerId: 'a',
      note: (name: string, ok: boolean) => notes.push([name, ok]),
    });
    expect(calls.map(([door]) => door)).toEqual([
      'fn_cashout_release_v2',
      'fn_cashier_batch_transfer',
    ]);
    expect(calls[1][1].p_items).toMatchObject([
      { user_id: 'a', amount: 2, source: 'agent_wallet', destination: 'player_wallet' },
    ]);
    expect(notes.every(([, ok]) => ok)).toBe(true);
  });
});
