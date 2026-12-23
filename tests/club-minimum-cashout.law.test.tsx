/**
 * LAW: MINIMUM CASH OUT IS 50 CHIPS (MIDWAY UNION STANDARD) AND CONFIGURABLE PER CLUB (owner 2026-12-19).
 *
 *   - Every club inside Midway Union (and any standalone club with no override)
 *     enforces a 50-chip minimum cashout atomically inside
 *     public.fn_cashier_cashout_transition on new hold requests.
 *   - A club's owner, co-owner or admin may set a custom minimum cashout
 *     (including 0 for no minimum) or reset back to the union/platform standard
 *     via public.fn_set_club_min_cashout, surfaced on ClubSettingsPage.
 *   - CashoutService maps SQLSTATE 23514 cashier_below_min_cashout to a
 *     definitive CashoutRefusedError quoting the exact server minimum so
 *     CashoutOperation settles immediately without leaving an uncertain retry.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const rpc = vi.fn();
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
const busEmit = vi.fn();
const authState = vi.hoisted(() => ({ userId: '11111111-1111-4111-8111-111111111111' }));

vi.mock('../src/lib/supabase', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));
vi.mock('../src/components/common/Toast', () => ({
  useToast: () => toast,
  useOptionalToast: () => toast,
}));
vi.mock('../src/core/MasterBus', () => ({
  masterBus: {
    emit: (...a: unknown[]) => busEmit(...a),
    subscribe: vi.fn(() => vi.fn()),
  },
}));
vi.mock('../src/core/IdentityDNA', () => ({
  getIdentityDNAStatus: () => ({
    loaded: true,
    authenticated: true,
    userId: authState.userId,
  }),
}));
vi.mock('../src/utils/clubIdResolver', () => ({
  isUUID: (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v),
  resolveClubUUID: async (id: string) => id,
}));

import ClubMinCashoutPanel from '../src/components/club/ClubMinCashoutPanel';
import {
  DEFAULT_MIN_CASHOUT,
  clubMinCashoutRefusalText,
  formatBelowMinCashoutMessage,
  parseClubMinCashoutInput,
  parseClubMinCashoutSetting,
} from '../src/lib/clubMinCashout';
import { cashoutService, CashoutRefusedError } from '../src/services/CashoutService';

const ROOT = resolve(import.meta.dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');

afterEach(cleanup);
beforeEach(() => {
  rpc.mockReset();
  busEmit.mockReset();
  Object.values(toast).forEach((f) => f.mockReset());
});

describe('club minimum cashout setting helpers and panel', () => {
  it('parses settings and validates custom amounts cleanly without banned dashes', () => {
    expect(DEFAULT_MIN_CASHOUT).toBe(50);
    expect(parseClubMinCashoutSetting(null)).toBeNull();
    expect(parseClubMinCashoutSetting({ min_cashout: -5 })).toBeNull();
    expect(
      parseClubMinCashoutSetting({
        club_id: 'club-1',
        min_cashout: 50,
        club_min_cashout: null,
        default_min_cashout: 50,
        source: 'union_default',
        in_union: true,
        can_edit: true,
      })
    ).toEqual({
      clubId: 'club-1',
      minCashout: 50,
      clubMinCashout: null,
      defaultMinCashout: 50,
      source: 'union_default',
      inUnion: true,
      canEdit: true,
    });

    expect(parseClubMinCashoutInput('50')).toEqual({ ok: true, amount: 50 });
    expect(parseClubMinCashoutInput('0')).toEqual({ ok: true, amount: 0 });
    expect(parseClubMinCashoutInput('125.50')).toEqual({ ok: true, amount: 125.5 });
    expect(parseClubMinCashoutInput('-10').ok).toBe(false);
    expect(parseClubMinCashoutInput('12.345').ok).toBe(false);
    expect(parseClubMinCashoutInput('abc').ok).toBe(false);

    expect(formatBelowMinCashoutMessage(50)).toBe('Minimum Cash Out Is 50.00 Chips.');
    expect(formatBelowMinCashoutMessage(25.5)).toBe('Minimum Cash Out Is 25.50 Chips.');
    expect(formatBelowMinCashoutMessage(null)).toBe('Amount Is Below This Club Minimum Cash Out.');
    expect(clubMinCashoutRefusalText('not_a_club_admin')).not.toMatch(/[–—]/);
  });

  it('staff can set a custom minimum and reset back to the 50-chip union standard', async () => {
    rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'fn_club_min_cashout_setting') {
        return {
          data: {
            club_id: 'club-1',
            min_cashout: 50,
            club_min_cashout: null,
            default_min_cashout: 50,
            source: 'union_default',
            in_union: true,
            can_edit: true,
          },
          error: null,
        };
      }
      if (fn === 'fn_set_club_min_cashout') {
        if (args.p_min_cashout === null) {
          return {
            data: {
              ok: true,
              club_id: 'club-1',
              min_cashout: 50,
              club_min_cashout: null,
              default_min_cashout: 50,
              source: 'union_default',
              in_union: true,
            },
            error: null,
          };
        }
        return {
          data: {
            ok: true,
            club_id: 'club-1',
            min_cashout: args.p_min_cashout,
            club_min_cashout: args.p_min_cashout,
            default_min_cashout: 50,
            source: 'club',
            in_union: true,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    });

    render(<ClubMinCashoutPanel clubId="club-1" />);
    await waitFor(() => expect(screen.getByTestId('club-min-cashout-panel')).toBeTruthy());
    expect(screen.getByTestId('club-min-cashout-current').textContent).toBe(
      '50.00 Chips (Union Standard)'
    );

    fireEvent.change(screen.getByTestId('club-min-cashout-input'), { target: { value: '100' } });
    fireEvent.click(screen.getByTestId('club-min-cashout-save'));

    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('fn_set_club_min_cashout', {
        p_club_id: 'club-1',
        p_min_cashout: 100,
      })
    );
    await waitFor(() =>
      expect(screen.getByTestId('club-min-cashout-current').textContent).toBe(
        '100.00 Chips (Club Setting)'
      )
    );
    expect(toast.success).toHaveBeenCalledWith('Minimum Cash Out Set To 100.00 Chips');
    expect(busEmit).toHaveBeenCalledWith('CLUB_SETTINGS_UPDATED', { clubId: 'club-1' });

    fireEvent.click(screen.getByTestId('club-min-cashout-reset'));
    await waitFor(() =>
      expect(rpc).toHaveBeenLastCalledWith('fn_set_club_min_cashout', {
        p_club_id: 'club-1',
        p_min_cashout: null,
      })
    );
    await waitFor(() =>
      expect(screen.getByTestId('club-min-cashout-current').textContent).toBe(
        '50.00 Chips (Union Standard)'
      )
    );
  });

  it('non-admin members see read-only setting and non-members see nothing', async () => {
    rpc.mockResolvedValueOnce({
      data: {
        club_id: 'club-1',
        min_cashout: 75,
        club_min_cashout: 75,
        default_min_cashout: 50,
        source: 'club',
        in_union: true,
        can_edit: false,
      },
      error: null,
    });
    render(<ClubMinCashoutPanel clubId="club-1" />);
    await waitFor(() => expect(screen.getByTestId('club-min-cashout-panel')).toBeTruthy());
    expect(screen.queryByTestId('club-min-cashout-save')).toBeNull();
    expect(screen.getByTestId('club-min-cashout-panel').textContent).toContain(
      '75.00 Chips (Club Setting)'
    );
    cleanup();

    rpc.mockResolvedValueOnce({ data: null, error: null });
    const { container } = render(<ClubMinCashoutPanel clubId="club-1" />);
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
    expect(container.innerHTML).toBe('');
  });
});

describe('CashoutService definitive below-minimum refusal', () => {
  it('maps SQLSTATE 23514 cashier_below_min_cashout to a definitive CashoutRefusedError with server minimum', async () => {
    rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: '23514',
        message: 'cashier_below_min_cashout',
        details: '50.00',
        hint: 'cashier_below_min_cashout',
      },
    });
    const clubId = '22222222-2222-4222-8222-222222222222';
    const opId = '33333333-3333-4333-8333-333333333333';
    let caught: unknown;
    try {
      await cashoutService.requestCashout(
        authState.userId,
        clubId,
        25,
        undefined,
        opId,
        () => true
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(CashoutRefusedError);
    const refused = caught as CashoutRefusedError;
    expect(refused.definitive).toBe(true);
    expect(refused.code).toBe('23514');
    expect(refused.token).toBe('cashier_below_min_cashout');
    expect(refused.message).toBe('Minimum Cash Out Is 50.00 Chips.');
  });
});

describe('wiring and migration invariants', () => {
  it('wires ClubMinCashoutPanel in ClubSettingsPage and enforces minimum in the migration', () => {
    expect(read('src/pages/ClubSettingsPage.tsx')).toContain(
      '<ClubMinCashoutPanel clubId={clubUUID} />'
    );
    expect(read('src/components/wallet/CashoutRequestModal.tsx')).toContain('Minimum Cash Out');
    expect(read('src/pages/CashierPage.tsx')).toContain('resolveMinCashoutFromSettings');
    expect(read('src/pages/CashierTradePage.tsx')).toContain('readClubMinCashoutSetting');

    const migrationPath =
      'supabase/migrations/20261219211200_club_minimum_cashout_50_standard_and_per_club_setting.sql';
    expect(existsSync(resolve(ROOT, migrationPath))).toBe(true);
    const sql = read(migrationPath);
    expect(sql).toContain('fade0000-0000-0000-0000-000000000001');
    expect(sql).toContain('fn_club_effective_min_cashout');
    expect(sql).toContain('fn_club_min_cashout_setting');
    expect(sql).toContain('fn_set_club_min_cashout');
    expect(sql).toContain('cashier_below_min_cashout');
    expect(sql).toContain('public.fn_caller_session_is_live()');
    expect(sql).toContain('4199d65c561012186a472f53ba43d2b6');
    expect(sql).toContain('bf5c5df41d7e7189fbf01c1c0f577baa');
    expect(existsSync(resolve(ROOT, 'scripts/ci/test-club-minimum-cashout.py'))).toBe(true);
  });
});
