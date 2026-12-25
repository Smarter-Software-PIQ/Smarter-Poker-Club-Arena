/**
 * A link that did not come from smarter.poker can never sign a player in
 * (security review 2026-12-10, lane W3-D).
 *
 * Every auth email the app sends points at https://smarter.poker/hub/club-arena
 * (src/lib/authReturnUrl.ts). Any app, page or QR code can open the custom
 * scheme, so before this fix clubarena://lobby#access_token=A&refresh_token=R
 * reached supabase.auth.setSession() and signed the player into the account
 * the link chose (login CSRF / session fixation). A foreign ?code= reached
 * exchangeCodeForSession() the same way.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const navigate = vi.fn();
const setSession = vi.fn(async () => ({ data: {}, error: null }));
const exchangeCodeForSession = vi.fn(async () => ({ data: {}, error: null }));

vi.mock('../../src/lib/routerBridge', () => ({
  appNavigate: (...args: unknown[]) => navigate(...args),
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: { auth: { setSession, exchangeCodeForSession } },
}));

import { handleAppUrl, parseAppUrl } from '../../src/lib/native/deepLinks';

beforeEach(() => {
  navigate.mockClear();
  setSession.mockClear();
  exchangeCodeForSession.mockClear();
});

describe('only a verified https smarter.poker link may carry a session', () => {
  it('marks which link shapes are trusted for credentials', () => {
    expect(parseAppUrl('https://smarter.poker/hub/club-arena/auth')?.authTrusted).toBe(true);
    expect(parseAppUrl('https://www.smarter.poker/hub/club-arena/auth')?.authTrusted).toBe(true);
    expect(parseAppUrl('clubarena://auth')?.authTrusted).toBe(false);
    expect(parseAppUrl('http://smarter.poker/hub/club-arena/auth')?.authTrusted).toBe(false);
    expect(parseAppUrl('https://localhost/auth')?.authTrusted).toBe(false);
    expect(parseAppUrl('capacitor://localhost/auth')?.authTrusted).toBe(false);
  });

  it('refuses tokens carried by the custom scheme and routes as a plain link', async () => {
    await handleAppUrl('clubarena://lobby#access_token=ATTACKER&refresh_token=ATTACKER_R');
    expect(setSession).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('/lobby');
  });

  it('refuses a code carried by the custom scheme and drops it from the path', async () => {
    await handleAppUrl('clubarena://clubs/abc?code=ATTACKER_CODE&x=1');
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('/clubs/abc?x=1');
  });

  it('refuses a foreign recovery link instead of opening "set a new password"', async () => {
    await handleAppUrl(
      'clubarena://auth?mode=update#access_token=A2&refresh_token=R2&type=recovery'
    );
    expect(setSession).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('/');
  });

  it('refuses tokens on plain http even for smarter.poker', async () => {
    await handleAppUrl('http://smarter.poker/hub/club-arena/#access_token=A3&refresh_token=R3');
    expect(setSession).not.toHaveBeenCalled();
  });

  it('still honours the real recovery email link on https smarter.poker', async () => {
    await handleAppUrl(
      'https://smarter.poker/hub/club-arena/auth?mode=update#access_token=A4&refresh_token=R4&type=recovery'
    );
    expect(setSession).toHaveBeenCalledWith({ access_token: 'A4', refresh_token: 'R4' });
    expect(navigate).toHaveBeenCalledWith('/auth?mode=update', { replace: true });
  });

  it('still honours a code on the https smarter.poker link', async () => {
    await handleAppUrl('https://smarter.poker/hub/club-arena/auth?code=GOOD');
    expect(exchangeCodeForSession).toHaveBeenCalledWith('GOOD');
  });
});
