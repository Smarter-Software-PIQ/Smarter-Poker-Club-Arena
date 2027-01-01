import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PromoStory } from '../helpers/promoStory';

/**
 * EVERY PAYOUT IS CHECKED AGAINST WHAT WAS OWED (2026-12-31). A jackpot share, a
 * Lightning pot or a weekly payment sent to the wrong player, or a cent short,
 * leaves every total right. Each case here is a small book that is correct, one
 * fault planted in it, and the finding that names the fault. The same faults are
 * planted after real payouts on production's schema in
 * scripts/ci/test-payouts-under-load-on-production-schema.py.
 */
const dir = join(__dirname, '../../supabase/migrations');
const file = readdirSync(dir).find((f) =>
  f.endsWith('_every_payout_is_checked_against_what_was_owed.sql')
)!;
const migration = readFileSync(join(dir, file), 'utf8');
const functions = migration.slice(
  migration.indexOf('CREATE OR REPLACE FUNCTION public.fn_ca_jackpot_payout_check'),
  migration.indexOf('DO $sweep$')
);

const WORLD = `
do $$declare r text; begin foreach r in array array['anon','authenticated','service_role'] loop
  if to_regrole(r) is null then execute 'create role '||r; end if; end loop; end$$;
create schema if not exists smarter_private;
create function u(t text) returns uuid language sql immutable as $$select md5(t)::uuid$$;
create table bbj_payouts(id uuid,pool_id uuid,hand_id uuid,table_id uuid,hand_number bigint,winner_user_id uuid,loser_user_id uuid,total_amount numeric,winner_share numeric,loser_share numeric,table_share numeric,table_player_count int,kind text,created_at timestamptz default now());
create table bbj_payout_recipients(payout_id uuid,user_id uuid,amount numeric,created_at timestamptz default now());
create table bbj_unclaimed_shares(payout_id uuid,user_id uuid,amount numeric,created_at timestamptz default now(),paid_at timestamptz);
create table bbj_recipient_reporting_owners(payout_id uuid,user_id uuid,source text);
create table hand_history(id uuid,players jsonb);
create table chip_ledger(id uuid default gen_random_uuid(),from_type text,from_entity_id uuid,to_type text,to_entity_id uuid,amount numeric,category text,club_id uuid,union_id uuid,idempotency_key text,metadata jsonb default '{}',created_at timestamptz default now());
create table clubs(id uuid,owner_id uuid);
create table tables(id uuid,cluster_id uuid);
create table table_seats(id uuid,user_id uuid,stack numeric,left_at timestamptz);
create table lightning_pool_session(id uuid,cluster_id uuid,player_id uuid,anchor_seat_id uuid,entered_at timestamptz,exited_at timestamptz,starting_stack numeric,net_result numeric,ending_stack numeric);
create table accounting_close_certificates(kind text,union_id uuid,period_start timestamptz,period_end timestamptz,value jsonb);
create table accounting_rakeback_period_calculations(id bigint,period_id uuid,rakeback_amount numeric);
create table rakeback_period_payouts(id uuid,rakeback_period_id uuid,club_id uuid,user_id uuid,payout_amount numeric,status text,paid_at timestamptz);
create table smarter_private.weekly_payout_financial_receipts(scope_kind text,scope_id uuid,period_start timestamptz,period_end timestamptz,recorded_at timestamptz);
create table smarter_private.weekly_agent_payout_plans(scope_kind text,scope_id uuid,period_start timestamptz,period_end timestamptz,verified boolean,edges jsonb);

-- A main and a mini jackpot of 100.01, each with two others dealt in; one share is kept for a player without a wallet.
insert into hand_history select u('hand '||k),jsonb_agg(jsonb_build_object('userId',u(p))) from unnest(array['main','mini']) k, unnest(array['lost','won','a','b']) p group by k;
insert into bbj_payouts(id,pool_id,hand_id,table_id,hand_number,winner_user_id,loser_user_id,total_amount,loser_share,winner_share,table_share,table_player_count,kind)
  values(u('main'),u('pool'),u('hand main'),u('t'),1,u('lost'),u('won'),100.01,50.01,25,25,2,'main'),(u('mini'),u('pool'),u('hand mini'),u('t'),2,u('won'),u('lost'),100.01,50.01,25,25,2,'mini');
insert into bbj_payout_recipients(payout_id,user_id,amount) select u(k),u(p),a from unnest(array['main','mini']) k,(values('lost',50.01),('won',25),('a',12.5)) v(p,a);
insert into bbj_payout_recipients(payout_id,user_id,amount) values(u('main'),u('b'),12.5);
insert into bbj_unclaimed_shares(payout_id,user_id,amount) values(u('mini'),u('b'),12.5);
insert into bbj_recipient_reporting_owners select payout_id,user_id,case when user_id=u('a') then 'committed_wallet_credit' else 'committed_seat_credit' end from bbj_payout_recipients;
insert into chip_ledger(from_type,from_entity_id,to_type,to_entity_id,amount,category,idempotency_key)
  select 'table_stack',u('t'),'player_wallet',u('a'),12.5,'bbj_payout','bbj:'||u(k)||':'||u('a') from unnest(array['main','mini']) k
  union all values('bbj_pool',u('pool'),'table_stack',u('t'),100.01,'bbj_payout','bbj_payout:'||u('main')),('bbj_pool',u('pool'),'table_stack',u('t'),100.01,'bbj_payout','bbj_mini:'||u('pool')||':'||u('t')||':2');

-- Two Lightning players still in and one who left; one of them added chips, and one bought in at another game too.
insert into tables values(u('front'),u('game')),(u('elsewhere'),null);
insert into table_seats values(u('s1'),u('p1'),120,null),(u('s2'),u('p2'),130,null);
insert into lightning_pool_session values(u('ps1'),u('game'),u('p1'),u('s1'),now()-interval '1 hour',null,100,20,null),
  (u('ps2'),u('game'),u('p2'),u('s2'),now()-interval '1 hour',null,100,-20,null),(u('ps3'),u('game'),u('p3'),u('s3'),now()-interval '2 hours',now()-interval '1 hour',100,-0.5,99.5);
insert into chip_ledger(from_type,from_entity_id,to_type,to_entity_id,amount,category,created_at)
  values('player_wallet',u('p2'),'table_stack',u('front'),50,'addon',now()-interval '10 minutes'),('player_wallet',u('p1'),'table_stack',u('elsewhere'),500,'buyin',now()-interval '10 minutes');

-- One paid week: a club, its owner, an agent with a commission, and two players.
insert into clubs values(u('club'),u('owner'));
insert into smarter_private.weekly_payout_financial_receipts values('union',u('union'),now()-interval '9 days',now()-interval '2 days',now()-interval '2 days'+interval '3 hours');
insert into accounting_close_certificates select 'earned_plan',scope_id,period_start,period_end,jsonb_build_object('basis_detail',jsonb_build_array(jsonb_build_object('club_id',u('club'),'payout',80),jsonb_build_object('club_id',u('club'),'payout',10.5))) from smarter_private.weekly_payout_financial_receipts;
insert into smarter_private.weekly_agent_payout_plans select 'union',scope_id,period_start,period_end,true,jsonb_build_array(jsonb_build_object('club_id',u('club'),'payer_user',null,'payee_user',u('agent'),'amount',30),
  jsonb_build_object('club_id',u('club'),'payer_user',null,'payee_user',u('owner'),'amount',7)) from smarter_private.weekly_payout_financial_receipts;
insert into accounting_rakeback_period_calculations values(1,u('period 1'),9),(2,u('period 1'),10),(3,u('period 2'),5);
insert into rakeback_period_payouts values(u('pay 1'),u('period 1'),u('club'),u('x'),10,'paid',now()-interval '47 hours'),(u('pay 2'),u('period 2'),u('club'),u('y'),5,'paid',now()-interval '47 hours');
insert into chip_ledger(from_type,from_entity_id,to_type,to_entity_id,amount,category,club_id,union_id,idempotency_key,metadata,created_at)
  select v.ft,u(v.f),v.tt,u(v.t),v.a,v.c,u('club'),u('union'),v.k,v.m||jsonb_build_object('period_end',period_end,'accounting_scope_id',scope_id),period_end+interval '2 hours' from smarter_private.weekly_payout_financial_receipts,
  (values('union_wallet','union','club_treasury','club',90.5,'rakeback','r1','{}'::jsonb),('club_treasury','club','agent_wallet','agent',42,'commission','r2','{"commission_amount":30,"rakeback_funding":12}'),
   ('agent_wallet','agent','player_wallet','x',10,'rakeback','p1',jsonb_build_object('payout_id',u('pay 1'))),('club_treasury','club','player_wallet','y',5,'rakeback','p2',jsonb_build_object('payout_id',u('pay 2')))) v(ft,f,tt,t,a,c,k,m);
`;

let s: PromoStory;
beforeAll(() => {
  s = PromoStory.empty();
  s.play(WORLD + functions);
}, 60_000);
afterAll(() => s?.stop());

const findings = (plant: string) =>
  s
    .play(
      `begin; ${plant}; select coalesce(string_agg(distinct x,' | ' order by x),'nothing') from (
        select problem x from fn_ca_jackpot_payout_check() union all select problem from fn_ca_lightning_stack_check() union all select problem from fn_ca_weekly_payout_check()) f; rollback;`
    )
    .split('\n')
    .at(-1);

const WHOLE = 'the shares paid and kept do not add up to the jackpot';
const SHARE = 'a share is not the one this player was owed';
const WALLET = 'the wallet credits are not the shares recorded';
const CLUB = "a club was not paid what the union's plan owed it";
const AGENT = 'an agent was not paid the commission planned';
const PLAYER = 'a player was not paid the rakeback certified';
const again = (key: string) =>
  `insert into chip_ledger(from_type,from_entity_id,to_type,to_entity_id,amount,category,club_id,union_id,metadata,created_at) select from_type,from_entity_id,to_type,to_entity_id,amount,category,club_id,union_id,metadata,created_at from chip_ledger where idempotency_key=${key}`;
const leg = (set: string, key: string) =>
  `update chip_ledger set ${set} where idempotency_key='${key}'`;

describe('planted errors in jackpots, Lightning stacks and the weekly payout', () => {
  it('says nothing about a book that is right', () => {
    expect(findings('select 1')).toBe('nothing');
  });

  it.each([
    [
      'a jackpot share one cent short',
      `update bbj_payout_recipients set amount=amount-0.01 where user_id=u('won') and payout_id=u('main')`,
      `${SHARE} | ${WHOLE}`,
    ],
    [
      'a jackpot share for somebody not in the hand',
      `update bbj_payout_recipients set user_id=u('z') where user_id=u('b')`,
      'a share went to somebody who was not dealt in',
    ],
    [
      'the two big shares changed over',
      `update bbj_payout_recipients set amount=75.01-amount where user_id in (u('lost'),u('won')) and payout_id=u('mini')`,
      SHARE,
    ],
    ['a jackpot share never paid', `delete from bbj_payout_recipients where user_id=u('b')`, WHOLE],
    ['a jackpot share paid twice', again(`'bbj:'||u('main')||':'||u('a')`), WALLET],
    [
      'a jackpot share in the wrong wallet',
      `update chip_ledger set to_entity_id=u('z') where idempotency_key='bbj:'||u('main')||':'||u('a')`,
      WALLET,
    ],
    [
      'the jackpot bank charged one cent more',
      `update chip_ledger set amount=amount+0.01 where idempotency_key='bbj_payout:'||u('main')`,
      'the jackpot bank was not charged what was paid',
    ],
    [
      'a Lightning pot in the wrong seat',
      `update table_seats set stack=stack+case user_id when u('p1') then -20 else 20 end`,
      'a Lightning stack is not what its hands made it',
    ],
    [
      'a Lightning player who left with one cent less',
      `update lightning_pool_session set ending_stack=ending_stack-0.01 where id=u('ps3')`,
      'a Lightning stack is not what its hands made it',
    ],
    ['a club one cent short', leg('amount=amount-0.01', 'r1'), CLUB],
    ['a club credited twice', again(`'r1'`), CLUB],
    ['a club credited in place of another', leg(`to_entity_id=u('other')`, 'r1'), CLUB],
    ['a commission one cent short', leg('amount=amount-0.01', 'r2'), AGENT],
    ['a commission to another agent', leg(`to_entity_id=u('other')`, 'r2'), AGENT],
    ['a commission sent twice', again(`'r2'`), AGENT],
    ['rakeback one cent over', leg('amount=amount+0.01', 'p1'), PLAYER],
    ['rakeback to another player', leg(`to_entity_id=u('y')`, 'p1'), PLAYER],
    ['rakeback paid twice', again(`'p1'`), PLAYER],
    [
      'rakeback marked paid that never moved',
      `delete from chip_ledger where idempotency_key='p2'`,
      PLAYER,
    ],
    [
      'a payout that is not its certificate',
      `update rakeback_period_payouts set payout_amount=payout_amount+0.01 where id=u('pay 1')`,
      PLAYER,
    ],
  ])('reports %s', (_name, plant, found) => {
    expect(findings(plant)).toBe(found);
  });

  it('is closed to players', () => {
    for (const check of ['jackpot_payout', 'lightning_stack', 'weekly_payout'])
      expect(s.refusal(`set role authenticated; select * from fn_ca_${check}_check()`)).toContain(
        'permission denied'
      );
  });

  it('is read by the hourly conservation sweep', () => {
    for (const check of [
      'jackpot_payout_check(7)',
      'lightning_stack_check(3)',
      'weekly_payout_check(8)',
    ])
      expect(migration.slice(migration.indexOf('DO $sweep$'))).toContain(`fn_ca_${check}`);
  });
});
