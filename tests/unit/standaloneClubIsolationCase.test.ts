import { describe, expect, it, vi } from 'vitest';
import {
  clientReads,
  doorRefused,
  privateDoors,
  privateReads,
  readRefused,
  runIsolationCase,
  strangerInvite,
} from '../../scripts/ci/standalone-club-isolation-case.mjs';

const CLUB = 'c1';
const outsider = { token: 'outsider', userId: 'u-out' };
const owner = { token: 'owner', userId: 'u-own' };

interface Answer {
  status: number;
  body: unknown;
}

/** A club with something of everything, and a database that answers a stranger as told. */
function run(answers: { read?: (path: string) => Answer; door?: (fn: string) => Answer } = {}) {
  const steps: { name: string; ok: boolean; detail: unknown }[] = [];
  const svc = vi.fn(async (path: string) => {
    if (path.includes(`user_id=eq.${outsider.userId}`)) return [];
    return [{ id: 'row', user_id: 'somebody', min_buy_in: 40 }];
  });
  const request = vi.fn(
    async (_token: string, path: string) => answers.read?.(path) ?? { status: 200, body: [] }
  );
  const rpc = vi.fn(async (token: string, fn: string) => {
    if (fn === 'fn_poker_can_read_games') return { status: 200, body: false };
    if (token === owner.token) return { status: 200, body: { ok: false, reason: 'not_a_member' } };
    const told = answers.door?.(fn);
    if (told) return told;
    if (fn === 'atomic_table_buyin')
      return { status: 400, body: { message: 'No club wallet resolves for this player' } };
    if (/_join$/.test(fn))
      return { status: 403, body: { message: 'PRIVATE_MEMBERSHIP_REQUIRED: approved' } };
    return { status: 403, body: { code: '42501' } };
  });
  return runIsolationCase({
    clubId: CLUB,
    outsider,
    owner,
    svc,
    rpc,
    request,
    step: (name: string, ok: boolean, detail?: unknown) => steps.push({ name, ok, detail }),
  }).then(() => ({ steps, failed: steps.filter((s) => !s.ok).map((s) => s.name), rpc, request }));
}

describe('the live check that one club cannot see into another', () => {
  it('passes when every read is empty and every door refuses', async () => {
    const { failed, steps, request, rpc } = await run();
    expect(failed).toEqual([]);
    expect(steps.length).toBeGreaterThanOrEqual(7);
    // The stranger asks as himself, never with the service key.
    expect(new Set(request.mock.calls.map(([token]) => token))).toEqual(new Set(['outsider']));
    expect(rpc.mock.calls.filter(([token]) => token === 'owner')).toHaveLength(1);
  });

  it('fails when one read shows a row of the club', async () => {
    const { failed, steps } = await run({
      read: (path) => ({ status: 200, body: path.startsWith('cash_games') ? [{ id: 1 }] : [] }),
    });
    expect(failed).toEqual([
      "another club: none of the club's private rows are shown to an outsider",
    ]);
    expect(JSON.stringify(steps)).toContain('its cash games');
  });

  it('fails when a read breaks instead of answering', async () => {
    const { failed } = await run({ read: () => ({ status: 503, body: 'busy' }) });
    expect(failed).toHaveLength(1);
  });

  it.each([
    ['fn_wheel_state', { status: 200, body: { ok: true, pool: { bank_chips: 9 } } }],
    ['fn_set_club_rules', { status: 200, body: [{ club_id: CLUB }] }],
    ['ca_club_dashboard_stats', { status: 500, body: 'server' }],
    // Refused, but for a reason that says nothing about who is asking.
    ['atomic_table_buyin', { status: 400, body: { message: 'TABLE_SIZE: table is full' } }],
    ['fn_cash_game_join', { status: 400, body: { message: 'GAME_CLOSED' } }],
  ])('fails when %s does not refuse the outsider', async (door, answer) => {
    const { failed } = await run({ door: (fn) => (fn === door ? answer : (null as never)) });
    expect(failed).toEqual(['another club: every door into the club refused an outsider']);
  });

  it('reads an answer and a refusal for what they are', () => {
    expect(readRefused({ status: 401, body: {} })).toBeNull();
    expect(readRefused({ status: 200, body: [] })).toBeNull();
    expect(readRefused({ status: 200, body: [{}] })).toEqual({ status: 200, rows: 1 });
    expect(doorRefused({ status: 200, body: { success: false } })).toBe(true);
    expect(doorRefused({ status: 200, body: null })).toBe(false);
  });

  it('asks about the games only when the club has some', () => {
    const all = privateReads({ clubId: CLUB, tableIds: ['t'], eventIds: ['e'] });
    expect(all.length - privateReads({ clubId: CLUB, tableIds: [], eventIds: [] }).length).toBe(5);
    const doors = privateDoors({
      clubId: CLUB,
      outsiderId: 'a',
      ownerId: 'b',
      table: null,
      gameId: null,
      eventId: null,
    });
    expect(doors.map(([, fn]) => fn)).not.toContain('atomic_table_buyin');
  });

  it("reads with the account's own token and the public key", async () => {
    const fetchImpl = vi.fn(async () => new Response('[]', { status: 200 }));
    const read = clientReads({ SUPA: 'https://db', ANON: 'anon', fetchImpl });
    expect(await read('tok', 'tables?select=id')).toEqual({ status: 200, body: [] });
    expect(fetchImpl).toHaveBeenCalledWith('https://db/rest/v1/tables?select=id', {
      headers: { apikey: 'anon', Authorization: 'Bearer tok' },
    });
  });
});

it('a stranger is invited to a game that is open, never to a tournament that may be over', async () => {
  // 2027-01-01: a finished tournament is refused for being finished, so the refusal said nothing of strangers.
  expect(strangerInvite({ outsiderId: 'u-out', table: { id: 'open-table' } })).toEqual({
    p_recipient_id: 'u-out',
    p_kind: 'cash',
    p_table_id: 'open-table',
  });
});
