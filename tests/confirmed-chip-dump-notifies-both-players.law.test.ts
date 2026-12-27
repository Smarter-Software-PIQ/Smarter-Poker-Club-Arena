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
    expect(dms[1].content).toContain('Transferred To hbre');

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

  it('leaves a notice that was already sent as it was worded, and sends a new one through the same door', () => {
    // Production's fn_send_message_once: one request is one message, and the same request with
    // other words is refused. This world had no such function, so the install that met it on
    // December 26 (both players told by hand the day before) was refused and held every engine swap.
    now.play(`
      create table public.messenger_send_requests(
        sender_id uuid, request_id uuid, conversation_id uuid, payload_hash text, message_id uuid,
        created_at timestamptz default now(), primary key (sender_id, request_id));
      create function public.fn_send_message_once(p_conversation_id uuid, p_sender_id uuid, p_request_id uuid,
        p_content text, p_message_type text default 'text', p_metadata jsonb default '{}'::jsonb)
      returns jsonb language plpgsql as $f$
      declare r public.messenger_send_requests; h text := md5(p_conversation_id::text || p_content || p_metadata::text); m uuid;
      begin
        insert into public.messenger_send_requests(sender_id, request_id, conversation_id, payload_hash)
          values (p_sender_id, p_request_id, p_conversation_id, h) on conflict do nothing;
        select * into strict r from public.messenger_send_requests
         where sender_id = p_sender_id and request_id = p_request_id for update;
        if r.payload_hash <> h or r.conversation_id <> p_conversation_id then
          raise exception 'Message Request Conflicts With Previous Send' using errcode = '23505';
        end if;
        if r.message_id is not null then return jsonb_build_object('message_id', r.message_id); end if;
        insert into public.social_messages(conversation_id, sender_id, content, message_type, media_metadata)
          values (p_conversation_id, p_sender_id, p_content, p_message_type, p_metadata) returning id into m;
        update public.messenger_send_requests set message_id = m
         where sender_id = p_sender_id and request_id = p_request_id;
        return jsonb_build_object('message_id', m);
      end $f$;
    `);
    const id = caseId('h_zero_held');
    const sent = `select count(*) || ':' || md5(string_agg(m.content, '|' order by m.id::text)) from public.social_messages m
       where m.media_metadata->>'kind' = 'chip_dump_confirmed_notice' and m.media_metadata->>'case_id' = '${id}'`;
    now.play(`
      insert into public.messenger_send_requests(sender_id, request_id, conversation_id, payload_hash, message_id)
      select m.sender_id, md5('chip-dump-confirmed-official:${id}:' || p.user_id)::uuid, m.conversation_id, 'other words', m.id
        from public.social_messages m
        join public.social_conversation_participants p on p.conversation_id = m.conversation_id and p.user_id <> m.sender_id
       where m.media_metadata->>'kind' = 'chip_dump_confirmed_notice' and m.media_metadata->>'case_id' = '${id}';`);
    const before = now.play(sent + ';');
    expect(before.startsWith('2:')).toBe(true);
    expect(
      JSON.parse(now.play(`select public.fn_ca_chip_dump_notify_confirmed_players('${id}');`))
    ).toMatchObject({ notified: 2 });
    expect(now.play(sent + ';')).toBe(before);

    now.play(hand('h_through_the_door', 'p3', 'p4', 25));
    const fresh = caseId('h_through_the_door');
    expect(as(uid('dan'), `select fn_ca_chip_dump_confirm('${fresh}');`)).toMatchObject({
      success: true,
      notified_players: 2,
    });
    as(uid('dan'), `select fn_ca_chip_dump_confirm('${fresh}');`);
    expect(
      now.play(`select count(*) || ':' || count(r.message_id) from public.social_messages m
        left join public.messenger_send_requests r on r.message_id = m.id
       where m.media_metadata->>'kind' = 'chip_dump_confirmed_notice' and m.media_metadata->>'case_id' = '${fresh}';`)
    ).toBe('2:2');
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
