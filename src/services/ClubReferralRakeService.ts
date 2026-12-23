/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  CLUB REFERRAL RAKE SERVICE — 20% Referral Rake, Monday Auto-Payout,
 *  Downline Rakeback Split (0%–50%), 4-Referral Agent Goal (40%), & Verification
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Migrations:
 *   - supabase/migrations/20261221200800_club_referral_rake_20pct_tracking_and_claim.sql
 *   - supabase/migrations/20261222191200_club_referral_rake_monday_auto_downline_rb_and_agent_goal.sql
 */

import { supabase } from '../lib/supabase';
import { masterBus } from '../core/MasterBus';
import { reportError } from '../utils/errorReporter';

export const CLUB_REFERRAL_RAKE_RATE_PCT = 20;
export const CLUB_REFERRAL_AGENT_GOAL_TARGET = 4;
export const CLUB_REFERRAL_AGENT_GOAL_RATE_PCT = 40;
export const CLUB_REFERRAL_MAX_DOWNLINE_SHARE_PCT = 50;

export interface ClubReferralRakeEntry {
  userId: string;
  username: string;
  joinedAt: string | null;
  cashRake: number;
  tournamentFees: number;
  totalRake: number;
  earned20Pct: number;
  unsettled20Pct: number;
  /** 0..50 (% of the referrer's 20% share given to this downline player as rakeback). */
  downlineSharePct: number;
  /** Effective % of gross rake going to the downline player (0..10%). */
  downlineEffectivePct: number;
  phoneVerified: boolean;
  emailVerified: boolean;
  fullyVerified: boolean;
}

export interface ClubReferralRakeClaimRecord {
  id: string;
  amount: number;
  createdAt: string;
}

export interface ClubReferralAgentRequest {
  id: string;
  status: 'pending' | 'approved' | 'declined';
  requestedCommissionRate: number;
  referralCountAtRequest: number;
  createdAt: string;
  reviewedAt: string | null;
  reviewNote: string | null;
}

export interface ClubReferralRakeSummary {
  clubId: string;
  ratePct: number;
  isAgent: boolean;
  isDiamondClub: boolean;
  eligible: boolean;
  referrerPhoneVerified: boolean;
  referrerEmailVerified: boolean;
  referrerFullyVerified: boolean;
  totalReferrals: number;
  verifiedReferrals: number;
  agentGoalTarget: number;
  agentGoalRatePct: number;
  agentGoalProgress: number;
  agentGoalReached: boolean;
  agentRequest: ClubReferralAgentRequest | null;
  autoPayoutSchedule: string;
  totalCashRake: number;
  totalTournamentFees: number;
  totalRake: number;
  totalEarned: number;
  totalClaimed: number;
  pendingUnverifiedAmount: number;
  claimableAmount: number;
  referrerClaimableAmount: number;
  downlineClaimableAmount: number;
  referrals: ClubReferralRakeEntry[];
  recentClaims: ClubReferralRakeClaimRecord[];
}

export interface ClaimClubReferralRakeResult {
  success: boolean;
  claimId?: string;
  amount?: number;
  grossSettled?: number;
  downlinePaid?: number;
  newBalance?: number;
  totalEarned?: number;
  totalClaimed?: number;
  claimableAmount?: number;
  code?: string;
  error?: string;
}

export interface SetDownlineRakebackResult {
  success: boolean;
  downlineSharePct?: number;
  downlineEffectivePct?: number;
  code?: string;
  error?: string;
}

export interface RequestAgentUpgradeResult {
  success: boolean;
  alreadyPending?: boolean;
  requestId?: string;
  status?: 'pending' | 'approved' | 'declined';
  requestedCommissionRate?: number;
  code?: string;
  error?: string;
}

function toNumber(value: unknown): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : 0;
}

export async function getClubReferralRakeSummary(
  clubId: string
): Promise<ClubReferralRakeSummary | null> {
  try {
    const { data, error } = await supabase.rpc('fn_club_referral_rake_summary', {
      p_club_id: clubId,
    });
    if (error) {
      reportError(error, 'ClubReferralRakeService.summary_rpc_error');
      return null;
    }
    if (!data || typeof data !== 'object' || !(data as { success?: boolean }).success) {
      return null;
    }

    const raw = data as Record<string, unknown>;
    const rawReferrals = Array.isArray(raw.referrals) ? raw.referrals : [];
    const rawClaims = Array.isArray(raw.recent_claims) ? raw.recent_claims : [];
    const rawReq =
      raw.agent_request && typeof raw.agent_request === 'object'
        ? (raw.agent_request as Record<string, unknown>)
        : null;

    const totalReferrals = Math.trunc(toNumber(raw.total_referrals));
    const agentGoalTarget =
      Math.trunc(toNumber(raw.agent_goal_target)) || CLUB_REFERRAL_AGENT_GOAL_TARGET;

    return {
      clubId: String(raw.club_id ?? clubId),
      ratePct: toNumber(raw.rate_pct) || CLUB_REFERRAL_RAKE_RATE_PCT,
      isAgent: Boolean(raw.is_agent),
      isDiamondClub: Boolean(raw.is_diamond_club),
      eligible: Boolean(raw.eligible),
      referrerPhoneVerified:
        raw.referrer_phone_verified === undefined ? true : Boolean(raw.referrer_phone_verified),
      referrerEmailVerified:
        raw.referrer_email_verified === undefined ? true : Boolean(raw.referrer_email_verified),
      referrerFullyVerified:
        raw.referrer_fully_verified === undefined ? true : Boolean(raw.referrer_fully_verified),
      totalReferrals,
      verifiedReferrals: Math.trunc(toNumber(raw.verified_referrals)),
      agentGoalTarget,
      agentGoalRatePct:
        Math.trunc(toNumber(raw.agent_goal_rate_pct)) || CLUB_REFERRAL_AGENT_GOAL_RATE_PCT,
      agentGoalProgress: Math.min(
        Math.trunc(toNumber(raw.agent_goal_progress ?? totalReferrals)),
        agentGoalTarget
      ),
      agentGoalReached:
        raw.agent_goal_reached === undefined
          ? totalReferrals >= agentGoalTarget
          : Boolean(raw.agent_goal_reached),
      agentRequest: rawReq
        ? {
            id: String(rawReq.id ?? ''),
            status: (rawReq.status as 'pending' | 'approved' | 'declined') || 'pending',
            requestedCommissionRate: toNumber(rawReq.requested_commission_rate) || 0.4,
            referralCountAtRequest: Math.trunc(toNumber(rawReq.referral_count_at_request)),
            createdAt: String(rawReq.created_at ?? ''),
            reviewedAt: typeof rawReq.reviewed_at === 'string' ? rawReq.reviewed_at : null,
            reviewNote: typeof rawReq.review_note === 'string' ? rawReq.review_note : null,
          }
        : null,
      autoPayoutSchedule:
        typeof raw.auto_payout_schedule === 'string'
          ? raw.auto_payout_schedule
          : 'Every Monday Morning',
      totalCashRake: toNumber(raw.total_cash_rake),
      totalTournamentFees: toNumber(raw.total_tournament_fees),
      totalRake: toNumber(raw.total_rake),
      totalEarned: toNumber(raw.total_earned),
      totalClaimed: toNumber(raw.total_claimed),
      pendingUnverifiedAmount: toNumber(raw.pending_unverified_amount),
      claimableAmount: toNumber(raw.claimable_amount),
      referrerClaimableAmount: toNumber(raw.referrer_claimable_amount ?? raw.claimable_amount),
      downlineClaimableAmount: toNumber(raw.downline_claimable_amount),
      referrals: rawReferrals.map((entry: Record<string, unknown>) => ({
        userId: String(entry.user_id ?? ''),
        username: String(entry.username ?? 'Player'),
        joinedAt: typeof entry.joined_at === 'string' ? entry.joined_at : null,
        cashRake: toNumber(entry.cash_rake),
        tournamentFees: toNumber(entry.tournament_fees),
        totalRake: toNumber(entry.total_rake),
        earned20Pct: toNumber(entry.earned_20pct),
        unsettled20Pct: toNumber(entry.unsettled_20pct),
        downlineSharePct: toNumber(entry.downline_share_pct),
        downlineEffectivePct: toNumber(entry.downline_effective_pct),
        phoneVerified: entry.phone_verified === undefined ? true : Boolean(entry.phone_verified),
        emailVerified: entry.email_verified === undefined ? true : Boolean(entry.email_verified),
        fullyVerified: entry.fully_verified === undefined ? true : Boolean(entry.fully_verified),
      })),
      recentClaims: rawClaims.map((claim: Record<string, unknown>) => ({
        id: String(claim.id ?? ''),
        amount: toNumber(claim.amount),
        createdAt: String(claim.created_at ?? ''),
      })),
    };
  } catch (err) {
    reportError(err, 'ClubReferralRakeService.summary_exception');
    return null;
  }
}

export async function claimClubReferralRake(clubId: string): Promise<ClaimClubReferralRakeResult> {
  try {
    const { data, error } = await supabase.rpc('fn_claim_club_referral_rake', {
      p_club_id: clubId,
    });
    if (error) {
      reportError(error, 'ClubReferralRakeService.claim_rpc_error');
      return { success: false, error: error.message || 'Could not add referral rake to balance.' };
    }
    const raw = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    if (!raw.success) {
      return {
        success: false,
        code: typeof raw.code === 'string' ? raw.code : undefined,
        error:
          typeof raw.error === 'string' ? raw.error : 'Could not add referral rake to balance.',
      };
    }

    const amount = toNumber(raw.amount);
    masterBus.emit('BALANCE_UPDATED', { source: 'club_referral_rake_claim', clubId });

    return {
      success: true,
      claimId: typeof raw.claim_id === 'string' ? raw.claim_id : undefined,
      amount,
      grossSettled: toNumber(raw.gross_settled ?? raw.amount),
      downlinePaid: toNumber(raw.downline_paid),
      newBalance: toNumber(raw.new_balance),
      totalEarned: toNumber(raw.total_earned),
      totalClaimed: toNumber(raw.total_claimed),
      claimableAmount: toNumber(raw.claimable_amount),
    };
  } catch (err: unknown) {
    reportError(err, 'ClubReferralRakeService.claim_exception');
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Could not add referral rake to balance.',
    };
  }
}

export async function setClubReferralDownlineRakeback(
  clubId: string,
  refereeId: string,
  sharePct: number
): Promise<SetDownlineRakebackResult> {
  try {
    const clamped = Math.max(0, Math.min(CLUB_REFERRAL_MAX_DOWNLINE_SHARE_PCT, sharePct));
    const { data, error } = await supabase.rpc('fn_set_club_referral_downline_rakeback', {
      p_club_id: clubId,
      p_referee_id: refereeId,
      p_share_pct: clamped,
    });
    if (error) {
      reportError(error, 'ClubReferralRakeService.set_split_rpc_error');
      return { success: false, error: error.message || 'Could not save downline rakeback split.' };
    }
    const raw = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    if (!raw.success) {
      return {
        success: false,
        code: typeof raw.code === 'string' ? raw.code : undefined,
        error:
          typeof raw.error === 'string' ? raw.error : 'Could not save downline rakeback split.',
      };
    }
    return {
      success: true,
      downlineSharePct: toNumber(raw.downline_share_pct),
      downlineEffectivePct: toNumber(raw.downline_effective_pct),
    };
  } catch (err: unknown) {
    reportError(err, 'ClubReferralRakeService.set_split_exception');
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Could not save downline rakeback split.',
    };
  }
}

export async function requestClubAgentFromReferrals(
  clubId: string
): Promise<RequestAgentUpgradeResult> {
  try {
    const { data, error } = await supabase.rpc('fn_request_club_agent_from_referrals', {
      p_club_id: clubId,
    });
    if (error) {
      reportError(error, 'ClubReferralRakeService.request_agent_rpc_error');
      return { success: false, error: error.message || 'Could not submit Agent request.' };
    }
    const raw = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    if (!raw.success) {
      return {
        success: false,
        code: typeof raw.code === 'string' ? raw.code : undefined,
        error: typeof raw.error === 'string' ? raw.error : 'Could not submit Agent request.',
      };
    }
    return {
      success: true,
      alreadyPending: Boolean(raw.already_pending),
      requestId: typeof raw.request_id === 'string' ? raw.request_id : undefined,
      status: (raw.status as 'pending' | 'approved' | 'declined') || 'pending',
      requestedCommissionRate: toNumber(raw.requested_commission_rate) || 0.4,
    };
  } catch (err: unknown) {
    reportError(err, 'ClubReferralRakeService.request_agent_exception');
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Could not submit Agent request.',
    };
  }
}

/**
 * Triggers deduplicated upline phone-verification reminders for any referred
 * player in this club who hasn't verified their phone number yet (covers both
 * the 20% club referral rakeback and the 10-chip Midway referral bonus).
 */
export async function checkClubReferralUnverified(clubId: string): Promise<void> {
  try {
    const { error } = await supabase.rpc('fn_club_referral_check_unverified', {
      p_club_id: clubId,
    });
    if (error) {
      reportError(error, 'ClubReferralRakeService.check_unverified_rpc_error');
    }
  } catch (err) {
    reportError(err, 'ClubReferralRakeService.check_unverified_exception');
  }
}
