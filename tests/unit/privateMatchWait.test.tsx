// @vitest-environment happy-dom
/**
 * THE PRIVATE MATCH WAIT (2026-12-31): every state the page can be in, and the
 * one figure on it that is a promise about money. The countdown must be the
 * server's own instant on the server's own clock, so a phone whose clock is
 * wrong, a policy an operator changed, or a Heads-Up (which has no 160 minute
 * timeout) can never show a refund the server does not make. The server half is
 * tests/a-private-match-promises-the-refund-the-sweep-makes.pg.law.test.ts.
 */
import {
  COBALT_ELEMENTS,
  TournamentCobaltFrame,
} from '../../src/components/tournament/TournamentCobaltFrame';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const db = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: db.rpc } }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/components/table/OnlineFriendInvitePicker', () => ({
  OnlineFriendInvitePicker: (p: {
    onInviteSent: (c: { userId: string; displayName: string }) => void;
  }) => (
    <button onClick={() => p.onInviteSent({ userId: RIVERA, displayName: 'Rivera' })}>
      Send Rivera
    </button>
  ),
}));

import {
  PrivateMatchWaitScreen,
  type PrivateMatchWaitScreenProps,
} from '../../src/components/table/PrivateMatchWaitScreen';
import { usePrivateMatchWait } from '../../src/hooks/usePrivateMatchWait';
import {
  closePrivateMatchRefusal,
  formatRefundCountdown,
  parsePrivateMatchPromise,
  refundRemainingMs,
} from '../../src/lib/privateMatchWait';
import {
  MAX_REMINDERS,
  REMIND_GAP_MS,
  noteFriendInvited,
  readInvitedFriends,
  remindStatus,
} from '../../src/lib/privateMatchReminders';
import { resetTableInviteCooldowns } from '../../src/services/TableInviteService';

const HERO = 'a0000000-0000-4000-8000-000000000001';
const RIVERA = 'a0000000-0000-4000-8000-000000000002';
const MATCH = 'c0000000-0000-4000-8000-000000000001';
const TABLE = 'd0000000-0000-4000-8000-000000000001';
const T0 = Date.parse('2026-12-31T18:00:00Z');
const MIN = 60_000;

/** What fn_private_match_refund_promise answers. `skewMs`: how far this device's clock is ahead. */
const answer = (over: Record<string, unknown> = {}, skewMs = 0) => ({
  ok: true,
  tournament_id: MATCH,
  format: 'spin',
  is_creator: true,
  state: 'waiting',
  seated: 1,
  seats: 3,
  refund_due_at: new Date(T0 - skewMs + 95 * MIN).toISOString(),
  refund_basis: 'unfilled_timeout',
  refund_checked_every_seconds: 600,
  platform_frozen: false,
  server_now: new Date(T0 - skewMs).toISOString(),
  ...over,
});
const promiseOf = (over: Record<string, unknown> = {}, skewMs = 0) =>
  parsePrivateMatchPromise(answer(over, skewMs), T0, T0);

const props = (over: Partial<PrivateMatchWaitScreenProps> = {}): PrivateMatchWaitScreenProps => ({
  format: 'spin',
  eventName: '5 Chip Spin NLH',
  buyIn: 5,
  isCreator: true,
  inviterName: null,
  seats: 3,
  players: [{ id: HERO, name: 'KingFish' }],
  heroId: HERO,
  heroName: 'KingFish',
  promise: promiseOf(),
  promiseStatus: 'ready',
  onRetryPromise: vi.fn(),
  maintenance: false,
  online: true,
  inviteUrl: 'https://smarter.poker/g/x?invite=tok_abcdefghijklmnop',
  invite: { tableId: TABLE, tournamentId: MATCH, inviteToken: 'tok_abcdefghijklmnop' },
  ending: null,
  step: 'waiting',
  onStep: vi.fn(),
  onEndSeat: vi.fn(),
  onSeeTable: vi.fn(),
  onBackToLobby: vi.fn(),
  ...over,
});
const ui = (over: Partial<PrivateMatchWaitScreenProps> = {}) => (
  <MemoryRouter>
    <PrivateMatchWaitScreen {...props(over)} />
  </MemoryRouter>
);
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const text = () => screen.getByTestId('private-wait-screen').textContent ?? '';

beforeEach(() => {
  vi.useFakeTimers({ now: T0, toFake: ['Date', 'setInterval', 'clearInterval'] });
  localStorage.clear();
  resetTableInviteCooldowns();
  db.rpc.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the countdown is the refund time the server promised', () => {
  it.each([
    ['a clock that is right', 0],
    ['a phone 47 minutes fast', 47 * MIN],
    ['a phone 3 hours slow', -180 * MIN],
  ])('counts to the server instant on %s', (_name, skew) => {
    render(ui({ promise: promiseOf({}, skew) }));
    expect(screen.getByTestId('private-wait-countdown').textContent).toBe('1:35:00');
    act(() => {
      vi.advanceTimersByTime(65 * 1000);
    });
    expect(screen.getByTestId('private-wait-countdown').textContent).toBe('1:33:55');
  });

  it('disagrees with no server answer: whatever instant is sent is the one shown', () => {
    for (const minutes of [1, 30, 95, 160, 610]) {
      const promise = promiseOf({ refund_due_at: new Date(T0 + minutes * MIN).toISOString() });
      expect(refundRemainingMs(promise, T0)).toBe(minutes * MIN);
      const view = render(ui({ promise }));
      expect(screen.getByTestId('private-wait-countdown').textContent).toBe(
        formatRefundCountdown(minutes * MIN)
      );
      view.unmount();
    }
  });

  it('says the refund follows the server check, and says Due Now once the time has passed', () => {
    render(ui({ promise: promiseOf({ refund_due_at: new Date(T0 + 2000).toISOString() }) }));
    expect(text()).toContain(
      'If It Does Not Fill, 5 Chips Come Back Within About 10 Minutes Of Zero.'
    );
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByTestId('private-wait-countdown').textContent).toBe('Due Now');
    expect(text()).toContain('5 Chips Should Be Back Within About 10 Minutes.');
  });

  it('a Heads-Up is promised the nightly close, never a waiting timeout', () => {
    render(
      ui({
        format: 'heads_up',
        seats: 2,
        promise: promiseOf({
          format: 'heads_up',
          seats: 2,
          refund_basis: 'nightly_close',
          refund_checked_every_seconds: 60,
          refund_due_at: new Date(T0 + 900 * MIN).toISOString(),
        }),
      })
    );
    const at = new Date(T0 + 900 * MIN).toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit',
    });
    expect(text()).toContain(`If It Does Not Start, 5 Chips Come Back Soon After ${at}.`);
    expect(text()).not.toContain('Of Zero');
    expect(screen.getByTestId('private-wait-countdown').textContent).toBe('15:00:00');
  });

  it.each(['loading', 'unavailable', 'error'] as const)(
    'shows no clock when the server gave no time (%s)',
    (promiseStatus) => {
      render(ui({ promise: null, promiseStatus }));
      expect(screen.queryByTestId('private-wait-countdown')).toBeNull();
      expect(text()).not.toMatch(/160|2:40/);
    }
  );

  it('the client holds no copy of the policy and never reads the rolling hold time', () => {
    for (const file of [
      'src/lib/privateMatchWait.ts',
      'src/hooks/usePrivateMatchWait.ts',
      'src/components/table/PrivateMatchWaitScreen.tsx',
    ]) {
      const code = readFileSync(resolve(__dirname, '../..', file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      expect(code, file).not.toMatch(/\b160\b|9_?600_?000|hold_expires_at|expiresAtMs/);
    }
  });
});

describe('reading the promise', () => {
  function Probe({ seated = 1, maintenance = false }) {
    const wait = usePrivateMatchWait(MATCH, true, seated, maintenance);
    return (
      <p data-testid="probe">{`${wait.status} ${wait.online} ${wait.promise?.refundDueAtMs ?? 'none'}`}</p>
    );
  }
  const probe = () => screen.getByTestId('probe').textContent;

  it('reads on arrival, when a friend sits, at a break, and on reconnect; keeps the time through a failed read', async () => {
    db.rpc.mockResolvedValue({ data: answer(), error: null });
    const view = render(<Probe />);
    await waitFor(() => expect(probe()).toBe(`ready true ${T0 + 95 * MIN}`));
    expect(db.rpc).toHaveBeenCalledWith('fn_private_match_refund_promise', {
      p_tournament_id: MATCH,
    });
    view.rerender(<Probe seated={2} />);
    view.rerender(<Probe seated={2} maintenance />);
    await waitFor(() => expect(db.rpc).toHaveBeenCalledTimes(3));

    db.rpc.mockResolvedValue({ data: null, error: { message: 'Failed to fetch' } });
    act(() => void window.dispatchEvent(new Event('offline')));
    expect(probe()).toContain('false');
    act(() => void window.dispatchEvent(new Event('online')));
    await waitFor(() => expect(db.rpc).toHaveBeenCalledTimes(4));
    await waitFor(() => expect(probe()).toBe(`ready true ${T0 + 95 * MIN}`));
  });

  it('a database without the function is unavailable, not an error and not a guess', async () => {
    db.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'x' } });
    render(<Probe />);
    await waitFor(() => expect(probe()).toBe('unavailable true none'));
  });
});

describe('who is here', () => {
  it('the creator waits, a friend sits, the last friend sits', () => {
    const view = render(ui());
    expect(text()).toContain('Waiting For 2 Friends');
    expect(text()).toContain('1 Of 3 Seated');
    const two = [
      { id: HERO, name: 'KingFish' },
      { id: RIVERA, name: 'Rivera' },
    ];
    view.rerender(ui({ players: two }));
    expect(text()).toContain('Waiting For 1 Friend');
    expect(text()).toContain('Rivera');
    view.rerender(ui({ players: [...two, { id: 'x', name: 'Dana' }] }));
    expect(text()).toContain('Every Seat Is Taken');
    expect(text()).toContain('Starting Now');
    expect(screen.queryByRole('button', { name: /Close And Refund/ })).toBeNull();
    expect(screen.queryByTestId('private-wait-countdown')).toBeNull();
  });

  it('a seated friend sees the host and can leave, and is never offered Close or invites', () => {
    const onStep = vi.fn();
    render(ui({ isCreator: false, inviterName: 'Rivera', onStep }));
    expect(text()).toContain('Hosted By Rivera');
    expect(screen.queryByRole('button', { name: 'Invite Friends' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Close And Refund/ })).toBeNull();
    fireEvent.click(button(/Leave And Refund/));
    expect(onStep).toHaveBeenCalledWith('confirm');
  });

  it('a maintenance break and a lost connection are both said, and the seat is called safe', () => {
    render(ui({ maintenance: true }));
    expect(text()).toContain('Refunds And Closing Resume When It Ends');
    cleanup();
    render(ui({ online: false }));
    expect(text()).toContain('You Are Offline. Your Seat Is Held');
  });

  it('a creator who gave up the seat is promised no chips', () => {
    render(ui({ buyIn: 0, step: 'confirm', players: [{ id: RIVERA, name: 'Rivera' }] }));
    expect(text()).toContain('0 Chips');
    expect(text()).not.toContain('Your Full Buy-In');
  });

  it('See The Table uncovers the felt', () => {
    const onSeeTable = vi.fn();
    render(ui({ onSeeTable }));
    fireEvent.click(button('See The Table'));
    expect(onSeeTable).toHaveBeenCalledTimes(1);
  });
});

describe('Close And Refund', () => {
  it('asks once, says what comes back, and does nothing until confirmed', () => {
    const onEndSeat = vi.fn();
    const onStep = vi.fn();
    const view = render(ui({ onEndSeat, onStep }));
    fireEvent.click(button(/Close And Refund/));
    expect(onStep).toHaveBeenCalledWith('confirm');
    expect(onEndSeat).not.toHaveBeenCalled();
    view.rerender(ui({ onEndSeat, onStep, step: 'confirm' }));
    expect(text()).toContain('Close This Match?');
    expect(text()).toContain('5 Chips');
    fireEvent.click(button('Keep Waiting'));
    expect(onStep).toHaveBeenLastCalledWith('waiting');
    expect(onEndSeat).not.toHaveBeenCalled();
  });

  it('a double tap closes once', async () => {
    let done!: (v: unknown) => void;
    const onEndSeat = vi.fn(() => new Promise((r) => (done = r)));
    render(ui({ step: 'confirm', onEndSeat: onEndSeat as never }));
    fireEvent.click(button('Close And Refund'));
    fireEvent.click(button('Closing...'));
    expect(onEndSeat).toHaveBeenCalledTimes(1);
    await act(async () => done({ ok: true, reason: null, alreadyClosed: false, refundedCount: 1 }));
  });

  it.each([
    ['platform_frozen', /Maintenance Break Is On/, true],
    ['game_already_started', /Game Is Starting/, false],
    ['not_creator', /Only The Player Who Created This Match/, false],
    ['not_a_private_match', /Could Not Be Found/, false],
    ['game_not_found', /Could Not Be Found/, false],
    ['SESSION_REVOKED: this session is signed out - sign in again', /Signed Out/, false],
    ['TypeError: Failed to fetch', /Could Not Confirm The Close/, true],
    ['private match close did not return its exact cancellation receipt', /Unchanged/, true],
  ])('says %s in plain words', async (reason, words, canRetry) => {
    render(
      ui({
        step: 'confirm',
        onEndSeat: async () => ({ ok: false, reason, alreadyClosed: false, refundedCount: 0 }),
      })
    );
    await act(async () => void fireEvent.click(button('Close And Refund')));
    expect(screen.getByRole('alert').textContent).toMatch(words);
    expect(screen.getByRole('alert').textContent).not.toContain('_');
    expect(Boolean(screen.queryByRole('button', { name: 'Try Again' }))).toBe(canRetry);
  });

  it('a thrown answer is unconfirmed, never called refused or refunded', async () => {
    render(ui({ step: 'confirm', onEndSeat: () => Promise.reject(new Error('boom')) }));
    await act(async () => void fireEvent.click(button('Close And Refund')));
    expect(screen.getByRole('alert').textContent).toBe(
      closePrivateMatchRefusal('unconfirmed').text
    );
  });
});

describe('the real result', () => {
  it.each([
    [{ kind: 'closed', refundedCount: 2 } as const, ['Match Closed', '2 Players Refunded']],
    [{ kind: 'already_closed' } as const, ['Already Refunded', 'Nothing More Was Sent']],
    [{ kind: 'closed_by_creator' } as const, ['Match Closed', 'Closed This Match']],
    [{ kind: 'refunded' } as const, ['Match Refunded', 'Did Not Fill In Time']],
    [{ kind: 'cancelled' } as const, ['Match Refunded', 'Was Cancelled']],
    [
      { kind: 'left', detail: '5 Chips Were Refunded To Your Wallet.' } as const,
      ['You Left Your Seat', '5 Chips Were Refunded To Your Wallet.', 'Still Open'],
    ],
  ])('%o', (ending, words) => {
    const onBackToLobby = vi.fn();
    render(ui({ ending, onBackToLobby, players: [] }));
    for (const w of words) expect(text()).toContain(w);
    expect(text()).toContain('5 Chips');
    expect(screen.queryByRole('button', { name: /Close And Refund/ })).toBeNull();
    fireEvent.click(button('Back To Lobby'));
    expect(onBackToLobby).toHaveBeenCalledTimes(1);
  });
});

describe('Remind Friends', () => {
  const sent = { ok: true, path: `/table/${TABLE}?invite=tok_abcdefghijklmnop` };

  it('needs an invited friend, waits five minutes, then sends one notice through the invite door', async () => {
    db.rpc.mockResolvedValue({ data: sent, error: null });
    render(ui());
    // No dead row before there is anybody to remind.
    expect(screen.queryByRole('button', { name: /Remind/ })).toBeNull();
    fireEvent.click(button('Invite Friends'));
    fireEvent.click(button('Send Rivera'));
    expect(button('Remind In 5:00')).toBeDisabled();
    act(() => {
      vi.advanceTimersByTime(REMIND_GAP_MS);
    });
    await act(async () => void fireEvent.click(button('Remind Friends')));
    await waitFor(() => expect(text()).toContain('Reminder Sent To 1 Friend'));
    expect(text()).toContain('Turned Table Invites Off Is Not Notified');
    expect(db.rpc).toHaveBeenCalledTimes(1);
    expect(db.rpc).toHaveBeenCalledWith(
      'fn_send_game_invite',
      expect.objectContaining({ p_recipient_id: RIVERA, p_table_id: TABLE, p_kind: 'tournament' })
    );
    expect(button('Remind In 5:00')).toBeDisabled();
  });

  it('survives a reload, never reminds a seated friend, and stops after three', () => {
    noteFriendInvited(HERO, MATCH, { userId: RIVERA, name: 'Rivera' }, T0 - REMIND_GAP_MS);
    const friends = readInvitedFriends(HERO, MATCH);
    expect(remindStatus(friends, [HERO], T0).kind).toBe('ready');
    expect(remindStatus(friends, [HERO, RIVERA], T0).kind).toBe('nobody');
    const spent = friends.map((f) => ({ ...f, reminders: MAX_REMINDERS }));
    expect(remindStatus(spent, [HERO], T0).kind).toBe('spent');
  });

  it("a refusal is shown in the server's terms and does not spend a reminder", async () => {
    noteFriendInvited(HERO, MATCH, { userId: RIVERA, name: 'Rivera' }, T0 - REMIND_GAP_MS);
    db.rpc.mockResolvedValue({ data: { ok: false, reason: 'rate_limited' }, error: null });
    render(ui());
    await act(async () => void fireEvent.click(button('Remind Friends')));
    await waitFor(() => expect(text()).toContain('Too Many Invites Sent'));
    expect(readInvitedFriends(HERO, MATCH)[0].reminders).toBe(0);
  });
});

describe('the table page is wired to it', () => {
  const page = readFileSync(resolve(__dirname, '../../src/pages/TablePage.tsx'), 'utf8');
  it('a private match never opens the old pop-up or closes on one tap of the footer', () => {
    expect(page).toContain("if (!hold.permanentPrivate) setPrivateStep((step) => step ?? 'held');");
    expect(page).toMatch(/if \(privateWaitActive\) \{\s*setPrivateWaitStep\('confirm'\);/);
    expect(page).toContain('onEndSeat={endPrivateSeat}');
    expect(page).toContain('notePrivateMatchCancelledRef.current()');
  });
  it('the lobby never closes a match itself: it opens the same question', () => {
    const lobby = readFileSync(resolve(__dirname, '../../src/pages/ClubHomePage.tsx'), 'utf8');
    expect(lobby).not.toContain('closePrivateSeatFirstMatch');
    expect(lobby).toContain('?close=1');
    expect(page.match(/closePrivateSeatFirstMatch\(/g)).toHaveLength(1);
  });
  it('no exit takes the result page away from the player', () => {
    expect(page).toContain('if (notePrivateMatchCancelledRef.current()) return;');
    expect(page).toContain('if (privateWaitEndingRef.current) return;');
  });
  it('the panel rim never paints the close circle of the master art', () => {
    const { container } = render(<TournamentCobaltFrame variant="panel" />);
    const slices = [...container.querySelectorAll('.tournament-cobalt__slice')];
    expect(slices).toHaveLength(9);
    // The circle is at x 1268 to 1312, y 149 to 193 of the 1366 x 1025 board.
    const { closeArt } = COBALT_ELEMENTS;
    const arts = [...container.querySelectorAll<HTMLElement>('.tournament-cobalt__art')];
    expect(arts.length).toBeGreaterThan(7);
    for (const { style } of arts) {
      const [sizeX, sizeY] = style.backgroundSize.split(' ').map(parseFloat);
      const [posX, posY] = style.backgroundPosition.split(' ').map(parseFloat);
      const [width, height] = [(1366 * 100) / sizeX, (1025 * 100) / sizeY];
      const [x, y] = [(posX / 100) * (1366 - width), (posY / 100) * (1025 - height)];
      const apart =
        x + width <= closeArt.x ||
        x >= closeArt.x + closeArt.width ||
        y + height <= closeArt.y ||
        y >= closeArt.y + closeArt.height;
      expect(apart, `slice at ${x.toFixed(0)}, ${y.toFixed(0)}`).toBe(true);
    }
  });
  it('the stylesheet has no hover, yellow or gold', () => {
    const css = readFileSync(
      resolve(__dirname, '../../src/components/table/PrivateMatchWaitScreen.css'),
      'utf8'
    );
    expect(css).not.toMatch(/:hover|gold|yellow|#ffd700/i);
  });
});
