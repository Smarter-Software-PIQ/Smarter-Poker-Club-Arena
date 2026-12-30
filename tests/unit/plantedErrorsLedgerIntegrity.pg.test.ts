import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MoneyBook } from '../helpers/plantedMoneyErrors';

/** Yesterday's journal, chained and attested, and the balances it explains. */
const CLEAN = `
create schema cron;
create table cron.job(jobid bigint, jobname text, schedule text, command text, active boolean default true);
insert into cron.job values(7,'ca-ledger-chain-verify-daily','35 4 * * *',$c$ SELECT CASE WHEN pg_try_advisory_lock(hashtext('ca-ledger-chain-verify')) THEN (SELECT checked FROM public.fn_ca_verify_ledger_chain(100000)) ELSE -1 END; $c$);
create function cron.alter_job(job_id bigint, schedule text default null, command text default null, database text default null, username text default null, active boolean default null) returns void language sql as $$
  update cron.job j set command=coalesce($3,j.command),schedule=coalesce($2,j.schedule) where jobid=$1$$;
create function chain() returns trigger language plpgsql as $$begin
  new.chain_seq:=nextval('chip_ledger_chain_seq');
  new.row_hash:=encode(extensions.digest('v1'||'|'||new.chain_seq||'|'||coalesce(new.epoch_id::text,'')||'|'||new.amount
    ||'|'||new.from_type||':'||coalesce(new.from_entity_id::text,'')||'|'||new.to_type||':'||coalesce(new.to_entity_id::text,'')
    ||'|'||new.category||'|'||coalesce(new.idempotency_key,'')||'|'||coalesce(new.correlation_id::text,'')||'|'||new.created_at,'sha256'),'hex');
  return new; end$$;
create trigger chain before insert on chip_ledger for each row execute function chain();
insert into ca_treasury_baseline select id,1000,now()-interval '3 days' from clubs;
insert into chip_ledger(from_type,from_entity_id,to_type,to_entity_id,amount,category,created_at,idempotency_key)
  select 'club_treasury',u('club'),'player_wallet',u('player '||n),10,'transfer',current_date-interval '20 hours',n::text from generate_series(1,5) n;
update clubs set chip_treasury=case id when u('club') then 950 else 1000 end;
insert into club_members select u('club'),u('player '||n),10 from generate_series(1,5) n;
insert into ca_frozen_pool_baseline values('public.wallets',0);
insert into insurance_transactions values('union',u('union'),12,2);
update union_wallets set insurance_wallet=10;
insert into ca_promo_play_through_grants values(u('grant'),u('club'),u('player 1'),25,null);
insert into ca_promo_principal_custody values(u('grant'),20),(u('grant'),5);
insert into cashout_requests values(u('open'),'pending'),(u('done'),'approved');
insert into chip_escrow values(u('e1'),u('player 1'),5,u('open'),u('club'),null),(u('e2'),u('player 2'),5,u('done'),u('club'),now());
insert into chip_transactions values(u('send'),u('agent'),50,u('club'),'agent_wallet_send','{"claimed_back":20}');
select fn_ca_ledger_day_manifest(current_date-1);`;
const CHAIN = `(select to_jsonb(c) from fn_ca_verify_ledger_chain(100) c)`;
const DAYS = 'fn_ca_ledger_day_manifest_verify_all(60000)';
const FOUND = `coalesce((select jsonb_object_agg(entity_type,severity) from ledger_reconcile_log where severity<>'ok'),'{}')`;
const RECONCILE = 'select * from reconcile_ledger_nightly()';
const leg = `idempotency_key='3'`;

describe('planted errors in the journal itself', () => {
  let book: MoneyBook;
  beforeAll(() => {
    book = MoneyBook.open(CLEAN, ['_the_nightly_chain_check_covers_the_whole_day.sql']);
  }, 90_000);
  afterAll(() => book?.close());

  it('says nothing about a journal nobody touched', () => {
    expect(book.read(CHAIN)).toEqual({ checked: 5, breaks: 0, first_break_seq: null });
    expect(book.read(DAYS)).toMatchObject({ checked: 1, drifted: 0 });
    expect(book.read(FOUND, RECONCILE)).toEqual({});
  });

  it.each([
    ['one cent changed', `update chip_ledger set amount=10.01 where ${leg}`],
    [
      'a credit moved to another player',
      `update chip_ledger set to_entity_id=u('mallory') where ${leg}`,
    ],
    ['a category rewritten', `update chip_ledger set category='refund' where ${leg}`],
    [
      'a posting moved to another time',
      `update chip_ledger set created_at=created_at+interval '1 minute' where ${leg}`,
    ],
  ])('the chain check and the day attestation both report %s', (_name, plant) => {
    expect(book.read(CHAIN, plant)).toMatchObject({ breaks: 1, first_break_seq: 3 });
    expect(book.read(DAYS, plant)).toMatchObject({ drifted: 1 });
    expect(
      book.read(
        `(select count(*) from raised where severity='critical')`,
        `${plant}; select ${CHAIN}`
      )
    ).toBe(1);
  });

  it.each([
    ['a missing row', `delete from chip_ledger where ${leg}`],
    [
      'a duplicated row',
      `insert into chip_ledger(from_type,from_entity_id,to_type,to_entity_id,amount,category,created_at,idempotency_key) select from_type,from_entity_id,to_type,to_entity_id,amount,category,created_at,idempotency_key from chip_ledger where ${leg}`,
    ],
    [
      'a row posted into a day already closed',
      `insert into chip_ledger(from_type,to_type,amount,category,created_at) values('system_mint','player_wallet',1,'mint',current_date-interval '1 hour')`,
    ],
  ])('the day attestation reports %s', (_name, plant) => {
    expect(book.read(DAYS, plant)).toMatchObject({ drifted: 1 });
  });

  it('checks every row of a day longer than 100,000 rows', () => {
    const day = `insert into chip_ledger(from_type,to_type,amount,category,created_at) select 'player_wallet','table_stack',1,'buy_in',now()-interval '1 hour' from generate_series(1,100010);
      update chip_ledger set amount=2 where chain_seq=(select min(chain_seq) from chip_ledger where category='buy_in');`;
    // what the job used to ask for reads past the altered row
    expect(
      book.read(`(select to_jsonb(c) from fn_ca_verify_ledger_chain(100000) c)`, day)
    ).toMatchObject({
      breaks: 0,
    });
    const job = book.play(`select command from cron.job where jobid=7`);
    expect(
      book.read(
        `(select count(*) from raised where source='fn_ca_verify_ledger_chain')`,
        `${day} ${job}`
      )
    ).toBe(1);
  }, 60_000);

  it.each<[string, string, string, string]>([
    [
      'a treasury one cent out',
      `update clubs set chip_treasury=950.01 where id=u('club')`,
      'club_treasury',
      'warn',
    ],
    [
      'a treasury payment with no journal row',
      `update clubs set chip_treasury=940 where id=u('club')`,
      'club_treasury',
      'critical',
    ],
    [
      'a treasury payment journaled twice',
      `insert into chip_ledger(from_type,from_entity_id,to_type,to_entity_id,amount,category) values('club_treasury',u('club'),'player_wallet',u('player 1'),10,'transfer')`,
      'club_treasury',
      'critical',
    ],
    [
      'an insurance bank one cent out',
      'update union_wallets set insurance_wallet=9.99',
      'insurance_bank',
      'warn',
    ],
    [
      'an insurance premium never banked',
      'update union_wallets set insurance_wallet=0',
      'insurance_bank',
      'critical',
    ],
    [
      'promo chips one cent out of custody',
      'update ca_promo_principal_custody set amount=4.99 where amount=5',
      'promo_principal_custody',
      'critical',
    ],
    [
      'a returned cash out still held',
      `update cashout_requests set status='cancelled' where id=u('open')`,
      'cashout_escrow_stuck',
      'critical',
    ],
    [
      'a send claimed back for more than it was',
      `update chip_transactions set metadata='{"claimed_back":50.01}'`,
      'over_claimed_send',
      'critical',
    ],
    [
      'a wallet below zero',
      `update club_members set chip_balance=-0.01 where user_id=u('player 1')`,
      'negative_balance',
      'critical',
    ],
    [
      'a retired wallet that moved',
      `insert into wallets values(u('w'),0.01,0,'2026-01-01')`,
      'frozen_wallets_pool',
      'critical',
    ],
  ])('the six-hourly reconciliation reports %s', (_name, plant, entity, severity) => {
    expect(book.read(FOUND, `${plant}; ${RECONCILE}`)).toEqual({ [entity]: severity });
  });
});
