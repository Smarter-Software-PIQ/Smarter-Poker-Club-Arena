import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

/**
 * A PLAYER IS TOLD WHAT THE 24 HOUR RULE PAID, ON A REAL POSTGRESQL (2026-12-23).
 *
 * The law test reads migration 20261223045900's text. This file RUNS it: the
 * migration is applied byte for byte to a scratch server holding the
 * settlement table exactly as migration 20261223021500 creates it, and both
 * doors are called the way PostgREST calls them, as the signed-in player.
 *
 * What is real: the migration, both functions, the acknowledgement table, the
 * grants. What is a stand-in: the three client roles and auth.uid(), which
 * read the same request claims Supabase sets.
 */
const ROOT = resolve(__dirname, '../..');
const MIGRATION = readFileSync(
  resolve(
    ROOT,
    'supabase/migrations/20261223045900_a_player_is_told_what_the_24_hour_rule_paid.sql'
  ),
  'utf8'
);
/** The settlement table, column for column as 20261223021500 creates it. */
const SETTLEMENTS = `
  CREATE ROLE anon NOLOGIN;
  CREATE ROLE authenticated NOLOGIN;
  CREATE ROLE service_role NOLOGIN;
  CREATE SCHEMA auth;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
      (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
  GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
  CREATE TABLE public.diamond_spins_unplayed_settlements (
    ref_id        uuid PRIMARY KEY,
    kind          text NOT NULL CHECK (kind IN ('award', 'round', 'plinko', 'card')),
    user_id       uuid NOT NULL,
    club_id       uuid NOT NULL,
    game          text NOT NULL,
    outcome       text NOT NULL CHECK (outcome IN ('paid', 'voided', 'finished')),
    paid_chips    numeric NOT NULL DEFAULT 0 CHECK (paid_chips >= 0),
    paid_diamonds bigint NOT NULL DEFAULT 0 CHECK (paid_diamonds >= 0),
    won_at        timestamptz NOT NULL,
    settled_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK (outcome <> 'voided' OR (paid_chips = 0 AND paid_diamonds = 0))
  );
  ALTER TABLE public.diamond_spins_unplayed_settlements ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE public.diamond_spins_unplayed_settlements FROM PUBLIC, anon, authenticated, service_role;
  GRANT SELECT, INSERT ON TABLE public.diamond_spins_unplayed_settlements TO service_role;`;

const CLUB = '24000000-0000-4000-8000-0000000000c1';
const OTHER_CLUB = '24000000-0000-4000-8000-0000000000c2';
const PLAYER = '24000000-0000-4000-8000-000000000001';
const STRANGER = '24000000-0000-4000-8000-000000000002';
const id = (n: number) => `24000000-0000-4000-8000-0000000a${String(n).padStart(4, '0')}`;

const bin = [
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/lib/postgresql/15/bin',
  '/usr/lib/postgresql/14/bin',
  '/usr/bin',
].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));

type Notice = {
  id: string;
  kind: string;
  game: string;
  outcome: string;
  paid_chips: number;
  paid_diamonds: number;
};
type Answer = { ok: boolean; error?: string; notices?: Notice[]; acknowledged?: number };

describe('a player is told what the 24 hour rule paid (real PostgreSQL)', () => {
  let scratch = '';
  let socket = '';
  let data = '';
  let started = false;
  let env: NodeJS.ProcessEnv = {};
  const run = (cmd: string, args: string[], input?: string) =>
    execFileSync(`${bin}/${cmd}`, args, {
      cwd: ROOT,
      env,
      input,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  const sql = (text: string) => run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text);
  const scalar = (text: string) =>
    run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-q'], text).trim().split('\n').pop()!;
  /** The player's own request, as PostgREST runs it: the authenticated role and their claims. */
  const as = (user: string | null, call: string, role = 'authenticated'): Answer =>
    JSON.parse(
      scalar(`BEGIN;
        SET LOCAL ROLE ${role};
        SELECT set_config('request.jwt.claims', '${user ? `{"sub":"${user}","role":"${role}"}` : ''}', true);
        SELECT ${call};
        COMMIT;`)
    ) as Answer;
  const notices = (user: string | null, club = CLUB) =>
    as(user, `public.fn_diamond_spins_unplayed_notices('${club}')`);
  const ack = (user: string | null, ids: string[], club = CLUB) =>
    as(
      user,
      `public.fn_diamond_spins_unplayed_ack('${club}', ARRAY[${ids.map((i) => `'${i}'`).join(',')}]::uuid[])`
    );
  const settle = (
    n: number,
    user: string,
    row: Partial<{
      kind: string;
      game: string;
      outcome: string;
      chips: number;
      diamonds: number;
      club: string;
      hoursAgo: number;
    }> = {}
  ) =>
    sql(`INSERT INTO public.diamond_spins_unplayed_settlements
           (ref_id, kind, user_id, club_id, game, outcome, paid_chips, paid_diamonds, won_at, settled_at)
         VALUES ('${id(n)}', '${row.kind ?? 'award'}', '${user}', '${row.club ?? CLUB}', '${row.game ?? 'plinko'}',
                 '${row.outcome ?? 'paid'}', ${row.chips ?? 1.5}, ${row.diamonds ?? 0},
                 now() - interval '${(row.hoursAgo ?? 1) + 24} hours', now() - interval '${row.hoursAgo ?? 1} hours');`);

  beforeAll(() => {
    if (!bin) throw new Error('PostgreSQL binaries are required for the unplayed notices proof');
    const cache = resolve(ROOT, 'node_modules/.cache');
    mkdirSync(cache, { recursive: true });
    scratch = mkdtempSync(resolve(cache, 'unplayed-notices-'));
    socket = scratchPostgresSocket();
    data = resolve(scratch, 'data');
    env = {
      ...process.env,
      LC_ALL: process.env.LC_ALL || 'C',
      PGHOST: socket,
      PGPORT: SCRATCH_POSTGRES_PORT,
      PGDATABASE: 'postgres',
      PGUSER: 'postgres',
      PGSSLMODE: 'disable',
    };
    delete env.PGSERVICE;
    delete env.PGSERVICEFILE;
    delete env.PGPASSWORD;
    run('initdb', ['-D', data, '-A', 'trust', '-U', 'postgres']);
    showServerLogWhenStartFails(resolve(scratch, 'postgres.log'), () =>
      run('pg_ctl', [
        '-D',
        data,
        '-l',
        resolve(scratch, 'postgres.log'),
        '-o',
        scratchPostgresListenOptions(socket),
        '-w',
        'start',
      ])
    );
    started = true;
  }, 120_000);

  afterAll(() => {
    if (started) {
      try {
        run('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
      } catch {
        /* already stopped */
      }
    }
    if (scratch) rmSync(scratch, { recursive: true, force: true });
    if (socket) rmSync(socket, { recursive: true, force: true });
  });

  it('refuses to install before the settlement table of 20261223021500 exists', () => {
    expect(() => sql(MIGRATION)).toThrow(/install 20261223021500 first/);
    // And then installs, unchanged, once it does.
    sql(SETTLEMENTS);
    sql(MIGRATION);
    // A second run is refused by its own preimage check: never a silent replay.
    expect(() => sql(MIGRATION)).toThrow(/already exists/);
  });

  describe('once installed', () => {
    beforeEach(() => {
      sql(
        'TRUNCATE public.diamond_spins_unplayed_notice_acks, public.diamond_spins_unplayed_settlements;'
      );
    });

    it('tells a player their own paid and finished settlements in that club, oldest first', () => {
      settle(1, PLAYER, { hoursAgo: 3 });
      settle(2, PLAYER, {
        kind: 'round',
        game: 'crossing',
        outcome: 'finished',
        chips: 3,
        hoursAgo: 2,
      });
      settle(3, PLAYER, {
        kind: 'card',
        game: 'cards',
        outcome: 'finished',
        chips: 0,
        diamonds: 150,
      });
      // Not theirs to read: another player's, another club's, a voided one, one that paid nothing.
      settle(4, STRANGER);
      settle(5, PLAYER, { club: OTHER_CLUB });
      settle(6, PLAYER, { outcome: 'voided', chips: 0 });
      settle(7, PLAYER, { chips: 0 });
      const answer = notices(PLAYER);
      expect(answer.ok).toBe(true);
      expect(answer.notices!.map((n) => n.id)).toEqual([id(1), id(2), id(3)]);
      expect(answer.notices![0]).toMatchObject({
        kind: 'award',
        game: 'plinko',
        outcome: 'paid',
        paid_chips: 1.5,
        paid_diamonds: 0,
      });
      expect(answer.notices![2]).toMatchObject({
        game: 'cards',
        paid_chips: 0,
        paid_diamonds: 150,
      });
      expect(notices(STRANGER).notices!.map((n) => n.id)).toEqual([id(4)]);
      expect(notices(PLAYER, OTHER_CLUB).notices!.map((n) => n.id)).toEqual([id(5)]);
    });

    it('never returns more than twenty', () => {
      for (let n = 1; n <= 23; n++) settle(n, PLAYER, { hoursAgo: 30 - n });
      expect(notices(PLAYER).notices).toHaveLength(20);
    });

    it('acknowledges once: a second call is still ok and acknowledges nothing', () => {
      settle(1, PLAYER, { hoursAgo: 2 });
      settle(2, PLAYER, { hoursAgo: 1 });
      expect(ack(PLAYER, [id(1)])).toEqual({ ok: true, acknowledged: 1 });
      expect(notices(PLAYER).notices!.map((n) => n.id)).toEqual([id(2)]);
      expect(ack(PLAYER, [id(1)])).toEqual({ ok: true, acknowledged: 0 });
      expect(ack(PLAYER, [id(1), id(2)])).toEqual({ ok: true, acknowledged: 1 });
      expect(notices(PLAYER).notices).toEqual([]);
      expect(scalar('SELECT count(*) FROM public.diamond_spins_unplayed_notice_acks')).toBe('2');
    });

    it("cannot acknowledge another player's settlement, or learn that it exists", () => {
      settle(1, STRANGER);
      settle(2, PLAYER, { club: OTHER_CLUB });
      expect(ack(PLAYER, [id(1), id(2), id(99)])).toEqual({ ok: true, acknowledged: 0 });
      expect(notices(STRANGER).notices!.map((n) => n.id)).toEqual([id(1)]);
      expect(scalar('SELECT count(*) FROM public.diamond_spins_unplayed_notice_acks')).toBe('0');
    });

    it('answers a caller with no identity with a refusal, and writes nothing', () => {
      settle(1, PLAYER);
      expect(notices(null)).toEqual({ ok: false, error: 'Sign In To See Your Games' });
      expect(ack(null, [id(1)])).toEqual({ ok: false, error: 'Sign In To See Your Games' });
      expect(scalar('SELECT count(*) FROM public.diamond_spins_unplayed_notice_acks')).toBe('0');
    });

    it('is open to authenticated only: anon and service_role cannot execute either door, and no client role can read the tables', () => {
      const may = (role: string, fn: string) =>
        scalar(`SELECT has_function_privilege('${role}', '${fn}', 'EXECUTE')`);
      for (const fn of [
        'public.fn_diamond_spins_unplayed_notices(uuid)',
        'public.fn_diamond_spins_unplayed_ack(uuid, uuid[])',
      ]) {
        expect(may('authenticated', fn)).toBe('t');
        expect(may('anon', fn)).toBe('f');
        expect(may('service_role', fn)).toBe('f');
        expect(may('public', fn)).toBe('f');
      }
      expect(
        () =>
          notices(PLAYER, CLUB) &&
          as(PLAYER, `public.fn_diamond_spins_unplayed_notices('${CLUB}')`, 'anon')
      ).toThrow(/permission denied/);
      for (const table of [
        'diamond_spins_unplayed_notice_acks',
        'diamond_spins_unplayed_settlements',
      ])
        for (const role of ['anon', 'authenticated'])
          expect(
            scalar(`SELECT has_table_privilege('${role}', 'public.${table}', 'SELECT')
                        OR has_table_privilege('${role}', 'public.${table}', 'INSERT')`)
          ).toBe('f');
    });
  });
});
