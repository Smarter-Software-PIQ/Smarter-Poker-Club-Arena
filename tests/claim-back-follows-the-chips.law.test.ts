import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * LAW: A CLAIM BACK FOLLOWS THE CHIPS (incident 2026-12-31).
 *
 * An owner sent 2,500 into a super agent's Agent Wallet, opened Claim Back, and
 * the form sat on Player Wallet because it always opened there. An owner claim
 * may queue against future chips, so it queued 2,500 on a wallet holding 0
 * while the chips sat one wallet over, then blocked the next attempt with "An
 * Active Claim Is Already Open". A queued claim on the wrong wallet also takes
 * the next chips that enter it, the corrected send included.
 *
 * Both cashier claim forms decide the opening wallet in one place
 * (src/services/ownerWalletClaim.ts) from the balances they have read, and
 * both name the funded wallet before any claim is queued on an empty one.
 */
const read = (path: string) => readFileSync(path, 'utf8');
const SERVICE = read('src/services/ownerWalletClaim.ts');
const FORMS = [
  ['Cashier page', read('src/pages/CashierTradePage.tsx')],
  ['Club Bank cashier', read('src/components/wallet/WalletCashierModal.tsx')],
] as const;

describe('LAW: a claim back follows the chips', () => {
  it('one module decides the opening wallet and the funded alternative', () => {
    for (const name of [
      'preferredClaimSource',
      'fundedClaimAlternative',
      'claimAlternativeMessage',
    ]) {
      expect(SERVICE).toContain(`export function ${name}(`);
    }
  });

  it.each(FORMS)('%s opens on the wallet the balances point to', (_name, source) => {
    expect(source).toMatch(/preferredClaimSource\(/);
    // Decided once per opened member, so a wallet the viewer picks is never moved.
    expect(source).toContain('claimSourceSettledFor.current');
  });

  it('the Cashier page takes the rest from the funded wallet in the same tap', () => {
    const page = FORMS[0][1];
    expect(page).toMatch(/planInstantClaim\(/);
    expect(page).toMatch(/crossWallet:\s*!personalClaim/);
    // No button to press for it, and no second confirmation.
    expect(page).not.toContain('Claim From {CLAIM_SOURCE_LABELS[claimAlternative.source]}');
    expect(page).not.toContain('confirmingQueuedClaim');
  });

  it('every opening of Claim Back reads its own balances', () => {
    const page = FORMS[0][1];
    expect(page).toMatch(/const claimWalletKey = JSON\.stringify\(\[[\s\S]{0,400}claimOpening,/);
    expect(page).toMatch(/setClaimOpening\(\(n\) => n \+ 1\);\s*setClaimOpen\(true\);/);
  });

  it('a recent send is taken back whole by its own button', () => {
    const page = FORMS[0][1];
    expect(page).toContain('data-undo-send={row.transaction_id}');
    expect(page).toMatch(/onClick=\{\(\) => void claimBack\(row\)\}/);
  });

  it('an unread wallet is never read as empty', () => {
    expect(SERVICE).toMatch(/if \(held === null \|\| held > 0\) return fallback;/);
  });
});
