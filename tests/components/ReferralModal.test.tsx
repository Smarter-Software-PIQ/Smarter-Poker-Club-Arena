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
  totalReferrals: 2,
  totalCashRake: 120,
  totalTournamentFees: 30,
  totalRake: 150,
  totalEarned: 30,
  totalClaimed: 10,
  claimableAmount: 20,
  referrals: [
    {
      userId: 'u-1',
      username: 'AceHigh',
      joinedAt: '2026-12-01T00:00:00Z',
      cashRake: 80,
      tournamentFees: 20,
      totalRake: 100,
      earned20Pct: 20,
    },
    {
      userId: 'u-2',
      username: 'RiverShark',
      joinedAt: '2026-12-02T00:00:00Z',
      cashRake: 40,
      tournamentFees: 10,
      totalRake: 50,
      earned20Pct: 10,
    },
  ],
  recentClaims: [{ id: 'c-1', amount: 10, createdAt: '2026-12-10T00:00:00Z' }],
};

describe('Referral details', () => {
  it('displays the 20% referral rake offer and never the retired 5% copy', () => {
    render(<ReferralModal {...props} />);
    expect(screen.getByText('20% Rake')).toBeTruthy();
    expect(screen.getByText('20% Of Their Rake Forever!')).toBeTruthy();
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

  it('tracks per-referral rake and lets eligible non-agents add 20% earnings to balance', async () => {
    const getSummarySpy = vi
      .spyOn(ClubReferralRakeService, 'getClubReferralRakeSummary')
      .mockResolvedValueOnce(sampleSummary)
      .mockResolvedValueOnce({
        ...sampleSummary,
        totalClaimed: 30,
        claimableAmount: 0,
      });
    const claimSpy = vi.spyOn(ClubReferralRakeService, 'claimClubReferralRake').mockResolvedValue({
      success: true,
      claimId: 'c-2',
      amount: 20,
      newBalance: 520,
      totalEarned: 30,
      totalClaimed: 30,
      claimableAmount: 0,
    });

    render(<ReferralModal {...props} clubId={sampleSummary.clubId} />);

    await waitFor(() => expect(screen.getByText('Available To Add')).toBeTruthy());
    expect(getSummarySpy).toHaveBeenCalledWith(sampleSummary.clubId);
    expect(screen.getByText('150')).toBeTruthy();
    expect(screen.getByText('30')).toBeTruthy();
    expect(screen.getByText('20')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Track Referrals \(2\)/i }));
    expect(screen.getByText('AceHigh')).toBeTruthy();
    expect(screen.getByText('RiverShark')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Add To Balance' }));
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('Added 20 Chips To Your Balance!')
    );
    expect(claimSpy).toHaveBeenCalledWith(sampleSummary.clubId);
    expect(getSummarySpy).toHaveBeenCalledTimes(2);
  });

  it('hides Add To Balance for active club agents to prevent double-dipping', async () => {
    vi.spyOn(ClubReferralRakeService, 'getClubReferralRakeSummary').mockResolvedValue({
      ...sampleSummary,
      isAgent: true,
      eligible: false,
      claimableAmount: 0,
    });

    render(<ReferralModal {...props} clubId={sampleSummary.clubId} />);

    await waitFor(() =>
      expect(screen.getByText(/Active Club Agents Earn Their Agent Commission Rate/i)).toBeTruthy()
    );
    expect(screen.queryByRole('button', { name: 'Add To Balance' })).toBeNull();
  });
});
