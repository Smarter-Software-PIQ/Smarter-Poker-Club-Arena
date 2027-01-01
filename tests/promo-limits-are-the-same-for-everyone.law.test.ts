/**
 * LAW: A PROMO LIMIT NEVER ASKS WHETHER THE PLAYER IS A HORSE (2026-12-26).
 *
 * WHY THIS BROKE: the entry limit was written with a line that let every Horse through, and the
 * next limit copied it. Its test said "a horse is not limited", so the test held the mistake in
 * place. Dan, 2026-11-06: "HUMANS AND HORSES NEED TO BE TREATED THE SAME".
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

const RULE = '_promo_limits_are_the_same_for_everyone_and_the_return_job_as.sql';
/** Everything that refuses promo chips. A new limit belongs in this list. */
const LIMITS = [
  'fn_ca_promo_assert_entry_cap',
  'fn_ca_promo_assert_stake_cap',
  'fn_ca_promo_assert_table_funding',
  'fn_ca_promo_cashout_eligibility_guard',
  'fn_ca_promo_cashout_requests_trigger',
  'fn_ca_promo_cap_state',
  'fn_ca_promo_is_capped',
  'fn_ca_promo_own_cashable',
  'fn_ca_promo_unlocked_unpaid',
  'fn_ca_promo_unplayed_due_at',
  'fn_ca_promo_last_play',
  'fn_ca_promo_expire_principal',
  'fn_ca_promo_expire_inactive_profits',
  'fn_ca_is_promo_only_player',
  'promo_side_door_guard',
  'promo_side_moved',
];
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

beforeAll(() => {
  now = PromoStory.start(PROMO_RULES, PROMO_NEIGHBOURS);
  now.play(PROMO_EVENTS + PROMO_WORLD + WORLD);
  for (const step of BEFORE) now.migrate(step);
  installWhole4x(now);
  now.play(readFileSync(join(__dirname, 'fixtures/one-promo-message-a-day/world-hub.sql'), 'utf8'));
  now.play(FOLLOW_UP);
  now.migrate('_unplayed_promo_chips_go_back_and_owners_see_who_deposits.sql');
  now.migrate(RULE);
  now.play(`update ca_promo_only_policy set deposit_keeps_rules_from=now()-interval '1 day',
    promo_unplayed_counts_from=now()-interval '20 days';`);
}, 240_000);
afterAll(() => now?.stop());

it('a person and a Horse with the same chips get the same answer from every limit', () => {
  for (const who of ['person', 'horse'])
    now.play(`select l_new('${who}'); select l_promo('${who}',100); select l_dep('${who}',200);
      select l_new('${who}free'); select l_promo('${who}free',100);`);
  now.play(`update profiles set is_horse=true where id in (lu('horse'),lu('horsefree'));`);
  const answers = (who: string) => [
    now.refusal(`select fn_ca_promo_assert_table_funding(cl(),lu('${who}'),lt('big'),300,200);`),
    now.refusal(`select fn_ca_promo_assert_table_funding(cl(),lu('${who}'),lt('big'),300,201);`),
    now.refusal(`select fn_ca_promo_assert_stake_cap(cl(),lu('${who}'),lt('big'));`),
    now.refusal(`select fn_ca_promo_assert_entry_cap(cl(),lu('${who}'),50);`),
    now.refusal(`select fn_ca_promo_assert_entry_cap(cl(),lu('${who}'),400);`),
  ];
  const why = (all: (string | null)[]) => all.map((a) => a?.split('\n')[0] ?? null);
  const person = why(answers('person'));
  expect(person[0]).toBeNull();
  expect(person[1]).toContain('Insufficient Own Chips');
  expect(why(answers('horse'))).toEqual(person);
  const free = why(answers('personfree'));
  expect(free[4]).toContain('Limited To Entries Up To 50 Chips');
  expect(why(answers('horsefree'))).toEqual(free);
});

it('no limit in force reads who is a Horse, and no later migration may add it', () => {
  for (const fn of LIMITS) {
    const body = now.play(
      `select string_agg(prosrc,' ') from pg_proc where proname='${fn}' and pronamespace in ('public'::regnamespace,(select oid from pg_namespace where nspname='smarter_private'));`
    );
    // The cashout side doors are played in a-deposit-keeps-the-promo-rules.
    if (!fn.startsWith('promo_side')) expect(body, fn).not.toBe('');
    expect(body, fn).not.toMatch(/is_horse/i);
  }
  const mine = migrationCorpus().find((m) => m.name.endsWith(RULE));
  if (!mine) throw new Error('the migration is missing');
  for (const m of migrationCorpus().filter((later) => later.name > mine.name))
    for (const fn of LIMITS) {
      const made = new RegExp(
        `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+[\\w.]*\\b${fn}\\s*\\([\\s\\S]*?AS\\s+(\\$\\w*\\$)([\\s\\S]*?)\\1`,
        'gi'
      );
      for (const [, , body] of m.sql.matchAll(made))
        expect(body, `${m.name} defines ${fn}`).not.toMatch(/is_horse/i);
    }
});

it('the return job reads the play of old promos only, and still returns them', () => {
  const sent = (who: string, days: number) => `
    select l_new('${who}'); select l_promo('${who}',25);
    update ca_promo_play_through_grants set granted_at=now()-make_interval(hours=>${days * 24}),
      cycle_started_at=now()-make_interval(hours=>${days * 24}) where user_id=lu('${who}');`;
  now.play(sent('young', 2) + sent('old', 8));
  // The warning two days ahead asks about promos five days old, and is not the job counted here.
  now.play(`create or replace function fn_ca_promo_send_play_notices(p_limit integer default 50)
    returns integer language sql as 'select 0';`);
  now.play(`create table asked(who uuid);
    alter function fn_ca_promo_unplayed_due_at(uuid) rename to due_in_force;
    create function fn_ca_promo_unplayed_due_at(p_grant_id uuid) returns timestamptz language plpgsql as
      $$begin insert into asked select user_id from ca_promo_play_through_grants where id=p_grant_id;
        return due_in_force(p_grant_id); end$$;`);
  for (let i = 0; i < 3; i += 1) now.play('select fn_ca_promo_expire_principal(100);');
  const asked = (who: string) =>
    Number(now.play(`select count(*) from asked where who=lu('${who}');`));
  expect(asked('old')).toBeGreaterThan(0);
  expect(asked('young')).toBe(0);
  expect(['young', 'old'].map((w) => Number(now.play(`select bal('${w}');`)))).toEqual([25, 0]);
});

it('last play is his newest hand or event, and the ledger is read only after his last hand', () => {
  now.play(
    `select l_new('lp'); select l_promo('lp',25); select l_played('lp', interval '3 days');`
  );
  const last = () =>
    now.play(
      `select date_trunc('day', now()-fn_ca_promo_last_play(cl(),lu('lp'))) = interval '3 days';`
    );
  expect(last()).toBe('t');
  now.play(`set session_replication_role=replica;
    select l_led('lp','player_wallet',lu('lp'),'prize_liability',lt('e'),'tournament_buyin',1);`);
  expect(last()).toBe('f');
  expect(now.play(`select prosrc from pg_proc where proname='fn_ca_promo_last_play';`)).toContain(
    "l.created_at > COALESCE(h.at, '-infinity')"
  );
});
