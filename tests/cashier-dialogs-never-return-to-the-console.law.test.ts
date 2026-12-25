import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * NO CASHIER OR WALLET DIALOG GOES BACK TO THE CONSOLE (Dan 2026-12-24).
 *
 * The Cashier was converted in stages and its dialogs were left on the old
 * console, because a law required them to stay there. Each one now wears the
 * approved Actions form or the held dialog built from the same header, and
 * this law is what keeps the next edit from putting the console back.
 */
const read = (path: string) => readFileSync(path, 'utf8');

const HELD: Array<[string, number]> = [
  ['src/components/wallet/WalletCashierModal.tsx', 2],
  ['src/components/wallet/PlayerWalletModal.tsx', 1],
  ['src/components/wallet/DiamondWalletModal.tsx', 1],
  ['src/components/wallet/WalletDesk.tsx', 1],
  ['src/components/wallet/ChipMintModal.tsx', 1],
  ['src/components/wallet/DepositWithdrawModal.tsx', 1],
  ['src/components/wallet/DisputeSubmitModal.tsx', 1],
  ['src/components/union/UnionWalletModal.tsx', 1],
];

describe('Cashier and wallet dialogs wear the Cashier layout', () => {
  it.each(HELD)('%s renders %i held Cashier dialog(s) and no console', (path, dialogs) => {
    const source = read(path);
    expect(source).not.toMatch(/\bSpadeConsole\b/);
    expect(source.match(/<CashierDialogFrame\b/g)).toHaveLength(dialogs);
    expect(source.match(/data-popup-chassis="none"/g)?.length).toBeGreaterThanOrEqual(dialogs);
    // Every header carries its "?" and something to read behind it.
    expect(source.match(/\bhelp="[^"]{30,}"/g)).toHaveLength(dialogs);
  });

  it('Transaction Receipt, Request Chips and Send Diamonds use the Actions form', () => {
    const trade = read('src/pages/CashierTradePage.tsx');
    expect(trade).not.toMatch(/\bSpadeConsole\b/);
    const help = read('src/components/wallet/CashierActions.tsx');
    for (const title of ['Transaction Receipt', 'Request Chips', 'Send Diamonds'])
      expect(help).toMatch(new RegExp(`'${title}':\\s*'[^']{30,}'`));
  });

  it('the held dialog is built from the approved Actions header, not a new one', () => {
    const frame = read('src/components/wallet/CashierDialogFrame.tsx');
    expect(frame).toContain('<CashierActionHeader');
    expect(frame).not.toMatch(/import \{[^}]*\bSpadeConsole\b[^}]*\} from/);
    expect(frame).not.toContain('<SpadeConsole');
  });
});
