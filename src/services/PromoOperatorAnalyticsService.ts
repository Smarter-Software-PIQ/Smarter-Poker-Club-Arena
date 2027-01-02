/**
 * ===========================================================================
 *  PROMO OPERATOR ANALYTICS, FORENSICS, FARMING GUARD & PRESETS SERVICE
 * ===========================================================================
 *
 * Phase 2 Track B typed service wrappers for:
 *   - What the next payout date may cost, and by whom (fn_ca_promo_payout_forecast)
 *   - Per-player promo forensic ledger (fn_ca_promo_player_forensic_ledger)
 *   - Freeroll shared-device/IP farming flags (fn_ca_freeroll_shared_infra_flags)
 *   - Promo ROI analytics breakdown (fn_ca_promo_roi_summary)
 *   - Who deposits, by first promo, and shared browsers (fn_ca_promo_who_deposits)
 *   - Promo cashouts due on the payout day (fn_ca_promo_cashouts_due)
 *   - Audit export + RFC-4180 CSV formatting (fn_ca_promo_audit_export)
 *   - Per-campaign promo multiplier/expiry presets (fn_ca_promo_campaign_presets / fn_set_promo_campaign_preset)
 */
import { supabase } from '../lib/supabase';
import { resolveClubUUID } from '../utils/clubIdResolver';
import { downloadCsv } from '../utils/downloadCsv';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuidString = (value: string): boolean => UUID_RE.test(value);
import {
  parseClubEffectiveCashoutCaps,
  type ClubEffectiveCashoutCaps,
} from './CashoutSettingsService';

export interface PlayerForensicGrant {
  id: string;
  sourceKind: string;
  sourceRef: string;
  amount: number;
  remaining: number;
  multiplier: number;
  feeTarget: number;
  grantedAt: string;
  expiresAt: string | null;
  closedAt: string | null;
  closeReason: string | null;
}

export interface PlayerForensicCashout {
  id: string;
  amount: number;
  status: string;
  agentId: string;
  createdAt: string;
  completedAt: string | null;
  cancelledAt: string | null;
  isEscalated: boolean;
}

export interface PlayerPromoForensicLedger {
  clubId: string;
  clubName: string;
  userId: string;
  playerName: string;
  playerUsername: string | null;
  walletBalance: number;
  cashableNow: number;
  lockedPrincipal: number;
  lockedProfit: number;
  playThroughPercent: number;
  feeRemaining: number;
  integrityHeld: number;
  pendingRakeback: number;
  effectiveMinCashout: number;
  cashoutCooldownHours: number;
  effectiveCaps: ClubEffectiveCashoutCaps | null;
  recentCashouts: PlayerForensicCashout[];
  grants: PlayerForensicGrant[];
}

export type SharedInfraRiskLevel = 'none' | 'watch' | 'high';

export interface FreerollSharedInfraFlag {
  userId: string;
  sharedDeviceAccounts: number;
  sharedIpAccounts: number;
  openAbuseFlags: number;
  riskLevel: SharedInfraRiskLevel;
}

export type PromoRoiBucketKey =
  | 'freeroll'
  | 'leaderboard'
  | 'wheel_arcade'
  | 'promo_ticket'
  | 'club_union_promo'
  | 'agent_promo';

export interface PromoRoiBucketRow {
  bucket: PromoRoiBucketKey;
  granted: number;
  openLocked: number;
  unlocked: number;
  expiredReclaimed: number;
  spent: number;
  estimatedFeeTarget: number;
  humanPlayers: number;
}

export interface PromoRoiSummary {
  scopeType: 'club' | 'union';
  scopeId: string;
  days: number;
  buckets: PromoRoiBucketRow[];
  totalGranted: number;
  totalCashoutsApproved: number;
  netCashoutRatio: number;
  /** Null until the database that reports these figures is installed. */
  outcome: PromoOutcomeFigures | null;
}

export interface PromoOutcomeFigures {
  promoPlayers: number;
  /** Every fee those players paid in the window, not fees the promo caused. */
  feesPaid: number;
  returnedToFund: number;
  promoCashedOut: number;
  becameDepositors: number;
}

export interface PromoCashoutDue {
  cashoutId: string;
  playerId: string;
  playerName: string;
  amount: number;
  payoutOpensAt: string;
  linkedAccounts: boolean;
  sharedAddressOnly: boolean;
}

export interface PromoCashoutsDue {
  count: number;
  total: number;
  requests: PromoCashoutDue[];
}

export interface PromoForecastPlayer {
  playerId: string;
  playerName: string;
  amount: number;
  feesPaid: number;
  /** His first cashout is not open yet: the day it opens. Null when he may ask today. */
  canAskFrom: string | null;
}

/** What the next payout date may cost the club. */
export interface PromoPayoutForecast {
  payoutOpensAt: string;
  askedCount: number;
  askedTotal: number;
  couldCount: number;
  couldTotal: number;
  /** Players with enough chips who may not ask until their promo fees are paid. */
  blockedCount: number;
  blockedTotal: number;
  /** Every fee these players have paid the club. */
  feesPaid: number;
  /** Players who could ask and have not, largest first. */
  couldAsk: PromoForecastPlayer[];
}

export interface PromoAuditExportPayload {
  scopeType: 'club' | 'union';
  scopeId: string;
  days: number;
  generatedAt: string;
  promoGrants: Array<Record<string, unknown>>;
  cashoutRequests: Array<Record<string, unknown>>;
  settingsAudit: Array<Record<string, unknown>>;
}

export interface PromoCampaignPreset {
  profitMultiplier: number;
  principalMultiplier: number;
  expiryDays: number | null;
  source: 'club' | 'union' | 'union_default' | 'standard_default';
}

export interface PromoCampaignPresetsSnapshot {
  scopeType: 'club' | 'union';
  scopeId: string;
  presets: Record<string, PromoCampaignPreset>;
  canEdit: boolean;
}

export const PROMO_PRESET_KEYS: ReadonlyArray<{ key: PromoRoiBucketKey; label: string }> = [
  { key: 'freeroll', label: 'Freeroll' },
  { key: 'leaderboard', label: 'Leaderboard' },
  { key: 'wheel_arcade', label: 'Wheel / Arcade' },
  { key: 'promo_ticket', label: 'Promo Ticket' },
  { key: 'club_union_promo', label: 'Club / Union Promo' },
  { key: 'agent_promo', label: 'Agent Promo' },
];

function money(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 0;
}

function countInt(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0;
}

function finiteNumber(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

export function promoPresetRefusalText(reason: string): string {
  switch (reason) {
    case 'not_signed_in':
      return 'You Are Signed Out. Sign In Again To Change Presets.';
    case 'not_a_union_operator':
      return 'Only A Union Owner Or Appointed Admin Can Edit Union Promo Presets.';
    case 'not_a_club_admin':
      return 'Only A Club Owner, Co-Owner Or Admin Can Edit Club Promo Presets.';
    case 'invalid_preset_key':
      return 'Select A Valid Campaign Preset Key.';
    case 'invalid_profit_multiplier':
      return 'Profit Multiplier Must Be Between 1x And 6x.';
    case 'invalid_principal_multiplier':
      return 'Principal Multiplier Must Be Between 2x And 8x.';
    case 'principal_below_profit':
      return 'Principal Multiplier Must Be Greater Than Or Equal To Profit Multiplier.';
    case 'invalid_expiry_days':
      return 'Promo Chips Do Not Expire.';
    default:
      return 'Promo Campaign Preset Could Not Be Saved.';
  }
}

export async function readPlayerPromoForensicLedger(
  clubId: string,
  userId: string
): Promise<PlayerPromoForensicLedger | null> {
  if (!clubId || !userId) return null;
  try {
    const resolved = isUuidString(clubId) ? clubId : await resolveClubUUID(clubId);
    if (!isUuidString(resolved)) return null;
    const { data, error } = await supabase.rpc('fn_ca_promo_player_forensic_ledger', {
      p_club_id: resolved,
      p_user_id: userId,
    });
    if (error || !data || typeof data !== 'object' || Array.isArray(data)) return null;
    const row = data as Record<string, unknown>;
    if (row.ok !== true) return null;

    const rawCashouts = Array.isArray(row.recent_cashouts) ? row.recent_cashouts : [];
    const recentCashouts: PlayerForensicCashout[] = [];
    for (const item of rawCashouts) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const c = item as Record<string, unknown>;
      if (typeof c.id !== 'string') continue;
      recentCashouts.push({
        id: c.id,
        amount: money(c.amount),
        status: typeof c.status === 'string' ? c.status : 'unknown',
        agentId: typeof c.agent_id === 'string' ? c.agent_id : '',
        createdAt: typeof c.created_at === 'string' ? c.created_at : '',
        completedAt: typeof c.completed_at === 'string' ? c.completed_at : null,
        cancelledAt: typeof c.cancelled_at === 'string' ? c.cancelled_at : null,
        isEscalated: c.is_escalated === true,
      });
    }

    const rawGrants = Array.isArray(row.grants) ? row.grants : [];
    const grants: PlayerForensicGrant[] = [];
    for (const item of rawGrants) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const g = item as Record<string, unknown>;
      if (typeof g.id !== 'string') continue;
      grants.push({
        id: g.id,
        sourceKind: typeof g.source_kind === 'string' ? g.source_kind : 'other_promo',
        sourceRef: typeof g.source_ref === 'string' ? g.source_ref : '',
        amount: money(g.amount),
        remaining: money(g.remaining),
        multiplier: finiteNumber(g.multiplier, 4),
        feeTarget: money(g.fee_target),
        grantedAt: typeof g.granted_at === 'string' ? g.granted_at : '',
        expiresAt: typeof g.expires_at === 'string' ? g.expires_at : null,
        closedAt: typeof g.closed_at === 'string' ? g.closed_at : null,
        closeReason: typeof g.close_reason === 'string' ? g.close_reason : null,
      });
    }

    return {
      clubId: typeof row.club_id === 'string' ? row.club_id : resolved,
      clubName: typeof row.club_name === 'string' && row.club_name.trim() ? row.club_name : 'Club',
      userId: typeof row.user_id === 'string' ? row.user_id : userId,
      playerName:
        typeof row.player_name === 'string' && row.player_name.trim() ? row.player_name : 'Player',
      playerUsername:
        typeof row.player_username === 'string' && row.player_username.trim()
          ? row.player_username
          : null,
      walletBalance: money(row.wallet_balance),
      cashableNow: money(row.cashable_now),
      lockedPrincipal: money(row.locked_principal),
      lockedProfit: money(row.locked_profit),
      playThroughPercent: Math.min(100, Math.max(0, finiteNumber(row.play_through_percent, 100))),
      feeRemaining: money(row.fee_remaining),
      integrityHeld: money(row.integrity_held),
      pendingRakeback: money(row.pending_rakeback),
      effectiveMinCashout: money(row.effective_min_cashout),
      cashoutCooldownHours: countInt(row.cashout_cooldown_hours),
      effectiveCaps: parseClubEffectiveCashoutCaps(row.effective_caps),
      recentCashouts,
      grants,
    };
  } catch {
    return null;
  }
}

/** Null: the check could not be read. Never an empty record, which reads as "nothing found". */
export async function readFreerollSharedInfraFlags(
  clubId: string,
  userIds: string[]
): Promise<Record<string, FreerollSharedInfraFlag> | null> {
  const uniqueIds = [...new Set(userIds.filter((id) => isUuidString(id)))].slice(0, 100);
  if (!clubId || uniqueIds.length === 0) return {};
  try {
    const resolved = isUuidString(clubId) ? clubId : await resolveClubUUID(clubId);
    if (!isUuidString(resolved)) return null;
    const { data, error } = await supabase.rpc('fn_ca_freeroll_shared_infra_flags', {
      p_club_id: resolved,
      p_user_ids: uniqueIds,
    });
    if (error || !data || typeof data !== 'object' || Array.isArray(data)) return null;
    const res = data as Record<string, unknown>;
    if (res.ok !== true || !Array.isArray(res.flags)) return null;
    const map: Record<string, FreerollSharedInfraFlag> = {};
    for (const raw of res.flags) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const f = raw as Record<string, unknown>;
      if (typeof f.user_id !== 'string') continue;
      const riskLevel: SharedInfraRiskLevel =
        f.risk_level === 'high' || f.risk_level === 'watch' ? f.risk_level : 'none';
      map[f.user_id] = {
        userId: f.user_id,
        sharedDeviceAccounts: countInt(f.shared_device_accounts),
        sharedIpAccounts: countInt(f.shared_ip_accounts),
        openAbuseFlags: countInt(f.open_abuse_flags),
        riskLevel,
      };
    }
    return map;
  } catch {
    return null;
  }
}

/** Null: could not be read, or not installed yet. Never a zero the club would believe. */
export async function readPromoPayoutForecast(clubId: string): Promise<PromoPayoutForecast | null> {
  if (!clubId) return null;
  try {
    const resolved = isUuidString(clubId) ? clubId : await resolveClubUUID(clubId);
    if (!isUuidString(resolved)) return null;
    const { data, error } = await supabase.rpc('fn_ca_promo_payout_forecast', {
      p_club_id: resolved,
    });
    if (error || !data || typeof data !== 'object' || Array.isArray(data)) return null;
    const res = data as Record<string, unknown>;
    if (
      res.ok !== true ||
      typeof res.payout_opens_at !== 'string' ||
      !Number.isFinite(Date.parse(res.payout_opens_at)) ||
      !Array.isArray(res.players)
    )
      return null;
    const couldAsk: PromoForecastPlayer[] = [];
    for (const raw of res.players) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const r = raw as Record<string, unknown>;
      if (typeof r.player_id !== 'string' || r.asked === true) continue;
      couldAsk.push({
        playerId: r.player_id,
        playerName: typeof r.player_name === 'string' && r.player_name ? r.player_name : 'Player',
        amount: money(r.amount),
        feesPaid: money(r.fees_paid),
        canAskFrom:
          typeof r.can_ask_from === 'string' && Number.isFinite(Date.parse(r.can_ask_from))
            ? r.can_ask_from
            : null,
      });
    }
    return {
      payoutOpensAt: res.payout_opens_at,
      askedCount: countInt(res.asked_count),
      askedTotal: money(res.asked_total),
      couldCount: countInt(res.could_count),
      couldTotal: money(res.could_total),
      blockedCount: countInt(res.blocked_count),
      blockedTotal: money(res.blocked_total),
      feesPaid: money(res.fees_paid),
      couldAsk,
    };
  } catch {
    return null;
  }
}

/** Every pending promo cashout waiting for its payout day. Null: could not be read. */
export async function readPromoCashoutsDue(clubId: string): Promise<PromoCashoutsDue | null> {
  if (!clubId) return null;
  try {
    const resolved = isUuidString(clubId) ? clubId : await resolveClubUUID(clubId);
    if (!isUuidString(resolved)) return null;
    const { data, error } = await supabase.rpc('fn_ca_promo_cashouts_due', {
      p_club_id: resolved,
    });
    if (error || !data || typeof data !== 'object' || Array.isArray(data)) return null;
    const res = data as Record<string, unknown>;
    if (res.ok !== true || !Array.isArray(res.requests)) return null;
    const requests: PromoCashoutDue[] = [];
    for (const raw of res.requests) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const r = raw as Record<string, unknown>;
      if (typeof r.cashout_id !== 'string' || typeof r.payout_opens_at !== 'string') continue;
      if (!Number.isFinite(Date.parse(r.payout_opens_at))) continue;
      const signals = Array.isArray(r.linked_signals) ? r.linked_signals.map(String) : [];
      requests.push({
        cashoutId: r.cashout_id,
        playerId: typeof r.player_id === 'string' ? r.player_id : '',
        playerName: typeof r.player_name === 'string' && r.player_name ? r.player_name : 'Player',
        amount: money(r.amount),
        payoutOpensAt: r.payout_opens_at,
        // A shared internet address alone never links two people.
        linkedAccounts: signals.some((x) => x !== 'shared_claim_ip'),
        sharedAddressOnly: signals.length > 0 && signals.every((x) => x === 'shared_claim_ip'),
      });
    }
    return { count: countInt(res.count), total: money(res.total), requests };
  } catch {
    return null;
  }
}

/** Who the promo chips reached and who of them deposits. Null when it cannot be read. */
export interface PromoWhoDeposits {
  depositors: { players: number; given: number; fees: number };
  freePlayers: { players: number; given: number; fees: number; neverPlayed: number };
  /** By the first promo each player ever got, for players who joined in the window. */
  firstPromos: { bucket: PromoRoiBucketKey; players: number; depositors: number }[];
  sharedBrowsers: {
    given: number;
    players: { userId: string; name: string; clubId: string | null }[];
  }[];
}

type Row = Record<string, unknown>;
const rowsOf = (raw: unknown): Row[] =>
  Array.isArray(raw) ? raw.filter((r): r is Row => !!r && typeof r === 'object') : [];

export async function readPromoWhoDeposits(
  scopeType: 'club' | 'union',
  scopeId: string,
  days = 30
): Promise<PromoWhoDeposits | null> {
  try {
    const resolved =
      scopeType === 'club' && !isUuidString(scopeId) ? await resolveClubUUID(scopeId) : scopeId;
    if (!isUuidString(resolved)) return null;
    const { data, error } = await supabase.rpc('fn_ca_promo_who_deposits', {
      p_scope_type: scopeType,
      p_scope_id: resolved,
      p_days: days,
    });
    const res = data as Row | null;
    if (error || !res || res.ok !== true || !res.depositors || !res.free_players) return null;
    const paid = res.depositors as Row;
    const free = res.free_players as Row;
    return {
      depositors: {
        players: countInt(paid.players),
        given: money(paid.given),
        fees: money(paid.fees),
      },
      freePlayers: {
        players: countInt(free.players),
        given: money(free.given),
        fees: money(free.fees),
        neverPlayed: countInt(free.never_played),
      },
      firstPromos: rowsOf(res.first_promos)
        .filter((r) => PROMO_PRESET_KEYS.some((k) => k.key === r.bucket))
        .map((r) => ({
          bucket: r.bucket as PromoRoiBucketKey,
          players: countInt(r.players),
          depositors: countInt(r.depositors),
        })),
      sharedBrowsers: rowsOf(res.shared_browsers).map((r) => ({
        given: money(r.given),
        players: rowsOf(r.players).map((u) => ({
          userId: String(u.user_id),
          name: typeof u.name === 'string' && u.name ? u.name : 'Unknown Player',
          clubId: typeof u.club_id === 'string' ? u.club_id : null,
        })),
      })),
    };
  } catch {
    return null;
  }
}

export async function readPromoRoiSummary(
  scopeType: 'club' | 'union',
  scopeId: string,
  days = 30
): Promise<PromoRoiSummary | null> {
  if (!scopeId) return null;
  try {
    const resolved =
      scopeType === 'club' && !isUuidString(scopeId) ? await resolveClubUUID(scopeId) : scopeId;
    if (!isUuidString(resolved)) return null;
    const { data, error } = await supabase.rpc('fn_ca_promo_roi_summary', {
      p_scope_type: scopeType,
      p_scope_id: resolved,
      p_days: days,
    });
    if (error || !data || typeof data !== 'object' || Array.isArray(data)) return null;
    const res = data as Record<string, unknown>;
    if (res.ok !== true || !Array.isArray(res.buckets)) return null;

    const validBuckets = new Set<string>([
      'freeroll',
      'leaderboard',
      'wheel_arcade',
      'promo_ticket',
      'club_union_promo',
      'agent_promo',
    ]);
    const buckets: PromoRoiBucketRow[] = [];
    for (const raw of res.buckets) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const b = raw as Record<string, unknown>;
      if (typeof b.bucket !== 'string' || !validBuckets.has(b.bucket)) continue;
      buckets.push({
        bucket: b.bucket as PromoRoiBucketKey,
        granted: money(b.granted),
        openLocked: money(b.open_locked),
        unlocked: money(b.unlocked),
        expiredReclaimed: money(b.expired_reclaimed),
        spent: money(b.spent),
        estimatedFeeTarget: money(b.estimated_fee_target),
        humanPlayers: countInt(b.human_players),
      });
    }
    return {
      scopeType: res.scope_type === 'union' ? 'union' : 'club',
      scopeId: typeof res.scope_id === 'string' ? res.scope_id : resolved,
      days: countInt(res.days) || days,
      buckets,
      totalGranted: money(res.total_granted),
      totalCashoutsApproved: money(res.total_cashouts_approved),
      netCashoutRatio: Math.max(0, finiteNumber(res.net_cashout_ratio, 0)),
      outcome:
        res.promo_players === undefined || res.promo_players === null
          ? null
          : {
              promoPlayers: countInt(res.promo_players),
              feesPaid: money(res.fees_paid),
              returnedToFund: money(res.returned_to_fund),
              promoCashedOut: money(res.promo_cashed_out),
              becameDepositors: countInt(res.became_depositors),
            },
    };
  } catch {
    return null;
  }
}

export async function readPromoAuditExport(
  scopeType: 'club' | 'union',
  scopeId: string,
  days = 30
): Promise<PromoAuditExportPayload | null> {
  if (!scopeId) return null;
  try {
    const resolved =
      scopeType === 'club' && !isUuidString(scopeId) ? await resolveClubUUID(scopeId) : scopeId;
    if (!isUuidString(resolved)) return null;
    const { data, error } = await supabase.rpc('fn_ca_promo_audit_export', {
      p_scope_type: scopeType,
      p_scope_id: resolved,
      p_days: days,
    });
    if (error || !data || typeof data !== 'object' || Array.isArray(data)) return null;
    const res = data as Record<string, unknown>;
    if (res.ok !== true) return null;
    return {
      scopeType: res.scope_type === 'union' ? 'union' : 'club',
      scopeId: typeof res.scope_id === 'string' ? res.scope_id : resolved,
      days: countInt(res.days) || days,
      generatedAt:
        typeof res.generated_at === 'string' ? res.generated_at : new Date().toISOString(),
      promoGrants: Array.isArray(res.promo_grants)
        ? (res.promo_grants as Array<Record<string, unknown>>)
        : [],
      cashoutRequests: Array.isArray(res.cashout_requests)
        ? (res.cashout_requests as Array<Record<string, unknown>>)
        : [],
      settingsAudit: Array.isArray(res.settings_audit)
        ? (res.settings_audit as Array<Record<string, unknown>>)
        : [],
    };
  } catch {
    return null;
  }
}

/** Escape a single CSV cell per RFC-4180 and neutralize spreadsheet formula prefixes. */
function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/** Format the structured promo + cashout + settings audit payload into a single CSV document. */
export function formatAuditExportCsv(payload: PromoAuditExportPayload): string {
  const lines: string[] = [];
  const header = [
    'section',
    'record_id',
    'timestamp',
    'club_or_scope',
    'user_or_actor',
    'category_or_key',
    'status_or_reason',
    'amount',
    'remaining_or_old',
    'target_or_new',
    'reference',
  ];
  lines.push(header.join(','));

  for (const g of payload.promoGrants) {
    lines.push(
      [
        'promo_grant',
        g.id,
        g.granted_at,
        g.club_name ?? g.club_id,
        g.username ?? g.user_id,
        g.source_kind,
        g.close_reason ?? (g.closed_at ? 'closed' : 'open'),
        g.amount,
        g.remaining,
        g.fee_target,
        g.source_ref,
      ]
        .map(csvCell)
        .join(',')
    );
  }

  for (const c of payload.cashoutRequests) {
    lines.push(
      [
        'cashout_request',
        c.id,
        c.created_at,
        c.club_name ?? c.club_id,
        c.player_username ?? c.player_id,
        'cashout',
        c.status,
        c.amount,
        c.completed_at ?? '',
        c.cancelled_at ?? '',
        c.agent_id,
      ]
        .map(csvCell)
        .join(',')
    );
  }

  for (const a of payload.settingsAudit) {
    lines.push(
      [
        'settings_audit',
        a.id,
        a.created_at,
        `${String(a.scope_type ?? '')}:${String(a.scope_id ?? '')}`,
        a.actor_name ?? a.actor_id,
        a.setting_key,
        'updated',
        '',
        a.old_value,
        a.new_value,
        '',
      ]
        .map(csvCell)
        .join(',')
    );
  }

  return lines.join('\n') + '\n';
}

export function triggerCsvDownload(csv: string, filename: string): void {
  downloadCsv(filename, csv);
}

function parsePresetsPayload(
  data: unknown,
  fallbackScopeType: 'club' | 'union',
  fallbackScopeId: string
): PromoCampaignPresetsSnapshot | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const res = data as Record<string, unknown>;
  if (
    res.ok !== true ||
    !res.presets ||
    typeof res.presets !== 'object' ||
    Array.isArray(res.presets)
  ) {
    return null;
  }
  const presets: Record<string, PromoCampaignPreset> = {};
  for (const [key, raw] of Object.entries(res.presets as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const p = raw as Record<string, unknown>;
    const src =
      p.source === 'club' ||
      p.source === 'union' ||
      p.source === 'union_default' ||
      p.source === 'standard_default'
        ? p.source
        : 'standard_default';
    presets[key] = {
      profitMultiplier: finiteNumber(p.profit_multiplier, 2),
      principalMultiplier: finiteNumber(p.principal_multiplier, 4),
      expiryDays: p.expiry_days == null ? null : countInt(p.expiry_days) || null,
      source: src,
    };
  }
  return {
    scopeType: res.scope_type === 'union' ? 'union' : fallbackScopeType,
    scopeId: typeof res.scope_id === 'string' ? res.scope_id : fallbackScopeId,
    presets,
    canEdit: res.can_edit === true,
  };
}

export async function readPromoCampaignPresets(
  scopeType: 'club' | 'union',
  scopeId: string
): Promise<PromoCampaignPresetsSnapshot | null> {
  if (!scopeId) return null;
  try {
    const resolved =
      scopeType === 'club' && !isUuidString(scopeId) ? await resolveClubUUID(scopeId) : scopeId;
    if (!isUuidString(resolved)) return null;
    const { data, error } = await supabase.rpc('fn_ca_promo_campaign_presets', {
      p_scope_type: scopeType,
      p_scope_id: resolved,
    });
    if (error) return null;
    return parsePresetsPayload(data, scopeType, resolved);
  } catch {
    return null;
  }
}

export async function savePromoCampaignPreset(
  scopeType: 'club' | 'union',
  scopeId: string,
  presetKey: string,
  profitMultiplier: number,
  principalMultiplier: number,
  expiryDays: number | null = null
): Promise<
  | { ok: true; snapshot: PromoCampaignPresetsSnapshot }
  | { ok: false; reason: string; error: string }
> {
  try {
    const resolved =
      scopeType === 'club' && !isUuidString(scopeId) ? await resolveClubUUID(scopeId) : scopeId;
    if (!isUuidString(resolved)) {
      return { ok: false, reason: 'invalid_scope', error: promoPresetRefusalText('invalid_scope') };
    }
    const { data, error } = await supabase.rpc('fn_set_promo_campaign_preset', {
      p_scope_type: scopeType,
      p_scope_id: resolved,
      p_preset_key: presetKey,
      p_profit_multiplier: profitMultiplier,
      p_principal_multiplier: principalMultiplier,
      p_expiry_days: expiryDays,
    });
    const res = (data ?? {}) as Record<string, unknown>;
    if (error || res.ok !== true) {
      const reason = error ? '' : String(res.reason ?? '');
      return { ok: false, reason, error: promoPresetRefusalText(reason) };
    }
    const parsed = parsePresetsPayload(res, scopeType, resolved);
    if (!parsed) {
      return { ok: false, reason: '', error: promoPresetRefusalText('') };
    }
    return { ok: true, snapshot: parsed };
  } catch {
    return { ok: false, reason: '', error: promoPresetRefusalText('') };
  }
}
