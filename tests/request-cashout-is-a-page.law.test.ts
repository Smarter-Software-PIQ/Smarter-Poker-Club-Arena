import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * REQUEST CASHOUT IS A PAGE, NOT A POPUP (Dan 2026-12-24).
 *
 * The Cashier moved to the #SmarterDesign workspace in stages and its cashout
 * was left behind on the old console popup, because the Cashier console law
 * pinned that popup in place. This law pins the page instead.
 */
const read = (path: string) => readFileSync(path, 'utf8');
const page = read('src/components/wallet/CashoutRequestModal.tsx');
const css = read('src/components/wallet/CashoutRequestModal.css');
const trade = read('src/pages/CashierTradePage.tsx');
const classic = read('src/pages/CashierPage.tsx');

describe('Request Cashout is a #SmarterDesign page', () => {
  it('wears the Cashier workspace: mast, readouts, cases and ledger rows', () => {
    expect(page).toContain('className="arena-workspace arena-cashier cashout-page"');
    expect(page).toContain('<ArenaWorkspaceHeader');
    for (const piece of ['arena-meter', 'arena-case', 'arena-section-title', 'arena-ledger-row'])
      expect(page).toContain(piece);
  });

  it('never goes back to the console frame or a popup', () => {
    expect(page).not.toContain('SpadeConsole');
    expect(page).not.toMatch(/role="dialog"|aria-modal|cro-overlay|ac-popup/);
    const own = css.slice(0, css.indexOf("NOT THIS COMPONENT'S"));
    expect(own).not.toMatch(/position:\s*fixed|max-height|cqw/);
  });

  it('puts Back To Cashier above the image header, not inside it', () => {
    expect(page.indexOf('Back To Cashier')).toBeGreaterThan(-1);
    expect(page.indexOf('Back To Cashier')).toBeLessThan(page.indexOf('<ArenaWorkspaceHeader'));
  });

  it('replaces the Cashier content in place, and has its own address on the Cashier', () => {
    for (const source of [trade, classic])
      expect(source).toMatch(/return \(\s*<CashoutRequestModal/);
    expect(trade).toContain("query.set('view', 'cashout')");
    expect(trade).toContain("get('view') === 'cashout'");
  });
});
