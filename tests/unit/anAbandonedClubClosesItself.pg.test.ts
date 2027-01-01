import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

/**
 * AN ABANDONED CLUB CLOSES ITSELF (owner order, Dan, 2026-12-31: "AUTO CLOSE A
 * CLUB AFTER 7 DAYS IF THEY DON'T DO ANYTHING, OR NOBODY JOINS IT"), on real
 * isolated PostgreSQL: the migration as shipped, over the installed doors' estate.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const DOOR = read(
  'supabase/migrations/20261231085204_an_abandoned_club_closes_itself_after_seven_days.sql'
);
const NOTICE = read(
  'supabase/migrations/20261231170811_the_owner_of_a_club_that_closed_itself_is_told.sql'
);
const LINK = read('supabase/migrations/20261231175831_a_closed_club_notice_opens_the_lobby.sql');
/** The rule and its run as 20270101163046 rewrote them: one age, and the same clubs close. */
const ONE_AGE = [
  'abandoned_club_age',
  'abandoned_club_reason_at',
  'abandoned_club_reason',
  'close_abandoned_clubs_tick',
]
  .map(
    (name) =>
      new RegExp(
        `CREATE OR REPLACE FUNCTION smarter_private\\.${name}\\([\\s\\S]*?\\$function\\$;`
      ).exec(
        read(
          'supabase/migrations/20270101163046_an_owner_whose_club_is_still_empty_is_told_once.sql'
        )
      )![0]
  )
  .join('\n');
const CLUB = '10000000-0000-0000-0000-000000000001';

it('closes a club nobody joined or used in seven days, and never any other', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the abandoned club regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'abandoned-club-'));
  if (asRoot) chmodSync(scratch, 0o777);
  const socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: 'C',
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGDATABASE: 'postgres',
    PGUSER: asRoot ? 'nobody' : process.env.USER || 'runner',
    PGSSLMODE: 'disable',
  };
  delete env.PGSERVICE;
  delete env.PGSERVICEFILE;
  const run = (cmd: string, args: string[], input?: string) => {
    const drop = asRoot && cmd !== 'psql';
    return execFileSync(
      drop ? 'runuser' : `${bin}/${cmd}`,
      drop ? ['-u', 'nobody', '--', `${bin}/${cmd}`, ...args] : args,
      { cwd: scratch, env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
    );
  };
  const sql = (text: string) => run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text);
  const one = (text: string) =>
    run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text]).trim();
  const tick = () => JSON.parse(one('SELECT smarter_private.close_abandoned_clubs_tick()'));
  const why = () => one(`SELECT smarter_private.abandoned_club_reason('${CLUB}')`);
  let started = false;
  try {
    run('initdb', ['-D', data, '-A', 'trust']);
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
    sql(`CREATE SCHEMA smarter_private; CREATE SCHEMA auth;
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE public.ca_money_rpc_registry(proname text PRIMARY KEY,status text,notes text);`);
    sql(read('tests/unit/fixtures/heads-up-retirement-estate.sql'));
    // The estate is a real club's shape; here it is unplayed, eight days old and alone.
    sql(`CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT 'service_role'::text $$;
      CREATE TABLE public.frozen(on_ boolean); INSERT INTO public.frozen VALUES(false);
      CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT on_ FROM public.frozen $$;
      CREATE FUNCTION public.fn_ca_lock_settlement_lane_for_club(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
      CREATE TABLE public.chip_ledger(club_id uuid,category text);
      CREATE TABLE public.unions(id uuid,owner_id uuid);
      CREATE TABLE public.ca_incident_recipients(user_id uuid,scope text,active boolean);
      ALTER TABLE public.clubs ADD created_at timestamptz, ADD is_platform boolean, ADD chip_pool numeric, ADD insurance_balance numeric;
      ALTER TABLE public.wheel_configs ADD host_kind text; ALTER TABLE public.diamond_game_configs ADD host_kind text;
      DELETE FROM public.hand_history; DELETE FROM public.tournament_players; DELETE FROM public.tournament_escrow;
      DELETE FROM public.tournaments WHERE status='COMPLETED';
      UPDATE public.clubs SET name='Poker Club 3f4fcf8f', created_at=now()-interval '8 days', chip_treasury=99694.50;
      UPDATE public.club_members SET role='owner', chip_balance=5.50;
      UPDATE public.bbj_pools SET status='active';
      INSERT INTO public.chip_ledger VALUES('${CLUB}','mint'),('${CLUB}','club_opening_allocation'),('${CLUB}','wheel_prize');
      CREATE OR REPLACE FUNCTION public.fn_club_retirement_impact(uuid) RETURNS jsonb LANGUAGE sql AS $$
        SELECT jsonb_build_object('wallet_chips', chip_treasury
          + (SELECT COALESCE(sum(chip_balance),0) FROM public.club_members WHERE club_id=$1)
          + (SELECT COALESCE(sum(main_balance),0) FROM public.bbj_pools WHERE club_id=$1)
          + (SELECT COALESCE(sum(balance),0) FROM public.spin_bonus_pools WHERE club_id=$1)) FROM public.clubs WHERE id=$1 $$;`);
    sql(DOOR);
    sql(
      `CREATE TABLE public.notifications(user_id uuid,type text,title text,message text,action_url text,data jsonb);`
    );
    sql(NOTICE);
    sql(LINK);
    sql(ONE_AGE);
    const NOBODY = 'Closed Automatically: Nobody Joined Within 7 Days';
    expect(why()).toBe(NOBODY);

    // Each of these keeps the club open; undone, it is a candidate again.
    const keeps = (change: string, undo: string) => {
      sql(change);
      expect(why(), change).toBe('');
      expect(tick(), change).toMatchObject({ closed: null });
      sql(undo);
      expect(why(), undo).toBe(NOBODY);
    };
    keeps(
      "UPDATE clubs SET created_at=now()-interval '6 days 23 hours'",
      "UPDATE clubs SET created_at=now()-interval '8 days'"
    );
    keeps('UPDATE clubs SET union_id=gen_random_uuid()', 'UPDATE clubs SET union_id=NULL');
    keeps('UPDATE clubs SET is_union=true', 'UPDATE clubs SET is_union=false');
    keeps('UPDATE clubs SET is_platform=true', 'UPDATE clubs SET is_platform=false');
    keeps(
      "INSERT INTO ca_incident_recipients SELECT owner_id,'platform',true FROM clubs",
      'DELETE FROM ca_incident_recipients'
    );
    // Somebody joined and a chip moved: it is a real club, however quiet.
    keeps(
      `INSERT INTO club_members(club_id,user_id,role,chip_balance) VALUES('${CLUB}',gen_random_uuid(),'player',0)`,
      "DELETE FROM club_members WHERE role='player'"
    );
    // Somebody joined and nothing ever happened.
    sql(`INSERT INTO club_members(club_id,user_id,role,chip_balance) VALUES('${CLUB}',gen_random_uuid(),'player',0);
         DELETE FROM chip_ledger WHERE category='wheel_prize';`);
    expect(why()).toBe('Closed Automatically: Nothing Happened Within 7 Days');
    sql("DELETE FROM club_members WHERE role='player'");

    // A frozen platform, a seated owner and a chip nobody can explain change nothing.
    const state = () =>
      one(
        `SELECT lifecycle_status||chip_treasury||(SELECT count(*) FROM tournaments WHERE status='REGISTERING')||(SELECT chip_balance FROM club_members) FROM clubs`
      );
    const before = state();
    sql('UPDATE frozen SET on_=true');
    expect(tick()).toMatchObject({ closed: null, reason: 'platform_frozen' });
    sql('UPDATE frozen SET on_=false');
    sql(`INSERT INTO tables(id,club_id,status) VALUES('20000000-0000-0000-0000-000000000001','${CLUB}','running');
         INSERT INTO table_seats(table_id) VALUES('20000000-0000-0000-0000-000000000001');`);
    expect(tick().refused[0].why).toMatch(/somebody is playing here now/);
    sql('DELETE FROM table_seats');
    sql('UPDATE spin_bonus_pools SET balance=201');
    expect(tick().refused[0].why).toMatch(/do not reconcile/);
    sql('UPDATE spin_bonus_pools SET balance=200');
    expect(state()).toBe(before);

    expect(one('SELECT count(*) FROM notifications')).toBe('0');

    // A notice that cannot be written never undoes the close (rolled back here).
    const lost = run(
      'psql',
      ['-X', '-At', '-q', '-v', 'ON_ERROR_STOP=1'],
      `BEGIN; ALTER TABLE notifications ADD CONSTRAINT refused CHECK (false);
       SELECT smarter_private.close_abandoned_clubs_tick() -> 'closed' ->> 'success';
       SELECT lifecycle_status FROM clubs; SELECT count(*) FROM notifications; ROLLBACK;`
    );
    expect(lost.trim().split('\n')).toEqual(['true', 'retired', '0']);
    expect(state()).toBe(before);

    // Untouched, it closes: every chip out, every game stopped, every record kept.
    expect(tick().closed).toMatchObject({
      success: true,
      club_id: CLUB,
      reason: NOBODY,
      chips_retired: 100000,
      events_cancelled: 2,
    });
    expect(state()).toBe('retired000');
    expect(one("SELECT count(*) FROM tournaments WHERE status='CANCELLED'")).toBe('2');
    expect(one("SELECT count(*) FROM tables WHERE status<>'closed'")).toBe('0');
    expect(one('SELECT count(*) FROM tournament_schedules WHERE active')).toBe('0');
    expect(tick()).toMatchObject({ closed: null, refused: [] });
    // Its owner is told once, by name and with the reason.
    expect(
      one(
        'SELECT n.type, n.title, n.message, n.action_url FROM notifications n JOIN clubs c ON c.owner_id = n.user_id'
      )
    ).toBe(
      'system|Your Club Was Closed|Poker Club 3f4fcf8f Closed Because Nobody Joined It Within 7 Days.|/hub/club-arena'
    );
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
