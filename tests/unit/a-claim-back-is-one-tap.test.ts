import { describe, expect, it } from 'vitest';
import {
  instantClaimPreview,
  ownerClaimReplacesMessage,
  planInstantClaim,
  OWNER_CLAIM_SOURCES,
} from '../../src/services/ownerWalletClaim';

const ALL = [...OWNER_CLAIM_SOURCES];
const plan = (over: Partial<Parameters<typeof planInstantClaim>[0]>) =>
  planInstantClaim({
    requested: 2500,
    selected: 'player_wallet',
    balances: { player_wallet: 0, agent_wallet: 2500 },
    allowed: ALL,
    waitForChips: false,
    crossWallet: true,
    ...over,
  });

describe('A claim back is one tap', () => {
  it('takes the whole claim from the chosen wallet when it holds it', () => {
    const result = plan({ selected: 'agent_wallet' });
    expect(result).toEqual({
      steps: [{ source: 'agent_wallet', amount: 2500, waits: 0 }],
      collectNow: 2500,
      waits: 0,
      missing: 0,
    });
    expect(instantClaimPreview(result)).toBe('');
  });

  it('takes from the other chip wallet when the chosen one is empty (2026-12-31)', () => {
    const result = plan({});
    expect(result.steps).toEqual([{ source: 'agent_wallet', amount: 2500, waits: 0 }]);
    expect(result.missing).toBe(0);
    expect(result.waits).toBe(0);
  });

  it('splits across both chip wallets to the cent', () => {
    const result = plan({
      requested: 100.3,
      balances: { player_wallet: 40.1, agent_wallet: 900 },
    });
    expect(result.steps).toEqual([
      { source: 'player_wallet', amount: 40.1, waits: 0 },
      { source: 'agent_wallet', amount: 60.2, waits: 0 },
    ]);
    expect(result.collectNow).toBe(100.3);
    expect(instantClaimPreview(result)).toBe(
      'Takes 40.10 From The Player Wallet And 60.20 From The Agent Wallet.'
    );
  });

  it('never leaves chips waiting unless that was asked for', () => {
    const result = plan({ balances: { player_wallet: 300, agent_wallet: 200 } });
    expect(result.steps).toEqual([
      { source: 'player_wallet', amount: 300, waits: 0 },
      { source: 'agent_wallet', amount: 200, waits: 0 },
    ]);
    expect(result.waits).toBe(0);
    expect(result.missing).toBe(2000);
    expect(instantClaimPreview(result)).toBe(
      'Takes 300 From The Player Wallet And 200 From The Agent Wallet. 2,000 Is Not In Their Wallets.'
    );
  });

  it('waits on the chosen wallet only when the owner asked', () => {
    const result = plan({
      balances: { player_wallet: 300, agent_wallet: 200 },
      waitForChips: true,
    });
    expect(result.steps).toEqual([
      { source: 'player_wallet', amount: 2300, waits: 2000 },
      { source: 'agent_wallet', amount: 200, waits: 0 },
    ]);
    expect(result.waits).toBe(2000);
    expect(result.missing).toBe(0);
  });

  it('has nothing to do when no wallet holds chips and nothing was asked to wait', () => {
    const result = plan({ balances: { player_wallet: 0, agent_wallet: 0 } });
    expect(result.steps).toEqual([]);
    expect(result.missing).toBe(2500);
    expect(instantClaimPreview(result)).toBe('No Chips In Their Wallets To Take.');
    expect(
      plan({ balances: { player_wallet: 0, agent_wallet: 0 }, waitForChips: true }).steps
    ).toEqual([{ source: 'player_wallet', amount: 2500, waits: 2500 }]);
  });

  it('never crosses for the viewer own wallets, a promo wallet, or a wallet not offered', () => {
    expect(plan({ crossWallet: false }).steps).toEqual([]);
    expect(
      plan({
        selected: 'promo_wallet',
        requested: 81,
        balances: { promo_wallet: 80, agent_wallet: 340 },
      })
    ).toMatchObject({
      steps: [{ source: 'promo_wallet', amount: 80, waits: 0 }],
      missing: 1,
    });
    expect(plan({ allowed: ['player_wallet'] }).steps).toEqual([]);
  });

  it('an unread wallet gives nothing, it is never guessed', () => {
    expect(plan({ balances: { player_wallet: 0 } }).steps).toEqual([]);
  });

  it('a newer claim replaces the earlier waiting one in words, not a refusal', () => {
    expect(
      ownerClaimReplacesMessage({
        op_id: 'x',
        holder_id: 'h',
        source: 'player_wallet',
        destination: 'agent_wallet',
        requested_amount: 2500,
        collected_amount: 0,
        outstanding_amount: 2500,
        opened_at: '2026-12-31T18:49:36Z',
        status: 'queued',
      })
    ).toBe('Your Waiting Claim For 2,500 On This Wallet Is Replaced By This One.');
  });
});
