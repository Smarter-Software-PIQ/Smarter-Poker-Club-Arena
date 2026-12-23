/**
 * ===========================================================================
 *  CASHOUT RISK CONTROLS & UNION RESCUE ESCALATION SERVICE (PHASE 2 TRACK B)
 * ===========================================================================
 *
 * Typed service wrappers for configurable per-request & daily max cashout caps,
 * stale cashout auto-return TTL (hours), and union/admin rescue escalation to
 * the club bank approval lane. The database owns authority and enforcement.
 */
import { supabase } from '../lib/supabase';
import { resolveClubUUID } from '../utils/clubIdResolver';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuidString = (value: string): boolean => UUID_RE.test(value);

export const MAX_CASHOUT_CAP = 1_000_000_000;
export const MAX_AUTO_EXPIRE_HOURS = 720;

export type CashoutCapsSource = 'club' | 'union_default' | 'standard_default';

export interface ClubEffectiveCashoutCaps {
  clubId: string;
  unionId: string | null;
  inUnion: boolean;
  maxCashoutPerRequest: number;
  maxDailyCashout: number;
  cashoutAutoExpireHours: number;
  source: CashoutCapsSource;
  clubMaxCashoutPerRequest: number | null;
  clubMaxDailyCashout: number | null;
  clubCashoutAutoExpireHours: number | null;
  unionMaxCashoutPerRequest: number;
  unionMaxDailyCashout: number;
  unionCashoutAutoExpireHours: number;
  canEdit: boolean;
}

export interface UnionCashoutRiskControls {
  unionId: string;
  maxCashoutPerRequest: number;
  maxDailyCashout: number;
  cashoutAutoExpireHours: number;
  canEdit: boolean;
}

export interface CashoutRiskControlsInput {
  maxPerRequest: number | null;
  maxDaily: number | null;
  autoExpireHours: number | null;
}

export interface CashoutUnionRescueResult {
  ok: true;
  alreadyEscalated: boolean;
  cashoutId: string;
  clubId: string;
  noticeId: string;
  approvalDestination: 'club_bank';
}

function finiteCap(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > MAX_CASHOUT_CAP) return null;
  const rounded = Math.round(n * 100) / 100;
  return Math.abs(n - rounded) < 1e-9 ? rounded : null;
}

function finiteExpireHours(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n)) return null;
  if (n !== 0 && (n < 1 || n > MAX_AUTO_EXPIRE_HOURS)) return null;
  return n;
}

export function parseCashoutCapInput(
  raw: string
): { ok: true; amount: number | null } | { ok: false; error: string } {
  const trimmed = (raw ?? '').trim().replace(/,/g, '');
  if (!trimmed) {
    return { ok: true, amount: null };
  }
  const decimal = /^(?:([0-9]+)(?:\.([0-9]*))?|\.([0-9]+))$/.exec(trimmed);
  if (!decimal) {
    return { ok: false, error: 'Enter Digits Only, With Up To Two Decimals (0 For Unlimited).' };
  }
  const fraction = decimal[2] ?? decimal[3] ?? '';
  if (/[1-9]/.test(fraction.slice(2))) {
    return { ok: false, error: 'Enter An Amount In Whole Cents.' };
  }
  const amount = Number(trimmed);
  if (!Number.isFinite(amount) || amount < 0 || amount > MAX_CASHOUT_CAP) {
    return { ok: false, error: 'Cash Out Cap Must Be Between 0 And 1,000,000,000 Chips.' };
  }
  const cents = Math.round(amount * 100);
  if (!Number.isSafeInteger(cents) || cents / 100 !== amount) {
    return { ok: false, error: 'Enter An Amount In Whole Cents.' };
  }
  return { ok: true, amount };
}

export function parseAutoExpireHoursInput(
  raw: string
): { ok: true; hours: number | null } | { ok: false; error: string } {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return { ok: true, hours: null };
  }
  if (!/^[0-9]+$/.test(trimmed)) {
    return { ok: false, error: 'Enter Whole Hours Between 0 And 720 (0 Disables Auto-Return).' };
  }
  const hours = Number(trimmed);
  if (!Number.isInteger(hours) || (hours !== 0 && (hours < 1 || hours > MAX_AUTO_EXPIRE_HOURS))) {
    return { ok: false, error: 'Auto-Return TTL Must Be 0 (Disabled) Or Between 1 And 720 Hours.' };
  }
  return { ok: true, hours };
}

export function cashoutRiskControlRefusalText(reason: string): string {
  switch (reason) {
    case 'not_signed_in':
      return 'You Are Signed Out. Sign In Again To Change This.';
    case 'not_a_union_operator':
      return 'Only A Union Owner Or Appointed Admin Can Change Union Risk Controls.';
    case 'not_a_club_admin':
      return 'Only A Club Owner, Co-Owner Or Admin Can Change Club Risk Controls.';
    case 'not_authorized':
      return 'You Are Not Authorized To Perform This Action.';
    case 'union_not_found':
      return 'That Union No Longer Exists.';
    case 'club_not_found':
      return 'That Club No Longer Exists.';
    case 'invalid_max_per_request':
      return 'Enter A Valid Max Cash Out Per Request (0 For Unlimited, Up To Two Decimals).';
    case 'invalid_max_daily':
      return 'Enter A Valid Max Daily Cash Out (0 For Unlimited, Up To Two Decimals).';
    case 'invalid_auto_expire_hours':
      return 'Auto-Return TTL Must Be 0 (Disabled) Or Between 1 And 720 Hours.';
    case 'daily_below_per_request':
      return 'Max Daily Cash Out Must Be Greater Than Or Equal To Max Per Request.';
    case 'cap_below_min_cashout':
      return 'Cash Out Cap Cannot Be Lower Than The Effective Minimum Cash Out.';
    case 'cashout_not_found':
      return 'That Cash Out Request Was Not Found.';
    case 'cashout_not_pending':
      return 'Only Pending Cash Out Requests Can Be Rescued.';
    case 'cannot_escalate_own_cashout':
      return 'You Cannot Rescue Escalate Your Own Cash Out Request.';
    case 'hold_unverified':
      return 'Cash Out Escrow Hold Could Not Be Verified.';
    default:
      return 'Risk Controls Could Not Be Saved. Nothing Changed.';
  }
}

export function parseClubEffectiveCashoutCaps(data: unknown): ClubEffectiveCashoutCaps | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const row = data as Record<string, unknown>;
  const maxCashoutPerRequest = finiteCap(row.max_cashout_per_request);
  const maxDailyCashout = finiteCap(row.max_daily_cashout);
  const cashoutAutoExpireHours = finiteExpireHours(row.cashout_auto_expire_hours);
  if (
    maxCashoutPerRequest === null ||
    maxDailyCashout === null ||
    cashoutAutoExpireHours === null
  ) {
    return null;
  }
  const source: CashoutCapsSource =
    row.source === 'club' || row.source === 'union_default' || row.source === 'standard_default'
      ? row.source
      : 'standard_default';
  return {
    clubId: typeof row.club_id === 'string' ? row.club_id : '',
    unionId: typeof row.union_id === 'string' ? row.union_id : null,
    inUnion: row.in_union === true,
    maxCashoutPerRequest,
    maxDailyCashout,
    cashoutAutoExpireHours,
    source,
    clubMaxCashoutPerRequest: finiteCap(row.club_max_cashout_per_request),
    clubMaxDailyCashout: finiteCap(row.club_max_daily_cashout),
    clubCashoutAutoExpireHours: finiteExpireHours(row.club_cashout_auto_expire_hours),
    unionMaxCashoutPerRequest: finiteCap(row.union_max_cashout_per_request) ?? 0,
    unionMaxDailyCashout: finiteCap(row.union_max_daily_cashout) ?? 0,
    unionCashoutAutoExpireHours: finiteExpireHours(row.union_cashout_auto_expire_hours) ?? 0,
    canEdit: row.can_edit === true,
  };
}

export function parseUnionCashoutRiskControls(data: unknown): UnionCashoutRiskControls | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const row = data as Record<string, unknown>;
  const maxCashoutPerRequest = finiteCap(row.max_cashout_per_request);
  const maxDailyCashout = finiteCap(row.max_daily_cashout);
  const cashoutAutoExpireHours = finiteExpireHours(row.cashout_auto_expire_hours);
  if (
    maxCashoutPerRequest === null ||
    maxDailyCashout === null ||
    cashoutAutoExpireHours === null
  ) {
    return null;
  }
  return {
    unionId: typeof row.union_id === 'string' ? row.union_id : '',
    maxCashoutPerRequest,
    maxDailyCashout,
    cashoutAutoExpireHours,
    canEdit: row.can_edit === true,
  };
}

export async function readClubEffectiveCashoutCaps(
  clubId: string
): Promise<ClubEffectiveCashoutCaps | null> {
  if (!clubId) return null;
  try {
    const resolved = isUuidString(clubId) ? clubId : await resolveClubUUID(clubId);
    if (!isUuidString(resolved)) return null;
    const { data, error } = await supabase.rpc('fn_club_effective_cashout_caps', {
      p_club_id: resolved,
    });
    if (error) return null;
    return parseClubEffectiveCashoutCaps(data);
  } catch {
    return null;
  }
}

export async function readUnionCashoutRiskControls(
  unionId: string
): Promise<UnionCashoutRiskControls | null> {
  if (!unionId) return null;
  try {
    const { data, error } = await supabase.rpc('fn_union_cashout_risk_controls', {
      p_union_id: unionId,
    });
    if (error) return null;
    return parseUnionCashoutRiskControls(data);
  } catch {
    return null;
  }
}

export async function setUnionCashoutRiskControls(
  unionId: string,
  input: CashoutRiskControlsInput
): Promise<
  { ok: true; controls: UnionCashoutRiskControls } | { ok: false; reason: string; error: string }
> {
  try {
    const { data, error } = await supabase.rpc('fn_set_union_cashout_risk_controls', {
      p_union_id: unionId,
      p_max_per_request: input.maxPerRequest,
      p_max_daily: input.maxDaily,
      p_auto_expire_hours: input.autoExpireHours,
    });
    const res = (data ?? {}) as Record<string, unknown>;
    if (error || res.ok !== true) {
      const reason = error ? '' : String(res.reason ?? '');
      return { ok: false, reason, error: cashoutRiskControlRefusalText(reason) };
    }
    const parsed = parseUnionCashoutRiskControls(res);
    if (!parsed) {
      return { ok: false, reason: '', error: cashoutRiskControlRefusalText('') };
    }
    return { ok: true, controls: parsed };
  } catch {
    return { ok: false, reason: '', error: cashoutRiskControlRefusalText('') };
  }
}

export async function setClubCashoutRiskControls(
  clubId: string,
  input: CashoutRiskControlsInput
): Promise<
  { ok: true; caps: ClubEffectiveCashoutCaps } | { ok: false; reason: string; error: string }
> {
  try {
    const resolved = isUuidString(clubId) ? clubId : await resolveClubUUID(clubId);
    if (!isUuidString(resolved)) {
      return {
        ok: false,
        reason: 'club_not_found',
        error: cashoutRiskControlRefusalText('club_not_found'),
      };
    }
    const { data, error } = await supabase.rpc('fn_set_club_cashout_risk_controls', {
      p_club_id: resolved,
      p_max_per_request: input.maxPerRequest,
      p_max_daily: input.maxDaily,
      p_auto_expire_hours: input.autoExpireHours,
    });
    const res = (data ?? {}) as Record<string, unknown>;
    if (error || res.ok !== true) {
      const reason = error ? '' : String(res.reason ?? '');
      return { ok: false, reason, error: cashoutRiskControlRefusalText(reason) };
    }
    const parsed = parseClubEffectiveCashoutCaps(res);
    if (!parsed) {
      return { ok: false, reason: '', error: cashoutRiskControlRefusalText('') };
    }
    return { ok: true, caps: parsed };
  } catch {
    return { ok: false, reason: '', error: cashoutRiskControlRefusalText('') };
  }
}

export async function escalateCashoutUnionRescue(
  clubId: string,
  cashoutId: string,
  reason?: string
): Promise<CashoutUnionRescueResult | { ok: false; reason: string; error: string }> {
  try {
    const resolved = isUuidString(clubId) ? clubId : await resolveClubUUID(clubId);
    if (!isUuidString(resolved) || !cashoutId) {
      return {
        ok: false,
        reason: 'incomplete',
        error: cashoutRiskControlRefusalText('incomplete'),
      };
    }
    const { data, error } = await supabase.rpc('fn_cashout_union_rescue_escalate', {
      p_club_id: resolved,
      p_cashout_id: cashoutId,
      p_reason: reason?.trim() || null,
    });
    const res = (data ?? {}) as Record<string, unknown>;
    if (error || res.ok !== true || typeof res.notice_id !== 'string') {
      const code = error ? '' : String(res.reason ?? '');
      return { ok: false, reason: code, error: cashoutRiskControlRefusalText(code) };
    }
    return {
      ok: true,
      alreadyEscalated: res.already_escalated === true,
      cashoutId: typeof res.cashout_id === 'string' ? res.cashout_id : cashoutId,
      clubId: typeof res.club_id === 'string' ? res.club_id : resolved,
      noticeId: res.notice_id,
      approvalDestination: 'club_bank',
    };
  } catch {
    return { ok: false, reason: '', error: cashoutRiskControlRefusalText('') };
  }
}
