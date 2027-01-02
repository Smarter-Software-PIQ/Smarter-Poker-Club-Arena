/**
 * Native PostgreSQL proof for
 * *_a_horse_with_a_way_in_leaves_the_satellite_to_others.sql (owner 2027-01-01).
 *
 * The entry door is the repository's own definition, patched by the real
 * migration. What it delegates to (locks, clock, wallet, the money core) is
 * stubbed: this proves the Horse's choice and nothing about the money.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';
import { postgresBin } from '../helpers/postgresBin';

const MIG_DIR = join(__dirname, '..', '..', 'supabase/migrations');
const MIG = join(
  MIG_DIR,
  readdirSync(MIG_DIR).find((f) =>
    f.endsWith('_a_horse_with_a_way_in_leaves_the_satellite_to_others.sql')
  )!
);
const DOOR = readFileSync(
  join(MIG_DIR, '20261028195328_horse_scheduled_mtt_purchases_begin_ten_minutes_before_start.sql'),
  'utf8'
).match(
  /CREATE OR REPLACE FUNCTION public\.fn_register_horse_for_tournament\([^)]*boolean\)[\s\S]*?AS (\$\w*\$)[\s\S]*?\1;?/i
)![0];

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [EVENT, SAT_A, SAT_B, OTHER_EVENT, HORSE, PERSON] = [1, 2, 3, 4, 10, 11].map(id);

const PG = postgresBin();
const suite = PG ? describe : describe.skip;

suite('a horse with a way in leaves the satellite to others (native PostgreSQL)', () => {
  const dir = join(process.env.PG_SCRATCH_PARENT || tmpdir(), `way-in-${process.pid}`);
  const data = join(dir, 'data');
  let sock = '';
  const run = (cmd: string, args: string[]) =>
    spawnSync(join(PG!, cmd), args, {
      encoding: 'utf8',
      env: { ...process.env, PGHOST: sock, PGPORT: SCRATCH_POSTGRES_PORT, PGUSER: 'postgres' },
    });
  const ok = (sql: string) => {
    const file = join(dir, 'q.sql');
    writeFileSync(file, sql);
    const r = run('psql', ['-v', 'ON_ERROR_STOP=1', '-qtAX', '-d', 'postgres', '-f', file]);
    if ((r.status ?? 1) !== 0) throw new Error(r.stdout + r.stderr);
    return r.stdout.trim();
  };
  const enter = (event: string, who: string) => {
    const r = JSON.parse(
      ok(`SELECT public.fn_register_horse_for_tournament('${event}','${who}',true)`)
    );
    return r.ok ? 'entered' : r.reason;
  };
  const seat = (event: string, who: string, status = 'registered') =>
    ok(`INSERT INTO public.tournament_players VALUES ('${event}','${who}','${status}')`);
  const ticket = (value: number, status = 'issued') =>
    ok(
      `INSERT INTO public.tournament_tickets VALUES (gen_random_uuid(),'${HORSE}',${value},'${status}','tournament_entry_only',NULL)`
    );

  beforeAll(() => {
    mkdirSync(dir, { mode: 0o700 });
    sock = scratchPostgresSocket();
    const init = run('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-sync']);
    if (init.status !== 0) throw new Error(init.stderr);
    const log = join(dir, 'pg.log');
    showServerLogWhenStartFails(log, () => {
      const start = run('pg_ctl', [
        '-D',
        data,
        '-l',
        log,
        '-o',
        scratchPostgresListenOptions(sock),
        'start',
      ]);
      if (start.status !== 0) throw new Error(start.stderr);
    });
    ok(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA extensions;
      CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean);
      CREATE TABLE public.tournaments (id uuid PRIMARY KEY, satellite_target_id uuid, status text,
        start_time timestamptz DEFAULT now(), buy_in_amount numeric, buy_in_fee numeric, free_buy boolean,
        format_contract text DEFAULT 'mtt-v2', club_id uuid, union_id uuid);
      CREATE TABLE public.tournament_players (tournament_id uuid, user_id uuid, status text);
      CREATE TABLE public.tournament_tickets (id uuid, holder_id uuid, value numeric, status text,
        redemption_mode text, source_satellite_id uuid);
      CREATE FUNCTION public.fn_poker_diamond_tournament(uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
      CREATE FUNCTION public.fn_lightning_pilot_assignment_blocks(uuid,uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
      CREATE FUNCTION public.fn_ca_lock_tournament_registration_acquisition(uuid,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"ok":true}'::jsonb $$;
      CREATE FUNCTION public.fn_ca_lock_tournament_seat_acquisition(uuid,uuid,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"ok":true}'::jsonb $$;
      CREATE FUNCTION public.fn_ca_horse_mtt_purchase_window_open(text,text,timestamptz,timestamptz) RETURNS boolean LANGUAGE sql AS 'SELECT true';
      CREATE FUNCTION public.fn_ca_entry_paying_club(uuid,uuid) RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
      CREATE FUNCTION public.fn_register_horse_for_tournament_before_terminal_gate(t uuid, u uuid, w boolean)
        RETURNS jsonb LANGUAGE sql AS $$ INSERT INTO public.tournament_players VALUES (t,u,'registered'); SELECT '{"ok":true}'::jsonb $$;
      ${DOOR.replace(/;?\s*$/, ';')}
      INSERT INTO public.profiles VALUES ('${HORSE}',true),('${PERSON}',false);
      INSERT INTO public.tournaments (id,satellite_target_id,status,buy_in_amount,buy_in_fee) VALUES
        ('${EVENT}',NULL,'REGISTERING',180,20),('${OTHER_EVENT}',NULL,'REGISTERING',31.5,3.5),
        ('${SAT_A}','${EVENT}','REGISTERING',22.5,2.5),('${SAT_B}','${EVENT}','RUNNING',22.5,2.5);`);
    const r = run('psql', ['-v', 'ON_ERROR_STOP=1', '-qX', '-d', 'postgres', '-f', MIG]);
    if (r.status !== 0) throw new Error(r.stdout + r.stderr);
  }, 60_000);

  afterAll(() => {
    run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    ok('TRUNCATE public.tournament_players, public.tournament_tickets');
  });

  it('enters a horse that has no way into the event', () => {
    expect(enter(SAT_A, HORSE)).toBe('entered');
  });

  it('refuses one that holds a seat, a ticket of that price, or a place in another satellite', () => {
    seat(EVENT, HORSE);
    expect(enter(SAT_A, HORSE)).toBe('horse_already_has_a_way_in');
    ok('TRUNCATE public.tournament_players');
    ticket(200);
    expect(enter(SAT_A, HORSE)).toBe('horse_already_has_a_way_in');
    ok('TRUNCATE public.tournament_tickets');
    seat(SAT_B, HORSE, 'playing');
    expect(enter(SAT_A, HORSE)).toBe('horse_already_has_a_way_in');
  });

  it('lets it back once the seat, ticket or satellite is gone', () => {
    seat(EVENT, HORSE, 'eliminated');
    seat(SAT_B, HORSE, 'eliminated');
    ticket(200, 'redeemed');
    ticket(35);
    seat(OTHER_EVENT, HORSE);
    expect(enter(SAT_A, HORSE)).toBe('entered');
  });

  it('never stops the event itself, a retry of a paid entry, or a person', () => {
    ticket(200);
    expect(enter(EVENT, HORSE)).toBe('entered');
    ok('TRUNCATE public.tournament_players');
    seat(SAT_A, HORSE);
    seat(EVENT, HORSE);
    expect(enter(SAT_A, HORSE)).toBe('entered');
    seat(EVENT, PERSON);
    expect(enter(SAT_A, PERSON)).toBe('entered');
  });
});
