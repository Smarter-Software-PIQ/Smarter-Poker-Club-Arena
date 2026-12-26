import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SEND_COUNTS_AS_DEPOSIT,
  SEND_IS_FREE_CHIPS,
  SEND_IS_OWN_TRANSFER,
  sendKindLine,
} from '../../src/components/wallet/sendKind';

const line = (source: string, destination = 'player_wallet', toSelf = false) =>
  sendKindLine({ source, destination, toSelf });

describe('what a send is', () => {
  it('real chips to a player count as a deposit', () => {
    expect(line('club_bank')).toBe(SEND_COUNTS_AS_DEPOSIT);
    expect(line('agent_wallet')).toBe(SEND_COUNTS_AS_DEPOSIT);
  });
  it('either promo wallet sends free chips', () => {
    expect(line('promo_wallet')).toBe(SEND_IS_FREE_CHIPS);
    expect(line('club_promo_wallet')).toBe(SEND_IS_FREE_CHIPS);
  });
  it('your own Agent Wallet to your own Player Wallet is not a deposit', () => {
    expect(line('agent_wallet', 'player_wallet', true)).toBe(SEND_IS_OWN_TRANSFER);
  });
  it('says nothing where neither line is true', () => {
    expect(line('club_bank', 'agent_wallet')).toBeNull();
    expect(line('club_bank', 'promo_wallet')).toBeNull();
    expect(line('club_promo_wallet', 'promo_wallet')).toBeNull();
    expect(line('player_wallet')).toBeNull();
  });
  it('every place staff send chips prints it', () => {
    for (const file of [
      'components/wallet/WalletCashierModal.tsx',
      'components/agent/ChipTransferModal.tsx',
      'components/agent/AgentPromoPanel.tsx',
      'pages/CashierTradePage.tsx',
      'pages/CashierPage.tsx',
    ])
      expect(readFileSync(join(__dirname, '../../src', file), 'utf8'), file).toContain(
        'data-testid="send-kind"'
      );
  });
});
