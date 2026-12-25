/**
 * LAW: THE PROMO LIMITS END WHEN REAL DEPOSITS MATCH THE PROMO CHIPS, NOT AT THE
 * FIRST CHIP (2026-12-25).
 *
 * WHY THIS BROKE: "has he deposited?" was asked as "was there ever one deposit
 * row?". One chip from an agent, even one taken straight back, turned every
 * limit off; tournaments were never asked at all; and each club and each linked
 * account carried its own 10x cap. The tests used round deposits and one club.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PromoStory } from './helpers/promoStory';

const STEPS = [
  '_promo_only_cashouts_are_approved_from_the_15th.sql',
  '_players_and_owners_hear_before_a_promo_deadline.sql',
  '_promo_limits_follow_real_deposits.sql',
];
const WORLD = `
  create table if not exists clubs(id uuid primary key, name text, owner_id uuid, settings jsonb, union_id uuid);
  create table if not exists notifications(id uuid default gen_random_uuid(), user_id uuid, actor_id uuid, type text, title text,
    message text, link text, action_url text, data jsonb, metadata jsonb, read boolean, created_at timestamptz default clock_timestamp());
  create table if not exists club_invite_promo_offers(user_id uuid, phone_sha256 text, email_sha256 text, claim_ip_sha256 text);
  create table if not exists ca_browser_bindings(browser_token text, user_id uuid);
  create or replace function fn_notify_display_name(uuid) returns text language sql as $$select 'Player'$$;
  create or replace function fn_club_effective_min_cashout(uuid) returns numeric language sql as 'select 50::numeric';
  create or replace function fn_ca_raise_drift_incident(p_source text,p_classification text,p_severity text,p_dedupe_key text,
    p_layer text default null,p_entity_type text default null,p_suspected_cause text default null,p_metadata jsonb default null)
    returns uuid language sql as 'select gen_random_uuid()';
  create schema if not exists cron;
  create table if not exists cron.job(jobid bigint, jobname text, active boolean);
  create table if not exists cron.job_run_details(jobid bigint, runid bigint, status text, end_time timestamptz);
  insert into clubs(id,name) values(cl(),'Kings') on conflict do nothing;
  create or replace function claw(l text,a numeric) returns void language plpgsql as $$begin
    update club_members set chip_balance=chip_balance-a where user_id=lu(l);
    alter table chip_ledger disable trigger user;
    perform l_led(l,'player_wallet',lu(l),'agent_wallet',lu('agent'),'club_bank_claim',a);
    alter table chip_ledger enable trigger user; end$$;`;

let old: PromoStory;
let now: PromoStory;
beforeAll(() => {
  old = PromoStory.start([]);
  now = PromoStory.start([]);
  for (const story of [old, now])
    story.play(
      `${WORLD} select l_new('legacy'); select l_dep('legacy',1); select l_promo('legacy',100);`
    );
  for (const step of STEPS) now.migrate(step);
}, 240_000);
afterAll(() => {
  old?.stop();
  now?.stop();
});

const limited = (who: string) =>
  now.play(`select fn_ca_promo_is_limited(cl(),lu('${who}'));`) === 't';
const big = (s: PromoStory, who: string) =>
  s.refusal(`select fn_ca_promo_assert_stake_cap(cl(),lu('${who}'),lt('big'));`);
const enter = (who: string, chips: number) =>
  now.refusal(`select fn_ca_promo_assert_entry_cap(cl(),lu('${who}'),${chips});`);
const ask = (who: string, chips: number) =>
  now.refusal(`insert into cashout_requests(id,club_id,player_id,amount,status,created_at)
    values(gen_random_uuid(),cl(),lu('${who}'),${chips},'pending',now());`);

describe('a deposit counts only while it stays, and only for its size', () => {
  const oneChip = `select l_new('a'); select l_promo('a',100); select l_dep('a',1);`;
  it('fails on the body it replaces: one chip lifts the stake limit', () => {
    old.play(oneChip);
    expect(big(old, 'a')).toBeNull();
  });

  it('one chip lifts nothing; matching the promo chips lifts everything', () => {
    now.play(oneChip);
    expect(big(now, 'a')).toContain('Limited To Stakes');
    now.play(`select l_dep('a',98);`);
    expect(limited('a')).toBe(true);
    now.play(`select l_dep('a',1);`);
    expect(limited('a')).toBe(false);
    expect(big(now, 'a')).toBeNull();
  });

  it('a deposit the agent takes back is no deposit', () => {
    now.play(`select l_new('b'); select l_promo('b',100); select l_dep('b',500);`);
    expect(now.wallet('b').promoOnly).toBe(false);
    now.play(`select claw('b',500);`);
    expect(now.wallet('b').promoOnly).toBe(true);
    expect(limited('b')).toBe(true);
  });

  it('nobody who deposited before the rule is newly limited', () => {
    expect(limited('legacy')).toBe(false);
    expect(now.wallet('legacy').promoOnly).toBe(false);
    expect(big(now, 'legacy')).toBeNull();
  });
});

describe('tournament entries', () => {
  it('a limited player enters up to 50, and the ledger hook asks for every charge', () => {
    now.play(`select l_new('c'); select l_promo('c',300);`);
    expect(enter('c', 50)).toBeNull();
    expect(enter('c', 50.01)).toContain('Limited To Entries Up To 50 Chips');
    const hook = now.play(
      `select prosrc from pg_proc where oid='public.fn_ca_promo_custody_on_ledger()'::regprocedure;`
    );
    const ask = hook.indexOf('fn_ca_promo_assert_entry_cap(NEW.club_id,uid,NEW.amount)');
    expect(ask).toBeGreaterThan(
      hook.indexOf("'tournament_buyin','tournament_rebuy','rebuy','reentry','addon'")
    );
    expect(ask).toBeLessThan(hook.indexOf('fn_ca_promo_fund_from_balance'));
  });

  it('never a horse, a given ticket, or a cleared player', () => {
    now.play(
      `select l_new('hrs'); select l_promo('hrs',300); update profiles set is_horse=true where id=lu('hrs');`
    );
    expect(enter('hrs', 100)).toBeNull();
    expect(
      now.refusal(`begin; select set_config('app.ca_promo_ticket_receipt',gen_random_uuid()::text,true);
        select fn_ca_promo_assert_entry_cap(cl(),lu('c'),100); commit;`)
    ).toBeNull();
    now.play(
      `select l_new('d'); select l_promo('d',50); select l_fee('d',200); select l_settle('d');`
    );
    expect(enter('d', 100)).toBeNull();
  });
});

describe('cashouts', () => {
  it('his own deposit leaves any day; the promo part waits for the 15th and an owner', () => {
    now.play(`select l_new('e'); select l_promo('e',100); select l_dep('e',60);`);
    expect(ask('e', 60)).toBeNull();
    const row = () =>
      now.play(
        `select payout_opens_at is null from cashout_requests where player_id=lu('e') and status='pending';`
      );
    expect(row()).toBe('t');
    now.play(`update cashout_requests set status='approved' where player_id=lu('e');`);
    expect(ask('e', 1)).toBeNull();
    expect(row()).toBe('f');
    expect(
      now.refusal(
        `update cashout_requests set status='approved' where player_id=lu('e') and status='pending';`
      )
    ).toContain('Require Club Owner Or Admin Approval');
  });

  it('one 10x cap across linked accounts, and a shared internet address links nobody', () => {
    now.play(`select l_new('f'); select l_promo('f',10); select l_new('g'); select l_promo('g',10); select l_new('x'); select l_promo('x',10);
      insert into club_invite_promo_offers values(lu('f'),'p1',null,'ip'),(lu('x'),'p2',null,'ip');
      insert into ca_browser_bindings values('browser',lu('f')),('browser',lu('g'));`);
    expect(ask('f', 70)).toBeNull();
    expect(ask('g', 31)).toContain('cashier_promo_only_max_cap');
    expect(ask('g', 30)).toBeNull();
    expect(ask('x', 100)).toBeNull();
    expect(now.play(`select fn_ca_promo_cluster_matches(lu('f'))->'signals';`)).toContain(
      'shared_device'
    );
  });

  it('one 10x cap across clubs: the largest club sets it, all clubs share it', () => {
    now.play(`select l_new('k'); select l_promo('k',10);
      do $$declare cols text; begin
        select string_agg(quote_ident(column_name),',') into cols from information_schema.columns
         where table_name='ca_promo_play_through_grants' and is_generated='NEVER' and column_name not in ('id','club_id','source_ref','source_ledger_id');
        execute format('insert into ca_promo_play_through_grants(club_id,source_ref,source_ledger_id,%s)
          select md5(''club2'')::uuid,''second-club'',gen_random_uuid(),%s from ca_promo_play_through_grants where user_id=lu(''k'')',cols,cols);
      end$$;`);
    expect(now.play(`select cap from fn_ca_promo_cap_state(lu('k'));`)).toBe('100.00');
    expect(ask('k', 60)).toBeNull();
    expect(
      now.refusal(`insert into cashout_requests(id,club_id,player_id,amount,status,created_at)
        values(gen_random_uuid(),md5('club2')::uuid,lu('k'),41,'pending',now());`)
    ).toContain('cashier_promo_only_max_cap');
  });
});
