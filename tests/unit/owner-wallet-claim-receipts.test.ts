import { describe, expect, it } from 'vitest';
import {
  findOpenOwnerClaim,
  isOpenClaimExistsRefusal,
  isOpenOwnerClaim,
  memberClaimRpc,
  ownerClaimAmount,
  ownerClaimExactInput,
  ownerClaimReplacesMessage,
  ownerClaimPendingNote,
  ownerClaimReceipt,
  ownerClaimQueuePreview,
  summarizeOpenOwnerClaims,
} from '../../src/services/ownerWalletClaim';

describe('Owner wallet claim receipts', () => {
  it('quotes an exact nonnegative shortfall, including large original spellings', () => {
    expect(ownerClaimQueuePreview(0.3, 0.1)).toBe(
      'At Least 0.20 Will Be Collected From Future Available Chips.'
    );
    expect(ownerClaimQueuePreview('9007199254740993.27', 25.01)).toBe(
      'At Least 9,007,199,254,740,968.26 Will Be Collected From Future Available Chips.'
    );
    expect(ownerClaimQueuePreview('9007199254740993.27', '9007199254740993.26')).toBe(
      'At Least 0.01 Will Be Collected From Future Available Chips.'
    );
    expect(ownerClaimQueuePreview(0.06, 0.07)).toBe('');
    expect(ownerClaimQueuePreview('1.00', 1)).toBe('');
    expect(ownerClaimQueuePreview('9007199254740993.27', Number('9007199254740993.26'))).toBe(
      'The Receipt Will Show Any Amount Due From Future Available Chips.'
    );
  });
  it('compares every cent above the safe Javascript integer range', () => {
    const requested = ownerClaimAmount('900,719,925,474,099.91', 900719925474099.9);
    expect(requested).toBe('900719925474099.91');
    expect(
      ownerClaimReceipt(
        { collected_amount_text: '0.01', outstanding_amount_text: '900719925474099.90' },
        requested,
        'Club Bank'
      ).message
    ).toContain('900,719,925,474,099.90 Remains Due');
    expect(() =>
      ownerClaimReceipt(
        { collected_amount_text: '0.01', outstanding_amount_text: '900719925474099.91' },
        requested,
        'Club Bank'
      )
    ).toThrow();
  });
  it('reports a released balance and refuses to invent an incomplete receipt', () => {
    expect(
      ownerClaimReceipt(
        { collected_amount: 25, outstanding_amount: 0, cancelled_amount: 75 },
        100,
        'Club Bank'
      ).message
    ).toBe('Collected 25 Into Club Bank. Released 75.');
    expect(() => ownerClaimReceipt({ outstanding_amount: 0 }, 100, 'Club Bank')).toThrow();
  });
  it('reserves deferred member claims for the owner', () => {
    for (const role of ['agent', 'admin', 'co_owner', 'super_agent', 'player'])
      expect(memberClaimRpc(role)).toBe('fn_club_wallet_claim_back');
    expect(memberClaimRpc('owner')).toBe('fn_owner_wallet_claim_back');
  });

  it('never reports "Collected 0" when a claim is queued only, and explains the pending reason', () => {
    const promo = ownerClaimReceipt(
      {
        collected_amount: 0,
        outstanding_amount: 12.79,
        pending_reason: 'promo_restricted',
        promo_restricted_amount: 12.79,
      },
      12.79,
      'My Agent Wallet'
    );
    expect(promo.queuedOnly).toBe(true);
    expect(promo.collected).toBe(0);
    expect(promo.message).not.toContain('Collected 0');
    expect(promo.message).toBe(
      'No Available Chips Collected Now (12.79 Promo-Locked In Wallet). 12.79 Queued For My Agent Wallet From Future Available Chips.'
    );

    const ahead = ownerClaimReceipt(
      {
        collected_amount: 0,
        outstanding_amount: 25.58,
        pending_reason: 'earlier_claim_queued',
        earlier_open_claims: 1,
        earlier_open_outstanding: 12.79,
      },
      25.58,
      'My Agent Wallet'
    );
    expect(ahead.queuedOnly).toBe(true);
    expect(ahead.message).toBe(
      'No Chips Collected Now (1 Earlier Pending Claim, 12.79 Remaining Ahead On This Wallet). 25.58 Queued For My Agent Wallet From Future Available Chips.'
    );

    const frozen = ownerClaimReceipt(
      { collected_amount: 0, outstanding_amount: 25.58, pending_reason: 'platform_frozen' },
      25.58,
      'My Agent Wallet'
    );
    expect(frozen.queuedOnly).toBe(true);
    expect(frozen.message).toBe(
      'No Chips Collected During Maintenance. 25.58 Queued For My Agent Wallet Once Play Resumes.'
    );

    const fallback = ownerClaimReceipt(
      { collected_amount: 0, outstanding_amount: 25.58 },
      25.58,
      'My Agent Wallet'
    );
    expect(fallback.queuedOnly).toBe(true);
    expect(fallback.message).toBe(
      'No Available Chips Collected Now. 25.58 Queued For My Agent Wallet From Future Available Chips.'
    );

    const partialPromo = ownerClaimReceipt(
      {
        collected_amount: 92.9,
        outstanding_amount: 207.1,
        pending_reason: 'promo_restricted',
        promo_restricted_amount: 5,
      },
      300,
      'My Agent Wallet'
    );
    expect(partialPromo.queuedOnly).toBe(false);
    expect(partialPromo.hasOutstanding).toBe(true);
    expect(partialPromo.message).toBe(
      'Collected 92.90 Into My Agent Wallet. 207.10 Remains Due From Future Available Chips (5 Promo-Locked In Wallet).'
    );

    const complete = ownerClaimReceipt(
      { collected_amount: 50, outstanding_amount: 0 },
      50,
      'Club Bank'
    );
    expect(complete.queuedOnly).toBe(false);
    expect(complete.hasOutstanding).toBe(false);
  });

  it('matches, summarizes and formats active open owner claims using exact cents', () => {
    const claims = [
      {
        op_id: 'op-1',
        club_id: 'club-a',
        holder_id: 'user-1',
        source: 'player_wallet' as const,
        destination: 'agent_wallet',
        requested_amount: 25.58,
        collected_amount: 0,
        outstanding_amount: 25.58,
        opened_at: '2026-12-12T00:52:18Z',
        status: 'queued',
      },
      {
        op_id: 'op-2',
        club_id: 'club-a',
        holder_id: 'user-2',
        source: 'player_wallet' as const,
        destination: 'agent_wallet',
        requested_amount: 300,
        collected_amount: 97.9,
        outstanding_amount: 202.1,
        opened_at: '2026-12-12T00:55:00Z',
        status: 'partially_collected',
      },
      {
        op_id: 'op-closed',
        club_id: 'club-a',
        holder_id: 'user-1',
        source: 'player_wallet' as const,
        destination: 'agent_wallet',
        requested_amount: 12.79,
        collected_amount: 12.79,
        outstanding_amount: 0,
        opened_at: '2026-12-12T00:40:00Z',
        status: 'collected',
      },
    ];
    expect(claims.filter(isOpenOwnerClaim).map((c) => c.op_id)).toEqual(['op-1', 'op-2']);
    expect(summarizeOpenOwnerClaims(claims)).toEqual({
      count: 2,
      totalOutstandingText: '227.68',
    });
    expect(
      findOpenOwnerClaim(claims, {
        clubId: 'club-a',
        holderId: 'user-1',
        source: 'player_wallet',
      })?.op_id
    ).toBe('op-1');
    expect(
      findOpenOwnerClaim(claims, {
        clubId: 'club-a',
        holderId: 'user-1',
        source: 'agent_wallet',
      })
    ).toBeNull();
    expect(
      findOpenOwnerClaim(claims, {
        clubId: 'club-b',
        holderId: 'user-1',
        source: 'player_wallet',
      })
    ).toBeNull();
    // An earlier waiting claim is replaced by the newer one; it never asks the
    // owner to release it first (Dan 2026-12-31).
    expect(ownerClaimReplacesMessage(claims[0])).toBe(
      'Your Waiting Claim For 25.58 On This Wallet Is Replaced By This One.'
    );
    expect(isOpenClaimExistsRefusal({ success: false, code: 'open_claim_exists' })).toBe(true);
    expect(isOpenClaimExistsRefusal({ success: false, code: 'other' })).toBe(false);
    expect(isOpenClaimExistsRefusal({ success: true, code: 'open_claim_exists' })).toBe(false);
  });

  it('formats pending notes for OwnerWalletClaims rows including last_error and queue reasons', () => {
    expect(
      ownerClaimPendingNote({
        last_error: 'SESSION_REVOKED: signed out',
        pending_reason: 'promo_restricted',
      })
    ).toBe('Needs Review: SESSION_REVOKED: signed out');
    expect(
      ownerClaimPendingNote({ pending_reason: 'promo_restricted', promo_restricted_amount: 12.79 })
    ).toBe('Waiting On Promo-Locked Chips (12.79 Promo-Locked In Wallet).');
    expect(
      ownerClaimPendingNote({
        pending_reason: 'earlier_claim_queued',
        earlier_open_claims: 2,
        earlier_open_outstanding: 38.37,
      })
    ).toBe('Waiting Behind 2 Earlier Pending Claims (38.37 Remaining) On This Wallet.');
    expect(ownerClaimPendingNote({ pending_reason: 'platform_frozen' })).toBe(
      'Waiting For Maintenance Break To End.'
    );
    expect(ownerClaimPendingNote({ pending_reason: 'insufficient_balance' })).toBe(
      'Waiting For Chips To Enter This Wallet (For Example, When Seated Table Chips Return).'
    );
  });

  it('handles earlier_claim_queued without a count and formats Claim All exact cents without float noise', () => {
    const aheadNoCount = ownerClaimReceipt(
      { collected_amount: 0, outstanding_amount: 25.58, pending_reason: 'earlier_claim_queued' },
      25.58,
      'My Agent Wallet'
    );
    expect(aheadNoCount.queuedOnly).toBe(true);
    expect(aheadNoCount.message).toBe(
      'No Chips Collected Now (An Earlier Pending Claim Is Ahead On This Wallet). 25.58 Queued For My Agent Wallet From Future Available Chips.'
    );

    expect(ownerClaimExactInput(25.580000000000002)).toBe('25.58');
    expect(ownerClaimExactInput(0.1 + 0.2)).toBe('0.30');
    expect(ownerClaimExactInput(100)).toBe('100');
    expect(ownerClaimExactInput(0)).toBe('0');
    expect(ownerClaimExactInput(Number.NaN)).toBe('0');
  });
});
