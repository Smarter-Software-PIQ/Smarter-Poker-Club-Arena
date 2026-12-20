/**
 * THE CHIP-DUMP DETECTOR READS THE CHIPS THAT WENT IN (2026-12-18).
 *
 * detect_chip_dump_v1 counted a pair only where hand_history.players[] carried
 * chips_invested > 0, a key the engine has never written, so it could not flag
 * anything, reported hands_scanned 0 on a green run, and re-read 24 hours of
 * hands every 30 minutes until its own timeout cancelled it.
 *
 * Runs the shipped migration on a real scratch PostgreSQL, against hands in the
 * engine's own shape (players without chips_invested, actions with it). The
 * first test installs the OLD body and shows it blind to the same hands.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const MIGRATIONS = resolve(__dirname, '../supabase/migrations');
const read = (suffix: string) => {
  const file = readdirSync(MIGRATIONS).find((f) => f.endsWith(suffix));
  if (!file) throw new Error(`migration ${suffix} not found`);
  return readFileSync(join(MIGRATIONS, file), 'utf8');
};
const OLD = read('_wave2_anticheat_rpcs_stat_index_spills_crons_overlay.sql');
const NEW = read('_chip_dump_detector_reads_the_chips_that_went_in.sql');
const oldFunction = OLD.slice(
  OLD.indexOf('CREATE OR REPLACE FUNCTION public.detect_chip_dump_v1('),
  OLD.indexOf('CREATE OR REPLACE FUNCTION public.detect_bot_timing_v1(')
);

const PG_BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));
const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const k of Object.keys(env)) if (k.startsWith('PG')) delete env[k];

let scratch = '';
let socketDir = '';
let started = false;

function run(sql: string) {
  return spawnSync(
    `${PG_BIN}/psql`,
    [
      ...['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socketDir],
      ...['-p', SCRATCH_POSTGRES_PORT, '-U', 'postgres', '-d', 'postgres'],
    ],
    { input: sql, encoding: 'utf8', env }
  );
}
function psql(sql: string) {
  const r = run(sql);
  if (r.status !== 0) throw new Error(`psql failed (${r.status}): ${r.stderr}\n${r.stdout}`);
  return r.stdout.trim();
}

const GIVER = '00000000-0000-0000-0000-00000000000a';
const TAKER = '00000000-0000-0000-0000-00000000000b';
const HORSE = '00000000-0000-0000-0000-00000000000c';
const OTHER = '00000000-0000-0000-0000-00000000000d';

type Act = [user: string, stage: string, action: string, amount?: number, dead?: boolean];
interface Hand {
  acts: Act[];
  winners: string[];
  pot: number;
  minutesAgo?: number;
  copies?: number;
  tournament?: boolean;
}
const lit = (v: unknown) => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
const rows = (acts: Act[]) =>
  acts.map(([userId, stage, action, amount, dead]) => ({ userId, stage, action, amount, dead }));
function insert(h: Hand) {
  const seated = [...new Set([...h.acts.map((a) => a[0]), ...h.winners])].map((userId, i) => ({
    seat: i + 1,
    cards: [],
    stack: 100,
    userId,
    username: 'x',
  }));
  const winners = h.winners.map((userId) => ({ userId, amount: h.pot / h.winners.length }));
  return `INSERT INTO public.hand_history
      (created_at, ended_at, pot_size, big_blind, tournament_id, players, winners, actions)
    SELECT now() - interval '${h.minutesAgo ?? 60} minutes' - g * interval '1 second', now(),
           ${h.pot}, 2, ${h.tournament ? 'gen_random_uuid()' : 'NULL'},
           ${lit(seated)}, ${lit(winners)}, ${lit(rows(h.acts))}
      FROM generate_series(1, ${h.copies ?? 1}) g;`;
}
/** The giver raises, calls a shove for 200 in all, and the taker wins it. */
const dump = (giver: string, taker: string, copies: number, minutesAgo = 60): Hand => ({
  copies,
  minutesAgo,
  pot: 400,
  winners: [taker],
  acts: [
    [giver, 'preflop', 'sb', 1, false],
    [taker, 'preflop', 'bb', 2, false],
    [giver, 'preflop', 'raise', 6],
    [taker, 'preflop', 'call', 4],
    [taker, 'flop', 'all_in', 250],
    [giver, 'flop', 'call', 194],
    [taker, 'flop', 'return', 56],
  ],
});

const invested = (acts: Act[]) =>
  JSON.parse(
    psql(`SELECT COALESCE(jsonb_object_agg(right(i.user_id::text, 1), i.invested), '{}')
            FROM smarter_private.hand_chips_invested(${lit(rows(acts))}) i;`)
  );
const scan = (args = "now() - interval '24 hours', now(), 10000") =>
  JSON.parse(psql(`SELECT public.detect_chip_dump_v2(${args});`));

beforeAll(() => {
  if (!PG_BIN) throw new Error('PostgreSQL binaries are required for this law');
  scratch = mkdtempSync(join(tmpdir(), 'ca-chip-dump-'));
  socketDir = scratchPostgresSocket();
  const data = join(scratch, 'd');
  const log = join(scratch, 'pg.log');
  execFileSync(`${PG_BIN}/initdb`, ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale'], {
    env,
    stdio: 'pipe',
  });
  showServerLogWhenStartFails(log, () =>
    execFileSync(
      `${PG_BIN}/pg_ctl`,
      ['-D', data, '-l', log, '-o', scratchPostgresListenOptions(socketDir), '-w', 'start'],
      { env, stdio: 'pipe' }
    )
  );
  started = true;
  psql(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
    CREATE SCHEMA smarter_private;
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean);
    INSERT INTO public.profiles VALUES
      ('${GIVER}', false), ('${TAKER}', false), ('${HORSE}', true), ('${OTHER}', NULL);
    CREATE TABLE public.hand_history (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL,
      ended_at timestamptz, tournament_id uuid, pot_size numeric, big_blind numeric,
      players jsonb, winners jsonb, actions jsonb);
    CREATE INDEX ON public.hand_history (created_at DESC);
    ${oldFunction}`);
});

afterAll(() => {
  if (started) {
    spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'd'), '-m', 'immediate', 'stop'], { env });
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  if (socketDir) rmSync(socketDir, { recursive: true, force: true });
});

describe('the chip-dump detector reads the chips that went in', () => {
  it('the retired body saw nothing in forty dumped hands; the shipped one answers through the same name', () => {
    const v1 = `SELECT jsonb_agg(to_jsonb(r))
                  FROM public.detect_chip_dump_v1(now() - interval '24 hours', now(), 50000) r;`;
    psql(insert(dump(GIVER, TAKER, 40)));
    expect(psql(v1)).toBe('');

    psql(NEW);
    expect(JSON.parse(psql(v1))).toEqual([
      {
        giver: GIVER,
        receiver: TAKER,
        hands_together: 40,
        giver_losses_to_receiver: 40,
        net_transfer: 8000,
        giver_total_hands: 40,
        giver_total_wins: 0,
        hands_scanned: 40,
      },
    ]);
  });

  describe('with a clean rollup', () => {
    beforeEach(() => {
      psql(`TRUNCATE public.hand_history, smarter_private.chip_dump_pair_hours,
                     smarter_private.chip_dump_player_hours;
            UPDATE smarter_private.chip_dump_scan_state
               SET covered_from = date_trunc('hour', now() - interval '24 hours'),
                   scanned_through = date_trunc('hour', now() - interval '24 hours'),
                   scanned_id = '00000000-0000-0000-0000-000000000000' WHERE id;`);
    });

    it('a raise is a street total, a call is an increment, dead money is extra and a return comes off', () => {
      // sb 1, raise to 6, re-raised to 18, calls 12 more: 18 in, not 19.
      expect(
        invested([
          [GIVER, 'preflop', 'sb', 1, false],
          [TAKER, 'preflop', 'bb', 2, false],
          [TAKER, 'preflop', 'ante', 2, true],
          [GIVER, 'preflop', 'raise', 6],
          [TAKER, 'preflop', 'raise', 18],
          [GIVER, 'preflop', 'call', 12],
          [TAKER, 'flop', 'bet', 20],
          [GIVER, 'flop', 'fold', 0],
          [TAKER, 'flop', 'return', 20],
          ['system', 'river', 'rit_board_2:2diamonds'],
        ])
      ).toEqual({ a: 18, b: 20 });
      // A bomb pot: dead antes, then a bet, a raise and a short all-in over the bet.
      expect(
        invested([
          [GIVER, 'preflop', 'bomb_ante', 4, true],
          [TAKER, 'preflop', 'bomb_ante', 4, true],
          [GIVER, 'flop', 'bet', 10],
          [TAKER, 'flop', 'raise', 30],
          [GIVER, 'flop', 'all_in', 25],
          [TAKER, 'flop', 'return', 5],
        ])
      ).toEqual({ a: 29, b: 29 });
      expect(invested([])).toEqual({});
    });

    it('nets both directions, so two players trading pots are not a transfer', () => {
      psql(insert(dump(GIVER, TAKER, 20)) + insert(dump(TAKER, GIVER, 18, 70)));
      expect(scan()).toMatchObject({
        hands_scanned: 38,
        hands_reconciled: 38,
        pairs_compared: 2,
        pairs: [],
      });
    });

    it('says who is a horse and leaves nobody out', () => {
      psql(insert(dump(HORSE, TAKER, 30)) + insert(dump(GIVER, OTHER, 35)));
      const pairs = scan().pairs as Array<Record<string, unknown>>;
      expect(pairs.map((p) => [p.giver, p.giver_is_horse, p.receiver_is_horse])).toEqual([
        [GIVER, false, false],
        [HORSE, true, false],
      ]);
      expect(pairs[0]).toMatchObject({
        net_transfer: 7000,
        net_transfer_bb: 3500,
        receiver_losses_to_giver: 0,
      });
    });

    it('split pots and tournament stacks are never a transfer, and a zero-pair scan says what it read', () => {
      psql(
        insert({ ...dump(GIVER, TAKER, 40), winners: [TAKER, OTHER] }) +
          insert({ ...dump(GIVER, TAKER, 40), tournament: true })
      );
      expect(
        psql(`SELECT r.giver IS NULL, r.hands_scanned
                FROM public.detect_chip_dump_v1(now() - interval '24 hours', now(), 50000) r;`)
      ).toBe('t|40');
      expect(scan()).toMatchObject({ hands_scanned: 0, pairs: [] });
    });

    it('a hand is read once: the next run reads only what is new and a pair adds up across runs', () => {
      psql(insert(dump(GIVER, TAKER, 20, 120)));
      expect(scan()).toMatchObject({ hands_scanned: 20, catching_up: false });
      expect(scan().hands_scanned).toBe(0);
      // Step the mark back to before the later hands, as half an hour of play would.
      psql(`UPDATE smarter_private.chip_dump_scan_state
               SET scanned_through = now() - interval '100 minutes' WHERE id;`);
      psql(insert(dump(GIVER, TAKER, 15, 60)));
      const r = scan();
      expect(r.hands_scanned).toBe(15);
      expect(r.pairs[0]).toMatchObject({
        hands_together: 35,
        net_transfer: 7000,
        giver_total_hands: 35,
      });
    });

    it('a backlog is read in bounded steps with no hand skipped or read twice', () => {
      psql(insert(dump(GIVER, TAKER, 25)));
      psql(`UPDATE public.hand_history
               SET created_at = date_trunc('minute', now() - interval '1 hour');`);
      const steps = [1, 2, 3].map(() => scan("now() - interval '24 hours', now(), 10"));
      expect(steps.map((s) => [s.hands_scanned, s.catching_up])).toEqual([
        [10, true],
        [10, true],
        [5, false],
      ]);
      expect(steps[2].pairs[0].hands_together).toBe(25);
    });

    it('a scan that finds no invested chips fails loudly and does not move the mark', () => {
      psql(insert(dump(GIVER, TAKER, 40)));
      psql(`UPDATE public.hand_history SET actions = (
              SELECT jsonb_agg(a - 'amount') FROM jsonb_array_elements(actions) a);`);
      const before = psql('SELECT scanned_through FROM smarter_private.chip_dump_scan_state;');
      const blind = run(`SELECT public.detect_chip_dump_v2(now() - interval '24 hours');`);
      expect(blind.status).not.toBe(0);
      expect(blind.stderr).toContain('chip-dump scan is blind: 40 hands scanned');
      const v1 = run(`SELECT * FROM public.detect_chip_dump_v1(now() - interval '24 hours');`);
      expect(v1.status).not.toBe(0);
      expect(psql('SELECT scanned_through FROM smarter_private.chip_dump_scan_state;')).toBe(
        before
      );
    });

    it('a hand record whose chips stop adding up to its pots is refused, not guessed at', () => {
      psql(insert({ ...dump(GIVER, TAKER, 30), pot: 500 }) + insert(dump(GIVER, TAKER, 10)));
      const r = run(`SELECT public.detect_chip_dump_v2(now() - interval '24 hours');`);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain('only 10 of 40 hands add up to their own pot');
    });

    it('only the service role may run it, and it writes nothing a player can feel', () => {
      expect(
        psql(`SELECT count(*)
                FROM unnest(ARRAY['public.detect_chip_dump_v1(timestamptz,timestamptz,integer)',
                                  'public.detect_chip_dump_v2(timestamptz,timestamptz,integer)']) f,
                     unnest(ARRAY['anon','authenticated','service_role']) r
               WHERE has_function_privilege(r, f, 'EXECUTE') <> (r = 'service_role');`)
      ).toBe('0');
      const body = NEW.slice(NEW.indexOf('\nBEGIN;')).replace(/--[^\n]*/g, '');
      const written = [
        ...body.matchAll(/\b(?:INSERT INTO|UPDATE|DELETE FROM)\s+([a-z_]+\.[a-z_]+)/g),
      ].map((m) => m[1]);
      expect(new Set(written)).toEqual(
        new Set([
          'smarter_private.chip_dump_scan_state',
          'smarter_private.chip_dump_pair_hours',
          'smarter_private.chip_dump_player_hours',
        ])
      );
    });
  });
});
