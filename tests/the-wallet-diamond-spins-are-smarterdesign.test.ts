/**
 * Owner, 2026-12-05: "the welcome spin inside the wallet, needs to look and
 * feel like the rest of the page instead of what is currently here. redesign
 * this big bulk button, and remove the duplicate diamond totals inside."
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const PAGE = readFileSync('src/pages/PlayerWalletPage.tsx', 'utf8');
const SPINS = readFileSync('src/components/wallet/WalletDiamondSpins.tsx', 'utf8');

describe('the wallet Diamond Spins case', () => {
  it('is an arena case on the wallet, not the painted plate', () => {
    expect(PAGE).not.toMatch(/DiamondsToChipsButton/);
    expect(PAGE).toContain('<WalletDiamondSpins clubId={currentClubId}');
    expect(SPINS).toContain('arena-case');
  });

  it('prints no diamond figures: the Diamonds tile above is the one balance', () => {
    expect(SPINS).not.toMatch(/formatWalletDiamonds|entry\.diamonds|toLocaleString|compactChips/);
  });

  it('shows the real Diamond Spins wheel turning, with centred words (owner, second pass)', () => {
    expect(SPINS).toContain("import('../wheel/DiamondWheel')");
    expect(SPINS).toContain('spinning={false}');
    expect(SPINS).toContain('diamond-spins-badge.webp');
    const css = readFileSync('src/components/wallet/WalletDiamondSpins.css', 'utf8');
    expect(css).toMatch(/\.wallet-spins__title \{[^}]*text-align: center/);
    expect(css).toMatch(/\.wallet-spins__note \{[^}]*text-align: center/);
  });

  it('keeps the same door rule and destination as the painted door', () => {
    expect(SPINS).toContain('canEnterDiamondGames(entry)');
    expect(SPINS).toContain('onGo(`/clubs/${clubId}/wheel`)');
  });
});
