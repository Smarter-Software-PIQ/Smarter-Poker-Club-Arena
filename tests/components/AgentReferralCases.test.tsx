import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentReferralCases } from '../../src/components/agent/AgentReferralCases';
import * as Referrals from '../../src/services/ClubReferralRakeService';
import { avatarService } from '../../src/services/AvatarService';

vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

const CLUB = '11111111-1111-4111-8111-111111111111';
const overview: Referrals.ClubReferralOwnerOverview = {
  clubId: CLUB,
  clubTreasury: 500,
  upcomingMondayLiability: 0,
  treasuryShortfall: 0,
  unverifiedHeldTotal: 0,
  totalPaidToDate: 0,
  pendingRequests: [
    {
      id: 'req-1',
      userId: 'u-asked',
      playerName: 'Asked',
      referralCountAtRequest: 9,
      requestedCommissionRate: 0.4,
      status: 'pending',
      createdAt: '2026-12-23T00:00:00Z',
    },
  ],
  fourPlusPlayers: [
    {
      userId: 'u-quiet',
      playerName: 'Quiet',
      total: 10,
      verified: 6,
      played: 2,
      sharedDevice: 3,
      sharedIp: 0,
      hasPendingRequest: false,
    },
    {
      userId: 'u-asked',
      playerName: 'Asked',
      total: 46,
      verified: 33,
      played: 27,
      sharedDevice: 0,
      sharedIp: 0,
      hasPendingRequest: true,
    },
  ],
  promoSummary: {
    decemberSignups: 89,
    phoneVerified: 67,
    freeChipsPaid: 55,
    freeChipsOwed: 12,
    vipDollarSignups: 10,
  },
  upcomingPayouts: [],
};

const show = (agentUserIds: string[] = []) =>
  render(
    <MemoryRouter>
      <AgentReferralCases clubId={CLUB} agentUserIds={agentUserIds} />
    </MemoryRouter>
  );

beforeEach(() => {
  vi.spyOn(avatarService, 'getUserAvatars').mockResolvedValue(new Map());
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('AgentReferralCases', () => {
  it("puts the player who asked first, with today's count and not the count when they asked", async () => {
    vi.spyOn(Referrals, 'getClubReferralOwnerOverview').mockResolvedValue(overview);
    show();
    await waitFor(() => expect(screen.getByText('Asked')).toBeTruthy());
    expect(screen.getAllByRole('listitem')[0].textContent).toContain('Asked');
    expect(screen.getByText('1 Waiting On You')).toBeTruthy();
    expect(screen.getByText('33')).toBeTruthy();
    expect(screen.queryByText('9')).toBeNull();
    // The messenger reads recipientId. ?to= opened an empty inbox (2026-12-24).
    expect(screen.getAllByRole('link', { name: 'Message' })[1].getAttribute('href')).toBe(
      '/hub/messenger?recipientId=u-quiet'
    );
  });

  it('acts only on a second tap: approve the request, or promote who never asked', async () => {
    vi.spyOn(Referrals, 'getClubReferralOwnerOverview').mockResolvedValue(overview);
    const promote = vi
      .spyOn(Referrals, 'promoteReferrerToAgent')
      .mockResolvedValue({ success: true, attachedPlayers: 10 });
    const review = vi
      .spyOn(Referrals, 'reviewClubReferralAgentRequest')
      .mockResolvedValue({ success: false, error: 'Refused Here' });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Make 40% Agent' }));
    expect(promote).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Tap Again To Confirm' }));
    await waitFor(() => expect(promote).toHaveBeenCalledWith(CLUB, 'u-quiet'));
    expect(await screen.findByText('Quiet Is Now A 40% Agent With 10 Players.')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Approve 40% Agent' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tap Again To Confirm' }));
    await waitFor(() => expect(review).toHaveBeenCalledWith('req-1', 'approved'));
    expect((await screen.findByRole('alert')).textContent).toBe('Refused Here');
  });

  it('opens the player page for any role or percentage, and leaves an agent their own', async () => {
    vi.spyOn(Referrals, 'getClubReferralOwnerOverview').mockResolvedValue(overview);
    vi.spyOn(Referrals, 'reviewClubReferralAgentRequest').mockResolvedValue({
      success: true,
      attachedPlayers: 46,
    });
    show(['u-asked']);
    const doors = await screen.findAllByRole('link', { name: 'Role And Percentage' });
    expect(doors.map((d) => d.getAttribute('href'))).toEqual([
      `/clubs/${CLUB}/members/u-asked`,
      `/clubs/${CLUB}/members/u-quiet`,
    ]);
    expect(screen.queryByRole('button', { name: 'Approve 40% Agent' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Move Their Players' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tap Again To Confirm' }));
    expect(
      await screen.findByText('46 Players Moved Under Asked. Their Percentage Did Not Change.')
    ).toBeTruthy();
  });

  it('says a failed read failed, and tries again', async () => {
    const read = vi.spyOn(Referrals, 'getClubReferralOwnerOverview').mockResolvedValue(null);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Try Again' }));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  });

  it('stays on the arena workspace, with no gold', () => {
    const css = readFileSync('src/components/agent/AgentReferralCases.css', 'utf8');
    for (const line of css.split('\n').filter((l) => /^\.|^ {2}\.arena/.test(l)))
      expect(line).toContain('.arena-workspace');
    const tsx = readFileSync('src/components/agent/AgentReferralCases.tsx', 'utf8');
    expect(tsx).not.toMatch(/sc-ink|SpadeConsole'|attention/);
  });
});
