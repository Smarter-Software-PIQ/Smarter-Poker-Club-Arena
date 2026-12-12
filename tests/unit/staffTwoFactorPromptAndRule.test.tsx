/**
 * STAFF TWO-FACTOR PROMPT AND THE OWNER'S CLUB RULE (2026-12-11, wave 2).
 *
 * The prompt: a staff account with no verified factor, in a staff area, sees
 * "Protect Your Club: Turn On Two-Factor" once per Chicago day; Turn On opens
 * the enrolment dialog; Later hides it; a player's page, an enrolled account
 * and a second visit the same day see nothing.
 * The rule: the owner reads "Staff With Two-Factor: N Of M"; the switch stays
 * off until everyone is enrolled; a refusal shows the count, not SQL.
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StaffTwoFactorPromptView } from '../../src/components/security/StaffTwoFactorPrompt';
import { isStaffArea, promptDay, PROMPT_KEY_PREFIX } from '../../src/lib/secondFactor/staffPrompt';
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

  it('Later hides it; a player page, an enrolled account and a signed-out visitor see nothing', async () => {
    const view = render(
      <StaffTwoFactorPromptView
        readUserId={async () => 'u2'}
        readStatus={async () => ({ prompt_enrollment: true })}
        store={memoryStore()}
        pathname="/clubs/kings/operations"
      />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Later' }));
    expect(screen.queryByText('Protect Your Club: Turn On Two-Factor')).toBeNull();
    view.unmount();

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

    // Leaving the staff area hides the prompt
    view.rerender(
      <StaffTwoFactorPromptView
        readUserId={async () => 'u-esc'}
        readStatus={async () => ({ prompt_enrollment: true })}
        store={store}
        pathname="/clubs/kings/lobby"
      />
    );
    expect(screen.queryByText('Protect Your Club: Turn On Two-Factor')).toBeNull();
    view.unmount();

    // Case-insensitive count refusal parsing
    expect(refusalText({ message: 'STAFF_NOT_ALL_ENROLLED: 1 of 4 staff' })).toBe(
      'Only 1 Of 4 Staff Have Two-Factor. Every Owner, Co-Owner And Admin Must Turn It On First.'
    );
  });
});
