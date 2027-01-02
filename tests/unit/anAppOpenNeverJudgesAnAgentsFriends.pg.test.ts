/**
 * An app open asks whether the player's invites earned a reward. Owners, agents and staff never earn
 * it, and until 2027-01-02 every friend they had ever invited was judged before saying so: 30 seconds
 * for one owner, on every app open, until the time limit undid the whole call. This runs the real
 * function from its migration on PostgreSQL with a judgement that counts itself.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { postgresBin } from '../helpers/postgresBin';

const ROOT = resolve(__dirname, '../..');
const MIGRATION = readFileSync(
  join(
    ROOT,
    'supabase/migrations/20270102152157_an_app_open_never_judges_every_friend_an_agent_invited.sql'
  ),
  'utf8'
);
const BEFORE = readFileSync(
  join(ROOT, 'supabase/migrations/20261222012853_referral_reward_pays_itself_on_verification.sql'),
  'utf8'
).match(/CREATE FUNCTION smarter_private\.midway_referral_settle_inviter[\s\S]*?\n\$fn\$;/)![0];

const PG_BIN = postgresBin();
const socketHome = () => {
  const own = process.env.PG_SCRATCH_PARENT || process.env.RUNNER_TEMP || tmpdir();
  return own.length > 75 ? tmpdir() : own;
};
const maybeDescribe = PG_BIN ? describe : describe.skip;

const AGENT = '00000000-0000-0000-0000-00000000000a';
const PLAYER = '00000000-0000-0000-0000-00000000000b';

const SCHEMA = `
create role anon; create role authenticated; create role service_role;
create schema smarter_private;
create table club_invite_attributions(id uuid primary key default gen_random_uuid(), user_id uuid, inviter_id uuid,
  fresh_signup bool default true, claimed_at timestamptz default now());
create table profiles(id uuid primary key, phone_verified bool default true);
create table anti_cheat_device_sightings(user_id uuid, device_id text, ip text);
create table smarter_private.midway_referral_campaign(singleton bool, launched_at timestamptz);
create table smarter_private.midway_referral_receipts(referee_id uuid);
create sequence judged; create table paid(attribution uuid);
create function smarter_private.midway_referral_closed(uuid) returns text language sql as 'select null::text';
create function smarter_private.midway_referral_is_player(u uuid) returns bool language sql as $$ select u <> '${AGENT}'::uuid $$;
-- The real verdict answers players_only for an agent, after its other reads.
create function smarter_private.midway_referral_verdict(p uuid) returns table(state text) language plpgsql as $$
begin
  perform nextval('judged');
  return query select case when smarter_private.midway_referral_is_player(a.inviter_id) then 'earned' else 'not_counted' end
    from public.club_invite_attributions a where a.id = p;
end $$;
create function smarter_private.midway_referral_try(p uuid) returns text language plpgsql as $$
begin
  insert into public.paid values (p);
  insert into smarter_private.midway_referral_receipts select user_id from public.club_invite_attributions where id = p;
  return 'paid';
end $$;
insert into smarter_private.midway_referral_campaign values (true, now() - interval '1 day');
insert into profiles select gen_random_uuid() from generate_series(1, 42);
insert into club_invite_attributions(user_id, inviter_id)
  select id, case when row_number() over (order by id) <= 40 then '${AGENT}'::uuid else '${PLAYER}'::uuid end from profiles;
`;

maybeDescribe('an app open never judges the friends of an agent', () => {
  let dir = '';
  let seq = 0;
  const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
  const run = (bin: string, args: string[]) =>
    execFileSync(join(PG_BIN!, bin), args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    });
  const psql = (sql: string): string => {
    const file = join(dir, `q${++seq}.sql`);
    writeFileSync(file, sql);
    return run('psql', [
      ...['-qAt', '-h', dir, '-p', '5432', '-U', 'postgres'],
      ...['-v', 'ON_ERROR_STOP=1', '-f', file],
    ]).trim();
  };
  const openApp = (user: string) => {
    psql(
      `select setval('judged', 1, false); truncate paid; select smarter_private.midway_referral_settle_inviter('${user}');`
    );
    return {
      judged: Number(psql('select case when is_called then last_value else 0 end from judged')),
      paid: Number(psql('select count(*) from paid')),
    };
  };

  beforeAll(() => {
    dir = mkdtempSync(join(socketHome(), 'rf-'));
    run('initdb', ['-D', join(dir, 'd'), '-U', 'postgres', '-A', 'trust', '--locale=C']);
    execFileSync(
      join(PG_BIN!, 'pg_ctl'),
      [
        ...['-D', join(dir, 'd'), '-l', join(dir, 'log')],
        ...[
          '-o',
          `-p 5432 -k ${dir} -c listen_addresses='' -c shared_buffers=8MB -c max_connections=10`,
        ],
        ...['-w', 'start'],
      ],
      { stdio: 'ignore', env }
    );
    psql(SCHEMA + BEFORE);
  }, 120_000);

  afterAll(() => {
    if (!dir) return;
    try {
      run('pg_ctl', ['-D', join(dir, 'd'), '-m', 'immediate', 'stop']);
    } catch {
      /* already stopped */
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it('was the defect: every friend of an agent was judged, and nothing was paid', () => {
    expect(openApp(AGENT)).toEqual({ judged: 40, paid: 0 });
  });

  it('installs over the definition production holds, and declares what it leaves', () => {
    psql(MIGRATION);
    expect(
      psql(
        `select md5(pg_get_functiondef('smarter_private.midway_referral_settle_inviter(uuid)'::regprocedure))`
      )
    ).toBe(/@live-proof: md5\(.*= '([0-9a-f]{32})'/.exec(MIGRATION)![1]);
  });

  it('judges no friend of an agent, and still pays a player for every friend', () => {
    expect(openApp(AGENT)).toEqual({ judged: 0, paid: 0 });
    expect(openApp(PLAYER)).toEqual({ judged: 2, paid: 2 });
  });

  it('finds a shared device by index', () => {
    expect(
      psql(
        `set enable_seqscan = off; explain select 1 from anti_cheat_device_sightings where lower(device_id) = 'x'`
      )
    ).toContain('idx_anti_cheat_device_sightings_device_lower');
  });
});
