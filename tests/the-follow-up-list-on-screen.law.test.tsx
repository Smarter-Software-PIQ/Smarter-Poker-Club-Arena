/**
 * LAW: THE FOLLOW-UP LIST IS SILENT UNTIL IT IS INSTALLED, AND SENDS NOTHING
 * (2026-12-25). Message opens the usual conversation with a suggestion; the
 * page address never carries a name or a figure.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/supabase', () => ({ supabase: { rpc } }));
import { AgentFollowUpCase } from '../src/components/agent/AgentFollowUpCase';

const CLUB = '22222222-2222-4222-8222-222222222222';
const player = (n: number, row: object) => ({
  user_id: `player-${n}`,
  name: `Player${n}`,
  fees: null,
  expires_at: null,
  last_played_at: null,
  ...row,
});
const PLAYERS = [
  player(1, { kind: 'unplayed', chips: 10 }),
  player(2, {
    kind: 'close',
    chips: 5,
    fees: 4.25,
    last_played_at: '2026-12-25T04:00:00Z',
    last_auto_message_at: '2026-12-20T18:00:00Z',
  }),
  player(3, { kind: 'out', chips: 0, last_auto_message_at: null }),
  player(4, { kind: 'low', chips: 2.5 }),
  player(5, { kind: 'unplayed', chips: 25 }),
  player(6, { kind: 'unplayed', chips: 20 }),
];
const answer = (data: unknown, error: unknown = null) => rpc.mockResolvedValue({ data, error });

describe('the follow-up list on screen', () => {
  beforeEach(() => rpc.mockReset());

  it.each([
    ['the function is not installed', null, { code: 'PGRST202', message: 'not found' }],
    ['the caller may not read it', { ok: false, reason: 'not_authorized' }, null],
  ])('shows nothing while %s', async (_when, data, error) => {
    answer(data, error);
    const { container } = render(<AgentFollowUpCase clubId={CLUB} />);
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(container).toBeEmptyDOMElement();
  });

  it('gives each player one plain reason, the figure and the days, in Chicago time', async () => {
    answer({ ok: true, total: 34, players: PLAYERS });
    render(<AgentFollowUpCase clubId={CLUB} />);
    expect(await screen.findByText('Got 10 Promo Chips, Not Played Yet')).toBeInTheDocument();
    expect(
      screen.getByText('4.25 More In Fees To Cash Out Their 5 Free Chips')
    ).toBeInTheDocument();
    expect(screen.getByText('Last Played Dec 24')).toBeInTheDocument();
    expect(screen.getByText('Auto Message Dec 20')).toBeInTheDocument();
    expect(screen.getAllByText('No Auto Message Yet')).toHaveLength(1);
    expect(screen.getByText('Out Of Chips')).toBeInTheDocument();
    expect(screen.getByText('Very Low, 2.50 Chips Left')).toBeInTheDocument();
    expect(screen.getByText('Got 25 Promo Chips, Not Played Yet')).toBeInTheDocument();
    expect(screen.getByText('Top 6 Of 34')).toBeInTheDocument();
    expect(screen.queryByText('Player6')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show All 6' }));
    expect(screen.getByText('Player6')).toBeInTheDocument();
  });

  /* The list's most urgent reason, 'expiring', was added to the database and not
     here: those players were counted in the heading and left off the list. */
  it('shows every player the database lists, whatever the reason is called', async () => {
    answer({
      ok: true,
      total: 2,
      players: [
        player(1, { kind: 'expiring', chips: 12.5, expires_at: '2027-01-04T18:00:00Z' }),
        player(2, { kind: 'a_reason_added_later', chips: 3 }),
      ],
    });
    render(<AgentFollowUpCase clubId={CLUB} />);
    expect(await screen.findByText('12.50 Promo Chips End Jan 4')).toBeInTheDocument();
    expect(screen.getByText('Could Use A Message From You')).toBeInTheDocument();
    expect(screen.getByText('2 Players')).toBeInTheDocument();
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(2);
    for (const link of links) {
      const draft = new URL(
        link.getAttribute('href') as string,
        'https://smarter.poker'
      ).searchParams.get('suggest') as string;
      expect(draft.length).toBeLessThanOrEqual(200);
      expect(draft).not.toMatch(/\d|Player/);
    }
  });

  it('opens the conversation with a suggestion and sends nothing', async () => {
    answer({ ok: true, total: 6, players: PLAYERS });
    render(<AgentFollowUpCase clubId={CLUB} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show All 6' }));
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(6);
    links.forEach((link, i) => {
      const url = new URL(link.getAttribute('href') as string, 'https://smarter.poker');
      expect(url.pathname).toBe('/hub/messenger');
      expect(url.searchParams.get('recipientId')).toBe(PLAYERS[i].user_id);
      const draft = url.searchParams.get('suggest') as string;
      // The messenger cuts a suggestion at 200 characters.
      expect(draft.length).toBeGreaterThan(20);
      expect(draft.length).toBeLessThanOrEqual(200);
      expect(draft).not.toMatch(/\d|Player/);
    });
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(['fn_ca_promo_follow_up_list']);
  });

  it('says so when the list could not be read, and reads it again on request', async () => {
    answer(null, { code: '57014', message: 'timeout' });
    render(<AgentFollowUpCase clubId={CLUB} />);
    const again = await screen.findByRole('button', { name: 'Try Again' });
    answer({ ok: true, total: 0, players: [] });
    fireEvent.click(again);
    expect(await screen.findByText('Nobody Today')).toBeInTheDocument();
  });
});
