/**
 * LAW: A PROMO-ONLY CASHOUT IS PAID FROM THE 15TH, AND NOBODY IS SURPRISED BY A
 * PROMO DEADLINE (2026-12-25).
 *
 * WHY THIS BROKE: the 15th was printed on four screens and in the Terms, but the
 * approval never read it, so it was a label. The same release hid failures of its
 * own sweeps inside a job that still reported success. Every case plays real rows
 * through production's functions; the first shows the old body approving early.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PromoStory } from './helpers/promoStory';

const PAYOUT = '_promo_only_cashouts_are_approved_from_the_15th.sql';
const NOTICES = '_players_and_owners_hear_before_a_promo_deadline.sql';
let old: PromoStory;
let now: PromoStory;

/** What the fixture leaves out: the owner role, incidents, cron and notices. */
const WORLD = `
  create table if not exists clubs(id uuid primary key, name text, owner_id uuid, settings jsonb, union_id uuid);
  create table if not exists notifications(id uuid default gen_random_uuid(), user_id uuid, actor_id uuid, type text, title text,
    message text, link text, action_url text, data jsonb, metadata jsonb, read boolean, created_at timestamptz default clock_timestamp());
  create or replace function fn_notify_display_name(uuid) returns text language sql as $$select 'Player'$$;
  create or replace function fn_club_effective_min_cashout(uuid) returns numeric language sql as 'select 50::numeric';
  create or replace function fn_club_notice_role(uuid,uuid) returns text language sql as $$select 'owner'$$;
  create table if not exists incidents(source text, dedupe text, cause text);
  create or replace function fn_ca_raise_drift_incident(p_source text,p_classification text,p_severity text,p_dedupe_key text,
    p_discrepancy numeric default null,p_expected numeric default null,p_actual numeric default null,p_layer text default null,
    p_entity_type text default null,p_entity_id uuid default null,p_club_id uuid default null,p_union_id uuid default null,
    p_table_id uuid default null,p_tournament_id uuid default null,p_hand_id uuid default null,p_settlement_id text default null,
    p_wallet_ids uuid[] default null,p_transaction_ids uuid[] default null,p_suspected_cause text default null,
    p_ledger_balanced boolean default null,p_metadata jsonb default null) returns uuid language sql as
    $$insert into incidents values(p_source,p_dedupe_key,p_suspected_cause) returning gen_random_uuid()$$;
  create schema if not exists cron;
  create table if not exists cron.job(jobid bigint, jobname text, active boolean);
  create table if not exists cron.job_run_details(jobid bigint, runid bigint, status text, end_time timestamptz);
  insert into cron.job values(1,'promo-principal-product-expiry',true);
  insert into cron.job_run_details values(1,1,'succeeded',now());`;

const request = (who: string, at = 'null') => `
  insert into cashout_requests(id,club_id,player_id,amount,status,created_at)
  values(md5('co-${who}')::uuid,cl(),lu('${who}'),50,'pending',now());
  ${at === 'null' ? '' : `update cashout_requests set payout_opens_at=${at} where id=md5('co-${who}')::uuid;`}`;
const approve = (who: string) =>
  `update cashout_requests set status='approved' where id=md5('co-${who}')::uuid;`;

beforeAll(() => {
  old = PromoStory.start([]);
  now = PromoStory.start([]);
  for (const story of [old, now]) story.play(WORLD);
  now.migrate(PAYOUT);
  now.migrate(NOTICES);
}, 240_000);
afterAll(() => {
  old?.stop();
  now?.stop();
});

describe('the 15th is enforced', () => {
  it('fails on the body it replaces: approved the moment it was asked for', () => {
    old.play(`select l_new('a'); select l_promo('a',100); ${request('a')}`);
    expect(old.refusal(approve('a'))).toBeNull();
  });

  it('the payout date is the next 15th, Chicago time, across months and years', () => {
    for (const [asked, opens] of [
      ['2026-12-24T18:00:00Z', '2027-01-15T06:00:00Z'],
      ['2027-01-15T05:59:00Z', '2027-01-15T06:00:00Z'],
      ['2027-01-15T18:00:00Z', '2027-01-15T06:00:00Z'],
      ['2027-01-16T07:00:00Z', '2027-02-15T06:00:00Z'],
      ['2027-07-02T12:00:00Z', '2027-07-15T05:00:00Z'],
    ])
      expect(
        now.play(`select fn_ca_promo_payout_opens_at('${asked}')='${opens}'::timestamptz;`),
        asked
      ).toBe('t');
  });

  it('a promo-only request is stamped, refused early, and approved once open', () => {
    now.play(`select l_new('b'); select l_promo('b',100); ${request('b')}`);
    expect(
      now.play(
        `select payout_opens_at = fn_ca_promo_payout_opens_at(created_at) from cashout_requests where id=md5('co-b')::uuid;`
      )
    ).toBe('t');
    now.play(`alter table cashout_requests disable trigger trg_ca_promo_cashout_eligibility_guard;
      update cashout_requests set payout_opens_at=now()+interval '2 days' where id=md5('co-b')::uuid;
      alter table cashout_requests enable trigger trg_ca_promo_cashout_eligibility_guard;`);
    expect(now.refusal(approve('b'))).toContain('This Promo Cashout Can Be Approved From');
    now.play(`alter table cashout_requests disable trigger trg_ca_promo_cashout_eligibility_guard;
      update cashout_requests set payout_opens_at=now()-interval '1 minute' where id=md5('co-b')::uuid;
      alter table cashout_requests enable trigger trg_ca_promo_cashout_eligibility_guard;`);
    expect(now.refusal(approve('b'))).toBeNull();
  });

  it('nobody can move the date, and it can be declined at any time', () => {
    now.play(
      `select l_new('c'); select l_promo('c',100); ${request('c', "now()-interval '9 days'")}`
    );
    expect(
      now.play(
        `select payout_opens_at = fn_ca_promo_payout_opens_at(created_at) from cashout_requests where id=md5('co-c')::uuid;`
      )
    ).toBe('t');
    expect(
      now.refusal(`update cashout_requests set status='rejected' where id=md5('co-c')::uuid;`)
    ).toBeNull();
  });

  it("a depositor's request has no payout date", () => {
    now.play(`select l_new('d'); select l_dep('d',200); select l_promo('d',10); ${request('d')}`);
    expect(
      now.play(`select payout_opens_at is null from cashout_requests where id=md5('co-d')::uuid;`)
    ).toBe('t');
    expect(now.refusal(approve('d'))).toBeNull();
  });
});

describe('notices and alarms', () => {
  const notices = (who: string) =>
    now.play(
      `select coalesce(string_agg(title,'|' order by created_at),'') from notifications where user_id=lu('${who}');`
    );

  it('the big-winner alert goes once, then again only when the run doubles', () => {
    now.play(`select l_new('own'); insert into clubs(id,name,owner_id) values(cl(),'Kings',lu('own'))
        on conflict (id) do update set owner_id=excluded.owner_id;
      select l_new('h'); select l_promo('h',20); update club_members set chip_balance=300 where user_id=lu('h');
      select fn_ca_promo_only_heater_scan(25);
      update notifications set created_at=now()-interval '3 days' where type='promo_heater_alert';
      select fn_ca_promo_only_heater_scan(25);`);
    const count = () =>
      now.play(
        `select count(*) from notifications where type='promo_heater_alert' and data->>'player_id'=lu('h')::text;`
      );
    expect(count()).toBe('1');
    now.play(
      `update club_members set chip_balance=599 where user_id=lu('h'); select fn_ca_promo_only_heater_scan(25);`
    );
    expect(count()).toBe('1');
    now.play(
      `update club_members set chip_balance=600 where user_id=lu('h'); select fn_ca_promo_only_heater_scan(25);`
    );
    expect(count()).toBe('2');
  });

  it('warns 7 days and 48 hours before idle winnings go back, once each', () => {
    now.play(`select l_new('i'); select l_promo('i',100); select l_buy('i','small',100);
      select l_hand('i','small',100,80); select l_leave('i','small');
      alter table chip_ledger disable trigger user;
      update chip_ledger set created_at=now()-interval '24 days' where from_entity_id=lu('i') or to_entity_id=lu('i');
      alter table chip_ledger enable trigger user;
      update ca_promo_play_through_grants set cycle_started_at=now()-interval '24 days', granted_at=now()-interval '24 days', expires_at=now()+interval '9 days' where user_id=lu('i');
      update ca_promo_only_policy set profit_inactivity_counts_from=now()-interval '60 days';
      select fn_ca_promo_send_rule_notices(50); select fn_ca_promo_send_rule_notices(50);`);
    expect(notices('i')).toBe('Promo Winnings Go Back In 7 Days');
    now.play(`alter table chip_ledger disable trigger user;
      update chip_ledger set created_at=created_at-interval '5 days' where from_entity_id=lu('i') or to_entity_id=lu('i');
      alter table chip_ledger enable trigger user;
      update ca_promo_play_through_grants set cycle_started_at=cycle_started_at-interval '5 days', granted_at=granted_at-interval '5 days' where user_id=lu('i');
      select fn_ca_promo_send_rule_notices(50); select fn_ca_promo_send_rule_notices(50);`);
    expect(notices('i')).toBe(
      'Promo Winnings Go Back In 7 Days|Promo Winnings Go Back Within 48 Hours'
    );
  });

  it('tells a player once that he can cash out, and never while something is locked', () => {
    now.play(
      `select l_new('j'); select l_promo('j',60); select fn_ca_promo_send_rule_notices(50);`
    );
    expect(notices('j')).toBe('');
    now.play(`select l_fee('j',240); select l_settle('j');
      select fn_ca_promo_send_rule_notices(50); select fn_ca_promo_send_rule_notices(50);`);
    expect(notices('j')).toContain('You Can Cash Out Now');
    expect(notices('j').match(/You Can Cash Out Now/g)).toHaveLength(1);
  });

  it('a failed step and a stopped job each raise an incident', () => {
    now.play(`select fn_ca_promo_step_failed('profit_expiry','23514','boom');`);
    expect(now.play(`select count(*) from incidents where source='promo_job:profit_expiry';`)).toBe(
      '1'
    );
    expect(now.play('select fn_ca_promo_job_watch();')).toBe('t');
    now.play(`update cron.job_run_details set end_time=now()-interval '2 hours';`);
    expect(now.play('select fn_ca_promo_job_watch();')).toBe('f');
    now.play(`delete from cron.job;`);
    expect(now.play('select fn_ca_promo_job_watch();')).toBe('f');
  });
});
