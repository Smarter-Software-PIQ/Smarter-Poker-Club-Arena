/**
 * Native PostgreSQL 17 proof of the own-phone rule (Dan, 2027-01-01): runs the real
 * 20270101074500 and 20270101081500 and replays the incident. Mason won 61 chips on
 * Diamond Spins and an automatic rule took them because he had used a household
 * computer. If a later migration redefines one of these functions, add it to
 * MIGRATIONS so the same incident is replayed against the new body.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { postgresBin } from '../helpers/postgresBin';

const ROOT = resolve(__dirname, '../..');
const MIGRATIONS = [
  '20270101074500_own_phone_and_number_is_never_flagged.sql',
  '20270101081500_own_phone_rule_reaches_every_promo_door.sql',
  '20270101081600_own_phone_rule_reaches_the_free_drops.sql',
];
const PG_BIN = postgresBin();
/** A Unix socket path holds 104 bytes on macOS, so a long temp folder falls back to its root. */
const socketHome = () => {
  const own = process.env.PG_SCRATCH_PARENT || process.env.RUNNER_TEMP || tmpdir();
  return own.length > 75 ? tmpdir() : own;
};
const maybeDescribe = PG_BIN ? describe : describe.skip;

const id = (c: string) => `00000000-0000-0000-0000-00000000000${c}`;
const DAD = id('a');
const KID = id('b'); // own phone, own verified number, also uses dad's computer
const ALT = id('c'); // only dad's computer, number never verified
const TWIN = id('d'); // denied on a shared name, own phone and number
const BONUS = id('1');
const PRIZE = id('2');
const KID_PRIZE = id('3');
const SHARED = '11111111-1111-1111-1111-111111111111';

const SCHEMA = `
set check_function_bodies = off;
create role anon; create role authenticated; create role service_role;
create schema auth; create schema smarter_private; create schema extensions;
create extension pgcrypto schema extensions;
create function auth.uid() returns uuid language sql as 'select null::uuid';
create table auth.users(id uuid primary key, created_at timestamptz, email text, is_anonymous bool,
  raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}', email_confirmed_at timestamptz default now());
create table profiles(id uuid primary key, created_at timestamptz, phone text, phone_verified bool, full_name text,
  email text, email_verified bool default true, referred_by uuid, is_horse bool, username text, player_number int);
create table anti_cheat_device_sightings(user_id uuid, device_id text, ip text);
create table anti_cheat_shared_ip_ranges(cidr cidr);
create table ca_signup_bonus_reviews(user_id uuid primary key, decision text, reason_at_review text, decided_by uuid, decided_at timestamptz, note text);
create table smarter_private.ca_bonus_auto_denials(user_id uuid, reason_code text, detail jsonb, matched_user_ids uuid[]);
create table sp_signup_welcome_back_awards(user_id uuid, status text, op_id uuid, awarded_at timestamptz, phone text, amount numeric, union_id uuid, club_id uuid);
create table clubs(id uuid, owner_id uuid);
create table ca_promo_play_through_grants(id uuid primary key default gen_random_uuid(), user_id uuid, remaining numeric, closed_at timestamptz, source_ledger_id uuid);
create table ca_promo_principal_return_receipts(grant_id uuid, operation_ref text, amount numeric);
create table chip_ledger(id uuid, idempotency_key text, correlation_id uuid);
create table messenger_send_requests(request_id uuid); create table unions(id uuid, owner_id uuid);
create table sent(recipient text, body text);
create table club_invite_promo_offers(user_id uuid, carrier_type text);
create table phone_line_type_cache(phone_hash text, is_voip bool, line_type text);
create table ca_signup_promo_identity_claims(identity_kind text, identity_hash text, user_id uuid, operation_id uuid, primary key(identity_kind, identity_hash));
create table ca_signup_promo_verified_phones(user_id uuid, phone_hash text);
create table ca_promo_play_through_settings(id bool, enforced_from timestamptz);
create table vip_subscriptions(user_id uuid, status text);
create table referrals(referrer_id uuid, referee_id uuid unique, referral_code_used text, status text);
create table club_invite_attributions(user_id uuid, inviter_id uuid, status text);
create table smarter_private.promo_campaigns(id uuid);
create function fn_caller_is_engine() returns bool language sql as 'select true';
create function smarter_private.vip_signup_promo_qualified(uuid) returns bool language sql as 'select false';
create function smarter_private.fn_ca_canonical_email_hash(text) returns text language sql as 'select md5($1)';
create function smarter_private.fn_ca_find_linked_accounts_2hop(uuid) returns uuid[] language sql as 'select ''{}''::uuid[]';
create function smarter_private.fn_ca_free_bonus_circuit_breaker(uuid) returns jsonb language sql as 'select ''{"tripped":false}''::jsonb';
create function smarter_private.fn_record_anti_abuse_shadow_hit(uuid,text,text,jsonb) returns uuid language sql as 'select gen_random_uuid()';
create function smarter_private.referral_waiting_on(uuid) returns text language sql as 'select ''reached_payout''::text';
create function fn_get_or_create_conversation(uuid,uuid) returns jsonb language sql as 'select jsonb_build_object(''conversation_id'',$2)';
create function fn_send_message_once(uuid,uuid,uuid,text,text,jsonb) returns void language sql as 'insert into sent values($1::text,$4)';
create function smarter_private.fn_ca_account_promo_eligible(p_user_id uuid) returns bool language sql as 'select true';
create function fn_ca_promo_return_principal(g uuid,text,text,numeric,op text) returns numeric language plpgsql as $$
declare r numeric; begin
  select remaining into r from ca_promo_play_through_grants where id=g;
  update ca_promo_play_through_grants set remaining=0, closed_at=now() where id=g;
  insert into ca_promo_principal_return_receipts values (g, op, r);
  return r; end $$;
`;

const SEED = `
insert into auth.users(id,created_at,email,is_anonymous) values
 ('${DAD}','2026-01-01','d@x.com',false),('${KID}','2026-12-01','k@x.com',false),
 ('${ALT}','2026-12-01','a@x.com',false),('${TWIN}','2026-12-01','t@x.com',false);
insert into profiles(id,created_at,phone,phone_verified,full_name,username,referred_by) values
 ('${DAD}','2026-01-01','+13125550001',true,'Dad B','dad',null),
 ('${KID}','2026-12-01','+13125550002',true,'Kid B','kid','${DAD}'),
 ('${ALT}','2026-12-01','+13125550003',false,'Alt B','alt',null),
 ('${TWIN}','2026-12-01','+13125550004',true,'Dad B','twin',null);
insert into unions values ('fade0000-0000-0000-0000-000000000001','${DAD}');
insert into anti_cheat_device_sightings values
 ('${DAD}','${SHARED}','1.1.1.1'),('${KID}','${SHARED}','1.1.1.1'),('${ALT}','${SHARED}','1.1.1.1'),
 ('${KID}','22222222-2222-2222-2222-222222222222','1.1.1.1'),
 ('${TWIN}','33333333-3333-3333-3333-333333333333','1.1.1.1');
insert into sp_signup_welcome_back_awards values
 ('${ALT}','awarded','${id('e')}',now(),null,25,null,'${id('9')}'),('${DAD}','awarded','${id('f')}',now(),null,25,'fade0000-0000-0000-0000-000000000001',null);
insert into clubs values ('${id('9')}','${TWIN}');
insert into chip_ledger values ('${id('7')}','promo_disburse:${id('e')}',null),('${id('8')}','wheel-prize:x',null);
insert into ca_promo_play_through_grants(id,user_id,remaining,source_ledger_id) values
 ('${BONUS}','${ALT}',25,'${id('7')}'),('${PRIZE}','${ALT}',61,'${id('8')}'),('${KID_PRIZE}','${KID}',61,'${id('8')}');
insert into ca_promo_play_through_settings values (true,'2026-11-01');
insert into ca_signup_promo_verified_phones values ('${KID}','kid-phone');
insert into referrals values ('${DAD}','${KID}','1','pending');
insert into smarter_private.ca_bonus_auto_denials values
 ('${TWIN}','duplicate_full_name_identity','{"rule":"full_name_plus_secondary_match"}','{}'),
 ('${ALT}','voip_or_burner_phone','{"rule":"carrier_type_voip"}','{}');
insert into ca_signup_bonus_reviews values
 ('${TWIN}','denied','duplicate_full_name_identity',null,now(),'auto_denied: duplicate_full_name_identity'),
 ('${ALT}','denied','voip_or_burner_phone',null,now(),'auto_denied: voip_or_burner_phone');
`;

maybeDescribe('own phone and own number is never flagged (PostgreSQL 17)', () => {
  let dir = '';
  let seq = 0;
  const run = (bin: string, args: string[]) =>
    execFileSync(join(PG_BIN!, bin), args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
    });
  const psql = (sql: string): string => {
    const file = join(dir, `q${++seq}.sql`);
    writeFileSync(file, sql);
    return run('psql', [
      '-qAt',
      '-h',
      dir,
      '-p',
      '5432',
      '-U',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
      '-f',
      file,
    ]).trim();
  };

  beforeAll(() => {
    dir = mkdtempSync(join(socketHome(), 'op-'));
    run('initdb', ['-D', join(dir, 'd'), '-U', 'postgres', '-A', 'trust', '--locale=C']);
    execFileSync(
      join(PG_BIN!, 'pg_ctl'),
      [
        '-D',
        join(dir, 'd'),
        '-l',
        join(dir, 'log'),
        '-o',
        `-p 5432 -k ${dir} -c listen_addresses='' -c shared_buffers=8MB -c max_connections=10`,
        '-w',
        'start',
      ],
      { stdio: 'ignore', env: { ...process.env, LC_ALL: 'C', LANG: 'C' } }
    );
    psql(SCHEMA + SEED);
    for (const file of MIGRATIONS) {
      const sql = readFileSync(join(ROOT, 'supabase/migrations', file), 'utf8');
      // The install probe reads tables this fixture does not model; CI rehearses it on the full schema.
      psql(
        'set check_function_bodies = off;\n' + sql.replace(/DO \$probe\$[\s\S]*?\$probe\$;/, '')
      );
    }
  }, 120_000);

  afterAll(() => {
    if (!dir) return;
    try {
      run('pg_ctl', ['-D', join(dir, 'd'), '-m', 'immediate', 'stop']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('knows who has their own phone and number', () => {
    const own = (u: string) =>
      psql(`select smarter_private.fn_ca_has_own_phone_and_number('${u}')`);
    expect([own(KID), own(TWIN), own(ALT)]).toEqual(['t', 't', 'f']);
  });

  it('never holds the shared computer against that player', () => {
    expect(psql(`select smarter_private.fn_ca_evidence_devices('${KID}')`)).toBe(
      '{22222222-2222-2222-2222-222222222222}'
    );
    expect(psql(`select smarter_private.fn_ca_evidence_devices('${ALT}')`)).toBe(`{${SHARED}}`);
    expect(psql(`select public.fn_ca_signup_bonus_existing_player('${KID}') is null`)).toBe('t');
    expect(psql(`select public.fn_ca_signup_bonus_existing_player('${ALT}')`)).toBe(
      'older_account_on_this_device'
    );
  });

  it('lets that player through the signup gate and the identity claim', () => {
    expect(
      psql(`select smarter_private.fn_ca_free_signup_bonus_auto_deny('${KID}') ->> 'allow'`)
    ).toBe('true');
    expect(
      psql(
        `select public.fn_ca_signup_promo_claim_identity('${KID}', gen_random_uuid()) ->> 'success'`
      )
    ).toBe('true');
  });

  it("pays a referral between two people on one household's computer and Wi-Fi", () => {
    expect(psql(`select public.fn_settle_signup_referral('${KID}') ->> 'reason'`)).toBe(
      'waiting_reached_payout'
    );
  });

  it('replays the incident: not one prize chip is taken from him', () => {
    expect(
      psql(`select smarter_private.fn_ca_reclaim_post_award_multi_account('${KID}') ->> 'reason'`)
    ).toBe('own_phone_and_number');
    expect(psql(`select remaining from ca_promo_play_through_grants where id='${KID_PRIZE}'`)).toBe(
      '61'
    );
  });

  it('still takes the signup bonus from a real duplicate, never the prize, and tells the standalone club owner', () => {
    expect(
      psql(`select smarter_private.fn_ca_reclaim_post_award_multi_account('${ALT}') ->> 'amount'`)
    ).toBe('25');
    expect(psql(`select remaining from ca_promo_play_through_grants where id='${PRIZE}'`)).toBe(
      '61'
    );
    expect(
      psql(
        `select count(*) from sent where recipient='${TWIN}' and body like 'Signup Bonus Taken Back: 25.00%'`
      )
    ).toBe('1');
  });

  it('refuses an automatic reclaim of a prize in the database itself, whatever function asks', () => {
    expect(() =>
      psql(
        `select fn_ca_promo_return_principal('${PRIZE}','player_wallet','returned',null,'auto-reclaim-anything:1')`
      )
    ).toThrow(/auto_reclaim_may_take_only_the_signup_bonus/);
    expect(psql(`select remaining from ca_promo_play_through_grants where id='${PRIZE}'`)).toBe(
      '61'
    );
    expect(
      psql(
        `select fn_ca_promo_return_principal('${PRIZE}','player_wallet','returned',null,'give-up:1')`
      )
    ).toBe('61');
  });

  it('clears a circumstantial denial, keeps a VoIP one, and an approval lifts the denial', () => {
    expect(psql(`select decision from ca_signup_bonus_reviews where user_id='${TWIN}'`)).toBe(
      'approved'
    );
    expect(psql(`select smarter_private.fn_ca_account_promo_eligible('${TWIN}')`)).toBe('t');
    expect(psql(`select smarter_private.fn_ca_account_promo_eligible('${ALT}')`)).toBe('f');
  });
});
