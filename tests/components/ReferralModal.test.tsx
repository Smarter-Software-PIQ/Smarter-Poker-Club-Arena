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
  isOwnerOrAdmin: false,
  isDiamondClub: false,
  eligible: true,
  referrerPhoneVerified: true,
  referrerEmailVerified: true,
  referrerFullyVerified: true,
  defaultDownlineSharePct: 0,
  totalReferrals: 2,
  verifiedReferrals: 1,
  agentGoalTarget: 4,
  agentGoalRatePct: 40,
  agentGoalProgress: 1,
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
      sharedPhoneBlocked: false,
      canNudge: false,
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
      sharedPhoneBlocked: false,
      canNudge: true,
    },
  ],
  recentClaims: [{ id: 'c-1', amount: 10, createdAt: '2026-12-10T00:00:00Z' }],
  recentPayouts: [
    {
      id: 'p-1',
      payoutMode: 'monday_auto',
      refereeUsername: 'AceHigh',
      gross20PctAmount: 10,
      referrerAmount: 7.5,
      refereeAmount: 2.5,
      downlineSharePct: 25,
      createdAt: '2026-12-14T10:20:00Z',
    },
  ],
};

describe('Referral details', () => {
  it('displays the 20% referral rake offer, Monday schedule, and never the retired 5% copy', () => {
    render(<ReferralModal {...props} />);
    const banner = screen.getByText('10 Chips').closest('.rfc__gift')!;
    expect(banner).toHaveTextContent('Per Friend Who Joins And Verifies Phone & Email');
    expect(banner).toHaveTextContent('New Friends Get25 Chips');
    expect(banner).toHaveTextContent('At Signup After Joining And Verifying Their Phone');
    expect(banner).toHaveTextContent('20%Rakeback');
    expect(screen.getByText('20% Rake')).toBeTruthy();
    expect(screen.getByText('20% Of Their Rake Forever!')).toBeTruthy();
    expect(screen.getByText(/Paid Automatically Every Monday Morning/i)).toBeTruthy();
    expect(screen.queryByText(/5% Rake/i)).toBeNull();
    expect(screen.queryByText(/5% Of Their Rake/i)).toBeNull();
  });

  it('puts the invitation ahead of tracking and keeps the current rate visible if art fails', async () => {
    vi.spyOn(ClubReferralRakeService, 'checkClubReferralUnverified').mockResolvedValue(undefined);
    vi.spyOn(ClubReferralRakeService, 'getMyDownlineRakeback').mockResolvedValue(null);
    vi.spyOn(ClubReferralRakeService, 'getClubReferralRakeSummary').mockResolvedValue({
      ...sampleSummary,
      ratePct: 40,
      isAgent: true,
    });
    const { container } = render(<ReferralModal {...props} clubId={sampleSummary.clubId} />);
    const share = screen.getByRole('button', { name: 'Share' });
    expect(
      share.compareDocumentPosition(screen.getByText('Your Total Referrals')) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    await screen.findByText('40% Rake');
    const banner = container.querySelector('.rfc__gift img') as HTMLImageElement;
    expect(banner.src).toContain('promo-banner-welcome-back-');
    fireEvent.error(banner);
    expect(banner.src).toContain('promo-banner-fallback-');
    expect(banner.parentElement?.textContent).toContain('40%');
    expect(banner.parentElement).toHaveTextContent('Eligible Players Get10 Chips');
    expect(banner.parentElement).toHaveTextContent('25 Chips');
  });

  it('uses the active campaign amount for each verified friend', () => {
    render(<ReferralModal {...props} referralAmount={15} />);
    expect(screen.getByText('15 Chips')).toBeVisible();
    expect(screen.queryByText('10 Chips')).toBeNull();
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

  it('tracks referrals, saves default & per-player splits, nudges unverified referrals, and claims', async () => {
    vi.spyOn(ClubReferralRakeService, 'getMyDownlineRakeback').mockResolvedValue(null);
    const getSummarySpy = vi
      .spyOn(ClubReferralRakeService, 'getClubReferralRakeSummary')
      .mockResolvedValue(sampleSummary);
    const checkUnverifiedSpy = vi
      .spyOn(ClubReferralRakeService, 'checkClubReferralUnverified')
      .mockResolvedValue(undefined);
    const setDefaultSpy = vi
      .spyOn(ClubReferralRakeService, 'setClubReferralDefaultDownlineRakeback')
      .mockResolvedValue({ success: true, downlineSharePct: 25, downlineEffectivePct: 5 });
    const setSplitSpy = vi
      .spyOn(ClubReferralRakeService, 'setClubReferralDownlineRakeback')
      .mockResolvedValue({
        success: true,
        downlineSharePct: 10,
        downlineEffectivePct: 2,
        settledPrior: true,
      });
    const nudgeSpy = vi
      .spyOn(ClubReferralRakeService, 'nudgeClubReferralVerification')
      .mockResolvedValue({ success: true });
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
    expect(screen.getByText('1 / 4 Verified')).toBeTruthy();
    const goal = screen.getByLabelText('Agent Upgrade Goal');
    expect(goal).toHaveTextContent('Once You Refer 4 Or More Verified Players');
    expect(goal).toHaveTextContent('This 40% Offer Requires Club Owner Approval');
    expect(goal).toHaveTextContent('Agents Generally Start At 30% Rakeback On Their Own Play');
    expect(goal).toHaveTextContent('Everyone In Their Downline');
    expect(goal).toHaveTextContent('The More Players You Add, The Higher Your Rate Can Go');

    fireEvent.change(screen.getByLabelText('Default Downline Rakeback For New Referrals'), {
      target: { value: '25' },
    });
    await waitFor(() => expect(setDefaultSpy).toHaveBeenCalledWith(sampleSummary.clubId, 25));

    fireEvent.click(screen.getByRole('button', { name: /Track Referrals & Rakeback \(2\)/i }));
    expect(screen.getByText('AceHigh')).toBeTruthy();
    expect(screen.getByText('RiverShark')).toBeTruthy();
    expect(screen.getByText('Phone Unverified')).toBeTruthy();

    // Lowering split reports anti-bait-and-switch prior settlement
    fireEvent.change(screen.getByLabelText('Downline Rakeback For AceHigh'), {
      target: { value: '10' },
    });
    await waitFor(() => expect(setSplitSpy).toHaveBeenCalledWith(sampleSummary.clubId, 'u-1', 10));
    await waitFor(() =>
      expect(screen.getByText(/Settled Accrued Rake At The Prior Split/i)).toBeTruthy()
    );

    // Rate-limited Remind button sends verification nudge
    fireEvent.click(screen.getByRole('button', { name: 'Remind To Verify' }));
    await waitFor(() => expect(nudgeSpy).toHaveBeenCalledWith(sampleSummary.clubId, 'u-2'));

    // Payout History toggle shows Monday Auto breakdown
    fireEvent.click(screen.getByRole('button', { name: /Payout History \(1\)/i }));
    expect(screen.getByText('Monday Auto')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Add To Balance' }));
    await waitFor(() => expect(claimSpy).toHaveBeenCalledWith(sampleSummary.clubId));
    await waitFor(() =>
      expect(
        screen.getByText(/Added 15 Chips To Your Balance \(5 Sent As Downline Rakeback\)!/i)
      ).toBeTruthy()
    );
  });

  it('unlocks Request Agent (40%) once 4+ verified referrals are reached and submits the request', async () => {
    vi.spyOn(ClubReferralRakeService, 'getMyDownlineRakeback').mockResolvedValue(null);
    vi.spyOn(ClubReferralRakeService, 'checkClubReferralUnverified').mockResolvedValue(undefined);
    vi.spyOn(ClubReferralRakeService, 'getClubReferralRakeSummary')
      .mockResolvedValueOnce({
        ...sampleSummary,
        totalReferrals: 4,
        verifiedReferrals: 4,
        agentGoalProgress: 4,
        agentGoalReached: true,
      })
      .mockResolvedValueOnce({
        ...sampleSummary,
        totalReferrals: 4,
        verifiedReferrals: 4,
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

  it('renders downline player incoming rakeback card and 24h missed referral code attach flow', async () => {
    vi.spyOn(ClubReferralRakeService, 'checkClubReferralUnverified').mockResolvedValue(undefined);
    vi.spyOn(ClubReferralRakeService, 'getClubReferralRakeSummary').mockResolvedValue(
      sampleSummary
    );
    vi.spyOn(ClubReferralRakeService, 'getMyDownlineRakeback')
      .mockResolvedValueOnce({
        hasReferrer: false,
        canAttachMissedCode: true,
        downlineSharePct: 0,
        downlineEffectivePct: 0,
        phoneVerified: true,
        emailVerified: true,
        fullyVerified: true,
        pendingAmount: 0,
        totalReceived: 0,
        recentPayouts: [],
      })
      .mockResolvedValueOnce({
        hasReferrer: true,
        canAttachMissedCode: false,
        referrerUsername: 'KingFish',
        downlineSharePct: 50,
        downlineEffectivePct: 10,
        phoneVerified: false,
        emailVerified: true,
        fullyVerified: false,
        pendingAmount: 12,
        totalReceived: 0,
        recentPayouts: [],
      });
    const attachSpy = vi
      .spyOn(ClubReferralRakeService, 'attachMissedClubReferralCode')
      .mockResolvedValue({ success: true, referrerUsername: 'KingFish' });

    render(<ReferralModal {...props} clubId={sampleSummary.clubId} />);

    await waitFor(() => expect(screen.getByLabelText('Enter Referrer Username')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Enter Referrer Username'), {
      target: { value: 'KingFish' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Attach' }));
    await waitFor(() => expect(attachSpy).toHaveBeenCalledWith(sampleSummary.clubId, 'KingFish'));
    await waitFor(() => expect(screen.getByText(/Your Rakeback From KingFish/i)).toBeTruthy());
    expect(screen.getByText(/You Have 12 Chips Waiting!/i)).toBeTruthy();
  });

  it('renders Club Owner Monday dry-run, treasury shortfall alert, and 1-tap 40% Agent approval', async () => {
    vi.spyOn(ClubReferralRakeService, 'checkClubReferralUnverified').mockResolvedValue(undefined);
    vi.spyOn(ClubReferralRakeService, 'getMyDownlineRakeback').mockResolvedValue(null);
    vi.spyOn(ClubReferralRakeService, 'getClubReferralRakeSummary').mockResolvedValue({
      ...sampleSummary,
      isOwnerOrAdmin: true,
    });
    vi.spyOn(ClubReferralRakeService, 'getClubReferralOwnerOverview').mockResolvedValue({
      clubId: sampleSummary.clubId,
      clubTreasury: 50,
      upcomingMondayLiability: 120,
      treasuryShortfall: 70,
      unverifiedHeldTotal: 15,
      totalPaidToDate: 400,
      pendingRequests: [
        {
          id: 'req-owner-1',
          userId: 'u-9',
          playerName: 'Grinder99',
          referralCountAtRequest: 5,
          requestedCommissionRate: 0.4,
          status: 'pending',
          createdAt: '2026-12-22T00:00:00Z',
        },
      ],
      upcomingPayouts: [],
    });
    const reviewSpy = vi
      .spyOn(ClubReferralRakeService, 'reviewClubReferralAgentRequest')
      .mockResolvedValue({
        success: true,
        status: 'approved',
        agentId: 'ag-1',
        attachedPlayers: 5,
        prePromotionSettled: true,
        prePromotionAmount: 22,
      });

    render(<ReferralModal {...props} clubId={sampleSummary.clubId} />);

    await waitFor(() => expect(screen.getByText(/Treasury Shortfall: Add 70 Chips/i)).toBeTruthy());
    expect(screen.getByText('Grinder99')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Approve 40%' }));
    await waitFor(() => expect(reviewSpy).toHaveBeenCalledWith('req-owner-1', 'approved'));
    await waitFor(() =>
      expect(screen.getByText(/Approved 40% Agent! 5 Referred Players Attached\./i)).toBeTruthy()
    );
  });

  it('tells a club owner they earn no referral rake, with no goal, split or claim', async () => {
    vi.spyOn(ClubReferralRakeService, 'getClubReferralRakeSummary').mockResolvedValue({
      ...sampleSummary,
      isClubOwner: true,
      eligible: false,
      ratePct: 0,
      totalEarned: 0,
      pendingUnverifiedAmount: 0,
      claimableAmount: 0,
      referrerClaimableAmount: 0,
      downlineClaimableAmount: 0,
    });
    render(<ReferralModal {...props} clubId={sampleSummary.clubId} />);
    expect(
      await screen.findByText('Club Owners Do Not Earn Referral Rake In Their Own Club.')
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Agent Upgrade Goal')).not.toBeInTheDocument();
    expect(screen.queryByText('Add To Balance')).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText('Default Downline Rakeback For New Referrals')
    ).not.toBeInTheDocument();
  });

  it('hides Add To Balance and Agent Goal for active club agents to prevent double-dipping', async () => {
    vi.spyOn(ClubReferralRakeService, 'getMyDownlineRakeback').mockResolvedValue(null);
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
