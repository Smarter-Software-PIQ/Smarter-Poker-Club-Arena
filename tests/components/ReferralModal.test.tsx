import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import ReferralModal from '../../src/components/social/ReferralModal';
import * as ClubReferralRakeService from '../../src/services/ClubReferralRakeService';

vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const props = {
  isOpen: true,
  onClose: vi.fn(),
  referralCode: '123456',
  referralLink: 'https://smarter.poker/invite/test',
  totalReferrals: 7,
};

const sampleSummary: ClubReferralRakeService.ClubReferralRakeSummary = {
  clubId: '11111111-1111-4111-8111-111111111111',
  ratePct: 20,
  isAgent: false,
  isDiamondClub: false,
  eligible: true,
  referrerPhoneVerified: true,
  referrerEmailVerified: true,
  referrerFullyVerified: true,
  totalReferrals: 2,
  verifiedReferrals: 1,
  agentGoalTarget: 4,
  agentGoalRatePct: 40,
  agentGoalProgress: 2,
  agentGoalReached: false,
  agentRequest: null,
  autoPayoutSchedule: 'Every Monday Morning',
  totalCashRake: 120,
  totalTournamentFees: 30,
  totalRake: 150,
  totalEarned: 30,
  totalClaimed: 10,
  pendingUnverifiedAmount: 10,
  claimableAmount: 20,
  referrerClaimableAmount: 15,
  downlineClaimableAmount: 5,
  referrals: [
    {
      userId: 'u-1',
      username: 'AceHigh',
      joinedAt: '2026-12-01T00:00:00Z',
      cashRake: 80,
      tournamentFees: 20,
      totalRake: 100,
      earned20Pct: 20,
      unsettled20Pct: 20,
      downlineSharePct: 25,
      downlineEffectivePct: 5,
      phoneVerified: true,
      emailVerified: true,
      fullyVerified: true,
    },
    {
      userId: 'u-2',
      username: 'RiverShark',
      joinedAt: '2026-12-02T00:00:00Z',
      cashRake: 40,
      tournamentFees: 10,
      totalRake: 50,
      earned20Pct: 10,
      unsettled20Pct: 10,
      downlineSharePct: 0,
      downlineEffectivePct: 0,
      phoneVerified: false,
      emailVerified: true,
      fullyVerified: false,
    },
  ],
  recentClaims: [{ id: 'c-1', amount: 10, createdAt: '2026-12-10T00:00:00Z' }],
};

describe('Referral details', () => {
  it('displays the 20% referral rake offer, Monday schedule, and never the retired 5% copy', () => {
    render(<ReferralModal {...props} />);
    expect(screen.getByText('20% Rake')).toBeTruthy();
    expect(screen.getByText('20% Of Their Rake Forever!')).toBeTruthy();
    expect(screen.getByText(/Paid Automatically Every Monday Morning/i)).toBeTruthy();
    expect(screen.queryByText(/5% Rake/i)).toBeNull();
    expect(screen.queryByText(/5% Of Their Rake/i)).toBeNull();
  });

  it('does not invent a zero total when the read is unavailable', () => {
    render(<ReferralModal {...props} totalReferrals={null} />);
    expect(screen.getByText('Unavailable')).toBeTruthy();
  });

  it('shows the supplied actual referral count', () => {
    render(<ReferralModal {...props} />);
    expect(screen.getByText('7')).toBeTruthy();
  });

  it('allows Escape to dismiss the dialog', () => {
    const onClose = vi.fn();
    render(<ReferralModal {...props} onClose={onClose} />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('reports clipboard refusal without claiming success', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('Denied')) },
    });
    render(<ReferralModal {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy', exact: true }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('Could Not Be Copied')
    );
    expect(screen.queryByText('Copied!')).toBeNull();
  });

  it('tracks referrals, shows verification status, saves 0-50% downline rakeback split, and claims', async () => {
    const getSummarySpy = vi
      .spyOn(ClubReferralRakeService, 'getClubReferralRakeSummary')
      .mockResolvedValueOnce(sampleSummary)
      .mockResolvedValueOnce({
        ...sampleSummary,
        referrals: [
          { ...sampleSummary.referrals[0], downlineSharePct: 50, downlineEffectivePct: 10 },
          sampleSummary.referrals[1],
        ],
      })
      .mockResolvedValueOnce({
        ...sampleSummary,
        totalClaimed: 30,
        claimableAmount: 0,
        referrerClaimableAmount: 0,
        downlineClaimableAmount: 0,
      });
    const checkUnverifiedSpy = vi
      .spyOn(ClubReferralRakeService, 'checkClubReferralUnverified')
      .mockResolvedValue(undefined);
    const setSplitSpy = vi
      .spyOn(ClubReferralRakeService, 'setClubReferralDownlineRakeback')
      .mockResolvedValue({ success: true, downlineSharePct: 50, downlineEffectivePct: 10 });
    const claimSpy = vi.spyOn(ClubReferralRakeService, 'claimClubReferralRake').mockResolvedValue({
      success: true,
      claimId: 'c-2',
      amount: 15,
      grossSettled: 20,
      downlinePaid: 5,
      newBalance: 515,
      totalEarned: 30,
      totalClaimed: 30,
      claimableAmount: 0,
    });

    render(<ReferralModal {...props} clubId={sampleSummary.clubId} />);

    await waitFor(() => expect(screen.getByText('Ready Now / Monday Auto')).toBeTruthy());
    expect(getSummarySpy).toHaveBeenCalledWith(sampleSummary.clubId);
    expect(checkUnverifiedSpy).toHaveBeenCalledWith(sampleSummary.clubId);
    expect(screen.getByText('2 / 4 Referrals')).toBeTruthy();
    expect(screen.getByText(/Refer 2 More Players To Unlock Agent Status At 40%/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Track Referrals & Rakeback \(2\)/i }));
    expect(screen.getByText('AceHigh')).toBeTruthy();
    expect(screen.getByText('RiverShark')).toBeTruthy();
    expect(screen.getByText('Phone Unverified')).toBeTruthy();

    const select = screen.getByLabelText('Downline Rakeback For AceHigh');
    fireEvent.change(select, { target: { value: '50' } });
    await waitFor(() => expect(setSplitSpy).toHaveBeenCalledWith(sampleSummary.clubId, 'u-1', 50));

    fireEvent.click(screen.getByRole('button', { name: 'Add To Balance' }));
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain(
        'Added 15 Chips To Your Balance (5 Sent As Downline Rakeback)!'
      )
    );
    expect(claimSpy).toHaveBeenCalledWith(sampleSummary.clubId);
  });

  it('unlocks Request Agent (40%) once 4+ referrals are reached and submits the request', async () => {
    vi.spyOn(ClubReferralRakeService, 'checkClubReferralUnverified').mockResolvedValue(undefined);
    vi.spyOn(ClubReferralRakeService, 'getClubReferralRakeSummary')
      .mockResolvedValueOnce({
        ...sampleSummary,
        totalReferrals: 4,
        agentGoalProgress: 4,
        agentGoalReached: true,
      })
      .mockResolvedValueOnce({
        ...sampleSummary,
        totalReferrals: 4,
        agentGoalProgress: 4,
        agentGoalReached: true,
        agentRequest: {
          id: 'req-1',
          status: 'pending',
          requestedCommissionRate: 0.4,
          referralCountAtRequest: 4,
          createdAt: '2026-12-22T00:00:00Z',
          reviewedAt: null,
          reviewNote: null,
        },
      });
    const reqSpy = vi
      .spyOn(ClubReferralRakeService, 'requestClubAgentFromReferrals')
      .mockResolvedValue({
        success: true,
        alreadyPending: false,
        requestId: 'req-1',
        status: 'pending',
        requestedCommissionRate: 0.4,
      });

    render(<ReferralModal {...props} clubId={sampleSummary.clubId} />);

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Request Agent (40%)' })).toBeTruthy()
    );
    fireEvent.click(screen.getByRole('button', { name: 'Request Agent (40%)' }));
    await waitFor(() => expect(reqSpy).toHaveBeenCalledWith(sampleSummary.clubId));
    await waitFor(() =>
      expect(screen.getByText(/40% Agent Request Pending Club Owner Review/i)).toBeTruthy()
    );
  });

  it('hides Add To Balance and Agent Goal for active club agents to prevent double-dipping', async () => {
    vi.spyOn(ClubReferralRakeService, 'checkClubReferralUnverified').mockResolvedValue(undefined);
    vi.spyOn(ClubReferralRakeService, 'getClubReferralRakeSummary').mockResolvedValue({
      ...sampleSummary,
      isAgent: true,
      eligible: false,
      claimableAmount: 0,
      referrerClaimableAmount: 0,
      downlineClaimableAmount: 0,
    });

    render(<ReferralModal {...props} clubId={sampleSummary.clubId} />);

    await waitFor(() =>
      expect(screen.getByText(/Active Club Agents Earn Their Agent Commission Rate/i)).toBeTruthy()
    );
    expect(screen.queryByRole('button', { name: 'Add To Balance' })).toBeNull();
    expect(screen.queryByLabelText('Agent Upgrade Goal')).toBeNull();
  });
});
