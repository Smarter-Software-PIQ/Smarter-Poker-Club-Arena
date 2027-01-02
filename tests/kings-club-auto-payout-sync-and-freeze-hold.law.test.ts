import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { isNonEngineMigration } from '../scripts/ci/non-engine-migration.mjs';

const MIGRATION_PATH = path.resolve(
  __dirname,
  '../supabase/migrations/20270102033000_kings_club_auto_payout_sync_and_freeze_hold.sql'
);

describe('LAW: Kings Club auto-payout sync, freeze-break hold, and chip-dumping state', () => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');

  it('is strictly classified as a non-engine migration (no engine cutover wait)', () => {
    expect(isNonEngineMigration(sql)).toBe(true);
  });

  it('fn_ca_signup_bonus atomically syncs club_invite_promo_offers and club_invite_ticket_queue on award and denial', () => {
    expect(sql).toContain('ATOMIC_OFFER_AND_QUEUE_SYNC_20270102');
    expect(sql).toContain("SET status = 'already_claimed'");
    expect(sql).toContain(
      "WHERE user_id = p_user_id\n     AND status IN ('pending', 'manual_review', 'declined')"
    );
    expect(sql).toContain("SET ticket_status = 'issued'");
    expect(sql).toContain("SET status = 'declined', hold_reason = 'review_denied'");
    expect(sql).toContain("SET status = 'declined', hold_reason = 'chip_dumping_disqualified'");
  });

  it('fn_claim_kings_club_ad_offer holds freeze-window claims for :05 thaw and syncs queue on denials/already_claimed', () => {
    const claimIdx = sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_claim_kings_club_ad_offer');
    const vipIdx = sql.indexOf(
      'CREATE OR REPLACE FUNCTION public.fn_sp_vip_signup_promo_claim_chips'
    );
    expect(claimIdx).toBeGreaterThan(-1);
    expect(vipIdx).toBeGreaterThan(claimIdx);
    const claimBody = sql.slice(claimIdx, vipIdx);

    expect(claimBody).toContain('PERFORM smarter_private.hold_signup_chips_for_break(p_user_id);');
    expect(claimBody).toContain("hold_reason = 'chip_dumping_disqualified'");
    expect(claimBody).toContain("hold_reason = 'review_denied'");
    expect(claimBody).toContain("auto_payout_status = 'already_claimed'");
  });

  it('hold_signup_chips_for_break and fn_sp_vip_signup_promo_claim_chips admit and thaw pending ticket35 offers', () => {
    expect(sql).toContain(
      "FROM public.club_invite_promo_offers o\n                 WHERE o.user_id = p_user_id AND o.status = 'pending'"
    );
    expect(sql).toContain("AND o.offer_type = 'ticket35'\n         AND o.status = 'pending'");
    expect(sql).toContain('RETURN public.fn_claim_kings_club_ad_offer(p_user_id);');
  });

  it('fn_player_signup_offer_state recognizes chip_dumping_disqualified so reconcile cron stops looping', () => {
    const stateIdx = sql.indexOf(
      'CREATE OR REPLACE FUNCTION smarter_private.fn_player_signup_offer_state'
    );
    expect(stateIdx).toBeGreaterThan(-1);
    const stateBody = sql.slice(stateIdx);
    expect(stateBody).toContain('smarter_private.bankroll_challenge_has_chip_dumping(p_user_id)');
    expect(stateBody).toContain("v_denial_reason := 'chip_dumping_disqualified'");
  });
});
