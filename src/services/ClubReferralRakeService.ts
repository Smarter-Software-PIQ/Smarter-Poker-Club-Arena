/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  CLUB REFERRAL RAKE SERVICE — 20% Club Referral Rake Tracking & Claiming
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Reads per-referral cash rake + tournament fee totals from
 * `fn_club_referral_rake_summary(p_club_id)` and claims accumulated 20% chips
 * into the referrer's club balance via `fn_claim_club_referral_rake(p_club_id)`.
 *
 * Migration: supabase/migrations/20261221200800_club_referral_rake_20pct_tracking_and_claim.sql
 */

import { supabase } from '../lib/supabase';
import { masterBus } from '../core/MasterBus';
import { reportError } from '../utils/errorReporter';

export const CLUB_REFERRAL_RAKE_RATE_PCT = 20;

export interface ClubReferralRakeEntry {
  userId: string;
  username: string;
  joinedAt: string | null;
  cashRake: number;
  tournamentFees: number;
  totalRake: number;
  earned20Pct: number;
}

export interface ClubReferralRakeClaimRecord {
  id: string;
  amount: number;
  createdAt: string;
}

export interface ClubReferralRakeSummary {
  clubId: string;
  ratePct: number;
  isAgent: boolean;
  isDiamondClub: boolean;
  eligible: boolean;
  totalReferrals: number;
  totalCashRake: number;
  totalTournamentFees: number;
  totalRake: number;
  totalEarned: number;
  totalClaimed: number;
  claimableAmount: number;
  referrals: ClubReferralRakeEntry[];
  recentClaims: ClubReferralRakeClaimRecord[];
}

export interface ClaimClubReferralRakeResult {
  success: boolean;
  claimId?: string;
  amount?: number;
  newBalance?: number;
  totalEarned?: number;
  totalClaimed?: number;
  claimableAmount?: number;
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

    return {
      clubId: String(raw.club_id ?? clubId),
      ratePct: toNumber(raw.rate_pct) || CLUB_REFERRAL_RAKE_RATE_PCT,
      isAgent: Boolean(raw.is_agent),
      isDiamondClub: Boolean(raw.is_diamond_club),
      eligible: Boolean(raw.eligible),
      totalReferrals: Math.trunc(toNumber(raw.total_referrals)),
      totalCashRake: toNumber(raw.total_cash_rake),
      totalTournamentFees: toNumber(raw.total_tournament_fees),
      totalRake: toNumber(raw.total_rake),
      totalEarned: toNumber(raw.total_earned),
      totalClaimed: toNumber(raw.total_claimed),
      claimableAmount: toNumber(raw.claimable_amount),
      referrals: rawReferrals.map((entry: Record<string, unknown>) => ({
        userId: String(entry.user_id ?? ''),
        username: String(entry.username ?? 'Player'),
        joinedAt: typeof entry.joined_at === 'string' ? entry.joined_at : null,
        cashRake: toNumber(entry.cash_rake),
        tournamentFees: toNumber(entry.tournament_fees),
        totalRake: toNumber(entry.total_rake),
        earned20Pct: toNumber(entry.earned_20pct),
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
