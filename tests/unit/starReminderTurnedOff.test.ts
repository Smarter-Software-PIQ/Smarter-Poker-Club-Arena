/**
 * A player who turned Favorite Tournament Reminders off is not asked to turn
 * notifications on when they star a tournament (2026-12-31). Until this test
 * the prompt read the device only, so a player who had said no was asked again
 * once a session.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/lib/pushClient', () => ({
  enablePush: vi.fn(async () => ({ ok: true })),
  hasLocalSubscription: vi.fn(async () => false),
  isIos: vi.fn(() => false),
  isIosStandalonePwa: vi.fn(() => false),
  isWebPushSupported: vi.fn(() => true),
  notificationPermission: vi.fn(() => 'default'),
}));
const auth = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { auth } }));

import {
  STAR_REMINDER_ASK,
  STAR_REMINDER_PREFERENCE_KEY,
  offerStarReminderPrompt,
  resetStarReminderPromptForTests,
  starReminderTurnedOff,
  type StarReminderDeps,
  type StarReminderDevice,
} from '../../src/components/lobby/starReminder';

const NOW = Date.parse('2026-12-31T20:00:00Z');
const device: StarReminderDevice = {
  supported: true,
  iosNeedsInstall: false,
  permission: 'default',
  subscribed: false,
};
function deps(over: Partial<StarReminderDeps> = {}, d: Partial<StarReminderDevice> = {}) {
  return {
    readDevice: vi.fn(async () => ({ ...device, ...d })),
    enable: vi.fn(async () => ({ ok: true })),
    permission: vi.fn(() => 'granted' as const),
    ...over,
  } satisfies StarReminderDeps;
}
const door = () => ({ showToast: vi.fn() });

beforeEach(() => {
  sessionStorage.clear();
  resetStarReminderPromptForTests();
  auth.getSession.mockReset();
  vi.unstubAllGlobals();
});

describe('reading the switches', () => {
  it('the key is the one the database files the reminder under', () => {
    expect(STAR_REMINDER_PREFERENCE_KEY).toBe('tournament_favorite');
  });
  it('the type switched off is off', () => {
    expect(starReminderTurnedOff({ prefs: { tournament_favorite: false } }, NOW)).toBe(true);
  });
  it('a snooze still running is off; one that ended is on', () => {
    expect(
      starReminderTurnedOff({ prefs: { tournament_favorite: '2027-01-01T14:00:00Z' } }, NOW)
    ).toBe(true);
    expect(
      starReminderTurnedOff({ prefs: { tournament_favorite: '2026-12-31T08:00:00Z' } }, NOW)
    ).toBe(false);
  });
  it('its phone push switched off is off', () => {
    expect(starReminderTurnedOff({ prefs: { 'phone:tournament_favorite': false } }, NOW)).toBe(
      true
    );
  });
  it('everything muted, or notifications off for the account, is off', () => {
    expect(starReminderTurnedOff({ prefs: {}, muteAll: true }, NOW)).toBe(true);
    expect(starReminderTurnedOff({ prefs: {}, pushEnabled: false }, NOW)).toBe(true);
  });
  it('a key the answer does not carry is on, like every other type switched off', () => {
    expect(starReminderTurnedOff({ prefs: {} }, NOW)).toBe(false);
    expect(starReminderTurnedOff({}, NOW)).toBe(false);
    expect(
      starReminderTurnedOff(
        { prefs: { tournament_starting: false, bonus: false }, muteAll: false, pushEnabled: true },
        NOW
      )
    ).toBe(false);
    expect(starReminderTurnedOff({ prefs: { tournament_favorite: true } }, NOW)).toBe(false);
  });
  it('an unreadable answer is never "off"', () => {
    expect(starReminderTurnedOff(null, NOW)).toBe(false);
    expect(starReminderTurnedOff(undefined, NOW)).toBe(false);
    expect(starReminderTurnedOff({ prefs: 'nope' }, NOW)).toBe(false);
    expect(starReminderTurnedOff({ prefs: [false] }, NOW)).toBe(false);
    expect(starReminderTurnedOff({ prefs: { tournament_favorite: 'later' } }, NOW)).toBe(false);
  });
});

describe('the prompt obeys them', () => {
  it('a player who turned the reminder off is not prompted, and is not counted as offered', async () => {
    const toast = door();
    const off = deps({ readTurnedOff: vi.fn(async () => true) });
    expect(await offerStarReminderPrompt(toast, 'mtt', true, off)).toBe('none');
    expect(toast.showToast).not.toHaveBeenCalled();
    // Turned back on later in the same session: the prompt is still owed.
    const on = deps({ readTurnedOff: vi.fn(async () => false) });
    expect(await offerStarReminderPrompt(toast, 'mtt', true, on)).toBe('ask');
    expect(toast.showToast.mock.calls[0][0]).toBe(STAR_REMINDER_ASK);
  });

  it.each([
    ['a blocked browser', { permission: 'denied' as const }],
    ['an iPhone browser tab', { supported: false, iosNeedsInstall: true }],
  ])('%s is not told either when the reminder is off', async (_name, d) => {
    const toast = door();
    expect(
      await offerStarReminderPrompt(
        toast,
        'mtt',
        true,
        deps({ readTurnedOff: async () => true }, d)
      )
    ).toBe('none');
    expect(toast.showToast).not.toHaveBeenCalled();
  });

  it('switches that are on prompt as before', async () => {
    const toast = door();
    expect(
      await offerStarReminderPrompt(toast, 'mtt', true, deps({ readTurnedOff: async () => false }))
    ).toBe('ask');
    expect(toast.showToast).toHaveBeenCalledTimes(1);
  });

  it('switches that cannot be read prompt as before', async () => {
    const toast = door();
    expect(
      await offerStarReminderPrompt(toast, 'mtt', true, deps({ readTurnedOff: async () => null }))
    ).toBe('ask');
    resetStarReminderPromptForTests();
    sessionStorage.clear();
    const thrown = deps({
      readTurnedOff: async () => {
        throw new Error('offline');
      },
    });
    expect(await offerStarReminderPrompt(toast, 'mtt', true, thrown)).toBe('ask');
    expect(toast.showToast).toHaveBeenCalledTimes(2);
  });

  it('the switches are not read when there is nothing to say', async () => {
    const toast = door();
    const readTurnedOff = vi.fn(async () => true);
    await offerStarReminderPrompt(
      toast,
      'mtt',
      true,
      deps({ readTurnedOff }, { permission: 'granted', subscribed: true })
    );
    await offerStarReminderPrompt(toast, 'cash', true, deps({ readTurnedOff }));
    await offerStarReminderPrompt(toast, 'mtt', false, deps({ readTurnedOff }));
    expect(readTurnedOff).not.toHaveBeenCalled();
  });

  it('two stars tapped while the switches are being read ask once', async () => {
    const toast = door();
    const d = deps({ readTurnedOff: async () => false });
    await Promise.all([
      offerStarReminderPrompt(toast, 'mtt', true, d),
      offerStarReminderPrompt(toast, 'mtt', true, d),
    ]);
    expect(toast.showToast).toHaveBeenCalledTimes(1);
  });
});

describe('the default read, through the player session', () => {
  const signedIn = () =>
    auth.getSession.mockResolvedValue({ data: { session: { access_token: 'token-1' } } });
  const reply = (body: unknown, ok = true) =>
    vi.fn(async () => ({ ok, json: async () => body }) as unknown as Response);
  // The default deps are used when none are passed; the device read is mocked above.

  it('asks the push-types route with the session and stays quiet when the type is off', async () => {
    signedIn();
    const request = reply({ prefs: { tournament_favorite: false }, pushEnabled: true });
    vi.stubGlobal('fetch', request);
    const toast = door();
    expect(await offerStarReminderPrompt(toast, 'mtt', true)).toBe('none');
    expect(toast.showToast).not.toHaveBeenCalled();
    const [url, init] = request.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/notifications/push-types');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer token-1');
  });

  it('prompts when the type is on', async () => {
    signedIn();
    vi.stubGlobal('fetch', reply({ prefs: {}, pushEnabled: true, muteAll: false }));
    const toast = door();
    expect(await offerStarReminderPrompt(toast, 'mtt', true)).toBe('ask');
  });

  it.each([
    ['the route refuses', () => reply({ error: 'no' }, false)],
    ['the route answers nonsense', () => reply('nope')],
    [
      'the request fails',
      () =>
        vi.fn(async () => {
          throw new Error('offline');
        }),
    ],
  ])('keeps the earlier behaviour when %s', async (_name, make) => {
    signedIn();
    vi.stubGlobal('fetch', make());
    const toast = door();
    expect(await offerStarReminderPrompt(toast, 'mtt', true)).toBe('ask');
  });

  it('keeps the earlier behaviour with no session, and asks the route nothing', async () => {
    auth.getSession.mockResolvedValue({ data: { session: null } });
    const request = reply({ prefs: { tournament_favorite: false } });
    vi.stubGlobal('fetch', request);
    const toast = door();
    expect(await offerStarReminderPrompt(toast, 'mtt', true)).toBe('ask');
    expect(request).not.toHaveBeenCalled();
  });
});
