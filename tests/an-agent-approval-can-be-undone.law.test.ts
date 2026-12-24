/**
 * AN AGENT APPROVAL TAKES ANY PERCENTAGE AND CAN BE UNDONE (Dan, 2026-12-24).
 *
 * Approval was fixed at 40% and one mis-tap moved a whole downline with no way
 * back. The behaviour is executed in
 * scripts/ci/test-agent-approval-and-club-growth.py; this reads the LATEST body
 * of each function, so a later migration that drops a rule fails here.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const DIR = 'supabase/migrations/';
const bodies = new Map<string, string>();
for (const file of readdirSync(DIR)
  .filter((f) => f.endsWith('.sql') && f >= '20261224')
  .sort())
  for (const m of readFileSync(DIR + file, 'utf8').matchAll(
    /CREATE (?:OR REPLACE )?FUNCTION ([\w.]+)\s*\([\s\S]*?AS (\$\w*\$)[\s\S]*?\2;/g
  ))
    bodies.set(m[1], m[0].replace(/--[^\n]*/g, '').replace(/\s+/g, ' '));

const latest = (name: string): string => {
  const body = bodies.get(name);
  expect(body, name).toBeDefined();
  return body as string;
};

it('approves at the percentage the owner chose, through the one reviewed door', () => {
  const approve = latest('public.fn_approve_referral_agent');
  expect(approve).toContain('public.fn_review_club_referral_agent_request(');
  expect(approve).toContain('p_commission_rate > 0.70');
  // A second path that wrote the role itself would skip the held-share payment.
  expect(approve).not.toContain('fn_create_agent(');
  expect(latest('public.fn_review_club_referral_agent_request')).not.toMatch(
    /(?<!approved_commission_rate, )v_req\.requested_commission_rate/
  );
});

it('undoes through the doors that refuse, and reopens under a new id', () => {
  const undo = latest('public.fn_undo_referral_agent');
  expect(undo).toContain('public.fn_reassign_club_members(');
  expect(undo).toContain("public.fn_club_set_member_role(p_club_id, p_user_id, 'player')");
  expect(undo).toContain("interval '24 hours'");
  // The move door answers a repeated id with the old move: reusing the request
  // would approve the player again and move nobody.
  expect(undo).toContain('INSERT INTO public.club_referral_agent_requests');
  expect(undo).not.toMatch(/SET status = (?:CASE|'pending')/);
});

it('tells the owner about unpaid signup chips from the job that already runs', () => {
  expect(latest('public.fn_send_referral_verification_reminders')).toContain(
    'public.fn_tell_owners_about_owed_signup_chips()'
  );
  // A notice, never a payment.
  expect(latest('public.fn_tell_owners_about_owed_signup_chips')).not.toMatch(
    /disburse|chip_transactions|UPDATE public/
  );
});
