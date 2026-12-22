/**
 * Dan, 2026-10-17: explanation paragraphs live behind a "?", never on the page.
 * These wallet panels still printed one each (2026-12-22). The words moved to
 * the page's own help; what a player acts on stayed.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
const squash = (text: string) => text.replace(/\s+/g, ' ');

it('the wallet page hands its explanations to the page help', () => {
  const page = read('src/pages/PlayerWalletPage.tsx');
  const at = page.indexOf('return (\n    <div className="wallet-page');
  expect(at).toBeGreaterThan(0);
  const tour = squash(page.slice(page.indexOf('const WALLET_TOUR'), at));
  const screen = squash(page.slice(at));
  expect(screen).toContain('steps={WALLET_TOUR}');
  for (const words of [
    'Diamonds Move Instantly',
    'Chips Belong To Their Club',
    'Friends Send Diamonds From Their Wallet',
    'Claim Once A Day',
    'Earned Is Every Credit',
    'Every Buy-In And Cash-Out At Your Diamond Arena Seats',
  ]) {
    expect(tour, words).toContain(words);
    expect(screen, words).not.toContain(words);
  }
  // A money outcome is not an explanation.
  expect(screen).toContain('Gifts Cannot Be Reversed.');
});

it('the statement, the rakeback week and Agent Funding keep theirs behind a "?"', () => {
  const statement = squash(read('src/components/wallet/ChipStatement.tsx'));
  expect(statement).toMatch(
    /<DataHelpTip label="How This Statement Works">.*Nothing Is Summarised Away.*The Balance Is Your Wallet Only.*<\/DataHelpTip>/
  );
  const week = squash(read('src/components/wallet/RakebackWeekSoFar.tsx'));
  expect(week).toMatch(
    /<DataHelpTip label="How This Estimate Is Made">.*Estimated From Every Raked Hand.*<\/DataHelpTip>/
  );
  expect(week).toMatch(
    /rakeback-week__note"> Paid \{payday\(data\.paid_at\)\}; The Paid Amount Is Computed Then\./
  );
  expect(read('src/pages/AgentDashboardPage.tsx')).not.toMatch(
    /<p className="arena-ops-copy">\s*Send Funded Chips/
  );
});

it('DataHelpTip keeps a 44x44px touch target around the 18px visual ring', () => {
  const css = read('src/components/club/DataHelpTip.module.css');
  expect(css).toMatch(/\.mark\s*\{[^}]*width:\s*44px;/);
  expect(css).toMatch(/\.mark\s*\{[^}]*height:\s*44px;/);
  expect(css).toMatch(/\.mark::before\s*\{[^}]*width:\s*18px;[^}]*height:\s*18px;/);
});
