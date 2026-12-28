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
  'supabase/migrations/20261228044548_players_who_can_play_hear_about_the_mystery_bounty.sql',
  'utf8'
);
const CHOICE = readFileSync(
  'supabase/migrations/20261228153507_tournament_invites_are_asked_and_lead_somewhere.sql',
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

/** 3:31 PM in Chicago on December 27; the event is at 9 PM. */
const SENDS = '2026-12-27 21:31+00';
const invite = (at = SENDS) =>
  Number(play(`select smarter_private.invite_past_mystery_bounty_players('${at}')`));
const told = () =>
  play(`select p.username from notifications n join profiles p on p.id=n.user_id order by 1`).split(
    '\n'
  );

const WORLD = `
  create role anon; create role authenticated; create role service_role;
  create schema smarter_private; create schema cron; create schema auth;
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid', true), '')::uuid$$;
  create function fn_is_platform_admin() returns boolean language sql stable as $$select auth.uid() = md5('admin')::uuid$$;
  create function fn_poker_diamond_tournament(p uuid) returns boolean language sql stable as $$select false$$;
  create table push_subscriptions(user_id uuid, is_active boolean);
  create table push_outbox(recipient_user_id uuid, related_entity_id uuid, sent_at timestamptz);
  create table cron.job(jobname text, schedule text, command text, active boolean default true);
  create table profiles(id uuid primary key, username text, is_horse boolean);
  create table clubs(id uuid primary key, union_id uuid);
  create table club_members(user_id uuid, club_id uuid, status text, is_active boolean, chip_balance numeric default 0);
  create table tournaments(id uuid primary key, name text, union_id uuid, status text, start_time timestamptz,
    is_mystery_bounty boolean, free_buy boolean, guaranteed_prize numeric, buy_in_amount numeric, buy_in_fee numeric,
    satellite_target_id uuid, add_on_available boolean, addon_cost numeric);
  create table tournament_players(tournament_id uuid, user_id uuid, position integer, club_id uuid, add_on boolean,
    registered_at timestamptz);
  create table responsible_gaming_limits(user_id uuid, daily_deposit_limit numeric, weekly_deposit_limit numeric,
    monthly_deposit_limit numeric, daily_loss_limit numeric, self_excluded_until timestamptz, cooling_off_until timestamptz);
  create table notification_preferences(user_id uuid primary key, mute_all boolean, marketing_enabled boolean default false,
    tournament_alerts boolean, preferences jsonb default '{}', updated_at timestamptz);
  create table email_preferences(user_id uuid, unsubscribed_at timestamptz);
  create table low_chip_notices(id uuid primary key default gen_random_uuid(), user_id uuid, stage text, message_key text,
    channels jsonb, created_at timestamptz default '${SENDS}');
  create table notifications(id uuid default gen_random_uuid(), user_id uuid, type text, title text, message text, data jsonb, action_url text,
    read boolean, is_read boolean, read_at timestamptz, created_at timestamptz default '${SENDS}');
  create function fn_ca_is_cert_account(p uuid) returns boolean language sql as $$select p = md5('cert')::uuid$$;
  create function fn_ca_is_fixture_account(p uuid) returns boolean language sql as $$select p = md5('fixture')::uuid$$;
  -- One promotional message a day, as production's fn_promo_message_claim holds it.
  create function fn_promo_message_claim(p_user uuid, p_stage text, p_key text, p_channel text, p_limited boolean default true, p_club uuid default null)
    returns jsonb language plpgsql as $$ declare v uuid; begin
      if exists(select 1 from low_chip_notices x where x.user_id=p_user and x.created_at > timestamptz '${SENDS}' - interval '24 hours')
        then return '{"ok":false}'; end if;
      insert into low_chip_notices(user_id,stage,message_key,channels) values(p_user,p_stage,p_key,jsonb_build_object(p_channel,'claimed')) returning id into v;
      return jsonb_build_object('ok',true,'id',v); end $$;
  create function fn_promo_message_finish(p uuid, c text, r text) returns void language sql as
    $$update low_chip_notices set channels=jsonb_build_object(c,r) where id=p$$;`;

const PEOPLE = `
  truncate profiles, clubs, club_members, tournaments, tournament_players, responsible_gaming_limits,
    notification_preferences, email_preferences, low_chip_notices, notifications, push_subscriptions, push_outbox;
  insert into clubs values(md5('kings')::uuid, md5('midway')::uuid),(md5('elsewhere')::uuid, md5('other')::uuid);
  insert into tournaments(id,name,union_id,status,start_time,is_mystery_bounty,free_buy,guaranteed_prize,buy_in_amount,buy_in_fee,satellite_target_id) values
    (md5('tonight')::uuid,'100 Chip Mystery Bounty (NLH)',md5('midway')::uuid,'REGISTERING','2026-12-28 03:00+00',true,false,40000,90,10,null),
    (md5('freebuy')::uuid,'Prime Time Free Buy (NLH)',md5('midway')::uuid,'REGISTERING','2026-12-28 02:30+00',true,true,0,0,0,null),
    (md5('early')::uuid,'Afternoon Free Buy (NLH)',md5('midway')::uuid,'REGISTERING','2026-12-27 22:30+00',false,true,0,0,0,null),
    (md5('sat')::uuid,'Satellite',md5('midway')::uuid,'REGISTERING','2026-12-28 00:15+00',false,false,0,13.5,1.5,md5('tonight')::uuid),
    (md5('gone')::uuid,'Cheaper, Already Started',md5('midway')::uuid,'RUNNING','2026-12-27 22:00+00',false,false,0,4,1,md5('tonight')::uuid),
    (md5('last')::uuid,'100 Chip Mystery Bounty (NLH)',md5('midway')::uuid,'COMPLETED','2026-12-20 03:00+00',true,false,40000,90,10,null),
    (md5('lastsat')::uuid,'Satellite',md5('midway')::uuid,'COMPLETED','2026-12-20 00:00+00',false,false,0,13.5,1.5,md5('last')::uuid),
    (md5('old')::uuid,'100 Chip Mystery Bounty (NLH)',md5('midway')::uuid,'COMPLETED','2026-09-01 03:00+00',true,false,40000,90,10,null),
    (md5('plain')::uuid,'Nightly 35K (NLH)',md5('midway')::uuid,'COMPLETED','2026-12-20 01:00+00',false,false,35000,31.5,3.5,null);
  insert into profiles select md5(x)::uuid, x, x='horse' from unnest(array['played','satellite','horse','entered','longago',
    'neverplayed','outsider','pending','excluded','cooling','limited','muted','nomarketing','noalerts','unsubscribed',
    'cert','fixture','toldtoday','toldtwodays','toldlastweek']) x;
  insert into club_members(user_id, club_id, status, is_active, chip_balance) select id, md5(case username when 'outsider' then 'elsewhere' else 'kings' end)::uuid,
    case username when 'pending' then 'pending' else 'active' end, true, case when username='neverplayed' then 0 else 150 end from profiles;
  insert into tournament_players(tournament_id, user_id) select md5(case username when 'satellite' then 'lastsat' when 'longago' then 'old'
    when 'neverplayed' then 'plain' else 'last' end)::uuid, id from profiles;
  insert into tournament_players(tournament_id, user_id) values(md5('tonight')::uuid, md5('entered')::uuid);
  insert into responsible_gaming_limits(user_id,self_excluded_until,cooling_off_until,daily_loss_limit) values
    (md5('excluded')::uuid,'2027-06-01',null,null),(md5('cooling')::uuid,null,'2026-12-29',null),(md5('limited')::uuid,null,null,50),
    (md5('played')::uuid,'2026-01-01',null,null);
  insert into notification_preferences(user_id, mute_all, marketing_enabled, tournament_alerts) values(md5('muted')::uuid,true,true,true),(md5('nomarketing')::uuid,false,false,true),
    (md5('noalerts')::uuid,false,true,false),(md5('played')::uuid,false,true,true);
  insert into email_preferences values(md5('unsubscribed')::uuid,'2026-11-01');
  insert into low_chip_notices(user_id,stage,created_at) values(md5('toldtoday')::uuid,'low','2026-12-27 15:00+00'),
    (md5('toldtwodays')::uuid,'mystery_bounty_invite','2026-12-25 21:31+00'),
    (md5('toldlastweek')::uuid,'mystery_bounty_invite','2026-12-20 21:31+00');`;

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
         $$insert into cron.job values($1,$2,$3)$$;
       create function cron.unschedule(text) returns void language sql as $$delete from cron.job where jobname=$1$$;` +
      // pg_cron is not in the scratch copy: its call is kept, its extension check is not.
      MIGRATION.replace(/IF EXISTS \(SELECT 1 FROM pg_extension[^\n]*THEN/, 'IF true THEN') +
      WIDER +
      CHOICE.replace(/IF EXISTS \(SELECT 1 FROM pg_extension[^\n]*THEN/, 'IF true THEN')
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

const PAST = ['played', 'satellite', 'toldlastweek'];
const uid = (who: string) => `md5('${who}')::uuid`;
const again = () => play(`truncate notifications, low_chip_notices`);
const chips = (who: string, n: number) =>
  play(`update club_members set chip_balance=${n} where user_id=${uid(who)}`);
const got = (who: string) =>
  play(`select title||'|'||message||'|'||(select t.name from tournaments t
          where '/hub/club-arena/tournaments/'||t.id = n.action_url)
        from notifications n where user_id=${uid(who)}`);
/** What a signed-in player's own call answers. */
const mine = (who: string, sql: string) =>
  JSON.parse(
    play(`select set_config('test.uid', ${uid(who)}::text, false) \\gset x_\n${sql}`) || 'null'
  );

it('invites those who played one, a satellite into one or any tournament lately, and nobody who is to be left alone', () => {
  expect(invite()).toBe(4);
  expect(told()).toEqual(['neverplayed', ...PAST]);
});

it('opens the event for whoever can pay for it', () => {
  invite();
  expect(got('played')).toBe(
    'Tonight: 100 Chip Mystery Bounty, 9:00 PM CT|40,000 Chips Guaranteed. Satellites From 15 Chips. Tap To See It.|100 Chip Mystery Bounty (NLH)'
  );
  again();
  play(`delete from tournaments where name='Satellite'`);
  invite();
  expect(got('played')).toContain('|40,000 Chips Guaranteed. Tap To See It.|');
});

it('opens the next satellite for whoever can pay for that and not for the event', () => {
  // A dearer one starts sooner, and one as cheap starts later.
  play(`insert into tournaments(id,name,union_id,status,start_time,buy_in_amount,buy_in_fee,satellite_target_id) values
    (gen_random_uuid(),'Dearer',${uid('midway')},'REGISTERING','2026-12-27 22:00+00',27,3,${uid('tonight')}),
    (gen_random_uuid(),'Later',${uid('midway')},'REGISTERING','2026-12-28 01:15+00',13.5,1.5,${uid('tonight')})`);
  chips('played', 99.99);
  chips('satellite', 15);
  invite();
  for (const who of ['played', 'satellite'])
    expect(got(who)).toBe(
      'Tonight: 100 Chip Mystery Bounty, 9:00 PM CT|40,000 Chips Guaranteed. Win Your Seat For 15 Chips: Next Satellite At 6:15 PM. Tap To Enter It.|Satellite'
    );
});

it('opens the next Free Buy for whoever can pay for neither, and says nothing when there is none', () => {
  chips('played', 14.99);
  invite();
  expect(got('played')).toBe(
    "Free To Enter: Afternoon Free Buy, 4:30 PM CT|Win Chips There And Play Tonight's 100 Chip Mystery Bounty At 9:00 PM. Tap To Enter.|Afternoon Free Buy (NLH)"
  );
  // Only somebody who has never played one can win the first-timer's seat.
  expect(got('neverplayed')).toBe(
    "Free To Enter: Afternoon Free Buy, 4:30 PM CT|The Best Finish By A Mystery Bounty First-Timer Wins A Free Seat In Tonight's 100 Chip Mystery Bounty At 9:00 PM. Tap To Enter.|Afternoon Free Buy (NLH)"
  );
  // The 8:30 PM one would still be running when the event starts.
  again();
  play(`delete from tournaments where id=${uid('early')}`);
  invite();
  expect(told()).toEqual(['satellite', 'toldlastweek', 'toldtoday', 'toldtwodays']);
});

it('the wider group is one that played here in 60 days, and hears at most once a week', () => {
  play(`insert into low_chip_notices(user_id,stage,created_at)
        values(${uid('neverplayed')},'mystery_bounty_invite',timestamptz '${SENDS}' - interval '6 days')`);
  invite();
  expect(told()).not.toContain('neverplayed');
  play(`truncate notifications; delete from low_chip_notices where user_id=${uid('neverplayed')};
        insert into low_chip_notices(user_id,stage,created_at)
        values(${uid('neverplayed')},'mystery_bounty_invite',timestamptz '${SENDS}' - interval '7 days')`);
  invite();
  expect(told()).toContain('neverplayed');
  again();
  play(`update tournaments set start_time='2026-10-01' where id=${uid('plain')}`);
  invite();
  expect(told()).not.toContain('neverplayed');
});

it("reads each player's own entries, never every tournament for each player", () => {
  // As EXISTS the planner read all 3.4 million entries and the job ran out of time.
  const audience = CHOICE.slice(
    CHOICE.indexOf('history AS MATERIALIZED'),
    CHOICE.indexOf('LIMIT 500')
  );
  expect(audience).toMatch(
    /bool_or\([\s\S]*FROM public\.tournament_players tp\s+CROSS JOIN LATERAL[\s\S]*OFFSET 0\) e/
  );
  expect(audience).not.toMatch(/EXISTS \(\s*SELECT 1 FROM public\.tournament_players/);
});

it('nobody hears twice: not from a second run, not the next night', () => {
  expect(invite()).toBe(4);
  expect(invite()).toBe(0);
  play(`update tournaments set start_time=start_time+interval '1 day' where status='REGISTERING'`);
  expect(invite('2026-12-28 21:31+00')).toBe(1); // only the one told two days before is due again
  expect(told()).toEqual(['neverplayed', ...PAST, 'toldtwodays']);
});

it('leaves only at 3 PM Chicago, summer and winter, and only when there is an event to name', () => {
  for (const at of ['2026-12-27 20:31+00', '2026-12-27 23:11+00', '2026-12-27 18:00+00'])
    expect(invite(at)).toBe(0);
  play(`update tournaments set start_time='2027-07-02 02:00+00' where name='100 Chip Mystery Bounty (NLH)' and status='REGISTERING';
        update tournaments set start_time='2027-06-20' where id=${uid('last')}`);
  expect(invite('2027-07-01 21:31+00')).toBe(0); // 4 PM in summer
  expect(invite('2027-07-01 20:31+00')).toBeGreaterThan(0);
  again();
  play(`update tournaments set status='CANCELLED' where status='REGISTERING'`);
  expect(invite('2027-07-01 20:31+00')).toBe(0);
});

it('a yes brings the invitation to somebody whose marketing is only off by default, and a no always stops it', () => {
  expect(mine('nomarketing', 'select fn_set_tournament_invites(true)')).toMatchObject({ on: true });
  expect(mine('played', 'select fn_set_tournament_invites(false)')).toMatchObject({ on: false });
  expect(mine('satellite', 'select fn_set_tournament_invites(false)')).toMatchObject({ on: false });
  invite();
  expect(told()).toEqual(['neverplayed', 'nomarketing', 'toldlastweek']);
  // His answer about tournaments never turned other marketing on or off.
  expect(
    play(`select string_agg(coalesce(marketing_enabled::text,'unanswered'), ',' order by p.username)
            from notification_preferences x join profiles p on p.id=x.user_id
           where p.username in ('nomarketing','played','satellite')`)
  ).toBe('false,true,unanswered');
});

it('marketing turned off after a yes is a no', () => {
  mine('played', 'select fn_set_tournament_invites(true)');
  play(
    `update notification_preferences set marketing_enabled=false where user_id=${uid('played')}`
  );
  invite();
  expect(told()).not.toContain('played');
});

it('a yes never reaches past an exclusion, a limit, everything muted, alerts off or an unsubscribe', () => {
  for (const who of ['excluded', 'cooling', 'limited', 'muted', 'noalerts', 'unsubscribed'])
    mine(who, 'select fn_set_tournament_invites(true)');
  invite();
  expect(told()).toEqual(['neverplayed', ...PAST]);
});

it('asks once, only a tournament player with a phone enrolled whom invitations do not reach', () => {
  const asks = (who: string) => mine(who, 'select fn_tournament_invites()').ask;
  play(`update tournaments set start_time=now()-interval '5 days' where id=${uid('last')}`);
  expect(asks('nomarketing')).toBe(false); // no phone
  play(`insert into push_subscriptions select id, username<>'played' from profiles;
        update notification_preferences set marketing_enabled=false`);
  expect(asks('nomarketing')).toBe(true);
  expect(asks('played')).toBe(false); // the phone is off
  expect(asks('toldtoday')).toBe(false); // already reached
  expect(asks('muted')).toBe(false);
  expect(asks('noalerts')).toBe(false);
  mine('nomarketing', 'select fn_set_tournament_invites(false)');
  expect(asks('nomarketing')).toBe(false);
  play(
    `update notification_preferences set preferences='{}'; delete from tournament_players where user_id=${uid('nomarketing')}`
  );
  expect(asks('nomarketing')).toBe(false); // plays no tournaments
});

const NOON = '2026-12-28 18:04+00';
const followUp = (at = NOON) =>
  Number(play(`select smarter_private.follow_up_mystery_bounty_first_timers('${at}')`));
/** December 27's event is over; December 28's is open. */
const theDayAfter = () =>
  play(`${PEOPLE} truncate low_chip_notices;
    update tournaments set status='COMPLETED' where id=${uid('tonight')};
    insert into tournaments(id,name,union_id,status,start_time,is_mystery_bounty,free_buy,guaranteed_prize,buy_in_amount,buy_in_fee)
      values(${uid('next')},'100 Chip Mystery Bounty (NLH)',${uid('midway')},'REGISTERING','2026-12-29 03:00+00',true,false,40000,90,10);
    delete from tournament_players where tournament_id=${uid('tonight')};
    insert into tournament_players(tournament_id,user_id,position)
      select ${uid('tonight')}, id, row_number() over (order by username='neverplayed' desc, username='satellite' desc, username) + 21 from profiles`);

it('the day after a first one, he hears where he finished and when the next is', () => {
  theDayAfter();
  expect(followUp()).toBe(2);
  // Everybody else has played one before, is a Horse or is left alone.
  expect(told()).toEqual(['neverplayed', 'satellite']);
  expect(got('neverplayed')).toBe(
    'You Finished 22nd Of 20 In Your First Mystery Bounty|The Next One Is Tonight At 9:00 PM CT With 40,000 Chips Guaranteed. Tap To See It.|100 Chip Mystery Bounty (NLH)'
  );
  expect(got('satellite')).toContain('You Finished 23rd Of');
  expect(followUp()).toBe(0);
  expect(invite('2026-12-28 21:31+00')).toBeGreaterThan(0);
  expect(play(`select count(*) from notifications where user_id=${uid('neverplayed')}`)).toBe('1');
});

it('the day after leaves at noon only, never to somebody who said no, already entered or has no next one', () => {
  theDayAfter();
  for (const at of ['2026-12-28 17:04+00', '2026-12-28 19:04+00', '2026-12-29 18:04+00'])
    expect(followUp(at)).toBe(0);
  mine('neverplayed', 'select fn_set_tournament_invites(false)');
  play(
    `insert into tournament_players(tournament_id,user_id) values(${uid('next')},${uid('satellite')})`
  );
  expect(followUp()).toBe(0);
  theDayAfter();
  play(`update tournaments set status='CANCELLED' where id=${uid('next')}`);
  expect(followUp()).toBe(0);
});

it('counts who was told, reached, opened it and entered, for a platform admin only', () => {
  play(
    `alter table low_chip_notices alter created_at set default now(); alter table notifications alter created_at set default now()`
  );
  play(`update low_chip_notices set created_at=now()-interval '40 days'`);
  chips('played', 20);
  invite();
  play(`update notifications set read_at=now() where user_id=${uid('played')};
    insert into push_outbox select user_id, id, now() from notifications where user_id=${uid('satellite')};
    insert into tournament_players(tournament_id,user_id,registered_at) values
      (${uid('sat')},${uid('played')},now()+interval '1 minute'),(${uid('tonight')},${uid('satellite')},now()+interval '1 minute'),
      (${uid('early')},${uid('neverplayed')},now()+interval '1 minute')`);
  const rows = (sql: string) =>
    play(`select set_config('test.uid', md5('admin')::uuid::text, false) \\gset x_\n${sql}`);
  expect(
    rows(
      `select way,told,phone,opened,entered_event,entered_satellite,entered_free_buy from fn_mystery_bounty_message_results(7)`
    ).split('\n')
  ).toEqual(['event|4|1|0|1|0|0', 'free_buy|1|0|0|0|0|1', 'satellite|1|0|1|0|1|0']);
  expect(() => mine('played', 'select count(*) from fn_mystery_bounty_message_results(7)')).toThrow(
    /platform admins only/
  );
  expect(() => mine('played', 'select count(*) from fn_add_on_heads_up_results(7)')).toThrow(
    /platform admins only/
  );
  play(
    `alter table low_chip_notices alter created_at set default '${SENDS}'; alter table notifications alter created_at set default '${SENDS}'`
  );
});

it('records that a player saw the add-on notice, once, only for an event he is in', () => {
  play(`update tournaments set add_on_available=true, addon_cost=100 where id=${uid('last')};
        update tournament_players set club_id=${uid('kings')}, add_on=(user_id=${uid('played')}) where tournament_id=${uid('last')}`);
  chips('toldlastweek', 99);
  for (const who of ['played', 'played', 'toldlastweek', 'satellite'])
    play(
      `select set_config('test.uid', ${uid(who)}::text, false) \\gset x_\nselect fn_record_add_on_heads_up(${uid('last')})`
    );
  expect(
    play(`select set_config('test.uid', md5('admin')::uuid::text, false) \\gset x_
      select saw,bought,could_afford,could_afford_and_bought from fn_add_on_heads_up_results(1)`)
  ).toBe('2|1|1|1');
});

it('each is scheduled once a day in both hours that can be its own, and no browser can send one', () => {
  expect(play(`select jobname||'|'||schedule from cron.job order by 1`).split('\n')).toEqual([
    'mystery-bounty-first-timer-noon|4 17,18 * * *',
    'mystery-bounty-invite-330pm|31 20,21 * * *',
  ]);
  for (const fn of [
    'invite_past_mystery_bounty_players(timestamptz)',
    'follow_up_mystery_bounty_first_timers(timestamptz)',
    'tournament_invites_reach(uuid,timestamptz)',
  ])
    for (const role of ['anon', 'authenticated'])
      expect(
        play(`select has_function_privilege('${role}','smarter_private.${fn}','execute')`)
      ).toBe('f');
  for (const fn of [
    'fn_tournament_invites()',
    'fn_set_tournament_invites(boolean)',
    'fn_record_add_on_heads_up(uuid)',
  ]) {
    expect(play(`select has_function_privilege('anon','public.${fn}','execute')`)).toBe('f');
    expect(play(`select has_function_privilege('authenticated','public.${fn}','execute')`)).toBe(
      't'
    );
  }
});
