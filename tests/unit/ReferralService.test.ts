/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  UNIT TESTS — ReferralService
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Tests:
 * - Milestone definitions in DIAMONDS (5->250, 10->500, 25->1500, 50->5000)
 * - getMilestones unlock logic
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Mock dependencies ────────────────────────────────────────────────────

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({
          limit: () => ({
            maybeSingle: () => Promise.resolve({ data: null, error: null }),
          }),
        }),
      }),
      insert: () => ({
        select: () => ({
          single: () => Promise.resolve({ data: null, error: null }),
        }),
      }),
    }),
    rpc: vi.fn().mockResolvedValue({ data: { success: true }, error: null }),
  },
}));

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    emit: vi.fn(),
    subscribe: vi.fn(() => vi.fn()),
  },
}));

// ─── Import AFTER mocks ──────────────────────────────────────────────────

import { referralService } from '../../src/services/ReferralService';

describe('ReferralService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ─────────────────────────────────────────────────────────────────────────
  // MILESTONE DEFINITIONS
  // ─────────────────────────────────────────────────────────────────────────

  describe('getMilestones', () => {
    it('should return 4 milestones', () => {
      const milestones = referralService.getMilestones(0);
      expect(milestones).toHaveLength(4);
    });

    /* DIAMONDS since 2026-09-05. Dan: "NOTHING EVER EARNS CHIPS ONLY EVER
       DIAMONDS." These four must equal the CASE in fn_claim_referral_milestone
       (migration 20260905103510) - the panel may not promise more than the RPC
       pays. The old chip figures were 2,500 / 5,000 / 15,000 / 50,000 and did
       not carry over: the diamond economy runs 8-800 per daily challenge. */
    it('should have correct rewards: 250, 500, 1500, 5000 diamonds', () => {
      const milestones = referralService.getMilestones(0);
      expect(milestones.map((m) => m.reward)).toEqual([250, 500, 1500, 5000]);
    });

    it('should have correct thresholds: 5, 10, 25, 50', () => {
      const milestones = referralService.getMilestones(0);
      expect(milestones.map((m) => m.count)).toEqual([5, 10, 25, 50]);
    });

    it('should unlock milestones up to current referral count', () => {
      const milestones = referralService.getMilestones(12);
      expect(milestones[0].unlocked).toBe(true); // 5 referrals
      expect(milestones[1].unlocked).toBe(true); // 10 referrals
      expect(milestones[2].unlocked).toBe(false); // 25 referrals
      expect(milestones[3].unlocked).toBe(false); // 50 referrals
    });

    it('should unlock all milestones at 50+', () => {
      const milestones = referralService.getMilestones(100);
      expect(milestones.every((m) => m.unlocked)).toBe(true);
    });

    it('should unlock none at 0', () => {
      const milestones = referralService.getMilestones(0);
      expect(milestones.every((m) => !m.unlocked)).toBe(true);
    });

    it('should unlock first milestone at exactly 5', () => {
      const milestones = referralService.getMilestones(5);
      expect(milestones[0].unlocked).toBe(true);
      expect(milestones[1].unlocked).toBe(false);
    });
  });
});
