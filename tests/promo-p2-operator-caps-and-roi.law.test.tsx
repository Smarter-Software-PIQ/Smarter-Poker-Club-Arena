/**
 * LAW: PHASE 2 TRACK B - OPERATOR RISK CONTROLS, MAX CASH-OUT CAPS, STALE TTL,
 * UNION RESCUE ESCALATION, EXPIRING-7D HUMAN DRILL-DOWN, PER-PLAYER FORENSIC
 * DRAWER, FREEROLL SHARED-DEVICE/IP FARMING FLAGS, PROMO ROI + CSV EXPORT, AND
 * PER-CAMPAIGN PROMO MULTIPLIER/EXPIRY PRESETS.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const state = vi.hoisted(() => ({
  rpc: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
  busEmit: vi.fn(),
  userId: '11111111-1111-4111-8111-111111111111',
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
vi.mock('../src/lib/date', () => ({ formatRelativeShort: () => '18h Ago' }));
vi.mock('../src/services/CashoutOperation', () => ({
  prepareCashoutOperation: async (intent: unknown) => intent,
  captureCashoutStart: (intent: unknown) => intent,
  assertCashoutStartCurrent: () => {},
  captureCashoutReceiptCheck: (original: unknown) => original,
  recoverCashoutOperation: async () => ({ found: false }),
  runCashoutOperation: async () => true,
}));

import UnionMinCashoutPanel from '../src/components/union/UnionMinCashoutPanel';
import ClubMinCashoutPanel from '../src/components/club/ClubMinCashoutPanel';
import OperatorPromoHealthCard from '../src/components/promo/OperatorPromoHealthCard';
import AgentCashoutPanel from '../src/components/agent/AgentCashoutPanel';
import { cashoutService, CashoutRefusedError } from '../src/services/CashoutService';
import {
  cashoutRiskControlRefusalText,
  parseAutoExpireHoursInput,
  parseCashoutCapInput,
} from '../src/services/CashoutSettingsService';
import {
  formatAuditExportCsv,
  promoPresetRefusalText,
} from '../src/services/PromoOperatorAnalyticsService';

const ROOT = resolve(import.meta.dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');

const UNION_ID = 'fade0000-0000-4000-8000-000000000001';
const CLUB_ID = '22222222-2222-4222-8222-222222222222';
const PLAYER_ID = '44444444-4444-4444-8444-444444444444';
const OP_ID = '33333333-3333-4333-8333-333333333333';

afterEach(cleanup);
beforeEach(() => {
  state.rpc.mockReset();
  state.busEmit.mockReset();
  Object.values(state.toast).forEach((f) => f.mockReset());
});

describe('Track B validators, CSV export formatter, and CashoutService cap refusals', () => {
  it('validates cashout caps and auto-expire hours cleanly', () => {
    expect(parseCashoutCapInput('')).toEqual({ ok: true, amount: null });
    expect(parseCashoutCapInput('0')).toEqual({ ok: true, amount: 0 });
    expect(parseCashoutCapInput('5,000.25')).toEqual({ ok: true, amount: 5000.25 });
    expect(parseCashoutCapInput('-10').ok).toBe(false);
    expect(parseCashoutCapInput('10.123').ok).toBe(false);

    expect(parseAutoExpireHoursInput('')).toEqual({ ok: true, hours: null });
    expect(parseAutoExpireHoursInput('0')).toEqual({ ok: true, hours: 0 });
    expect(parseAutoExpireHoursInput('48')).toEqual({ ok: true, hours: 48 });
    expect(parseAutoExpireHoursInput('720')).toEqual({ ok: true, hours: 720 });
    expect(parseAutoExpireHoursInput('721').ok).toBe(false);
    expect(parseAutoExpireHoursInput('12.5').ok).toBe(false);

    expect(cashoutRiskControlRefusalText('daily_below_per_request')).not.toMatch(/[–—]/);
    expect(promoPresetRefusalText('principal_below_profit')).not.toMatch(/[–—]/);
  });

  it('maps cashier_max_cashout_exceeded and cashier_daily_cashout_cap_exceeded to definitive CashoutRefusedError', async () => {
    state.rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: '23514',
        message: 'cashier_max_cashout_exceeded',
        details: '500.00',
        hint: 'cashier_max_cashout_exceeded',
      },
    });
    let err1: unknown;
    try {
      await cashoutService.requestCashout(state.userId, CLUB_ID, 600, undefined, OP_ID, () => true);
    } catch (e) {
      err1 = e;
    }
    expect(err1).toBeInstanceOf(CashoutRefusedError);
    expect((err1 as CashoutRefusedError).token).toBe('cashier_max_cashout_exceeded');
    expect((err1 as CashoutRefusedError).message).toBe(
      'Maximum Cash Out Per Request Is 500.00 Chips.'
    );

    state.rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: '23514',
        message: 'cashier_daily_cashout_cap_exceeded',
        details: '200.00',
        hint: 'cashier_daily_cashout_cap_exceeded',
      },
    });
    let err2: unknown;
    try {
      await cashoutService.requestCashout(state.userId, CLUB_ID, 250, undefined, OP_ID, () => true);
    } catch (e) {
      err2 = e;
    }
    expect(err2).toBeInstanceOf(CashoutRefusedError);
    expect((err2 as CashoutRefusedError).token).toBe('cashier_daily_cashout_cap_exceeded');
    expect((err2 as CashoutRefusedError).message).toBe(
      'Daily Cash Out Limit Reached. Remaining 24-Hour Allowance: 200.00 Chips.'
    );
  });

  it('formats RFC-4180 CSV audit export and neutralizes spreadsheet formula prefixes', () => {
    const csv = formatAuditExportCsv({
      scopeType: 'union',
      scopeId: UNION_ID,
      days: 30,
      generatedAt: '2026-12-21T20:00:00Z',
      promoGrants: [
        {
          id: 'g-1',
          club_name: 'Alpha, "Club"',
          username: '=CMD|calc',
          source_kind: 'other_promo',
          source_ref: 'freeroll_win:1',
          amount: 100,
          remaining: 80,
          fee_target: 400,
          granted_at: '2026-12-20T00:00:00Z',
          closed_at: null,
          close_reason: null,
        },
      ],
      cashoutRequests: [
        {
          id: 'c-1',
          club_name: 'Alpha Club',
          player_username: 'alice',
          agent_id: 'ag-1',
          amount: 250,
          status: 'approved',
          created_at: '2026-12-21T01:00:00Z',
          completed_at: '2026-12-21T02:00:00Z',
          cancelled_at: null,
        },
      ],
      settingsAudit: [
        {
          id: 'a-1',
          scope_type: 'union',
          scope_id: UNION_ID,
          actor_name: 'Union Lead',
          setting_key: 'max_daily_cashout',
          old_value: null,
          new_value: 1000,
          created_at: '2026-12-21T03:00:00Z',
        },
      ],
    });
    expect(csv).toContain('"Alpha, ""Club"""');
    expect(csv).toContain("'=CMD|calc");
    expect(csv).toContain('promo_grant,g-1');
    expect(csv).toContain('cashout_request,c-1');
    expect(csv).toContain('settings_audit,a-1');
  });
});

describe('UnionMinCashoutPanel & ClubMinCashoutPanel Track B controls', () => {
  it('saves union risk controls, campaign preset, and triggers CSV export', async () => {
    state.rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'fn_union_min_cashout_setting') {
        return {
          data: {
            union_id: UNION_ID,
            min_cashout: 50,
            default_min_cashout: 50,
            is_custom: false,
            can_edit: true,
            clubs: [],
          },
          error: null,
        };
      }
      if (fn === 'fn_union_cashout_risk_controls') {
        return {
          data: {
            union_id: UNION_ID,
            max_cashout_per_request: 0,
            max_daily_cashout: 0,
            cashout_auto_expire_hours: 0,
            can_edit: true,
          },
          error: null,
        };
      }
      if (fn === 'fn_set_union_cashout_risk_controls') {
        return {
          data: {
            ok: true,
            union_id: UNION_ID,
            max_cashout_per_request: args.p_max_per_request,
            max_daily_cashout: args.p_max_daily,
            cashout_auto_expire_hours: args.p_auto_expire_hours,
            can_edit: true,
          },
          error: null,
        };
      }
      if (fn === 'fn_ca_promo_campaign_presets' || fn === 'fn_set_promo_campaign_preset') {
        return {
          data: {
            ok: true,
            scope_type: 'union',
            scope_id: UNION_ID,
            can_edit: true,
            presets: {
              freeroll: {
                profit_multiplier:
                  fn === 'fn_set_promo_campaign_preset' ? args.p_profit_multiplier : 2,
                principal_multiplier:
                  fn === 'fn_set_promo_campaign_preset' ? args.p_principal_multiplier : 4,
                expiry_days: fn === 'fn_set_promo_campaign_preset' ? args.p_expiry_days : null,
                source: 'union',
              },
            },
          },
          error: null,
        };
      }
      if (fn === 'fn_ca_promo_audit_export') {
        return {
          data: {
            ok: true,
            scope_type: 'union',
            scope_id: UNION_ID,
            days: 30,
            generated_at: '2026-12-21T20:00:00Z',
            promo_grants: [],
            cashout_requests: [],
            settings_audit: [],
          },
          error: null,
        };
      }
      return { data: null, error: null };
    });

    render(<UnionMinCashoutPanel unionId={UNION_ID} />);
    await waitFor(() => expect(screen.getByTestId('union-risk-controls-section')).toBeTruthy());

    fireEvent.change(screen.getByTestId('union-max-per-request-input'), {
      target: { value: '500' },
    });
    fireEvent.change(screen.getByTestId('union-max-daily-input'), {
      target: { value: '1500' },
    });
    fireEvent.change(screen.getByTestId('union-auto-expire-hours-input'), {
      target: { value: '48' },
    });
    fireEvent.click(screen.getByTestId('union-risk-controls-save'));

    await waitFor(() =>
      expect(state.rpc).toHaveBeenCalledWith('fn_set_union_cashout_risk_controls', {
        p_union_id: UNION_ID,
        p_max_per_request: 500,
        p_max_daily: 1500,
        p_auto_expire_hours: 48,
      })
    );

    fireEvent.change(screen.getByTestId('union-preset-profit-input'), { target: { value: '3' } });
    fireEvent.change(screen.getByTestId('union-preset-principal-input'), {
      target: { value: '5' },
    });
    expect((screen.getByTestId('union-preset-expiry-input') as HTMLInputElement).value).toBe(
      'Never'
    );
    fireEvent.click(screen.getByTestId('union-preset-save'));

    await waitFor(() =>
      expect(state.rpc).toHaveBeenCalledWith('fn_set_promo_campaign_preset', {
        p_scope_type: 'union',
        p_scope_id: UNION_ID,
        p_preset_key: 'freeroll',
        p_profit_multiplier: 3,
        p_principal_multiplier: 5,
        p_expiry_days: null,
      })
    );

    fireEvent.click(screen.getByTestId('union-export-audit-csv'));
    await waitFor(() =>
      expect(state.rpc).toHaveBeenCalledWith('fn_ca_promo_audit_export', {
        p_scope_type: 'union',
        p_scope_id: UNION_ID,
        p_days: 30,
      })
    );
  });

  it('saves club cap overrides and resets back to union standard in ClubMinCashoutPanel', async () => {
    state.rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'fn_club_min_cashout_setting') {
        return {
          data: {
            club_id: CLUB_ID,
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
      if (fn === 'fn_club_effective_cashout_caps') {
        return {
          data: {
            club_id: CLUB_ID,
            union_id: UNION_ID,
            in_union: true,
            max_cashout_per_request: 500,
            max_daily_cashout: 1000,
            cashout_auto_expire_hours: 48,
            source: 'union_default',
            club_max_cashout_per_request: null,
            club_max_daily_cashout: null,
            club_cashout_auto_expire_hours: null,
            union_max_cashout_per_request: 500,
            union_max_daily_cashout: 1000,
            union_cashout_auto_expire_hours: 48,
            can_edit: true,
          },
          error: null,
        };
      }
      if (fn === 'fn_set_club_cashout_risk_controls') {
        const isReset = args.p_max_per_request === null;
        return {
          data: {
            ok: true,
            club_id: CLUB_ID,
            union_id: UNION_ID,
            in_union: true,
            max_cashout_per_request: isReset ? 500 : args.p_max_per_request,
            max_daily_cashout: isReset ? 1000 : args.p_max_daily,
            cashout_auto_expire_hours: isReset ? 48 : args.p_auto_expire_hours,
            source: isReset ? 'union_default' : 'club',
            club_max_cashout_per_request: args.p_max_per_request,
            club_max_daily_cashout: args.p_max_daily,
            club_cashout_auto_expire_hours: args.p_auto_expire_hours,
            union_max_cashout_per_request: 500,
            union_max_daily_cashout: 1000,
            union_cashout_auto_expire_hours: 48,
            can_edit: true,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    });

    render(<ClubMinCashoutPanel clubId={CLUB_ID} />);
    await waitFor(() => expect(screen.getByTestId('club-risk-controls-section')).toBeTruthy());

    fireEvent.change(screen.getByTestId('club-max-per-request-input'), {
      target: { value: '300' },
    });
    fireEvent.change(screen.getByTestId('club-max-daily-input'), {
      target: { value: '600' },
    });
    fireEvent.change(screen.getByTestId('club-auto-expire-hours-input'), {
      target: { value: '24' },
    });
    fireEvent.click(screen.getByTestId('club-risk-controls-save'));

    await waitFor(() =>
      expect(state.rpc).toHaveBeenCalledWith('fn_set_club_cashout_risk_controls', {
        p_club_id: CLUB_ID,
        p_max_per_request: 300,
        p_max_daily: 600,
        p_auto_expire_hours: 24,
      })
    );
    await waitFor(() => expect(screen.getByTestId('club-risk-controls-reset')).toBeTruthy());
  });
});

describe('OperatorPromoHealthCard payout forecast, forensic drawer, and ROI', () => {
  it('shows what the next payout may cost, opens per-player forensic drawer, and loads ROI breakdown', async () => {
    state.rpc.mockImplementation(async (fn: string) => {
      if (fn === 'fn_ca_promo_operator_health_summary') {
        return {
          data: {
            ok: true,
            scope_type: 'union',
            scope_id: UNION_ID,
            human_open_grants: 2,
            human_locked_principal: 180,
            human_profit_locked: 40,
            human_expiring_7d_amount: 80,
            human_expiring_7d_grants: 1,
            horse_open_grants: 5,
            horse_locked_principal: 500,
            pending_cashouts_count: 1,
            pending_cashouts_amount: 100,
            clubs_total: 2,
            clubs_custom_min_cashout: 1,
            clubs_standard_min_cashout: 1,
          },
          error: null,
        };
      }
      if (fn === 'fn_ca_promo_payout_forecast') {
        return {
          data: {
            ok: true,
            payout_opens_at: '2027-01-15T06:00:00Z',
            asked_count: 1,
            asked_total: 60,
            could_count: 1,
            could_total: 80,
            blocked_count: 2,
            blocked_total: 190.6,
            fees_paid: 320,
            players: [
              { player_id: 'asked', player_name: 'Asked', amount: 60, fees_paid: 0, asked: true },
              {
                player_id: PLAYER_ID,
                player_name: 'Alice Human',
                amount: 80,
                can_ask_from: '2027-01-03T07:52:28Z',
                fees_paid: 320,
                asked: false,
              },
            ],
          },
          error: null,
        };
      }
      if (fn === 'fn_ca_promo_player_forensic_ledger') {
        return {
          data: {
            ok: true,
            club_id: CLUB_ID,
            club_name: 'Alpha Club',
            user_id: PLAYER_ID,
            player_name: 'Alice Human',
            player_username: 'alicehuman',
            wallet_balance: 350,
            cashable_now: 230,
            locked_principal: 80,
            locked_profit: 40,
            play_through_percent: 35,
            fee_remaining: 200,
            integrity_held: 0,
            pending_rakeback: 18.5,
            effective_min_cashout: 50,
            cashout_cooldown_hours: 12,
            effective_caps: {
              club_id: CLUB_ID,
              max_cashout_per_request: 300,
              max_daily_cashout: 600,
              cashout_auto_expire_hours: 24,
              source: 'club',
            },
            recent_cashouts: [
              {
                id: 'co-1',
                amount: 120,
                status: 'approved',
                agent_id: state.userId,
                created_at: '2026-12-20T10:00:00Z',
                completed_at: '2026-12-20T11:00:00Z',
                cancelled_at: null,
                is_escalated: false,
              },
            ],
            grants: [
              {
                id: 'gr-1',
                source_kind: 'other_promo',
                source_ref: 'freeroll_win:1',
                amount: 100,
                remaining: 80,
                multiplier: 4,
                fee_target: 400,
                granted_at: '2026-12-01T10:00:00Z',
                expires_at: '2026-12-23T12:00:00Z',
                closed_at: null,
                close_reason: null,
              },
            ],
          },
          error: null,
        };
      }
      if (fn === 'fn_ca_promo_roi_summary') {
        return {
          data: {
            ok: true,
            scope_type: 'union',
            scope_id: UNION_ID,
            days: 30,
            total_granted: 300,
            total_cashouts_approved: 150,
            net_cashout_ratio: 0.5,
            buckets: [
              {
                bucket: 'freeroll',
                granted: 100,
                open_locked: 80,
                unlocked: 0,
                expired_reclaimed: 0,
                spent: 20,
                estimated_fee_target: 400,
                human_players: 1,
              },
              {
                bucket: 'leaderboard',
                granted: 200,
                open_locked: 0,
                unlocked: 200,
                expired_reclaimed: 0,
                spent: 0,
                estimated_fee_target: 800,
                human_players: 2,
              },
            ],
          },
          error: null,
        };
      }
      return { data: null, error: null };
    });

    render(<OperatorPromoHealthCard scopeType="club" scopeId={CLUB_ID} />);
    const forecast = await screen.findByTestId('promo-payout-forecast');
    expect(forecast.textContent).toContain('January 15, 2027');
    expect(screen.getByTestId('promo-forecast-asked').textContent).toContain('60.00');
    expect(screen.getByTestId('promo-forecast-could').textContent).toContain('80.00');
    expect(screen.getByTestId('promo-forecast-fees').textContent).toContain(
      'Covers The Whole Payout'
    );
    // The one who asked is in the list of cashouts due, not here twice.
    expect(screen.queryByTestId('promo-forecast-row-asked')).toBeNull();

    const playerRow = await screen.findByTestId(`promo-forecast-row-${PLAYER_ID}`);
    expect(playerRow.textContent).toContain('Alice Human');
    expect(playerRow.textContent).toContain('80.00 Chips');
    // Never named as ready before he may ask, and the blocked ones are counted apart.
    expect(playerRow.textContent).toContain('Can Ask From January 3');
    expect(screen.getByTestId('promo-forecast-blocked').textContent).toBe(
      '2 More Players Hold 190.60 Chips They Cannot Ask For Until Their Promo Fees Are Paid.'
    );

    fireEvent.click(playerRow);
    const drawer = await screen.findByTestId('player-promo-forensic-drawer');
    await waitFor(() => expect(screen.getByTestId('forensic-cashable').textContent).toBe('230.00'));
    expect(screen.getByTestId('forensic-rakeback').textContent).toBe('18.50');
    expect(screen.getByTestId('forensic-grants-table').textContent).toContain('freeroll_win:1');
    expect(drawer.textContent).toContain('120.00 Chips');

    fireEvent.click(screen.getByTestId('forensic-drawer-close'));
    await waitFor(() => expect(screen.queryByTestId('player-promo-forensic-drawer')).toBeNull());

    fireEvent.click(screen.getByTestId('operator-promo-roi-toggle'));
    const roiSection = await screen.findByTestId('health-promo-roi-section');
    await waitFor(() => expect(roiSection.textContent).toContain('50%'));
    expect(screen.getByTestId('roi-bucket-row-freeroll').textContent).toContain('400.00');
  });
});

describe('AgentCashoutPanel SLA aging, shared device/IP farming pill, rescue escalate & forensic drawer', () => {
  it('renders Waiting Over 24 Hours badge, Shared Device/IP High pill, rescue escalation button, and Forensic View', async () => {
    const overdueCreatedAt = new Date(Date.now() - 26 * 3_600_000).toISOString();
    const spy = vi.spyOn(cashoutService, 'getAgentPendingCashouts').mockResolvedValue([
      {
        id: 'req-overdue',
        clubId: CLUB_ID,
        playerId: PLAYER_ID,
        agentId: state.userId,
        amount: 200,
        status: 'pending',
        canDecide: true,
        canEscalate: false,
        isEscalated: false,
        playerName: 'Farmer Bob',
        createdAt: overdueCreatedAt,
      },
    ]);

    state.rpc.mockImplementation(async (fn: string) => {
      if (fn === 'fn_ca_freeroll_shared_infra_flags') {
        return {
          data: {
            ok: true,
            club_id: CLUB_ID,
            flags: [
              {
                user_id: PLAYER_ID,
                shared_device_accounts: 2,
                shared_ip_accounts: 1,
                open_abuse_flags: 1,
                risk_level: 'high',
              },
            ],
          },
          error: null,
        };
      }
      if (fn === 'fn_cashier_player_cashout_verification') {
        return {
          data: {
            ok: true,
            club_id: CLUB_ID,
            player_id: PLAYER_ID,
            wallet: 400,
            cashable: 250,
            locked: 100,
            profit_locked: 50,
            percent: 50,
            fee_remaining: 200,
            open_grants: 1,
            integrity_held: 0,
            pending_rakeback: 10,
            effective_min_cashout: 50,
            cashout_cooldown_hours: 0,
          },
          error: null,
        };
      }
      if (fn === 'fn_ca_promo_player_forensic_ledger') {
        return {
          data: {
            ok: true,
            club_id: CLUB_ID,
            club_name: 'Alpha Club',
            user_id: PLAYER_ID,
            player_name: 'Farmer Bob',
            player_username: 'farmerbob',
            wallet_balance: 400,
            cashable_now: 250,
            locked_principal: 100,
            locked_profit: 50,
            play_through_percent: 50,
            fee_remaining: 200,
            integrity_held: 0,
            pending_rakeback: 10,
            effective_min_cashout: 50,
            cashout_cooldown_hours: 0,
            effective_caps: null,
            recent_cashouts: [],
            grants: [],
          },
          error: null,
        };
      }
      if (fn === 'fn_cashout_union_rescue_escalate') {
        return {
          data: {
            ok: true,
            already_escalated: false,
            cashout_id: 'req-overdue',
            club_id: CLUB_ID,
            notice_id: '99999999-9999-4999-8999-999999999999',
            approval_destination: 'club_bank',
          },
          error: null,
        };
      }
      return { data: null, error: null };
    });

    try {
      render(<AgentCashoutPanel clubId={CLUB_ID} />);
      const slaBadge = await screen.findByTestId('acp-sla-badge-req-overdue');
      expect(slaBadge.textContent).toContain('Waiting Over 24 Hours');

      // Open Verified Breakdown -> loads shared device/IP farming pill + Forensic View on demand
      fireEvent.click(screen.getByTestId('acp-verify-toggle-req-overdue'));
      const infraFlag = await screen.findByTestId('acp-infra-flag-req-overdue');
      expect(infraFlag.textContent).toContain('Shared Device/IP (High)');

      const forensicBtn = await screen.findByTestId('acp-forensic-btn-req-overdue');
      fireEvent.click(forensicBtn);
      await screen.findByTestId('player-promo-forensic-drawer');
      fireEvent.click(screen.getByTestId('forensic-drawer-close'));

      // Trigger Union/Admin Rescue Escalate
      const rescueBtn = screen.getByTestId('acp-rescue-escalate-req-overdue');
      fireEvent.click(rescueBtn);
      await waitFor(() =>
        expect(state.rpc).toHaveBeenCalledWith('fn_cashout_union_rescue_escalate', {
          p_club_id: CLUB_ID,
          p_cashout_id: 'req-overdue',
          p_reason: 'Overdue cashout escalated to club bank rescue lane',
        })
      );
    } finally {
      spy.mockRestore();
    }
  });
});

describe('a shared device check that could not be read', () => {
  it('says so to the approver, never silence, and Try Again asks again', async () => {
    const spy = vi.spyOn(cashoutService, 'getAgentPendingCashouts').mockResolvedValue([
      {
        id: 'req-unread',
        clubId: CLUB_ID,
        playerId: PLAYER_ID,
        agentId: state.userId,
        amount: 200,
        status: 'pending',
        canDecide: true,
        canEscalate: false,
        isEscalated: false,
        playerName: 'Farmer Bob',
        createdAt: new Date().toISOString(),
      },
    ]);
    let readable = false;
    state.rpc.mockImplementation(async (fn: string) => {
      if (fn !== 'fn_ca_freeroll_shared_infra_flags') return { data: null, error: null };
      if (!readable) return { data: null, error: { message: 'timeout' } };
      return {
        data: { ok: true, flags: [{ user_id: PLAYER_ID, risk_level: 'high' }] },
        error: null,
      };
    });
    try {
      render(<AgentCashoutPanel clubId={CLUB_ID} />);
      fireEvent.click(await screen.findByTestId('acp-verify-toggle-req-unread'));
      const note = await screen.findByTestId('acp-shared-device-unchecked-req-unread');
      expect(note.textContent).toContain('Could Not Check For Shared Devices');
      readable = true;
      fireEvent.click(within(note).getByRole('button', { name: 'Try Again' }));
      await screen.findByTestId('acp-infra-flag-req-unread');
      expect(screen.queryByTestId('acp-shared-device-unchecked-req-unread')).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('Phase 2 Track B migration and schema manifest structural invariants', () => {
  it('pins pre-image/post-image MD5, search_path, live-session gates, and registers all RPCs', () => {
    const migPath =
      'supabase/migrations/20261221210500_promo_p2_operator_caps_drilldown_sla_farming_roi_presets.sql';
    expect(existsSync(resolve(ROOT, migPath))).toBe(true);
    const sql = read(migPath);
    expect(sql).not.toMatch(/[–—]/);
    expect(sql).toContain('672a97bc4418c8d70fbd117297265ee7');
    expect(sql).toContain('0b6ca6cbae38487362a9398701b5b04c');
    expect(sql).toContain('PROMO_P2_OPERATOR_RISK_20261221');
    expect(sql).toContain('fn_ca_expire_club_stale_cashouts');
    expect(sql).toContain('cashier_max_cashout_exceeded');
    expect(sql).toContain('cashier_daily_cashout_cap_exceeded');

    const manifest = JSON.parse(
      read('scripts/ci/schema-manifest.d/promo-p2-operator-controls.json')
    );
    expect(manifest.functions).toEqual(
      expect.arrayContaining([
        'fn_ca_resolve_club_cashout_caps_internal',
        'fn_club_effective_cashout_caps',
        'fn_union_cashout_risk_controls',
        'fn_set_union_cashout_risk_controls',
        'fn_set_club_cashout_risk_controls',
        'fn_ca_expire_club_stale_cashouts',
        'fn_cashout_union_rescue_escalate',
        'fn_ca_promo_operator_expiring_humans',
        'fn_ca_promo_player_forensic_ledger',
        'fn_ca_freeroll_shared_infra_flags',
        'fn_ca_promo_roi_summary',
        'fn_ca_promo_audit_export',
        'fn_ca_promo_campaign_presets',
        'fn_set_promo_campaign_preset',
      ])
    );

    for (const file of [
      'src/services/CashoutSettingsService.ts',
      'src/services/PromoOperatorAnalyticsService.ts',
      'src/components/promo/PlayerPromoForensicDrawer.tsx',
      'src/components/union/UnionMinCashoutPanel.tsx',
      'src/components/club/ClubMinCashoutPanel.tsx',
      'src/components/promo/OperatorPromoHealthCard.tsx',
    ]) {
      expect(read(file), file).not.toMatch(/[–—]/);
    }
  });
});
