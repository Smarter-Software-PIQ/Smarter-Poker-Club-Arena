import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

/**
 * A CLUB CROSSES A UNION WHOLE (2026-12-31), on real isolated PostgreSQL over
 * production's own tables, functions and triggers
 * (tests/fixtures/union-crossing-db). Never live: a second union cannot exist in
 * production, and no club has ever left Midway.
 *
 * `before` runs production's bodies as they were, and shows each defect.
 * `after` runs the same crossings over the migration.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const FIXTURE = ['before', 'schema', 'functions', 'triggers']
  .map((name) => read(`tests/fixtures/union-crossing-db/${name}.sql`))
  .join('\n');
const MIGRATION = read(
  'supabase/migrations/20270101042049_a_club_crosses_a_union_with_its_week_whole.sql'
);
// Production's CHECK rules and the two request tables, and the one door in and out (2027-01-02).
const DOORS = ['checks', 'doors']
  .map((name) => read(`tests/fixtures/union-crossing-db/${name}.sql`))
  .join('\n');
const ONE_DOOR = [
  '20270102063111_a_union_has_one_open_leave_request_from_a_club',
  '20270102063118_one_door_into_and_out_of_a_union',
  '20270102071114_a_union_membership_ends_only_at_its_door',
].map((name) => read(`supabase/migrations/${name}.sql`));
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [OWNER, HOST, PLAYER, HORSE, AGENT, OTHER] = [1, 2, 3, 4, 5, 6].map(id);
const [UNION, CLUB, SIBLING] = [11, 21, 22].map(id);
const [GAME, TABLE, SCHEDULE, EVENT, FINISHED] = [31, 32, 33, 34, 35].map(id);
const [UNION_TABLE, UNION_EVENT, OWN_TABLE] = [41, 42, 43].map(id);

const WEEK = `public.fn_union_week_start(now())`;
const LAST_WEEK = `public.fn_union_prev_week_start(now())`;

const bin = [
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

const run = (db: string, cmd: string, args: string[], input?: string) => {
  const drop = asRoot && cmd !== 'psql';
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
  return execFileSync(
    drop ? 'runuser' : `${bin}/${cmd}`,
    drop ? ['-u', 'nobody', '--', `${bin}/${cmd}`, ...args] : args,
    { cwd: scratch, env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
  );
};
const on = (db: string) => ({
  sql: (text: string) => run(db, 'psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text),
  one: (text: string) => run(db, 'psql', ['-X', '-At', '-q', '-v', 'ON_ERROR_STOP=1'], text).trim(),
});
type Db = ReturnType<typeof on>;

/** Every chip there is, to the cent, wherever it stands. */
const chips = (db: Db) =>
  db.one(`SELECT
      (SELECT COALESCE(sum(COALESCE(chip_treasury,0)+COALESCE(promo_balance,0)+COALESCE(insurance_balance,0)),0) FROM public.clubs)
    + (SELECT COALESCE(sum(COALESCE(chip_balance,0)+COALESCE(promo_balance,0)+COALESCE(held_chips,0)+COALESCE(locked_chips,0)),0) FROM public.club_members)
    + (SELECT COALESCE(sum(COALESCE(agent_wallet_balance,0)+COALESCE(promo_wallet_balance,0)),0) FROM public.agents)
    + (SELECT COALESCE(sum(balance),0) FROM public.spin_bonus_pools)
    + (SELECT COALESCE(sum(main_balance+backup_balance+promo_balance),0) FROM public.bbj_pools)
    + (SELECT COALESCE(sum(s.stack),0) FROM public.table_seats s WHERE s.left_at IS NULL)
    + (SELECT COALESCE(sum(chip_balance+COALESCE(rake_wallet,0)+COALESCE(promo_wallet,0)),0) FROM public.union_wallets)`);

/** A standalone club running one of everything, with every wallet that must be empty to join at zero. */
const seed = (db: Db) =>
  db.sql(`
    INSERT INTO public.profiles(id, username, is_horse) VALUES
      ('${OWNER}','owner',false),('${HOST}','host',false),('${PLAYER}','player',false),
      ('${HORSE}','horse',true),('${AGENT}','agent',false),('${OTHER}','other',false);
    INSERT INTO public.clubs(id, name, owner_id, is_union, asset, chip_treasury, promo_balance, union_id) VALUES
      ('${UNION}','Union House','${OWNER}',true,'chips',0,0,NULL),
      ('${SIBLING}','Sibling','${OTHER}',false,'chips',0,0,NULL),
      ('${CLUB}','Crossing','${HOST}',false,'chips',0,0,NULL);
    INSERT INTO public.unions(id, name, owner_id) VALUES ('${UNION}','Union','${OWNER}');
    INSERT INTO public.union_wallets(union_id, chip_balance) VALUES ('${UNION}', 9000.25);
    INSERT INTO public.bbj_pools(union_id, main_balance, backup_balance, promo_balance, status)
      VALUES ('${UNION}', 300.10, 0, 0, 'active');
    INSERT INTO public.union_clubs(union_id, club_id) VALUES ('${UNION}','${SIBLING}');
    UPDATE public.clubs SET chip_treasury = 700 WHERE id = '${SIBLING}';
    INSERT INTO public.club_members(club_id, user_id, role, chip_balance, is_bot) VALUES
      ('${CLUB}','${HOST}','owner',0,false),('${CLUB}','${PLAYER}','player',0,false),
      ('${CLUB}','${AGENT}','agent',0,false),('${CLUB}','${HORSE}','player',412.35,false);
    INSERT INTO public.agents(id, club_id, user_id, role, status, commission_rate)
      VALUES ('${id(51)}','${CLUB}','${AGENT}','agent','active',0.5);
    INSERT INTO public.bbj_pools(club_id, main_balance, backup_balance, promo_balance, status)
      VALUES ('${CLUB}', 0, 0, 0, 'active');
    INSERT INTO public.spin_bonus_pools(club_id, owner_kind, balance, is_active, activated_at)
      VALUES ('${CLUB}','club',40.20,true,now());
    UPDATE public.clubs SET spins_enabled = true, spins_preseed_amount = 40 WHERE id = '${CLUB}';
    INSERT INTO public.cash_games(id, club_id, variant, sb, bb, template_name, enabled, state)
      VALUES ('${GAME}','${CLUB}','nlh',1,2,'classic',true,'live');
    INSERT INTO public.tables(id, club_id, name, status, cluster_id, big_blind) VALUES ('${TABLE}','${CLUB}','NLH 1/2','running','${GAME}',2);
    INSERT INTO public.table_seats(table_id, user_id, club_id, seat_number, stack)
      VALUES ('${TABLE}','${HORSE}','${CLUB}',1,87.65);
    INSERT INTO public.tournament_schedules(id, club_id, name, active) VALUES ('${SCHEDULE}','${CLUB}','Daily',true);
    INSERT INTO public.tournaments(id, club_id, name, status, schedule_id)
      VALUES ('${EVENT}','${CLUB}','Tonight','REGISTERING','${SCHEDULE}');
    INSERT INTO public.union_accounting_runs(union_id, period_start, period_end, status)
      VALUES ('${UNION}', ${LAST_WEEK}, ${WEEK}, 'complete');`);

const join = (db: Db, at = 'now()') =>
  db.sql(
    `INSERT INTO public.union_clubs(union_id, club_id, joined_at) VALUES ('${UNION}','${CLUB}',${at})`
  );
const asOwner = (sql: string) =>
  `SELECT set_config('request.jwt.claims', '{"sub":"${OWNER}","role":"authenticated"}', false) IS NULL;\n${sql}`;
const last = (text: string) => text.split('\n').at(-1) ?? '';
const expel = (db: Db, force = false) =>
  JSON.parse(
    last(
      db.one(asOwner(`SELECT public.fn_union_expel_club('${UNION}','${CLUB}','test',${force});`))
    )
  ) as { success: boolean; error?: string; blockers?: Record<string, unknown> };
const rake = (db: Db, union: string | null, at: string) =>
  db.sql(`INSERT INTO public.accounting_cash_rake_sources
      (rake_record_id, player_id, club_id, union_id, coordinator_union_id, earned_at, rake_credit, contract)
    VALUES (gen_random_uuid(),'${PLAYER}','${CLUB}',${union ? `'${union}'` : 'NULL'},${union ? `'${union}'` : 'NULL'},${at},3.25,'{}')`);
/** What is left behind that neither side can run: open games, live schedules, seats. */
const stranded = (db: Db) =>
  db.one(`SELECT (SELECT count(*) FROM public.tables WHERE club_id='${CLUB}' AND status NOT IN ('closed','deleted') AND NOT COALESCE(is_deleted,false))
    || '|' || (SELECT count(*) FROM public.tournaments WHERE club_id='${CLUB}' AND status NOT IN ('COMPLETED','CANCELLED'))
    || '|' || (SELECT count(*) FROM public.tournament_schedules WHERE club_id='${CLUB}' AND active)
    || '|' || (SELECT count(*) FROM public.cash_games WHERE club_id='${CLUB}' AND (enabled OR state <> 'dormant'))
    || '|' || (SELECT count(*) FROM public.table_seats WHERE club_id='${CLUB}' AND left_at IS NULL)`);
const standing = (db: Db, user = OWNER) =>
  db.one(
    `SELECT COALESCE((SELECT membership_lifecycle_status FROM public.club_members WHERE club_id='${CLUB}' AND user_id='${user}'),'none')`
  );
/** An event the club ran under the union's name long ago, with an entrant. */
const oldUnionEvent = (db: Db) =>
  db.sql(`SET session_replication_role = replica;
    INSERT INTO public.tournaments(id, club_id, union_id, name, status) VALUES ('${FINISHED}','${CLUB}','${UNION}','Last Spring','COMPLETED');
    INSERT INTO public.tournament_players(tournament_id, user_id, club_id, status) VALUES ('${FINISHED}','${PLAYER}','${CLUB}','eliminated');`);

beforeAll(() => {
  if (!bin) throw new Error('PostgreSQL binaries are required for the union crossing regression');
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  scratch = mkdtempSync(resolve(cache, 'union-crossing-'));
  if (asRoot) chmodSync(scratch, 0o777);
  socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  run('postgres', 'initdb', ['-D', data, '-A', 'trust']);
  showServerLogWhenStartFails(resolve(scratch, 'postgres.log'), () =>
    run('postgres', 'pg_ctl', [
      '-D',
      data,
      '-l',
      resolve(scratch, 'postgres.log'),
      '-o',
      `${scratchPostgresListenOptions(socket)} -c fsync=off`,
      '-w',
      'start',
    ])
  );
  started = true;
  const admin = on('postgres');
  admin.sql('CREATE DATABASE was');
  on('was').sql(FIXTURE);
  admin.sql('CREATE DATABASE now TEMPLATE was');
  // Installed as production installs it.
  on('now').sql(`SET SESSION AUTHORIZATION postgres;\n${MIGRATION}`);
  on('now').sql(DOORS);
  admin.sql('CREATE DATABASE refused TEMPLATE now');
  for (const file of ONE_DOOR) on('now').sql(`SET SESSION AUTHORIZATION postgres;\n${file}`);
}, 120_000);

afterAll(() => {
  if (started)
    run('postgres', 'pg_ctl', ['-D', resolve(scratch, 'data'), '-m', 'immediate', 'stop']);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  if (socket) rmSync(socket, { recursive: true, force: true });
});

let made = 0;
/** One case, one database, so no case leans on another. */
const world = (from: 'was' | 'refused' | 'now') => {
  const name = `case_${(made += 1)}`;
  on('postgres').sql(`CREATE DATABASE ${name} TEMPLATE ${from}`);
  const db = on(name);
  seed(db);
  return db;
};
/** A club already inside: its own game is off, as the join leaves it. */
const inside = (from: 'was' | 'refused' | 'now', joined = `${WEEK} - interval '20 days'`) => {
  const db = world(from);
  db.sql(`UPDATE public.cash_games SET enabled = false, state = 'dormant' WHERE id = '${GAME}'`);
  join(db, joined);
  db.sql(`UPDATE public.accounting_agreement_history SET observed_at = ${joined}
    WHERE entity_type = 'union_clubs' AND club_id = '${CLUB}'`);
  return db;
};

describe('before: production as it was', () => {
  it('refused a club for its own must-move game, which the join is meant to stop', () => {
    const db = world('was');
    expect(() => join(db)).toThrow(/Close club cash games and schedules/);
  });

  it('let a club in and out in the middle of a week it had raked, which no book can close', () => {
    const joining = world('was');
    joining.sql(`UPDATE public.cash_games SET enabled = false, state = 'dormant'`);
    rake(joining, null, WEEK);
    join(joining);
    expect(joining.one(`SELECT count(*) FROM public.union_clubs WHERE club_id='${CLUB}'`)).toBe(
      '1'
    );

    const leaving = inside('was');
    rake(leaving, UNION, WEEK);
    // It never said so: it read the union's wallet, which names the union's own club.
    expect(expel(leaving).success).toBe(true);
  });

  it('forced a club out from under its seated player, whose every later hand is then refused', () => {
    const db = inside('was');
    db.sql(`INSERT INTO public.tables(id, club_id, union_id, name, status) VALUES ('${UNION_TABLE}','${UNION}','${UNION}','Union 1/2','running');
      INSERT INTO public.table_seats(table_id, user_id, club_id, seat_number, stack) VALUES ('${UNION_TABLE}','${PLAYER}','${CLUB}',1,50);`);
    const contract = `SELECT public.fn_accounting_earning_contract('${CLUB}','${PLAYER}',1,'${UNION}',now())->>'coordinator_union_id'`;
    expect(db.one(contract)).toBe(UNION);
    expect(expel(db, true).success).toBe(true);
    expect(() => db.one(contract)).toThrow(/cash_commission_earning_club_not_observed/);
  });

  it('could not remove a club that once ran an event under the union', () => {
    const db = inside('was');
    oldUnionEvent(db);
    expect(() => expel(db)).toThrow(/cannot be modified after a player has registered/);
  });

  it('left the club without its jackpot, with Spins on and no pool, and the union one club short', () => {
    const db = inside('was');
    expect(expel(db).success).toBe(true);
    expect(db.one(`SELECT count(*) FROM public.fn_bbj_pool_for_club('${CLUB}')`)).toBe('0');
    expect(db.one(`SELECT spins_enabled FROM public.clubs WHERE id='${CLUB}'`)).toBe('t');
    expect(db.one(`SELECT club_count FROM public.unions`)).toBe('0');
    expect(() =>
      db.one(`SELECT set_config('request.jwt.claims','{"sub":"${HOST}","role":"authenticated"}',false);
        SELECT public.fn_bbj_set_club_mini_enabled('${CLUB}', false)`)
    ).toThrow(/bbj_pools_club_id_key/);
  });
});

describe('after: the migration', () => {
  it('joins with everything running: every chip kept, nothing left behind', () => {
    const db = world('now');
    const total = chips(db);
    join(db);
    expect(chips(db)).toBe(total);
    expect(stranded(db)).toBe('0|0|0|0|0');
    // The horse's stack is back in his wallet, and the Spins pool in the club bank.
    expect(
      db.one(
        `SELECT chip_balance FROM public.club_members WHERE club_id='${CLUB}' AND user_id='${HORSE}'`
      )
    ).toBe('500.00');
    expect(db.one(`SELECT chip_treasury FROM public.clubs WHERE id='${CLUB}'`)).toBe('40.20');
    expect(
      db.one(`SELECT count(*) || '|' || sum(amount) FROM public.chip_ledger
        WHERE from_type='spin_reserve' AND to_type='club_treasury' AND to_entity_id='${CLUB}'`)
    ).toBe('1|40.20');
    expect(db.one(`SELECT union_id FROM public.clubs WHERE id='${CLUB}'`)).toBe(UNION);
    expect(db.one(`SELECT club_count FROM public.unions`)).toBe('2');
    expect(standing(db)).toBe('active');
    // A member club has exactly what a member has: the union's jackpot, no game of its own.
    expect(db.one(`SELECT is_union_pool FROM public.fn_bbj_pool_for_club('${CLUB}')`)).toBe('t');
    for (const statement of [
      `UPDATE public.cash_games SET enabled = true WHERE id='${GAME}'`,
      `UPDATE public.tournament_schedules SET active = true WHERE id='${SCHEDULE}'`,
      `INSERT INTO public.tournaments(club_id, name, status, schedule_id) VALUES ('${CLUB}','Again','REGISTERING','${SCHEDULE}')`,
    ])
      expect(() => db.sql(statement)).toThrow();
    db.sql(
      `INSERT INTO public.tables(id, club_id, name, status) VALUES ('${OWN_TABLE}','${CLUB}','Mine','waiting')`
    );
    expect(
      db.one(`SELECT club_id || '|' || union_id FROM public.tables WHERE id='${OWN_TABLE}'`)
    ).toBe(`${UNION}|${UNION}`);
  });

  it('refuses a join that would move players money or split a week, and changes nothing', () => {
    for (const [change, reason] of [
      [
        `UPDATE public.club_members SET chip_balance = 5 WHERE user_id='${PLAYER}'`,
        /still holds chips/,
      ],
      [`UPDATE public.clubs SET chip_treasury = 5 WHERE id='${CLUB}'`, /still holds chips/],
      [
        `INSERT INTO public.tournament_players(tournament_id, user_id, club_id, status) VALUES ('${EVENT}','${PLAYER}','${CLUB}','registered')`,
        /tournaments with players/,
      ],
      [
        `INSERT INTO public.lightning_pool_session(cluster_id, player_id) VALUES ('${GAME}','${PLAYER}')`,
        /players in a Lightning game/,
      ],
    ] as const) {
      const db = world('now');
      db.sql(change);
      const was = `${chips(db)}|${stranded(db)}`;
      expect(() => join(db)).toThrow(reason);
      expect(`${chips(db)}|${stranded(db)}`).toBe(was);
      expect(db.one(`SELECT union_id IS NULL FROM public.clubs WHERE id='${CLUB}'`)).toBe('t');
    }
    const cash = world('now');
    rake(cash, null, WEEK);
    expect(() => join(cash)).toThrow(/taken rake of its own this week/);
    const fee = world('now');
    fee.sql(`INSERT INTO public.accounting_tournament_fee_sources(id, club_id, tournament_id, player_id, rake_credit)
        VALUES ('${id(61)}','${CLUB}','${EVENT}','${PLAYER}',2);
      INSERT INTO public.accounting_tournament_recognized_sources(source_id, tournament_id, recognized_at, disposition, rake_credit)
        VALUES ('${id(61)}','${EVENT}',${WEEK},'earned',2);`);
    expect(() => join(fee)).toThrow(/taken rake of its own this week/);
    // Last week's rake is last week's book, and never holds a club back.
    const turned = world('now');
    rake(turned, null, `${WEEK} - interval '1 second'`);
    join(turned);
    expect(turned.one(`SELECT union_id FROM public.clubs WHERE id='${CLUB}'`)).toBe(UNION);
  });

  it('leaves cleanly, and is a whole standalone club again', () => {
    const db = inside('now');
    oldUnionEvent(db);
    const total = chips(db);
    expect(expel(db)).toMatchObject({ success: true });
    expect(chips(db)).toBe(total);
    expect(stranded(db)).toBe('0|0|0|0|0');
    expect(db.one(`SELECT union_id IS NULL FROM public.clubs WHERE id='${CLUB}'`)).toBe('t');
    expect(db.one(`SELECT club_count FROM public.unions`)).toBe('1');
    // Finished games keep the union they were played in.
    expect(db.one(`SELECT union_id FROM public.tournaments WHERE id='${FINISHED}'`)).toBe(UNION);
    // Nobody is left who should not be, and nobody else is touched.
    expect(standing(db)).toBe('departed');
    for (const user of [HOST, PLAYER, AGENT, HORSE]) expect(standing(db, user)).toBe('active');
    // Its own jackpot, its own switch, Spins off until it turns them on with its own chips.
    expect(db.one(`SELECT is_union_pool FROM public.fn_bbj_pool_for_club('${CLUB}')`)).toBe('f');
    const host = (sql: string) =>
      last(
        db.one(
          `SELECT set_config('request.jwt.claims','{"sub":"${HOST}","role":"authenticated"}',false);\n${sql}`
        )
      );
    expect(host(`SELECT public.fn_bbj_set_club_mini_enabled('${CLUB}', false)->>'ok'`)).toBe(
      'true'
    );
    expect(db.one(`SELECT spins_enabled FROM public.clubs WHERE id='${CLUB}'`)).toBe('f');
    expect(
      db.one(`SELECT r->>'ok' || '|' || (r->>'owner_id') FROM public.fn_spin_activate('${CLUB}',
        public.fn_spin_required_seed(0.05), 0.05, 'chip_treasury') r`)
    ).toBe(`true|${CLUB}`);
    expect(chips(db)).toBe(total);
    // It can run everything it had, and its games are its own.
    db.sql(`UPDATE public.cash_games SET enabled = true, state = 'live' WHERE id='${GAME}';
      UPDATE public.tournament_schedules SET active = true WHERE id='${SCHEDULE}';
      INSERT INTO public.tournaments(club_id, name, status, schedule_id) VALUES ('${CLUB}','Again','REGISTERING','${SCHEDULE}');
      INSERT INTO public.tables(id, club_id, name, status) VALUES ('${OWN_TABLE}','${CLUB}','Mine','waiting');`);
    expect(
      db.one(
        `SELECT (SELECT club_id || '|' || COALESCE(union_id::text,'own') FROM public.tables WHERE id='${OWN_TABLE}')`
      )
    ).toBe(`${CLUB}|own`);
    expect(db.one(`SELECT table_count FROM public.clubs WHERE id='${SIBLING}'`)).toBe('0');
  });

  it('is never forced out of a union game or an open week, and is forced past agent credit', () => {
    const seated = inside('now');
    seated.sql(`INSERT INTO public.tables(id, club_id, union_id, name, status) VALUES ('${UNION_TABLE}','${UNION}','${UNION}','Union 1/2','running');
      INSERT INTO public.table_seats(table_id, user_id, club_id, seat_number, stack) VALUES ('${UNION_TABLE}','${PLAYER}','${CLUB}',1,50);`);
    const entered = inside('now');
    entered.sql(`INSERT INTO public.tournaments(id, club_id, union_id, name, status) VALUES ('${UNION_EVENT}','${UNION}','${UNION}','Main','PAUSED');
      INSERT INTO public.tournament_players(tournament_id, user_id, club_id, status) VALUES ('${UNION_EVENT}','${PLAYER}','${CLUB}','playing');`);
    const raked = inside('now');
    rake(raked, UNION, WEEK);
    const unclosed = inside('now');
    unclosed.sql(
      `UPDATE public.union_accounting_runs SET status = 'running' WHERE union_id='${UNION}'`
    );
    for (const [db, key, value] of [
      [seated, 'players_seated_in_union_games', 1],
      [entered, 'live_tournament_entries', 1],
      [raked, 'unsettled_rake_this_period', 3.25],
      [unclosed, 'last_week_not_closed', true],
    ] as const) {
      const was = chips(db);
      expect(expel(db)).toMatchObject({ success: false, error: 'club_not_quiet' });
      const forced = expel(db, true);
      expect(forced, key).toMatchObject({ success: false, error: 'club_week_open' });
      expect(forced.blockers?.[key], key).toBe(value);
      expect(db.one(`SELECT union_id FROM public.clubs WHERE id='${CLUB}'`)).toBe(UNION);
      expect(chips(db)).toBe(was);
      expect(standing(db)).toBe('active');
    }
    const credit = inside('now');
    credit.sql(`UPDATE public.agents SET credit_used = 75 WHERE club_id='${CLUB}'`);
    expect(expel(credit)).toMatchObject({ success: false, error: 'club_not_quiet' });
    expect(expel(credit, true)).toMatchObject({ success: true });
    expect(credit.one(`SELECT credit_used FROM public.agents WHERE club_id='${CLUB}'`)).toBe(
      '75.00'
    );
    expect(
      credit.one(`SELECT count(*) FROM public.financial_alerts WHERE severity='critical'`)
    ).toBe('1');
  });

  it('has each week closed once: its own weeks by it, its union weeks by the union', () => {
    const ownsFrom = (db: Db) =>
      db.one(
        `SELECT COALESCE((SELECT (public.fn_club_settlement_floor_week('${CLUB}') = ${WEEK})::text),'unset')`
      );
    // A standalone week long ago, closed by the club. The union closed the rest.
    const ownWeek = `INSERT INTO public.union_accounting_runs(standalone_club_id, period_start, period_end, status)
      SELECT '${CLUB}', s, public.fn_union_week_start(s + interval '8 days'), 'STATUS'
        FROM public.fn_union_week_start(now() - interval '28 days') s`;
    const closed = inside('now');
    closed.sql(ownWeek.replace('STATUS', 'complete'));
    // The union's list for its last week has the club, even though it then left.
    const unionClubs = (db: Db, from: string, to: string) =>
      db.one(
        `SELECT count(*) FROM public.fn_accounting_week_clubs('${UNION}', NULL, ${from}, ${to}) c WHERE c.club_id='${CLUB}'`
      );
    expect(expel(closed).success).toBe(true);
    expect(unionClubs(closed, LAST_WEEK, WEEK)).toBe('1');
    expect(ownsFrom(closed)).toBe('true');
    // Its own first week is the one it left in.
    expect(
      closed.one(`SELECT smarter_private.standalone_week_belongs_to_union('${CLUB}', ${WEEK})`)
    ).toBe('f');

    // A week of its own that is still open is never skipped.
    const open = inside('now');
    open.sql(ownWeek.replace('STATUS', 'failed'));
    expect(expel(open).success).toBe(true);
    expect(ownsFrom(open)).toBe('unset');
    const unrun = inside('now');
    rake(unrun, null, `now() - interval '28 days'`);
    expect(expel(unrun).success).toBe(true);
    expect(ownsFrom(unrun)).toBe('unset');
  });

  it('leaves and joins again, with one membership and no chip moved twice', () => {
    const db = inside('now');
    db.sql(`UPDATE public.clubs SET chip_treasury = 0 WHERE id='${CLUB}'`);
    const total = chips(db);
    expect(expel(db).success).toBe(true);
    db.sql(`UPDATE public.tournament_schedules SET active = true WHERE id='${SCHEDULE}'`);
    join(db);
    expect(chips(db)).toBe(total);
    expect(stranded(db)).toBe('0|0|0|0|0');
    expect(standing(db)).toBe('active');
    expect(db.one(`SELECT club_count FROM public.unions`)).toBe('2');
    expect(db.one(`SELECT is_union_pool FROM public.fn_bbj_pool_for_club('${CLUB}')`)).toBe('t');
    expect(
      db.one(
        `SELECT public.fn_accounting_earning_contract('${CLUB}','${PLAYER}',1,'${UNION}',now())->>'coordinator_union_id'`
      )
    ).toBe(UNION);
    expect(expel(db).success).toBe(true);
    expect(standing(db)).toBe('departed');
    expect(chips(db)).toBe(total);
  });
});

/** The people of the story can sign in, and none of them is a test account. */
const people = (db: Db) =>
  db.sql(
    `INSERT INTO auth.users(id, email) SELECT id, username || '@example.com' FROM public.profiles`
  );
const json = (db: Db, call: string) => JSON.parse(last(db.one(`SELECT ${call}`))) as Answer;
interface Answer {
  success: boolean;
  error?: string;
  message?: string;
  steps?: string[];
  already_member?: boolean;
  tables_closed?: number;
}
const apply = (db: Db, union = UNION) =>
  db.one(`INSERT INTO public.union_applications(union_id, club_id, applicant_user_id, club_name)
    VALUES ('${union}','${CLUB}','${HOST}','Crossing') RETURNING id`);
const askToLeave = (db: Db) =>
  db.one(`INSERT INTO public.union_leave_requests(union_id, club_id, club_name, requester_user_id)
    VALUES ('${UNION}','${CLUB}','Crossing','${HOST}') RETURNING id`);
const admit = (db: Db, application: string | null) =>
  json(
    db,
    `public.fn_union_admit_club('${UNION}','${CLUB}',0.85,'${OWNER}',${application ? `'${application}'` : 'NULL'})`
  );
const answer = (db: Db, request: string, yes: boolean, note = 'NULL') =>
  json(db, `public.fn_union_decide_leave('${request}',${yes},'${OWNER}',${note})`);
const release = (db: Db, force = false) =>
  json(db, `public.fn_union_release_club('${UNION}','${CLUB}','${OWNER}','test',${force})`);
/** Who was told what, in order. */
const told = (db: Db) =>
  db
    .one(
      `SELECT string_agg((data->>'event') || ':' || CASE user_id WHEN '${OWNER}' THEN 'union' WHEN '${HOST}' THEN 'club' ELSE 'other' END, ' '
         ORDER BY data->>'event', user_id) FROM public.notifications WHERE data->>'kind' = 'union_membership'`
    )
    .split(' ')
    .filter(Boolean)
    .sort();
const state = (db: Db, table: string) =>
  db.one(`SELECT string_agg(status, ' ' ORDER BY status) FROM public.${table}`);

describe('before one door: what production refused, and what it let through', () => {
  it('could never save the removal of a club, or a request to leave', () => {
    const db = inside('refused');
    people(db);
    expect(() => expel(db)).toThrow(/audit_trail_actor_role_check/);
    // Exactly what the World Hub sent: no requester.
    expect(() =>
      db.sql(
        `INSERT INTO public.union_leave_requests(union_id, club_id, club_name) VALUES ('${UNION}','${CLUB}','Crossing')`
      )
    ).toThrow(/requester_user_id/);
  });

  it('let the approval of a leave take a club out of a raked week', () => {
    const db = inside('refused');
    rake(db, UNION, WEEK);
    db.sql(`DELETE FROM public.union_clubs WHERE club_id = '${CLUB}'`);
    expect(db.one(`SELECT union_id IS NULL FROM public.clubs WHERE id='${CLUB}'`)).toBe('t');
  });

  it('could not save a second refusal, and let an applicant approve himself', () => {
    const db = world('refused');
    people(db);
    const refuse = () => {
      apply(db);
      db.sql(`UPDATE public.union_applications SET status = 'rejected' WHERE status = 'pending'`);
    };
    refuse();
    expect(refuse).toThrow(/union_applications_union_id_club_id_status_key/);
    const mine = world('refused');
    people(mine);
    apply(mine);
    const asHost = `SET request.jwt.claims = '{"sub":"${HOST}","role":"authenticated"}'; SET ROLE authenticated;`;
    mine.sql(
      `GRANT USAGE ON SCHEMA public, auth TO authenticated; ${asHost} UPDATE public.union_applications SET status = 'approved';`
    );
    expect(state(mine, 'union_applications')).toBe('approved');
  });
});

describe('one door in, one door out', () => {
  it('admits a club whole, and tells each side once', () => {
    const db = world('now');
    people(db);
    const total = chips(db);
    const application = apply(db);
    expect(() => apply(db)).toThrow(/union_applications_one_open/);
    // A chip in the bank, so the first answer is no, and nothing has moved.
    db.sql(`UPDATE public.clubs SET chip_treasury = 5 WHERE id = '${CLUB}'`);
    const was = stranded(db);
    const refused = admit(db, application);
    expect(refused).toMatchObject({ success: false, error: 'still_holds_chips' });
    expect(refused.message).toContain('Crossing Still Holds Chips And Cannot Join A Union Yet.');
    expect(stranded(db)).toBe(was);
    expect(state(db, 'union_applications')).toBe('pending');
    expect(told(db)).toEqual(['applied:club', 'applied:union']);

    db.sql(`UPDATE public.clubs SET chip_treasury = 0 WHERE id = '${CLUB}'`);
    expect(admit(db, application)).toMatchObject({
      success: true,
      already_member: false,
      tables_closed: 1,
    });
    expect(chips(db)).toBe(total);
    expect(stranded(db)).toBe('0|0|0|0|0');
    expect(
      db.one(`SELECT union_id || '|' || club_commission_rate FROM public.clubs WHERE id='${CLUB}'`)
    ).toBe(`${UNION}|0.8500`);
    expect(state(db, 'union_applications')).toBe('approved');
    expect(admit(db, application)).toMatchObject({ success: false, error: 'already_answered' });
    expect(admit(db, null)).toMatchObject({ success: true, already_member: true });
    expect(told(db)).toEqual(['applied:club', 'applied:union', 'joined:club', 'joined:union']);
  });

  it('refuses a raked week in words, and what the guards refuse changes nothing', () => {
    const db = world('now');
    people(db);
    const application = apply(db);
    rake(db, null, WEEK);
    const raked = admit(db, application);
    expect(raked.success).toBe(false);
    expect(raked.message).toMatch(/taken rake of its own this week/i);
    const running = world('now');
    people(running);
    running.sql(
      `INSERT INTO public.tournament_players(tournament_id, user_id, club_id, status) VALUES ('${EVENT}','${PLAYER}','${CLUB}','registered');`
    );
    const open = apply(running);
    const was = stranded(running);
    const no = admit(running, open);
    expect(no).toMatchObject({ success: false, error: 'refused' });
    expect(no.message).toMatch(/tournaments with players.*Nothing Was Changed/);
    expect(stranded(running)).toBe(was);
    expect(state(running, 'union_applications')).toBe('pending');
  });

  it('lets a refused club, and one that left, ask again', () => {
    const db = world('now');
    people(db);
    for (const note of ['first', 'second']) {
      apply(db);
      db.sql(
        `UPDATE public.union_applications SET status = 'rejected', review_note = '${note}' WHERE status = 'pending'`
      );
    }
    expect(
      db.one(
        `SELECT count(*) FROM public.notifications WHERE data->>'event'='refused' AND message LIKE '%Reason: second'`
      )
    ).toBe('2');
    expect(admit(db, apply(db)).success).toBe(true);
    db.sql(`INSERT INTO public.union_accounting_runs(union_id, period_start, period_end, status)
      SELECT '${UNION}', s, public.fn_union_week_start(s + interval '8 days'), 'complete'
        FROM public.fn_union_week_start(now() - interval '14 days') s`);
    expect(answer(db, askToLeave(db), true).success).toBe(true);
    // The Spins pool it joined with is in its bank, and leaves that before it joins again.
    db.sql(`UPDATE public.clubs SET chip_treasury = 0 WHERE id = '${CLUB}'`);
    expect(admit(db, apply(db)).success).toBe(true);
    expect(state(db, 'union_applications')).toBe('approved approved rejected rejected');
  });

  it('ends what a club asked of any other union when it joins one', () => {
    const db = world('now');
    people(db);
    const other = id(12);
    db.sql(`INSERT INTO public.clubs(id, name, owner_id, is_union, asset, chip_treasury) VALUES ('${other}','Other House','${OTHER}',true,'chips',0);
      INSERT INTO public.unions(id, name, owner_id) VALUES ('${other}','Other','${OTHER}');`);
    apply(db, other);
    expect(admit(db, apply(db)).success).toBe(true);
    expect(state(db, 'union_applications')).toBe('approved withdrawn');
  });

  it('gives every way out the same answer, and a refused leave stays open', () => {
    const db = inside('now');
    people(db);
    rake(db, UNION, WEEK);
    const request = askToLeave(db);
    expect(() => askToLeave(db)).toThrow(/union_leave_requests_one_open/);
    const ways = [answer(db, request, true), release(db, true), expel(db, true) as Answer];
    for (const way of ways) {
      expect(way).toMatchObject({ success: false, error: 'club_week_open' });
      expect(way.message).toBe(ways[0].message);
      expect(way.message).toContain('Its Players Have Paid Rake In The Union This Week.');
    }
    expect(state(db, 'union_leave_requests')).toBe('pending');
    expect(db.one(`SELECT union_id FROM public.clubs WHERE id='${CLUB}'`)).toBe(UNION);
    expect(told(db)).toEqual(['leave_asked:club', 'leave_asked:union']);
  });

  it('lets a club that asked go with its agents credit, and a removed one only by Force', () => {
    const asked = inside('now');
    people(asked);
    asked.sql(`UPDATE public.agents SET credit_used = 75 WHERE club_id='${CLUB}'`);
    const total = chips(asked);
    const request = askToLeave(asked);
    expect(answer(asked, request, true)).toMatchObject({ success: true });
    expect(answer(asked, request, true)).toMatchObject({ error: 'already_answered' });
    expect(chips(asked)).toBe(total);
    expect(state(asked, 'union_leave_requests')).toBe('approved');
    expect(asked.one(`SELECT club_commission_rate FROM public.clubs WHERE id='${CLUB}'`)).toBe(
      '0.9000'
    );
    expect(
      asked.one(
        `SELECT action || '|' || actor_role FROM public.audit_trail WHERE actor_id='${OWNER}' AND target_id='${CLUB}'`
      )
    ).toBe('club_leaves_union|union_admin');
    expect(told(asked)).toEqual([
      'leave_asked:club',
      'leave_asked:union',
      'left:club',
      'left:union',
    ]);

    const removed = inside('now');
    people(removed);
    removed.sql(`UPDATE public.agents SET credit_used = 75 WHERE club_id='${CLUB}'`);
    const open = askToLeave(removed);
    const first = release(removed);
    expect(first).toMatchObject({ success: false, error: 'club_not_quiet' });
    expect(first.message).toContain('Its Agents Still Owe 75.00 Chips Of Credit');
    expect(release(removed, true).success).toBe(true);
    // However it went, its own request has its answer.
    expect(answer(removed, open, true)).toMatchObject({ error: 'already_answered' });
    expect(release(removed)).toMatchObject({ error: 'club_not_in_union' });
  });

  it('says no to a leave with a reason, once', () => {
    const db = inside('now');
    people(db);
    const request = askToLeave(db);
    expect(answer(db, request, false, `'After The Series'`)).toMatchObject({ success: true });
    expect(state(db, 'union_leave_requests')).toBe('denied');
    expect(
      db.one(
        `SELECT message FROM public.notifications WHERE data->>'event'='leave_refused' AND user_id='${HOST}'`
      )
    ).toBe('Crossing Is Still In The Union. Reason: After The Series');
    expect(answer(db, request, false)).toMatchObject({ error: 'already_answered' });
    expect(askToLeave(db)).toBeTruthy();
  });

  it('is written by the server alone, and never writes to a certification account', () => {
    const db = world('now');
    people(db);
    db.sql(`GRANT USAGE ON SCHEMA public, auth TO authenticated`);
    const asHost = `SET request.jwt.claims = '{"sub":"${HOST}","role":"authenticated"}'; SET ROLE authenticated;`;
    for (const statement of [
      `INSERT INTO public.union_applications(union_id, club_id, applicant_user_id, club_name, status) VALUES ('${UNION}','${CLUB}','${HOST}','Crossing','approved')`,
      `UPDATE public.union_applications SET status = 'approved'`,
      `UPDATE public.union_leave_requests SET status = 'approved'`,
      `SELECT public.fn_union_release_club('${UNION}','${CLUB}','${HOST}')`,
      `SELECT public.fn_union_admit_club('${UNION}','${CLUB}',1,'${HOST}')`,
      `SELECT public.fn_union_decide_leave('${id(99)}',true,'${HOST}')`,
    ])
      expect(() => db.sql(`${asHost} ${statement};`), statement).toThrow(/permission denied/);
    db.sql(`UPDATE auth.users SET email = 'cert@example.invalid' WHERE id = '${HOST}'`);
    apply(db);
    expect(told(db)).toEqual([]);
  });
});

describe('a membership ends only at its door', () => {
  it('refuses a membership deleted or moved by hand, and lets a deleted club take its own', () => {
    const db = inside('now');
    const inUnion = () =>
      db.one(
        `SELECT count(*) FROM public.union_clubs WHERE club_id='${CLUB}' AND union_id='${UNION}'`
      );
    // By the service key's hand, which is how both routes did it.
    for (const statement of [
      `DELETE FROM public.union_clubs WHERE club_id = '${CLUB}'`,
      `UPDATE public.union_clubs SET union_id = '${id(12)}' WHERE club_id = '${CLUB}'`,
    ])
      expect(() => db.sql(statement)).toThrow(/A Club Leaves A Union Through Its Own Door/);
    // Naming another membership opens nothing.
    expect(() =>
      db.sql(`BEGIN; SELECT set_config('app.club_leaves_union', (SELECT id::text FROM public.union_clubs WHERE club_id='${SIBLING}'), true);
        DELETE FROM public.union_clubs WHERE club_id = '${CLUB}'; COMMIT;`)
    ).toThrow(/Its Own Door/);
    expect(inUnion()).toBe('1');
    db.sql(`UPDATE public.union_clubs SET club_commission_rate = 0.8 WHERE club_id = '${CLUB}'`);
    expect(release(db).success).toBe(true);
    expect(inUnion()).toBe('0');
    db.sql(`SET session_replication_role = replica; DELETE FROM public.clubs WHERE id = '${SIBLING}';
      SET session_replication_role = origin; DELETE FROM public.union_clubs WHERE club_id = '${SIBLING}';`);
    expect(db.one(`SELECT count(*) FROM public.union_clubs`)).toBe('0');
  });
});
