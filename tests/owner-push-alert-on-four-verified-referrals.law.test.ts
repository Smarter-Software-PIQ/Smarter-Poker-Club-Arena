import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MIGRATION_PATH = resolve(
  process.cwd(),
  'supabase/migrations/20261223210607_owner_push_alert_on_four_verified_referrals.sql'
);

describe('Law: club owner receives bell + push alert at 4 verified referrals and agent requests are never dropped', () => {
  const sql = readFileSync(MIGRATION_PATH, 'utf8');

  it('creates an idempotent club_referral_milestone_alerts table with RLS and service_role-only grants', () => {
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.club_referral_milestone_alerts');
    expect(sql).toContain('PRIMARY KEY (club_id, referrer_id, milestone_count)');
    expect(sql).toContain(
      'ALTER TABLE public.club_referral_milestone_alerts ENABLE ROW LEVEL SECURITY'
    );
    expect(sql).toContain(
      'REVOKE ALL ON TABLE public.club_referral_milestone_alerts FROM PUBLIC, anon, authenticated'
    );
  });

  it('alerts club owner once at 4 verified referrals via public.notifications (which mirrors to push_outbox)', () => {
    expect(sql).toContain(
      'CREATE OR REPLACE FUNCTION smarter_private.notify_owner_on_referral_milestone'
    );
    expect(sql).toContain('v_verified_count < 4');
    expect(sql).toContain('ON CONFLICT (club_id, referrer_id, milestone_count) DO NOTHING');
    expect(sql).toContain("'referral_agent_goal_reached'");
    expect(sql).toContain('INSERT INTO public.notifications');
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.notify_owner_on_referral_milestone(uuid, uuid) FROM PUBLIC, anon, authenticated'
    );
  });

  it('wires triggers on both club_members (declared as money trigger) and profiles', () => {
    expect(sql).toContain('CREATE TRIGGER trg_club_member_referral_milestone_alert');
    expect(sql).toContain('INSERT INTO public.ca_declared_money_triggers');
    expect(sql).toContain("'trg_club_member_referral_milestone_alert'");
    expect(sql).toContain('CREATE TRIGGER trg_profile_referral_milestone_alert');
  });

  it('replaces broken fn_club_invite_notify calls in agent request/review RPCs with direct notifications inserts', () => {
    expect(sql).toContain("'agent_upgrade_request'");
    expect(sql).toContain("'agent_upgrade_approved'");
    expect(sql).toContain("'agent_upgrade_declined'");
    expect(sql).toContain(
      "position('fn_club_invite_notify' in pg_get_functiondef('public.fn_request_club_agent_from_referrals(uuid)'::regprocedure)) = 0"
    );
    expect(sql).toContain(
      "position('fn_club_invite_notify' in pg_get_functiondef('public.fn_review_club_referral_agent_request(uuid,text,text)'::regprocedure)) = 0"
    );
  });

  it('registers all four notification types in fn_notification_type_pref_key', () => {
    expect(sql).toContain("(''referral_agent_goal_reached'', ''club_announcement'')");
    expect(sql).toContain("(''agent_upgrade_request'', ''club_announcement'')");
    expect(sql).toContain("(''agent_upgrade_approved'', ''club_announcement'')");
    expect(sql).toContain("(''agent_upgrade_declined'', ''club_announcement'')");
  });
});
