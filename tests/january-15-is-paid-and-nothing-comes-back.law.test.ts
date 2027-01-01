/**
 * LAW: A PROMO CASHOUT WAITS FOR THE OWNER, AND A PLAYED PROMO NEVER GOES BACK (2026-12-27).
 *
 * WHY THIS BROKE: the 15th was added to a cashier built for requests an agent approves within
 * hours. The jobs that chase and cancel late requests were moved to count from the 15th, and
 * nobody walked the days after it: left for three days the request would have been sent back and
 * the player told to wait a month, his agent would have been told at 3 AM to pay something only
 * the owner can pay, and an owner who is also the agent would have been told nothing at all. No
 * test failed, because every test stopped at the approval. The last chip broke the same way: "a
 * promo he played never expires" was applied to the clocks and not to the clean-up beside them.
 *
 * This plays January 15 and the days after it on production's own functions.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newestFunction, promoRulesToday } from './helpers/promoRulesToday';
import type { PromoStory } from './helpers/promoStory';

const RULE = '_promo_cashouts_wait_for_the_owner_and_the_last_chip_stays.sql';
const OLD = '20261227201943';
let s: PromoStory;

const PAYOUT_ALERT_TABLES = `
  create table if not exists club_payout_alert_settings(club_id uuid primary key, overdue_threshold_hours int,
    followup_threshold_hours int, notify_admins boolean, auto_escalate_hours int, quiet_hours_start int,
    quiet_hours_end int, quiet_hours_tz text, quiet_hours_backup_role text);
  create table if not exists cashout_prebreach_agent_warnings(cashout_id uuid primary key, club_id uuid, agent_id uuid,
    player_id uuid, threshold_hours int, warned_at timestamptz, notification_id uuid);
  create table if not exists cashout_overdue_alert_deliveries(cashout_id uuid, recipient_id uuid, stage text, club_id uuid,
    notification_id uuid, threshold_hours int, notified_at timestamptz, primary key(cashout_id, recipient_id, stage));
  create table if not exists cashout_overdue_owner_notifications(cashout_id uuid primary key, club_id uuid, owner_id uuid,
    assigned_agent_id uuid, player_id uuid, notification_id uuid, threshold_hours int, notified_at timestamptz);
  create table if not exists club_notice_board(id uuid, club_id uuid, author_id uuid, content text, mentions uuid[],
    scheduled_for timestamptz, mentions_dispatched_at timestamptz, is_deleted boolean, updated_at timestamptz);
  alter table profiles add column if not exists status text;
  create or replace function fn_ca_chip_dump_alert_drain(integer) returns integer language sql as 'select 0';`;

/** The held chips carry the same clock as the request they belong to. */
const ESCROW_CLOCK = `update chip_escrow e set locked_at=r.created_at from
  cashout_requests r where r.id=e.cashout_request_id and e.released_at is null;`;

/** A request as it stands on the morning it matters: asked for long ago, open since `opens`. */
const waiting = (who: string, opens: string, agent = 'rep') => `
  alter table cashout_requests disable trigger trg_ca_promo_cashout_eligibility_guard;
  update cashout_requests set created_at=now()-interval '20 days', payout_opens_at=${opens}, agent_id=lu('${agent}')
   where player_id=lu('${who}') and status='pending';
  ${ESCROW_CLOCK}
  alter table cashout_requests enable trigger trg_ca_promo_cashout_eligibility_guard;`;
const pending = (who: string) =>
  s.play(
    `select count(*) from cashout_requests where player_id=lu('${who}') and status='pending';`
  );
const titles = (who: string, type = '%') =>
  s
    .play(
      `select title from notifications where user_id=lu('${who}') and type like '${type}' order by created_at, title;`
    )
    .split('\n')
    .filter(Boolean);
/** The service, not the person who asked last. */
const lateJobs = `select set_config('lab.me','',false); select fn_expire_stale_cashouts(72); select fn_ca_expire_club_stale_cashouts(100);
  select fn_notify_overdue_cashouts(4,200);`;
/** The notices job, on a clock that reads this moment. */
const noticesAt = (at: string) => {
  const body = newestFunction('public.fn_ca_promo_send_rule_notices');
  const clock = 'v_now timestamptz := clock_timestamp();';
  expect(body.split(clock)).toHaveLength(2);
  // The weekly report otherwise defaults to the runner's clock. A real Monday
  // then puts a weekly report in the owner's simulated Wednesday inbox.
  const weekly = 'fn_ca_promo_send_weekly_reports(5)';
  expect(body.split(weekly)).toHaveLength(2);
  s.play(
    body
      .replace(clock, `v_now timestamptz := '${at}'::timestamptz;`)
      .replace(weekly, 'fn_ca_promo_send_weekly_reports(5, v_now)')
  );
  s.play('select fn_ca_promo_send_rule_notices(50); select fn_ca_promo_send_rule_notices(50);');
  s.play(body);
};
const asFree = (
  who: string,
  chips: number
) => `select l_new('${who}'); select l_promo('${who}',${chips});
  select l_fee('${who}',${chips * 4}); select l_settle('${who}'); update club_members set agent_id=lu('rep') where user_id=lu('${who}');
  select d_ask('${who}',${chips});`;

beforeAll(() => {
  s = promoRulesToday();
  s.play(`${PAYOUT_ALERT_TABLES}
    select l_new('boss'); select l_new('rep'); select l_new('second');
    update clubs set owner_id=lu('boss'), name='Kings' where id=cl();
    update club_members set role='agent' where user_id=lu('rep');
    update club_members set role='co_owner' where user_id=lu('second');`);
}, 240_000);
afterAll(() => s?.stop());

describe('what would have happened', () => {
  it('three days late, the request was sent back and the agent was told to pay it', () => {
    s.play(asFree('before', 60) + waiting('before', `now()-interval '210 minutes'`) + lateJobs);
    expect(titles('rep', 'cashout_prebreach_warning')).toHaveLength(1);
    s.play(waiting('before', `now()-interval '4 days'`) + lateJobs);
    expect(pending('before')).toBe('0');
    expect(s.wallet('before').wallet).toBe(60);
  });

  it('the last chip of a promo he had played went back to the fund', () => {
    s.play(`select l_new('was'); select l_promo('was',50); select l_buy('was','small',50);
      select l_hand('was','small',49.5,-49.5); select l_leave('was','small');
      select l_older(2); select fn_ca_promo_expire_principal(100);`);
    expect(s.wallet('was').wallet).toBe(0);
  });
});

describe('January 15, on the rules that replace them', () => {
  beforeAll(() => {
    s.play('delete from notifications;');
    s.migrate(RULE);
    // Install the reader used by today's notices without changing this fixture's
    // December 27 cashier, whose historical transitions are under test here.
    s.play(newestFunction('public.fn_ca_promo_cashout_block'));
    s.play(newestFunction('smarter_private.member_promo_status'));
    s.migrate('_notify_members_once_per_promo_status_milestone_on_fee_snapsh.sql');
  });

  it('a request nobody approved is still there a month later, and its chips are still held', () => {
    s.play(asFree('ann', 60) + waiting('ann', `now()-interval '30 days'`) + lateJobs);
    expect(pending('ann')).toBe('1');
    expect(titles('rep')).toEqual([]);
    expect(titles('boss', 'cashout_%')).toEqual([]);
  });

  it('an ordinary late cashout is still chased and still expires', () => {
    s.play(`select l_new('dan'); select l_dep('dan',200); update club_members set agent_id=lu('rep') where user_id=lu('dan');
      select d_ask('dan',60); update cashout_requests set created_at=now()-interval '5 hours', agent_id=lu('rep') where player_id=lu('dan'); ${ESCROW_CLOCK}
      select set_config('lab.me','',false); select fn_notify_overdue_cashouts(4,200);`);
    expect(titles('boss', 'cashout_overdue')).toHaveLength(1);
    s.play(`update cashout_requests set created_at=now()-interval '4 days' where player_id=lu('dan'); ${ESCROW_CLOCK}
      select fn_expire_stale_cashouts(72);`);
    expect(pending('dan')).toBe('0');
    s.play('delete from notifications;');
  });

  it('the owner and co-owner hear the day before, on the day, and every day until it is done', () => {
    s.play(waiting('ann', `'2027-01-15T06:00:00Z'`, 'boss'));
    noticesAt('2027-01-13T18:00:00Z');
    noticesAt('2027-01-15T09:00:00Z');
    expect(titles('boss')).toEqual([]);
    for (const day of ['14', '15', '16', '17']) noticesAt(`2027-01-${day}T15:30:00Z`);
    const said = [
      'Promo Cashouts Are Due Tomorrow',
      'Promo Cashouts Are Due Today',
      'Promo Cashouts Still Need Your Approval',
      'Promo Cashouts Still Need Your Approval',
    ];
    expect(titles('boss')).toEqual(said);
    expect(titles('second')).toEqual(said);
    expect(titles('rep')).toEqual([]);
    expect(
      s.play(
        `select message from notifications where user_id=lu('boss') order by created_at desc limit 1;`
      )
    ).toBe('1 Promo Cashout Totaling 60.00 Chips In Kings Has Waited Since January 15.');
  });

  it('the owner sees it coming: who asked, who could, and what they paid in fees', () => {
    s.play(`select l_new('could'); select l_promo('could',80); select l_fee('could',320); select l_settle('could');
      select l_new('short'); select l_promo('short',30); select l_fee('short',120); select l_settle('short');
      select l_new('locked'); select l_promo('locked',90);
      select l_new('owns'); select l_dep('owns',300);
      insert into ca_club_rake_daily_user(club_id,user_id,day,rake_cents) values(cl(),lu('could'),current_date,32000);`);
    const read = (who: string) =>
      JSON.parse(s.play(`select d_as('${who}'); select fn_ca_promo_payout_forecast(cl());`).trim());
    expect(read('could')).toMatchObject({ ok: false, reason: 'not_authorized' });
    const seen = read('boss');
    expect(seen).toMatchObject({ ok: true, asked_count: 1, asked_total: 60, fees_paid: 320 });
    expect(
      seen.players.map((p: { player_name: string; amount: number; asked: boolean }) => [
        p.player_name,
        p.amount,
        p.asked,
      ])
    ).toEqual([
      ['ann', 60, true],
      ['could', 80, false],
      ['before', 60, false],
    ]);
    expect(seen).toMatchObject({ could_count: 2, could_total: 140 });
  });

  it('the owner approves it late, it is paid once, and the reminders stop', () => {
    s.play(waiting('ann', `now()-interval '2 days'`));
    expect(s.refusal(`select d_decide('rep','ann','approval');`)).toContain(
      'Require Club Owner Or Admin Approval'
    );
    expect(s.refusal(`select d_decide('boss','ann','approval');`)).toBeNull();
    expect(s.refusal(`select d_decide('boss','ann','approval');`)).not.toBeNull();
    s.play('delete from notifications;');
    // January 18 is a Monday. Give the club a qualifying Sunday grant so
    // only the real weekly report arrives, once, even after two job calls.
    s.play(`update ca_promo_play_through_grants
      set granted_at='2027-01-17 12:00 America/Chicago',
          cycle_started_at='2027-01-17 12:00 America/Chicago'
      where user_id=lu('locked') and club_id=cl();`);
    noticesAt('2027-01-18T15:30:00Z');
    expect(titles('boss', 'promo_payout_due')).toEqual([]);
    expect(titles('boss')).toEqual(['Your Weekly Promo Report']);
  });
});

describe('the last chip', () => {
  const loseTo = (who: string, given: number, left: number) => `
    select l_new('${who}'); select l_promo('${who}',${given}); select l_buy('${who}','small',${given});
    select l_hand('${who}','small',${given - left},-${given - left}); select l_leave('${who}','small');`;
  const job = 'select l_older(2); select fn_ca_promo_expire_principal(100);';

  it('is his, he can cash it out, and the fees are no longer owed', () => {
    s.play(loseTo('kim', 50, 0.5) + job);
    expect(s.wallet('kim')).toMatchObject({ wallet: 0.5, promo: 0, cashable: 0.5, owed: 0 });
    expect(
      s.play(
        `select count(*) from ca_promo_principal_return_receipts r join ca_promo_play_through_grants g on g.id=r.grant_id where g.user_id=lu('kim');`
      )
    ).toBe('0');
  });

  it('more than a chip, a promo he still mostly has, and chips at a table are left alone', () => {
    s.play(
      loseTo('lee', 50, 1.5) +
        loseTo('max', 1, 0.6) +
        `select l_new('nia'); select l_promo('nia',50); select l_buy('nia','small',50); select l_hand('nia','small',49.5,-49.5);` +
        job
    );
    expect(s.wallet('lee')).toMatchObject({ wallet: 1.5, promo: 1.5, owed: 200 });
    expect(s.wallet('max')).toMatchObject({ wallet: 0.6, promo: 0.6 });
    s.play(`select l_leave('nia','small');`);
    expect(s.wallet('nia').promo).toBe(0.5);
  });

  it('a refund of the entry that spent the promo is still held to its fees', () => {
    s.play(`select l_new('oli'); select l_promo('oli',50); select l_enter('oli','late',49.5,4.5);
      select l_start('late'); select l_bust('oli','late'); ${job}`);
    expect(s.wallet('oli')).toMatchObject({ wallet: 0.5, promo: 0, cashable: 0.5 });
    s.play(`select l_refund('oli','late');`);
    expect(s.wallet('oli')).toMatchObject({ wallet: 50, promo: 49.5, cashable: 0.5, owed: 198 });
  });

  it('chips nobody played still go back after 7 days', () => {
    s.play(`update ca_promo_only_policy set promo_unplayed_counts_from=now()-interval '30 days';
      select l_new('pat'); select l_promo('pat',25);
      update ca_promo_play_through_grants set granted_at=now()-interval '8 days', cycle_started_at=now()-interval '8 days' where user_id=lu('pat');
      select fn_ca_promo_expire_principal(100);`);
    expect(s.wallet('pat').wallet).toBe(0);
  });

  it('no step of the job failed on the way', () => {
    expect(
      s.play(`select coalesce(string_agg(source||': '||cause, E'\\n'),'') from incidents;`)
    ).toBe('');
  });
});

it('nothing that chases or cancels late cashouts reads a promo payout date', () => {
  for (const name of [
    'fn_expire_stale_cashouts',
    'fn_ca_expire_club_stale_cashouts',
    'fn_notify_overdue_cashouts',
  ]) {
    const code = newestFunction(`public.${name}`).replace(/--[^\n]*/g, '');
    const uses = code.match(/payout_opens_at[^\n]*/g) ?? [];
    expect(uses.length, name).toBeGreaterThan(0);
    for (const use of uses) expect(use, name).toMatch(/^payout_opens_at IS NULL/);
  }
  expect(newestFunction('public.fn_expire_stale_cashouts', OLD)).toContain('GREATEST');
});

it('the rule numbers the pages read are the ones in force', () => {
  expect(JSON.parse(s.play('select fn_ca_promo_rules();'))).toEqual({
    fee_times: 4,
    limit_times: 100,
    limit_ends_at_deposit: 100,
    depositor_at: 25,
    account_age_days: 14,
    payout_day: 15,
    unplayed_days: 7,
    idle_winnings_days: 30,
  });
});
