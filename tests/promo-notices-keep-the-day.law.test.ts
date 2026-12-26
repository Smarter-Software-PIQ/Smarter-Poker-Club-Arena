/**
 * LAW: A PROMO MESSAGE NEVER RINGS AT NIGHT, AND A CASH-OUT MESSAGE NAMES ITS DATE (2026-12-26).
 *
 * WHY THIS BROKE: the job runs every 15 minutes, and only its owner parts read the clock. "You Can
 * Cash Out Now" went out the minute an account turned 14 days old, at 3 AM as easily as at noon,
 * and said "Now" for chips that are paid from the 15th.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';
import {
  installWhole4x,
  PROMO_EVENTS,
  PROMO_NEIGHBOURS,
  PROMO_RULES,
  PROMO_WORLD,
} from './helpers/promoRulesInForce';
import { PromoStory } from './helpers/promoStory';

const RULE = '_promo_notices_keep_the_day_and_name_the_payout_date.sql';
const BEFORE = [
  '_promo_only_cashouts_are_approved_from_the_15th.sql',
  '_players_and_owners_hear_before_a_promo_deadline.sql',
  '_one_person_has_one_promo_limit.sql',
  '_a_deposit_cashed_out_unplayed_is_no_deposit.sql',
  '_owners_see_what_promos_cost_and_what_is_due.sql',
  '_every_step_of_the_promo_job_reports_its_own_failure.sql',
  '_a_deposit_keeps_the_promo_rules_and_100_ends_the_ten_times_l.sql',
];
const WORLD = `
  create table if not exists union_clubs(union_id uuid, club_id uuid);
  alter table ca_club_rake_daily_user add column if not exists day date;
  create or replace function fn_is_union_operator(uuid, uuid) returns boolean language sql as 'select false';
  create table if not exists ca_hand_transfers(hand_id uuid default gen_random_uuid(), winner_id uuid, loser_id uuid,
    amount numeric, played_at timestamptz, club_id uuid, table_id uuid);
  create table if not exists responsible_gaming_limits(user_id uuid primary key, self_excluded_until timestamptz, cooling_off_until timestamptz);
  create table if not exists anti_cheat_exemptions(player_id uuid, flag_type text);
  alter table ca_browser_bindings add column if not exists last_seen timestamptz default now();
  create or replace function fn_anti_cheat_is_staff(uuid) returns boolean language sql as $$select $1=lu('admin')$$;
  create or replace function fn_notify_display_name(uuid) returns text language sql as $$select username from profiles where id=$1$$;
  create or replace function l_played(l text, ago interval) returns void language sql as
    $$insert into ca_hand_transfers(winner_id,loser_id,amount,played_at) values(lu(l),lu('someone'),1,now()-ago)$$;`;
/** Production's promo job of December 25, with the agents' follow-up step and its notice kind. */
const FOLLOW = migrationCorpus().find((m) =>
  m.name.endsWith('_each_agent_sees_which_promo_players_to_follow_up_with_today.sql')
);
const FOLLOW_UP = `
  alter table ca_promo_rule_notices drop constraint ca_promo_rule_notices_kind_check;
  alter table ca_promo_rule_notices add constraint ca_promo_rule_notices_kind_check
    check (kind in ('idle_7d','idle_48h','can_cash_out','payout_due','weekly_report','follow_up'));
  create or replace function fn_ca_promo_send_follow_up_notices(p_limit integer default 1) returns integer language sql as 'select 0';
  ${/CREATE OR REPLACE FUNCTION public\.fn_ca_promo_expire_principal\([\s\S]*?AS (\$\w*\$)[\s\S]*?\1;/.exec(FOLLOW?.sql ?? '')?.[0] ?? "do $$begin raise exception 'the follow-up job is missing'; end$$;"}`;
let now: PromoStory;
let inForce = '';

/** The job as it stands, on a Chicago clock that reads the given hour. */
const jobAt = (hour: number) => {
  const clock = "v_now AT TIME ZONE 'America/Chicago';";
  expect(inForce.split(clock)).toHaveLength(2);
  now.play(
    inForce.replace(
      clock,
      `date_trunc('day', v_now AT TIME ZONE 'America/Chicago') + interval '${hour} hours 5 minutes';`
    ) + ';'
  );
  return now.play('select fn_ca_promo_send_rule_notices(50);');
};
const told = (who: string) =>
  now
    .play(`select title from notifications where user_id=lu('${who}') order by created_at, title;`)
    .split('\n')
    .filter(Boolean);
const said = (who: string) =>
  now.play(
    `select message from notifications where user_id=lu('${who}') and title='You Can Cash Out Now';`
  );
const met = (who: string, deposit = 0) =>
  now.play(`select l_new('${who}'); ${deposit ? `select l_dep('${who}',${deposit});` : ''}
    select l_promo('${who}',60); select l_fee('${who}',240); select l_settle('${who}');`);

beforeAll(() => {
  now = PromoStory.start(PROMO_RULES, PROMO_NEIGHBOURS);
  now.play(PROMO_EVENTS + PROMO_WORLD + WORLD);
  for (const step of BEFORE) now.migrate(step);
  installWhole4x(now);
  now.play(readFileSync(join(__dirname, 'fixtures/one-promo-message-a-day/world-hub.sql'), 'utf8'));
  now.play(FOLLOW_UP);
  now.migrate('_unplayed_promo_chips_go_back_and_owners_see_who_deposits.sql');
  now.migrate(RULE);
  inForce = now.play(
    `select pg_get_functiondef('public.fn_ca_promo_send_rule_notices(integer)'::regprocedure);`
  );
  now.play(`update ca_promo_only_policy set deposit_keeps_rules_from=now()-interval '1 day',
    promo_unplayed_counts_from=now()-interval '20 days', profit_inactivity_counts_from=now()-interval '1 day';`);
}, 240_000);
afterAll(() => now?.stop());

it('says nothing from 8 PM to 9 AM, then says each thing once', () => {
  met('ready');
  now.play(`select l_new('unplayed'); select l_promo('unplayed',25);
    update ca_promo_play_through_grants set granted_at=now()-interval '132 hours',
      cycle_started_at=now()-interval '132 hours' where user_id=lu('unplayed');`);
  for (const hour of [0, 3, 8, 20, 23]) {
    expect(jobAt(hour), `${hour}:05`).toBe('{"skipped": "night"}');
    expect([told('ready'), told('unplayed')]).toEqual([[], []]);
  }
  jobAt(9);
  jobAt(19);
  expect(told('ready').filter((t) => t === 'You Can Cash Out Now')).toHaveLength(1);
  expect(told('unplayed')).toEqual(['Your Free Chips Go Back Soon']);
});

it('names the day a promo cashout is paid, and never a day that is already here', () => {
  now.play(`update ca_promo_only_policy set promo_only_payout_day_of_month =
    case when extract(day from now() at time zone 'America/Chicago') = 15 then 14 else 15 end;`);
  met('waits');
  jobAt(12);
  expect(said('waits')).toBe(
    `Your Promo Requirements Are Met. Request Your Cashout In The Cashier. Promo Cashouts Are Paid From ${now.play(
      `select to_char(fn_ca_promo_payout_opens_at(now()) at time zone 'America/Chicago','FMMonth FMDD');`
    )}.`
  );
  // Payouts are open: the date is not in the future.
  now.play(`create or replace function fn_ca_promo_payout_opens_at(p_at timestamptz) returns timestamptz
    language sql as $$select p_at - interval '1 hour'$$;`);
  met('today');
  jobAt(12);
  expect(said('today')).toBe(
    'Your Promo Requirements Are Met. Request Your Cashout In The Cashier.'
  );
});

it('no later migration drops the hour check or sends the play messages past it', () => {
  const mine = migrationCorpus().find((m) => m.name.endsWith(RULE));
  if (!mine) throw new Error('the migration is missing');
  for (const m of migrationCorpus().filter((later) => later.name > mine.name)) {
    if (
      /CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+public\.fn_ca_promo_send_rule_notices\s*\(/i.test(
        m.sql
      )
    )
      expect(m.sql, m.name).toContain('NOT BETWEEN 9 AND 19');
  }
  expect(
    now.play(
      `select string_agg(proname, ',') from pg_proc where prosrc like '%fn_ca_promo_send_play_notices(%';`
    )
  ).toBe('fn_ca_promo_send_rule_notices');
});
