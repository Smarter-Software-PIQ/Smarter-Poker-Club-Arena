/**
 * LAW: CHIP DUMP ALERTS AND REVIEWS REPORT FRIENDS/REFERRALS ASSOCIATIONS AND
 * DELIVER THE FULL HAND REPLAYER WITH BOTH DEALT HANDS (2026-12-25).
 *
 * Dan, 2026-12-25:
 *   1. "YOU NEED TO ALSO INCLUDE IN THIS MESSAGE IF THE TWO PLAYERS ARE
 *       ASSOCIATED TO EACH OTHER WITH FRINEDS, OR REFERRALS."
 *   2. "AND THE LINK / REPORT SHOULD ALSO INCLUDE THE 'HAND REPLAYER' WHERE THE
 *       HAND IS PLAYED BACK USING THE HAND SHARE / REPLAYER TO SHOW ME THE
 *       ACTION AND THE TWO HAND THAT WERE INVOLVED FOR REVIEW AND INSPECTION"
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PROMO_EVENTS,
  PROMO_NEIGHBOURS,
  PROMO_RULES,
  PROMO_WORLD,
} from './helpers/promoRulesInForce';
import { PromoStory } from './helpers/promoStory';

const FLOOR_RULE = '_a_chip_dump_under_20_is_never_flagged_and_a_real_one_reaches.sql';
const ASSOC_REPLAY_RULE = '_chip_dump_associations_and_hand_replay.sql';
const BEFORE = readFileSync(
  join(__dirname, 'fixtures/promo-scenarios/chip-dump-before-20261225.sql'),
  'utf8'
);

let now: PromoStory;

const hand = (key: string, from: string, to: string, lost: number) => `
  select x_hand('${key}','${from}','${to}',${lost},'');`;
const caseId = (key: string) =>
  now.play(`select id from ca_promo_integrity_cases where hand_id=md5('${key}')::uuid;`);
const uid = (who: string) => now.play(`select lu('${who}');`);
const as = (who: string, sql: string) => JSON.parse(now.play(`set lab.me='${who}'; ${sql}`));
const messages = () =>
  now
    .play(`select replace(content,E'\\n','|') from social_messages order by created_at;`)
    .split('\n')
    .filter(Boolean);

beforeAll(() => {
  now = PromoStory.start(PROMO_RULES, PROMO_NEIGHBOURS);
  now.play(PROMO_EVENTS + PROMO_WORLD);
  for (const step of [
    '_promo_only_cashouts_are_approved_from_the_15th.sql',
    '_players_and_owners_hear_before_a_promo_deadline.sql',
  ])
    now.migrate(step);
  now.play(BEFORE);

  // Add the production friend, referral, club-invite and hand-replay tables.
  now.play(`
    alter table public.profiles add column if not exists referred_by uuid;
    alter table public.club_members add column if not exists invited_by uuid,
      add column if not exists agent_id uuid;
    create table if not exists public.friendships(
      id uuid default gen_random_uuid() primary key,
      user_id uuid not null,
      friend_id uuid not null,
      status text not null default 'accepted',
      created_at timestamptz default now()
    );
    create table if not exists public.friend_requests(
      id uuid default gen_random_uuid() primary key,
      sender_id uuid not null,
      recipient_id uuid not null,
      status text not null default 'pending',
      created_at timestamptz default now()
    );
    create table if not exists public.referrals(
      id uuid default gen_random_uuid() primary key,
      referrer_id uuid not null,
      referee_id uuid not null,
      status text default 'completed',
      created_at timestamptz default now()
    );
    create table if not exists public.club_invite_attributions(
      id uuid default gen_random_uuid() primary key,
      code text not null,
      club_id uuid not null,
      inviter_id uuid not null,
      user_id uuid not null,
      status text default 'joined',
      joined_at timestamptz default now()
    );
    create table if not exists public.hand_history(
      id uuid primary key,
      table_id uuid,
      tournament_id uuid,
      hand_number bigint,
      game_variant text,
      small_blind numeric,
      big_blind numeric,
      pot_size numeric,
      rake_amount numeric default 0,
      bbj_amount numeric default 0,
      button_seat integer default 1,
      started_at timestamptz default now(),
      created_at timestamptz default now(),
      ended_at timestamptz default now(),
      community_cards jsonb default '[]'::jsonb,
      community_cards2 jsonb,
      community_cards3 jsonb,
      rit_boards jsonb,
      players jsonb default '[]'::jsonb,
      actions jsonb default '[]'::jsonb,
      winners jsonb default '[]'::jsonb,
      winners_by_board jsonb,
      hole_cards jsonb default '{}'::jsonb,
      showdown jsonb default '[]'::jsonb,
      pots jsonb default '[]'::jsonb,
      bomb_pot jsonb,
      kill_pot jsonb
    );
    create table if not exists public.ca_hand_facts(
      hand_id uuid not null,
      user_id uuid not null,
      hole_cards jsonb,
      primary key (hand_id, user_id)
    );
    create table if not exists public.hand_discards(
      id uuid default gen_random_uuid() primary key,
      table_id uuid,
      hand_number bigint,
      user_id uuid,
      discarded_card jsonb
    );

    insert into public.profiles(id, username, created_at, is_horse)
    values (lu('megan'), 'Megannicole', now() - interval '30 days', false)
    on conflict do nothing;

    -- Shawn and hbre were both referred by Megannicole under club invite SP5JPBK.
    update public.profiles set referred_by = lu('megan') where id in (lu('shawn'), lu('hbre'));
    insert into public.club_invite_attributions(code, club_id, inviter_id, user_id, status)
    values
      ('SP5JPBK', cl(), lu('megan'), lu('shawn'), 'joined'),
      ('SP5JPBK', cl(), lu('megan'), lu('hbre'), 'joined');

    -- Record the actual PLO5 hand for h2269, including unshown/dealt cards in ca_hand_facts.
    insert into public.hand_history(
      id, table_id, hand_number, game_variant, small_blind, big_blind, pot_size, rake_amount,
      button_seat, community_cards, players, actions, winners, hole_cards, showdown
    ) values (
      md5('h2269')::uuid, lt('small'), 63388169, 'plo5', 0.10, 0.25, 45.75, 0.31, 1,
      '["6clubs","6diamonds","Kclubs","6hearts","Qdiamonds"]'::jsonb,
      jsonb_build_array(
        jsonb_build_object('seat', 1, 'userId', lu('hbre'), 'username', 'hbre', 'stack', 49.32),
        jsonb_build_object('seat', 2, 'userId', lu('shawn'), 'username', 'shawn', 'stack', 0)
      ),
      jsonb_build_array(
        jsonb_build_object('seat', 1, 'stage', 'preflop', 'action', 'sb', 'amount', 0.1, 'userId', lu('hbre')),
        jsonb_build_object('seat', 2, 'stage', 'preflop', 'action', 'bb', 'amount', 0.25, 'userId', lu('shawn')),
        jsonb_build_object('seat', 2, 'stage', 'turn', 'action', 'all_in', 'amount', 22.75, 'userId', lu('shawn'), 'publicNode', jsonb_build_object('heavy', true)),
        jsonb_build_object('seat', 1, 'stage', 'turn', 'action', 'call', 'amount', 22.75, 'userId', lu('hbre'))
      ),
      jsonb_build_array(jsonb_build_object('userId', lu('hbre'), 'amount', 45.44, 'potIndex', 0)),
      '{}'::jsonb,
      '[]'::jsonb
    );
    insert into public.ca_hand_facts(hand_id, user_id, hole_cards) values
      (md5('h2269')::uuid, lu('shawn'), '["Ks","Ts","Td","9h","5s"]'::jsonb),
      (md5('h2269')::uuid, lu('hbre'), '["Js","9c","8d","6s","3h"]'::jsonb);
  `);

  // Pre-existing open case delivered before the upgrade.
  now.play(hand('h2269', 'shawn', 'hbre', 22.69));
  now.migrate(FLOOR_RULE);
  now.play('select fn_ca_chip_dump_alert_drain(20);');

  // Install the associations + hand replayer upgrade.
  now.migrate(ASSOC_REPLAY_RULE);
}, 240_000);

afterAll(() => {
  now?.stop();
});

describe('chip dump associations and hand replayer', () => {
  it('backfills open undecided alerts with Friends and Referrals association', () => {
    const existing = messages().filter((m) => m.includes('shawn Lost 22.69 Promo Chips To hbre'));
    expect(existing).toHaveLength(1);
    expect(existing[0]).toContain('Player Association: YES (Referrals)');
    expect(existing[0]).toContain('Friends: No');
    expect(existing[0]).toContain('Referrals: Yes, Both Referred By Megannicole (Invite SP5JPBK)');
  });

  it('does not falsely associate two players who only share the house staff account', () => {
    now.play(`
      update public.profiles set referred_by = lu('dan') where id in (lu('p3'), lu('p4'));
      insert into public.friendships(user_id, friend_id, status) values
        (lu('p3'), lu('dan'), 'accepted'),
        (lu('p4'), lu('dan'), 'accepted');
    `);
    now.play(hand('h_unassoc', 'p3', 'p4', 25));
    const sent = messages().find((m) => m.includes('p3 Lost 25 Promo Chips To p4')) || '';
    expect(sent).toContain('Player Association: None Found');
    expect(sent).toContain('Friends: No');
    expect(sent).toContain('Referrals: No');
  });

  it('reports direct friendships, friend requests, mutual non-staff friends, and direct referrals', () => {
    now.play(`
      insert into public.friendships(user_id, friend_id, status)
        values (lu('p1'), lu('p2'), 'accepted');
      insert into public.friend_requests(sender_id, recipient_id, status)
        values (lu('p5'), lu('p6'), 'pending');
      insert into public.friendships(user_id, friend_id, status) values
        (lu('p7'), lu('p9'), 'accepted'),
        (lu('p8'), lu('p9'), 'accepted');
      insert into public.referrals(referrer_id, referee_id, status)
        values (lu('p10'), lu('p11'), 'completed');
    `);
    now.play(hand('h_friends', 'p1', 'p2', 30));
    now.play(hand('h_req', 'p5', 'p6', 30));
    now.play(hand('h_mutual', 'p7', 'p8', 30));
    now.play(hand('h_direct_ref', 'p10', 'p11', 30));

    const msgFriends = messages().find((m) => m.includes('p1 Lost 30 Promo Chips To p2')) || '';
    expect(msgFriends).toContain('Player Association: YES (Friends)');
    expect(msgFriends).toContain('Friends: Yes, Friends On Smarter.Poker');

    const msgReq = messages().find((m) => m.includes('p5 Lost 30 Promo Chips To p6')) || '';
    expect(msgReq).toContain('Player Association: YES (Friends)');
    expect(msgReq).toContain('Friend Request (p5 To p6, Pending)');

    const msgMutual = messages().find((m) => m.includes('p7 Lost 30 Promo Chips To p8')) || '';
    expect(msgMutual).toContain('Mutual Friends (1): p9');

    const msgRef = messages().find((m) => m.includes('p10 Lost 30 Promo Chips To p11')) || '';
    expect(msgRef).toContain('Player Association: YES (Referrals)');
    expect(msgRef).toContain('Referrals: Yes, p10 Referred p11');
  });

  it('delivers the full Hand Replayer payload and both players hole cards only to authorized reviewers', () => {
    const id = caseId('h2269');
    for (const denied of ['p1', 'shawn', 'hbre']) {
      expect(as(uid(denied), `select fn_ca_chip_dump_review('${id}');`)).toEqual({
        success: false,
        error: 'This Review Is Not Available To You',
      });
    }

    const review = as(uid('dan'), `select fn_ca_chip_dump_review('${id}');`);
    expect(review.success).toBe(true);
    expect(review.association).toMatchObject({
      associated: true,
      friends_associated: false,
      referrals_associated: true,
      referrals: 'Yes, Both Referred By Megannicole (Invite SP5JPBK)',
    });
    expect(review.hand_replay.row.hand_number).toBe(63388169);
    // Heavy engine-internal publicNode blobs are stripped from the wire payload.
    expect(review.hand_replay.row.actions[2].publicNode).toBeUndefined();
    // Both players' dealt hole cards arrive in private_hole_cards even when unshown in hand_history.
    expect(review.hand_replay.private_hole_cards[uid('shawn')]).toEqual([
      'Ks',
      'Ts',
      'Td',
      '9h',
      '5s',
    ]);
    expect(review.hand_replay.private_hole_cards[uid('hbre')]).toEqual([
      'Js',
      '9c',
      '8d',
      '6s',
      '3h',
    ]);
  });
});
