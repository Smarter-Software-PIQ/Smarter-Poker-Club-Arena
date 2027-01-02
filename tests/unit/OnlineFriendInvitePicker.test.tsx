/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  UNIT TESTS - OnlineFriendInvitePicker
 * ═══════════════════════════════════════════════════════════════════════════════
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { OnlineFriendInvitePicker } from '../../src/components/table/OnlineFriendInvitePicker';
import type {
  GameInvitesResult,
  GameInviteStatus,
  InvitableContact,
} from '../../src/services/TableInviteService';

const mockFetchInvitableContacts = vi.fn();
const mockSendGameInvites = vi.fn();
const mockShareLink = vi.fn();
const mockPresenceMap = new Map<string, boolean>();

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({
    user: { id: 'hero-1', alias: 'KingFish', username: 'kingfish' },
  }),
}));

vi.mock('../../src/hooks/useProfilePresence', () => ({
  useProfilePresence: () => mockPresenceMap,
}));

vi.mock('../../src/services/TableInviteService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/TableInviteService')>();
  return {
    ...actual,
    fetchInvitableContacts: (...args: unknown[]) => mockFetchInvitableContacts(...args),
    sendGameInvites: (...args: unknown[]) => mockSendGameInvites(...args),
  };
});

vi.mock('../../src/lib/share', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/share')>()),
  shareLink: (...args: unknown[]) => mockShareLink(...args),
}));

const listed = (contacts: InvitableContact[], more = false) => ({ contacts, more });

const answered = (
  statuses: Record<string, GameInviteStatus>,
  seenLater = 0
): GameInvitesResult => ({
  ok: true,
  sent: Object.values(statuses).filter((status) => status === 'sent').length,
  seenLater,
  statuses: new Map(Object.entries(statuses)),
});

const CONTACTS: InvitableContact[] = [
  {
    userId: 'u-offline-friend',
    displayName: 'Aaron Offline',
    username: 'aaron_off',
    source: 'friend',
    level: 4,
  },
  {
    userId: 'u-online-clubmate',
    displayName: 'Zara Clubmate',
    username: 'zara_club',
    source: 'clubmate',
    level: 7,
  },
  {
    userId: 'u-online-friend',
    displayName: 'Mike Online',
    username: 'mike_on',
    source: 'friend',
    level: 10,
  },
];

describe('OnlineFriendInvitePicker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPresenceMap.clear();
    mockPresenceMap.set('u-offline-friend', false);
    mockPresenceMap.set('u-online-clubmate', true);
    mockPresenceMap.set('u-online-friend', true);
    mockFetchInvitableContacts.mockResolvedValue(listed(CONTACTS));
  });

  it('sorts online contacts first (friends before clubmates) and renders zero em-dashes', async () => {
    const { container } = render(
      <OnlineFriendInvitePicker
        mode="inline"
        kind="cash"
        tableId="tbl-1"
        clubId="club-1"
        tableName="Diamond 1/2"
      />
    );

    const rows = await screen.findAllByRole('listitem');
    expect(rows.map((r) => r.getAttribute('data-user-id'))).toEqual([
      'u-online-friend',
      'u-online-clubmate',
      'u-offline-friend',
    ]);
    expect(screen.getByText('2 Online')).toBeTruthy();
    expect(container.textContent).not.toMatch(/\u2014/);
  });

  it('Share With Player filters to the upline or the downline', async () => {
    mockFetchInvitableContacts.mockResolvedValue(
      listed([
        { ...CONTACTS[0], userId: 'u-up', displayName: 'Agent Ace', source: 'upline' },
        { ...CONTACTS[0], userId: 'u-down', displayName: 'River Rita', source: 'downline' },
        ...CONTACTS,
      ])
    );
    render(
      <OnlineFriendInvitePicker
        mode="inline"
        kind="tournament"
        tournamentId="event-1"
        clubId="club-1"
        tableName="5 Chip Spin"
      />
    );
    expect(await screen.findByText('Share With Player')).toBeTruthy();
    expect(mockFetchInvitableContacts).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'tournament', tournamentId: 'event-1' }),
      'club-1'
    );
    const shown = () =>
      screen.getAllByRole('listitem').map((row) => row.getAttribute('data-user-id'));
    fireEvent.click(await screen.findByRole('button', { name: 'My Upline' }));
    expect(shown()).toEqual(['u-up']);
    fireEvent.click(screen.getByRole('button', { name: 'My Downline' }));
    expect(shown()).toEqual(['u-down']);
  });

  it('filters by search query and Online Only toggle', async () => {
    render(
      <OnlineFriendInvitePicker mode="inline" kind="cash" tableId="tbl-1" tableName="Diamond 1/2" />
    );

    await screen.findAllByRole('listitem');

    // Toggle Online Only -> hides offline friend
    fireEvent.click(screen.getByRole('button', { name: 'Online Only' }));
    let rows = screen.getAllByRole('listitem');
    expect(rows.map((r) => r.getAttribute('data-user-id'))).toEqual([
      'u-online-friend',
      'u-online-clubmate',
    ]);

    // Search filters further
    const searchInput = screen.getByRole('searchbox', { name: 'Search Players' });
    fireEvent.change(searchInput, { target: { value: 'zara' } });
    rows = screen.getAllByRole('listitem');
    expect(rows.map((r) => r.getAttribute('data-user-id'))).toEqual(['u-online-clubmate']);
  });

  const open = async (props: Partial<Parameters<typeof OnlineFriendInvitePicker>[0]> = {}) => {
    render(
      <OnlineFriendInvitePicker
        mode="inline"
        kind="cash"
        tableId="tbl-9"
        tableName="High Roller 5/10"
        {...props}
      />
    );
    await screen.findAllByRole('listitem');
  };
  const row = (id: string) =>
    screen.getAllByRole('listitem').find((r) => r.getAttribute('data-user-id') === id)!;
  const sentTo = () => mockSendGameInvites.mock.calls.map((call) => call[1]);

  it('one tap invites one player, and the row says Invited only once it was sent', async () => {
    let resolveInvite!: (v: GameInvitesResult) => void;
    mockSendGameInvites.mockImplementation(
      () => new Promise<GameInvitesResult>((resolve) => (resolveInvite = resolve))
    );
    const onInviteSent = vi.fn();
    await open({ onInviteSent });
    const button = screen.getByRole('button', { name: 'Invite Mike Online' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(button.textContent).toBe('Sending...');
    expect(sentTo()).toEqual([['u-online-friend']]);

    resolveInvite(answered({ 'u-online-friend': 'sent' }));
    await waitFor(() => expect(row('u-online-friend').textContent).toContain('Invited'));
    expect(screen.getByRole('status').textContent).toBe('Invite Sent To Mike Online.');
    expect(onInviteSent).toHaveBeenCalledTimes(1);
    expect(onInviteSent.mock.calls[0][0]).toMatchObject({ userId: 'u-online-friend' });
  });

  it('a send that failed says so in the popup and can be tried again', async () => {
    mockSendGameInvites.mockResolvedValue({
      ok: false,
      message: 'Could Not Send Invite Right Now.',
    });
    await open();
    const button = screen.getByRole('button', { name: 'Invite Mike Online' });
    fireEvent.click(button);
    expect((await screen.findByRole('alert')).textContent).toContain('Could Not Send Invite');
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });

  it('invites everyone online in one tap, leaving out players already in the game', async () => {
    mockFetchInvitableContacts.mockResolvedValue(
      listed([
        ...CONTACTS,
        {
          ...CONTACTS[2],
          userId: 'u-in',
          displayName: 'Seated Sam',
          online: true,
          here: 'playing',
        },
      ])
    );
    mockSendGameInvites.mockResolvedValue(
      answered({ 'u-online-friend': 'sent', 'u-online-clubmate': 'recipient_busy' })
    );
    await open();
    expect(row('u-in').textContent).toContain('In This Game');
    fireEvent.click(screen.getByRole('button', { name: 'Invite All 2 Online' }));
    await screen.findByText(/Had A Lot Of Invites Already/);
    expect(sentTo()).toEqual([['u-online-friend', 'u-online-clubmate']]);
    expect(row('u-online-clubmate').textContent).not.toContain('Invited');
  });

  it('invites the players chosen, online or not', async () => {
    mockSendGameInvites.mockResolvedValue(
      answered({ 'u-offline-friend': 'sent', 'u-online-clubmate': 'sent' }, 1)
    );
    await open({ share: { url: 'https://smarter.poker/g/1', source: 'test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Choose Aaron Offline' }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose Zara Clubmate' }));
    fireEvent.click(screen.getByRole('button', { name: 'Invite 2 Chosen Players' }));
    // The sender is told when somebody may not see it in time, and what to do.
    expect((await screen.findByRole('status')).textContent).toBe(
      'Invite Sent To 2 Players. 1 Of Them Is Away With Alerts Off And May Not See It In Time. Share The Link To Reach Them Now.'
    );
    expect(sentTo()[0].sort()).toEqual(['u-offline-friend', 'u-online-clubmate']);
  });

  it('a hundred players at most in one tap, and it says which', async () => {
    mockFetchInvitableContacts.mockResolvedValue(
      listed(
        Array.from({ length: 130 }, (_, n) => ({
          ...CONTACTS[2],
          userId: `p${n}`,
          displayName: `P${n}`,
          online: true,
        }))
      )
    );
    mockSendGameInvites.mockResolvedValue(answered({ p0: 'sent' }));
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Invite The First 100 Online' }));
    await screen.findByRole('status');
    expect(sentTo()[0]).toHaveLength(100);
  });

  it('a search asks the server for players the list left out', async () => {
    mockFetchInvitableContacts
      .mockReset()
      .mockResolvedValueOnce(listed([CONTACTS[0]], true))
      .mockResolvedValue(listed([{ ...CONTACTS[1], userId: 'u-far', displayName: 'Far Fred' }]));
    await open();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'fred' } });
    expect(await screen.findByText('Far Fred')).toBeTruthy();
    expect(mockFetchInvitableContacts).toHaveBeenCalledTimes(2);
    expect(mockFetchInvitableContacts.mock.calls[1][2]).toBe('fred');
  });

  it('players invited lately come before the rest', async () => {
    mockFetchInvitableContacts.mockResolvedValue(
      listed([CONTACTS[2], { ...CONTACTS[1], lastInvitedAtMs: 5 }])
    );
    await open();
    expect(screen.getAllByRole('listitem')[0].getAttribute('data-user-id')).toBe(
      'u-online-clubmate'
    );
  });

  it.each([
    ['cancelled', 'Nothing Was Shared.'],
    ['copied', 'Game Invite Link Copied. Paste It Anywhere To Send It.'],
    ['failed', 'Could Not Open Sharing Here. Copy The Link Below.'],
  ])('a share that was %s is answered in the popup', async (outcome, line) => {
    mockShareLink.mockResolvedValue(outcome);
    await open({
      mode: 'modal',
      isOpen: true,
      share: { url: 'https://smarter.poker/l/cl-5', source: 'test' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^(Share|Copy) Link$/, hidden: true }));
    expect(await screen.findByText(line)).toBeTruthy();
    expect(mockShareLink.mock.calls[0][0].url).toBe('https://smarter.poker/l/cl-5');
  });
});
