import { describe, expect, it } from 'vitest';
import {
  claimAlternativeMessage,
  fundedClaimAlternative,
  preferredClaimSource,
  OWNER_CLAIM_SOURCES,
} from '../../src/services/ownerWalletClaim';

const ALL = [...OWNER_CLAIM_SOURCES];

describe('Claim Back opens on the wallet that holds the chips', () => {
  it('moves off an empty Player Wallet to the Agent Wallet that holds the send (2026-12-31)', () => {
    expect(
      preferredClaimSource(
        { player_wallet: 0, agent_wallet: 2500, promo_wallet: 500 },
        'player_wallet',
        ALL
      )
    ).toBe('agent_wallet');
  });

  it('moves off an empty Agent Wallet to the Player Wallet', () => {
    expect(preferredClaimSource({ player_wallet: 40, agent_wallet: 0 }, 'agent_wallet', ALL)).toBe(
      'player_wallet'
    );
  });

  it('opens on the wallet a recent send went into while it still holds chips', () => {
    const balances = { player_wallet: 300, agent_wallet: 2500 };
    expect(preferredClaimSource(balances, 'player_wallet', ALL, 'agent_wallet')).toBe(
      'agent_wallet'
    );
    expect(preferredClaimSource(balances, 'player_wallet', ALL, 'promo_wallet')).toBe(
      'player_wallet'
    );
    expect(
      preferredClaimSource(
        { player_wallet: 300, agent_wallet: 0 },
        'player_wallet',
        ALL,
        'agent_wallet'
      )
    ).toBe('player_wallet');
  });

  it('stays where it is when that wallet holds chips', () => {
    expect(
      preferredClaimSource({ player_wallet: 1, agent_wallet: 9000 }, 'player_wallet', ALL)
    ).toBe('player_wallet');
  });

  it('never treats an unread wallet as empty', () => {
    expect(preferredClaimSource({ agent_wallet: 2500 }, 'player_wallet', ALL)).toBe(
      'player_wallet'
    );
    expect(preferredClaimSource({ player_wallet: 0 }, 'player_wallet', ALL)).toBe('player_wallet');
  });

  it('never opens on a promo wallet or a wallet the picker does not offer', () => {
    expect(
      preferredClaimSource(
        { player_wallet: 0, agent_wallet: 0, promo_wallet: 500 },
        'player_wallet',
        ALL
      )
    ).toBe('player_wallet');
    expect(
      preferredClaimSource({ player_wallet: 0, agent_wallet: 2500 }, 'player_wallet', [
        'player_wallet',
      ])
    ).toBe('player_wallet');
  });
});

describe('A claim that cannot be covered names the wallet that can', () => {
  it('names the Agent Wallet when the Player Wallet is empty', () => {
    const alternative = fundedClaimAlternative(
      { player_wallet: 0, agent_wallet: 2500 },
      'player_wallet',
      2500,
      ALL
    );
    expect(alternative).toEqual({ source: 'agent_wallet', balance: 2500, selectedBalance: 0 });
    expect(claimAlternativeMessage('WooWoo', 'player_wallet', alternative!)).toBe(
      'WooWoo Holds 0 In The Player Wallet And 2,500 In The Agent Wallet.'
    );
  });

  it('names it when the selected wallet holds some chips but less than the claim', () => {
    expect(
      fundedClaimAlternative({ player_wallet: 300, agent_wallet: 2500 }, 'player_wallet', 2500, ALL)
    ).toEqual({ source: 'agent_wallet', balance: 2500, selectedBalance: 300 });
  });

  it('says nothing when the selected wallet covers the claim or no amount is typed', () => {
    expect(
      fundedClaimAlternative(
        { player_wallet: 2500, agent_wallet: 9000 },
        'player_wallet',
        2500,
        ALL
      )
    ).toBeNull();
    expect(
      fundedClaimAlternative({ player_wallet: 300, agent_wallet: 9000 }, 'player_wallet', 0, ALL)
    ).toBeNull();
  });

  it('says nothing for promo claims, unread wallets, or an empty alternative', () => {
    expect(
      fundedClaimAlternative({ promo_wallet: 0, agent_wallet: 2500 }, 'promo_wallet', 10, ALL)
    ).toBeNull();
    expect(fundedClaimAlternative({ agent_wallet: 2500 }, 'player_wallet', 10, ALL)).toBeNull();
    expect(
      fundedClaimAlternative({ player_wallet: 0, agent_wallet: 0 }, 'player_wallet', 10, ALL)
    ).toBeNull();
  });
});
