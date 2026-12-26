/**
 * LAW: PROMO CHIPS RECEIVED NOTICES ARE SHORT WITH A REASON, AND AGENTS/STAFF NEVER
 * RECEIVE REFERRAL PROMO CHIPS (2026-12-26).
 *
 * Owner direction (2026-12-26):
 * 1. "Promo Chips Received" notifications state only how many free chips were received,
 *    why they were received, and that they were added to the wallet to play right now.
 *    No fee/playthrough/cashout-date copy appears in the received notification.
 * 2. Agents, super agents, sub agents, owners, co-owners, and admins (club or platform)
 *    never receive promo chips for referrals; referrals join their downline only.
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

let story: PromoStory;
beforeAll(() => {
  story = PromoStory.start(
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
  story.play(readFileSync('tests/fixtures/promo-scenarios/events-story.sql', 'utf8'));
  story.play(`CREATE SCHEMA IF NOT EXISTS smarter_private;
    CREATE TABLE IF NOT EXISTS public.notifications(id uuid, user_id uuid, type text, title text,
      message text, link text, action_url text, data jsonb);
    CREATE TABLE IF NOT EXISTS public.promo_notice_expiry_48h(grant_id uuid PRIMARY KEY,
      notification_id uuid UNIQUE, sent_at timestamptz NOT NULL DEFAULT clock_timestamp());
    CREATE TABLE IF NOT EXISTS public.unions(id uuid PRIMARY KEY, owner_id uuid);
    CREATE TABLE IF NOT EXISTS public.union_clubs(union_id uuid, club_id uuid);
    CREATE TABLE IF NOT EXISTS public.growth_play_chip_grants(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      amount integer NOT NULL,
      source text NOT NULL,
      idempotency_key text UNIQUE NOT NULL,
      counterparty_user_id uuid,
      note text,
      status text NOT NULL DEFAULT 'pending',
      posted_at timestamptz,
      op_id uuid,
      error text
    );
    ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_admin boolean DEFAULT false;
    ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS role text;
    INSERT INTO public.unions(id, owner_id) VALUES('fade0000-0000-0000-0000-000000000001', gen_random_uuid()) ON CONFLICT DO NOTHING;
    INSERT INTO public.union_clubs(union_id, club_id) VALUES('fade0000-0000-0000-0000-000000000001', cl()) ON CONFLICT DO NOTHING;`);
  story.play(
    pick(
      sql('promo_deposits_are_asked_for_reloaded'),
      'smarter_private.promo_winnings_play_through'
    )
  );
  story.play(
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
    story.play(pick(sql('_promo_chips_cash_out_at_4x_in_one_piece'), name));
  story.migrate('_promo_notices_say_what_the_cashier_will_do.sql');
  story.migrate('_a_horses_promo_notice_is_not_written.sql');
  story.migrate('_promo_received_notice_short_and_staff_excluded_from_referrals.sql');
}, 240_000);
afterAll(() => story?.stop(), 120_000);

it('received notice states only chips, reason, and wallet availability with no fee/cashout copy', () => {
  story.play(`select l_new('p1', 2); select l_promo('p1', 10);`);
  const plural = story.play(
    `select smarter_private.promo_rule_words('received', cl(), lu('p1'), ARRAY[]::uuid[], 'Your Referral Of Sam', 10, 40)`
  );
  expect(plural).toBe(
    'You Received 10 Free Chips From Your Referral Of Sam. They Were Added To Your Wallet And You Can Play With Them Right Now.'
  );
  expect(plural).not.toMatch(/In Fees|Still Owe|Cashouts Open|2x/i);

  const singular = story.play(
    `select smarter_private.promo_rule_words('received', cl(), lu('p1'), ARRAY[]::uuid[], 'Plinko', 1, 4)`
  );
  expect(singular).toBe(
    'You Received 1 Free Chip From Plinko. It Was Added To Your Wallet And You Can Play With It Right Now.'
  );
});

it('fn_ca_promo_emit_notice derives a reason when app.promo_campaign_title is unset and uses it when set', () => {
  story.play(`select l_new('p2');
    select l_promo('p2', 10);`);
  const g1 = story.play(
    `select id from ca_promo_play_through_grants where user_id = lu('p2') order by created_at desc limit 1`
  );
  story.play(`select fn_ca_promo_emit_notice('${g1}', 'received', 10, 0, 40);`);
  const msg1 = story.play(
    `select message from notifications where user_id = lu('p2') order by id limit 1`
  );
  expect(msg1).toBe(
    'You Received 10 Free Chips From Your Club. They Were Added To Your Wallet And You Can Play With Them Right Now.'
  );

  story.play(`select l_new('p3'); select l_promo('p3', 25);`);
  const g2 = story.play(
    `select id from ca_promo_play_through_grants where user_id = lu('p3') order by created_at desc limit 1`
  );
  story.play(`begin;
    select set_config('app.promo_campaign_title', 'VIP Signup', true);
    select fn_ca_promo_emit_notice('${g2}', 'received', 25, 0, 100);
    commit;`);
  const msg2 = story.play(
    `select message from notifications where user_id = lu('p3') order by id limit 1`
  );
  expect(msg2).toBe(
    'You Received 25 Free Chips From VIP Signup. They Were Added To Your Wallet And You Can Play With Them Right Now.'
  );
});

it('midway_referral_is_player excludes agents, super agents, sub agents, owners, co-owners, and admins', () => {
  for (const role of ['agent', 'super_agent', 'sub_agent', 'owner', 'co_owner', 'admin']) {
    story.play(
      `select l_new('r_${role}'); update club_members set role = '${role}', status = 'active' where user_id = lu('r_${role}');`
    );
    expect(
      story.play(`select smarter_private.midway_referral_is_player(lu('r_${role}'))`),
      role
    ).toBe('f');
  }
  story.play(
    `select l_new('plat_admin'); update profiles set is_admin = true where id = lu('plat_admin');`
  );
  expect(story.play(`select smarter_private.midway_referral_is_player(lu('plat_admin'))`)).toBe(
    'f'
  );

  story.play(
    `select l_new('reg_player'); update club_members set role = 'player', status = 'active' where user_id = lu('reg_player');`
  );
  expect(story.play(`select smarter_private.midway_referral_is_player(lu('reg_player'))`)).toBe(
    't'
  );

  const denied = JSON.parse(
    story.play(
      `select public.fn_growth_apply_play_grant(lu('r_owner'), 1000, 'arena_referral_referrer', 'arena_referral_referrer:test-owner', lu('reg_player'), 'test')`
    )
  );
  expect(denied).toMatchObject({ granted: false, reason: 'players_only', status: 'ineligible' });
  expect(story.play(`select count(*) from public.growth_play_chip_grants`)).toBe('0');
});
