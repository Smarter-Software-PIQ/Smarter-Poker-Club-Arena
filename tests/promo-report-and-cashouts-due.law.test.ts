/**
 * LAW: OWNERS SEE WHAT A PROMO COST AND WHAT IS DUE (2026-12-25).
 *
 * WHY IT IS A LAW: the old report counted chips given and nothing that came back,
 * and nobody could list the cashouts due on the 15th. Every figure is played
 * through the real SQL on a scratch PostgreSQL.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PROMO_EVENTS,
  PROMO_NEIGHBOURS,
  PROMO_RULES,
  PROMO_WORLD,
} from './helpers/promoRulesInForce';
import { PromoStory } from './helpers/promoStory';

const WORLD = `
  create table if not exists union_clubs(union_id uuid, club_id uuid);
  alter table ca_club_rake_daily_user add column if not exists day date;
  create or replace function fn_ca_is_club_staff(uuid, uuid) returns boolean language sql as $$select $2 = lu('own')$$;
  create or replace function fn_is_union_operator(uuid, uuid) returns boolean language sql as 'select false';
  select l_new('own'); update clubs set name='Kings', owner_id=lu('own') where id=cl();`;

describe('the figures', () => {
  let story: PromoStory;
  beforeAll(() => {
    story = PromoStory.start(PROMO_RULES, PROMO_NEIGHBOURS);
    story.play(PROMO_EVENTS + PROMO_WORLD + WORLD);
    for (const step of [
      '_promo_only_cashouts_are_approved_from_the_15th.sql',
      '_players_and_owners_hear_before_a_promo_deadline.sql',
      '_one_person_has_one_promo_limit.sql',
      '_owners_see_what_promos_cost_and_what_is_due.sql',
    ])
      story.migrate(step);
    story.play(`
      select l_new('a'); select l_promo('a',100); select pg_sleep(0.01); select l_dep('a',40);
      select l_new('b'); select l_dep('b',40); select pg_sleep(0.01); select l_promo('b',30);
      select l_new('c'); select l_promo('c',20); select pg_sleep(0.01); select l_dep('c',30);
      alter table chip_ledger disable trigger user;
      update club_members set chip_balance=chip_balance-30 where user_id=lu('c');
      select l_led('c','player_wallet',lu('c'),'agent_wallet',lu('agent'),'club_bank_claim',30);
      select l_led('c','player_wallet',lu('c'),'union_wallet',cl(),'reversal',5);
      alter table chip_ledger enable trigger user;
      select l_new('hrs'); select l_promo('hrs',999); select l_dep('hrs',5); update profiles set is_horse=true where id=lu('hrs');
      insert into ca_club_rake_daily_user(club_id,day,user_id,rake_cents) values(cl(),current_date,lu('a'),1234),(cl(),current_date,lu('hrs'),99999),(cl(),current_date,lu('own'),500);`);
  }, 240_000);
  afterAll(() => story?.stop());

  const as = (who: string, sql: string) => {
    const out = story
      .play(`select set_config('lab.me',lu('${who}')::text,false); ${sql}`)
      .split('\n');
    return JSON.parse(out[out.length - 1]);
  };

  it('count humans only; a deposit before the promo or one taken back converts nobody', () => {
    const report = as('own', `select fn_ca_promo_roi_summary('club',cl(),7);`);
    expect(report).toMatchObject({
      ok: true,
      total_granted: 150,
      promo_given: 150,
      promo_players: 3,
      fees_paid: 12.34,
      returned_to_fund: 5,
      promo_cashed_out: 0,
      became_depositors: 1,
    });
    expect(report.buckets).toHaveLength(6);
  });

  it('refuse anyone who does not run the club', () => {
    for (const read of ['fn_ca_promo_cashouts_due(cl())', `fn_ca_promo_roi_summary('club',cl(),7)`])
      expect(as('a', `select ${read};`)).toMatchObject({ ok: false, reason: 'not_authorized' });
  });

  it('list every promo request with its date, its total and its linked accounts', () => {
    story.play(`insert into ca_browser_bindings values('one',lu('c')),('one',lu('a'));
      insert into cashout_requests(id,club_id,player_id,amount,status,created_at) values
        (md5('due')::uuid,cl(),lu('c'),60,'pending',now()),(md5('own')::uuid,cl(),lu('b'),40,'pending',now());`);
    const due = as('own', 'select fn_ca_promo_cashouts_due(cl());');
    expect(due).toMatchObject({ ok: true, count: 1, total: 60 });
    expect(due.requests[0].linked_signals).toEqual(['shared_device']);
    expect(Date.parse(due.requests[0].payout_opens_at)).not.toBeNaN();
    story.play(`alter table cashout_requests disable trigger trg_ca_promo_cashout_eligibility_guard;
      update cashout_requests set status='approved' where id=md5('due')::uuid;
      alter table cashout_requests enable trigger trg_ca_promo_cashout_eligibility_guard;`);
    expect(as('own', `select fn_ca_promo_roi_summary('club',cl(),7);`).promo_cashed_out).toBe(60);
  });

  it('go to the owner once a week, Mondays from 9 AM Chicago', () => {
    // A grant made early Monday is already over seven days old at 9:01
    // the following Monday. Give this scratch scenario its own Sunday and
    // Monday, then roll back so the other reports keep their original dates.
    const [early, sent, repeat, tuesday, message] = story
      .play(
        `
      begin;
      update ca_promo_play_through_grants
         set cycle_started_at = '2026-12-27 12:00 America/Chicago',
             granted_at = '2026-12-27 12:00 America/Chicago',
             expires_at = '2027-01-26 12:00 America/Chicago'
       where club_id=cl();
      update ca_club_rake_daily_user set day = date '2026-12-27' where club_id=cl();
      select fn_ca_promo_send_weekly_reports(5, '2026-12-28 08:59 America/Chicago');
      select fn_ca_promo_send_weekly_reports(5, '2026-12-28 09:01 America/Chicago');
      select fn_ca_promo_send_weekly_reports(5, '2026-12-28 09:16 America/Chicago');
      select fn_ca_promo_send_weekly_reports(5, '2026-12-29 09:00 America/Chicago');
      select message from notifications where user_id=lu('own') and type='promo_weekly_report';
      rollback;
    `
      )
      .split('\n');
    expect(early).toBe('0');
    expect(sent).toBe('1');
    expect(repeat).toBe('0');
    expect(tuesday).toBe('0');
    expect(message).toMatch(
      /^Kings Last 7 Days: 150\.00 Promo Chips To 3 Players\. Fees They Paid: 12\.34\./
    );
    expect(message).not.toMatch(/human|horse/i);
    const job = story.play(
      `select prosrc from pg_proc where oid='public.fn_ca_promo_send_rule_notices(integer)'::regprocedure;`
    );
    expect(job).toContain('fn_ca_promo_send_weekly_reports(5)');
  });

  it('asks the depositor rule only about players with a first deposit, never the whole club', () => {
    // On the largest club that question for all 293 players took 5.6 s from cold.
    story.play(
      Array.from(
        { length: 12 },
        (_, i) => `select l_new('w${i}'); select l_promo('w${i}',5);`
      ).join('')
    );
    const calls = () =>
      Number(
        story.play(`select coalesce(sum(calls),0) from pg_stat_user_functions
          where funcname='fn_ca_is_promo_only_player';`)
      );
    const before = calls();
    const depositors = story.play(`set track_functions='all';
      select (fn_ca_promo_report_figures(array[cl()], now()-interval '7 days')->>'became_depositors');`);
    expect(Number(depositors)).toBeGreaterThan(0);
    expect(calls() - before).toBeGreaterThan(0);
    expect(calls() - before).toBeLessThan(6);
  });
});
