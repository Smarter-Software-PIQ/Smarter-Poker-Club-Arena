/**
 * OWNERS EARN NO REFERRAL RAKE, AND REFERRAL NOTICES ARRIVE (Dan, 2026-12-24).
 *
 * KingFish owns Deep Stack Society and carried 832,681.58 chips of "held"
 * referral share on its own players. And no referral notice had ever been
 * delivered: each went through fn_club_invite_notify, which drops every type
 * but a join. The behaviour is executed in
 * scripts/ci/test-owners-earn-no-referral-rake.py; this reads the LATEST body
 * of each function, so a later migration that drops a rule fails here.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const DIR = 'supabase/migrations/';
const sources = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql') && f >= '20261221')
  .sort()
  .map((f) => readFileSync(DIR + f, 'utf8'));

const bodies = new Map<string, string>();
for (const sql of sources)
  for (const m of sql.matchAll(
    /CREATE (?:OR REPLACE )?FUNCTION ([\w.]+)\s*\([\s\S]*?AS (\$\w*\$)[\s\S]*?\2;/g
  ))
    bodies.set(m[1], m[0].replace(/--[^\n]*/g, '').replace(/\s+/g, ' '));

const latest = (name: string): string => {
  const body = bodies.get(name);
  expect(body, name).toBeDefined();
  return body as string;
};

it('refuses the club owner inside the one function that pays', () => {
  const pay = latest('smarter_private.settle_one_club_referrer_rake');
  const refusal = pay.indexOf('v_club.owner_id = p_referrer_id');
  expect(refusal).toBeGreaterThan(-1);
  expect(refusal).toBeLessThan(pay.indexOf('UPDATE public.clubs'));
});

it('leaves the owner out of the Monday run, the club page and the notices', () => {
  expect(latest('smarter_private.settle_club_referral_rake_monday')).toContain(
    'cl.owner_id IS DISTINCT FROM cm.invited_by'
  );
  expect(latest('public.fn_club_referral_owner_overview')).toContain(
    'cm.invited_by <> v_club.owner_id'
  );
  expect(latest('smarter_private.notify_upline_verification_status')).toContain(
    'c.owner_id = p_upline_id'
  );
  expect(latest('public.fn_club_referral_rake_summary')).toMatch(
    /v_club\.owner_id = v_uid THEN v_rate := 0/
  );
});

it('tells only a player referrer that a friend must verify (Dan, 2026-12-24)', () => {
  const door = latest('smarter_private.notify_upline_verification_status');
  const gate = door.indexOf(
    'IF NOT smarter_private.referral_notice_is_for_player(p_upline_id) THEN RETURN false'
  );
  expect(gate).toBeGreaterThan(-1);
  expect(gate).toBeLessThan(door.indexOf('INSERT INTO'));
  // The hourly run skips them too, or they would fill its limit every hour.
  const run = latest('smarter_private.notify_unverified_referrals_batch');
  expect(run).toContain('referral_notice_is_for_player(cm.invited_by)');
  expect(run).toContain('referral_notice_is_for_player(ra.inviter_id)');
});

it('sends no referral notice through the function that drops them', () => {
  const senders = [...bodies].filter(
    ([name, body]) =>
      name !== 'smarter_private.notify_upline_phone_unverified' &&
      /'referral_[a-z_]+'/.test(body) &&
      body.includes('fn_club_invite_notify(')
  );
  expect(senders.map(([name]) => name)).toEqual([]);
});

it('never lets the Monday payout fail in silence', () => {
  const run = latest('smarter_private.settle_club_referral_rake_monday');
  expect(run).toContain('public.fn_platform_frozen()');
  expect(run).toMatch(/IF v_failed > 0 THEN INSERT INTO public\.financial_alerts/);
});

it('never lets a notice decide whether a referral payout happens', () => {
  const pay = latest('smarter_private.settle_one_club_referrer_rake');
  const notices = pay.match(/PERFORM public\.fn_raise_notification\(/g) ?? [];
  const guarded = pay.match(/BEGIN PERFORM public\.fn_raise_notification\(/g) ?? [];
  expect(notices.length).toBe(2);
  expect(guarded.length).toBe(notices.length);
  expect(latest('smarter_private.notify_upline_verification_status')).toContain(
    'EXCEPTION WHEN OTHERS'
  );
});

it('rings nobody at night: the notices a database job raises wait for 9 AM (2026-12-26)', () => {
  expect(latest('smarter_private.notify_unverified_referrals_batch')).toContain(
    "extract(hour FROM now() AT TIME ZONE 'America/Chicago') BETWEEN 9 AND 19"
  );
  expect(latest('public.fn_ca_promo_send_expiry_reminders')).toContain(
    "extract(hour FROM v_now AT TIME ZONE 'America/Chicago') NOT BETWEEN 9 AND 19 THEN RETURN 0"
  );
});
