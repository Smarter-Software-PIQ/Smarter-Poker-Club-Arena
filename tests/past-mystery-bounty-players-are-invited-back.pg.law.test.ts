/**
 * LAW: PAST MYSTERY BOUNTY PLAYERS ARE INVITED BACK, AND NOBODY WHO SHOULD BE
 * LEFT ALONE (2026-12-27).
 *
 * It messages real people about a game they pay to enter. Somebody who excluded
 * himself, is on a limit or turned these off must never get it, nobody gets it
 * twice, and it must never leave outside its hour. The migration is installed on
 * an isolated PostgreSQL and played.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { chownSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const MIGRATION = readFileSync(
  'supabase/migrations/20261227214427_past_mystery_bounty_players_are_invited_back.sql',
  'utf8'
);
const WIDER = readFileSync(
  'supabase/migrations/20261228044548_tournament_players_who_can_play_hear_about_the_mystery_bounty.sql',
  'utf8'
);
const PG_BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));
const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const key of Object.keys(env)) if (key.startsWith('PG')) delete env[key];
/** PostgreSQL refuses to run as root, which is who a cloud session is. */
const NOBODY = 65534;
const as =
  typeof process.getuid === 'function' && process.getuid() === 0
    ? { uid: NOBODY, gid: NOBODY }
    : {};

let dir = '';
let started = false;
let socket = '';
const play = (sql: string) => {
  const r = spawnSync(
    `${PG_BIN}/psql`,
    [
      ...['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socket, '-p', SCRATCH_POSTGRES_PORT],
      ...['-U', 'postgres', '-d', 'postgres'],
    ],
    { input: sql, encoding: 'utf8', env }
  );
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};

/** 5:11 PM in Chicago on December 27; the event is at 9 PM. */
const FIVE = '2026-12-27 23:11+00';
const invite = (at = FIVE) =>
  Number(play(`select smarter_private.invite_past_mystery_bounty_players('${at}')`));
const told = () =>
  play(`select p.username from notifications n join profiles p on p.id=n.user_id order by 1`).split(
    '\n'
  );

const WORLD = `
  create role anon; create role authenticated; create role service_role;
  create schema smarter_private; create schema cron;
  create table cron.job(jobname text, schedule text, command text, active boolean default true);
  create table profiles(id uuid primary key, username text, is_horse boolean);
  create table clubs(id uuid primary key, union_id uuid);
  create table club_members(user_id uuid, club_id uuid, status text, is_active boolean, chip_balance numeric default 0);
  create table tournaments(id uuid primary key, name text, union_id uuid, status text, start_time timestamptz,
    is_mystery_bounty boolean, free_buy boolean, guaranteed_prize numeric, buy_in_amount numeric, buy_in_fee numeric,
    satellite_target_id uuid);
  create table tournament_players(tournament_id uuid, user_id uuid);
  create table responsible_gaming_limits(user_id uuid, daily_deposit_limit numeric, weekly_deposit_limit numeric,
    monthly_deposit_limit numeric, daily_loss_limit numeric, self_excluded_until timestamptz, cooling_off_until timestamptz);
  create table notification_preferences(user_id uuid, mute_all boolean, marketing_enabled boolean, tournament_alerts boolean);
  create table email_preferences(user_id uuid, unsubscribed_at timestamptz);
  create table low_chip_notices(id uuid primary key default gen_random_uuid(), user_id uuid, stage text, message_key text,
    channels jsonb, created_at timestamptz default '${FIVE}');
  create table notifications(user_id uuid, type text, title text, message text, data jsonb, action_url text);
  create function fn_ca_is_cert_account(p uuid) returns boolean language sql as $$select p = md5('cert')::uuid$$;
  create function fn_ca_is_fixture_account(p uuid) returns boolean language sql as $$select p = md5('fixture')::uuid$$;
  -- One promotional message a day, as production's fn_promo_message_claim holds it.
  create function fn_promo_message_claim(p_user uuid, p_stage text, p_key text, p_channel text, p_limited boolean default true, p_club uuid default null)
    returns jsonb language plpgsql as $$ declare v uuid; begin
      if exists(select 1 from low_chip_notices x where x.user_id=p_user and x.created_at > timestamptz '${FIVE}' - interval '24 hours')
        then return '{"ok":false}'; end if;
      insert into low_chip_notices(user_id,stage,message_key,channels) values(p_user,p_stage,p_key,jsonb_build_object(p_channel,'claimed')) returning id into v;
      return jsonb_build_object('ok',true,'id',v); end $$;
  create function fn_promo_message_finish(p uuid, c text, r text) returns void language sql as
    $$update low_chip_notices set channels=jsonb_build_object(c,r) where id=p$$;`;

const PEOPLE = `
  truncate profiles, clubs, club_members, tournaments, tournament_players, responsible_gaming_limits,
    notification_preferences, email_preferences, low_chip_notices, notifications;
  insert into clubs values(md5('kings')::uuid, md5('midway')::uuid),(md5('elsewhere')::uuid, md5('other')::uuid);
  insert into tournaments values
    (md5('tonight')::uuid,'100 Chip Mystery Bounty (NLH)',md5('midway')::uuid,'REGISTERING','2026-12-28 03:00+00',true,false,40000,90,10,null),
    (md5('freebuy')::uuid,'Prime Time Free Buy (NLH)',md5('midway')::uuid,'REGISTERING','2026-12-28 02:30+00',true,true,0,0,0,null),
    (md5('sat')::uuid,'Satellite',md5('midway')::uuid,'REGISTERING','2026-12-28 00:15+00',false,false,0,13.5,1.5,md5('tonight')::uuid),
    (md5('gone')::uuid,'Cheaper, Already Started',md5('midway')::uuid,'RUNNING','2026-12-27 22:00+00',false,false,0,4,1,md5('tonight')::uuid),
    (md5('last')::uuid,'100 Chip Mystery Bounty (NLH)',md5('midway')::uuid,'COMPLETED','2026-12-20 03:00+00',true,false,40000,90,10,null),
    (md5('lastsat')::uuid,'Satellite',md5('midway')::uuid,'COMPLETED','2026-12-20 00:00+00',false,false,0,13.5,1.5,md5('last')::uuid),
    (md5('old')::uuid,'100 Chip Mystery Bounty (NLH)',md5('midway')::uuid,'COMPLETED','2026-09-01 03:00+00',true,false,40000,90,10,null),
    (md5('plain')::uuid,'Nightly 35K (NLH)',md5('midway')::uuid,'COMPLETED','2026-12-20 01:00+00',false,false,35000,31.5,3.5,null);
  insert into profiles select md5(x)::uuid, x, x='horse' from unnest(array['played','satellite','horse','entered','longago',
    'neverplayed','outsider','pending','excluded','cooling','limited','muted','nomarketing','noalerts','unsubscribed',
    'cert','fixture','toldtoday','toldtwodays','toldlastweek']) x;
  insert into club_members(user_id, club_id, status, is_active) select id, md5(case username when 'outsider' then 'elsewhere' else 'kings' end)::uuid,
    case username when 'pending' then 'pending' else 'active' end, true from profiles;
  insert into tournament_players select md5(case username when 'satellite' then 'lastsat' when 'longago' then 'old'
    when 'neverplayed' then 'plain' else 'last' end)::uuid, id from profiles;
  insert into tournament_players values(md5('tonight')::uuid, md5('entered')::uuid);
  insert into responsible_gaming_limits(user_id,self_excluded_until,cooling_off_until,daily_loss_limit) values
    (md5('excluded')::uuid,'2027-06-01',null,null),(md5('cooling')::uuid,null,'2026-12-29',null),(md5('limited')::uuid,null,null,50),
    (md5('played')::uuid,'2026-01-01',null,null);
  insert into notification_preferences values(md5('muted')::uuid,true,true,true),(md5('nomarketing')::uuid,false,false,true),
    (md5('noalerts')::uuid,false,true,false),(md5('played')::uuid,false,true,true);
  insert into email_preferences values(md5('unsubscribed')::uuid,'2026-11-01');
  insert into low_chip_notices(user_id,stage,created_at) values(md5('toldtoday')::uuid,'low','2026-12-27 15:00+00'),
    (md5('toldtwodays')::uuid,'mystery_bounty_invite','2026-12-25 23:11+00'),
    (md5('toldlastweek')::uuid,'mystery_bounty_invite','2026-12-20 23:11+00');`;

beforeAll(() => {
  if (!PG_BIN) throw new Error('PostgreSQL binaries are required for this law');
  dir = mkdtempSync(join(tmpdir(), 'ca-mb-invite-'));
  if ('uid' in as) chownSync(dir, NOBODY, NOBODY);
  socket = scratchPostgresSocket();
  const data = join(dir, 'd');
  const log = join(dir, 'pg.log');
  execFileSync(`${PG_BIN}/initdb`, ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale'], {
    env,
    stdio: 'pipe',
    cwd: dir,
    ...as,
  });
  showServerLogWhenStartFails(log, () =>
    execFileSync(
      `${PG_BIN}/pg_ctl`,
      [
        ...['-D', data, '-l', log, '-w'],
        ...['-o', `${scratchPostgresListenOptions(socket)} -c fsync=off`, 'start'],
      ],
      { env, stdio: 'ignore', cwd: dir, ...as }
    )
  );
  started = true;
  play(
    WORLD +
      `create function cron.schedule(text,text,text) returns void language sql as
         $$insert into cron.job values($1,$2,$3)$$;` +
      // pg_cron is not in the scratch copy: its call is kept, its extension check is not.
      MIGRATION.replace(/IF EXISTS \(SELECT 1 FROM pg_extension[^\n]*THEN/, 'IF true THEN') +
      WIDER
  );
}, 120_000);
afterAll(() => {
  if (started)
    spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(dir, 'd'), '-m', 'immediate', 'stop'], {
      env,
      cwd: dir,
      ...as,
    });
  if (dir) rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => void play(PEOPLE));

it('invites those who played one or a satellite into one, and leaves everybody else alone', () => {
  expect(invite()).toBe(3);
  expect(told()).toEqual(['played', 'satellite', 'toldlastweek']);
});

it('says what it is, when, what is guaranteed and the cheapest way in that is still open', () => {
  invite();
  expect(
    play(`select distinct type||'|'||title||'|'||message||'|'||action_url from notifications`)
  ).toBe(
    'tournament_starting|Tonight: 100 Chip Mystery Bounty, 9:00 PM CT|40,000 Chips Guaranteed. Satellites From 15 Chips. Tap To See It.|/hub/club-arena/tournaments/' +
      play(`select md5('tonight')::uuid`)
  );
  play(`truncate notifications, low_chip_notices; delete from tournaments where name='Satellite'`);
  invite();
  expect(play('select distinct message from notifications')).toBe(
    '40,000 Chips Guaranteed. Tap To See It.'
  );
});

it('also tells a tournament player who holds the cheapest way in, and nobody who cannot play it', () => {
  // Never played a Mystery Bounty, only the Nightly 35K.
  const chips = (n: number, who = 'neverplayed') =>
    play(`truncate notifications, low_chip_notices;
          update club_members set chip_balance=${n} where user_id=md5('${who}')::uuid`);
  chips(14.99);
  invite();
  expect(told()).not.toContain('neverplayed');
  chips(15);
  invite();
  expect(told()).toContain('neverplayed');

  // No satellite left: the way in is the event itself, 100 chips.
  play(`delete from tournaments where name='Satellite' and status='REGISTERING'`);
  chips(99);
  invite();
  expect(told()).not.toContain('neverplayed');
  chips(100);
  invite();
  expect(told()).toContain('neverplayed');

  // Nothing played in 60 days.
  play(`update tournaments set start_time='2026-10-01' where id=md5('plain')::uuid`);
  chips(500);
  invite();
  expect(told()).not.toContain('neverplayed');
});

it('chips never reach somebody who is to be left alone', () => {
  play(
    `update club_members set chip_balance=5000 where user_id not in (md5('longago')::uuid, md5('neverplayed')::uuid)`
  );
  invite();
  expect(told()).toEqual(['played', 'satellite', 'toldlastweek']);
});

it('the wider group hears at most once a week', () => {
  play(`update club_members set chip_balance=100 where user_id=md5('neverplayed')::uuid;
        insert into low_chip_notices(user_id,stage,created_at)
        values(md5('neverplayed')::uuid,'mystery_bounty_invite',timestamptz '${FIVE}' - interval '6 days')`);
  invite();
  expect(told()).not.toContain('neverplayed');
  play(`truncate notifications; delete from low_chip_notices where user_id=md5('neverplayed')::uuid;
        insert into low_chip_notices(user_id,stage,created_at)
        values(md5('neverplayed')::uuid,'mystery_bounty_invite',timestamptz '${FIVE}' - interval '7 days')`);
  invite();
  expect(told()).toContain('neverplayed');
});

it("reads each player's own entries, never every tournament for each player", () => {
  expect(WIDER).toMatch(/WHERE t\.id = tp\.tournament_id OFFSET 0\) e/);
});

it('nobody hears twice: not from a second run, not the next night', () => {
  expect(invite()).toBe(3);
  expect(invite()).toBe(0);
  play(`update tournaments set start_time=start_time+interval '1 day' where status='REGISTERING'`);
  expect(
    play(`select count(*) from notifications n where exists(select 1 from low_chip_notices x
    where x.user_id=n.user_id and x.channels->>'push'='sent')`)
  ).toBe('3');
  expect(invite('2026-12-28 23:11+00')).toBe(1); // only the one told two days before is due again
  expect(told()).toEqual(['played', 'satellite', 'toldlastweek', 'toldtwodays']);
});

it('leaves only at 5 PM Chicago, summer and winter, and only when there is an event to name', () => {
  for (const at of ['2026-12-27 22:11+00', '2026-12-28 00:11+00', '2026-12-27 18:00+00'])
    expect(invite(at)).toBe(0);
  play(`update tournaments set start_time='2027-07-02 02:00+00' where name='100 Chip Mystery Bounty (NLH)' and status='REGISTERING';
        update tournaments set start_time='2027-06-20' where id=md5('last')::uuid`);
  expect(invite('2027-07-01 23:11+00')).toBe(0); // 6 PM in summer
  expect(invite('2027-07-01 22:11+00')).toBeGreaterThan(0);
  play(
    `truncate notifications, low_chip_notices; update tournaments set status='CANCELLED' where status='REGISTERING'`
  );
  expect(invite('2027-07-01 22:11+00')).toBe(0);
});

it('is scheduled once a day in both hours that can be 5 PM, and no browser can call it', () => {
  const [name, schedule, command] = play('select jobname, schedule, command from cron.job').split(
    '|'
  );
  expect([name, schedule]).toEqual(['mystery-bounty-invite-5pm', '11 22,23 * * *']);
  expect(command).toContain('smarter_private.invite_past_mystery_bounty_players()');
  for (const role of ['anon', 'authenticated'])
    expect(
      play(
        `select has_function_privilege('${role}','smarter_private.invite_past_mystery_bounty_players(timestamptz)','execute')`
      )
    ).toBe('f');
});
