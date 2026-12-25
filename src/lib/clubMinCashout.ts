/**
 * ===========================================================================
 *  CLUB & UNION MINIMUM CASHOUT, COOLDOWN, AUDIT & OPERATOR HEALTH
 * ===========================================================================
 *
 * The Midway Union standard minimum cashout is 50 chips (inherited by every
 * club inside the union unless the club sets its own amount). Unions may update
 * their union-wide standard via fn_set_union_min_cashout, and clubs may set a
 * custom minimum cashout (0 disables the minimum) or cashout cooldown hours
 * (0..168) via fn_set_club_min_cashout / fn_set_club_cashout_cooldown.
 *
 * The database enforces the live minimum and cooldown atomically inside
 * fn_cashier_cashout_transition on new hold requests.
 */
import { parsePayoutOpensAt } from '../utils/promoPayoutGate';
import { supabase } from './supabase';
import { isUUID, resolveClubUUID } from '../utils/clubIdResolver';
import { formatWalletChips } from '../utils/format';

export const DEFAULT_MIN_CASHOUT = 50;
export const MAX_MIN_CASHOUT = 1_000_000_000;
export const MAX_CASHOUT_COOLDOWN_HOURS = 168;

export type ClubMinCashoutSource = 'club' | 'union_default' | 'standard_default';

export interface ClubMinCashoutSetting {
  clubId: string;
  minCashout: number;
  clubMinCashout: number | null;
  defaultMinCashout: number;
  source: ClubMinCashoutSource;
  inUnion: boolean;
  canEdit: boolean;
  cashoutCooldownHours?: number;
}

export interface UnionClubMinCashoutItem {
  clubId: string;
  clubName: string;
  clubMinCashout: number | null;
  effectiveMinCashout: number;
  source: 'club' | 'union_default';
}

export interface UnionMinCashoutSetting {
  unionId: string;
  minCashout: number;
  defaultMinCashout: number;
  isCustom: boolean;
  canEdit: boolean;
  clubs: UnionClubMinCashoutItem[];
}

export type CashoutAuditSettingKey =
  | 'min_cashout'
  | 'cashout_cooldown_hours'
  | 'max_cashout_per_request'
  | 'max_daily_cashout'
  | 'cashout_auto_expire_hours'
  | 'cashout_union_rescue_escalate'
  | 'promo_campaign_presets';

export interface CashoutSettingsAuditEntry {
  id: string;
  scopeType: 'club' | 'union';
  scopeId: string;
  actorId: string;
  actorName: string;
  actorUsername: string | null;
  settingKey: CashoutAuditSettingKey;
  oldValue: number | null;
  newValue: number | null;
  oldRaw?: unknown;
  newRaw?: unknown;
  createdAt: string;
}

export interface PromoOperatorHealthSummary {
  scopeType: 'club' | 'union';
  scopeId: string;
  humanOpenGrants: number;
  humanLockedPrincipal: number;
  humanProfitLocked: number;
  humanExpiring7dAmount: number;
  humanExpiring7dGrants: number;
  horseOpenGrants: number;
  horseLockedPrincipal: number;
  pendingCashoutsCount: number;
  pendingCashoutsAmount: number;
  clubsTotal: number;
  clubsCustomMinCashout: number;
  clubsStandardMinCashout: number;
}

export interface PlayerCashoutVerification {
  clubId: string;
  playerId: string;
  wallet: number;
  cashable: number;
  locked: number;
  profitLocked: number;
  percent: number;
  feeRemaining: number;
  openGrants: number;
  integrityHeld: number;
  pendingRakeback: number;
  effectiveMinCashout: number;
  cashoutCooldownHours: number;
  isPromoOnly?: boolean;
  lifetimeRake?: number;
  promoGrantedTotal?: number;
  /** When his first cashout opens. */
  cashoutOpensAt?: string | null;
  payoutSchedule?: '15th_of_month' | 'standard';
  payoutOpensAt?: string | null;
  /** What he really bought and kept, was paid, and may still take; null when not sent. */
  netDeposits?: number | null;
  cashoutsPaidTotal?: number | null;
  promoCapRemaining?: number | null;
  clusterMatched?: boolean;
  clusterSignals?: string[];
}

function finiteNonNegative(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > MAX_MIN_CASHOUT) return null;
  const rounded = Math.round(n * 100) / 100;
  return Math.abs(n - rounded) < 1e-9 ? rounded : null;
}

function finiteCooldownHours(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > MAX_CASHOUT_COOLDOWN_HOURS) return null;
  return n;
}

function finiteCount(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0;
}

function finiteMoney(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 0;
}

/** Parse fn_club_min_cashout_setting's answer; null when refused or malformed. */
export function parseClubMinCashoutSetting(data: unknown): ClubMinCashoutSetting | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const row = data as Record<string, unknown>;
  const minCashout = finiteNonNegative(row.min_cashout);
  const defaultMinCashout = finiteNonNegative(row.default_min_cashout) ?? DEFAULT_MIN_CASHOUT;
  if (minCashout === null) return null;
  const clubMinCashout =
    row.club_min_cashout === null || row.club_min_cashout === undefined
      ? null
      : finiteNonNegative(row.club_min_cashout);
  if (
    row.club_min_cashout !== null &&
    row.club_min_cashout !== undefined &&
    clubMinCashout === null
  ) {
    return null;
  }
  const source: ClubMinCashoutSource =
    row.source === 'club' || row.source === 'union_default' || row.source === 'standard_default'
      ? row.source
      : clubMinCashout !== null
        ? 'club'
        : row.in_union === true
          ? 'union_default'
          : 'standard_default';
  const result: ClubMinCashoutSetting = {
    clubId: typeof row.club_id === 'string' ? row.club_id : '',
    minCashout,
    clubMinCashout,
    defaultMinCashout,
    source,
    inUnion: row.in_union === true,
    canEdit: row.can_edit === true,
  };
  if (row.cashout_cooldown_hours !== undefined && row.cashout_cooldown_hours !== null) {
    const cooldown = finiteCooldownHours(row.cashout_cooldown_hours);
    if (cooldown !== null) {
      result.cashoutCooldownHours = cooldown;
    }
  }
  return result;
}

/** Read the club's effective minimum cashout setting; null when unavailable. */
export async function readClubMinCashoutSetting(
  clubId: string,
  signal?: AbortSignal
): Promise<ClubMinCashoutSetting | null> {
  if (!clubId) return null;
  try {
    const resolved = isUUID(clubId) ? clubId : await resolveClubUUID(clubId);
    if (!isUUID(resolved)) return null;
    const request = supabase.rpc('fn_club_min_cashout_setting', { p_club_id: resolved });
    const { data, error } = await (signal ? request.abortSignal(signal) : request);
    if (error) return null;
    return parseClubMinCashoutSetting(data);
  } catch {
    return null;
  }
}

/** Validate a typed club minimum cashout input (0 means no minimum; up to 2 decimals). */
export function parseClubMinCashoutInput(
  raw: string
): { ok: true; amount: number } | { ok: false; error: string } {
  const trimmed = (raw ?? '').trim().replace(/,/g, '');
  if (!trimmed) {
    return { ok: false, error: 'Enter A Minimum Cash Out Amount (0 For No Minimum).' };
  }
  const decimal = /^(?:([0-9]+)(?:\.([0-9]*))?|\.([0-9]+))$/.exec(trimmed);
  if (!decimal) {
    return { ok: false, error: 'Enter Digits Only, With Up To Two Decimals.' };
  }
  const fraction = decimal[2] ?? decimal[3] ?? '';
  if (/[1-9]/.test(fraction.slice(2))) {
    return { ok: false, error: 'Enter An Amount In Whole Cents.' };
  }
  const amount = Number(trimmed);
  if (!Number.isFinite(amount) || amount < 0) {
    return { ok: false, error: 'Minimum Cash Out Cannot Be Negative.' };
  }
  if (amount > MAX_MIN_CASHOUT) {
    return { ok: false, error: 'Minimum Cash Out Exceeds The Allowed Limit.' };
  }
  const cents = Math.round(amount * 100);
  if (!Number.isSafeInteger(cents) || cents / 100 !== amount) {
    return { ok: false, error: 'Enter An Amount In Whole Cents.' };
  }
  return { ok: true, amount };
}

/** Validate a typed club cashout cooldown input in whole hours (0 disables cooldown; max 168). */
export function parseClubCooldownInput(
  raw: string
): { ok: true; hours: number } | { ok: false; error: string } {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter Cooldown Hours Between 0 And 168 (0 Disables Cooldown).' };
  }
  if (!/^[0-9]+$/.test(trimmed)) {
    return { ok: false, error: 'Enter Whole Hours Only Between 0 And 168.' };
  }
  const hours = Number(trimmed);
  if (!Number.isInteger(hours) || hours < 0 || hours > MAX_CASHOUT_COOLDOWN_HOURS) {
    return { ok: false, error: 'Cooldown Must Be Between 0 And 168 Hours.' };
  }
  return { ok: true, hours };
}

export function clubMinCashoutRefusalText(reason: string): string {
  switch (reason) {
    case 'not_a_club_admin':
      return 'Only A Club Owner, Co-Owner Or Admin Can Change This.';
    case 'not_signed_in':
      return 'You Are Signed Out. Sign In Again To Change This.';
    case 'club_not_found':
      return 'That Club No Longer Exists.';
    case 'invalid_amount':
      return 'Enter A Valid Minimum Cash Out Amount (0 Or Higher, Up To Two Decimals).';
    default:
      return 'The Minimum Cash Out Setting Could Not Be Saved. Nothing Changed.';
  }
}

export function clubCooldownRefusalText(reason: string): string {
  switch (reason) {
    case 'not_a_club_admin':
      return 'Only A Club Owner, Co-Owner Or Admin Can Change This.';
    case 'not_signed_in':
      return 'You Are Signed Out. Sign In Again To Change This.';
    case 'club_not_found':
      return 'That Club No Longer Exists.';
    case 'invalid_cooldown':
      return 'Enter Whole Hours Between 0 And 168.';
    default:
      return 'The Cash Out Cooldown Setting Could Not Be Saved. Nothing Changed.';
  }
}

export function unionMinCashoutRefusalText(reason: string): string {
  switch (reason) {
    case 'not_a_union_operator':
      return 'Only A Union Owner Or Appointed Admin Can Change This.';
    case 'not_signed_in':
      return 'You Are Signed Out. Sign In Again To Change This.';
    case 'union_not_found':
      return 'That Union No Longer Exists.';
    case 'invalid_amount':
      return 'Enter A Valid Minimum Cash Out Amount (0 Or Higher, Up To Two Decimals).';
    default:
      return 'The Union Minimum Cash Out Could Not Be Saved. Nothing Changed.';
  }
}

export function formatBelowMinCashoutMessage(minAmount: number | null): string {
  if (minAmount !== null && Number.isFinite(minAmount) && minAmount > 0) {
    return `Minimum Cash Out Is ${formatWalletChips(minAmount)} Chips.`;
  }
  return 'Amount Is Below This Club Minimum Cash Out.';
}

export function formatCooldownActiveMessage(nextEligibleIso: string | null): string {
  if (nextEligibleIso) {
    const parsed = Date.parse(nextEligibleIso);
    if (Number.isFinite(parsed)) {
      const formatted = new Date(parsed).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
      return `Cash Out Cooldown Is Active. Next Cash Out Available At ${formatted}.`;
    }
  }
  return 'Cash Out Cooldown Is Active. Please Wait Before Requesting Another Cash Out.';
}

/** Resolve effective minimum cashout from already-loaded clubs.settings / unions.settings rows. */
export function resolveMinCashoutFromSettings(
  clubSettings: unknown,
  unionSettings?: unknown
): number {
  if (clubSettings && typeof clubSettings === 'object' && !Array.isArray(clubSettings)) {
    const clubVal = finiteNonNegative((clubSettings as Record<string, unknown>).min_cashout);
    if (clubVal !== null) return clubVal;
  }
  if (unionSettings && typeof unionSettings === 'object' && !Array.isArray(unionSettings)) {
    const unionVal = finiteNonNegative((unionSettings as Record<string, unknown>).min_cashout);
    if (unionVal !== null) return unionVal;
  }
  return DEFAULT_MIN_CASHOUT;
}

/** Parse fn_union_min_cashout_setting answer; null when refused or malformed. */
export function parseUnionMinCashoutSetting(data: unknown): UnionMinCashoutSetting | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const row = data as Record<string, unknown>;
  const minCashout = finiteNonNegative(row.min_cashout);
  const defaultMinCashout = finiteNonNegative(row.default_min_cashout) ?? DEFAULT_MIN_CASHOUT;
  if (minCashout === null) return null;
  const rawClubs = Array.isArray(row.clubs) ? row.clubs : [];
  const clubs: UnionClubMinCashoutItem[] = [];
  for (const item of rawClubs) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const c = item as Record<string, unknown>;
    const effectiveMinCashout = finiteNonNegative(c.effective_min_cashout);
    if (typeof c.club_id !== 'string' || effectiveMinCashout === null) continue;
    const clubMinCashout =
      c.club_min_cashout === null || c.club_min_cashout === undefined
        ? null
        : finiteNonNegative(c.club_min_cashout);
    clubs.push({
      clubId: c.club_id,
      clubName: typeof c.club_name === 'string' && c.club_name.trim() ? c.club_name : 'Club',
      clubMinCashout,
      effectiveMinCashout,
      source: c.source === 'club' || clubMinCashout !== null ? 'club' : 'union_default',
    });
  }
  return {
    unionId: typeof row.union_id === 'string' ? row.union_id : '',
    minCashout,
    defaultMinCashout,
    isCustom: row.is_custom === true,
    canEdit: row.can_edit === true,
    clubs,
  };
}

export async function fetchUnionMinCashoutSetting(
  unionId: string
): Promise<UnionMinCashoutSetting | null> {
  if (!unionId) return null;
  try {
    const { data, error } = await supabase.rpc('fn_union_min_cashout_setting', {
      p_union_id: unionId,
    });
    if (error) return null;
    return parseUnionMinCashoutSetting(data);
  } catch {
    return null;
  }
}

export async function saveUnionMinCashout(
  unionId: string,
  minCashout: number | null
): Promise<
  { ok: true; setting: UnionMinCashoutSetting } | { ok: false; reason: string; error: string }
> {
  try {
    const { data, error } = await supabase.rpc('fn_set_union_min_cashout', {
      p_union_id: unionId,
      p_min_cashout: minCashout,
    });
    const res = (data ?? {}) as Record<string, unknown>;
    if (error || res.ok !== true) {
      const reason = error ? '' : String(res.reason ?? '');
      return { ok: false, reason, error: unionMinCashoutRefusalText(reason) };
    }
    const parsed = parseUnionMinCashoutSetting(res);
    if (!parsed) {
      return { ok: false, reason: '', error: unionMinCashoutRefusalText('') };
    }
    return { ok: true, setting: parsed };
  } catch {
    return { ok: false, reason: '', error: unionMinCashoutRefusalText('') };
  }
}

export async function saveClubCashoutCooldown(
  clubId: string,
  cooldownHours: number | null
): Promise<
  { ok: true; setting: ClubMinCashoutSetting } | { ok: false; reason: string; error: string }
> {
  try {
    const { data, error } = await supabase.rpc('fn_set_club_cashout_cooldown', {
      p_club_id: clubId,
      p_cooldown_hours: cooldownHours,
    });
    const res = (data ?? {}) as Record<string, unknown>;
    if (error || res.ok !== true) {
      const reason = error ? '' : String(res.reason ?? '');
      return { ok: false, reason, error: clubCooldownRefusalText(reason) };
    }
    const parsed = parseClubMinCashoutSetting({ ...res, can_edit: true });
    if (!parsed) {
      return { ok: false, reason: '', error: clubCooldownRefusalText('') };
    }
    return { ok: true, setting: parsed };
  } catch {
    return { ok: false, reason: '', error: clubCooldownRefusalText('') };
  }
}

export async function fetchCashoutSettingsAudit(
  scopeType: 'club' | 'union',
  scopeId: string,
  limit = 20
): Promise<CashoutSettingsAuditEntry[]> {
  if (!scopeId) return [];
  try {
    const { data, error } = await supabase.rpc('fn_cashout_settings_audit_history', {
      p_scope_type: scopeType,
      p_scope_id: scopeId,
      p_limit: limit,
    });
    if (error || !data || typeof data !== 'object') return [];
    const res = data as Record<string, unknown>;
    if (res.ok !== true || !Array.isArray(res.entries)) return [];
    const out: CashoutSettingsAuditEntry[] = [];
    for (const raw of res.entries) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const e = raw as Record<string, unknown>;
      if (typeof e.id !== 'string' || typeof e.created_at !== 'string') continue;
      const validKeys: ReadonlySet<string> = new Set([
        'min_cashout',
        'cashout_cooldown_hours',
        'max_cashout_per_request',
        'max_daily_cashout',
        'cashout_auto_expire_hours',
        'cashout_union_rescue_escalate',
        'promo_campaign_presets',
      ]);
      const key: CashoutAuditSettingKey =
        typeof e.setting_key === 'string' && validKeys.has(e.setting_key)
          ? (e.setting_key as CashoutAuditSettingKey)
          : 'min_cashout';
      const numOrNull = (v: unknown): number | null => {
        if (v === null || v === undefined || typeof v === 'object') return null;
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
      };
      out.push({
        id: e.id,
        scopeType: e.scope_type === 'union' ? 'union' : 'club',
        scopeId: typeof e.scope_id === 'string' ? e.scope_id : scopeId,
        actorId: typeof e.actor_id === 'string' ? e.actor_id : '',
        actorName: typeof e.actor_name === 'string' && e.actor_name.trim() ? e.actor_name : 'Staff',
        actorUsername:
          typeof e.actor_username === 'string' && e.actor_username.trim() ? e.actor_username : null,
        settingKey: key,
        oldValue: numOrNull(e.old_value),
        newValue: numOrNull(e.new_value),
        oldRaw: e.old_value ?? null,
        newRaw: e.new_value ?? null,
        createdAt: e.created_at,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function fetchPromoOperatorHealth(
  scopeType: 'club' | 'union',
  scopeId: string
): Promise<PromoOperatorHealthSummary | null> {
  if (!scopeId) return null;
  try {
    const { data, error } = await supabase.rpc('fn_ca_promo_operator_health_summary', {
      p_scope_type: scopeType,
      p_scope_id: scopeId,
    });
    if (error || !data || typeof data !== 'object' || Array.isArray(data)) return null;
    const row = data as Record<string, unknown>;
    if (row.ok !== true) return null;
    return {
      scopeType: row.scope_type === 'union' ? 'union' : 'club',
      scopeId: typeof row.scope_id === 'string' ? row.scope_id : scopeId,
      humanOpenGrants: finiteCount(row.human_open_grants),
      humanLockedPrincipal: finiteMoney(row.human_locked_principal),
      humanProfitLocked: finiteMoney(row.human_profit_locked),
      humanExpiring7dAmount: finiteMoney(row.human_expiring_7d_amount),
      humanExpiring7dGrants: finiteCount(row.human_expiring_7d_grants),
      horseOpenGrants: finiteCount(row.horse_open_grants),
      horseLockedPrincipal: finiteMoney(row.horse_locked_principal),
      pendingCashoutsCount: finiteCount(row.pending_cashouts_count),
      pendingCashoutsAmount: finiteMoney(row.pending_cashouts_amount),
      clubsTotal: finiteCount(row.clubs_total),
      clubsCustomMinCashout: finiteCount(row.clubs_custom_min_cashout),
      clubsStandardMinCashout: finiteCount(row.clubs_standard_min_cashout),
    };
  } catch {
    return null;
  }
}

export async function fetchPlayerCashoutVerification(
  clubId: string,
  playerId: string
): Promise<PlayerCashoutVerification | null> {
  if (!clubId || !playerId) return null;
  try {
    const resolved = isUUID(clubId) ? clubId : await resolveClubUUID(clubId);
    if (!isUUID(resolved)) return null;
    const { data, error } = await supabase.rpc('fn_cashier_player_cashout_verification', {
      p_club_id: resolved,
      p_player_id: playerId,
    });
    if (error || !data || typeof data !== 'object' || Array.isArray(data)) return null;
    const row = data as Record<string, unknown>;
    if (row.ok !== true) return null;
    return {
      clubId: typeof row.club_id === 'string' ? row.club_id : resolved,
      playerId: typeof row.player_id === 'string' ? row.player_id : playerId,
      wallet: finiteMoney(row.wallet),
      cashable: finiteMoney(row.cashable),
      locked: finiteMoney(row.locked),
      profitLocked: finiteMoney(row.profit_locked),
      percent: Math.min(100, Math.max(0, Number(row.percent) || 0)),
      feeRemaining: finiteMoney(row.fee_remaining),
      openGrants: finiteCount(row.open_grants),
      integrityHeld: finiteMoney(row.integrity_held),
      pendingRakeback: finiteMoney(row.pending_rakeback),
      effectiveMinCashout: finiteMoney(row.effective_min_cashout),
      cashoutCooldownHours: finiteCooldownHours(row.cashout_cooldown_hours) ?? 0,
      isPromoOnly: row.is_promo_only === true,
      lifetimeRake: finiteMoney(row.lifetime_rake),
      promoGrantedTotal: finiteMoney(row.promo_granted_total),
      cashoutOpensAt:
        typeof row.cashout_opens_at === 'string' &&
        Number.isFinite(Date.parse(row.cashout_opens_at))
          ? row.cashout_opens_at
          : null,
      payoutSchedule: row.payout_schedule === '15th_of_month' ? '15th_of_month' : 'standard',
      payoutOpensAt: parsePayoutOpensAt(row.payout_opens_at),
      netDeposits: finiteNonNegative(row.net_deposits),
      cashoutsPaidTotal: finiteNonNegative(row.cashouts_paid_total),
      promoCapRemaining: finiteNonNegative(row.promo_cap_remaining),
      clusterMatched: row.cluster_matched === true,
      clusterSignals: Array.isArray(row.cluster_signals)
        ? row.cluster_signals.filter((s): s is string => typeof s === 'string')
        : [],
    };
  } catch {
    return null;
  }
}
