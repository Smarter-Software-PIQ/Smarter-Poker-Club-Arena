/**
 * LAW: UNION STANDARD MINIMUM CASH OUT, AUDIT TRAIL, CLUB COOLDOWN GUARD,
 * OPERATOR PROMO HEALTH SUMMARY & AGENT VERIFIED CASHABLE BREAKDOWN.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const state = vi.hoisted(() => ({
  rpc: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
  busEmit: vi.fn(),
  userId: '11111111-1111-4111-8111-111111111111',
  pendingCashouts: vi.fn(),
}));

vi.mock('../src/lib/supabase', () => ({
  supabase: { rpc: (...a: unknown[]) => state.rpc(...a) },
}));
vi.mock('../src/components/common/Toast', () => ({
  useToast: () => state.toast,
  useOptionalToast: () => state.toast,
}));
vi.mock('../src/core/MasterBus', () => ({
  masterBus: {
    emit: (...a: unknown[]) => state.busEmit(...a),
    subscribe: vi.fn(() => vi.fn()),
    subscribeDebounced: vi.fn(() => vi.fn()),
    removeRegisteredChannel: vi.fn(),
    getOrCreateChannel: () => ({
      on() {
        return this;
      },
      subscribe: vi.fn(),
    }),
  },
}));
vi.mock('../src/core/IdentityDNA', () => ({
  getIdentityDNAStatus: () => ({
    loaded: true,
    authenticated: true,
    userId: state.userId,
  }),
}));
vi.mock('../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: state.userId } }),
}));
vi.mock('../src/utils/clubIdResolver', () => ({
  isUUID: (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v),
  resolveClubUUID: async (id: string) => id,
}));
vi.mock('../src/lib/date', () => ({ formatRelativeShort: () => 'Just Now' }));
vi.mock('../src/services/CashoutOperation', () => ({
  prepareCashoutOperation: async (intent: unknown) => intent,
  captureCashoutStart: (intent: unknown) => intent,
  assertCashoutStartCurrent: () => {},
  captureCashoutReceiptCheck: (original: unknown) => original,
  recoverCashoutOperation: async () => ({ found: false }),
  runCashoutOperation: async () => true,
}));

import ClubMinCashoutPanel from '../src/components/club/ClubMinCashoutPanel';
import UnionMinCashoutPanel from '../src/components/union/UnionMinCashoutPanel';
import OperatorPromoHealthCard from '../src/components/promo/OperatorPromoHealthCard';
import AgentCashoutPanel from '../src/components/agent/AgentCashoutPanel';
import {
  clubCooldownRefusalText,
  formatCooldownActiveMessage,
  parseClubCooldownInput,
  parseUnionMinCashoutSetting,
  unionMinCashoutRefusalText,
} from '../src/lib/clubMinCashout';
import { cashoutService, CashoutRefusedError } from '../src/services/CashoutService';

const ROOT = resolve(import.meta.dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');

afterEach(cleanup);
beforeEach(() => {
  state.rpc.mockReset();
  state.busEmit.mockReset();
  state.pendingCashouts.mockReset();
  Object.values(state.toast).forEach((f) => f.mockReset());
});

describe('union min cashout and cooldown helpers', () => {
  it('validates cooldown hours (0..168) and formats cooldown refusal messages cleanly', () => {
    expect(parseClubCooldownInput('0')).toEqual({ ok: true, hours: 0 });
    expect(parseClubCooldownInput('24')).toEqual({ ok: true, hours: 24 });
    expect(parseClubCooldownInput('168')).toEqual({ ok: true, hours: 168 });
    expect(parseClubCooldownInput('-1').ok).toBe(false);
    expect(parseClubCooldownInput('169').ok).toBe(false);
    expect(parseClubCooldownInput('12.5').ok).toBe(false);
    expect(parseClubCooldownInput('').ok).toBe(false);

    expect(formatCooldownActiveMessage('2026-12-22T15:30:00Z')).toBe(
      'Cash Out Cooldown Is Active. Next Cash Out Available At 2026-12-22 15:30 UTC.'
    );
    expect(formatCooldownActiveMessage(null)).toBe(
      'Cash Out Cooldown Is Active. Please Wait Before Requesting Another Cash Out.'
    );
    expect(clubCooldownRefusalText('invalid_cooldown')).not.toMatch(/[–—]/);
    expect(unionMinCashoutRefusalText('not_a_union_operator')).not.toMatch(/[–—]/);
  });

  it('parses union min cashout setting including club override list', () => {
    const parsed = parseUnionMinCashoutSetting({
      union_id: 'union-1',
      min_cashout: 100,
      default_min_cashout: 50,
      is_custom: true,
      can_edit: true,
      clubs: [
        {
          club_id: 'club-a',
          club_name: 'Alpha Club',
          club_min_cashout: null,
          effective_min_cashout: 100,
          source: 'union_default',
        },
        {
          club_id: 'club-b',
          club_name: 'Beta Club',
          club_min_cashout: 25,
          effective_min_cashout: 25,
          source: 'club',
        },
      ],
    });
    expect(parsed).toEqual({
      unionId: 'union-1',
      minCashout: 100,
      defaultMinCashout: 50,
      isCustom: true,
      canEdit: true,
      clubs: [
        {
          clubId: 'club-a',
          clubName: 'Alpha Club',
          clubMinCashout: null,
          effectiveMinCashout: 100,
          source: 'union_default',
        },
        {
          clubId: 'club-b',
          clubName: 'Beta Club',
          clubMinCashout: 25,
          effectiveMinCashout: 25,
          source: 'club',
        },
      ],
    });
  });
});

describe('ClubMinCashoutPanel cooldown controls and audit log', () => {
  it('saves and disables club cooldown hours and lazy-loads recent changes audit history', async () => {
    state.rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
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
            cashout_cooldown_hours: 0,
          },
          error: null,
        };
      }
      if (fn === 'fn_set_club_cashout_cooldown') {
        const hours = args.p_cooldown_hours === null ? 0 : Number(args.p_cooldown_hours);
        return {
          data: {
            ok: true,
            club_id: 'club-1',
            min_cashout: 50,
            club_min_cashout: null,
            default_min_cashout: 50,
            source: 'union_default',
            in_union: true,
            cashout_cooldown_hours: hours,
          },
          error: null,
        };
      }
      if (fn === 'fn_cashout_settings_audit_history') {
        return {
          data: {
            ok: true,
            entries: [
              {
                id: 'audit-1',
                scope_type: 'club',
                scope_id: 'club-1',
                actor_id: state.userId,
                actor_name: 'Club Admin',
                actor_username: 'clubadmin',
                setting_key: 'cashout_cooldown_hours',
                old_value: null,
                new_value: 24,
                created_at: '2026-12-21T12:00:00Z',
              },
            ],
          },
          error: null,
        };
      }
      return { data: null, error: null };
    });

    render(<ClubMinCashoutPanel clubId="club-1" />);
    await waitFor(() => expect(screen.getByTestId('club-min-cashout-panel')).toBeTruthy());
    expect(screen.getByTestId('club-cashout-cooldown-current').textContent).toBe('No Cooldown');

    fireEvent.change(screen.getByTestId('club-cashout-cooldown-input'), {
      target: { value: '24' },
    });
    fireEvent.click(screen.getByTestId('club-cashout-cooldown-save'));

    await waitFor(() =>
      expect(state.rpc).toHaveBeenCalledWith('fn_set_club_cashout_cooldown', {
        p_club_id: 'club-1',
        p_cooldown_hours: 24,
      })
    );
    await waitFor(() =>
      expect(screen.getByTestId('club-cashout-cooldown-current').textContent).toBe(
        '24 Hours Between Approved Cash Outs'
      )
    );

    // Expand Recent Changes audit history
    fireEvent.click(screen.getByTestId('club-cashout-audit-toggle'));
    await waitFor(() =>
      expect(state.rpc).toHaveBeenCalledWith('fn_cashout_settings_audit_history', {
        p_scope_type: 'club',
        p_scope_id: 'club-1',
        p_limit: 15,
      })
    );
    await waitFor(() =>
      expect(screen.getByTestId('club-cashout-audit-list').textContent).toContain('Club Admin')
    );
    expect(screen.getByTestId('club-cashout-audit-list').textContent).toContain('24h');

    // Disable cooldown
    fireEvent.click(screen.getByTestId('club-cashout-cooldown-clear'));
    await waitFor(() =>
      expect(state.rpc).toHaveBeenCalledWith('fn_set_club_cashout_cooldown', {
        p_club_id: 'club-1',
        p_cooldown_hours: null,
      })
    );
  });
});

describe('UnionMinCashoutPanel', () => {
  it('renders union standard, club override badges, saves new standard, and loads audit trail', async () => {
    const onUpdated = vi.fn();
    state.rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'fn_union_min_cashout_setting') {
        return {
          data: {
            union_id: 'union-1',
            min_cashout: 50,
            default_min_cashout: 50,
            is_custom: true,
            can_edit: true,
            clubs: [
              {
                club_id: 'club-a',
                club_name: 'Alpha Club',
                club_min_cashout: null,
                effective_min_cashout: 50,
                source: 'union_default',
              },
              {
                club_id: 'club-b',
                club_name: 'Beta Club',
                club_min_cashout: 25,
                effective_min_cashout: 25,
                source: 'club',
              },
            ],
          },
          error: null,
        };
      }
      if (fn === 'fn_set_union_min_cashout') {
        const nextVal = args.p_min_cashout === null ? 50 : Number(args.p_min_cashout);
        return {
          data: {
            ok: true,
            union_id: 'union-1',
            min_cashout: nextVal,
            default_min_cashout: 50,
            is_custom: args.p_min_cashout !== null,
            can_edit: true,
            clubs: [
              {
                club_id: 'club-a',
                club_name: 'Alpha Club',
                club_min_cashout: null,
                effective_min_cashout: nextVal,
                source: 'union_default',
              },
              {
                club_id: 'club-b',
                club_name: 'Beta Club',
                club_min_cashout: 25,
                effective_min_cashout: 25,
                source: 'club',
              },
            ],
          },
          error: null,
        };
      }
      if (fn === 'fn_cashout_settings_audit_history') {
        return {
          data: {
            ok: true,
            entries: [
              {
                id: 'u-audit-1',
                scope_type: 'union',
                scope_id: 'union-1',
                actor_id: state.userId,
                actor_name: 'Union Lead',
                actor_username: 'unionlead',
                setting_key: 'min_cashout',
                old_value: 50,
                new_value: 100,
                created_at: '2026-12-21T12:15:00Z',
              },
            ],
          },
          error: null,
        };
      }
      return { data: null, error: null };
    });

    render(<UnionMinCashoutPanel unionId="union-1" onUpdated={onUpdated} />);
    await waitFor(() => expect(screen.getByTestId('union-min-cashout-panel')).toBeTruthy());
    expect(screen.getByTestId('union-club-min-row-club-a').textContent).toContain('Union Standard');
    expect(screen.getByTestId('union-club-min-row-club-b').textContent).toContain(
      'Custom Override'
    );

    fireEvent.change(screen.getByTestId('union-min-cashout-input'), { target: { value: '100' } });
    fireEvent.click(screen.getByTestId('union-min-cashout-save'));

    await waitFor(() =>
      expect(state.rpc).toHaveBeenCalledWith('fn_set_union_min_cashout', {
        p_union_id: 'union-1',
        p_min_cashout: 100,
      })
    );
    await waitFor(() =>
      expect(screen.getByTestId('union-min-cashout-current').textContent).toContain('100.00 Chips')
    );
    expect(onUpdated).toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('union-cashout-audit-toggle'));
    await waitFor(() =>
      expect(screen.getByTestId('union-cashout-audit-list').textContent).toContain('Union Lead')
    );
  });
});

describe('OperatorPromoHealthCard', () => {
  it('renders human vs AI horse promo health metrics and pending cashouts cleanly', async () => {
    state.rpc.mockResolvedValueOnce({
      data: {
        ok: true,
        scope_type: 'union',
        scope_id: 'union-1',
        human_open_grants: 4,
        human_locked_principal: 250,
        human_profit_locked: 75.5,
        human_expiring_7d_amount: 100,
        human_expiring_7d_grants: 2,
        horse_open_grants: 9,
        horse_locked_principal: 900,
        pending_cashouts_count: 3,
        pending_cashouts_amount: 420,
        clubs_total: 5,
        clubs_custom_min_cashout: 2,
        clubs_standard_min_cashout: 3,
      },
      error: null,
    });

    render(<OperatorPromoHealthCard scopeType="union" scopeId="union-1" />);
    await waitFor(() => expect(screen.getByTestId('operator-promo-health-card')).toBeTruthy());
    expect(screen.getByTestId('health-human-locked-principal').textContent).toContain('250.00');
    expect(screen.getByTestId('health-human-profit-locked').textContent).toContain('75.50');
    // Promo chips do not expire, whatever an older database still answers.
    expect(screen.queryByTestId('health-human-expiring-7d')).toBeNull();
    expect(screen.getByTestId('health-pending-cashouts').textContent).toContain('420.00');
    expect(screen.queryByTestId('health-horse-grants')).toBeNull();
    expect(screen.getByTestId('operator-promo-health-card').textContent).not.toMatch(/horse/i);
    expect(screen.getByTestId('health-club-overrides').textContent).toContain('2 Custom');
  });
});

describe('AgentCashoutPanel verified cashable breakdown strip', () => {
  it('loads and displays verified wallet, cashable, locked promo, play-through, and pending rakeback on click', async () => {
    const clubId = '22222222-2222-4222-8222-222222222222';
    const playerId = '44444444-4444-4444-8444-444444444444';
    const spy = vi.spyOn(cashoutService, 'getAgentPendingCashouts').mockResolvedValueOnce([
      {
        id: 'req-1',
        clubId,
        playerId,
        agentId: state.userId,
        amount: 100,
        status: 'pending',
        canDecide: true,
        canEscalate: false,
        isEscalated: false,
        playerName: 'Player Alpha',
        createdAt: '2026-12-21T10:00:00Z',
      },
    ]);
    state.rpc.mockImplementation(async (fn: string) => {
      if (fn === 'fn_cashier_player_cashout_verification') {
        return {
          data: {
            ok: true,
            club_id: clubId,
            player_id: playerId,
            wallet: 350,
            cashable: 234.5,
            locked: 80,
            profit_locked: 35.5,
            percent: 42,
            fee_remaining: 185,
            open_grants: 1,
            integrity_held: 0,
            pending_rakeback: 30,
            effective_min_cashout: 50,
            cashout_cooldown_hours: 24,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    });

    try {
      render(<AgentCashoutPanel clubId={clubId} />);
      const toggle = await screen.findByTestId('acp-verify-toggle-req-1');
      expect(screen.queryByTestId('acp-verify-strip-req-1')).toBeNull();
      fireEvent.click(toggle);

      await waitFor(() =>
        expect(state.rpc).toHaveBeenCalledWith('fn_cashier_player_cashout_verification', {
          p_club_id: clubId,
          p_player_id: playerId,
        })
      );
      const strip = await screen.findByTestId('acp-verify-strip-req-1');
      await waitFor(() => expect(strip.textContent).toContain('350.00'));
      expect(strip.textContent).toContain('234.50');
      expect(strip.textContent).toContain('115.50');
      expect(strip.textContent).toContain('42%');
      expect(strip.textContent).toContain('30.00');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('CashoutService definitive cooldown refusal mapping', () => {
  it('maps SQLSTATE 23514 cashier_cooldown_active to a definitive CashoutRefusedError with next eligible UTC time', async () => {
    state.rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: '23514',
        message: 'cashier_cooldown_active',
        details: '2026-12-22T15:30:00Z',
        hint: 'cashier_cooldown_active',
      },
    });
    const clubId = '22222222-2222-4222-8222-222222222222';
    const opId = '33333333-3333-4333-8333-333333333333';
    let caught: unknown;
    try {
      await cashoutService.requestCashout(state.userId, clubId, 100, undefined, opId, () => true);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(CashoutRefusedError);
    const refused = caught as CashoutRefusedError;
    expect(refused.definitive).toBe(true);
    expect(refused.code).toBe('23514');
    expect(refused.token).toBe('cashier_cooldown_active');
    expect(refused.message).toBe(
      'Cash Out Cooldown Is Active. Next Cash Out Available At 2026-12-22 15:30 UTC.'
    );
  });
});

describe('Track 2 wiring, schema manifest, and ordinary migration invariants', () => {
  it('wires UnionMinCashoutPanel and OperatorPromoHealthCard and keeps ordinary migration clean', () => {
    const unionPage = read('src/pages/UnionDashboardPage.tsx');
    expect(unionPage).toContain('<UnionMinCashoutPanel');
    expect(unionPage).toContain('<OperatorPromoHealthCard');
    expect(unionPage).toContain('union-club-min-badge-');

    const clubSettings = read('src/pages/ClubSettingsPage.tsx');
    expect(clubSettings).toContain(
      '<OperatorPromoHealthCard scopeType="club" scopeId={clubUUID} />'
    );

    const migrationPath =
      'supabase/migrations/20261221130500_union_min_cashout_audit_cooldown_and_operator_health.sql';
    expect(existsSync(resolve(ROOT, migrationPath))).toBe(true);
    const sql = read(migrationPath);
    expect(sql).not.toMatch(/[–—]/);
    expect(sql).not.toMatch(/REFERENCES\s+public\./i);
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.ca_cashout_settings_audit');
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('fn_cashout_settings_audit_history');
    expect(sql).toContain('fn_union_min_cashout_setting');
    expect(sql).toContain('fn_set_union_min_cashout');
    expect(sql).toContain('fn_club_effective_cashout_cooldown_hours');
    expect(sql).toContain('fn_set_club_cashout_cooldown');
    expect(sql).toContain('fn_ca_promo_operator_health_summary');
    expect(sql).toContain('fn_cashier_player_cashout_verification');
    expect(sql).toContain('cashier_cooldown_active');
    expect(sql).toContain('e136aaf7e3567b7acd1ee7c329d87875');
    expect(sql).toContain('33b1cccd1b7178fcc1a9f36d3a00a63c');
    expect(sql).toContain('bf5c5df41d7e7189fbf01c1c0f577baa');
    expect(sql).toContain('8ba2bf27765c34b016917ac260e4a8fb');
    expect(sql).toContain('1ee4f612139f2121a782d0b92885c91b');
    expect(sql).toContain('672a97bc4418c8d70fbd117297265ee7');

    const manifest = JSON.parse(
      read('scripts/ci/schema-manifest.d/union-cashout-operator-controls.json')
    );
    expect(manifest.tables).toContain('ca_cashout_settings_audit');
    expect(manifest.functions).toEqual(
      expect.arrayContaining([
        'fn_cashout_settings_audit_history',
        'fn_union_min_cashout_setting',
        'fn_set_union_min_cashout',
        'fn_club_effective_cashout_cooldown_hours',
        'fn_set_club_cashout_cooldown',
        'fn_ca_promo_operator_health_summary',
        'fn_cashier_player_cashout_verification',
      ])
    );

    // Ensure zero banned dashes across all newly created UI files.
    for (const file of [
      'src/lib/clubMinCashout.ts',
      'src/components/club/ClubMinCashoutPanel.tsx',
      'src/components/union/UnionMinCashoutPanel.tsx',
      'src/components/promo/OperatorPromoHealthCard.tsx',
    ]) {
      expect(read(file), file).not.toMatch(/[–—]/);
    }
  });
});
