import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const io = vi.hoisted(() => ({
  rpc: vi.fn(),
  notice: (_event: unknown) => undefined as void,
  balance: () => undefined as void,
}));
vi.mock('../src/lib/supabase', () => ({
  supabase: { rpc: (...args: unknown[]) => io.rpc(...args) },
}));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../src/core/MasterBus', () => ({
  masterBus: {
    subscribe: (event: string, heard: () => void) => {
      if (event === 'BALANCE_UPDATED') io.balance = heard;
      if (event === 'NOTIFICATION_RECEIVED') io.notice = heard;
      return () => undefined;
    },
  },
}));

import ReferralModal from '../src/components/social/ReferralModal';

const refused = { data: null, error: new Error('refused') };
const answer = {
  data: {
    success: true,
    club_id: 'club-1',
    total_referrals: 3,
    verified_referrals: 1,
    agent_goal_progress: 1,
    agent_goal_target: 4,
  },
  error: null,
};
const summaryIs = (value: unknown) =>
  io.rpc.mockImplementation(async (name: string) =>
    name === 'fn_club_referral_rake_summary' ? value : { data: null, error: null }
  );
const open = () =>
  act(async () => {
    render(
      <ReferralModal
        isOpen
        onClose={() => undefined}
        referralCode="1255"
        referralLink="https://smarter.poker/join"
        totalReferrals={3}
        clubId="club-1"
      />
    );
  });

beforeEach(() => io.rpc.mockReset());
afterEach(cleanup);

describe('the invite dialog never passes a total off as verified friends', () => {
  it('lights one chip per verified friend and refreshes only for the active club', async () => {
    const notice = (club_id: string, grant = false) =>
      io.notice({
        payload: {
          notification: grant
            ? { type: 'promo_play_through', data: { club_id, milestone: 'received' } }
            : { type: 'bonus', data: { source: 'midway_referral', club_id } },
        },
      });
    for (let verified = 0; verified <= 5; verified++) {
      summaryIs({
        ...answer,
        data: {
          ...answer.data,
          total_referrals: verified + 3,
          verified_referrals: verified,
          agent_goal_progress: verified,
        },
      });
      if (!verified) await open();
      else {
        const calls = io.rpc.mock.calls.length;
        await act(async () => notice('club-2'));
        expect(io.rpc).toHaveBeenCalledTimes(calls);
        await act(async () => notice('club-1', verified === 2));
      }
      const bar = screen.getByRole('progressbar');
      expect(bar).toHaveAttribute('aria-valuenow', String(Math.min(4, verified)));
      expect(bar.querySelectorAll('[data-verified]')).toHaveLength(4);
      expect(bar.querySelectorAll('[data-verified="true"]')).toHaveLength(Math.min(4, verified));
      expect(Boolean(screen.queryByText('Request Agent (40%)'))).toBe(verified >= 4);
    }
  });

  it('shows no goal figure and offers a retry when the summary could not be read', async () => {
    summaryIs(refused);
    await open();
    expect(screen.queryByText(/ \/ 4 Verified/)).toBeNull();
    expect(screen.queryByLabelText('Agent Upgrade Goal')).toBeNull();
    expect(screen.getByText('Your Referral Rake Could Not Be Loaded.')).toBeVisible();

    summaryIs(answer);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Try Again' })));
    expect(screen.getByText('1 / 4 Verified')).toBeVisible();
    expect(screen.queryByText('Your Referral Rake Could Not Be Loaded.')).toBeNull();
  });

  it('keeps the figures it read when a later refresh fails', async () => {
    summaryIs(answer);
    await open();
    summaryIs(refused);
    await act(async () => io.balance());
    expect(screen.getByText('1 / 4 Verified')).toBeVisible();
    expect(screen.getByText('Referred Rake')).toBeVisible();
  });
});
