/**
 * A CASHIER DIALOG IS NEVER UNDER THE CHROME (Dan 2026-11-14, binding)
 *
 * "ANYTIME YOU CLICK MULTIPLE PLAYERS INSIDE THE CASHIER PAGES, IT FAILS, YOU
 * SHOULD BE ALLOWED TO CLICK MULTIPLE USERS AT ONCE IF EVERY USER IS GETTING
 * THE SAME TRANSACTION. RIGHT NOW IT SILENTLY FAILES AND DOESN'T ALLOW IT TO
 * HAPPEN."
 *
 * The batch itself was never the defect. Send Out grows one recipient card and
 * one amount row per selected player, so two or more players push the dialog
 * to the bottom of the screen. The overlay sat inside the page's stacking
 * context under the sticky header (390) and the fixed bottom nav (1000), and
 * its padding reserved neither: scrolled to its end, Cancel and Confirm lay
 * beneath the nav, and a tap on Confirm landed on a nav link (measured on
 * production at 1024x768 with two players: Confirm 628-700, elementFromPoint
 * the nav item). cashier_operations held no batch of more than one recipient
 * in thirty days. With the chrome reserved, Confirm measured 559 against a nav
 * top of 642 at 1024x768, and 732 against 791 at 393x852, both hit-tested as
 * the Confirm button.
 *
 * A z-index cannot fix this (400 still lost to the header in the same page),
 * so the overlay reserves the header's measured height and the footer's live
 * height. Both variables are published by the chrome itself.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cssDecls, cssRules } from './helpers/cssDecls';

const ROOT = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');

/** Splits a shorthand on its top-level spaces, so max( ... ) stays whole. */
const splitTop = (value: string): string[] => {
  const parts = [''];
  let depth = 0;
  for (const c of value) {
    if (c === '(') depth += 1;
    if (c === ')') depth -= 1;
    if (c === ' ' && depth === 0) parts.push('');
    else parts[parts.length - 1] += c;
  }
  return parts;
};
const css = read('src/pages/CashierTradePage.module.css');
const OVERLAY = '.page .modalOverlay';

describe('a cashier dialog is never under the chrome', () => {
  /* PARSED, NOT SEARCHED (2026-12-24). This took the first rule with the name,
     so a later rule or a media block could undo it unseen. And it called Confirm
     "always reachable" because the dialog said max-height and overflow: auto,
     which was true while Confirm opened below the fold. The real dialogs are now
     measured by tests/e2e/css/moneyPopupCases.ts. */
  it('the overlay reserves the header above the dialog and the footer below it', () => {
    const { padding, position, inset } = cssDecls(css, OVERLAY);
    expect({ position, inset }).toEqual({ position: 'fixed', inset: '0' });
    const [top, , bottom] = splitTop(padding);
    expect(top).toContain('--ca-global-header-height');
    expect(top).toContain('--ca-in-tab-header-height');
    expect(bottom).toContain('calc(var(--bottom-nav-stack-base, 0px) + 12px)');
    // A dropped footer publishes 0px; the home indicator is still reserved.
    expect(bottom).toContain('env(safe-area-inset-bottom, 0px)');
  });

  it('no other rule or screen size takes that room back', () => {
    const others = cssRules(css, (s) => /\.modalOverlay(?![\w-])[^ >+~]*$/.test(s)).filter(
      (rule) => rule.media.length > 0 || !rule.selectors.includes(OVERLAY)
    );
    for (const { selectors, decls } of others) {
      for (const [prop, value] of Object.entries(decls)) {
        if (!/^(padding|inset|top|bottom)/.test(prop)) continue;
        // The keyboard layout may move the edges, but only by its own measurements.
        expect(`${selectors.join()} ${prop}: ${value}`).toMatch(
          /data-keyboard-viewport='true'\] .*(--cashier-viewport-|--bottom-nav-stack-base)/
        );
      }
    }
  });

  it('the dialog never grows past the room that is left', () => {
    const rules = cssRules(css, (s) => s === '.consoleDialog');
    expect(cssDecls(css, '.consoleDialog')['max-height']).toBe('100%');
    for (const rule of rules) expect(rule.decls['max-height'] ?? '100%').toBe('100%');
  });

  it('the chrome still publishes the heights the overlay reserves', () => {
    expect(read('src/components/navigation/GlobalHeader.tsx')).toContain(
      "root.style.setProperty('--ca-global-header-height', height)"
    );
    expect(read('src/components/club/ClubBottomNav.tsx')).toContain(
      "export const BOTTOM_CHROME_HEIGHT_VAR = '--ca-bottom-chrome-h'"
    );
    expect(read('src/styles/globals.css')).toMatch(
      /--bottom-nav-stack-base:\s*var\(\s*--ca-bottom-chrome-h,/
    );
  });

  it('a multi-recipient Send Out still names every recipient with its own amount', () => {
    const page = read('src/pages/CashierTradePage.tsx');
    expect(page).toContain("amountModal === 'send' &&\n                      picked.length > 1 &&");
    expect(page).toContain("supabase.rpc('fn_cashier_batch_transfer'");
  });
});
