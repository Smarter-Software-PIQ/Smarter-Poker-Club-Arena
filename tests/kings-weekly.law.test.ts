import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const sql = readFileSync(
  'supabase/migrations/20261229134710_kings_weekly_opt_in_and_verified_referral_agents.sql',
  'utf8'
);

it('rates each source at earning time and documents the same payer in both settlement paths', () => {
  for (const name of [
    'fn_calculate_cash_rakeback_periods',
    'fn_rakeback_split_write',
    'fn_rakeback_split_check',
    'fn_settle_accounting_rakeback_stage',
    'fn_settle_accounting_rakeback_window',
  ]) {
    const patch = sql.split('DO $edit$').find((part) => part.includes("('public." + name + '('));
    expect(patch).toContain('smarter_private.kings_weekly_rate(');
    expect(patch).toContain('earned_at');
  }
  expect(sql).toContain('p_at < program.starts_at');
  expect(sql).toContain('effective_at<=p_at');
  expect(sql).toContain('qualified_at<=p_at');
  expect(sql).toContain('offered>0.10 AND offered>=tier');
  expect(sql).toContain('THEN 0.20 ELSE 0.10');
  expect(sql).toContain('WHEN r.club_rate IS NULL THEN r.member_agent END AS funding_agent');
});

it('requires four verified referrals, settles before changing roles and reserves one private chat', () => {
  const flow = sql.split('CREATE FUNCTION smarter_private.kings_verified_milestone')[1];
  expect(flow).toContain('NOT smarter_private.users_share_verified_phone');
  expect(flow).toContain('IF verified<4 THEN RETURN');
  expect(flow.indexOf('settle_one_club_referrer_rake')).toBeGreaterThan(0);
  expect(
    flow.indexOf("apply_club_role(true,cid,p_player,'agent',host_id,0.30,0,true,0)")
  ).toBeGreaterThan(flow.indexOf('settle_one_club_referrer_rake'));
  expect(flow).toContain('cm.agent_id IS NULL OR cm.agent_id=host_id');
  expect(sql).toContain('starts_at timestamptz UNIQUE');
  expect(sql).toContain("tz constant text:='America/Chicago'");
  expect(sql).toContain('generate_series(0,1) day_offset CROSS JOIN generate_series(0,47)');
  expect(sql).toContain('uid IS DISTINCT FROM p_account');
  expect(sql).toContain('REVOKE ALL ON FUNCTION smarter_private.apply_club_role');
});

it('publishes each changed assignment without rebuilding the staff group for every player', () => {
  const event = sql.split('CREATE OR REPLACE FUNCTION public.fn_club_staff_notice_role_event()')[1];
  const transfer = event.split("IF TG_TABLE_NAME='club_members' AND TG_OP='UPDATE' THEN")[1];
  const [onlyAssignment, changedRole] = transfer.split('RETURN NULL;', 2);
  expect(onlyAssignment).toContain(
    "(prior->>'agent_id')::uuid IS DISTINCT FROM (current_row->>'agent_id')::uuid"
  );
  expect(onlyAssignment).toContain('IS NOT DISTINCT FROM');
  for (const key of [
    'club_id',
    'user_id',
    'role',
    'status',
    'is_active',
    'membership_lifecycle_status',
  ]) {
    expect(onlyAssignment).toContain("prior->>'" + key + "'");
    expect(onlyAssignment).toContain("current_row->>'" + key + "'");
  }
  expect(onlyAssignment).toContain(
    "fn_publish_club_notice_access((current_row->>'club_id')::uuid,(current_row->>'user_id')::uuid)"
  );
  expect(onlyAssignment).not.toContain('fn_sync_club_staff_notice_group');
  expect(changedRole).toContain("fn_sync_club_staff_notice_group((current_row->>'club_id')::uuid)");
  expect(sql.indexOf(event)).toBeLessThan(sql.indexOf('DO $existing$'));
});

it('sends one inbound owner receipt per reserved Central slot, including the Arena handle', () => {
  const booking = readFileSync(
    'supabase/migrations/20261229165346_kings_meeting_owner_messenger_receipt.sql',
    'utf8'
  );
  expect(sql).toContain('player uuid PRIMARY KEY, host uuid');
  expect(booking).toContain('WHERE player=uid FOR UPDATE');
  expect(booking).toContain("pg_advisory_xact_lock(hashtextextended('kings-meetings',0))");
  expect(booking).toContain('WHERE booked.starts_at=slot');
  const write = booking.indexOf('SET starts_at=p_slot WHERE player=uid');
  const send = booking.indexOf('fn_send_club_welcome_text(cid,meeting.host,uid,');
  expect(booking.indexOf('IF meeting.starts_at IS NOT NULL')).toBeGreaterThan(0);
  expect(write).toBeGreaterThan(booking.indexOf('IF meeting.starts_at IS NOT NULL'));
  expect(send).toBeGreaterThan(write);
  expect(booking).toContain("coalesce(nullif(btrim(p.alias),''),nullif(btrim(p.username),''))");
  expect(booking).toContain('FROM public.profiles p WHERE p.id=uid');
  expect(booking.slice(send)).toContain('regexp_replace(screen_name');
  expect(booking).toContain("tz constant text:='America/Chicago'");
  expect(booking.slice(send)).toContain('p_slot AT TIME ZONE tz');
  expect(booking.slice(send)).toContain('FMMonth FMDD, YYYY "at" FMHH12:MI AM');
  expect(booking.slice(send)).toContain("sent->>'status' IS DISTINCT FROM 'sent' THEN RAISE");
});
