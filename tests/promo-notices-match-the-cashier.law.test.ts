/**
 * LAW: WHAT A PROMO NOTICE SAYS IS WHAT THE CASHIER DOES, AND EVERY WAY OUT MEETS
 * THE SAME WAIT (2026-12-26).
 *
 * WHY THIS BROKE: a promo cashout has five rules, and each notice and each way out of a
 * player wallet knew some of them. "Can Be Cashed Out Now" went to 29 players whose first
 * cashout was days away; an agent could move his free chips to his own agent wallet on
 * day 4; a sweep that closes empty promos asked for a tournament status production never
 * writes; and one player was owed 321 expiry warnings for one day.
 *
 * Plays each story through production's own functions and triggers.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { PromoStory } from './helpers/promoStory';

const DIR = 'supabase/migrations/';
const sql = (part: string) =>
  readFileSync(DIR + readdirSync(DIR).find((f) => f.includes(part) && f.endsWith('.sql'))!, 'utf8');
const pick = (source: string, name: string) => {
  const found = new RegExp(
    `CREATE (?:OR REPLACE )?FUNCTION ${name.replace('.', '\\.')}\\([\\s\\S]*?AS (\\$\\w*\\$)[\\s\\S]*?\\1;`
  ).exec(source);
  if (!found) throw new Error(`${name} not found`);
  return found[0];
};
const reloaded = sql('promo_deposits_are_asked_for_reloaded');
const whole = sql('_promo_chips_cash_out_at_4x_in_one_piece');
const fix = sql('_promo_notices_say_what_the_cashier_will_do');
const warnings = pick(
  sql('_a_crumb_never_holds_up_an_expiry_warning'),
  'public.fn_ca_promo_send_expiry_reminders'
);
/** The warnings in force, on a Chicago clock that reads the given hour. */
const warningsAt = (hour: number) => {
  const zone = "AT TIME ZONE 'America/Chicago'";
  if (warnings.split(zone).length !== 2) throw new Error('one hour check expected');
  return warnings.replace(zone, `AT TIME ZONE interval '${hour - new Date().getUTCHours()} hours'`);
};

let now: PromoStory;
beforeAll(() => {
  now = PromoStory.start(
    [
      '_a_fee_that_paid_for_a_promo_is_never_counted_again_toward_it.sql',
      '_a_promo_unlocks_a_quarter_at_a_time_and_an_entry_fee_counts_.sql',
      '_a_deposit_is_twenty_five_chips_really_bought_and_the_stake_c.sql',
      '_crumbs_close_a_promo_can_be_given_up_and_tiny_prizes_share_a.sql',
    ],
    ['neighbours.sql', 'staff-card.sql']
      .map((f) => readFileSync(`tests/fixtures/promo-scenarios/${f}`, 'utf8'))
      .join('\n')
  );
  now.play(readFileSync('tests/fixtures/promo-scenarios/events-story.sql', 'utf8'));
  now.play(`CREATE SCHEMA IF NOT EXISTS smarter_private;
    CREATE TABLE IF NOT EXISTS public.notifications(id uuid, user_id uuid, type text, title text,
      message text, link text, action_url text, data jsonb);
    CREATE TABLE IF NOT EXISTS public.promo_notice_expiry_48h(grant_id uuid PRIMARY KEY,
      notification_id uuid UNIQUE, sent_at timestamptz NOT NULL DEFAULT clock_timestamp());`);
  now.play(pick(reloaded, 'smarter_private.promo_winnings_play_through'));
  now.play(
    pick(
      sql('_promo_only_cashouts_are_approved_from_the_15th'),
      'public.fn_ca_promo_payout_opens_at'
    )
  );
  for (const name of [
    'smarter_private.promo_rule_words',
    'public.fn_ca_promo_unlock_paid',
    'public.fn_ca_promo_unlock_is_due',
    'public.fn_ca_promo_play_through_summary',
  ])
    now.play(pick(whole, name));
  now.migrate('_promo_notices_say_what_the_cashier_will_do.sql');
  now.migrate('_a_crumb_never_holds_up_an_expiry_warning.sql');
  now.play(warningsAt(12));
  now.migrate('_a_horses_promo_notice_is_not_written.sql');
  now.play(`
    CREATE FUNCTION side(l text, a numeric) RETURNS text LANGUAGE plpgsql AS $$ BEGIN
      BEGIN
        UPDATE club_members SET chip_balance = chip_balance - a WHERE user_id = lu(l);
        PERFORM l_led(l, 'player_wallet', lu(l), 'agent_wallet', lu(l), 'club_bank_claim', a);
        SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
        RETURN 'ALLOWED';
      EXCEPTION WHEN raise_exception THEN RETURN 'REFUSED ' || SQLERRM; END; END $$;
    CREATE FUNCTION said(m text, l text, chips numeric) RETURNS text LANGUAGE sql AS
      $$ SELECT smarter_private.promo_rule_words(m, cl(), lu(l), ARRAY[]::uuid[], NULL, chips, chips * 4) $$;`);
}, 240_000);
afterAll(() => now?.stop());

it('under 14 days, every notice gives the day cashouts open and never says now', () => {
  now.play(`select l_new('y', 4); select l_dep('y', 100); select l_promo('y', 20);`);
  expect(now.play(`select said('received', 'y', 20)`)).toMatch(
    / Cashouts Open For You On \w+ \d+\.$/
  );
  const unlocked = now.play(`select said('unlocked', 'y', 20)`);
  expect(unlocked).toMatch(
    /^You Paid The Fees On 20 Free Chips\. Cashouts Open For You On \w+ \d+\.$/
  );
  expect(unlocked).not.toMatch(/Now/);
});

it('after 14 days it names the minimum, then the 15th, then says now', () => {
  now.play(`select l_new('m'); select l_dep('m', 30);
    select l_new('n'); select l_dep('n', 60);
    select l_new('p'); select l_led('p','table_stack',lt('small'),'player_wallet',lu('p'),'table_cashout',80);
    update club_members set chip_balance = 80 where user_id = lu('p');`);
  expect(now.play(`select said('unlocked', 'm', 20)`)).toContain(
    'You Can Ask For A Cashout Once 50 Chips Are Free To Cash Out.'
  );
  expect(now.play(`select said('unlocked', 'n', 20)`)).toContain(
    'You Can Ask For Your Cashout Now.'
  );
  now.play(`select l_promo('p', 0.5); select l_fee('p', 100); select l_settle('p');`);
  expect(now.play(`select said('unlocked', 'p', 20)`)).toMatch(/It Is Paid From \w+ 15\.$/);
});

it('an agent cannot walk free chips out of the side door before his cashout could open', () => {
  now.play(
    `select l_new('s', 4); select l_promo('s', 20); select l_fee('s', 80); select l_settle('s');`
  );
  // The fees are paid, so only the wait stands between him and the chips.
  expect(now.wallet('s')).toMatchObject({ promo: 0 });
  expect(now.play(`select side('s', 20)`)).toMatch(
    /REFUSED Free Chips And What You Won .* Through A Cashout Request\. Cashouts Open For You On/
  );
  expect(now.play(`select bal('s')`)).toMatch(/^20(\.0+)?$/);
});

it('what he bought, or brought from his own agent wallet, he may take back on any day', () => {
  now.play(`select l_new('w', 4); select l_promo('w', 20); select l_fee('w', 80); select l_settle('w');
    select l_dep('w', 30, 'agent_send', 'self'); select l_dep('w', 10);`);
  expect(now.play(`select side('w', 25)`)).toBe('ALLOWED');
  expect(now.play(`select side('w', 15)`)).toBe('ALLOWED');
  expect(now.play(`select side('w', 0.01)`)).toContain('REFUSED');
});

it('a player with no promo, and a depositor past his 14 days, are never asked', () => {
  now.play(`select l_new('z', 1); update club_members set chip_balance = 40 where user_id = lu('z');
    select l_new('v'); select l_dep('v', 60); select l_promo('v', 10); select l_fee('v', 40); select l_settle('v');
    select l_buy('v','small',20); select l_hand('v','small',20,0); select l_leave('v','small');`);
  expect(now.play(`select side('z', 40)`)).toBe('ALLOWED');
  expect(now.play(`select side('v', 70)`)).toBe('ALLOWED');
});

it('a promo whose chips are still in play is not closed as spent; an empty one is', () => {
  now.play(`select l_new('t'); select l_promo('t', 10); select l_new('u'); select l_promo('u', 10);
    update club_members set chip_balance = 0 where user_id in (lu('t'), lu('u'));
    update ca_promo_play_through_grants set cycle_started_at = now() - interval '2 hours', granted_at = now() - interval '2 hours' where user_id in (lu('t'), lu('u'));
    update ca_promo_principal_custody c set kind = 'event', entity_id = md5('ev')::uuid
      from ca_promo_play_through_grants g where g.id = c.grant_id and g.user_id = lu('t');
    select fn_ca_promo_close_busted_dust_grants(100);`);
  const reason = (who: string) =>
    now.play(
      `select coalesce(close_reason, 'open') from ca_promo_play_through_grants where user_id = lu('${who}')`
    );
  expect(reason('t')).toBe('open');
  expect(reason('u')).toBe('spent');
});

it('forty promos that end together are one warning a day, and crumbs are none', () => {
  now.play(`select l_new('r'); select l_promo('r', 5) from generate_series(1, 40);
    select l_new('c'); select l_promo('c', 0.4);
    update ca_promo_play_through_grants set cycle_started_at = now() - interval '27 days', granted_at = now() - interval '27 days',
      expires_at = now() + interval '6 days' + (random() * interval '10 hours') where user_id in (lu('r'), lu('c'));`);
  const sweep = () => now.play(`select fn_ca_promo_send_expiry_reminders(100)`);
  const later = (days: number) =>
    now.play(`update ca_promo_play_through_grants set expires_at = expires_at - interval '${days} days' where user_id = lu('r');
      update ca_promo_expiry_reminders set sent_at = sent_at - interval '${days} days';
      update promo_notice_expiry_48h set sent_at = sent_at - interval '${days} days';`);
  expect(sweep()).toBe('1');
  expect(sweep()).toBe('0');
  later(4.6);
  expect(sweep()).toBe('1');
  later(1);
  expect(sweep()).toBe('1');
  expect(sweep()).toBe('0');
  const heard = JSON.parse(
    now.play(`select json_agg(json_build_array(user_id = lu('r'), message, data->>'grants')) from notifications
      where data->>'milestone' like 'expiry_%'`)
  );
  expect(heard.sort()).toEqual([
    [
      true,
      '200 Free Chips Start To Expire Within 24 Hours. Finish Paying The Fees To Keep Them.',
      '40',
    ],
    [
      true,
      '200 Free Chips Start To Expire Within 48 Hours. Finish Paying The Fees To Keep Them.',
      '40',
    ],
    [
      true,
      '200 Free Chips Start To Expire Within 7 Days. Finish Paying The Fees To Keep Them.',
      '40',
    ],
  ]);
});

it('players with a crumb, or warned today, never take a place from one who is due', () => {
  now.play(`update ca_promo_play_through_grants set expires_at = now() + interval '20 days' where closed_at is null;
    select l_new('q' || i) from generate_series(1, 3) i; select l_promo('q' || i, 0.3) from generate_series(1, 3) i;
    select l_new('k'); select l_promo('k', 6); select l_promo('k', 7);
    select l_new('d'); select l_promo('d', 1);
    update ca_promo_play_through_grants set cycle_started_at = now() - interval '27 days', granted_at = now() - interval '27 days',
      expires_at = now() + interval '5 days' where user_id in (lu('q1'), lu('q2'), lu('q3'), lu('k'));
    update ca_promo_play_through_grants set cycle_started_at = now() - interval '27 days', granted_at = now() - interval '27 days',
      expires_at = now() + interval '6 days' where user_id = lu('d');
    insert into ca_promo_expiry_reminders (grant_id, window_kind, notification_id)
      select id, '7d', gen_random_uuid() from ca_promo_play_through_grants where user_id = lu('k') and amount = 6;`);
  // Four players stand in front of him, and the run has room for one.
  expect(now.play(`select fn_ca_promo_send_expiry_reminders(1)`)).toBe('1');
  expect(
    now.play(
      `select message from notifications where user_id = lu('d') and data->>'milestone' = 'expiry_7d'`
    )
  ).toBe('1 Free Chip Expires Within 7 Days. Finish Paying The Fees To Keep It.');
  expect(now.play(`select fn_ca_promo_send_expiry_reminders(1)`)).toBe('0');
});

it('a warning waits for 9 AM, unless the promo ends before that would help him', () => {
  now.play(`update ca_promo_play_through_grants set expires_at = now() + interval '20 days' where closed_at is null;
    select l_new('n1'); select l_promo('n1', 5); select l_new('n2'); select l_promo('n2', 5);
    update ca_promo_play_through_grants set cycle_started_at = now() - interval '29 days', granted_at = now() - interval '29 days',
      expires_at = now() + interval '23 hours' where user_id = lu('n1');
    update ca_promo_play_through_grants set cycle_started_at = now() - interval '29 days', granted_at = now() - interval '29 days',
      expires_at = now() + interval '13 hours' where user_id = lu('n2');`);
  const told = (who: string) =>
    now.play(
      `select count(*) from notifications where user_id = lu('${who}') and data->>'milestone' = 'expiry_24h'`
    );
  for (const hour of [20, 23, 3, 8]) {
    now.play(`${warningsAt(hour)}; select fn_ca_promo_send_expiry_reminders(100);`);
    expect([hour, told('n1'), told('n2')]).toEqual([hour, '0', '1']);
  }
  now.play(`${warningsAt(9)}; select fn_ca_promo_send_expiry_reminders(100);`);
  expect([told('n1'), told('n2')]).toEqual(['1', '1']);
  now.play(warningsAt(12));
});

it('one chip is one Free Chip', () => {
  now.play(`select l_new('o');`);
  expect(now.play(`select said('received', 'o', 1)`)).toMatch(
    /^You Got 1 Free Chip\. Play With It Right Away\. Pay 4 In Fees To Cash It Out, Then 2x In Fees On What You Win With It\./
  );
  expect(now.play(`select said('received', 'o', 1.5)`)).toMatch(
    /^You Got 1\.5 Free Chips\. Play With All/
  );
  expect(now.play(`select said('unlocked', 'o', 1)`)).toMatch(
    /^You Paid The Fees On 1 Free Chip\./
  );
});

it('the 2x is reported on its own, and starts only when the 4x is paid', () => {
  now.play(`select l_new('x'); select l_dep('x', 5); select l_promo('x', 100);
    select l_buy('x','small',55); select l_hand('x','small',55,55); select l_leave('x','small');`);
  const bar = () => JSON.parse(now.play(`select fn_ca_promo_profit_summary(cl(), lu('x'))`));
  now.play(`select l_fee('x', 399); select l_settle('x');`);
  expect(bar()).toMatchObject({
    winnings_fee_target: 100,
    winnings_fee_progress: 0,
    winnings_fee_remaining: 100,
  });
  now.play(`select l_fee('x', 41); select l_settle('x');`);
  expect(bar()).toMatchObject({ winnings_fee_progress: 40, winnings_fee_remaining: 60 });
});

it('a Horse is never written a notice, so no charge waits for its words; a person still is', () => {
  // WHY THIS BROKE (2026-12-25): the words read the player's whole chip history. For a Horse that took up to
  // 6 s inside a tournament purchase, and the finished text was thrown away because a Horse has no inbox.
  now.play(`CREATE TABLE words_asked(who uuid);
    ALTER FUNCTION smarter_private.promo_rule_words(text,uuid,uuid,uuid[],text,numeric,numeric) RENAME TO promo_rule_words_real;
    CREATE FUNCTION smarter_private.promo_rule_words(m text, c uuid, u uuid, g uuid[], f text, a numeric, b numeric)
      RETURNS text LANGUAGE plpgsql AS $$ BEGIN INSERT INTO public.words_asked VALUES (u);
        RETURN smarter_private.promo_rule_words_real(m, c, u, g, f, a, b); END $$;
    select l_new('horse'); update profiles set is_horse = true where id = lu('horse'); select l_new('person');`);
  for (const who of ['horse', 'person'])
    now.play(`select l_promo('${who}', 20); select l_fee('${who}', 80); select l_settle('${who}');
      -- What production's trigger on the closed promo calls.
      select fn_ca_promo_emit_notice(id, 'unlocked', 20, fee_target, fee_target)
        from ca_promo_play_through_grants where user_id = lu('${who}') and close_reason = 'met';`);
  const asked = (who: string) =>
    Number(now.play(`select count(*) from words_asked where who = lu('${who}')`));
  const unlocked = (who: string) =>
    now.play(`select count(*) || ' ' || count(m.notification_id) from ca_promo_notice_milestones m
      join ca_promo_play_through_grants g on g.id = m.grant_id
     where g.user_id = lu('${who}') and m.milestone = 'unlocked' and g.close_reason = 'met'`);
  expect(asked('horse')).toBe(0);
  expect(unlocked('horse')).toBe('1 0');
  expect(asked('person')).toBeGreaterThan(0);
  expect(unlocked('person')).toBe('1 1');
  expect(
    now.play(
      `select message from notifications where user_id = lu('person') and data->>'milestone' = 'unlocked'`
    )
  ).toMatch(/^You Paid The Fees On 20 Free Chips\./);
});

it('no notice says unlock, and the owner report counts what was freed', () => {
  const texts = fix.replace(/--.*$/gm, '').match(/'[^'\n]*'/g) ?? [];
  expect(texts.filter((t) => /\bUnlock|Cashed Out Now/.test(t))).toEqual([]);
  expect(pick(fix, 'public.fn_ca_promo_roi_summary')).toMatch(
    /sum\(c\.freed\), 0\), 2\) AS unlocked/
  );
});
