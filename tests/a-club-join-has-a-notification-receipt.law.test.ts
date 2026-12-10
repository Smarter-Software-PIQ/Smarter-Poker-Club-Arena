/**
 * A successful club join and a delivered join notice are separate facts.
 * Native PostgreSQL scenarios prove the behavior. These checks preserve the
 * production wiring and CI coverage that previously let automatic signup and
 * later migration edits bypass that proof.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
const migration = read(
  'supabase/migrations/20261210191912_club_invite_join_notification_receipts.sql'
);
const workflow = read('.github/workflows/a-join-reads-the-recorded-referral-first.yml');
const definitions = new Map(
  [
    ...migration.matchAll(
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+(?:\w+\.)?(\w+)\s*\([\s\S]*?\bAS\s+(\$\w*\$)([\s\S]*?)\2/gi
    ),
  ].map((match) => [match[1].toLowerCase(), match[3]])
);

describe('a club join has a durable notification receipt', () => {
  it('connects automatic, explicit, promotional, and late referral completion', () => {
    for (const door of [
      'fn_join_club_atomic',
      'fn_club_invite_claim',
      'fn_redeem_club_invite_code',
      'fn_ca_signup_bonus',
      'fn_sp_grant_promo_signup_chips',
      'tr_referral_recorded_settles_referral',
    ]) {
      expect(definitions.get(door), door).toContain('fn_club_invite_emit_joined(');
    }
  });

  it('does not infer notification delivery from a joined attribution', () => {
    const redeem = definitions.get('fn_redeem_club_invite_code') ?? '';
    expect(redeem).not.toContain(
      "IF v_changed AND (v_attr.id IS NULL OR v_attr.status IN ('signed_up', 'verified')) THEN"
    );
    const emit = definitions.get('fn_club_invite_emit_joined') ?? '';
    expect(emit).toContain('club_invite_join_notifications');
    expect(emit).toContain('public.notifications');
    expect(emit).toContain('public.push_outbox');
    expect(emit).toContain('last_sqlstate');
    expect(emit).toContain('fn_record_operational_alert(');
  });

  it('runs the real database proof for future migration edits', () => {
    expect(workflow).toMatch(/-\s+['"]?supabase\/migrations\/\*\*/);
    expect(workflow).toContain('scripts/ci/fixtures/signup-notification/**');
    expect(workflow).toContain('python3 scripts/ci/test-recorded-referral-placement.py');
    expect(workflow).not.toMatch(/^\s*(?:schedule|continue-on-error):/m);
  });

  it('keeps deployment and production data out of the native fixture', () => {
    const fixture = read('scripts/ci/fixtures/signup-notification/delivery.sql');
    expect(fixture).toContain('CREATE TABLE public.notifications');
    expect(fixture).toContain('CREATE TABLE public.push_outbox');
    expect(fixture).toContain('FUNCTION public.fn_mirror_notification_to_push_outbox');
    expect(fixture).not.toMatch(/INSERT\s+INTO\s+(?:public\.)?push_subscriptions/i);
  });
});
