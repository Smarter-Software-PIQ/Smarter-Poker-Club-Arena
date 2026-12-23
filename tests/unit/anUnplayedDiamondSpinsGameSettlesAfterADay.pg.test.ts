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
 * AN UNPLAYED DIAMOND SPINS GAME SETTLES AFTER A DAY, ON A REAL POSTGRESQL (2026-12-23).
 *
 * Owner rule (Dan, 2026-12-22): "games are lost or voided 24 hours after they
 * aren't played ... and it auto pays 1.5x there spin in chips if not played".
 *
 * The law test (tests/an-unplayed-diamond-spins-game-pays-its-guarantee-after-a-day.law.test.ts)
 * reads the migration's text. This file RUNS it: migration 20261223021500 is
 * applied byte for byte to a scratch server that holds the Diamond Spins
 * tables and the doors production holds (tests/fixtures/diamond-spins-unplayed/live-doors.sql,
 * each checked against the md5 of production's pg_get_functiondef when it was
 * captured), and every outcome of the rule is read back from the rows.
 *
 * What is real: fn_diamond_spins_expire_unplayed, the last-move trigger,
 * fn_choice_act, fn_choice_immutable, fn_wheel_plinko_release,
 * fn_wheel_diamond_cards_pick, fn_caller_session_is_live, fn_midway_prize_wait,
 * fn_wheel_bonus_guarantee, fn_wheel_bonus_state, fn_wheel_v2_welcome_spent
 * and fn_ca_horse_club_split_preflight.
 * What is a stand-in (schema.sql): the chip and diamond ledgers behind the
 * doors. They record one row per settlement key, so paying twice is a unique
 * violation, and the chip stand-in refuses with production's PMW01 detail.
 */
const ROOT = resolve(__dirname, '../..');
const FIXTURES = resolve(ROOT, 'tests/fixtures/diamond-spins-unplayed');
const MIGRATION = readFileSync(
  resolve(
    ROOT,
    'supabase/migrations/20261223021500_an_unplayed_diamond_spins_game_pays_its_guarantee_after_24h.sql'
  ),
  'utf8'
);

const HOST = 'fade0000-0000-0000-0000-000000000001';
const CLUB = '24000000-0000-4000-8000-0000000000c1';
const HOME = '24000000-0000-4000-8000-0000000000c2';
const OWNER = '24000000-0000-4000-8000-0000000000f0';
const MEMBER = '24000000-0000-4000-8000-000000000001';
const LEFT = '24000000-0000-4000-8000-000000000002';
const HORSE = '24000000-0000-4000-8000-000000000003';
const id = (n: number) => `24000000-0000-4000-8000-0000000a${String(n).padStart(4, '0')}`;
const spin = (n: number) => `24000000-0000-4000-8000-0000000b${String(n).padStart(4, '0')}`;
const commit = (n: number) => `24000000-0000-4000-8000-0000000c${String(n).padStart(4, '0')}`;
const ago = (hours: number) => `(now() - interval '${hours} hours')`;

const bin = [
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/lib/postgresql/15/bin',
  '/usr/lib/postgresql/14/bin',
  '/usr/bin',
].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));

type Sweep = {
  awards_paid: number;
  awards_voided: number;
  rounds_finished: number;
  plinko_finished: number;
  cards_picked: number;
  waiting: number;
  failed: number;
  ran: boolean;
};

describe('an unplayed Diamond Spins game settles after a day (real PostgreSQL)', () => {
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
  const read = <T>(query: string): T =>
    JSON.parse(
      run(
        'psql',
        ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-q'],
        `SELECT to_json(q) FROM (${query}) q;`
      )
        .trim()
        .split('\n')
        .pop() as string
    ) as T;
  const all = <T>(query: string): T[] =>
    JSON.parse(
      run(
        'psql',
        ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-q'],
        `SELECT coalesce(json_agg(q), '[]'::json) FROM (${query}) q;`
      ).trim()
    ) as T[];
  /** The schedule's own call: no browser claims, the database owner. */
  const sweep = () => read<Sweep>('SELECT * FROM public.fn_diamond_spins_expire_unplayed(100)');
  const pool = (game: string) =>
    read<{ reserved_chips: number; chips_paid: number }>(
      `SELECT reserved_chips, chips_paid FROM public.diamond_game_pools WHERE host_id = '${HOST}' AND game = '${game}'`
    );
  const payments = () =>
    all<{ prize_key: string; amount: number; player: string }>(
      'SELECT prize_key, amount, player FROM public.test_chip_payments ORDER BY prize_key'
    );
  const settlements = () =>
    all<{
      ref_id: string;
      kind: string;
      outcome: string;
      paid_chips: number;
      paid_diamonds: number;
    }>(
      'SELECT ref_id, kind, outcome, paid_chips, paid_diamonds FROM public.diamond_spins_unplayed_settlements ORDER BY ref_id'
    );
  /** The player's own request, as PostgREST would run it. */
  const asPlayer = (user: string, call: string) =>
    sql(`BEGIN;
      SELECT set_config('request.jwt.claims', '{"sub":"${user}","role":"authenticated"}', true);
      SELECT ${call};
      COMMIT;`);

  /** A won bonus game: 100 diamonds at 100 per chip, so its sealed guarantee is 1.50 chips. */
  const award = (
    n: number,
    user: string,
    club: string,
    game: string,
    hours: number,
    reserved: number
  ) => `
    INSERT INTO public.wheel_spins (id, diamonds_per_chip, receipt_v2, created_at)
      VALUES ('${spin(n)}', 100, '{"payout_rules_version":"2","minimum_bonus_payout_chips":"1.50"}', ${ago(hours)});
    INSERT INTO public.wheel_bonus_awards (id, spin_id, user_id, club_id, host_id, host_kind, game, entry_diamonds,
        boost_multiplier, base_diamonds, cap_cents, reserved_chips, created_at)
      VALUES ('${id(n)}', '${spin(n)}', '${user}', '${club}', '${HOST}', 'union', '${game}', 100, 1, 100, 4000, ${reserved}, ${ago(hours)});
    UPDATE public.diamond_game_pools SET reserved_chips = reserved_chips + ${reserved} WHERE host_id = '${HOST}' AND game = '${game}';`;
  /** An open Donkey Cross round with whole-cent prizes 2.00, 3.00, 4.00 and 5 chips reserved. */
  const round = (n: number, user: string, hours: number, picked = '{}') => `
    INSERT INTO public.diamond_choice_rounds (id, host_id, host_kind, club_id, user_id, game, mode, bet_diamonds, bet_chips,
        diamonds_per_chip, commit_id, server_seed, server_seed_hash, client_seed, nonce, picked, max_steps, prizes,
        reserved_chips, minimum_payout_chips, payout_version, created_at)
      VALUES ('${id(n)}', '${HOST}', 'union', '${CLUB}', '${user}', 'crossing', 'normal', 100, 1, 100, '${commit(n)}', 'seed', 'hash',
        'client', ${n}, '${picked}', 3, '{2.00,3.00,4.00}', 5, 0.5, 8, ${ago(hours)});
    UPDATE public.diamond_game_pools SET reserved_chips = reserved_chips + 5 WHERE host_id = '${HOST}' AND game = 'crossing';`;
  /** A Plinko batch of three drops (0.50 each, 2.00 in all with the guarantee uplift), one already dropped. */
  const plinko = (n: number, user: string, hours: number) => `
    INSERT INTO public.wheel_spins (id, created_at) VALUES ('${spin(n)}', ${ago(hours)});
    INSERT INTO public.wheel_bonus_awards (id, spin_id, user_id, club_id, host_id, host_kind, game, entry_diamonds,
        boost_multiplier, base_diamonds, cap_cents, reserved_chips, status, commit_id, request, result, created_at)
      VALUES ('${id(n)}', '${spin(n)}', '${user}', '${CLUB}', '${HOST}', 'union', 'plinko', 100, 1, 100, 4000, 20, 'redeemed',
        '${commit(n)}', '{}', '{}', ${ago(hours)});
    INSERT INTO public.wheel_plinko_sessions (award_id, user_id, club_id, commit_id, sealed_result, released_count, released_chips)
      VALUES ('${id(n)}', '${user}', '${CLUB}', '${commit(n)}',
        '{"id":"bonus","payout_chips":"2.00","drops":[{"payout_chips":"0.50"},{"payout_chips":"0.50"},{"payout_chips":"0.50"}]}', 1, 0.5);
    UPDATE public.diamond_game_pools SET reserved_chips = reserved_chips + 1.5 WHERE host_id = '${HOST}' AND game = 'plinko';`;
  /** A Diamonds card game: risk 100, so the three cards hold 200, 50 and 300 diamonds (permutation 2). */
  const card = (n: number, user: string, hours: number) => `
    INSERT INTO public.wheel_spins (id, created_at) VALUES ('${spin(n)}', ${ago(hours)});
    INSERT INTO public.wheel_card_awards (id, spin_id, user_id, club_id, host_id, host_kind, owner_id, risk_diamonds,
        half_diamonds, permutation, roll, nonce, server_seed, server_seed_hash, client_seed, created_at)
      VALUES ('${id(n)}', '${spin(n)}', '${user}', '${CLUB}', '${HOST}', 'union', '${OWNER}', 100, 50, 2, 0, ${n}, 'seed', 'hash', 'client', ${ago(hours)});`;

  beforeAll(() => {
    if (!bin)
      throw new Error('PostgreSQL binaries are required for the unplayed Diamond Spins proof');
    const cache = resolve(ROOT, 'node_modules/.cache');
    mkdirSync(cache, { recursive: true });
    scratch = mkdtempSync(resolve(cache, 'unplayed-diamond-spins-'));
    socket = scratchPostgresSocket();
    data = resolve(scratch, 'data');
    env = {
      ...process.env,
      LC_ALL: process.env.LC_ALL || 'C',
      PGHOST: socket,
      PGPORT: SCRATCH_POSTGRES_PORT,
      PGDATABASE: 'postgres',
      // The schedule runs as the database owner, and the rule admits that name.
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
    sql(readFileSync(resolve(FIXTURES, 'schema.sql'), 'utf8'));
    sql(readFileSync(resolve(FIXTURES, 'live-doors.sql'), 'utf8'));
    sql(`CREATE TRIGGER diamond_choice_immutable BEFORE DELETE OR UPDATE ON public.diamond_choice_rounds
           FOR EACH ROW EXECUTE FUNCTION public.fn_choice_immutable();`);
    // The migration itself, unchanged. It checks the cron clock it is installed on.
    sql(`SET cron.timezone = 'GMT';\n${MIGRATION}`);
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

  beforeEach(() => {
    sql(`BEGIN;
      TRUNCATE public.wheel_plinko_releases, public.wheel_plinko_sessions, public.wheel_bonus_awards, public.wheel_spins,
        public.diamond_choice_round_moves, public.diamond_choice_rounds, public.wheel_card_awards,
        public.wheel_midway_prize_claims, public.diamond_spins_unplayed_settlements, public.diamond_game_pools,
        public.diamond_game_configs, public.club_members, public.profiles, public.test_switch,
        public.test_chip_payments, public.test_diamond_payments, public.test_incidents, public.test_plinko_notices, public.wheel_configs,
        public.wheel_pools,
        public.ca_horse_club_assignments;
      COMMIT;
      INSERT INTO public.profiles (id, is_horse) VALUES ('${MEMBER}', false), ('${LEFT}', false), ('${HORSE}', true), ('${OWNER}', false);
      INSERT INTO public.club_members (club_id, user_id, status, membership_lifecycle_status) VALUES
        ('${CLUB}', '${MEMBER}', 'active', 'active'), ('${CLUB}', '${LEFT}', 'suspended', 'departed'),
        ('${CLUB}', '${HORSE}', 'active', 'active'), ('${HOME}', '${HORSE}', 'active', 'active');
      INSERT INTO public.diamond_game_configs VALUES ('${HOST}', 'mines'), ('${HOST}', 'crossing'), ('${HOST}', 'plinko');
      INSERT INTO public.diamond_game_pools (host_id, game) VALUES ('${HOST}', 'mines'), ('${HOST}', 'crossing'), ('${HOST}', 'plinko');
      INSERT INTO public.wheel_pools (host_id, diamond_float) VALUES ('${HOST}', 1000);
      INSERT INTO public.ca_horse_club_assignments VALUES ('${HORSE}', '${HOME}');`);
  });

  it('pays an unstarted award exactly its sealed guarantee and releases its whole reservation', () => {
    sql(award(1, MEMBER, CLUB, 'mines', 30, 20) + award(2, MEMBER, CLUB, 'mines', 2, 7));
    expect(sweep()).toMatchObject({
      awards_paid: 1,
      awards_voided: 0,
      waiting: 0,
      failed: 0,
      ran: true,
    });
    expect(payments()).toEqual([
      { prize_key: `unplayed-prize:${id(1)}`, amount: 1.5, player: MEMBER },
    ]);
    expect(settlements()).toEqual([
      { ref_id: id(1), kind: 'award', outcome: 'paid', paid_chips: 1.5, paid_diamonds: 0 },
    ]);
    // 27 reserved before; the expired award's 20 are gone, the fresh award's 7 remain.
    expect(pool('mines')).toEqual({ reserved_chips: 7, chips_paid: 1.5 });
    expect(
      all<{ id: string; status: string }>(
        'SELECT id, status FROM public.wheel_bonus_awards ORDER BY id'
      )
    ).toEqual([
      { id: id(1), status: 'expired' },
      { id: id(2), status: 'pending' },
    ]);
    expect(
      read<{ chip_balance: number }>(
        `SELECT chip_balance FROM public.club_members WHERE club_id = '${CLUB}' AND user_id = '${MEMBER}'`
      ).chip_balance
    ).toBe(1.5);
  });

  it('voids the award of someone who left the club: reservation released, nothing paid', () => {
    sql(award(1, LEFT, CLUB, 'mines', 30, 1328.24));
    expect(sweep()).toMatchObject({ awards_paid: 0, awards_voided: 1, waiting: 0, failed: 0 });
    expect(payments()).toEqual([]);
    expect(settlements()).toEqual([
      { ref_id: id(1), kind: 'award', outcome: 'voided', paid_chips: 0, paid_diamonds: 0 },
    ]);
    expect(pool('mines')).toEqual({ reserved_chips: 0, chips_paid: 0 });
    expect(read<{ status: string }>('SELECT status FROM public.wheel_bonus_awards').status).toBe(
      'expired'
    );
  });

  it('a second run is a no-op: nothing is paid or released twice', () => {
    sql(
      award(1, MEMBER, CLUB, 'mines', 30, 20) +
        award(2, LEFT, CLUB, 'mines', 30, 9) +
        round(3, MEMBER, 30) +
        plinko(4, MEMBER, 30) +
        card(5, MEMBER, 30)
    );
    expect(sweep()).toMatchObject({
      awards_paid: 1,
      awards_voided: 1,
      rounds_finished: 1,
      plinko_finished: 1,
      cards_picked: 1,
      waiting: 0,
      failed: 0,
    });
    const before = {
      pay: payments(),
      set: settlements(),
      mines: pool('mines'),
      road: pool('crossing'),
      plinko: pool('plinko'),
    };
    expect(before.pay).toHaveLength(3);
    expect(before.set).toHaveLength(5);
    expect(sweep()).toEqual({
      awards_paid: 0,
      awards_voided: 0,
      rounds_finished: 0,
      plinko_finished: 0,
      cards_picked: 0,
      waiting: 0,
      failed: 0,
      ran: true,
    });
    expect({
      pay: payments(),
      set: settlements(),
      mines: pool('mines'),
      road: pool('crossing'),
      plinko: pool('plinko'),
    }).toEqual(before);
    expect(all('SELECT * FROM public.test_incidents')).toEqual([]);
  });

  it('waits out a frozen platform and settles after the thaw', () => {
    sql(
      award(1, MEMBER, CLUB, 'mines', 30, 20) +
        `INSERT INTO public.test_switch VALUES ('frozen', true);`
    );
    expect(sweep()).toEqual({
      awards_paid: 0,
      awards_voided: 0,
      rounds_finished: 0,
      plinko_finished: 0,
      cards_picked: 0,
      waiting: 0,
      failed: 0,
      ran: false,
    });
    expect(payments()).toEqual([]);
    expect(pool('mines')).toEqual({ reserved_chips: 20, chips_paid: 0 });
    sql(`UPDATE public.test_switch SET is_on = false;`);
    expect(sweep()).toMatchObject({ awards_paid: 1, ran: true });
  });

  it('a funding refusal (PMW01) leaves the award pending with its reservation, and it pays on a later run', () => {
    sql(
      award(1, MEMBER, CLUB, 'mines', 30, 20) +
        `INSERT INTO public.test_switch VALUES ('refuse_funding', true);`
    );
    expect(sweep()).toMatchObject({ awards_paid: 0, waiting: 1, failed: 0, ran: true });
    expect(read<{ status: string }>('SELECT status FROM public.wheel_bonus_awards').status).toBe(
      'pending'
    );
    expect(pool('mines')).toEqual({ reserved_chips: 20, chips_paid: 0 });
    expect(payments()).toEqual([]);
    expect(settlements()).toEqual([]);
    sql(`UPDATE public.test_switch SET is_on = false;`);
    expect(sweep()).toMatchObject({ awards_paid: 1, waiting: 0 });
    expect(pool('mines')).toEqual({ reserved_chips: 0, chips_paid: 1.5 });
  });

  it("finishes an abandoned round through the player's own door: one step, then cash out", () => {
    sql(round(1, MEMBER, 30));
    expect(sweep()).toMatchObject({ rounds_finished: 1, waiting: 0, failed: 0 });
    expect(
      read<{ status: string; picked: number[]; payout_chips: number; settled: boolean }>(
        'SELECT status, picked, payout_chips, settled_at IS NOT NULL AS settled FROM public.diamond_choice_rounds'
      )
    ).toEqual({ status: 'cashed', picked: [0], payout_chips: 2, settled: true });
    expect(payments()).toEqual([{ prize_key: `choice-prize:${id(1)}`, amount: 2, player: MEMBER }]);
    expect(pool('crossing')).toEqual({ reserved_chips: 0, chips_paid: 2 });
    expect(settlements()).toEqual([
      { ref_id: id(1), kind: 'round', outcome: 'finished', paid_chips: 2, paid_diamonds: 0 },
    ]);
  });

  it("counts an open round's day from the player's last move, not from the win", () => {
    sql(round(1, MEMBER, 30));
    // The player takes a step now, in a round won thirty hours ago.
    asPlayer(MEMBER, `public.fn_choice_act('${id(1)}', 'pick', 0, 0)`);
    expect(
      read<{ fresh: boolean }>(
        `SELECT moved_at > now() - interval '1 minute' AS fresh FROM public.diamond_choice_round_moves WHERE round_id = '${id(1)}'`
      ).fresh
    ).toBe(true);
    expect(sweep()).toMatchObject({ rounds_finished: 0, waiting: 0, failed: 0, ran: true });
    expect(read<{ status: string }>('SELECT status FROM public.diamond_choice_rounds').status).toBe(
      'open'
    );
    expect(payments()).toEqual([]);
    // Twenty-five hours pass with no further move.
    sql(`UPDATE public.diamond_choice_round_moves SET moved_at = ${ago(25)};`);
    expect(sweep()).toMatchObject({ rounds_finished: 1 });
    expect(
      read<{ status: string; picked: number[]; payout_chips: number }>(
        'SELECT status, picked, payout_chips FROM public.diamond_choice_rounds'
      )
    ).toEqual({ status: 'cashed', picked: [0], payout_chips: 2 });
  });

  it('the last-move record does not weaken the sealed round', () => {
    sql(round(1, MEMBER, 1));
    const rewrite = (statement: string) => {
      try {
        sql(statement);
        return 'accepted';
      } catch (error) {
        return String((error as { stderr?: string }).stderr);
      }
    };
    expect(rewrite(`UPDATE public.diamond_choice_rounds SET bet_chips = 2;`)).toContain(
      'A Sealed Game Round Cannot Be Rewritten'
    );
    expect(rewrite(`UPDATE public.diamond_choice_rounds SET created_at = now();`)).toContain(
      'A Sealed Game Round Cannot Be Rewritten'
    );
    expect(rewrite(`DELETE FROM public.diamond_choice_rounds;`)).toContain(
      'A Sealed Game Round Cannot Be Rewritten'
    );
    expect(
      read<{ md5: string; triggers: string[] }>(
        `SELECT (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_choice_immutable()'::regprocedure) AS md5,
                (SELECT array_agg(tgname::text ORDER BY tgname) FROM pg_trigger
                  WHERE tgrelid = 'public.diamond_choice_rounds'::regclass AND NOT tgisinternal) AS triggers`
      )
    ).toEqual({
      md5: '79d92490b9c8c48f0c64bf4a93745ad1',
      triggers: ['diamond_choice_immutable', 'diamond_choice_round_moved'],
    });
    // A cash-out is not a pick: it writes no move.
    asPlayer(MEMBER, `public.fn_choice_act('${id(1)}', 'pick', 0, 0)`);
    sql(`UPDATE public.diamond_choice_round_moves SET moved_at = ${ago(3)};`);
    asPlayer(MEMBER, `public.fn_choice_act('${id(1)}', 'cashout', NULL, 1)`);
    expect(
      read<{ old: boolean }>(
        `SELECT moved_at < now() - interval '2 hours' AS old FROM public.diamond_choice_round_moves`
      ).old
    ).toBe(true);
    // A settled round is closed to every write, the rule's included.
    expect(rewrite(`UPDATE public.diamond_choice_rounds SET status = 'open';`)).toContain(
      'A Sealed Game Round Cannot Be Rewritten'
    );
  });

  it('drops the rest of a Plinko batch through its own door, paying the sealed remainder once', () => {
    sql(plinko(1, MEMBER, 30) + plinko(2, MEMBER, 2));
    expect(sweep()).toMatchObject({ plinko_finished: 1, waiting: 0, failed: 0 });
    expect(
      all<{ award_id: string; released_count: number; released_chips: number; complete: boolean }>(
        'SELECT award_id, released_count, released_chips, complete FROM public.wheel_plinko_sessions ORDER BY award_id'
      )
    ).toEqual([
      { award_id: id(1), released_count: 3, released_chips: 2, complete: true },
      { award_id: id(2), released_count: 1, released_chips: 0.5, complete: false },
    ]);
    expect(payments()).toEqual([
      { prize_key: `plinko-drop:${id(1)}:3`, amount: 1.5, player: MEMBER },
    ]);
    // The door's own end-of-game promo notice (20261223012628) is sent once, for the finished batch.
    expect(all('SELECT award_id, milestone FROM public.test_plinko_notices')).toEqual([
      { award_id: id(1), milestone: 'received' },
    ]);
    // 3.00 reserved for the two batches; the finished batch's 1.50 is released.
    expect(pool('plinko')).toEqual({ reserved_chips: 1.5, chips_paid: 1.5 });
    expect(settlements()).toEqual([
      { ref_id: id(1), kind: 'plinko', outcome: 'finished', paid_chips: 1.5, paid_diamonds: 0 },
    ]);
  });

  it('a Plinko funding refusal leaves the batch as it was', () => {
    sql(plinko(1, MEMBER, 30) + `INSERT INTO public.test_switch VALUES ('refuse_funding', true);`);
    expect(sweep()).toMatchObject({ plinko_finished: 0, waiting: 1, failed: 0 });
    expect(
      read<{ released_count: number; complete: boolean }>(
        'SELECT released_count, complete FROM public.wheel_plinko_sessions'
      )
    ).toEqual({ released_count: 1, complete: false });
    expect(pool('plinko')).toEqual({ reserved_chips: 1.5, chips_paid: 0 });
    expect(all('SELECT * FROM public.wheel_midway_prize_claims')).toEqual([]);
    expect(all('SELECT * FROM public.wheel_plinko_releases')).toEqual([]);
  });

  it('picks an unpicked Diamonds card through its own door, with no browser session', () => {
    sql(card(1, MEMBER, 30) + card(2, MEMBER, 2));
    expect(sweep()).toMatchObject({ cards_picked: 1, waiting: 0, failed: 0 });
    expect(
      all<{ id: string; status: string; picked_card: number | null; paid_diamonds: number | null }>(
        'SELECT id, status, picked_card, paid_diamonds FROM public.wheel_card_awards ORDER BY id'
      )
    ).toEqual([
      { id: id(1), status: 'picked', picked_card: 1, paid_diamonds: 200 },
      { id: id(2), status: 'pending', picked_card: null, paid_diamonds: null },
    ]);
    expect(all('SELECT award_id, diamonds FROM public.test_diamond_payments')).toEqual([
      { award_id: id(1), diamonds: 200 },
    ]);
    expect(settlements()).toEqual([
      { ref_id: id(1), kind: 'card', outcome: 'finished', paid_chips: 0, paid_diamonds: 200 },
    ]);
    // The door still refuses a player whose session is gone.
    let refused = '';
    try {
      asPlayer(MEMBER, `public.fn_wheel_diamond_cards_pick('${id(2)}', 1::smallint)`);
    } catch (error) {
      refused = String((error as { stderr?: string }).stderr);
    }
    expect(refused).toContain('SESSION_REVOKED');
  });

  it('started work of someone who left the club waits: it is neither paid nor closed', () => {
    sql(round(1, LEFT, 30) + plinko(2, LEFT, 30) + card(3, LEFT, 30));
    expect(sweep()).toMatchObject({
      rounds_finished: 0,
      plinko_finished: 0,
      cards_picked: 0,
      waiting: 3,
      failed: 0,
    });
    expect(payments()).toEqual([]);
    expect(settlements()).toEqual([]);
  });

  it('an expired award is served to no game page, and never hides a new award', () => {
    type State = {
      ok: boolean;
      error?: string;
      award: { id: string; status: string } | null;
      awards: Array<{ id: string; status: string }>;
    };
    const stateFor = (user: string, awardId: string | null) =>
      JSON.parse(
        run(
          'psql',
          ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-q'],
          `SET request.jwt.claims = '{"sub":"${user}","role":"authenticated"}';
           SELECT public.fn_wheel_bonus_state('${CLUB}', 'mines', false, NULL, ${awardId ? `'${awardId}'` : 'NULL'});`
        ).trim()
      ) as State;
    sql(award(1, MEMBER, CLUB, 'mines', 30, 20));
    expect(stateFor(MEMBER, null).award).toMatchObject({ id: id(1), status: 'pending' });
    expect(sweep()).toMatchObject({ awards_paid: 1 });
    // The client's parser refuses any status but pending and redeemed, in the award and in the list.
    expect(stateFor(MEMBER, null)).toMatchObject({ ok: true, award: null, awards: [] });
    // An old link to the expired award answers "no award", not an error the page retries for ever.
    expect(stateFor(MEMBER, id(1))).toMatchObject({ ok: true, award: null, awards: [] });
    // Somebody else's award, expired or not, is still refused.
    expect(stateFor(LEFT, id(1))).toMatchObject({
      ok: false,
      error: 'This Bonus Award Does Not Match This Game',
    });
    // The next win on the same game is served as before.
    sql(award(2, MEMBER, CLUB, 'mines', 1, 7));
    const next = stateFor(MEMBER, null);
    expect(next.award).toMatchObject({ id: id(2), status: 'pending' });
    expect(next.awards.map((a) => a.id)).toEqual([id(2)]);
  });

  it('an expired welcome award holds only what it paid of the welcome budget', () => {
    const spent = () =>
      read<{ n: number }>(`SELECT public.fn_wheel_v2_welcome_spent('${HOST}') AS n`).n;
    sql(
      award(1, MEMBER, CLUB, 'crossing', 30, 256) +
        award(2, LEFT, CLUB, 'crossing', 30, 100) +
        award(3, MEMBER, CLUB, 'crossing', 1, 40) +
        `INSERT INTO public.wheel_configs (host_id) VALUES ('${HOST}');
         UPDATE public.wheel_spins SET host_id = '${HOST}', is_welcome = true WHERE id IS NOT NULL;`
    );
    expect(spent()).toBe(396);
    expect(sweep()).toMatchObject({ awards_paid: 1, awards_voided: 1 });
    // 1.50 paid, nothing for the voided award, and the fresh award's whole reservation.
    expect(spent()).toBe(41.5);
  });

  it('is closed to the browser', () => {
    expect(
      read<{ anon: boolean; authenticated: boolean; service: boolean }>(
        `SELECT has_function_privilege('anon', 'public.fn_diamond_spins_expire_unplayed(integer)', 'execute') AS anon,
                has_function_privilege('authenticated', 'public.fn_diamond_spins_expire_unplayed(integer)', 'execute') AS authenticated,
                has_function_privilege('service_role', 'public.fn_diamond_spins_expire_unplayed(integer)', 'execute') AS service`
      )
    ).toEqual({ anon: false, authenticated: false, service: true });
    let refused = '';
    try {
      sql('SET ROLE authenticated; SELECT * FROM public.fn_diamond_spins_expire_unplayed(100);');
    } catch (error) {
      refused = String((error as { stderr?: string }).stderr);
    }
    expect(refused).toContain('permission denied for function fn_diamond_spins_expire_unplayed');
    expect(
      read<{ n: number }>(
        `SELECT count(*)::int AS n FROM cron.job WHERE jobname = 'diamond-spins-unplayed-games-24h'`
      ).n
    ).toBe(1);
  });

  it("the horse club split's departure check names unfinished Diamond Spins work", () => {
    type Preflight = { ready: boolean; blockers: Array<{ blocker: string; memberships?: number }> };
    const blocker = () =>
      read<{ p: Preflight }>(
        'SELECT public.fn_ca_horse_club_split_preflight() AS p'
      ).p.blockers.find((b) => b.blocker === 'horse_unfinished_diamond_spins');
    expect(blocker()).toBeUndefined();
    // Work in the horse's own assigned club does not block: it is not leaving that club.
    sql(award(1, HORSE, HOME, 'mines', 1, 5));
    expect(blocker()).toBeUndefined();
    // One kind of unfinished work at a time, in the club it would leave: each one blocks.
    for (const work of [
      award(2, HORSE, CLUB, 'mines', 1, 5),
      round(3, HORSE, 1),
      plinko(4, HORSE, 1),
      card(5, HORSE, 1),
    ]) {
      sql(work);
      expect(blocker()).toEqual({ blocker: 'horse_unfinished_diamond_spins', memberships: 1 });
      sql(`TRUNCATE public.wheel_plinko_releases, public.wheel_plinko_sessions, public.wheel_bonus_awards,
             public.wheel_spins, public.diamond_choice_round_moves, public.diamond_choice_rounds, public.wheel_card_awards;`);
      expect(blocker()).toBeUndefined();
    }
    sql(award(2, HORSE, CLUB, 'mines', 1, 5));
    expect(
      read<{ p: Preflight }>('SELECT public.fn_ca_horse_club_split_preflight() AS p').p.ready
    ).toBe(false);
    // An award the 24 hour rule has ended is finished work.
    sql(`UPDATE public.wheel_bonus_awards SET status = 'expired';`);
    expect(blocker()).toBeUndefined();
    // A person's unfinished work is not the horse split's business.
    sql(award(6, MEMBER, CLUB, 'mines', 1, 5));
    expect(blocker()).toBeUndefined();
  });
});
