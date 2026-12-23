/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  REFERRAL SERVICE — Referral code generation, redemption, and milestones
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { supabase } from '../lib/supabase';
import * as ownProfileMod from '../lib/ownProfile';
import { masterBus } from '../core/MasterBus';
import { QUERY_LIMITS } from '../lib/constants';
import { reportError } from '../utils/errorReporter';
import { referralIdFor } from '../lib/referralId';

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export interface ReferralStats {
  /** The player's referral ID (their player number), or '' when unknown. */
  code: string;
  /** Players on record as referred by this player. */
  totalReferrals: number;
  /** Completed ones: exactly what fn_claim_referral_milestone counts. */
  milestoneReferrals: number;
  /** Dan 2026-09-05: rewards are DIAMONDS. Nothing on this platform earns chips. */
  totalDiamondsEarned: number;
}

export interface ReferralMilestone {
  count: number;
  reward: number;
  label: string;
  unlocked: boolean;
}

// ═══════════════════════════════════════════════════════════════════════════════
// MILESTONE DEFINITIONS
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * DIAMONDS. Dan 2026-09-05: "NOTHING EVER 'EARNS CHIPS' ONLY EVER DIAMONDS."
 *
 * These four numbers MUST equal the CASE inside `fn_claim_referral_milestone`
 * (migration 20260905103510) - the server is what pays, this is only what the
 * panel promises, and a panel that promises more than the server pays is the
 * defect this sweep exists to remove. The old values (2,500 / 5,000 / 15,000 /
 * 50,000) were chips and did not carry over: measured against
 * daily_challenge_catalog.diamond_reward, the diamond economy runs 8-800.
 */
const MILESTONES: Omit<ReferralMilestone, 'unlocked'>[] = [
  { count: 5, reward: 250, label: '5 Referrals' },
  { count: 10, reward: 500, label: '10 Referrals' },
  { count: 25, reward: 1500, label: '25 Referrals' },
  { count: 50, reward: 5000, label: '50 Referrals' },
];

// ═══════════════════════════════════════════════════════════════════════════════
// SERVICE
// ═══════════════════════════════════════════════════════════════════════════════

class ReferralService {
  /**
   * Redeem a referral code (called during signup)
   */
  async redeemCode(refereeId: string, code: string): Promise<{ success: boolean; error?: string }> {
    try {
      const { data, error } = await supabase.rpc('redeem_referral_code', {
        p_referee_id: refereeId,
        p_code: code.toUpperCase().trim(),
      });

      if (error) {
        reportError(error, 'ReferralService.redeemCode_RPC_error');
        return { success: false, error: error.message };
      }

      if (!data?.success) {
        return { success: false, error: data?.error || 'Redemption failed' };
      }

      // Emit bus event for real-time UI updates
      masterBus.emit('BALANCE_UPDATED', { source: 'referral_redemption', userId: refereeId });

      return { success: true };
    } catch (err: any) {
      reportError(err, 'ReferralService.redeemCode_exception');
      return { success: false, error: err.message || 'Redemption failed' };
    }
  }

  /**
   * The player's referral ID and who they brought in (2026-12-22).
   *
   * The code used to be a random one in referral_codes that signup never reads,
   * and the count came from referral_redemptions, which nothing writes: every
   * player saw a link that credited nobody and a count of 0 while 229 referrals
   * were on record. The ID is now the player number every door resolves, and
   * the count is public.referrals, where every referral is recorded.
   */
  async getStats(userId: string): Promise<ReferralStats> {
    try {
      const [profile, referrals, completed, rewards] = await Promise.all([
        (async () => {
          const cachedOwn =
            typeof ownProfileMod.readCachedOrInFlightOwnProfile === 'function'
              ? await ownProfileMod.readCachedOrInFlightOwnProfile<{
                  player_number?: number | string | null;
                }>(userId, 'player_number')
              : null;
          return (
            cachedOwn ??
            (await supabase.from('profiles').select('player_number').eq('id', userId).maybeSingle())
          );
        })(),
        supabase
          .from('referrals')
          .select('id', { count: 'exact', head: true })
          .eq('referrer_id', userId),
        supabase
          .from('referrals')
          .select('id', { count: 'exact', head: true })
          .eq('referrer_id', userId)
          .eq('status', 'completed'),
        supabase
          .from('diamond_transactions')
          .select('amount')
          .eq('user_id', userId)
          .eq('transaction_type', 'referral_qualified')
          .limit(QUERY_LIMITS.BULK),
      ]);
      const failed = profile.error || referrals.error || completed.error || rewards.error;
      if (failed) throw failed;

      return {
        code: referralIdFor(profile.data?.player_number) || '',
        totalReferrals: referrals.count || 0,
        milestoneReferrals: completed.count || 0,
        totalDiamondsEarned: (rewards.data || []).reduce((sum, r) => sum + (r.amount || 0), 0),
      };
    } catch (err: unknown) {
      reportError(err, 'ReferralService.getStats_exception');
      return { code: '', totalReferrals: 0, milestoneReferrals: 0, totalDiamondsEarned: 0 };
    }
  }

  /**
   * Get milestones with unlocked status
   */
  getMilestones(totalReferrals: number): ReferralMilestone[] {
    return MILESTONES.map((m) => ({
      ...m,
      unlocked: totalReferrals >= m.count,
    }));
  }

  /**
   * Check and award milestone bonuses.
   *
   * SWEEP #3 (2026-07-23): awards now flow through the SECURITY DEFINER
   * `fn_claim_referral_milestone` RPC, which validates the referral count and
   * dedupes claims in the DB (referral_milestone_claims PK). The old path
   * called `add_chips` directly with only a localStorage dedupe — a replayable
   * client-side credit (and add_chips is service_role-only anyway).
   * localStorage is kept purely as a call-suppression hint; the server is the
   * authority either way.
   */
  async checkMilestones(userId: string, totalReferrals: number): Promise<void> {
    const milestones = this.getMilestones(totalReferrals);
    for (const m of milestones) {
      if (m.unlocked) {
        const storageKey = `referral_milestone_${m.count}_${userId}`;
        if (typeof window !== 'undefined' && localStorage.getItem(storageKey)) continue;

        try {
          const { data, error } = await supabase.rpc('fn_claim_referral_milestone', {
            p_milestone: m.count,
          });

          if (error) {
            reportError(error, 'ReferralService.milestone_claim_rpc_failed');
            continue;
          }

          // Server says claimed (now) or already claimed (before) — either way,
          // stop re-asking from this browser.
          if (
            typeof window !== 'undefined' &&
            (data?.success || data?.error === 'milestone already claimed')
          ) {
            localStorage.setItem(storageKey, 'true');
          }

          if (data?.success) {
            masterBus.emit('BALANCE_UPDATED', { source: 'referral_milestone', userId });
          }
        } catch (err: unknown) {
          reportError(err, 'ReferralService.milestone_mcount_award_failed');
        }
      }
    }
  }
}

export const referralService = new ReferralService();
