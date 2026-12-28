/**
 * LAW: PROMO CHIPS NOBODY PLAYS GO BACK, AND OWNERS SEE WHO DEPOSITS (2026-12-25).
 *
 * WHY THIS BROKE: 98 of 260 free players never played a hand and nobody wrote to them;
 * the only clock was 30 days long. Any chip movement counted as playing, so sitting down
 * and standing up kept locked winnings forever. And one fee figure for everybody hid that
 * 46 depositors paid nearly all of it.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';
import {
  installWhole4x,
  PROMO_EVENTS,
  PROMO_NEIGHBOURS,
  PROMO_RULES,
  PROMO_WORLD,
} from './helpers/promoRulesInForce';
import { PromoStory } from './helpers/promoStory';

const RULE = '_unplayed_promo_chips_go_back_and_owners_see_who_deposits.sql';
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

/** A sent promo, this many days old. */
const sent = (who: string, chips: number, days: number) => `
  select l_new('${who}'); select l_promo('${who}',${chips});
  update ca_promo_play_through_grants set granted_at=now()-make_interval(hours=>${days * 24}),
    cycle_started_at=now()-make_interval(hours=>${days * 24}) where user_id=lu('${who}');`;
/** Enough runs of the 15 minute job for everyone who is due. */
const job = () => {
  for (let i = 0; i < 3; i += 1) now.play('select fn_ca_promo_expire_principal(100);');
  expect(now.play(`select source||': '||cause from incidents;`)).toBe('');
};
const wallet = (who: string) => Number(now.play(`select bal('${who}');`));
const told = (who: string) =>
  now
    .play(
      `select title from notifications where user_id=lu('${who}') and data->>'milestone' ~ '^(first_|cap_near)'
      order by created_at;`
    )
    .split('\n')
    .filter(Boolean);
const starts = (at: string) =>
  now.play(`update ca_promo_only_policy set promo_unplayed_counts_from=${at};`);

beforeAll(() => {
  now = PromoStory.start(PROMO_RULES, PROMO_NEIGHBOURS);
  now.play(PROMO_EVENTS + PROMO_WORLD + WORLD);
  for (const step of BEFORE) now.migrate(step);
  installWhole4x(now);
  now.play(readFileSync(join(__dirname, 'fixtures/one-promo-message-a-day/world-hub.sql'), 'utf8'));
  now.play(FOLLOW_UP);
  now.migrate(RULE);
  now.play(`update ca_promo_only_policy set deposit_keeps_rules_from=now()-interval '1 day';`);
}, 240_000);
afterAll(() => now?.stop());

describe('promo chips nobody plays', () => {
  it('starts on December 28, 2026 in Chicago, and takes nothing sent before it', () => {
    expect(
      now.play(
        `select promo_unplayed_counts_from at time zone 'America/Chicago' from ca_promo_only_policy;`
      )
    ).toBe('2026-12-28 00:00:00');
    // Always the day before the rule began: a plain 9 days ago is after it from January 6.
    const sinceItBegan = (Date.now() - Date.parse('2026-12-28T06:00:00Z')) / 86_400_000;
    now.play(sent('early', 25, Math.max(9, Math.ceil(sinceItBegan) + 1)));
    job();
    expect([wallet('early'), told('early')]).toEqual([25, []]);
  });

  it('go back after 7 days, and the player is told before and after', () => {
    starts(`now()-interval '20 days'`);
    now.play(sent('two', 25, 2) + sent('five', 25, 5.5) + sent('eight', 25, 8));
    job();
    expect(['two', 'five', 'eight'].map(wallet)).toEqual([25, 25, 0]);
    expect(told('two')).toEqual([]);
    expect(told('five')).toEqual(['Your Free Chips Go Back Soon']);
    expect(told('eight')).toEqual(['Your Free Chips Went Back']);
    expect(
      now.play(
        `select close_reason||':'||remaining::int from ca_promo_play_through_grants where user_id=lu('eight');`
      )
    ).toBe('returned:0');
    job();
    expect(told('five')).toHaveLength(1);
  });

  it('stay once he has played one hand, entered one event or used one chip', () => {
    now.play(sent('hand', 25, 8) + `select l_played('hand', interval '3 days');`);
    now.play(
      sent('event', 25, 8) +
        `set session_replication_role=replica; select l_led('event','player_wallet',lu('event'),'prize_liability',lt('e'),'tournament_buyin',1);`
    );
    now.play(sent('seated', 25, 8) + `select l_buy('seated','small',10);`);
    job();
    expect([wallet('hand'), wallet('event'), wallet('seated')]).toEqual([25, 25, 15]);
    expect(told('hand')).toEqual([]);
  });

  it('a hand from before the gift does not count, and a wheel prize never goes back early', () => {
    now.play(sent('stale', 25, 8) + `select l_played('stale', interval '9 days');`);
    now.play(
      sent('wheel', 25, 8) +
        `alter table ca_promo_play_through_grants disable trigger all;
      update ca_promo_play_through_grants set source_kind='wheel_prize' where user_id=lu('wheel');
      alter table ca_promo_play_through_grants enable trigger all;`
    );
    job();
    expect([wallet('stale'), wallet('wheel')]).toEqual([0, 25]);
  });

  it('nobody taking a break from playing is asked to play', () => {
    now.play(
      sent('break', 25, 2) +
        `insert into responsible_gaming_limits values(lu('break'),now()+interval '30 days',null);`
    );
    job();
    expect(told('break')).toEqual([]);
  });
});

describe('idle means not playing', () => {
  it('sitting down and standing up is not play, a hand is', () => {
    now.play(
      `select l_new('sitter'); select l_dep('sitter',10); select l_buy('sitter','small',5); select l_leave('sitter','small');`
    );
    expect(now.play(`select fn_ca_promo_last_play(cl(),lu('sitter')) is null;`)).toBe('t');
    now.play(`select l_played('sitter', interval '1 hour');`);
    expect(
      now.play(`select fn_ca_promo_last_play(cl(),lu('sitter')) > now()-interval '2 hours';`)
    ).toBe('t');
  });

  it('the return and its warnings ask the same question, now and in any later migration', () => {
    const jobs = ['fn_ca_promo_expire_inactive_profits', 'fn_ca_promo_send_rule_notices'];
    for (const fn of jobs) {
      const body = now.play(`select prosrc from pg_proc where proname='${fn}';`);
      expect(body, fn).toContain('fn_ca_promo_last_play(');
      expect(body, fn).not.toMatch(
        /spent\.at|received\.at|from_type = 'player_wallet' AND l\.created_at/
      );
    }
    const mine = migrationCorpus().find((m) => m.name.endsWith(RULE));
    if (!mine) throw new Error('the migration is missing');
    for (const m of migrationCorpus())
      if (m.name > mine.name)
        for (const [fn, must] of [
          ...jobs.map((j) => [j, 'fn_ca_promo_last_play(']),
          ['fn_ca_promo_expire_principal', 'fn_ca_promo_unplayed_due_at('],
        ])
          if (
            new RegExp(`CREATE\\s+(OR\\s+REPLACE\\s+)?FUNCTION\\s+public\\.${fn}\\s*\\(`, 'i').test(
              m.sql
            )
          )
            expect(m.sql, `${m.name} redefines ${fn}`).toContain(must);
  });
});

describe('what a deposit changes is said once', () => {
  it('at his first unlock, and never to a depositor', () => {
    now.play(
      `select l_new('u'); select l_promo('u',100); select l_played('u', interval '1 hour'); select l_fee('u',100); select l_settle('u');`
    );
    now.play(
      `select l_new('ud'); select l_promo('ud',100); select l_dep('ud',50); select l_played('ud', interval '1 hour'); select l_fee('ud',100); select l_settle('ud');`
    );
    job();
    // A quarter of the 4x is paid: nothing unlocks part way, so nothing is said.
    expect(told('u')).toEqual([]);
    now.play(
      `select l_fee('u',300); select l_settle('u'); select l_fee('ud',300); select l_settle('ud');`
    );
    job();
    job();
    expect(told('u')).toEqual(['Want To Play Any Stakes?']);
    expect(told('ud')).toEqual([]);
  });

  it('near the promo cashout limit, with the 100 that ends it', () => {
    now.play(`select l_new('near'); select l_promo('near',10); select l_played('near', interval '1 hour');
      update club_members set chip_balance=85 where user_id=lu('near');`);
    job();
    expect(told('near')).toEqual(['You Are Close To Your Cashout Limit']);
    expect(
      now.play(
        `select message from notifications where user_id=lu('near') and data->>'milestone'='cap_near';`
      )
    ).toBe(
      'You Can Cash Out 100 More Chips From Free Play. Once You Have Deposited 100 Chips, That Limit Ends.'
    );
  });
});

it("a deposit message is the day's one promo message, and waits for tomorrow if he had one", () => {
  now.play(`select l_new('busy'); select l_promo('busy',10); select l_played('busy', interval '1 hour');
    update club_members set chip_balance=85 where user_id=lu('busy');
    select fn_promo_message_claim(lu('busy'),'welcome_back','k','push',true,cl());`);
  job();
  expect(told('busy')).toEqual([]);
  now.play(
    `update low_chip_notices set created_at=now()-interval '25 hours' where user_id=lu('busy');`
  );
  job();
  expect(told('busy')).toEqual(['You Are Close To Your Cashout Limit']);
  expect(now.play(`select fn_promo_told_today(lu('busy'));`)).toBe('t');
});

it('a deposit question is asked only of the few it can matter to, never of everyone', () => {
  // On 2026-12-26 production refused this migration: the question reads a player's ledger, and the
  // planner asked it of all 98,919 promos, Horses included, before narrowing to the few it needed.
  now.play(`select l_new('horse'); select l_promo('horse',100); select l_played('horse', interval '1 hour');
    select l_fee('horse',400); select l_settle('horse'); update profiles set is_horse=true where id=lu('horse');
    select l_new('poor'); select l_promo('poor',10); select l_played('poor', interval '1 hour');
    select l_new('rich'); select l_promo('rich',10); select l_played('rich', interval '1 hour');
    update club_members set chip_balance=45 where user_id=lu('rich');
    create table asked(who uuid);
    alter function fn_ca_net_deposits(uuid,uuid) rename to net_deposits_in_force;
    create function fn_ca_net_deposits(p_club_id uuid, p_user_id uuid) returns numeric language plpgsql as
      $$begin insert into asked values(p_user_id); return net_deposits_in_force(p_club_id,p_user_id); end$$;
    select fn_ca_promo_send_play_notices(50);`);
  const asked = (who: string) =>
    Number(now.play(`select count(*) from asked where who=lu('${who}');`));
  expect(asked('rich')).toBeGreaterThan(0);
  expect([asked('horse'), asked('poor')]).toEqual([0, 0]);
  now.play(`drop function fn_ca_net_deposits(uuid,uuid);
    alter function net_deposits_in_force(uuid,uuid) rename to fn_ca_net_deposits;`);
});

describe('who deposits', () => {
  const ask = (who: string) =>
    JSON.parse(
      now.play(
        `set lab.me='${now.play(`select lu('${who}');`)}'; select fn_ca_promo_who_deposits('club',cl(),30);`
      )
    );

  it('is for club staff only', () => {
    expect(ask('two')).toEqual({ ok: false, reason: 'not_authorized' });
    expect(
      now.play(
        `select has_function_privilege('anon','public.fn_ca_promo_who_deposits(text,uuid,integer)','execute');`
      )
    ).toBe('f');
  });

  it('keeps depositors and free players apart, with their fees', () => {
    now.play(`insert into ca_club_rake_daily_user(club_id,day,user_id,rake_cents)
      values(cl(),current_date,lu('ud'),900),(cl(),current_date,lu('u'),150);`);
    const r = ask('boss');
    expect(r.depositors).toMatchObject({ players: 1, given: 100, fees: 9 });
    expect(r.free_players.fees).toBe(1.5);
    expect(r.free_players.never_played).toBeGreaterThan(0);
    const club = r.first_promos.find((f: { bucket: string }) => f.bucket === 'club_union_promo');
    expect(club.depositors).toBe(1);
    expect(club.players).toBeGreaterThan(5);
  });

  it('lists accounts that share a browser, never a test account or an admin', () => {
    now.play(`select l_new('admin'); select l_promo('admin',5); select l_new('tester'); select l_promo('tester',5);
      insert into anti_cheat_exemptions values(lu('tester'),'multi_account');
      insert into ca_browser_bindings(browser_token,user_id) values('a',lu('two')),('a',lu('five')),('b',lu('two')),('b',lu('five')),
        ('c',lu('admin')),('c',lu('two')),('d',lu('tester')),('d',lu('five'));`);
    const shared = ask('boss').shared_browsers;
    expect(shared).toHaveLength(1);
    expect(shared[0].players.map((p: { name: string }) => p.name).sort()).toEqual(['five', 'two']);
    expect(shared[0].given).toBe(50);
  });
});

it('the database accepts the Terms that say so', () => {
  now.play(`select l_new('t');`);
  for (const revision of [
    '2026-12-23-18f2aacce0a36ac0',
    '2026-12-24-8dec828dc0465029',
    '2026-12-25-b78e4875a8dde5a0',
    '2026-12-26-c88157f0fe748ea6',
    '2026-12-27-933ec00bf051248d',
  ])
    expect(
      now.play(`select fn_ca_accept_terms_revision(lu('t'),'${revision}')->>'termsRevision';`)
    ).toBe(revision);
});
