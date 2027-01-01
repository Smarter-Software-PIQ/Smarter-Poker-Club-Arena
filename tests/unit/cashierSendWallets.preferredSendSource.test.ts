import { describe, expect, it } from 'vitest';
import {
  preferredSendSource,
  sendSourceBalancesRead,
  type SendSource,
} from '../../src/utils/cashierSendWallets';

const OWNER: readonly SendSource[] = [
  'agent_wallet',
  'club_bank',
  'promo_wallet',
  'club_promo_wallet',
  'player_wallet',
];
const AGENT: readonly SendSource[] = ['agent_wallet', 'promo_wallet', 'player_wallet'];

describe('preferredSendSource', () => {
  it('stays on a fallback that holds chips, even when another wallet holds more', () => {
    expect(
      preferredSendSource(
        { agent_wallet: 1, club_bank: 90_000, player_wallet: 500 },
        'agent_wallet',
        OWNER
      )
    ).toBe('agent_wallet');
  });

  it('moves off an empty fallback to the allowed chip wallet holding the most', () => {
    expect(
      preferredSendSource(
        { agent_wallet: 0, club_bank: 2_500, player_wallet: 40 },
        'agent_wallet',
        OWNER
      )
    ).toBe('club_bank');
    expect(
      preferredSendSource(
        { agent_wallet: 0, club_bank: 40, player_wallet: 2_500 },
        'agent_wallet',
        OWNER
      )
    ).toBe('player_wallet');
    expect(
      preferredSendSource({ player_wallet: 0, agent_wallet: 75 }, 'player_wallet', [
        'player_wallet',
        'agent_wallet',
      ])
    ).toBe('agent_wallet');
  });

  it('reads an unread fallback as unknown, never as empty', () => {
    expect(preferredSendSource({ club_bank: 2_500 }, 'agent_wallet', OWNER)).toBe('agent_wallet');
    expect(
      preferredSendSource({ agent_wallet: null, club_bank: 2_500 }, 'agent_wallet', OWNER)
    ).toBe('agent_wallet');
    expect(
      preferredSendSource({ agent_wallet: Number.NaN, club_bank: 2_500 }, 'agent_wallet', OWNER)
    ).toBe('agent_wallet');
  });

  it('never moves to an unread wallet, and stays put when nothing is funded', () => {
    expect(
      preferredSendSource(
        { agent_wallet: 0, club_bank: null, player_wallet: 0 },
        'agent_wallet',
        OWNER
      )
    ).toBe('agent_wallet');
    expect(preferredSendSource({ agent_wallet: 0 }, 'agent_wallet', OWNER)).toBe('agent_wallet');
  });

  it('never chooses a promo wallet, however much it holds', () => {
    expect(
      preferredSendSource(
        { agent_wallet: 0, promo_wallet: 9_000, club_promo_wallet: 9_000, club_bank: 5 },
        'agent_wallet',
        OWNER
      )
    ).toBe('club_bank');
    expect(
      preferredSendSource(
        { agent_wallet: 0, promo_wallet: 9_000, player_wallet: 0 },
        'agent_wallet',
        AGENT
      )
    ).toBe('agent_wallet');
  });

  it('never returns a wallet outside the allowed list', () => {
    // An agent may not send from the Main Bank, whatever it holds.
    expect(
      preferredSendSource(
        { agent_wallet: 0, club_bank: 90_000, player_wallet: 10 },
        'agent_wallet',
        AGENT
      )
    ).toBe('player_wallet');
    expect(
      preferredSendSource(
        { agent_wallet: 0, club_bank: 90_000, player_wallet: 0 },
        'agent_wallet',
        AGENT
      )
    ).toBe('agent_wallet');
    // A fallback that is itself not allowed is never returned while a chip wallet is.
    expect(preferredSendSource({ club_bank: 90_000, agent_wallet: 0 }, 'club_bank', AGENT)).toBe(
      'agent_wallet'
    );
    expect(preferredSendSource({ club_bank: 90_000, player_wallet: 3 }, 'club_bank', AGENT)).toBe(
      'player_wallet'
    );
  });

  it('gives a tie to the wallet listed first', () => {
    expect(
      preferredSendSource(
        { agent_wallet: 0, club_bank: 100, player_wallet: 100 },
        'agent_wallet',
        OWNER
      )
    ).toBe('club_bank');
  });
});

describe('sendSourceBalancesRead', () => {
  it('waits while the fallback is unread', () => {
    expect(sendSourceBalancesRead({ club_bank: 100 }, 'agent_wallet', OWNER)).toBe(false);
    expect(sendSourceBalancesRead({ agent_wallet: null }, 'agent_wallet', OWNER)).toBe(false);
  });

  it('is settled as soon as the fallback is read and funded', () => {
    expect(sendSourceBalancesRead({ agent_wallet: 10 }, 'agent_wallet', OWNER)).toBe(true);
  });

  it('waits for every other allowed chip wallet when the fallback is empty', () => {
    expect(sendSourceBalancesRead({ agent_wallet: 0, club_bank: 100 }, 'agent_wallet', OWNER)).toBe(
      false
    );
    expect(
      sendSourceBalancesRead(
        { agent_wallet: 0, club_bank: 100, player_wallet: 0 },
        'agent_wallet',
        OWNER
      )
    ).toBe(true);
    // Promo wallets and wallets the role may not use are never waited for.
    expect(
      sendSourceBalancesRead({ agent_wallet: 0, player_wallet: 0 }, 'agent_wallet', AGENT)
    ).toBe(true);
  });
});
