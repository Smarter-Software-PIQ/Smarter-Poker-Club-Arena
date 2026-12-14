/**
 * STAFF TWO-FACTOR PROMPT AND THE OWNER'S CLUB RULE (2026-12-11, wave 2;
 * updated 2026-12-12: "No" permanently opts out).
 *
 * The prompt: a staff account with no verified factor, in a staff area, sees
 * "Protect Your Club: Turn On Two-Factor" at most once per Chicago day; Turn On
 * opens the enrolment dialog; No hides it and stops it from popping up again
 * for that account; a player's page, an enrolled account and a second visit the
 * same day see nothing.
 * The rule: the owner reads "Staff With Two-Factor: N Of M"; the switch stays
 * off until everyone is enrolled; a refusal shows the count, not SQL.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { StaffTwoFactorPromptView } from '../../src/components/security/StaffTwoFactorPrompt';
import { StaffTwoFactorPromptGate } from '../../src/components/security/StaffTwoFactorPromptGate';
import { resetPromptLaneForTests, useHoldPromptLane } from '../../src/lib/promptLane';
import { AUTH_STORAGE_KEY } from '../../src/lib/authUtils';
import {
  isStaffArea,
  markPromptDeclined,
  markPrompted,
  promptDay,
  promptDeclined,
  PROMPT_DECLINED_VALUE,
  PROMPT_KEY_PREFIX,
  shouldSkipPrompt,
} from '../../src/lib/secondFactor/staffPrompt';
import { ClubStaffTwoFactorRule } from '../../src/components/security/ClubStaffTwoFactorRule';
import { refusalText, type RuleApi } from '../../src/lib/secondFactor/clubStaffRule';
import type { MfaApi } from '../../src/lib/secondFactor/totp';

function memoryStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    m,
  };
}

const mfa = {
  listFactors: vi.fn(async () => ({ data: { all: [] }, error: null })),
  challenge: vi.fn(),
  verify: vi.fn(),
  enroll: vi.fn(async () => ({
    data: { id: 'f-new', totp: { qr_code: '<svg/>', secret: 'ABCDEFGHIJKLMNOP' } },
    error: null,
  })),
  unenroll: vi.fn(),
} as unknown as MfaApi;

describe('StaffTwoFactorPrompt', () => {
  beforeEach(() => {
    act(() => resetPromptLaneForTests());
  });
  it('knows the staff areas and the Chicago day', () => {
    expect(isStaffArea('/clubs/kings/settings')).toBe(true);
    expect(isStaffArea('/clubs/kings/cashier/statements')).toBe(true);
    expect(isStaffArea('/cashier')).toBe(true);
    expect(isStaffArea('/clubs/kings/lobby')).toBe(false);
    expect(isStaffArea('/table/abc')).toBe(false);
    // 2026-12-12 03:00 UTC is still 2026-12-11 in Chicago.
    expect(promptDay(new Date('2026-12-12T03:00:00Z'))).toBe('2026-12-11');
  });

  it('shows once per day to an unenrolled staff member in a staff area; Turn On opens the enrolment dialog', async () => {
    const store = memoryStore();
    const readStatus = vi.fn(async () => ({ prompt_enrollment: true }));
    const props = {
      readUserId: async () => 'u1',
      readStatus,
      store,
      now: () => new Date('2026-12-11T18:00:00Z'),
      mfa,
      pathname: '/clubs/kings/settings',
    };
    const first = render(<StaffTwoFactorPromptView {...props} />);
    expect(await screen.findByText('Protect Your Club: Turn On Two-Factor')).toBeInTheDocument();
    expect(store.m.get(`${PROMPT_KEY_PREFIX}u1`)).toBe('2026-12-11');
    fireEvent.click(screen.getByRole('button', { name: 'Turn On' }));
    expect(await screen.findByText('Turn On Two-Factor')).toBeInTheDocument();
    first.unmount();

    // Same day, again: nothing, and the status is not even read.
    readStatus.mockClear();
    render(<StaffTwoFactorPromptView {...props} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('Protect Your Club: Turn On Two-Factor')).toBeNull();
    expect(readStatus).not.toHaveBeenCalled();
  });

  it('renders No instead of Later and permanently stops popping up for that account after clicking No', async () => {
    const store = memoryStore();
    const readStatus = vi.fn(async () => ({ prompt_enrollment: true }));
    const view = render(
      <StaffTwoFactorPromptView
        readUserId={async () => 'u2'}
        readStatus={readStatus}
        store={store}
        now={() => new Date('2026-12-12T18:00:00Z')}
        pathname="/clubs/kings/operations"
      />
    );
    const noButton = await screen.findByRole('button', { name: 'No' });
    expect(screen.queryByRole('button', { name: 'Later' })).toBeNull();
    fireEvent.click(noButton);
    expect(screen.queryByText('Protect Your Club: Turn On Two-Factor')).toBeNull();
    expect(store.m.get(`${PROMPT_KEY_PREFIX}u2`)).toBe(PROMPT_DECLINED_VALUE);
    expect(promptDeclined(store, 'u2')).toBe(true);
    expect(shouldSkipPrompt(store, 'u2', '2026-12-13')).toBe(true);
    view.unmount();

    // Future days and different staff areas never pop up again or call readStatus.
    readStatus.mockClear();
    for (const [iso, pathname] of [
      ['2026-12-13T18:00:00Z', '/clubs/kings/members'],
      ['2027-01-15T18:00:00Z', '/clubs/kings/settings'],
      ['2027-06-01T18:00:00Z', '/cashier'],
    ] as const) {
      const next = render(
        <StaffTwoFactorPromptView
          readUserId={async () => 'u2'}
          readStatus={readStatus}
          store={store}
          now={() => new Date(iso)}
          pathname={pathname}
        />
      );
      await new Promise((res) => setTimeout(res, 20));
      expect(screen.queryByText('Protect Your Club: Turn On Two-Factor')).toBeNull();
      next.unmount();
    }
    expect(readStatus).not.toHaveBeenCalled();

    // Another staff account on the same device is unaffected.
    const other = render(
      <StaffTwoFactorPromptView
        readUserId={async () => 'u-other'}
        readStatus={readStatus}
        store={store}
        now={() => new Date('2026-12-13T18:00:00Z')}
        pathname="/clubs/kings/members"
      />
    );
    expect(await screen.findByText('Protect Your Club: Turn On Two-Factor')).toBeInTheDocument();
    other.unmount();

    const status = vi.fn(async () => ({ prompt_enrollment: true }));
    for (const props of [
      { pathname: '/clubs/kings/lobby', readUserId: async () => 'u3', readStatus: status },
      {
        pathname: '/clubs/kings/members',
        readUserId: async () => 'u4',
        readStatus: async () => ({ prompt_enrollment: false }),
      },
      { pathname: '/clubs/kings/members', readUserId: async () => null, readStatus: status },
    ]) {
      const r = render(<StaffTwoFactorPromptView {...props} store={memoryStore()} />);
      await new Promise((res) => setTimeout(res, 20));
      expect(screen.queryByText('Protect Your Club: Turn On Two-Factor')).toBeNull();
      r.unmount();
    }
    expect(status).not.toHaveBeenCalled();
  });

  it('never overwrites a permanent decline on race or markPrompted, syncs cross-tab storage, and falls back when storage throws', async () => {
    const store = memoryStore();
    markPromptDeclined(store, 'u-race');
    markPrompted(store, 'u-race', '2026-12-12');
    expect(store.m.get(`${PROMPT_KEY_PREFIX}u-race`)).toBe(PROMPT_DECLINED_VALUE);

    // Concurrent tab declines while readStatus is in flight: must not show or overwrite.
    let resolveStatus!: (v: { prompt_enrollment: boolean }) => void;
    const raceStore = memoryStore();
    const inflight = render(
      <StaffTwoFactorPromptView
        readUserId={async () => 'u-tab'}
        readStatus={() =>
          new Promise<{ prompt_enrollment: boolean }>((r) => {
            resolveStatus = r;
          })
        }
        store={raceStore}
        now={() => new Date('2026-12-12T18:00:00Z')}
        pathname="/clubs/kings/settings"
      />
    );
    await waitFor(() => expect(resolveStatus).toBeTypeOf('function'));
    markPromptDeclined(raceStore, 'u-tab');
    resolveStatus({ prompt_enrollment: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('Protect Your Club: Turn On Two-Factor')).toBeNull();
    expect(raceStore.m.get(`${PROMPT_KEY_PREFIX}u-tab`)).toBe(PROMPT_DECLINED_VALUE);
    inflight.unmount();

    // Cross-tab storage event writing declined closes an open prompt for that user only.
    const tabStore = memoryStore();
    const open = render(
      <StaffTwoFactorPromptView
        readUserId={async () => 'u-sync'}
        readStatus={async () => ({ prompt_enrollment: true })}
        store={tabStore}
        now={() => new Date('2026-12-12T18:00:00Z')}
        pathname="/clubs/kings/members"
      />
    );
    expect(await screen.findByText('Protect Your Club: Turn On Two-Factor')).toBeInTheDocument();
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: `${PROMPT_KEY_PREFIX}someone-else`,
          newValue: PROMPT_DECLINED_VALUE,
        })
      );
    });
    expect(screen.getByText('Protect Your Club: Turn On Two-Factor')).toBeInTheDocument();
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: `${PROMPT_KEY_PREFIX}u-sync`,
          newValue: PROMPT_DECLINED_VALUE,
        })
      );
    });
    await waitFor(() =>
      expect(screen.queryByText('Protect Your Club: Turn On Two-Factor')).toBeNull()
    );
    open.unmount();

    // Private mode / throwing setItem: clicking No still suppresses across remounts on that store.
    const throwingStore = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    const privStatus = vi.fn(async () => ({ prompt_enrollment: true }));
    const firstPriv = render(
      <StaffTwoFactorPromptView
        readUserId={async () => 'u-priv'}
        readStatus={privStatus}
        store={throwingStore}
        now={() => new Date('2026-12-12T18:00:00Z')}
        pathname="/clubs/kings/members"
      />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'No' }));
    expect(screen.queryByText('Protect Your Club: Turn On Two-Factor')).toBeNull();
    firstPriv.unmount();

    privStatus.mockClear();
    const secondPriv = render(
      <StaffTwoFactorPromptView
        readUserId={async () => 'u-priv'}
        readStatus={privStatus}
        store={throwingStore}
        now={() => new Date('2026-12-13T18:00:00Z')}
        pathname="/clubs/kings/settings"
      />
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('Protect Your Club: Turn On Two-Factor')).toBeNull();
    expect(privStatus).not.toHaveBeenCalled();
    secondPriv.unmount();
  });

  it('waits for promptLane gates and open modals, auto-closes on sign-out, and gate skips opted-out local users', async () => {
    function GateHolder({ holding }: { holding: boolean }) {
      useHoldPromptLane('terms', holding);
      return null;
    }

    const store = memoryStore();
    const readStatus = vi.fn(async () => ({ prompt_enrollment: true }));
    let triggerSignOut: (() => void) | null = null;
    const subscribeSignOut = (cb: () => void) => {
      triggerSignOut = cb;
      return () => {
        triggerSignOut = null;
      };
    };

    // Blocked while a promptLane gate holds: does not call readStatus or burn today's prompt.
    const view = render(
      <>
        <GateHolder holding />
        <StaffTwoFactorPromptView
          readUserId={async () => 'u-lane'}
          readStatus={readStatus}
          store={store}
          now={() => new Date('2026-12-12T18:00:00Z')}
          mfa={mfa}
          pathname="/clubs/kings/settings"
          subscribeSignOut={subscribeSignOut}
        />
      </>
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('Protect Your Club: Turn On Two-Factor')).toBeNull();
    expect(readStatus).not.toHaveBeenCalled();
    expect(store.m.has(`${PROMPT_KEY_PREFIX}u-lane`)).toBe(false);

    // Releasing the gate lets the prompt appear cleanly.
    view.rerender(
      <>
        <GateHolder holding={false} />
        <StaffTwoFactorPromptView
          readUserId={async () => 'u-lane'}
          readStatus={readStatus}
          store={store}
          now={() => new Date('2026-12-12T18:00:00Z')}
          mfa={mfa}
          pathname="/clubs/kings/settings"
          subscribeSignOut={subscribeSignOut}
        />
      </>
    );
    expect(await screen.findByText('Protect Your Club: Turn On Two-Factor')).toBeInTheDocument();

    // Opening the enrolment dialog and then signing out auto-closes the dialog cleanly.
    fireEvent.click(screen.getByRole('button', { name: 'Turn On' }));
    expect(await screen.findByText('Turn On Two-Factor')).toBeInTheDocument();
    act(() => triggerSignOut?.());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    view.unmount();

    // Defer when an aria-modal dialog is already open on the page.
    const modal = document.createElement('div');
    modal.setAttribute('aria-modal', 'true');
    document.body.appendChild(modal);
    const modalStatus = vi.fn(async () => ({ prompt_enrollment: true }));
    const modalView = render(
      <StaffTwoFactorPromptView
        readUserId={async () => 'u-modal'}
        readStatus={modalStatus}
        store={memoryStore()}
        pathname="/clubs/kings/members"
      />
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('Protect Your Club: Turn On Two-Factor')).toBeNull();
    expect(modalStatus).not.toHaveBeenCalled();
    modalView.unmount();
    modal.remove();

    // StaffTwoFactorPromptGate returns null immediately when cached local user opted out.
    const payload = btoa(JSON.stringify({ sub: 'u-opted-out', exp: 9999999999 }));
    const prevAuth = window.localStorage.getItem(AUTH_STORAGE_KEY);
    const prevKey = window.localStorage.getItem(`${PROMPT_KEY_PREFIX}u-opted-out`);
    window.localStorage.setItem(
      AUTH_STORAGE_KEY,
      JSON.stringify({ access_token: `h.${payload}.s` })
    );
    window.localStorage.setItem(`${PROMPT_KEY_PREFIX}u-opted-out`, PROMPT_DECLINED_VALUE);
    try {
      const gate = render(
        <MemoryRouter initialEntries={['/clubs/kings/members']}>
          <StaffTwoFactorPromptGate />
        </MemoryRouter>
      );
      expect(gate.container.innerHTML).toBe('');
      gate.unmount();
    } finally {
      if (prevAuth === null) window.localStorage.removeItem(AUTH_STORAGE_KEY);
      else window.localStorage.setItem(AUTH_STORAGE_KEY, prevAuth);
      if (prevKey === null) window.localStorage.removeItem(`${PROMPT_KEY_PREFIX}u-opted-out`);
      else window.localStorage.setItem(`${PROMPT_KEY_PREFIX}u-opted-out`, prevKey);
    }
  });
});

describe('ClubStaffTwoFactorRule', () => {
  function api(
    state: { total: number; enrolled: number; enforce: boolean },
    refuse?: { message: string; code?: string }
  ) {
    const r: RuleApi & { set: ReturnType<typeof vi.fn> } = {
      read: vi.fn(async () => ({
        staff_total: state.total,
        staff_enrolled: state.enrolled,
        ready: state.total > 0 && state.enrolled >= state.total,
        enforce: state.enforce,
      })),
      set: vi.fn(async (_club: string, enforce: boolean) => {
        if (refuse) throw Object.assign(new Error(refuse.message), { code: refuse.code });
        state.enforce = enforce;
        return { staff_total: state.total, staff_enrolled: state.enrolled, ready: true, enforce };
      }),
    };
    return r;
  }

  it('shows Staff With Two-Factor N Of M and keeps the switch off until every staff member is enrolled', async () => {
    const a = api({ total: 3, enrolled: 2, enforce: false });
    render(<ClubStaffTwoFactorRule clubId="club-1" isOwner api={a} />);
    expect(await screen.findByText('2 Of 3')).toBeInTheDocument();
    expect(screen.getByText('Staff With Two-Factor')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Require Two-Factor For Staff' })).toBeDisabled();
    expect(
      screen.getByText('1 Staff Member Still Needs To Turn On Two-Factor.')
    ).toBeInTheDocument();
  });

  it('turns the rule on when everyone is enrolled, and off again', async () => {
    const a = api({ total: 3, enrolled: 3, enforce: false });
    render(<ClubStaffTwoFactorRule clubId="club-1" isOwner api={a} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Require Two-Factor For Staff' }));
    await waitFor(() => expect(a.set).toHaveBeenCalledWith('club-1', true));
    expect(
      await screen.findByText('Two-Factor Is Now Required For This Club’s Staff')
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Turn Off Staff Two-Factor' }));
    await waitFor(() => expect(a.set).toHaveBeenLastCalledWith('club-1', false));
  });

  it('a refusal is told as the count, never raw SQL; nothing renders for a non-owner', async () => {
    expect(
      refusalText({ message: 'STAFF_NOT_ALL_ENROLLED: 2 Of 3 Staff Have Two-Factor. Every Owner' })
    ).toBe(
      'Only 2 Of 3 Staff Have Two-Factor. Every Owner, Co-Owner And Admin Must Turn It On First.'
    );
    expect(refusalText({ code: 'P0428', message: 'SECOND_FACTOR_REQUIRED: x' })).toBe(
      'Confirm Your Authenticator Code To Change This Rule.'
    );
    expect(refusalText({ code: '28000', message: 'auth invalid' })).toBe(
      'Your Session Has Ended. Sign In Again To Change This Rule.'
    );
    expect(refusalText({ message: 'SESSION_REVOKED: token invalidated' })).toBe(
      'Your Session Has Ended. Sign In Again To Change This Rule.'
    );
    const a = api(
      { total: 1, enrolled: 1, enforce: false },
      { message: 'STAFF_NOT_ALL_ENROLLED: 0 Of 1 Staff' }
    );
    render(<ClubStaffTwoFactorRule clubId="club-1" isOwner api={a} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Require Two-Factor For Staff' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Only 0 Of 1 Staff Have Two-Factor.'
    );

    const b = api({ total: 1, enrolled: 1, enforce: false });
    const { container } = render(
      <ClubStaffTwoFactorRule clubId="club-1" isOwner={false} api={b} />
    );
    expect(container.innerHTML).toBe('');
    expect(b.read).not.toHaveBeenCalled();
  });

  it('prevents same-frame double-submit via busyRef and ignores stale clubId reads after switch', async () => {
    let resolveSet!: (v: {
      staff_total: number;
      staff_enrolled: number;
      ready: boolean;
      enforce: boolean;
    }) => void;
    let resolveClubA!: (v: {
      staff_total: number;
      staff_enrolled: number;
      ready: boolean;
      enforce: boolean;
    }) => void;
    const read = vi.fn((clubId: string) => {
      if (clubId === 'club-a') {
        return new Promise<{
          staff_total: number;
          staff_enrolled: number;
          ready: boolean;
          enforce: boolean;
        }>((r) => {
          resolveClubA = r;
        });
      }
      return Promise.resolve({ staff_total: 4, staff_enrolled: 4, ready: true, enforce: false });
    });
    const set = vi.fn(
      () =>
        new Promise<{
          staff_total: number;
          staff_enrolled: number;
          ready: boolean;
          enforce: boolean;
        }>((r) => {
          resolveSet = r;
        })
    );
    const { rerender } = render(
      <ClubStaffTwoFactorRule clubId="club-a" isOwner api={{ read, set }} />
    );
    // Switch clubs before club-a's read resolves
    rerender(<ClubStaffTwoFactorRule clubId="club-b" isOwner api={{ read, set }} />);
    expect(await screen.findByText('4 Of 4')).toBeInTheDocument();

    // Late club-a resolution must not overwrite club-b's state
    resolveClubA({ staff_total: 2, staff_enrolled: 1, ready: false, enforce: false });
    await new Promise((r) => setTimeout(r, 15));
    expect(screen.getByText('4 Of 4')).toBeInTheDocument();

    // Rapid double-click within the same tick must invoke set() only once
    const btn = screen.getByRole('button', { name: 'Require Two-Factor For Staff' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(set).toHaveBeenCalledTimes(1);

    resolveSet({ staff_total: 4, staff_enrolled: 4, ready: true, enforce: true });
    expect(
      await screen.findByText('Two-Factor Is Now Required For This Club’s Staff')
    ).toBeInTheDocument();
  });

  it('dismisses StaffTwoFactorPrompt on leaving staff area or pressing Escape (not behind modal)', async () => {
    const store = memoryStore();
    const view = render(
      <StaffTwoFactorPromptView
        readUserId={async () => 'u-esc'}
        readStatus={async () => ({ prompt_enrollment: true })}
        store={store}
        pathname="/clubs/kings/settings"
      />
    );
    expect(await screen.findByText('Protect Your Club: Turn On Two-Factor')).toBeInTheDocument();

    // Escape while an aria-modal dialog is present must not dismiss the prompt
    const modal = document.createElement('div');
    modal.setAttribute('aria-modal', 'true');
    document.body.appendChild(modal);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByText('Protect Your Club: Turn On Two-Factor')).toBeInTheDocument();
    modal.remove();

    // Escape without an open modal hides the prompt without writing a permanent decline
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByText('Protect Your Club: Turn On Two-Factor')).toBeNull();
    expect(promptDeclined(store, 'u-esc')).toBe(false);
    view.unmount();

    // Leaving the staff area hides the prompt without writing a permanent decline
    const leaveStore = memoryStore();
    const leaveView = render(
      <StaffTwoFactorPromptView
        readUserId={async () => 'u-leave'}
        readStatus={async () => ({ prompt_enrollment: true })}
        store={leaveStore}
        pathname="/clubs/kings/settings"
      />
    );
    expect(await screen.findByText('Protect Your Club: Turn On Two-Factor')).toBeInTheDocument();
    leaveView.rerender(
      <StaffTwoFactorPromptView
        readUserId={async () => 'u-leave'}
        readStatus={async () => ({ prompt_enrollment: true })}
        store={leaveStore}
        pathname="/clubs/kings/lobby"
      />
    );
    expect(screen.queryByText('Protect Your Club: Turn On Two-Factor')).toBeNull();
    expect(promptDeclined(leaveStore, 'u-leave')).toBe(false);
    leaveView.unmount();

    // Case-insensitive count refusal parsing
    expect(refusalText({ message: 'STAFF_NOT_ALL_ENROLLED: 1 of 4 staff' })).toBe(
      'Only 1 Of 4 Staff Have Two-Factor. Every Owner, Co-Owner And Admin Must Turn It On First.'
    );
  });
});

it('the optional staff reminder cannot cover controls or become a second management panel', async () => {
  const { readFileSync } = await import('node:fs');
  const layout = readFileSync('src/components/layouts/AppLayout.tsx', 'utf8');
  const css = readFileSync('src/components/security/StaffTwoFactorPrompt.css', 'utf8');
  expect(readFileSync('src/App.tsx', 'utf8')).toContain(
    'staffReminder={<StaffTwoFactorPromptGate />}'
  );
  expect(layout).toMatch(/<ClubOperationsRail \/>[\s\S]*?\{staffReminder\}[\s\S]*?<main/);
  expect(css).toMatch(/\.staff-2fa-prompt-host\s*\{[^}]*isolation:\s*isolate/);
  expect(css).not.toMatch(/position:\s*(?:absolute|fixed|sticky)/);
  render(
    <StaffTwoFactorPromptView
      readUserId={async () => 'staff'}
      readStatus={async () => ({ prompt_enrollment: true })}
      store={memoryStore()}
      pathname="/clubs/kings/table-management"
    />
  );
  const reminder = await screen.findByTestId('staff-two-factor-prompt');
  expect(reminder).not.toHaveClass('arena-case');
  expect(screen.getByRole('button', { name: 'Turn On' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'No' })).toBeEnabled();
});
