/**
 * LAW: CONFIRMING A CHIP DUMP NOTIFIES BOTH PLAYERS THROUGH SMARTER.POKER
 * OFFICIAL, AND THE REVIEW ROUTE / DOCK / REPLAYER STAY HARDENED (2026-12-26).
 *
 * Dan, 2026-12-25 / 2026-12-26:
 *   1. "I've confirmed the chip dump, send notifications to both players
 *       through the smarter.poker official account"
 *   2. "ONCE YOU ARE COMPLETED AND VERIFIED THAT EVERY SINGLE FIX WAS HARD
 *       CODED AND FIXED (WITHOUT PATCHES) YOU NEED TO GO BACK THROUGH EACH ONE,
 *       FIGURE OUT WHY IT BROKE AND HOW. THEN HARDEN EACH AND EVERY ONE OF THE
 *       ISSUES THAT YOU FIXED SO THEY CAN'T BREAK OR REGRESS AGAIN!"
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PROMO_EVENTS,
  PROMO_NEIGHBOURS,
  PROMO_RULES,
  PROMO_WORLD,
} from './helpers/promoRulesInForce';
import { PromoStory } from './helpers/promoStory';

const ROOT = resolve(__dirname, '..');
const FLOOR_RULE = '_a_chip_dump_under_20_is_never_flagged_and_a_real_one_reaches.sql';
const ASSOC_REPLAY_RULE = '_chip_dump_associations_and_hand_replay.sql';
const CONFIRM_NOTICE_RULE = '_confirmed_chip_dump_official_player_notices.sql';
const BEFORE = readFileSync(
  join(__dirname, 'fixtures/promo-scenarios/chip-dump-before-20261225.sql'),
  'utf8'
);

// The live send function, so a notice meets the real request receipts.
const SEND_ONCE = (() => {
  const sql = readFileSync(
    join(ROOT, 'scripts/ci/fixtures/messenger-notification/live-functions.sql'),
    'utf8'
  );
  const from = sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_send_message_once(');
  const quote = sql.slice(from).match(/AS (\$\w*\$)/)![1];
  const close = sql.indexOf(quote, sql.indexOf(quote, from) + quote.length);
  return `${sql.slice(from, close + quote.length)};`;
})();
const HAND_SENT = 'OFFICIAL NOTICE (sent by hand) Transferred To hbre';

let now: PromoStory;

const hand = (key: string, from: string, to: string, lost: number) => `
  select x_hand('${key}','${from}','${to}',${lost},'');`;
const caseId = (key: string) =>
  now.play(`select id from ca_promo_integrity_cases where hand_id=md5('${key}')::uuid;`);
const uid = (who: string) => now.play(`select lu('${who}');`);
const as = (who: string, sql: string) => JSON.parse(now.play(`set lab.me='${who}'; ${sql}`));

beforeAll(() => {
  now = PromoStory.start(PROMO_RULES, PROMO_NEIGHBOURS);
  now.play(PROMO_EVENTS + PROMO_WORLD);
  for (const step of [
    '_promo_only_cashouts_are_approved_from_the_15th.sql',
    '_players_and_owners_hear_before_a_promo_deadline.sql',
  ])
    now.migrate(step);
  now.play(BEFORE);

  now.play(`
    create table if not exists public.invoice_reminder_settings(
      id boolean default true primary key,
      enabled boolean default true,
      system_sender_id uuid
    );
    create table if not exists public.social_conversations(
      id uuid default gen_random_uuid() primary key,
      is_group boolean default false,
      is_request boolean default false,
      context_entity_id uuid,
      created_at timestamptz default now(),
      updated_at timestamptz default now(),
      last_message_at timestamptz default now(),
      last_message_preview text
    );
    create table if not exists public.social_conversation_participants(
      id uuid default gen_random_uuid() primary key,
      conversation_id uuid not null,
      user_id uuid not null,
      context_entity_id uuid,
      joined_at timestamptz default now()
    );
    create table if not exists public.messenger_blocked(
      blocker_id uuid not null,
      blocked_id uuid not null,
      primary key (blocker_id, blocked_id)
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

    insert into public.invoice_reminder_settings(id, enabled, system_sender_id)
    select true, true, r.sender_user_id
      from public.bug_report_routing r
     where r.id
    on conflict (id) do update set system_sender_id = excluded.system_sender_id;

    insert into public.hand_history(id, table_id, hand_number, game_variant, small_blind, big_blind, pot_size)
    values (md5('h_zero_held')::uuid, lt('small'), 63388169, 'plo5', 0.10, 0.25, 45.75);
  `);

  now.migrate(FLOOR_RULE);
  now.migrate(ASSOC_REPLAY_RULE);

  // Case 1: confirmed BEFORE the official-notice migration, with recipient's
  // own held custody already moved to 0 (the exact Shawn954 -> hbre3zy state).
  now.play(hand('h_zero_held', 'shawn', 'hbre', 22.69));
  const preId = caseId('h_zero_held');
  now.play(`
    update public.ca_promo_integrity_custody
       set user_id = lu('p9')
     where case_id = '${preId}' and user_id = lu('hbre');
  `);
  as(uid('dan'), `select fn_ca_chip_dump_confirm('${preId}');`);

  // The sender's notice was already delivered by hand, under the same request key
  // and with other wording (production, 2026-12-25; the first install refused it).
  now.play(`
    create table public.messenger_send_requests(
      sender_id uuid not null,
      request_id uuid not null,
      conversation_id uuid not null,
      payload_hash text not null,
      message_id uuid,
      notification_ids uuid[],
      created_at timestamptz default now(),
      primary key (sender_id, request_id)
    );
    alter table public.social_messages add column if not exists request_id uuid;
    create or replace function public.fn_messenger_send_allowed(uuid, uuid)
      returns boolean language sql as 'select true';
    ${SEND_ONCE}
    with c as (
      insert into public.social_conversations default values returning id
    ), s as (
      select system_sender_id as id from public.invoice_reminder_settings where id
    ), p as (
      insert into public.social_conversation_participants(conversation_id, user_id)
      select c.id, s.id from c, s union all select c.id, lu('shawn') from c
    )
    select 1;
    select public.fn_send_message_once(
      (select conversation_id from public.social_conversation_participants where user_id = lu('shawn')),
      (select system_sender_id from public.invoice_reminder_settings where id),
      md5('chip-dump-confirmed-official:' || '${preId}' || ':' || lu('shawn')::text)::uuid,
      '${HAND_SENT}', 'system',
      jsonb_build_object('kind', 'chip_dump_confirmed_notice', 'case_id', '${preId}', 'role', 'source')
    );
  `);

  // Install the official-notice upgrade (backfills already-confirmed cases too).
  now.migrate(CONFIRM_NOTICE_RULE);
}, 240_000);

afterAll(() => {
  now?.stop();
}, 120_000);

describe('confirmed chip dump official player notifications and surface hardening', () => {
  it('backfills already-confirmed cases even when recipient held balance moved to zero', () => {
    const preId = caseId('h_zero_held');
    const officialSender = now.play(
      'select system_sender_id from public.invoice_reminder_settings where id;'
    );

    const dms = JSON.parse(
      now.play(`
        select coalesce(jsonb_agg(jsonb_build_object(
          'sender_id', m.sender_id,
          'role', m.media_metadata->>'role',
          'content', m.content
        ) order by m.media_metadata->>'role'), '[]'::jsonb)
        from public.social_messages m
        where m.media_metadata->>'kind' = 'chip_dump_confirmed_notice'
          and m.media_metadata->>'case_id' = '${preId}';
      `)
    );
    expect(dms).toHaveLength(2);
    expect(dms[0].sender_id).toBe(officialSender);
    expect(dms[0].role).toBe('recipient');
    expect(dms[0].content).toContain('OFFICIAL NOTICE: Confirmed Promo Chip Dump');
    expect(dms[0].content).toContain('Hand #63388169');
    expect(dms[0].content).toContain('Received From shawn');
    expect(dms[1].sender_id).toBe(officialSender);
    expect(dms[1].role).toBe('source');
    // Already delivered: kept exactly as sent, not refused and not sent twice.
    expect(dms[1].content).toBe(HAND_SENT);

    const bells = JSON.parse(
      now.play(`
        select coalesce(jsonb_agg(jsonb_build_object(
          'user_id', n.user_id,
          'title', n.title,
          'link', n.link,
          'role', n.data->>'role'
        ) order by n.data->>'role'), '[]'::jsonb)
        from public.notifications n
        where n.data->>'review_case_id' = '${preId}'
          and n.data->>'event' = 'source_review_confirmed';
      `)
    );
    expect(bells).toHaveLength(2);
    expect(bells.map((b: { user_id: string }) => b.user_id).sort()).toEqual(
      [uid('shawn'), uid('hbre')].sort()
    );
    for (const bell of bells) {
      expect(bell.title).toBe('Official Notice: Confirmed Promo Chip Dump');
      expect(bell.link).toMatch(/^\/hub\/messenger\?c=/);
    }
  });

  it('notifies both players from Smarter.Poker Official on every new confirmation and never double-sends', () => {
    now.play(hand('h_new_confirm', 'p1', 'p2', 25));
    const id = caseId('h_new_confirm');

    const first = as(uid('dan'), `select fn_ca_chip_dump_confirm('${id}');`);
    expect(first).toMatchObject({
      success: true,
      case_id: id,
      held: 25,
      notified_players: 2,
    });

    const second = as(uid('dan'), `select fn_ca_chip_dump_confirm('${id}');`);
    expect(second).toMatchObject({
      success: true,
      case_id: id,
      already_confirmed: true,
    });

    const dmCount = Number(
      now.play(`
        select count(*) from public.social_messages m
        where m.media_metadata->>'kind' = 'chip_dump_confirmed_notice'
          and m.media_metadata->>'case_id' = '${id}';
      `)
    );
    const bellCount = Number(
      now.play(`
        select count(*) from public.notifications n
        where n.data->>'review_case_id' = '${id}'
          and n.data->>'event' = 'source_review_confirmed';
      `)
    );
    const pushCount = Number(
      now.play(`
        select count(*) from public.push_outbox o
        where o.recipient_user_id in (lu('p1'), lu('p2'))
          and o.title = 'Official Notice: Confirmed Promo Chip Dump';
      `)
    );
    expect(dmCount).toBe(2);
    expect(bellCount).toBe(2);
    expect(pushCount).toBe(2);

    // Each player has a dedicated direct 1-on-1 main-inbox thread (is_group=false, is_request=false).
    const convFlags = now.play(`
      select count(distinct c.id) || ':' || bool_or(c.is_group)::text || ':' || bool_or(c.is_request)::text
      from public.social_messages m
      join public.social_conversations c on c.id = m.conversation_id
      where m.media_metadata->>'kind' = 'chip_dump_confirmed_notice'
        and m.media_metadata->>'case_id' = '${id}';
    `);
    expect(convFlags).toBe('2:false:false');
  });

  it('pins the hardened client route, stale-build reload, folded-seat replayer reveal, and dock URL links', () => {
    const appSrc = readFileSync(join(ROOT, 'src/App.tsx'), 'utf8');
    expect(appSrc).toContain('path="chip-review/:caseId"');

    const notFoundSrc = readFileSync(join(ROOT, 'src/pages/NotFoundPage.tsx'), 'utf8');
    expect(notFoundSrc).toContain('readServedBuildInfo()');
    expect(notFoundSrc).toContain('hardReload()');
    expect(notFoundSrc).toContain('ca-not-found-reloaded-for');

    const seatSlotSrc = readFileSync(join(ROOT, 'src/components/table/SeatSlot.tsx'), 'utf8');
    expect(seatSlotSrc).toContain('(player.showCards && (player.holeCards?.length ?? 0) > 0)');
    expect(seatSlotSrc).toContain(
      "player.status === 'folded' && player.showCards && player.holeCards?.length ? ' seat__cards--folded' : ''"
    );

    const chipReviewSrc = readFileSync(join(ROOT, 'src/pages/ChipReviewPage.tsx'), 'utf8');
    expect(chipReviewSrc).toContain('inspectAllCards: true');
    expect(chipReviewSrc).toContain('boards.length > 1 ? `Board ${boardIndex + 1}`');
    expect(chipReviewSrc).toContain('to={`/chip-review/${other.case_id}`}');

    const dockChatSrc = readFileSync(
      join(ROOT, 'src/components/messenger/dock/MessengerChat.jsx'),
      'utf8'
    );
    expect(dockChatSrc).toContain('renderDockBodyWithLinks(body)');
    expect(dockChatSrc).toContain('className="dock-message-link"');
  });
});
