/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  CLUB REFERRAL RAKE SERVICE — 20% Referral Rake, Monday Auto-Payout,
 *  Downline Rakeback Split (0%–50%), Default Preset, Anti-Bait-and-Switch,
 *  4-Verified-Referral Agent Goal (40%) + Owner Approval, & Verification Parity
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Migrations:
 *   - supabase/migrations/20261221200800_club_referral_rake_20pct_tracking_and_claim.sql
 *   - supabase/migrations/20261222191200_club_referral_rake_monday_auto_downline_rb_and_agent_goal.sql
 *   - supabase/migrations/20261223045000_club_referral_rake_v3_owner_approval_protection_and_parity.sql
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
  sharedPhoneBlocked?: boolean;
  canNudge?: boolean;
}

export interface ClubReferralRakeClaimRecord {
  id: string;
  amount: number;
  createdAt: string;
}

export interface ClubReferralPayoutRecord {
  id: string;
  payoutMode: 'monday_auto' | 'manual_claim' | 'pre_promotion' | 'split_reduction';
  refereeUsername: string;
  gross20PctAmount: number;
  referrerAmount: number;
  refereeAmount: number;
  downlineSharePct: number;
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
  /** The owner is the house: no referral rake from their own club (Dan, 2026-12-24). */
  isClubOwner?: boolean;
  isOwnerOrAdmin?: boolean;
  isDiamondClub: boolean;
  eligible: boolean;
  referrerPhoneVerified: boolean;
  referrerEmailVerified: boolean;
  referrerFullyVerified: boolean;
  defaultDownlineSharePct?: number;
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
  recentPayouts?: ClubReferralPayoutRecord[];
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
  settledPrior?: boolean;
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

export interface OwnerPendingAgentRequest {
  id: string;
  userId: string;
  playerName: string;
  referralCountAtRequest: number;
  requestedCommissionRate: number;
  status: string;
  createdAt: string;
}

export interface OwnerUpcomingPayoutRow {
  referrerId: string;
  referrerUsername: string;
  grossReady: number;
  referrerNet: number;
  downlineTotal: number;
  heldUnverified: number;
}

/** A player with 4+ verified referrals who is not an agent yet, asked or not. */
export interface OwnerFourPlusPlayer {
  userId: string;
  playerName: string;
  total: number;
  verified: number;
  /** Played a raked cash hand or sat down in a tournament. */
  played: number;
  sharedDevice: number;
  sharedIp: number;
  hasPendingRequest: boolean;
}

export interface OwnerSignupPromoSummary {
  decemberSignups: number;
  phoneVerified: number;
  freeChipsPaid: number;
  freeChipsOwed: number;
  vipDollarSignups: number;
}

export interface ClubReferralOwnerOverview {
  clubId: string;
  clubTreasury: number;
  upcomingMondayLiability: number;
  treasuryShortfall: number;
  unverifiedHeldTotal: number;
  totalPaidToDate: number;
  pendingRequests: OwnerPendingAgentRequest[];
  fourPlusPlayers: OwnerFourPlusPlayer[];
  promoSummary: OwnerSignupPromoSummary | null;
  upcomingPayouts: OwnerUpcomingPayoutRow[];
}

export interface ReviewAgentRequestResult {
  success: boolean;
  status?: 'approved' | 'declined';
  agentId?: string;
  attachedPlayers?: number;
  prePromotionSettled?: boolean;
  prePromotionAmount?: number;
  code?: string;
  error?: string;
}

export interface MyDownlineRakebackInfo {
  hasReferrer: boolean;
  canAttachMissedCode: boolean;
  referrerUsername?: string;
  downlineSharePct: number;
  downlineEffectivePct: number;
  phoneVerified: boolean;
  emailVerified: boolean;
  fullyVerified: boolean;
  pendingAmount: number;
  totalReceived: number;
  recentPayouts: Array<{
    id: string;
    payoutMode: string;
    amount: number;
    downlineSharePct: number;
    createdAt: string;
  }>;
}

export interface SimpleReferralActionResult {
  success: boolean;
  referrerUsername?: string;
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
    const rawPayouts = Array.isArray(raw.recent_payouts) ? raw.recent_payouts : [];
    const rawReq =
      raw.agent_request && typeof raw.agent_request === 'object'
        ? (raw.agent_request as Record<string, unknown>)
        : null;

    const totalReferrals = Math.trunc(toNumber(raw.total_referrals));
    const verifiedReferrals = Math.trunc(toNumber(raw.verified_referrals));
    const agentGoalTarget =
      Math.trunc(toNumber(raw.agent_goal_target)) || CLUB_REFERRAL_AGENT_GOAL_TARGET;

    return {
      clubId: String(raw.club_id ?? clubId),
      ratePct: toNumber(raw.rate_pct) || CLUB_REFERRAL_RAKE_RATE_PCT,
      isAgent: Boolean(raw.is_agent),
      isClubOwner: Boolean(raw.is_club_owner),
      isOwnerOrAdmin: Boolean(raw.is_owner_or_admin),
      isDiamondClub: Boolean(raw.is_diamond_club),
      eligible: Boolean(raw.eligible),
      referrerPhoneVerified:
        raw.referrer_phone_verified === undefined ? true : Boolean(raw.referrer_phone_verified),
      referrerEmailVerified:
        raw.referrer_email_verified === undefined ? true : Boolean(raw.referrer_email_verified),
      referrerFullyVerified:
        raw.referrer_fully_verified === undefined ? true : Boolean(raw.referrer_fully_verified),
      defaultDownlineSharePct: toNumber(raw.default_downline_share_pct),
      totalReferrals,
      verifiedReferrals,
      agentGoalTarget,
      agentGoalRatePct:
        Math.trunc(toNumber(raw.agent_goal_rate_pct)) || CLUB_REFERRAL_AGENT_GOAL_RATE_PCT,
      agentGoalProgress: Math.min(
        Math.trunc(toNumber(raw.agent_goal_progress ?? verifiedReferrals)),
        agentGoalTarget
      ),
      agentGoalReached:
        raw.agent_goal_reached === undefined
          ? verifiedReferrals >= agentGoalTarget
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
        sharedPhoneBlocked: Boolean(entry.shared_phone_blocked),
        canNudge: Boolean(entry.can_nudge),
      })),
      recentClaims: rawClaims.map((claim: Record<string, unknown>) => ({
        id: String(claim.id ?? ''),
        amount: toNumber(claim.amount),
        createdAt: String(claim.created_at ?? ''),
      })),
      recentPayouts: rawPayouts.map((p: Record<string, unknown>) => ({
        id: String(p.id ?? ''),
        payoutMode: (p.payout_mode as ClubReferralPayoutRecord['payoutMode']) || 'manual_claim',
        refereeUsername: String(p.referee_username ?? 'Player'),
        gross20PctAmount: toNumber(p.gross_20pct_amount),
        referrerAmount: toNumber(p.referrer_amount),
        refereeAmount: toNumber(p.referee_amount),
        downlineSharePct: toNumber(p.downline_share_pct),
        createdAt: String(p.created_at ?? ''),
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
    if (raw.settled_prior) {
      masterBus.emit('BALANCE_UPDATED', { source: 'club_referral_split_reduction', clubId });
    }
    return {
      success: true,
      downlineSharePct: toNumber(raw.downline_share_pct),
      downlineEffectivePct: toNumber(raw.downline_effective_pct),
      settledPrior: Boolean(raw.settled_prior),
    };
  } catch (err: unknown) {
    reportError(err, 'ClubReferralRakeService.set_split_exception');
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Could not save downline rakeback split.',
    };
  }
}

export async function setClubReferralDefaultDownlineRakeback(
  clubId: string,
  sharePct: number
): Promise<SetDownlineRakebackResult> {
  try {
    const clamped = Math.max(0, Math.min(CLUB_REFERRAL_MAX_DOWNLINE_SHARE_PCT, sharePct));
    const { data, error } = await supabase.rpc('fn_set_club_referral_default_downline_rakeback', {
      p_club_id: clubId,
      p_share_pct: clamped,
    });
    if (error) {
      reportError(error, 'ClubReferralRakeService.set_default_split_rpc_error');
      return { success: false, error: error.message || 'Could not save default rakeback split.' };
    }
    const raw = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    if (!raw.success) {
      return {
        success: false,
        code: typeof raw.code === 'string' ? raw.code : undefined,
        error: typeof raw.error === 'string' ? raw.error : 'Could not save default rakeback split.',
      };
    }
    return {
      success: true,
      downlineSharePct: toNumber(raw.default_downline_share_pct),
      downlineEffectivePct: toNumber(raw.default_downline_effective_pct),
    };
  } catch (err: unknown) {
    reportError(err, 'ClubReferralRakeService.set_default_split_exception');
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Could not save default rakeback split.',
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

export async function getClubReferralOwnerOverview(
  clubId: string
): Promise<ClubReferralOwnerOverview | null> {
  try {
    const { data, error } = await supabase.rpc('fn_club_referral_owner_overview', {
      p_club_id: clubId,
    });
    if (error) {
      reportError(error, 'ClubReferralRakeService.owner_overview_rpc_error');
      return null;
    }
    if (!data || typeof data !== 'object' || !(data as { success?: boolean }).success) {
      return null;
    }
    const raw = data as Record<string, unknown>;
    const rawReqs = Array.isArray(raw.pending_requests) ? raw.pending_requests : [];
    const rawUpcoming = Array.isArray(raw.upcoming_payouts) ? raw.upcoming_payouts : [];
    const rawFourPlus = Array.isArray(raw.four_plus_players) ? raw.four_plus_players : [];
    const promo =
      typeof raw.promo_summary === 'object' && raw.promo_summary !== null
        ? (raw.promo_summary as Record<string, unknown>)
        : null;
    return {
      clubId: String(raw.club_id ?? clubId),
      clubTreasury: toNumber(raw.club_treasury),
      upcomingMondayLiability: toNumber(raw.upcoming_monday_liability),
      treasuryShortfall: toNumber(raw.treasury_shortfall),
      unverifiedHeldTotal: toNumber(raw.unverified_held_total),
      totalPaidToDate: toNumber(raw.total_paid_to_date),
      pendingRequests: rawReqs.map((r: Record<string, unknown>) => ({
        id: String(r.id ?? ''),
        userId: String(r.user_id ?? ''),
        playerName: String(r.username ?? 'Player'),
        referralCountAtRequest: Math.trunc(toNumber(r.referral_count_at_request)),
        requestedCommissionRate: toNumber(r.requested_commission_rate) || 0.4,
        status: String(r.status ?? 'pending'),
        createdAt: String(r.created_at ?? ''),
      })),
      fourPlusPlayers: rawFourPlus.map((r: Record<string, unknown>) => ({
        userId: String(r.user_id ?? ''),
        playerName: String(r.username ?? 'Player'),
        total: toNumber(r.total),
        verified: toNumber(r.verified),
        played: toNumber(r.played),
        sharedDevice: toNumber(r.shared_device),
        sharedIp: toNumber(r.shared_ip),
        hasPendingRequest: r.has_pending_request === true,
      })),
      promoSummary: promo && {
        decemberSignups: toNumber(promo.december_signups),
        phoneVerified: toNumber(promo.phone_verified),
        freeChipsPaid: toNumber(promo.free_chips_paid),
        freeChipsOwed: toNumber(promo.free_chips_owed),
        vipDollarSignups: toNumber(promo.vip_dollar_signups),
      },
      upcomingPayouts: rawUpcoming.map((u: Record<string, unknown>) => ({
        referrerId: String(u.referrer_id ?? ''),
        referrerUsername: String(u.referrer_username ?? 'Player'),
        grossReady: toNumber(u.gross_ready),
        referrerNet: toNumber(u.referrer_net),
        downlineTotal: toNumber(u.downline_total),
        heldUnverified: toNumber(u.held_unverified),
      })),
    };
  } catch (err) {
    reportError(err, 'ClubReferralRakeService.owner_overview_exception');
    return null;
  }
}

/** Approve a player as an Agent at the percentage the owner picked, asked or not. */
export async function approveReferralAgent(
  clubId: string,
  userId: string,
  commissionRate: number
): Promise<{ success: boolean; attachedPlayers: number; error?: string }> {
  try {
    const { data, error } = await supabase.rpc('fn_approve_referral_agent', {
      p_club_id: clubId,
      p_user_id: userId,
      p_commission_rate: commissionRate,
    });
    if (error) throw error;
    const raw = (data ?? {}) as Record<string, unknown>;
    return {
      success: raw.success === true,
      attachedPlayers: toNumber(raw.attached_players),
      error: typeof raw.error === 'string' ? raw.error : undefined,
    };
  } catch (err) {
    reportError(err, 'ClubReferralRakeService.approve_referral_agent');
    return {
      success: false,
      attachedPlayers: 0,
      error: 'Could Not Approve That Player. Try Again.',
    };
  }
}

/** Put a mis-tapped approval back, whole, inside 24 hours. */
export async function undoReferralAgent(
  clubId: string,
  userId: string
): Promise<{ success: boolean; movedBack: number; error?: string }> {
  try {
    const { data, error } = await supabase.rpc('fn_undo_referral_agent', {
      p_club_id: clubId,
      p_user_id: userId,
    });
    if (error) throw error;
    const raw = (data ?? {}) as Record<string, unknown>;
    return {
      success: raw.success === true,
      movedBack: toNumber(raw.moved_back),
      error: typeof raw.error === 'string' ? raw.error : undefined,
    };
  } catch (err) {
    reportError(err, 'ClubReferralRakeService.undo_referral_agent');
    return { success: false, movedBack: 0, error: 'Could Not Undo That Approval. Try Again.' };
  }
}

export interface GrowthPlayer {
  userId: string;
  name: string;
  /** Joined, or for a player who is owed chips, owed since. */
  since: string;
  phoneVerified: boolean;
  emailVerified: boolean;
  invitedBy: string | null;
}

export interface NewAgentProgress {
  userId: string;
  name: string;
  approvedAt: string;
  commissionRate: number;
  canUndo: boolean;
  players: number;
  activePlayers: number;
  rake: number;
  newSignups: number;
}

export interface ClubGrowthOverview {
  unverified: GrowthPlayer[];
  unverifiedCount: number;
  owed: GrowthPlayer[];
  funnel: { signedUp: number; verified: number; paid: number; played: number; cameBack: number };
  newAgents: NewAgentProgress[];
}

const rows = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? (value as Record<string, unknown>[]) : [];

const growthPlayer = (raw: Record<string, unknown>): GrowthPlayer => ({
  userId: String(raw.user_id ?? ''),
  name: String(raw.username ?? 'Player'),
  since: String(raw.owed_since ?? raw.joined_at ?? ''),
  phoneVerified: raw.phone_verified === undefined || raw.phone_verified === true,
  emailVerified: raw.email_verified === undefined || raw.email_verified === true,
  invitedBy: typeof raw.invited_by === 'string' ? raw.invited_by : null,
});

/** Null when it could not be read: the page then shows what it always did. */
export async function getClubGrowthOverview(clubId: string): Promise<ClubGrowthOverview | null> {
  try {
    const { data, error } = await supabase.rpc('fn_club_growth_overview', { p_club_id: clubId });
    if (error) throw error;
    const raw = (data ?? {}) as Record<string, unknown>;
    if (raw.success !== true) return null;
    const funnel = (raw.funnel ?? {}) as Record<string, unknown>;
    return {
      unverified: rows(raw.unverified).map(growthPlayer),
      unverifiedCount: toNumber(raw.unverified_count),
      owed: rows(raw.owed).map(growthPlayer),
      funnel: {
        signedUp: toNumber(funnel.signed_up),
        verified: toNumber(funnel.verified),
        paid: toNumber(funnel.paid),
        played: toNumber(funnel.played),
        cameBack: toNumber(funnel.came_back),
      },
      newAgents: rows(raw.new_agents).map((a) => ({
        userId: String(a.user_id ?? ''),
        name: String(a.username ?? 'Player'),
        approvedAt: String(a.approved_at ?? ''),
        commissionRate: toNumber(a.commission_rate),
        canUndo: a.can_undo === true,
        players: toNumber(a.players),
        activePlayers: toNumber(a.active_players),
        rake: toNumber(a.rake),
        newSignups: toNumber(a.new_signups),
      })),
    };
  } catch (err) {
    reportError(err, 'ClubReferralRakeService.growth_overview');
    return null;
  }
}

export async function reviewClubReferralAgentRequest(
  requestId: string,
  decision: 'approved' | 'declined',
  reviewNote?: string
): Promise<ReviewAgentRequestResult> {
  try {
    const { data, error } = await supabase.rpc('fn_review_club_referral_agent_request', {
      p_request_id: requestId,
      p_decision: decision,
      p_review_note: reviewNote ?? null,
    });
    if (error) {
      reportError(error, 'ClubReferralRakeService.review_agent_rpc_error');
      return { success: false, error: error.message || 'Could not review Agent request.' };
    }
    const raw = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    if (!raw.success) {
      return {
        success: false,
        code: typeof raw.code === 'string' ? raw.code : undefined,
        error: typeof raw.error === 'string' ? raw.error : 'Could not review Agent request.',
      };
    }
    return {
      success: true,
      status: (raw.status as 'approved' | 'declined') || decision,
      agentId: typeof raw.agent_id === 'string' ? raw.agent_id : undefined,
      attachedPlayers: Math.trunc(toNumber(raw.attached_players)),
      prePromotionSettled: Boolean(raw.pre_promotion_settled),
      prePromotionAmount: toNumber(raw.pre_promotion_amount),
    };
  } catch (err: unknown) {
    reportError(err, 'ClubReferralRakeService.review_agent_exception');
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Could not review Agent request.',
    };
  }
}

export async function getMyDownlineRakeback(
  clubId: string
): Promise<MyDownlineRakebackInfo | null> {
  try {
    const { data, error } = await supabase.rpc('fn_club_referral_my_downline_rakeback', {
      p_club_id: clubId,
    });
    if (error) {
      reportError(error, 'ClubReferralRakeService.my_downline_rpc_error');
      return null;
    }
    if (!data || typeof data !== 'object' || !(data as { success?: boolean }).success) {
      return null;
    }
    const raw = data as Record<string, unknown>;
    const rawPayouts = Array.isArray(raw.recent_payouts) ? raw.recent_payouts : [];
    return {
      hasReferrer: Boolean(raw.has_referrer),
      canAttachMissedCode: Boolean(raw.can_attach_missed_code),
      referrerUsername:
        typeof raw.referrer_username === 'string' ? raw.referrer_username : undefined,
      downlineSharePct: toNumber(raw.downline_share_pct),
      downlineEffectivePct: toNumber(raw.downline_effective_pct),
      phoneVerified: raw.phone_verified === undefined ? true : Boolean(raw.phone_verified),
      emailVerified: raw.email_verified === undefined ? true : Boolean(raw.email_verified),
      fullyVerified: raw.fully_verified === undefined ? true : Boolean(raw.fully_verified),
      pendingAmount: toNumber(raw.pending_amount),
      totalReceived: toNumber(raw.total_received),
      recentPayouts: rawPayouts.map((p: Record<string, unknown>) => ({
        id: String(p.id ?? ''),
        payoutMode: String(p.payout_mode ?? 'monday_auto'),
        amount: toNumber(p.amount),
        downlineSharePct: toNumber(p.downline_share_pct),
        createdAt: String(p.created_at ?? ''),
      })),
    };
  } catch (err) {
    reportError(err, 'ClubReferralRakeService.my_downline_exception');
    return null;
  }
}

export async function nudgeClubReferralVerification(
  clubId: string,
  refereeId: string
): Promise<SimpleReferralActionResult> {
  try {
    const { data, error } = await supabase.rpc('fn_nudge_club_referral_verification', {
      p_club_id: clubId,
      p_referee_id: refereeId,
    });
    if (error) {
      reportError(error, 'ClubReferralRakeService.nudge_rpc_error');
      return { success: false, error: error.message || 'Could not send verification reminder.' };
    }
    const raw = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    if (!raw.success) {
      return {
        success: false,
        code: typeof raw.code === 'string' ? raw.code : undefined,
        error: typeof raw.error === 'string' ? raw.error : 'Could not send verification reminder.',
      };
    }
    return { success: true };
  } catch (err: unknown) {
    reportError(err, 'ClubReferralRakeService.nudge_exception');
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Could not send verification reminder.',
    };
  }
}

export async function attachMissedClubReferralCode(
  clubId: string,
  referralCode: string
): Promise<SimpleReferralActionResult> {
  try {
    const { data, error } = await supabase.rpc('fn_attach_missed_club_referral_code', {
      p_club_id: clubId,
      p_referral_code: referralCode.trim(),
    });
    if (error) {
      reportError(error, 'ClubReferralRakeService.attach_code_rpc_error');
      return { success: false, error: error.message || 'Could not attach referral code.' };
    }
    const raw = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    if (!raw.success) {
      return {
        success: false,
        code: typeof raw.code === 'string' ? raw.code : undefined,
        error: typeof raw.error === 'string' ? raw.error : 'Could not attach referral code.',
      };
    }
    return {
      success: true,
      referrerUsername:
        typeof raw.referrer_username === 'string' ? raw.referrer_username : undefined,
    };
  } catch (err: unknown) {
    reportError(err, 'ClubReferralRakeService.attach_code_exception');
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Could not attach referral code.',
    };
  }
}

/**
 * Triggers deduplicated upline verification reminders for any referred player
 * in this club who hasn't verified their phone number or email yet (covers both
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
