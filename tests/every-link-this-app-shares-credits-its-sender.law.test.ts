/**
 * LAW: EVERY LINK THIS APP SHARES CREDITS ITS SENDER (2026-12-22).
 *
 * bubbaflex's friend signed up and landed under the club owner. It was not the
 * first report. Two things in this app helped lose referrers: the profile
 * Referral panel shared a random code signup cannot read and counted a table
 * nothing writes, and the agent invite could share a raw user id. Both are pinned
 * here. Placement has its own law: a-join-reads-the-recorded-referral-first.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const rows: Record<string, { data?: unknown; count?: number; error: unknown }> = {};
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const query: Record<string, unknown> = {
        then: (done: (v: unknown) => unknown) => Promise.resolve(rows[table]).then(done),
      };
      for (const m of ['select', 'limit', 'maybeSingle']) query[m] = () => query;
      query.eq = (column: string, value: string) => {
        if (column === 'status')
          query.then = (done: (v: unknown) => unknown) =>
            Promise.resolve(rows[`${table}:${value}`]).then(done);
        return query;
      };
      return query;
    },
    rpc: vi.fn(),
  },
}));
vi.mock('../src/core/MasterBus', () => ({ masterBus: { emit: vi.fn(), subscribe: vi.fn() } }));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import { referralService } from '../src/services/ReferralService';
import { inviteSignupUrl } from '../src/components/auth/InviteSignupRedirect';

const src = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const code = (p: string) =>
  src(p)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

describe('the profile Referral panel', () => {
  beforeEach(() => {
    rows.profiles = { data: { player_number: '1033598' }, error: null };
    rows.referrals = { count: 12, error: null };
    rows['referrals:completed'] = { count: 11, error: null };
    rows.diamond_transactions = { data: [{ amount: 500 }, { amount: 500 }], error: null };
  });

  it('shows the player number and the referrals actually on record', async () => {
    expect(await referralService.getStats('u')).toEqual({
      code: '1033598',
      totalReferrals: 12,
      milestoneReferrals: 11,
      totalDiamondsEarned: 1000,
    });
  });

  it('offers no code when the number could not be read', async () => {
    rows.profiles = { data: null, error: new Error('down') };
    expect((await referralService.getStats('u')).code).toBe('');
  });

  it('opens Create An Account with that number and never invents a code', () => {
    const panel = code('src/components/social/ReferralDashboard.tsx');
    expect(panel).toContain('/auth/signup?ref=${encodeURIComponent(stats.code)}');
    expect(panel).toContain('disabled={!stats.code}');
    expect(code('src/services/ReferralService.ts')).not.toMatch(/referral_codes|Math\.random/);
  });
});

describe('an invite link a signed-out friend opens', () => {
  it('reaches signup with the sender, on the bare invite page too', () => {
    expect(inviteSignupUrl('/invite/25450', '?ref=1033598')).toContain('ref=1033598');
    expect(inviteSignupUrl('/invite/25450', '?ref=KingFish')).toContain('ref=KingFish');
    expect(inviteSignupUrl('/tournaments/x', '?i=NC5YKRJ')).toContain('invite=NC5YKRJ');
    for (const path of ['invite', 'invite/:clubId', '/i/:code']) {
      // From this route's path to the end of its opening guard tag.
      const [, after = ''] = src('src/App.tsx').split(`path="${path}"`);
      const guard = after.split('<AuthGuard')[1]?.split('\n')[0] ?? '';
      expect(guard, path).toContain('publicFallback={<InviteSignupRedirect />}');
    }
  });

  it('never carries a raw user id as the referrer', () => {
    expect(code('src/components/agent/PlayerInviteModal.tsx')).not.toMatch(/\|\| agentUserId/);
  });
});
