import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
  vi.spyOn(Referrals, 'getClubGrowthOverview').mockResolvedValue(null);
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

  it('acts only on a second tap, at the percentage the owner picked', async () => {
    vi.spyOn(Referrals, 'getClubReferralOwnerOverview').mockResolvedValue(overview);
    const approve = vi
      .spyOn(Referrals, 'approveReferralAgent')
      .mockResolvedValueOnce({ success: true, attachedPlayers: 10 })
      .mockResolvedValue({ success: false, attachedPlayers: 0, error: 'Refused Here' });
    show();
    const make = await screen.findByRole('button', { name: 'Make 40% Agent' });
    fireEvent.click(make);
    expect(approve).not.toHaveBeenCalled();
    // Changing the percentage is a new decision: the first tap no longer counts.
    const rates = within(screen.getByRole('group', { name: 'Percentage For Quiet' }));
    fireEvent.click(rates.getByRole('button', { name: '35%' }));
    expect(screen.queryByRole('button', { name: 'Tap Again To Confirm' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Make 35% Agent' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tap Again To Confirm' }));
    await waitFor(() => expect(approve).toHaveBeenCalledWith(CLUB, 'u-quiet', 0.35));
    expect(await screen.findByText('Quiet Is Now A 35% Agent With 10 Players.')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Approve 40% Agent' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tap Again To Confirm' }));
    await waitFor(() => expect(approve).toHaveBeenLastCalledWith(CLUB, 'u-asked', 0.4));
    expect((await screen.findByRole('alert')).textContent).toBe('Refused Here');
  });

  it('takes a typed percentage from 1 to 70 and refuses the rest', async () => {
    vi.spyOn(Referrals, 'getClubReferralOwnerOverview').mockResolvedValue(overview);
    const approve = vi
      .spyOn(Referrals, 'approveReferralAgent')
      .mockResolvedValue({ success: true, attachedPlayers: 1 });
    show();
    const rates = within(await screen.findByRole('group', { name: 'Percentage For Quiet' }));
    fireEvent.click(rates.getByRole('button', { name: 'Other' }));
    const typed = screen.getByLabelText('Other Percentage For Quiet');
    for (const bad of ['', '0', '71', '4e1', '-5', '33.333', 'abc']) {
      fireEvent.change(typed, { target: { value: bad } });
      fireEvent.click(screen.getByRole('button', { name: 'Choose A Percentage' }));
      expect(screen.getByRole('alert').textContent).toBe('Choose A Percentage From 1 To 70.');
    }
    fireEvent.change(typed, { target: { value: '32.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make 32.5% Agent' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tap Again To Confirm' }));
    await waitFor(() => expect(approve).toHaveBeenCalledWith(CLUB, 'u-quiet', 0.325));
  });

  it('names who never verified and who is owed, and undoes an approval on a second tap', async () => {
    vi.spyOn(Referrals, 'getClubReferralOwnerOverview').mockResolvedValue(overview);
    const person = (userId: string, more = {}) => ({
      userId,
      name: userId,
      since: new Date(Date.now() - 50 * 3600_000).toISOString(),
      phoneVerified: true,
      emailVerified: true,
      invitedBy: null,
      ...more,
    });
    const read = vi.spyOn(Referrals, 'getClubGrowthOverview').mockResolvedValue({
      unverified: [person('late', { phoneVerified: false, invitedBy: 'Meg' })],
      unverifiedCount: 1,
      owed: [person('waits')],
      funnel: { signedUp: 89, verified: 67, paid: 55, played: 41, cameBack: 19 },
      newAgents: [
        {
          userId: 'fresh',
          name: 'fresh',
          approvedAt: new Date().toISOString(),
          commissionRate: 0.325,
          canUndo: true,
          players: 5,
          activePlayers: 2,
          rake: 10,
          newSignups: 1,
        },
      ],
    });
    const undo = vi
      .spyOn(Referrals, 'undoReferralAgent')
      .mockResolvedValue({ success: true, movedBack: 5 });
    show();
    expect(await screen.findByText('Needs Phone Number, Invited By Meg')).toBeTruthy();
    expect(screen.getByText('Verified 2d Ago')).toBeTruthy();
    expect(screen.getByText(/32\.5% Agent, Approved/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Message late' }).getAttribute('href')).toBe(
      '/hub/messenger?recipientId=late'
    );
    // The offer was extended twice in a week. The title names its start, never an end.
    const signups = screen.getAllByRole('region', { name: 'Free 25 Signups' });
    expect(signups).toHaveLength(1);
    expect(signups[0].querySelector('h2')?.textContent).toBe('Free 25 SignupsSince Dec 23');
    fireEvent.click(screen.getByRole('button', { name: 'Undo Approval' }));
    expect(undo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Tap Again To Undo' }));
    await waitFor(() => expect(undo).toHaveBeenCalledWith(CLUB, 'fresh'));
    expect(await screen.findByText('fresh: 5 Players Moved Back To You.')).toBeTruthy();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  });

  it('opens the player page for any role or percentage, and leaves an agent their own', async () => {
    vi.spyOn(Referrals, 'getClubReferralOwnerOverview').mockResolvedValue(overview);
    vi.spyOn(Referrals, 'approveReferralAgent').mockResolvedValue({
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
