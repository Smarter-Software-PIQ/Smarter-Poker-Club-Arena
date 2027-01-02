import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CASH_HANDS,
  OPEN_HOURS,
  partialReason,
  runStandaloneClubCase,
  STANDALONE_ROLES,
  cashBooks,
  HEADS_UP_FEE_CENTS,
  oneWaitingTable,
  seatGameRefusal,
  standaloneSeatGame,
  endStandaloneTournament,
  play,
  standaloneRefusal,
  standaloneTournament,
  tournamentBooks,
} from '../../scripts/ci/standalone-club-case.mjs';
import { parse } from 'yaml';
import {
  PAYOUTS,
  asOwnersEvent,
  differentTerms,
  midwayCashKinds,
  midwayTournamentKinds,
} from '../../scripts/ci/standalone-club-midway-case.mjs';
// @ts-expect-error untyped CI module
import {
  PARTIAL_STEP,
  certificateConclusion,
  decide,
} from '../../scripts/ci/certification-failure-streak.mjs';
import {
  CASHES_OUT,
  CASH_OUT,
  GUARANTEE,
  LOGO_PNG,
  OWNER_STAKES,
  SCHEDULE_LEAD_MS,
  cashOutBooks,
  runStandaloneOwnerCases,
  settleStandaloneCashOuts,
  standaloneSchedule,
} from '../../scripts/ci/standalone-club-owner-case.mjs';
import {
  CASH_DESCRIPTIONS,
  passesByItself,
  settleStrandedRabbitHuntClub,
  verdict,
} from '../../scripts/ci/certify-rabbit-hunt.mjs';
import {
  emptyStandingClub,
  proveStandingClub,
  standingAccount,
  standingBooks,
  standingClub,
  standingEmail,
} from '../../scripts/ci/standing-certification-club.mjs';
import { closingBooks } from '../../scripts/ci/standalone-club-close-case.mjs';
import {
  bonusPaid,
  clearPrizes,
  spinBooks,
  spinPaid,
} from '../../scripts/ci/standalone-club-prize-case.mjs';
import { CERTIFICATE_LIMIT_MIN } from '../../scripts/ci/club-certificate-due.mjs';
import { validateMttBlindStructure } from '../../server/src/domain/tournamentBlindContract';
import { assertTournamentRpcConfig } from '../../src/lib/tournamentCreationRules';

const caseSource = readFileSync('scripts/ci/standalone-club-case.mjs', 'utf8');
const runner = readFileSync('scripts/ci/certify-rabbit-hunt.mjs', 'utf8');
const workflow = readFileSync('.github/workflows/standalone-club-certification.yml', 'utf8');

// The creation rules read the clock: tournaments start 6 AM to 11 PM Chicago.
beforeEach(() => vi.useFakeTimers({ now: new Date('2026-12-31T18:00:00Z'), toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

// No browser is opened here: what a screen does is not what these tests ask.
vi.mock('playwright', () => ({
  chromium: {
    launch: async () => {
      throw new Error('no browser in a unit test');
    },
  },
}));

describe('one standalone club is certified from start to finish', () => {
  it('starts once every cutover cycle and after every daily run, with no timer of its own', () => {
    const wf = parse(workflow);
    expect(Object.keys(wf.on).sort()).toEqual(['workflow_dispatch', 'workflow_run']);
    // Heard when it ends: a run's title is not settled when it is requested, and
    // the first engine update after this workflow shipped was skipped for it.
    expect(wf.on.workflow_run.types).toEqual(['completed']);
    const condition = String(wf.jobs.due.if);
    expect(condition).not.toContain('github.event.action');
    // The names it listens for are the ones really carried, and the title is
    // the one a sealed engine update really gives its Backup run.
    const backup = parse(readFileSync('.github/workflows/backup-engine.yml', 'utf8'));
    const stage = parse(readFileSync('.github/workflows/stage-engine-release.yml', 'utf8'));
    expect(wf.on.workflow_run.workflows).toEqual([
      backup.name,
      stage.name,
      'Rabbit Hunt Certification',
    ]);
    expect(condition).toContain("path == '.github/workflows/stage-engine-release.yml'");
    // Only an owed cycle, the daily run or a person starts it.
    expect(String(wf.jobs.certify.if)).toContain("needs.due.outputs.due == 'true'");
    expect(String(wf.jobs.certify.if)).not.toContain('stage-engine-release');
    // One question at a time, and the cycle is taken before the next is asked.
    expect(wf.jobs.due.concurrency).toEqual({
      group: 'standalone-club-certificate-due',
      'cancel-in-progress': false,
    });
    expect(wf.jobs.due.steps.at(-1).with.name).toBe('${{ steps.ask.outputs.cycle }}');
    expect(JSON.stringify(wf.jobs.due)).not.toContain('secrets.');
    expect(wf.jobs.certify['timeout-minutes']).toBe(CERTIFICATE_LIMIT_MIN);
    // What passed is kept only for a real pass, by the word the certificate itself says.
    const word = verdict({ gate: { carries: true }, steps: [{ ok: true }] } as never).conclusion;
    const kept = wf.jobs.certify.steps.filter((step: { if?: string }) =>
      step.if?.includes('needs.due.outputs.passed')
    );
    expect(kept).toHaveLength(2);
    for (const step of kept)
      expect(step.if).toContain(`steps.club.outputs.conclusion == '${word}'`);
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
      'this hour will not change by itself',
      'the standing certification club rules are not installed yet',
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

  it("opens Club Financials by the dashboard's own verified summary", () => {
    const label = 'Verified Club Financial Summary';
    expect(caseSource).toContain(label);
    expect(readFileSync('src/components/dashboard/ClubFinancialDashboard.tsx', 'utf8')).toContain(
      `aria-label="${label}"`
    );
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
  const rpc =
    (rules: unknown, frozen: unknown = false) =>
    async (name: string) =>
      name === 'fn_ca_is_standing_certification_identity' ? rules : frozen;

  it('stands down until its accounts are kept and during a freeze, at no hour of the day', async () => {
    for (const now of ['2026-12-31T22:00:00Z', '2026-12-31T04:30:00Z', '2026-12-31T10:00:00Z']) {
      vi.setSystemTime(new Date(now));
      expect(await standaloneRefusal(rpc(false)), now).toBeNull();
      expect(await standaloneRefusal(rpc({ code: 'PGRST202' }))).toMatch(/not installed/);
      expect(await standaloneRefusal(rpc(false, true))).toMatch(/frozen/);
      expect(await standaloneRefusal(rpc(false, { code: 'x' }))).toMatch(/frozen/);
    }
    expect(runner.indexOf('await standaloneRefusal(')).toBeLessThan(
      runner.indexOf('preparing = prepareFixture();')
    );
  });

  /** An event with somebody in it: an owner may not close it until they have left. */
  const unstarted = (leaves: boolean) => {
    const event = { status: 'REGISTERING', inside: ['C'] };
    const calls: string[] = [];
    const notes: unknown[][] = [];
    let now = Date.parse('2027-01-02T18:00:00Z');
    vi.setSystemTime(now);
    const run = () =>
      endStandaloneTournament({
        svc: async (path: string) =>
          path.startsWith('tournaments?')
            ? [{ status: event.status }]
            : path.startsWith('tournament_players?')
              ? event.inside.map((user_id) => ({ user_id }))
              : path.startsWith('table_seats?')
                ? []
                : [{ version: 1 }],
        rpc: async (token: string, fn: string) => {
          calls.push(`${token} ${fn}`);
          if (fn === 'fn_unregister_from_tournament') {
            if (leaves) event.inside = [];
            return { status: 200, body: leaves ? { ok: true } : { ok: false, reason: 'no' } };
          }
          if (event.inside.length)
            return { status: 200, body: { ok: false, reason: 'players_registered' } };
          event.status = 'CANCELLED';
          return { status: 200, body: { ok: true } };
        },
        ownerToken: 'owner',
        tournamentId: 'event',
        players: [{ userId: 'C', token: 'token-c' }],
        sleep: async (ms: number) => void vi.setSystemTime((now += ms)),
        note: (...told: unknown[]) => void notes.push(told),
      });
    return {
      run,
      calls,
      notes,
      minutes: () => (now - Date.parse('2027-01-02T18:00:00Z')) / 60_000,
    };
  };

  it('takes its player out of an event that never filled, then closes it (run 53332217293)', async () => {
    const t = unstarted(true);
    await t.run();
    expect(t.calls).toEqual([
      'token-c fn_unregister_from_tournament',
      'owner fn_execute_managed_game_command',
    ]);
    expect(t.notes.map(([, ok]) => ok)).toEqual([true, true]);
    expect(t.minutes()).toBeLessThan(1);
  });

  it('says why an event could not be called off after two minutes, not ten', async () => {
    const t = unstarted(false);
    await t.run();
    expect(t.notes).toEqual([
      ['call off the unfinished tournament', false, 'players_registered; C: no'],
    ]);
    expect(t.minutes()).toBeLessThanOrEqual(2.1);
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
            : path.startsWith('tournament_players?')
              ? []
              : [{ version: 4 }],
      rpc,
      ownerToken: 'owner',
      tournamentId: 'event',
      players: STANDALONE_ROLES.map((userId) => ({ userId, token: userId })),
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
      ['call off the unfinished tournament', true],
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

  it("writes a recurring tournament for today, minutes away, on the club's own clock", () => {
    const { schedule, start } = standaloneSchedule('club', noon);
    expect(schedule).toMatchObject({
      unionId: null,
      clubId: 'club',
      daysOfWeek: [4], // Thursday the 31st
      startTimesUtc: ['12:06'],
      timeZone: 'America/Chicago',
      config: { guaranteedPrize: GUARANTEE },
    });
    expect(start).toBe('2026-12-31T18:06:00.000Z');
    // Evening in Chicago is already tomorrow in UTC; the weekday is the club's.
    expect(standaloneSchedule('club', Date.parse('2027-01-01T01:00:30Z')).schedule).toMatchObject({
      daysOfWeek: [4],
      startTimesUtc: ['19:07'],
    });
    expect(schedule.config).not.toHaveProperty('startTime');
    expect(() => assertTournamentRpcConfig(schedule.config, { surface: 'schedule' })).not.toThrow();
    // More than three entries bring in, or the guarantee is never tested.
    expect(GUARANTEE * 100).toBeGreaterThan(3 * 90);
  });

  it('counts a guarantee as paid only when the winner had all of it', () => {
    const books = {
      event: { prize_pool: 5, total_rake: 0.3 },
      entrants: [
        { position: 1, prize: 5 },
        { position: 2, prize: 0 },
        { position: 3, prize: 0 },
      ],
      escrow: { prize_balance: 0, bounty_balance: 0, fee_balance: 0 },
      before: { A: 7, B: 7, C: 7 },
      after: { A: 12, B: 7, C: 7 },
      guarantee: 500,
    };
    expect(tournamentBooks(books).ok).toBe(true);
    expect(
      tournamentBooks({
        ...books,
        event: { ...books.event, prize_pool: 2.7 },
        entrants: [{ position: 1, prize: 2.7 }, ...books.entrants.slice(1)],
        after: { A: 9.7, B: 7, C: 7 },
      }).ok
    ).toBe(false);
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
        svc: async (path: string) =>
          path.includes('fade0000')
            ? [{ template_name: 'classic', variant: 'plo4', handedness: 6, sb: 1, bb: 2 }]
            : path.startsWith('tables?cluster_id') && reopens
              ? [{}]
              : [],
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

describe('every run plays in one club with the same accounts', () => {
  const owner = { userId: 'owner', token: 'owner-token' };
  const players = [
    { userId: 'a', token: 'a-token' },
    { userId: 'b', token: 'b-token' },
  ];

  it('creates an account once, and never one the residue sweep would take', async () => {
    const create = vi.fn(async () => ({ id: 'new' }));
    expect(await standingAccount({ svc: async () => [], role: 'Owner', create })).toEqual({
      id: 'new',
      email: 'ca-customization-cert-postdeploy-standing-owner@example.invalid',
      created: true,
    });
    const svc = async () => [{ id: 'kept', status: 'active' }];
    expect((await standingAccount({ svc, role: 'Owner', create })).id).toBe('kept');
    expect(create).toHaveBeenCalledTimes(1);
    // An unreadable answer is never "no account".
    await expect(
      standingAccount({ svc: async () => ({ code: 'x' }), role: 'A', create })
    ).rejects.toThrow(/could not read/);
    const migration = readFileSync(
      'supabase/migrations/20261231231956_the_club_certificate_keeps_one_club_and_its_accounts.sql',
      'utf8'
    );
    const prefix = standingEmail('').replace('@example.invalid', '');
    expect(migration.split(`NOT LIKE '${prefix}%'`)).toHaveLength(3);
    expect(readFileSync('scripts/ci/production-e2e-account.mjs', 'utf8')).toContain(
      'standing ? standingEmail(standing) :'
    );
  });

  it('refuses any club but its own private one', async () => {
    const description = CASH_DESCRIPTIONS.standalone;
    const club = { id: 'c', description, is_public: false };
    const read = (rows: unknown) =>
      standingClub({ svc: async () => rows, ownerId: 'owner', description });
    expect(await read([])).toBeNull();
    expect(await read([club])).toEqual(club);
    for (const rows of [
      [club, club],
      [{ ...club, description: 'Another' }],
      [{ ...club, is_public: true }],
      { code: 'x' },
    ])
      await expect(read(rows)).rejects.toThrow();
  });

  it('is never retired by the sweep that settles a dead rabbit hunt run', async () => {
    await expect(
      settleStrandedRabbitHuntClub({
        environment: {
          SUPABASE_URL: 'https://db',
          SUPABASE_SERVICE_ROLE_KEY: 'k',
          VITE_SUPABASE_ANON_KEY: 'k',
        },
        fetchImpl: async () => ({
          json: async () => [
            {
              id: 'club',
              owner_id: 'owner',
              name: 'Cert RH 12345678',
              description: CASH_DESCRIPTIONS.standalone,
              lifecycle_status: 'active',
            },
          ],
        }),
        clubId: 'club',
        ownerId: 'owner',
        isReserved: () => true,
      })
    ).rejects.toThrow(/Refusing to settle club/);
  });

  /** A club in this state, put away; what was done, in order. */
  const empty = async (state: Record<string, unknown[]>) => {
    const done: string[] = [];
    const notes: Array<[string, boolean]> = [];
    const settled = await emptyStandingClub({
      svc: async (path: string) => {
        const table = path.split('?')[0];
        let rows = path.includes('tournament_type=in.')
          ? (state.boards ?? [])
          : (state[table] ?? []);
        if (path.includes('membership_lifecycle_status=eq.active'))
          rows = rows.filter((row) => !(row as { ended?: boolean }).ended);
        // A seat, a table and a game are gone once they have been dealt with.
        if (['table_seats', 'tables', 'cash_games'].includes(table)) state[table] = [];
        return rows;
      },
      rpc: async (_token: string, door: string) => {
        done.push(door);
        return { body: { ok: true, success: true } };
      },
      clubId: 'club',
      owner,
      players,
      leave: async (who: { userId: string }) => void done.push(`leave ${who.userId}`),
      close: async (kind: string, id: string) => {
        done.push(`close ${kind} ${id}`);
        return { body: { ok: true } };
      },
      endTournament: async (id: string) => void done.push(`end ${id}`),
      putHorsesAway: async () => void done.push('horses'),
      settleCashOuts: async () => void done.push('cash outs'),
      clearPrizes: async () => void done.push('prizes'),
      putRolesBack: async () => void done.push('roles'),
      note: (name: string, ok: boolean) => notes.push([name, ok]),
      sleep: async () => {},
    });
    return { settled, done, notes };
  };

  it('puts away what a run that died left behind, chips off the tables first', async () => {
    const { settled, done } = await empty({
      tournament_schedules: [{ id: 's', name: 'Weekly' }],
      tournaments: [{ id: 't' }],
      table_seats: [{ user_id: 'a', table_id: 'x' }],
      club_members: [
        { user_id: 'a', chip_balance: '7.50' },
        { user_id: 'b', chip_balance: 0 },
      ],
      tables: [{ id: 'x' }],
      cash_games: [{ id: 'g' }],
    });
    expect(settled).toBe(true);
    expect(done).toEqual([
      'horses',
      'fn_delete_tournament_schedule',
      'end t',
      'leave a',
      'cash outs',
      'prizes',
      'roles',
      'fn_club_wallet_claim_back',
      'close table x',
    ]);
  });

  it('changes nothing in an empty club', async () => {
    const { settled, done } = await empty({});
    expect([settled, done]).toEqual([true, ['horses', 'cash outs', 'prizes', 'roles']]);
  });

  it('is not stopped by the record a Horse leaves behind when its visit has ended', async () => {
    const { settled, done } = await empty({
      club_members: [
        { user_id: 'horse', chip_balance: 0, ended: true },
        { user_id: 'a', chip_balance: 3 },
      ],
    });
    expect(settled).toBe(true);
    expect(done).toContain('fn_club_wallet_claim_back');
  });

  it("never takes the chips of somebody who is not one of the run's players", async () => {
    await expect(
      empty({ club_members: [{ user_id: 'stranger', chip_balance: 5 }] })
    ).rejects.toThrow(/somebody else is a member/);
  });

  const open = {
    wallet_chips: '99999.57',
    running_tables: 0,
    active_tournaments: 0,
    active_cash_games: 0,
    active_tournament_schedules: 0,
    pending_managed_commands: 0,
    // Diamond Spins and its four bonus games are on in every new club.
    open_obligations: 5,
    active_diamond_games: 5,
  };
  const books = (change = {}, retired = [{ amount: 0.3 }, { amount: '0.13' }]) =>
    standingBooks({
      before: { chips: 100000 },
      after: { chips: open.wallet_chips, open: { ...open, ...change } },
      retired,
    }).ok;
  it('passes only an empty club whose every chip is still there or retired', () => {
    expect(books()).toBe(true);
    expect(books({}, [{ amount: 0.3 }])).toBe(false);
    for (const key of Object.keys(open).slice(1)) expect(books({ [key]: 6 }), key).toBe(false);
  });

  // The first live run (2026-12-31) closed every waiting board, the engine
  // posted them again, and the run failed for the club being open.
  it('a board nobody has sat at is the club being open, and nothing else is', () => {
    const withBoards = (boards: number, change = {}) =>
      standingBooks({
        before: { chips: 100000 },
        after: {
          chips: open.wallet_chips,
          boards,
          open: {
            ...open,
            running_tables: 12,
            active_tournaments: 12,
            open_obligations: 17,
            ...change,
          },
        },
        retired: [{ amount: 0.43 }],
      }).ok;
    expect(withBoards(12)).toBe(true);
    expect(withBoards(11)).toBe(false);
    expect(withBoards(12, { running_tables: 13 })).toBe(false);
  });

  it('leaves a waiting board alone, and ends every other event', async () => {
    const { done } = await empty({
      tournaments: [{ id: 't' }, { id: 'b' }],
      boards: [{ id: 'b' }],
    });
    expect(done.filter((step) => step.startsWith('end '))).toEqual(['end t']);
  });

  it('reads again while the last rake is still on its way, and then says so', async () => {
    const reads = [{ amount: 0.3 }];
    const notes: Array<[string, boolean]> = [];
    const prove = (reads_: unknown[][]) =>
      proveStandingClub({
        before: { at: '2026-12-31T00:00:00+00:00', chips: 100000 },
        svc: async (path: string) =>
          path.includes('category=eq.burn') ? (reads_.length > 1 ? reads_.shift() : reads_[0]) : [],
        rpc: async () => ({ body: open }),
        clubId: 'club',
        ownerToken: 't',
        note: (name: string, ok: boolean) => notes.push([name, ok]),
        sleep: async () => {},
      });
    expect((await prove([reads, [...reads, { amount: 0.13 }]])).ok).toBe(true);
    expect((await prove([reads])).ok).toBe(false);
    expect(notes.map(([, ok]) => ok)).toEqual([true, false]);
  });

  it('empties the club before a run is funded and after it, and proves it', () => {
    const before = runner.indexOf('const emptied = await emptyStandingClub({');
    expect(before).toBeGreaterThan(0);
    expect(runner.indexOf('S.before = await clubReading(')).toBeGreaterThan(before);
    expect(runner.indexOf('S.before = await clubReading(')).toBeLessThan(
      runner.indexOf("rpc(P.owner.token, 'fn_cashier_batch_transfer'")
    );
    expect(runner).toContain('await emptyStandingClub({ ...S.standing, note });');
    expect(runner).toContain('await proveStandingClub({');
  });
});

describe('Diamond Spins and a promo are counted back', () => {
  const chips = (amount: number) => ({ outcome: { kind: 'chips', amount } });
  it('reads what a spin paid, from the wheel or from its upgrade', () => {
    expect(spinPaid(chips(0.02))).toEqual({ chips: 2, card: null, bonus: null });
    expect(spinPaid({ outcome: { kind: 'upgrade' }, secondary: chips(0.04) }).chips).toBe(4);
    const bonus = { id: 'b', game: 'crash', base_diamonds: 2 };
    expect(spinPaid({ outcome: { kind: 'bonus' }, bonus })).toEqual({
      chips: 0,
      card: null,
      bonus,
    });
    expect(
      spinPaid({ outcome: { kind: 'diamonds', amount: 2, cards: { award_id: 'c' } } })
    ).toEqual({ chips: 0, card: 'c', bonus: null });
  });

  it('reads what a bonus paid where each game says it, and never takes silence for nothing', () => {
    expect(bonusPaid({ ok: true, outcome: { payout_chips: 0.03 } })).toBe(3);
    expect(bonusPaid({ ok: true, outcome: null, payout_chips: 0 })).toBe(0);
    expect(() => bonusPaid({ ok: true, outcome: null })).toThrow('did not say');
  });

  const spin = {
    before: { playerChips: 3, playerDiamonds: 20, clubChips: 99990, ownerDay: 0 },
    after: { playerChips: 3.02, playerDiamonds: 18, clubChips: 99989.98, ownerDay: 2 },
    entry: 2,
    chips: 2,
    diamonds: 0,
  };
  it('balances the player, the club and the owner', () => {
    expect(spinBooks(spin).ok).toBe(true);
    expect(
      spinBooks({
        ...spin,
        chips: 0,
        diamonds: 3,
        after: { playerChips: 3, playerDiamonds: 21, clubChips: 99990, ownerDay: -1 },
      }).ok
    ).toBe(true);
  });
  it.each([
    ['the prize never reached the player', { playerChips: 3 }],
    ['the club paid nothing', { clubChips: 99990 }],
    ['the entry was not taken', { playerDiamonds: 20 }],
    ["the entry never reached the owner's day", { ownerDay: 0 }],
  ])('refuses when %s', (_what, change) => {
    expect(spinBooks({ ...spin, after: { ...spin.after, ...change } }).ok).toBe(false);
  });

  it('finishes a prize a dead run left behind before the chips go back', async () => {
    const calls: string[] = [];
    const notes: Array<[string, boolean]> = [];
    await clearPrizes({
      svc: async (path: string) =>
        path.startsWith('club_members')
          ? [{ membership_lifecycle_status: 'active' }]
          : path.startsWith('wheel_card_awards')
            ? [{ id: 'card' }]
            : [{ id: 'award', game: 'plinko', base_diamonds: 4 }],
      rpc: async (_token: string, door: string, args: Record<string, unknown>) => {
        calls.push(door);
        if (door === 'fn_diamond_game_commit') return { body: { commit_id: 'ticket' } };
        if (door === 'fn_wheel_bonus_start')
          expect(args).toMatchObject({ p_award_id: 'award', p_commit_id: 'ticket', p_denom: 4 });
        return door === 'fn_ca_give_up_promo'
          ? { body: { success: false, code: 'nothing_locked' } }
          : { body: { ok: true } };
      },
      clubId: 'club',
      players: [{ userId: 'a', token: 't' }],
      note: (name: string, ok: boolean) => notes.push([name, ok]),
    });
    expect(calls).toEqual([
      'fn_wheel_diamond_cards_pick',
      'fn_diamond_game_commit',
      'fn_wheel_bonus_start',
      'fn_ca_give_up_promo',
    ]);
    expect(notes.map(([, ok]) => ok)).toEqual([true, true]);
  });

  // The first live run (2026-12-31) emptied the club before anybody had joined
  // it, and every door refused a player who was not a member.
  it.each([[[]], [[{ membership_lifecycle_status: 'departed' }]]])(
    'asks nothing of a player who is not in the club (%j)',
    async (rows) => {
      const refuse = () => {
        throw Error('a door was asked about somebody outside the club');
      };
      await clearPrizes({
        svc: async (path: string) => (path.startsWith('club_members') ? rows : refuse()),
        rpc: async () => refuse(),
        clubId: 'club',
        players: [{ userId: 'a', token: 't' }],
        note: refuse,
      });
    }
  );
});

describe('a standalone club opens everything Midway runs', () => {
  it('takes one of every kind of cash game, at its highest stake', () => {
    const game = { template_name: 'classic', variant: 'plo5', handedness: 6 };
    const kinds = midwayCashKinds([
      { ...game, sb: 0.1, bb: 0.2 },
      { ...game, sb: 2, bb: 5 },
      { template_name: 'madness', variant: 'nlh', handedness: 6, sb: 0.5, bb: 1 },
    ]);
    expect(kinds).toHaveLength(2);
    expect(kinds[0]).toMatchObject({ variant: 'PLO5', sb: 2, bb: 5, handedness: 6 });
    expect(kinds[1]).toMatchObject({ template: 'madness', handedness: null, mustMove: true });
  });

  const config = {
    name: 'Monday Knockout',
    type: 'progressive_bounty',
    gameVariant: 'nlh',
    buyIn: 30,
    startingStack: 10000,
    tableSize: 9,
    guaranteedPrize: 1000,
    isRebuy: true,
    isReentry: true,
    rebuyCost: 30,
    addOnAvailable: true,
    addonCost: 30,
    lateRegistrationLevels: 10,
    bountyAmount: 15,
    bigBlindAnte: true,
    minPlayers: 4,
    maxPlayers: 500,
    horsesToRegister: 0,
    midwayWeeklyTerms: { name: 'Monday Knockout' },
    blindStructure: standaloneTournament(0).blindStructure,
  };
  it("sends the owner's form what the creation rules accept, and nothing only the engine writes", () => {
    const start = { startTime: '2026-12-31T19:00:00.000Z', name: 'Cert RH progressive bounty' };
    const event = asOwnersEvent(config, start);
    expect(event).toMatchObject({ type: 'progressive_bounty', gameVariant: 'NLH', ...start });
    expect(Object.keys(event).filter((key) => /midway|horse/i.test(key))).toEqual([]);
    expect(() => assertTournamentRpcConfig(event, { surface: 'create' })).not.toThrow();
    // Midway's schedules name their payouts; the door takes the places themselves.
    const engine = readFileSync('server/src/services/ScheduledTournamentService.ts', 'utf8');
    for (const [name, shares] of Object.entries(PAYOUTS)) {
      const preset = engine.slice(engine.indexOf(`  ${name}: [`)).split('],')[0];
      expect([...preset.matchAll(/percentage: ([\d.]+)/g)].map((m) => Number(m[1]))).toEqual(
        shares
      );
      const named = asOwnersEvent({ ...config, payoutPreset: name }, start);
      expect(named.payoutStructure.map((row: { percentage: number }) => row.percentage)).toEqual(
        shares
      );
    }
    const satellite = asOwnersEvent(
      { ...config, type: 'satellite', satelliteTargetName: 'x', satelliteSeats: 1 },
      { ...start, satelliteTargetId: 'target' }
    );
    expect(satellite).toMatchObject({
      type: 'mtt',
      satelliteTargetId: 'target',
      satelliteSeats: 1,
    });
    expect(satellite).not.toHaveProperty('satelliteTargetName');
  });

  it('opens a satellite last, so there is an event for it to feed', () => {
    const kinds = midwayTournamentKinds([
      { id: '1', config: { ...config, type: 'satellite' } },
      { id: '2', config },
      { id: '3', config },
    ]);
    expect(kinds.map(({ schedule }) => schedule.id)).toEqual(['2', '1']);
  });

  const own = {
    game_type: 'NLH',
    buy_in_amount: 27,
    buy_in_fee: 3,
    starting_chips: 10000,
    table_size: 9,
    guaranteed_prize: '1000.00',
    is_rebuy: true,
    is_reentry: true,
    rebuy_cost: 30,
    add_on_available: true,
    addon_cost: 30,
    late_reg_levels: 10,
    is_bounty: true,
    is_pko: true,
    is_mystery_bounty: false,
    bounty_amount: 15,
    big_blind_ante: true,
    satellite_seats: null,
  };
  const midwayEvent = { buy_in_amount: 9, buy_in_fee: 1 };
  it('passes the same tournament on the same terms', () => {
    expect(differentTerms(config, own, midwayEvent)).toEqual([]);
    // A repeated blind level is counted once, for Midway's own events as well.
    const stored = { ...own, late_reg_levels: 9 };
    expect(differentTerms(config, stored, { ...midwayEvent, late_reg_levels: 9 })).toEqual([]);
    expect(differentTerms(config, stored, { ...midwayEvent, late_reg_levels: 8 })).toHaveLength(1);
  });
  it.each([
    ['half the guarantee', { guaranteed_prize: 500 }],
    ['no re-entry', { is_reentry: false }],
    ['an ordinary bounty', { is_pko: false }],
    ['another price', { buy_in_amount: 36, buy_in_fee: 4 }],
    ['a higher fee', { buy_in_amount: 26, buy_in_fee: 4 }],
  ])('names %s', (_what, change) => {
    expect(differentTerms(config, { ...own, ...change }, midwayEvent)).toHaveLength(1);
  });

  it('only ever reads Midway', () => {
    const source = readFileSync('scripts/ci/standalone-club-midway-case.mjs', 'utf8');
    const uses = source.split('\n').filter((line) => line.includes('${MIDWAY}'));
    expect(uses).toHaveLength(2);
    expect(source.match(/p_club_id: (\w+)/g)).toEqual(['p_club_id: clubId']);
  });
});

describe('the player who cashes out never plays on promo chips', () => {
  // A player given any promo chip waits 14 days to cash out (the owner's rule),
  // and these accounts are kept, so one promo would fail every later run.
  it('is not the one who spins, and not the one who is paid a promo', () => {
    const prizes = readFileSync('scripts/ci/standalone-club-prize-case.mjs', 'utf8');
    expect(CASHES_OUT).toBe('C');
    expect(prizes).not.toMatch(/players\.C|'C'/);
  });
});

describe('the certificate closes a club for good', () => {
  const closed = {
    closed: 99999.9,
    club: { lifecycle_status: 'retired', chip_treasury: 0 },
    retired: [{ amount: 0.1 }, { amount: '99999.90' }],
    tables: [] as unknown[],
    events: [] as unknown[],
  };
  it('passes only when the whole opening grant is out of circulation and nothing came back', () => {
    expect(closingBooks(closed).ok).toBe(true);
    for (const change of [
      { retired: [{ amount: 99999.9 }] },
      { retired: [...closed.retired, { amount: 0.01 }] },
      { club: { lifecycle_status: 'active', chip_treasury: 0 } },
      { club: { lifecycle_status: 'retired', chip_treasury: 5 } },
      { tables: [{ id: 't' }] },
      { events: [{ id: 'e' }] },
      // No fee was taken: the game that makes it a played club was never played.
      { closed: 100000, retired: [{ amount: 100000 }] },
    ])
      expect(closingBooks({ ...closed, ...change }).ok, JSON.stringify(change)).toBe(false);
  });

  it('closes through the door the owner has, and never through a service door', () => {
    const source = readFileSync('scripts/ci/standalone-club-close-case.mjs', 'utf8');
    expect(source).toContain("rpc(owner.token, 'fn_close_played_club'");
    expect(source).not.toMatch(/svcRpc|fn_ca_retire/);
    expect(readFileSync('src/services/ClubsService.ts', 'utf8')).toContain(
      "rpc('fn_close_played_club'"
    );
  });
});

describe('every part of the certificate is run by it', () => {
  // Written here and called from nowhere, a case proves nothing.
  it.each([
    ['runIsolationCase', './standalone-club-isolation-case.mjs'],
    ['runStandaloneRoleCases', './standalone-club-roles-case.mjs'],
    ['createClubThroughTheScreens', './standalone-club-create-case.mjs'],
    ['createGamesThroughTheScreens', './standalone-club-create-case.mjs'],
    ['runClosingCase', './standalone-club-close-case.mjs'],
    ['runMessengerChipsCase', './standalone-club-messenger-case.mjs'],
    ['runHorsesCase', './standalone-club-horses-case.mjs'],
    ['runHorseEventsCase', './standalone-club-horse-events-case.mjs'],
  ])('%s', (name, file) => {
    expect(caseSource).toContain(`import('${file}')`);
    expect(caseSource).toMatch(new RegExp(`await ${name}\\(`));
  });

  it('puts the roles back before the club is emptied, and keeps no picture', () => {
    expect(runner).toContain('putRolesBack: (note) =>');
    expect(runner).toContain('putHorsesAway: (note) =>');
    expect(runner).toContain('/storage/v1/object/club-assets');
    expect(caseSource).toContain('remove: removePictures');
  });

  it('a club the screen could not make is still made, played in and closed', () => {
    const source = readFileSync('scripts/ci/standalone-club-close-case.mjs', 'utf8');
    expect(source.indexOf('openClub({ owner, name')).toBeLessThan(
      source.indexOf("rpc(owner.token, 'fn_create_club_atomic'")
    );
    expect(source).toContain('clubId: error.clubId');
  });
});

describe('the players of the certificate', () => {
  // January 1, 2027: a player who closed one street and opened the next within a quarter
  // second was told 429 and never asked again, so the clock played his hands.
  it('asks again with the same key when the engine says too soon, and stops at any other answer', async () => {
    class Socket {
      static all: Socket[] = [];
      onmessage?: (event: { data: string }) => Promise<void>;
      constructor() {
        Socket.all.push(this);
      }
      send() {}
      close() {}
    }
    vi.stubGlobal('WebSocket', Socket);
    try {
      const answers = [
        { status: 429, body: { success: false } },
        { status: 429, body: { success: false } },
        { status: 400, body: { success: false } },
        { status: 200, body: { success: true } },
      ];
      const asked: { action: string; idempotencyKey: string }[] = [];
      const engine = vi.fn(async (_token, _path, body) => {
        asked.push(body);
        return answers[asked.length - 1];
      });
      const game = play({
        tableId: 't',
        players: [{ userId: 'A', token: 'x' }],
        engine,
        patch: { applyPatch: () => {} },
        actions: ['check', 'call'],
      });
      const state = { current_player: 'A', action_context: 'c1', hand_number: 7 };
      await Socket.all[0].onmessage!({ data: JSON.stringify({ type: 'SNAPSHOT', state }) });
      game.stop();
      expect(asked.map(({ action }) => action)).toEqual(['check', 'check', 'check', 'call']);
      expect(new Set(asked.slice(0, 3).map((one) => one.idempotencyKey)).size).toBe(1);
      expect(asked[3].idempotencyKey).not.toBe(asked[0].idempotencyKey);
      expect(game.hands).toEqual([7]);
      game.check();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('a run of the Horses alone', () => {
  // 2027-01-01: the engine that carried Horses went live at 10 PM, when tournaments close, and the whole
  // certificate stood down without trying them. It has to be green and still never count as a certificate.
  const source = readFileSync('scripts/ci/standalone-club-case.mjs', 'utf8');

  it('always answers that the whole club was not certified', () => {
    expect(source).toMatch(
      /if \(only === ONLY_HORSES\) \{[^}]*await horses\(\), await horseEvents\(\)[^}]*\|\| 'this run was asked for the Horses alone' \}/
    );
    expect(source).toMatch(/for \(const run of \[horses, horseEvents\]\)/);
    expect(
      verdict({
        gate: { carries: true },
        steps: [{ name: 'horses', ok: true }],
        cleanup: [],
        unknown: 'this run was asked for the Horses alone',
      } as never).conclusion
    ).toBe('unknown');
  });

  it('is asked for by hand only', () => {
    const workflow = readFileSync('.github/workflows/standalone-club-certification.yml', 'utf8');
    expect(workflow).toContain('CERT_ONLY: ${{ inputs.only }}');
    expect(runner).toContain('const only = standalone ? String(process.env.CERT_ONLY');
  });
});

describe('the certificate at night', () => {
  afterEach(() => vi.unstubAllGlobals());
  /** Every door this run knocked on, with every answer empty: only what is tried matters. */
  const doorsTriedAt = async (now: string) => {
    vi.setSystemTime(new Date(now));
    vi.stubGlobal(
      'WebSocket',
      class {
        close() {}
      }
    );
    const doors = new Set<string>();
    const names: string[] = [];
    const door = async (_token: unknown, name: string) => (
      doors.add(name),
      { status: 200, body: { ok: name === 'fn_set_club_min_cashout' } }
    );
    const person = { userId: 'u', token: 't' };
    const result = await runStandaloneClubCase({
      tableId: 't',
      clubId: 'c',
      clubName: 'Cert',
      players: { owner: person, A: person, B: person, C: person },
      closer: async () => person,
      stop: {
        draining: false,
        arm: async () => {},
        drain: async () => {},
        seat: async (run: () => unknown) => run(),
      },
      // Enough of a club for two players to reach the chairs, and nothing more.
      svc: async (path: string) =>
        /^(?:tables|club_members)\?/.test(path)
          ? [{ id: 't', status: 'waiting', min_buy_in: 5, chip_balance: 8 }]
          : [],
      svcRpc: async () => null,
      rpc: door,
      engine: async () => ({ status: 200, body: {} }),
      sleep: async (ms: number) => void vi.setSystemTime(Date.now() + ms),
      step: (name: string) => void names.push(name),
      origin: 'https://x',
      browserId: () => 'b',
      buyIn: () => 1,
      ownerApi: () => ({
        upload: async () => ({ status: 500 }),
        patch: async () => ({ status: 500 }),
        remove: async () => ({ status: 500 }),
        fetchBytes: async () => null,
      }),
      publicBase: 'https://x',
      request: async () => ({ status: 200, body: [] }),
      removePictures: async () => {},
    } as never);
    return { result: result as { unknown: string | null; partial: string | null }, doors, names };
  };
  const TIMED = ['fn_create_tournament_schedule_request'];
  const ANY_HOUR = ['atomic_table_buyin', 'fn_cashout_request_v2', 'fn_diamond_spins_owner_terms'];

  it.each([
    ['4:20 AM', '2026-12-31T10:20:00Z', false, false],
    ['1:20 AM', '2026-12-31T07:20:00Z', false, true],
    ['10:10 PM', '2027-01-01T04:10:00Z', true, true],
    ['noon', '2026-12-31T18:00:00Z', true, true],
  ])('at %s tries everything the hour allows', async (_name, now, timed, seat) => {
    const { doors, names, result } = await doorsTriedAt(now);
    for (const door of ANY_HOUR) expect([...doors], door).toContain(door);
    for (const door of TIMED) expect(doors.has(door), door).toBe(timed);
    expect(doors.has('fn_create_tournament_request')).toBe(timed || seat);
    expect(names.some((name) => name.startsWith('closing a club'))).toBe(seat);
    for (const part of ['another club', 'roles', 'messenger chips', 'owner screens'])
      expect(
        names.some((name) => name.startsWith(part)),
        part
      ).toBe(true);
    if (_name === 'noon') expect(result.partial).toBeNull();
    else
      expect(result.partial).toMatch(
        /^every part that can run at this hour passed; tournaments are closed \(left out: /
      );
  });

  it("opens each kind of game only inside the platform's own hours, with time to finish", () => {
    const daily = readFileSync('server/src/maintenance/dailyWindow.ts', 'utf8');
    const rule = (name: string) => daily.match(new RegExp(`${name}: '(\\d\\d:\\d\\d)'`))![1];
    const minutes = (at: string) => Number(at.slice(0, 2)) * 60 + Number(at.slice(3));
    for (const [first] of Object.values(OPEN_HOURS)) expect(first).toBe(rule('windowEnd'));
    // The latest start each makes: two or six minutes ahead, and 55.
    const last = minutes(rule('lastTournamentStart'));
    expect(minutes(OPEN_HOURS.timed[1]) + SCHEDULE_LEAD_MS / 60_000).toBeLessThan(last);
    expect(minutes(OPEN_HOURS.hourAhead[1]) + 55).toBeLessThan(last);
    expect(minutes(OPEN_HOURS.seat[1]) + 20).toBeLessThan(minutes(rule('spinSngStop')));
  });

  it('is green, never a certificate, and a part that fails fails it', () => {
    const run = {
      gate: { carries: true },
      cleanup: [],
      unknown: null,
      partial: partialReason(['the tournament']),
    };
    const green = verdict({ ...run, steps: [{ name: 'cash', ok: true }] } as never);
    expect(green).toEqual({
      conclusion: 'partial',
      reason:
        'every part that can run at this hour passed; tournaments are closed (left out: the tournament)',
    });
    expect(verdict({ ...run, steps: [{ name: 'cash', ok: false }] } as never).conclusion).toBe(
      'fail'
    );
    expect(
      verdict({
        ...run,
        steps: [{ name: 'cash', ok: true }],
        cleanup: [{ step: 'empty the club', ok: false }],
      } as never).conclusion
    ).toBe('fail');
    expect(runner).toContain("return v.conclusion === 'fail' ? 1 : 0;");
  });

  it('keeps nothing as passed, closes no alert, and does not end a streak', () => {
    const { certify } = parse(workflow).jobs;
    const step = certify.steps.find((one: { id?: string }) => one.id === 'partial');
    expect(step.name).toBe(PARTIAL_STEP);
    expect(step.if).toBe("${{ success() && steps.club.outputs.conclusion == 'partial' }}");
    // The verdict job is not sent for it (its condition is pinned above), nor is it kept.
    expect(certify.outputs.unknown).toContain("steps.partial.outcome == 'success'");
    for (const one of certify.steps.filter((each: { name?: string }) =>
      /Passed$|^Keep What/.test(each.name ?? '')
    ))
      if (one.id !== 'partial') expect(one.if).toContain("conclusion == 'pass'");
    const jobs = (name: string) => ({
      jobs: [{ name: 'certify', conclusion: 'success', steps: [{ name, conclusion: 'success' }] }],
    });
    expect(certificateConclusion(jobs(PARTIAL_STEP), 'certify')).toBeNull();
    expect(certificateConclusion(jobs('Install Dependencies'), 'certify')).toBe('success');
  });
});
