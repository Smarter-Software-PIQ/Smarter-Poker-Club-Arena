/**
 * TIER B — CLUB STAFF TWO-FACTOR REMINDERS (2026-12-12, security wave 2b).
 *
 * Verifies the owner's "Remind Unenrolled Staff" button in ClubStaffTwoFactorRule:
 *   - shown when not all staff are enrolled and api.remind is wired;
 *   - hidden when everyone is enrolled (ready === true) or rule is already on;
 *   - displays counts only (never names/ids), handles 0 reminded ("Turn Yours On Above"),
 *     and translates REMINDER_COOLDOWN into a clean human message.
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ClubStaffTwoFactorRule } from '../../src/components/security/ClubStaffTwoFactorRule';
import { StaffTwoFactorPromptView } from '../../src/components/security/StaffTwoFactorPrompt';
import { refusalText, type RuleApi } from '../../src/lib/secondFactor/clubStaffRule';
import {
  PROMPT_DECLINED_VALUE,
  PROMPT_KEY_PREFIX,
  type KeyStore,
} from '../../src/lib/secondFactor/staffPrompt';

function memoryStore(): KeyStore & { m: Map<string, string> } {
  const m = new Map<string, string>();
  return {
    m,
    getItem: (k) => (m.has(k) ? m.get(k)! : null),
    setItem: (k, v) => {
      m.set(k, v);
    },
  };
}

describe('ClubStaffTwoFactorRule reminders', () => {
  it('lets the owner remind unenrolled staff, shows count only, and hides button when ready', async () => {
    const remind = vi.fn(async () => ({
      reminded_count: 2,
      reminded_at: '2026-12-12T16:40:00Z',
      next_allowed_at: '2026-12-13T16:40:00Z',
    }));
    const api: RuleApi = {
      read: vi.fn(async () => ({
        staff_total: 3,
        staff_enrolled: 1,
        ready: false,
        enforce: false,
      })),
      set: vi.fn(),
      remind,
    };

    const view = render(<ClubStaffTwoFactorRule clubId="club-1" isOwner api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remind Unenrolled Staff' }));
    expect(remind).toHaveBeenCalledWith('club-1');
    expect(
      await screen.findByText('Reminder Sent To 2 Unenrolled Staff Members.')
    ).toBeInTheDocument();
    view.unmount();

    // When all staff are enrolled, the reminder button is hidden.
    const readyView = render(
      <ClubStaffTwoFactorRule
        clubId="club-1"
        isOwner
        api={{
          read: vi.fn(async () => ({
            staff_total: 3,
            staff_enrolled: 3,
            ready: true,
            enforce: false,
          })),
          set: vi.fn(),
          remind,
        }}
      />
    );
    expect(await screen.findByText('3 Of 3')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remind Unenrolled Staff' })).toBeNull();
    readyView.unmount();
  });

  it('handles 0 other staff unenrolled and translates REMINDER_COOLDOWN without raw SQL', async () => {
    expect(
      refusalText({
        code: 'P0001',
        message: 'REMINDER_COOLDOWN: staff were already reminded within the last 24 hours',
      })
    ).toBe('Staff Were Already Reminded In The Last 24 Hours. Try Again Later.');

    const zeroRead = vi.fn(async () => ({
      staff_total: 2,
      staff_enrolled: 1,
      ready: false,
      enforce: false,
    }));
    const zeroView = render(
      <ClubStaffTwoFactorRule
        clubId="club-1"
        isOwner
        api={{
          read: zeroRead,
          set: vi.fn(),
          remind: vi.fn(async () => ({
            reminded_count: 0,
            all_other_staff_enrolled: true,
          })),
        }}
      />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Remind Unenrolled Staff' }));
    expect(
      await screen.findByText(
        'All Other Club Staff Already Have Two-Factor On. Turn Yours On Above.'
      )
    ).toBeInTheDocument();
    await waitFor(() => expect(zeroRead).toHaveBeenCalledTimes(2));
    zeroView.unmount();

    expect(refusalText({ code: '42501', message: 'NOT_CLUB_OWNER' }, 'remind')).toBe(
      'Only The Club Owner Can Remind Club Staff.'
    );
    expect(refusalText({ message: 'unexpected network error' }, 'remind')).toBe(
      'Could Not Send Staff Reminder. Try Again.'
    );

    const coolView = render(
      <ClubStaffTwoFactorRule
        clubId="club-1"
        isOwner
        api={{
          read: vi.fn(async () => ({
            staff_total: 3,
            staff_enrolled: 1,
            ready: false,
            enforce: false,
          })),
          set: vi.fn(),
          remind: vi.fn(async () => {
            throw Object.assign(
              new Error('REMINDER_COOLDOWN: staff were already reminded within the last 24 hours'),
              { code: 'P0001' }
            );
          }),
        }}
      />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Remind Unenrolled Staff' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Staff Were Already Reminded In The Last 24 Hours. Try Again Later.'
    );
    coolView.unmount();
  });
});

describe('StaffTwoFactorPromptView cross-device account opt-out', () => {
  it('invokes account-level declinePrompt on clicking No and keeps local opt-out even if RPC fails', async () => {
    const store = memoryStore();
    const declinePrompt = vi.fn(async () => {
      throw new Error('offline');
    });
    const view = render(
      <StaffTwoFactorPromptView
        readUserId={async () => 'u-xdev'}
        readStatus={async () => ({ prompt_enrollment: true, prompt_declined: false })}
        declinePrompt={declinePrompt}
        store={store}
        pathname="/clubs/kings/settings"
      />
    );
    expect(await screen.findByText('Protect Your Club: Turn On Two-Factor')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'No' }));
    expect(screen.queryByText('Protect Your Club: Turn On Two-Factor')).toBeNull();
    expect(store.m.get(`${PROMPT_KEY_PREFIX}u-xdev`)).toBe(PROMPT_DECLINED_VALUE);
    await waitFor(() => expect(declinePrompt).toHaveBeenCalledTimes(1));
    view.unmount();
  });

  it('syncs server prompt_declined=true into localStorage so future visits skip status RPCs', async () => {
    const store = memoryStore();
    const readStatus = vi.fn(async () => ({ prompt_enrollment: false, prompt_declined: true }));
    const first = render(
      <StaffTwoFactorPromptView
        readUserId={async () => 'u-synced'}
        readStatus={readStatus}
        store={store}
        pathname="/clubs/kings/members"
      />
    );
    await waitFor(() =>
      expect(store.m.get(`${PROMPT_KEY_PREFIX}u-synced`)).toBe(PROMPT_DECLINED_VALUE)
    );
    expect(screen.queryByText('Protect Your Club: Turn On Two-Factor')).toBeNull();
    first.unmount();

    // Subsequent mount on this device skips readStatus completely because declined is cached locally.
    readStatus.mockClear();
    const second = render(
      <StaffTwoFactorPromptView
        readUserId={async () => 'u-synced'}
        readStatus={readStatus}
        store={store}
        pathname="/clubs/kings/settings"
      />
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(readStatus).not.toHaveBeenCalled();
    expect(screen.queryByText('Protect Your Club: Turn On Two-Factor')).toBeNull();
    second.unmount();
  });
});
