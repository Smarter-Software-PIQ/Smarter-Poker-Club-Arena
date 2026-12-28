/**
 * LAW: THE PROMO CASHOUT LIMIT IS ONE NUMBER, AND THE RULES ARE ON (2026-12-26).
 *
 * WHY THIS IS HERE: "10x" was typed into seven places in the app and one row of the database, so
 * changing it meant finding all of them, and the start of the deposit rules was a date two days
 * out. Dan, 2026-12-26: the rules are on now, and the limit is 100 times. The app reads one
 * constant, and this holds it to what the newest migration puts in the database.
 */
import { readdirSync, readFileSync } from 'node:fs';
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

import { BANKROLL_CHALLENGE_RULES } from '../src/config/bankrollChallengeRules';
import { TERMS_REVISION } from '../src/components/legal/legalDates';
import {
  PROMO_CASHOUT_LIMIT_TIMES,
  PROMO_PLAY_THROUGH_TERMS,
} from '../src/components/legal/promoPlayThroughTerms';

const RULE = '_promo_rules_start_now_and_the_limit_is_100_times.sql';
const BEFORE = [
  '_promo_only_cashouts_are_approved_from_the_15th.sql',
  '_players_and_owners_hear_before_a_promo_deadline.sql',
  '_one_person_has_one_promo_limit.sql',
  '_a_deposit_cashed_out_unplayed_is_no_deposit.sql',
  '_owners_see_what_promos_cost_and_what_is_due.sql',
  '_every_step_of_the_promo_job_reports_its_own_failure.sql',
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
  now.play(`create table if not exists promo_notice_expiry_48h(grant_id uuid primary key,
    notification_id uuid unique, sent_at timestamptz not null default clock_timestamp());`);
  // In the order production installed them.
  now.migrate('_promo_notices_say_what_the_cashier_will_do.sql');
  now.migrate('_a_deposit_keeps_the_promo_rules_and_100_ends_the_ten_times_l.sql');
  now.play(readFileSync(join(__dirname, 'fixtures/one-promo-message-a-day/world-hub.sql'), 'utf8'));
  now.play(FOLLOW_UP);
  now.migrate('_unplayed_promo_chips_go_back_and_owners_see_who_deposits.sql');
  now.migrate('_every_way_out_follows_the_promo_chips_after_a_deposit.sql');
  now.migrate('_promo_limits_are_the_same_for_everyone_and_the_return_job_as.sql');
  // After midnight Chicago on Dec 28 the inherited cutoff is already in
  // force. The migration may bring it forward, but must never restart it.
  now.play(`create table cutoff_before_rule as
    select promo_unplayed_counts_from as inherited, clock_timestamp() as started
    from ca_promo_only_policy where id;`);
  now.migrate(RULE);
  now.play(
    `alter table cutoff_before_rule add column finished timestamptz default clock_timestamp();`
  );
}, 240_000);
afterAll(() => now?.stop());

it('the database and the app hold the same limit, from the newest migration that sets it', () => {
  expect(
    Number(now.play('select promo_only_max_cashout_multiplier from ca_promo_only_policy;'))
  ).toBe(PROMO_CASHOUT_LIMIT_TIMES);
  const set = migrationCorpus().flatMap((m) =>
    [...m.sql.matchAll(/promo_only_max_cashout_multiplier\s*=\s*(\d+)/g)].map((x) => Number(x[1]))
  );
  expect(set.at(-1)).toBe(PROMO_CASHOUT_LIMIT_TIMES);
});

it('no function in force falls back to another limit, or says one', () => {
  const said = now.play(`select string_agg(proname, ',') from pg_proc
    where prosrc ~* 'promo_only_max_cashout_multiplier, 10\\)|max_mult[^;]{0,20}\\m10\\M|\\m10x\\M|WHERE s\\.id\\), 10\\)'
      and prosrc ~* 'promo';`);
  expect(said).toBe('');
});

it('a free player can cash out 100 times his promo, and not a chip more', () => {
  now.play(`select l_new('free'); select l_promo('free',25);`);
  const cap = (who: string) =>
    now.play(`select cap::numeric(12,2) from fn_ca_promo_cap_state(lu('${who}'));`);
  expect(cap('free')).toBe('2500.00');
  now.play(`select l_dep('free',50);`);
  expect(cap('free')).toBe('2550.00');
});

it('the rules start no later than installation and preserve an earlier seven-day cutoff', () => {
  expect(now.play('select fn_ca_promo_rules_follow_chips();')).toBe('t');
  expect(
    now.play(
      `select promo_unplayed_counts_from between least(inherited, started) and least(inherited, finished)
       from ca_promo_only_policy cross join cutoff_before_rule where id;`
    )
  ).toBe('t');
});

it('a buy-in his own chips cover never reads the fee history, and the answer is the same', () => {
  now.play(`select l_new('sit'); select l_promo('sit',100); select l_dep('sit',50);`);
  const held = Number(
    now.play(`select fn_ca_promo_locked_at(cl(),lu('sit'),'player_wallet',lu('sit'))
      + fn_ca_promo_profit_locked_at(cl(),lu('sit'),'player_wallet',lu('sit'));`)
  );
  expect(held).toBe(100);
  const sit = (chips: number, before = 300, first = '') =>
    now.refusal(
      `begin; ${first} select fn_ca_promo_assert_table_funding(cl(),lu('sit'),lt('big'),${before},${chips}); rollback;`
    );
  // 300 chips, 100 of them locked: 200 may sit at a big table and 201 may not.
  expect(sit(200)).toBeNull();
  expect(sit(201)).toContain('Insufficient Own Chips');
  expect(sit(1, 100)).toContain('Insufficient Own Chips');
  // The fee question is replaced by one that fails when asked.
  const named = `create or replace function fn_ca_promo_locked_at(p_club uuid,p_user uuid,p_kind text,p_entity uuid)
    returns numeric language plpgsql as $f$begin raise exception 'the fee history was read'; end$f$;`;
  expect(sit(200, 300, named)).toBeNull();
  expect(sit(201, 300, named)).toContain('the fee history was read');
});

it('an empty copy of the database gets its settings row, with the limit in it', () => {
  const step = migrationCorpus().find((m) => m.name.endsWith(RULE))?.sql ?? '';
  const policy = /DO \$policy\$[\s\S]*?\$policy\$;/.exec(step)?.[0] ?? '';
  expect(
    now
      .play(
        `begin; delete from ca_promo_only_policy; ${policy}
         select count(*)||'/'||max(promo_only_max_cashout_multiplier) from ca_promo_only_policy; rollback;`
      )
      .trim()
  ).toBe('1/100');
});

it('the database accepts the Terms this app shows', () => {
  const newestTermsFn = migrationCorpus()
    .map(
      (m) =>
        /CREATE OR REPLACE FUNCTION public\.fn_ca_accept_terms_revision\([\s\S]*?AS (\$\w*\$)[\s\S]*?\1;/.exec(
          m.sql
        )?.[0]
    )
    .filter(Boolean)
    .at(-1);
  if (newestTermsFn) now.play(newestTermsFn);
  now.play(`select l_new('t');`);
  expect(
    now.play(`select fn_ca_accept_terms_revision(lu('t'),'${TERMS_REVISION}')->>'termsRevision';`)
  ).toBe(TERMS_REVISION);
});

it('every page that names the limit reads the one number', () => {
  const times = `${PROMO_CASHOUT_LIMIT_TIMES} Times`;
  expect(PROMO_PLAY_THROUGH_TERMS).toContain(`Limited To ${times} The Promo Chips Received`);
  expect(BANKROLL_CHALLENGE_RULES.map((r) => r.line).join(' ')).toContain(
    `They Can Total ${times} The Free Chips`
  );
  const src = join(__dirname, '../src');
  const typed = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.tsx?$/.test(name))
    .filter((name) =>
      /\d+x (The |Your )?(Free |Promo )|\d+ Times The (Free|Promo) Chips/i.test(
        readFileSync(join(src, name), 'utf8')
      )
    );
  expect(typed).toEqual([]);
  // Reads every source file, which a busy disk makes slow.
}, 120_000);

it('the combined seven-day send allowance never stops play, even with a mixed wallet', () => {
  now.play("select l_new('mixed'); select l_promo('mixed',76.50); select l_dep('mixed',65);");
  const addOn = "select l_enter('mixed','mystery',100,0,'addon');";
  expect(now.refusal(addOn)).toContain('Your Own Chips Do Not Cover This Entry');
  expect(Number(now.play("select bal('mixed');"))).toBe(141.5);
  now.migrate('_promo_chips_may_play_any_tournament_and_cash_stakes.sql');
  expect(now.refusal(addOn)).toBeNull();
  expect(Number(now.play("select bal('mixed');"))).toBe(41.5);
  expect(now.wallet('mixed').cashable).toBe(0);
  for (const kind of ['tournament_buyin', 'tournament_rebuy', 'rebuy', 'reentry', 'addon']) {
    now.play(`select l_new('only-${kind}'); select l_promo('only-${kind}',150);`);
    expect(
      now.refusal(`select l_enter('only-${kind}','event-${kind}',100,0,'${kind}');`),
      kind
    ).toBeNull();
    expect(Number(now.play(`select bal('only-${kind}');`))).toBe(50);
  }
  now.play("select l_new('high'); select l_promo('high',150);");
  expect(
    now.refusal("select fn_ca_promo_assert_table_funding(cl(),lu('high'),lt('big'),150,100);")
  ).toBeNull();
  expect(now.play("select l_buy('high','big',100);")).toContain('promo used 100');
  expect(now.refusal('update ca_promo_only_policy set promo_max_tournament_entry=50;')).toContain(
    'promo_play_is_unlimited'
  );
  expect(now.refusal('update ca_promo_only_policy set promo_only_max_big_blind=0.5;')).toContain(
    'promo_play_is_unlimited'
  );
  expect(PROMO_PLAY_THROUGH_TERMS).toContain(
    'All Agents Combined Can Send You Up To 50 Promo Chips'
  );
  expect(PROMO_PLAY_THROUGH_TERMS).not.toContain('Enter Events Up To');
}, 60000);
