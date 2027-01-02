import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterAll, beforeAll, expect } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './scratchPostgres';

/**
 * ONE DATABASE FOR EVERY TEST OF BORROWED HORSES: isolated PostgreSQL with production's own bodies for the buy-in, the
 * cash-out, the rebuy, the journals and every guard on a chair and a membership (tests/fixtures/club-horses-db), and
 * the migrations as shipped. Importing it starts one server for the importing file.
 *
 * A later migration of this feature joins by carrying the line "-- @club-horses-db", so every older promise is asked of
 * the newest bodies too.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const fixture = (name: string) => read(`tests/fixtures/club-horses-db/${name}.sql`);
const MIGRATION = read(
  'supabase/migrations/20270101202711_an_owner_can_turn_on_horses_in_a_club_outside_every_union.sql'
);
const ONE_BUSY_CLUB = read(
  'supabase/migrations/20270101212629_one_busy_club_skips_only_itself_when_horses_arrive.sql'
);

/** The later migrations that say they belong here, in order. */
const LATER = readdirSync(resolve(ROOT, 'supabase/migrations'))
  .filter((file) => file > '20270101212629' && file.endsWith('.sql'))
  .sort()
  .map((file) => read(`supabase/migrations/${file}`))
  .filter((sql) => /^-- @club-horses-db$/m.test(sql));

export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const [OWNER, CO_OWNER, ANN, BOB, CAT, STRANGER] = [1, 2, 3, 4, 5, 6].map(id);
export const HORSES = Array.from({ length: 20 }, (_, i) => id(50 + i));
export const [CLUB, OTHER_CLUB, REAL_CLUB, UNION] = [101, 102, 103, 104].map(id);
export const [TABLE, SECOND, DUEL, OTHER_TABLE] = [201, 202, 203, 204].map(id);
export const DEEP_STACK = '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3';

export const bin = [
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
let scratch = '';
let socket = '';
let started = false;
let made = 0;

export const environment = (db: string): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: 'C',
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGDATABASE: db,
    PGUSER: asRoot ? 'nobody' : process.env.USER || 'runner',
    PGSSLMODE: 'disable',
  };
  delete env.PGSERVICE;
  delete env.PGSERVICEFILE;
  return env;
};
const run = (db: string, cmd: string, args: string[], input?: string) => {
  const drop = asRoot && cmd !== 'psql';
  return execFileSync(
    drop ? 'runuser' : `${bin}/${cmd}`,
    drop ? ['-u', 'nobody', '--', `${bin}/${cmd}`, ...args] : args,
    { cwd: scratch, env: environment(db), input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
  );
};
export const ENGINE = `SELECT set_config('request.jwt.claim.role','service_role',false) \\g /dev/null\n`;
export const person = (who: string) =>
  `SELECT set_config('request.jwt.claim.sub','${who}',false), set_config('request.jwt.claim.role','authenticated',false) \\g /dev/null\n`;

/** One fresh copy of the seeded estate. */
export const club = () => {
  const db = `c${++made}`;
  run('postgres', 'psql', ['-X', '-q', '-c', `CREATE DATABASE ${db} TEMPLATE estate`]);
  const ask = (who: string, text: string) =>
    run(db, 'psql', ['-X', '-At', '-q', '-v', 'ON_ERROR_STOP=1'], who + text).trim();
  const engine = (text: string) => ask(ENGINE, text);
  const as = (who: string, call: string) => JSON.parse(ask(person(who), `SELECT ${call};`));
  const api = {
    db,
    engine,
    as,
    refusal: (text: string) => {
      try {
        engine(text);
      } catch (error) {
        return String((error as { stderr?: string }).stderr);
      }
      return '';
    },
    state: () => JSON.parse(engine(`SELECT smarter_private.club_horses_state('${CLUB}');`)),
    set: (on: boolean, horses = 3, chips = 1000, who = OWNER, where = CLUB) =>
      as(who, `public.fn_club_horses_set('${where}',${on},${horses},${chips})`),
    sit: (who: string, seat: number, table = TABLE, amount = 200) =>
      engine(`SELECT public.atomic_table_buyin('${who}','${table}',${seat},${amount},false,NULL,gen_random_uuid());
        UPDATE public.table_seats SET joined_at = now() - interval '10 minutes' WHERE user_id = '${who}';`),
    /** The engine's floor asks; the pace between two Horses is wound forward first. */
    arrive: (candidates = 'NULL::uuid[]') => {
      engine(
        `UPDATE smarter_private.club_horse_visits SET opened_at = opened_at - interval '10 minutes';`
      );
      return JSON.parse(engine(`SELECT public.fn_club_horses_arrive(${candidates});`));
    },
    /** The engine's own sweep of chairs whose player asked to leave. */
    sweep: () =>
      engine(`SELECT public.fn_cashout_seat_occupancy(user_id, table_id, seat_number, occupancy_id, 'voluntary')
                FROM public.table_seats WHERE leave_pending AND left_at IS NULL;`),
    leave: (who: string) =>
      engine(`SELECT public.fn_cashout_seat_occupancy(user_id, table_id, seat_number, occupancy_id, 'voluntary')
                FROM public.table_seats WHERE user_id = '${who}' AND left_at IS NULL;`),
    /** A hand: chips cross the felt. */
    wins: (winner: string, loser: string, amount: number) =>
      engine(`UPDATE public.table_seats SET stack = stack - ${amount} WHERE user_id = '${loser}' AND left_at IS NULL;
              UPDATE public.table_seats SET stack = stack + ${amount} WHERE user_id = '${winner}' AND left_at IS NULL;`),
    seated: () =>
      engine(`SELECT s.user_id FROM public.table_seats s JOIN public.profiles p ON p.id = s.user_id
               WHERE s.left_at IS NULL AND p.is_horse ORDER BY s.joined_at, 1;`)
        .split('\n')
        .filter(Boolean),
    leaving: () =>
      Number(
        engine(`SELECT count(*) FROM public.table_seats s JOIN public.profiles p ON p.id = s.user_id
                      WHERE s.left_at IS NULL AND p.is_horse AND s.leave_pending;`)
      ),
    bank: (where = CLUB) =>
      Number(engine(`SELECT chip_treasury FROM public.clubs WHERE id = '${where}';`)),
    /** Every chip there is, to the cent, wherever it stands. */
    chips: () =>
      engine(`SELECT (SELECT sum(chip_treasury + promo_balance) FROM public.clubs)
                   + (SELECT sum(chip_balance + promo_balance) FROM public.club_members)
                   + (SELECT coalesce(sum(stack), 0) FROM public.table_seats WHERE left_at IS NULL);`),
    /** Every balance a Horse or the bank holds is what its journal legs say. */
    unexplained: () =>
      engine(`WITH legs AS (
          SELECT to_type AS kind, to_entity_id AS who, club_id, amount AS d FROM public.chip_ledger
          UNION ALL SELECT from_type, from_entity_id, club_id, -amount FROM public.chip_ledger)
        SELECT coalesce(string_agg(x.who::text || ' ' || x.held || ' ' || x.said, '; '), '') FROM (
          SELECT c.id AS who, c.chip_treasury AS held, coalesce((SELECT sum(d) FROM legs WHERE kind = 'club_treasury' AND who = c.id), 0) AS said
            FROM public.clubs c
          UNION ALL
          SELECT m.user_id, m.chip_balance, coalesce((SELECT sum(d) FROM legs WHERE kind = 'player_wallet' AND who = m.user_id AND club_id = m.club_id), 0)
            FROM public.club_members m WHERE m.user_id IN (SELECT horse_id FROM smarter_private.club_horse_visits)) x WHERE x.held <> x.said;`),
    /** The Horses that are members of the club now. */
    members: () =>
      Number(
        engine(`SELECT count(*) FROM public.club_members WHERE club_id = '${CLUB}' AND user_id IN (SELECT horse_id FROM smarter_private.club_horse_visits)
                      AND membership_lifecycle_status = 'active';`)
      ),
  };
  return api;
};
export type Club = ReturnType<typeof club>;

/** Nothing of a Horse is left in the club, and no chip was made or lost. */
export const allHome = (c: Club, chips: string) => {
  c.arrive(`'{}'::uuid[]`); // the floor's next look ends the memberships
  expect(c.state()).toMatchObject({ playing: 0, chips_out: 0 });
  expect(c.seated()).toEqual([]);
  expect(c.members()).toBe(0);
  expect(
    c.engine(
      `SELECT coalesce(sum(chip_balance + promo_balance), 0) FROM public.club_members WHERE user_id IN (SELECT horse_id FROM smarter_private.club_horse_visits);`
    )
  ).toMatch(/^0(\.00)?$/);
  expect(c.chips()).toBe(chips);
  expect(c.unexplained()).toBe('');
};

beforeAll(() => {
  if (!bin) throw new Error('PostgreSQL binaries are required for the borrowed Horses regression');
  scratch = mkdtempSync(resolve(tmpdir(), 'club-horses-'));
  if (asRoot) chmodSync(scratch, 0o777);
  socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  const log = resolve(scratch, 'postgres.log');
  run('postgres', 'initdb', ['-D', data, '-A', 'trust']);
  showServerLogWhenStartFails(log, () =>
    run('postgres', 'pg_ctl', [
      '-D',
      data,
      '-l',
      log,
      '-o',
      scratchPostgresListenOptions(socket),
      '-w',
      'start',
    ])
  );
  started = true;
  run('postgres', 'psql', ['-X', '-q', '-c', 'CREATE DATABASE estate']);
  const install = (text: string) =>
    run('estate', 'psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1'], text);
  install(
    `${fixture('estate')}\n${fixture('tables')}\nSET check_function_bodies = off;\n${fixture('functions')}
     ${fixture('replaced')}\n${fixture('stubs')}\n${fixture('triggers')}`
  );
  install(MIGRATION);
  install(ONE_BUSY_CLUB);
  for (const sql of LATER) install(sql);
  install(`
    INSERT INTO public.profiles(id, username, email, is_horse, horse_status, status)
      SELECT ('00000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, 'p' || i,
        CASE WHEN i = 1 THEN 'ca-customization-cert-postdeploy-standing-owner@example.invalid' ELSE 'p' || i || '@example.test' END,
        i >= 50, CASE WHEN i >= 50 THEN 'available' END, 'active' FROM generate_series(1, 69) i WHERE i < 10 OR i >= 50;
    INSERT INTO public.ca_horse_active_roster(horse_id, rank, hands, chosen_at) SELECT id, 1, 1, now() FROM public.profiles WHERE is_horse;
    INSERT INTO public.ca_horse_fleet_register(horse_id) SELECT id FROM public.profiles WHERE is_horse;
    INSERT INTO public.ca_horse_club_split_state(singleton, phase) VALUES (true, 'enforcing');
    INSERT INTO public.ca_horse_club_assignments(horse_id, club_id) SELECT id, '${DEEP_STACK}' FROM public.profiles WHERE is_horse;
    INSERT INTO public.clubs(id, name, owner_id, chip_treasury, union_id) VALUES
      ('${CLUB}','River','${OWNER}',10000,NULL), ('${OTHER_CLUB}','Creek','${OWNER}',5000,NULL),
      ('${REAL_CLUB}','Ocean','${ANN}',5000,NULL), ('${UNION}','Union House','${STRANGER}',0,NULL);
    INSERT INTO public.unions(id, name, owner_id) VALUES ('${UNION}','Union','${STRANGER}');
    SELECT set_config('app.club_membership_source','join_club',false) \\g /dev/null
    INSERT INTO public.club_members(club_id, user_id, role, status) VALUES
      ('${CLUB}','${OWNER}','owner','active'), ('${CLUB}','${CO_OWNER}','co_owner','active'),
      ('${CLUB}','${ANN}','player','active'), ('${CLUB}','${BOB}','player','active'), ('${CLUB}','${CAT}','player','active'),
      ('${OTHER_CLUB}','${BOB}','player','active'), ('${REAL_CLUB}','${ANN}','owner','active');
    SELECT set_config('app.ledger_autoskip_club_members','1',false) \\g /dev/null
    UPDATE public.club_members SET chip_balance = 1000 WHERE role = 'player';
    INSERT INTO public.tables(id, club_id, name, status, small_blind, big_blind, min_buy_in, max_buy_in, max_players, game_variant) VALUES
      ('${TABLE}','${CLUB}','Hold''em','waiting',1,2,80,200,6,'nlh'), ('${SECOND}','${CLUB}','Second','waiting',1,2,80,200,6,'nlh'),
      ('${DUEL}','${CLUB}','Heads Up','waiting',1,2,80,200,2,'nlh'), ('${OTHER_TABLE}','${OTHER_CLUB}','Creek','waiting',1,2,80,200,6,'nlh');
  `);
}, 120_000);
afterAll(() => {
  if (started)
    run('postgres', 'pg_ctl', ['-D', resolve(scratch, 'data'), '-m', 'immediate', '-w', 'stop']);
  for (const dir of [scratch, socket]) if (dir) rmSync(dir, { recursive: true, force: true });
});

/** One session of its own: what it said, and how long it took. */
export const session = (c: Club, text: string) =>
  new Promise<{ said: string; ms: number }>((done) => {
    const from = Date.now();
    const child = spawn(`${bin}/psql`, ['-X', '-At', '-q'], { env: environment(c.db) });
    let said = '';
    child.stdout.on('data', (part) => (said += part));
    child.stderr.on('data', (part) => (said += part));
    child.on('close', () => done({ said, ms: Date.now() - from }));
    child.stdin.end(text);
  });
export const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
export const cashOut = (who: string) =>
  `SELECT public.fn_cashout_seat_occupancy(user_id, table_id, seat_number, occupancy_id, 'voluntary')
     FROM public.table_seats WHERE user_id = '${who}' AND left_at IS NULL;`;
