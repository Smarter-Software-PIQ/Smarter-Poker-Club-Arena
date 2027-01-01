/**
 * "Not Today" on a starred tournament's page (owner, 2026-12-31).
 * Covers every server answer, the database that does not have the functions
 * yet, a failed call, the cases where nothing is drawn, and the control wired
 * to the lobby's own favorites door.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
const favorites = vi.hoisted(() => ({
  fetchLobbyFavorites: vi.fn(),
  pendingFavoriteStates: vi.fn(() => ({}) as Record<string, boolean>),
}));
const toast = vi.hoisted(() => ({ showToast: vi.fn() }));

vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc } }));
vi.mock('../../src/components/lobby/lobbyFavorites', () => ({
  LOBBY_FAVORITES_CHANGED: 'ca-lobby-favorites-changed',
  ...favorites,
}));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => toast }));

import FavoriteReminderToday from '../../src/pages/tournament/FavoriteReminderToday';
import {
  REMINDER_ALREADY_SENT_MESSAGE,
  REMINDER_FAILED_MESSAGE,
  REMINDER_NOT_A_FAVORITE_MESSAGE,
  REMINDER_NOT_UPCOMING_MESSAGE,
  REMINDER_OPTIONS_RPC,
  REMINDER_RESTORED_MESSAGE,
  REMINDER_SKIPPED_MESSAGE,
  REMINDER_SKIP_RPC,
  REMINDER_TODAY_OFF,
  REMINDER_TODAY_ON,
  REMINDER_TODAY_RESTORE,
  REMINDER_TODAY_SENT,
  REMINDER_TODAY_SKIP,
  REMINDER_UNAVAILABLE_MESSAGE,
  isMissingFunction,
  readReminderOptions,
  readSkipAnswer,
  reminderTodayView,
  reminderTodayWords,
  skipOutcomeEffect,
  type ReminderOptionsRead,
} from '../../src/pages/tournament/reminderTodayDecision';

const ID = '7d000000-0000-4000-8000-000000000001';
const ready = (skipped: string[] = []): ReminderOptionsRead => ({ status: 'ready', skipped });
const base = {
  tournamentId: ID,
  signedIn: true,
  scheduledMtt: true,
  started: false,
  starred: true as boolean | null,
  options: ready() as ReminderOptionsRead | null,
};

describe('reading the options', () => {
  it('reads the skipped editions the server lists', () => {
    expect(
      readReminderOptions({
        data: { lead_minutes: 3, satellites: false, skipped: [ID, 7, ''] },
        error: null,
      })
    ).toEqual({ status: 'ready', skipped: [ID] });
  });
  it.each(['PGRST202', '42883'])('a database without the function (%s) is missing', (code) => {
    expect(readReminderOptions({ data: null, error: { code } })).toEqual({ status: 'missing' });
    expect(isMissingFunction({ code })).toBe(true);
  });
  it('any other error, or an unreadable answer, is unknown and never "nothing skipped"', () => {
    expect(readReminderOptions({ data: null, error: { code: '57014' } }).status).toBe('unknown');
    expect(readReminderOptions({ data: null, error: null }).status).toBe('unknown');
    expect(readReminderOptions({ data: [], error: null }).status).toBe('unknown');
    expect(readReminderOptions({ data: { lead_minutes: 3 }, error: null }).status).toBe('unknown');
    expect(isMissingFunction({ code: '57014' })).toBe(false);
    expect(isMissingFunction(null)).toBe(false);
  });
});

describe('whether the control is drawn', () => {
  it('a starred, upcoming scheduled tournament shows the reminder as on', () => {
    expect(reminderTodayView(base)).toBe('on');
  });
  it('shows it as skipped when the server lists this edition', () => {
    expect(reminderTodayView({ ...base, options: ready(['other', ID]) })).toBe('skipped');
    expect(reminderTodayView({ ...base, options: ready(['other']) })).toBe('on');
  });
  it('draws nothing once the event has started', () => {
    expect(reminderTodayView({ ...base, started: true })).toBe('hidden');
  });
  it('draws nothing for a Sit N Go or a Spin', () => {
    expect(reminderTodayView({ ...base, scheduledMtt: false })).toBe('hidden');
  });
  it('draws nothing when the event is not starred, or the star is not known', () => {
    expect(reminderTodayView({ ...base, starred: false })).toBe('hidden');
    expect(reminderTodayView({ ...base, starred: null })).toBe('hidden');
  });
  it('draws nothing when the database does not have the functions yet', () => {
    expect(reminderTodayView({ ...base, options: { status: 'missing' } })).toBe('hidden');
  });
  it('draws nothing while the options are unread, or could not be read', () => {
    expect(reminderTodayView({ ...base, options: null })).toBe('hidden');
    expect(reminderTodayView({ ...base, options: { status: 'unknown' } })).toBe('hidden');
  });
  it('draws nothing for a signed-out visitor or a page with no event', () => {
    expect(reminderTodayView({ ...base, signedIn: false })).toBe('hidden');
    expect(reminderTodayView({ ...base, tournamentId: null })).toBe('hidden');
  });
});

describe('what the server answered to a tap', () => {
  const ok = (data: unknown) => ({ data, error: null });
  it('a confirmed skip', () => {
    expect(readSkipAnswer(ok({ ok: true, skipped: true, already_reminded: false }), true)).toBe(
      'skipped'
    );
  });
  it('a reminder that already went out cannot be skipped', () => {
    expect(readSkipAnswer(ok({ ok: true, skipped: false, already_reminded: true }), true)).toBe(
      'already_reminded'
    );
  });
  it('a confirmed restore', () => {
    expect(readSkipAnswer(ok({ ok: true, skipped: false, already_reminded: false }), false)).toBe(
      'restored'
    );
  });
  it('the two refusals', () => {
    expect(readSkipAnswer(ok({ ok: false, reason: 'not_upcoming' }), true)).toBe('not_upcoming');
    expect(readSkipAnswer(ok({ ok: false, reason: 'not_a_favorite' }), false)).toBe(
      'not_a_favorite'
    );
  });
  it.each(['PGRST202', '42883'])('a database without the function (%s)', (code) => {
    expect(readSkipAnswer({ data: null, error: { code } }, true)).toBe('missing');
  });
  it('an error is an error', () => {
    expect(readSkipAnswer({ data: null, error: { code: '42501', message: 'x' } }, true)).toBe(
      'error'
    );
  });
  it('an ok answer that does not confirm what was asked is never a success', () => {
    expect(readSkipAnswer(ok({ ok: true, skipped: false, already_reminded: false }), true)).toBe(
      'error'
    );
    expect(readSkipAnswer(ok({ ok: true, skipped: true }), false)).toBe('error');
    expect(readSkipAnswer(ok({ ok: true }), false)).toBe('error');
    expect(readSkipAnswer(ok({ ok: false, reason: 'something_new' }), true)).toBe('error');
    expect(readSkipAnswer(ok(null), true)).toBe('error');
    expect(readSkipAnswer(ok({ skipped: true }), true)).toBe('error');
    expect(readSkipAnswer(ok('ok'), true)).toBe('error');
  });
});

describe('what the player is shown and told', () => {
  it('each outcome has its state, its words and its tone', () => {
    expect(skipOutcomeEffect('skipped', 'on')).toEqual({
      view: 'skipped',
      message: REMINDER_SKIPPED_MESSAGE,
      tone: 'success',
    });
    expect(skipOutcomeEffect('restored', 'skipped')).toEqual({
      view: 'on',
      message: REMINDER_RESTORED_MESSAGE,
      tone: 'success',
    });
    expect(skipOutcomeEffect('already_reminded', 'on')).toEqual({
      view: 'sent',
      message: REMINDER_ALREADY_SENT_MESSAGE,
      tone: 'info',
    });
    expect(skipOutcomeEffect('not_upcoming', 'on')).toEqual({
      view: 'hidden',
      message: REMINDER_NOT_UPCOMING_MESSAGE,
      tone: 'info',
    });
    expect(skipOutcomeEffect('not_a_favorite', 'skipped')).toEqual({
      view: 'hidden',
      message: REMINDER_NOT_A_FAVORITE_MESSAGE,
      tone: 'info',
    });
    expect(skipOutcomeEffect('missing', 'on')).toEqual({
      view: 'hidden',
      message: REMINDER_UNAVAILABLE_MESSAGE,
      tone: 'error',
    });
  });
  it('a failure keeps the state the player was looking at', () => {
    expect(skipOutcomeEffect('error', 'on')).toEqual({
      view: 'on',
      message: REMINDER_FAILED_MESSAGE,
      tone: 'error',
    });
    expect(skipOutcomeEffect('error', 'skipped').view).toBe('skipped');
  });
  it('only success outcomes are told as success', () => {
    for (const outcome of [
      'already_reminded',
      'not_upcoming',
      'not_a_favorite',
      'missing',
      'error',
    ] as const) {
      expect(skipOutcomeEffect(outcome, 'on').tone).not.toBe('success');
    }
  });
  it('the words of each drawn state', () => {
    expect(reminderTodayWords('on')).toEqual({ line: REMINDER_TODAY_ON, key: REMINDER_TODAY_SKIP });
    expect(reminderTodayWords('skipped')).toEqual({
      line: REMINDER_TODAY_OFF,
      key: REMINDER_TODAY_RESTORE,
    });
    expect(reminderTodayWords('sent')).toEqual({ line: REMINDER_TODAY_SENT, key: null });
  });
  it('every word a player reads is Title Case with no em dash', () => {
    for (const text of [
      REMINDER_TODAY_ON,
      REMINDER_TODAY_OFF,
      REMINDER_TODAY_SENT,
      REMINDER_TODAY_SKIP,
      REMINDER_TODAY_RESTORE,
      REMINDER_SKIPPED_MESSAGE,
      REMINDER_RESTORED_MESSAGE,
      REMINDER_ALREADY_SENT_MESSAGE,
      REMINDER_NOT_UPCOMING_MESSAGE,
      REMINDER_NOT_A_FAVORITE_MESSAGE,
      REMINDER_UNAVAILABLE_MESSAGE,
      REMINDER_FAILED_MESSAGE,
    ]) {
      expect(text).not.toContain('\u2014');
      for (const word of text.split(/\s+/)) expect(word[0]).toBe(word[0].toUpperCase());
    }
  });
});

describe('the control on the page', () => {
  const USER = 'player-1';
  function answers(options: unknown, skip?: (args: Record<string, unknown>) => unknown) {
    rpc.mockImplementation(async (name: string, args?: Record<string, unknown>) => {
      if (name === REMINDER_OPTIONS_RPC) return options;
      if (name === REMINDER_SKIP_RPC && skip) return skip(args ?? {});
      return { data: null, error: { code: 'PGRST202' } };
    });
  }
  function starredWith(ids: string[], ok = true) {
    favorites.fetchLobbyFavorites.mockResolvedValue({ ok, ids, cashIds: [], revisions: {} });
  }
  function mount(over: Partial<Parameters<typeof FavoriteReminderToday>[0]> = {}) {
    return render(
      <FavoriteReminderToday
        tournamentId={ID}
        userId={USER}
        scheduledMtt
        started={false}
        {...over}
      />
    );
  }
  const control = () => screen.queryByTestId('favorite-reminder-today');
  const key = () => screen.getByTestId('favorite-reminder-today-key');
  const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

  beforeEach(() => {
    rpc.mockReset();
    toast.showToast.mockReset();
    favorites.fetchLobbyFavorites.mockReset();
    favorites.pendingFavoriteStates.mockReset();
    favorites.pendingFavoriteStates.mockReturnValue({});
  });
  afterEach(cleanup);

  it('skips today and can be put back, each only after the server says ok', async () => {
    starredWith([ID]);
    answers({ data: { lead_minutes: 3, satellites: false, skipped: [] }, error: null }, (args) => ({
      data: { ok: true, skipped: args.p_skip === true, already_reminded: false },
      error: null,
    }));
    mount();
    await waitFor(() => expect(control()?.getAttribute('data-state')).toBe('on'));
    expect(screen.getByText(REMINDER_TODAY_ON)).toBeTruthy();
    expect(key().textContent).toBe(REMINDER_TODAY_SKIP);

    fireEvent.click(key());
    await waitFor(() => expect(control()?.getAttribute('data-state')).toBe('skipped'));
    expect(rpc).toHaveBeenCalledWith(REMINDER_SKIP_RPC, { p_tournament_id: ID, p_skip: true });
    expect(screen.getByText(REMINDER_TODAY_OFF)).toBeTruthy();
    expect(key().textContent).toBe(REMINDER_TODAY_RESTORE);
    expect(toast.showToast).toHaveBeenLastCalledWith(REMINDER_SKIPPED_MESSAGE, 'success');

    fireEvent.click(key());
    await waitFor(() => expect(control()?.getAttribute('data-state')).toBe('on'));
    expect(rpc).toHaveBeenLastCalledWith(REMINDER_SKIP_RPC, { p_tournament_id: ID, p_skip: false });
    expect(toast.showToast).toHaveBeenLastCalledWith(REMINDER_RESTORED_MESSAGE, 'success');
  });

  it('opens as skipped when the server already lists this edition', async () => {
    starredWith([ID]);
    answers({ data: { skipped: [ID] }, error: null });
    mount();
    await waitFor(() => expect(control()?.getAttribute('data-state')).toBe('skipped'));
  });

  it('a failed call changes nothing and is told as an error', async () => {
    starredWith([ID]);
    answers({ data: { skipped: [] }, error: null }, () => ({
      data: null,
      error: { code: '57014', message: 'canceling statement' },
    }));
    mount();
    await waitFor(() => expect(control()).toBeTruthy());
    fireEvent.click(key());
    await waitFor(() => expect(toast.showToast).toHaveBeenCalledTimes(1));
    expect(toast.showToast).toHaveBeenCalledWith(REMINDER_FAILED_MESSAGE, 'error');
    expect(control()?.getAttribute('data-state')).toBe('on');
    expect(key().textContent).toBe(REMINDER_TODAY_SKIP);
    expect((key() as HTMLButtonElement).disabled).toBe(false);
  });

  it('a call that throws is an error too, never a success', async () => {
    starredWith([ID]);
    rpc.mockImplementation(async (name: string) => {
      if (name === REMINDER_OPTIONS_RPC) return { data: { skipped: [] }, error: null };
      throw new Error('network');
    });
    mount();
    await waitFor(() => expect(control()).toBeTruthy());
    fireEvent.click(key());
    await waitFor(() =>
      expect(toast.showToast).toHaveBeenCalledWith(REMINDER_FAILED_MESSAGE, 'error')
    );
    expect(control()?.getAttribute('data-state')).toBe('on');
  });

  it('a reminder already sent is said plainly and the key goes away', async () => {
    starredWith([ID]);
    answers({ data: { skipped: [] }, error: null }, () => ({
      data: { ok: true, skipped: false, already_reminded: true },
      error: null,
    }));
    mount();
    await waitFor(() => expect(control()).toBeTruthy());
    fireEvent.click(key());
    await waitFor(() => expect(control()?.getAttribute('data-state')).toBe('sent'));
    expect(screen.getByText(REMINDER_TODAY_SENT)).toBeTruthy();
    expect(screen.queryByTestId('favorite-reminder-today-key')).toBeNull();
    expect(toast.showToast).toHaveBeenCalledWith(REMINDER_ALREADY_SENT_MESSAGE, 'info');
  });

  it.each([
    ['not_upcoming', REMINDER_NOT_UPCOMING_MESSAGE],
    ['not_a_favorite', REMINDER_NOT_A_FAVORITE_MESSAGE],
  ])('%s removes the control with a plain message', async (reason, message) => {
    starredWith([ID]);
    answers({ data: { skipped: [] }, error: null }, () => ({
      data: { ok: false, reason },
      error: null,
    }));
    mount();
    await waitFor(() => expect(control()).toBeTruthy());
    fireEvent.click(key());
    await waitFor(() => expect(control()).toBeNull());
    expect(toast.showToast).toHaveBeenCalledWith(message, 'info');
  });

  it.each(['PGRST202', '42883'])(
    'is not drawn at all when the database does not have the function (%s)',
    async (code) => {
      starredWith([ID]);
      answers({ data: null, error: { code, message: 'Could not find the function' } });
      mount();
      await waitFor(() => expect(rpc).toHaveBeenCalledWith(REMINDER_OPTIONS_RPC));
      await settled();
      expect(control()).toBeNull();
      expect(toast.showToast).not.toHaveBeenCalled();
    }
  );

  it('is not drawn, and asks the server nothing, for an event that has started', async () => {
    starredWith([ID]);
    answers({ data: { skipped: [] }, error: null });
    mount({ started: true });
    await settled();
    expect(control()).toBeNull();
    expect(favorites.fetchLobbyFavorites).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('is not drawn for a Sit N Go or a Spin', async () => {
    starredWith([ID]);
    answers({ data: { skipped: [] }, error: null });
    mount({ scheduledMtt: false });
    await settled();
    expect(control()).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('is not drawn for an event that is not starred, and does not read the options', async () => {
    starredWith(['another-event']);
    answers({ data: { skipped: [] }, error: null });
    mount();
    await waitFor(() => expect(favorites.fetchLobbyFavorites).toHaveBeenCalled());
    await settled();
    expect(control()).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('is not drawn when the favorites could not be read', async () => {
    starredWith([], false);
    answers({ data: { skipped: [] }, error: null });
    mount();
    await waitFor(() => expect(favorites.fetchLobbyFavorites).toHaveBeenCalled());
    await settled();
    expect(control()).toBeNull();
  });

  it('is not drawn for a signed-out visitor', async () => {
    starredWith([ID]);
    mount({ userId: null });
    await settled();
    expect(control()).toBeNull();
    expect(favorites.fetchLobbyFavorites).not.toHaveBeenCalled();
  });

  it('a star tapped on this device and not saved yet counts, as it does in the lobby', async () => {
    starredWith([]);
    favorites.pendingFavoriteStates.mockReturnValue({ [ID]: true });
    answers({ data: { skipped: [] }, error: null });
    mount();
    await waitFor(() => expect(control()?.getAttribute('data-state')).toBe('on'));
    expect(favorites.pendingFavoriteStates).toHaveBeenCalledWith(USER);
  });

  it('follows the star when it changes elsewhere', async () => {
    starredWith([ID]);
    answers({ data: { skipped: [] }, error: null });
    mount();
    await waitFor(() => expect(control()).toBeTruthy());
    starredWith([]);
    window.dispatchEvent(new CustomEvent('ca-lobby-favorites-changed'));
    await waitFor(() => expect(control()).toBeNull());
  });
});
