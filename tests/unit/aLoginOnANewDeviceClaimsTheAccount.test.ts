import { requestPairingAndWait } from '../../src/lib/activeLogin';
/**
 * Device pairing (Dan, 2026-11-01): a login on a different physical device
 * signs the others out; browsers on the SAME physical device coexist, joined
 * by approval from a browser already on that device. Identity is the enrolled
 * token, never a header, so it is unforgeable and UA-independent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpcMock = vi.hoisted(() => vi.fn());
const queryMock = vi.hoisted(() => vi.fn());
const channelCallbacks = vi.hoisted(
  () => [] as Array<(p: { new: Record<string, unknown> }) => void>
);
const subscribeCallbacks = vi.hoisted(() => [] as Array<(status: string) => void>);
const rejectionMock = vi.hoisted(() => vi.fn());
const authListeners = vi.hoisted(() => [] as Array<(e: string, s: unknown) => void>);
const channelFactory = vi.hoisted(() => () => ({
  on(_event: unknown, _filter: unknown, cb: (p: { new: Record<string, unknown> }) => void) {
    channelCallbacks.push(cb);
    return this;
  },
  subscribe(cb?: (status: string) => void) {
    if (cb) subscribeCallbacks.push(cb);
    return this;
  },
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    rpc: (...args: unknown[]) => rpcMock(...args),
    from: () => {
      const query = {
        select: () => query,
        eq: () => query,
        gte: () => queryMock(),
        maybeSingle: () => queryMock(),
      };
      return query;
    },
    channel: () => channelFactory(),
    removeChannel: () => Promise.resolve(),
    auth: {
      getSession: () => Promise.resolve({ data: { session: { user: { id: 'u1' } } } }),
      onAuthStateChange: (cb: (e: string, s: unknown) => void) => {
        authListeners.push(cb);
        return { data: { subscription: { unsubscribe() {} } } };
      },
    },
  },
}));

vi.mock('../../src/lib/sessionRevoked', () => ({
  handleEngineAuthRejection: (...args: unknown[]) => rejectionMock(...args),
  ANOTHER_DEVICE_SOURCE: 'account:another_device_login',
}));

import {
  ENROLLED_DEVICE_STORAGE_KEY,
  RESUME_SESSION_GONE_SOURCE,
  __resetActiveLoginForTests,
  enrollDevice,
  sessionIdOf,
  startSingleActiveLogin,
} from '../../src/lib/activeLogin';
import { __resetDeviceSightingForTests } from '../../src/lib/deviceSighting';
import {
  fixtureBrowserDevice,
  fixtureBrowserStorage,
  fixtureEnrollmentObserved,
} from '../e2e/support/fixtureBrowserDevice';

import {
  customizationEnrollmentObserved,
  enrollCustomizationBrowser,
} from '../e2e/support/customizationBrowserEnrollment';

import { preferenceDeviceGateObserved } from '../e2e/support/preferenceBrowserEnrollment';

const SID_A = '11111111-2222-4333-8444-555555555555';
const SID_B = '99999999-8888-4777-8666-555555555555';
const DEV = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

function tokenWith(sessionId: string): string {
  const payload = Buffer.from(JSON.stringify({ session_id: sessionId, sub: 'user-1' }))
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `header.${payload}.sig`;
}
async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}
function clickButton(text: string): boolean {
  const btns = Array.from(document.querySelectorAll('button')) as HTMLButtonElement[];
  const b = btns.find((x) => (x.textContent || '').includes(text));
  if (b) {
    b.click();
    return true;
  }
  return false;
}

beforeEach(() => {
  rpcMock.mockReset();
  queryMock.mockReset().mockResolvedValue({ data: null, error: null });
  channelCallbacks.length = 0;
  subscribeCallbacks.length = 0;
  rejectionMock.mockReset();
  authListeners.length = 0;
  localStorage.clear();
  document.body.innerHTML = '';
  __resetActiveLoginForTests();
  __resetDeviceSightingForTests();
});
afterEach(() => {
  __resetActiveLoginForTests();
  document.body.innerHTML = '';
});

describe('sessionIdOf', () => {
  it('reads the GoTrue session id, rejects garbage', () => {
    expect(sessionIdOf(tokenWith(SID_A))).toBe(SID_A);
    expect(sessionIdOf(null)).toBeNull();
    expect(sessionIdOf('nope')).toBeNull();
  });
});

describe('enrollDevice', () => {
  it('a bound browser records its device and shows no prompt', async () => {
    rpcMock.mockResolvedValue({
      data: { ok: true, bound: true, device_id: DEV, kicked: 0 },
      error: null,
    });
    await enrollDevice(tokenWith(SID_A));
    await settle();
    expect(rpcMock.mock.calls[0][0]).toBe('ca_claim_active_login');
    expect(localStorage.getItem(ENROLLED_DEVICE_STORAGE_KEY)).toBe(DEV);
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  });

  it('a new browser on an existing account registers without a device chooser', async () => {
    rpcMock.mockImplementation((name: string) => {
      if (name === 'ca_claim_active_login')
        return Promise.resolve({
          data: { ok: true, needs_choice: true, devices: [{ id: DEV, label: 'Dan Mac' }] },
          error: null,
        });
      if (name === 'ca_register_new_device')
        return Promise.resolve({
          data: { ok: true, device_id: 'new-dev', kicked: 2 },
          error: null,
        });
      return Promise.resolve({ data: {}, error: null });
    });
    await enrollDevice(tokenWith(SID_A));
    await settle();
    expect(document.body.textContent).not.toContain('Is This The Same Device');
    expect(clickButton('This Is A New Device')).toBe(false);
    await settle();
    expect(rpcMock.mock.calls.some((c) => c[0] === 'ca_register_new_device')).toBe(true);
  });

  it('a cache-empty preference device observes the real choice then actual enrollment', async () => {
    const target = { userId: SID_A, origin: location.origin };
    localStorage.setItem('smarter-poker-auth', JSON.stringify({ user: { id: SID_A } }));
    rpcMock.mockImplementation(async (name: string) => ({
      data:
        name === 'ca_claim_active_login'
          ? { ok: true, needs_choice: true, devices: [{ id: DEV, label: 'Previous Device' }] }
          : { ok: true, device_id: DEV },
      error: null,
    }));
    expect(preferenceDeviceGateObserved(target)).toBeNull();
    await enrollDevice(tokenWith(SID_A));
    await settle();
    expect(preferenceDeviceGateObserved(target)).toBe('enrolled');
    expect(preferenceDeviceGateObserved({ ...target, userId: SID_B })).toBeNull();
    expect(clickButton('This Is A New Device')).toBe(false);
    await settle();
    expect(preferenceDeviceGateObserved(target)).toBe('enrolled');
    expect(customizationEnrollmentObserved(target)?.device).toBe(DEV);
  });

  it('picking "same device" requests pairing for that device', async () => {
    rpcMock.mockImplementation((name: string) => {
      if (name === 'ca_claim_active_login')
        return Promise.resolve({
          data: { ok: true, needs_choice: true, devices: [{ id: DEV, label: 'Dan Mac' }] },
          error: null,
        });
      if (name === 'ca_request_pairing')
        return Promise.resolve({ data: { ok: true, request_id: 'req-1' }, error: null });
      return Promise.resolve({ data: {}, error: null });
    });
    await enrollDevice(tokenWith(SID_A));
    await settle();
    void requestPairingAndWait(DEV, 'Dan Mac');
    await settle();
    const call = rpcMock.mock.calls.find((c) => c[0] === 'ca_request_pairing');
    expect(call).toBeTruthy();
    expect((call![1] as { p_target_device_id: string }).p_target_device_id).toBe(DEV);
    expect(document.body.textContent).toContain('Waiting For Approval');
  });

  it('the pairing wait polls fast only while its channel is not subscribed', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      rpcMock.mockImplementation((name: string) => {
        if (name === 'ca_claim_active_login')
          return Promise.resolve({
            data: { ok: true, needs_choice: true, devices: [{ id: DEV, label: 'Dan Mac' }] },
            error: null,
          });
        if (name === 'ca_request_pairing')
          return Promise.resolve({ data: { ok: true, request_id: 'req-1' }, error: null });
        return Promise.resolve({ data: {}, error: null });
      });
      await enrollDevice(tokenWith(SID_A));
      await settle();
      void requestPairingAndWait(DEV, 'Dan Mac');
      await settle();
      expect(document.body.textContent).toContain('Waiting For Approval');
      const pairingStatus = subscribeCallbacks.at(-1)!;
      expect(pairingStatus).toBeTypeOf('function');

      // Not subscribed yet: the read is the only path, every 2.5 s.
      queryMock.mockClear();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(queryMock).toHaveBeenCalledTimes(2);

      // Subscribed: one read to close the join gap, then only the 30 s net.
      queryMock.mockClear();
      pairingStatus('SUBSCRIBED');
      expect(queryMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(queryMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(queryMock).toHaveBeenCalledTimes(2);

      // Dropped: the fast cadence is back at once.
      queryMock.mockClear();
      pairingStatus('CHANNEL_ERROR');
      await vi.advanceTimersByTimeAsync(2_500);
      expect(queryMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a dead resumed session bounces, superseded uses the another-device source', async () => {
    rpcMock.mockResolvedValue({
      data: { ok: false, why: 'session_gone', superseded: true },
      error: null,
    });
    await enrollDevice(tokenWith(SID_A), true);
    await settle();
    expect(rejectionMock).toHaveBeenCalledWith('account:another_device_login', true);
  });

  it('a session that died another way uses the plain resume source', async () => {
    rpcMock.mockResolvedValue({
      data: { ok: false, why: 'session_gone', superseded: false },
      error: null,
    });
    await enrollDevice(tokenWith(SID_B), true);
    await settle();
    expect(rejectionMock).toHaveBeenCalledWith(RESUME_SESSION_GONE_SOURCE, true);
  });

  it('a transport error enrolls nothing and signs nobody out', async () => {
    rpcMock.mockResolvedValue({ data: null, error: { message: 'offline' } });
    await enrollDevice(tokenWith(SID_A));
    await settle();
    expect(rejectionMock).not.toHaveBeenCalled();
    expect(localStorage.getItem(ENROLLED_DEVICE_STORAGE_KEY)).toBeNull();
  });
});

describe('approval after iPhone Home Screen resume', () => {
  const pending = (id = 'pending-request') => ({
    id,
    user_id: 'u1',
    target_device_id: DEV,
    label: 'Safari On iPhone',
    status: 'pending',
    created_at: new Date().toISOString(),
  });
  async function bound() {
    rpcMock.mockResolvedValue({ data: { ok: true, bound: true, device_id: DEV }, error: null });
    await enrollDevice(tokenWith(SID_A));
    await settle();
  }
  it('loads a request inserted before the approving browser opens', async () => {
    queryMock.mockResolvedValue({ data: [pending()], error: null });
    await bound();
    expect(document.body.textContent).toContain('Add A New Browser?');
    expect(clickButton('Approve')).toBe(true);
    await settle();
    expect(rpcMock).toHaveBeenCalledWith(
      'ca_resolve_pairing',
      expect.objectContaining({
        p_request_id: 'pending-request',
        p_approve: true,
      })
    );
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  });
  it('reads missed requests on foreground and reconnect, deduplicating the live event', async () => {
    await bound();
    const row = pending();
    queryMock.mockResolvedValue({ data: [row], error: null });
    window.dispatchEvent(new Event('pageshow'));
    await settle();
    channelCallbacks[0]({ new: row });
    subscribeCallbacks[0]('SUBSCRIBED');
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(document.querySelectorAll('[role="alertdialog"]')).toHaveLength(1);
    expect(clickButton('Deny')).toBe(true);
    await settle();
    expect(rpcMock).toHaveBeenCalledWith(
      'ca_resolve_pairing',
      expect.objectContaining({ p_approve: false })
    );
  });
  it('discards a late pending read and closes prompts when the account signs out', async () => {
    startSingleActiveLogin();
    let reply!: (value: unknown) => void;
    queryMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          reply = resolve;
        })
    );
    await bound();
    authListeners[0]('SIGNED_OUT', null);
    reply({ data: [pending()], error: null });
    await settle();
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    queryMock.mockResolvedValue({ data: [pending()], error: null });
    await enrollDevice(tokenWith(SID_B));
    await settle();
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
    authListeners[0]('SIGNED_OUT', null);
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    const reads = queryMock.mock.calls.length;
    window.dispatchEvent(new Event('pageshow'));
    await settle();
    expect(queryMock.mock.calls).toHaveLength(reads);
  });
  it('ignores old, resolved and other-device requests', async () => {
    queryMock.mockResolvedValue({
      data: [
        { ...pending('old'), created_at: new Date(Date.now() - 181_000).toISOString() },
        { ...pending('other'), target_device_id: 'another-device' },
        { ...pending('resolved'), status: 'approved' },
      ],
      error: null,
    });
    await bound();
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  });
  it('keeps a failed decision visible and permits one retry after a double tap', async () => {
    queryMock.mockResolvedValue({ data: [pending()], error: null });
    await bound();
    let reply!: (value: unknown) => void;
    rpcMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          reply = resolve;
        })
    );
    clickButton('Approve');
    clickButton('Approve');
    expect(rpcMock.mock.calls.filter((c) => c[0] === 'ca_resolve_pairing')).toHaveLength(1);
    reply({ data: null, error: { message: 'offline' } });
    await settle();
    expect(document.body.textContent).toContain('Unable To Save Your Choice');
    rpcMock.mockResolvedValue({ data: { ok: true }, error: null });
    clickButton('Approve');
    await settle();
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  });
  it('requesting browser reads an approval immediately, without waiting for a realtime event', async () => {
    rpcMock.mockImplementation(async (name: string) => ({
      data:
        name === 'ca_request_pairing'
          ? { ok: true, request_id: 'req-immediate' }
          : name === 'ca_claim_active_login' &&
              rpcMock.mock.calls.filter((c) => c[0] === name).length === 1
            ? { ok: true, needs_choice: true, devices: [{ id: DEV, label: 'Safari On iPhone' }] }
            : { ok: true, bound: true, device_id: DEV },
      error: null,
    }));
    queryMock.mockResolvedValue({ data: { status: 'approved' }, error: null });
    await enrollDevice(tokenWith(SID_A));
    await settle();
    void requestPairingAndWait(DEV, 'Safari On iPhone');
    await settle();
    expect(localStorage.getItem(ENROLLED_DEVICE_STORAGE_KEY)).toBe(DEV);
    expect(document.body.textContent).not.toContain('Waiting For Approval');
  });
});

describe('startSingleActiveLogin', () => {
  it('enrolls on SIGNED_IN and INITIAL_SESSION, never on refresh or sign-out', async () => {
    rpcMock.mockResolvedValue({ data: { ok: true, bound: true, device_id: DEV }, error: null });
    startSingleActiveLogin();
    startSingleActiveLogin();
    expect(authListeners).toHaveLength(1);
    const emit = authListeners[0];
    emit('TOKEN_REFRESHED', { access_token: tokenWith(SID_A) });
    emit('SIGNED_OUT', null);
    await settle();
    expect(rpcMock).not.toHaveBeenCalled();
    emit('SIGNED_IN', { access_token: tokenWith(SID_A) });
    await settle();
    expect(rpcMock).toHaveBeenCalled();
  });
});

describe('owned disposable fixture browser continuity', () => {
  const fixture = {
    id: '12345678-1234-4234-8234-123456789abc',
    email:
      'ca-customization-cert-postdeploy-1793599200000-11111111-2222-4333-8444-555555555555@example.invalid',
    createdAt: '2026-11-02T06:00:00.000Z',
  };
  const identity = (baseURL = location.origin) =>
    fixtureBrowserDevice(fixture, fixture, fixture.email, baseURL);
  function freshBrowser(device?: ReturnType<typeof identity>) {
    localStorage.clear();
    document.body.innerHTML = '';
    __resetActiveLoginForTests();
    __resetDeviceSightingForTests();
    if (device)
      for (const item of fixtureBrowserStorage(device).origins[0].localStorage)
        localStorage.setItem(item.name, item.value);
  }
  function deviceDoor() {
    let bound: string | undefined;
    rpcMock.mockImplementation(async (name: string, args: { p_device_id: string }) => {
      expect(name).toBe('ca_claim_active_login');
      if (!bound) bound = args.p_device_id;
      return {
        data:
          bound === args.p_device_id
            ? { ok: true, bound: true, device_id: DEV }
            : { ok: false, needs_choice: true, devices: [{ id: DEV, label: 'Existing Browser' }] },
        error: null,
      };
    });
  }
  it('waits for normal first-browser enrollment for the actual hyphenated fixture names', async () => {
    const waitForFunction = vi.fn().mockResolvedValue({ dispose: vi.fn() });
    const page = {
      url: () => location.href,
      evaluate: vi.fn().mockResolvedValue(fixture.id),
      waitForFunction,
    };
    await enrollCustomizationBrowser(page as never, {
      id: fixture.id,
      email:
        'ca-customization-cert-theme-primary-1793599200000-11111111-2222-4333-8444-555555555555@example.invalid',
    });
    expect(waitForFunction).toHaveBeenCalledWith(
      customizationEnrollmentObserved,
      { userId: fixture.id, origin: location.origin },
      { timeout: 30_000 }
    );
    await expect(
      enrollCustomizationBrowser(page as never, { id: fixture.id, email: 'person@example.com' })
    ).rejects.toThrow('owned disposable');
    page.evaluate.mockResolvedValue('another-user');
    await expect(
      enrollCustomizationBrowser(page as never, {
        id: fixture.id,
        email:
          'ca-customization-cert-buyer-1793599200000-11111111-2222-4333-8444-555555555555@example.invalid',
      })
    ).rejects.toThrow('identity does not match');
  });
  it('customization accepts only the real owned enrollment and rejects pending or foreign sessions', async () => {
    const target = { userId: fixture.id, origin: location.origin };
    freshBrowser();
    localStorage.setItem('smarter-poker-auth', JSON.stringify({ user: { id: fixture.id } }));
    rpcMock.mockResolvedValue({ data: { ok: true, bound: true, device_id: DEV }, error: null });
    expect(customizationEnrollmentObserved(target)).toBeNull();
    await enrollDevice(tokenWith(SID_A));
    await settle();
    expect(customizationEnrollmentObserved(target)).toEqual({
      browser: localStorage.getItem('ca_device_id'),
      device: DEV,
    });
    expect(customizationEnrollmentObserved({ ...target, userId: 'someone-else' })).toBeNull();
    expect(
      customizationEnrollmentObserved({ ...target, origin: 'https://another.invalid' })
    ).toBeNull();
    localStorage.removeItem('ca_enrolled_device_id');
    expect(customizationEnrollmentObserved(target)).toBeNull();
  });
  it('boots only the matching fixture on its exact origin and still needs real enrollment', () => {
    const device = identity();
    const session = { user: { id: fixture.id } };
    const state = fixtureBrowserStorage(device, session);
    expect(state.origins.map(({ origin }) => origin)).toEqual([device.origin]);
    expect(state.cookies).toEqual([]);
    localStorage.clear();
    for (const { name, value } of state.origins[0].localStorage) localStorage.setItem(name, value);
    expect(localStorage.getItem('smarter-poker-auth')).toBe(JSON.stringify(session));
    expect(localStorage.getItem('club_arena_welcome_accepted')).toBe('true');
    expect(localStorage.getItem('ca_enrolled_device_id')).toBeNull();
    expect(fixtureEnrollmentObserved(device)).toBe(false);
    expect(() => fixtureBrowserStorage(device, { user: { id: DEV } })).toThrow(/identity mismatch/);
  });
  it('reproduces the old fresh-context failure through the real enrollment consumer', async () => {
    deviceDoor();
    freshBrowser();
    await enrollDevice(tokenWith(SID_A));
    await settle();
    freshBrowser();
    await enrollDevice(tokenWith(SID_B));
    await settle();
    expect(document.body.textContent).not.toContain('Is This The Same Device?');
    expect(rpcMock.mock.calls.at(-1)?.[0]).toBe('ca_register_new_device');
    expect(localStorage.getItem(ENROLLED_DEVICE_STORAGE_KEY)).toBeNull();
  });
  it('reuses only this owned account and origin browser, and observes fresh enrollment both times', async () => {
    deviceDoor();
    const device = identity();
    for (const sid of [SID_A, SID_B]) {
      freshBrowser(device);
      localStorage.setItem('smarter-poker-auth', JSON.stringify({ user: { id: fixture.id } }));
      expect(fixtureEnrollmentObserved(device)).toBe(false);
      await enrollDevice(tokenWith(sid));
      await settle();
      expect(fixtureEnrollmentObserved(device)).toBe(true);
      expect(document.body.textContent).not.toContain('Is This The Same Device?');
    }
    expect(rpcMock.mock.calls.map((call) => call[1].p_device_id)).toEqual([
      device.browserId,
      device.browserId,
    ]);
    expect(fixtureBrowserStorage(device).origins[0].localStorage).toEqual([
      { name: 'ca_device_id', value: device.browserId },
    ]);
  });
  it('assignment contexts and the later global setup share one normally enrolled fixture device', async () => {
    const { execFileSync } = await import('node:child_process');
    const assignmentBrowserState = (
      account: unknown,
      session: unknown,
      clubId: string,
      baseURL: string
    ) =>
      JSON.parse(
        execFileSync(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            `import {assignmentBrowserState} from './scripts/ci/qualify-agent-assignment-browser.mjs';
         const args=JSON.parse(process.argv[1]); console.log(JSON.stringify(await assignmentBrowserState(...args)));`,
            JSON.stringify([account, session, clubId, baseURL]),
          ],
          { encoding: 'utf8' }
        )
      );
    deviceDoor();
    for (const sid of [SID_A, SID_A, SID_B]) {
      const session = {
        user: fixture,
        access_token: tokenWith(sid),
        refresh_token: 'fixture-refresh',
      };
      const { device, storageState } = await assignmentBrowserState(
        fixture,
        session,
        'a41434bb-8d0c-400a-8f0d-e8b3d65afed4',
        location.origin
      );
      expect(device).toEqual(identity());
      expect(
        storageState.origins[0].localStorage.some(
          (item: { name: string }) => item.name === ENROLLED_DEVICE_STORAGE_KEY
        )
      ).toBe(false);
      freshBrowser();
      for (const item of storageState.origins[0].localStorage)
        localStorage.setItem(item.name, item.value);
      expect(fixtureEnrollmentObserved(device)).toBe(false);
      await enrollDevice(session.access_token);
      await settle();
      expect(fixtureEnrollmentObserved(device)).toBe(true);
      expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    }
    // The next certificate's global setup must claim the same browser too.
    const device = identity();
    freshBrowser(device);
    localStorage.setItem('smarter-poker-auth', JSON.stringify({ user: fixture }));
    await enrollDevice(tokenWith(SID_B));
    await settle();
    expect(fixtureEnrollmentObserved(device)).toBe(true);
  });
  it('normalizes paths to the exact origin but isolates another origin and account', () => {
    expect(identity('https://smarter.poker/hub/club-arena/')).toEqual(
      identity('https://smarter.poker:443/another-path')
    );
    expect(identity('https://other.smarter.poker').browserId).not.toBe(
      identity('https://smarter.poker').browserId
    );
    const other = { ...fixture, id: '22345678-1234-4234-8234-123456789abc' };
    expect(fixtureBrowserDevice(other, other, other.email, location.origin).browserId).not.toBe(
      identity().browserId
    );
  });
  it('refuses account mismatch and non-disposable identities', () => {
    expect(() =>
      fixtureBrowserDevice(fixture, { ...fixture, id: DEV }, fixture.email, location.origin)
    ).toThrow(/does not match/);
    expect(() =>
      fixtureBrowserDevice(fixture, fixture, 'real-player@example.com', location.origin)
    ).toThrow(/does not match/);
    expect(() =>
      fixtureBrowserDevice({ ...fixture, createdAt: null }, fixture, fixture.email, location.origin)
    ).toThrow(/does not match/);
    expect(() => identity('file:///private/path')).toThrow(/HTTP app origin/);
  });
  it('does not certify a missing enrollment, another token or another authenticated account', () => {
    const device = identity();
    freshBrowser(device);
    localStorage.setItem('smarter-poker-auth', JSON.stringify({ user: { id: fixture.id } }));
    expect(fixtureEnrollmentObserved(device)).toBe(false);
    localStorage.setItem(ENROLLED_DEVICE_STORAGE_KEY, DEV);
    expect(fixtureEnrollmentObserved(device)).toBe(true);
    localStorage.setItem('ca_device_id', SID_A);
    expect(fixtureEnrollmentObserved(device)).toBe(false);
    localStorage.setItem('ca_device_id', device.browserId);
    localStorage.setItem('smarter-poker-auth', JSON.stringify({ user: { id: DEV } }));
    expect(fixtureEnrollmentObserved(device)).toBe(false);
  });
});
